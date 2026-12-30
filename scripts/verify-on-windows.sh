#!/usr/bin/env bash
# Run change-level acceptance on a CAPABLE machine and import its receipts.
#
# Why: gate receipts carry `machine.id` and a change may only be upgraded to
# pass by a run on a machine that actually has the engine (ngspice / Lean /
# cql-execution). The dev Mac is `env_gated` for those, so the honest way to
# verify them is: send the acceptance subset to the capable machine, run the
# same `tide-gate-record` there, and `--import` the resulting receipts.
#
# Usage:
#   scripts/verify-on-windows.sh                      # every verification-* change
#   scripts/verify-on-windows.sh verification-scaffold-sample-real-engine
#
# Env:
#   TIDE_WIN_HOST   ssh target of the capable machine        (required, e.g. Admin@<win-box>)
#   TIDE_WIN_KEY    ssh private key                          (default ~/.ssh/windows-admin-control)
#   TIDE_WIN_DIR    remote dir that holds node_modules       (default C:/vs/vsrepo2)
#   TIDE_ENGINES    engine env for the remote run            (see below)
#
# Requires on the remote: node, Git Bash, `npm i js-yaml@4.3.2` (plus
# cql-execution for the health sample) inside TIDE_WIN_DIR.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOST="${TIDE_WIN_HOST:-}"
if [ -z "$HOST" ]; then
  echo "TIDE_WIN_HOST is required: ssh target of the capable Windows machine (e.g. Admin@<win-box>)" >&2
  exit 2
fi
KEY="${TIDE_WIN_KEY:-$HOME/.ssh/windows-admin-control}"
RDIR="${TIDE_WIN_DIR:-C:/vs/vsrepo2}"
ENGINES="${TIDE_ENGINES:-NGSPICE_BIN=C:/vs/Spice64/bin/ngspice.exe LEAN_BIN=C:/vs/lean/lean-4.37.1-windows/bin/lean.exe}"

SSH=(ssh -o StrictHostKeyChecking=no -o ConnectTimeout=15 -o ServerAliveInterval=15 -i "$KEY" "$HOST")
# Remote commands go through Git Bash; stderr is dropped for the transfer step
# because MSYS tar prints one xattr warning per file and floods the channel.
remote_sh() { "${SSH[@]}" "C:/Program\\ Files/Git/bin/bash.exe -lc '$1'"; }

CHANGES=("$@")
if [ ${#CHANGES[@]} -eq 0 ]; then
  for d in "$ROOT"/openspec/changes/verification-*/; do
    [ -f "$d/acceptance.yaml" ] && CHANGES+=("$(basename "$d")")
  done
fi
[ ${#CHANGES[@]} -gt 0 ] || { echo "no change with acceptance.yaml found" >&2; exit 2; }
echo "→ ${#CHANGES[@]} change(s) → $HOST:$RDIR"

# 1) Send the acceptance subset (node_modules on the remote is left alone).
TAR_PATHS=(lib scripts server packages samples)
for c in "${CHANGES[@]}"; do TAR_PATHS+=("openspec/changes/$c"); done
# tar's own status is ignored: macOS bsdtar exits non-zero on the xattr warnings
# it prints for every file, and the remote side's `echo synced` is the real proof
# that the tree landed (pipefail would otherwise abort the whole run here).
( tar czf - -C "$ROOT" "${TAR_PATHS[@]}" 2>/dev/null || true ) | \
  remote_sh "mkdir -p $RDIR && cd $RDIR && tar xzf - 2>/dev/null && echo synced"
echo "  code synced"

# 2) Run the same CLI remotely: the probe output is the gate, and the receipt
#    names the machine that produced it. No hand-made evidence.
#    Human lines go to stderr, the receipts JSON to stdout, so one ssh call both
#    shows progress and returns the payload (a second ssh here was flaky).
RUN="cd $RDIR && export $ENGINES TIDE_GATE_RECEIPTS=$RDIR/receipts-remote.json; rc=0;"
for c in "${CHANGES[@]}"; do
  RUN="$RUN o=\$(node scripts/tide-gate-record.mjs --change $c 2>/dev/null); r=\$?; [ -n \"\$o\" ] && echo \"\$o\" >&2; [ \$r -eq 0 ] || rc=1;"
done
RUN="$RUN cat $RDIR/receipts-remote.json; exit \$rc"

TMP="$(mktemp -t tide-win-receipts.XXXXXX)"
set +e
remote_sh "$RUN" > "$TMP"
REMOTE_RC=$?
set -e

# 3) Import what came back, then report per-change verdicts from the store.
echo
if [ -s "$TMP" ]; then
  node "$ROOT/scripts/tide-gate-record.mjs" --import "$TMP" || true
else
  echo "no receipts came back (remote rc=$REMOTE_RC)" >&2
fi
rm -f "$TMP"

# 4) Receipts-side summary, computed without the ledger: the board needs PG, and
#    a board that silently reads "0/10" because the ledger hung is worse than no
#    board line at all. Rank pass > env_gated > fail per change, as tide does.
node - "$HOME/.facet/blueprint-gate-receipts.json" "${CHANGES[@]}" <<'NODE'
const fs = require("fs");
const [file, ...changes] = process.argv.slice(2);
const rank = { pass: 3, env_gated: 2, fail: 1 };
let doc = { receipts: [] };
try { doc = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
for (const changeId of changes) {
  const rows = (doc.receipts || []).filter((r) => r.changeId === changeId);
  if (!rows.length) { console.log(`  ${changeId}: 无回执`); continue; }
  const best = rows.reduce((a, b) => ((rank[b.verdict] ?? 0) > (rank[a.verdict] ?? 0) ? b : a), rows[0]);
  const machines = rows.map((r) => `${r.machine?.platform ?? "?"}:${r.verdict}`).join(", ");
  console.log(`  ${changeId}: ${best.verdict} (${machines})`);
}
NODE

# Board line is a bonus, never a hang: the ledger read has no connect timeout of
# its own, so bound it here.
if command -v timeout >/dev/null 2>&1; then
  timeout 25 node "$ROOT/scripts/tide-blueprint.mjs" list --product verification-scaffold 2>/dev/null \
    | grep 'story(ies)' | head -1 || echo "  (台账暂不可读，看板未判；回执库已更新)"
fi
# Remote red is reported, not hidden.
exit $REMOTE_RC
