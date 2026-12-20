#!/usr/bin/env bash
# ── Move one cell between shards (openspec: park-platform-cells-across-nodes 3.2/3.3) ─
#
#   tools/migrate-cell.sh <email> <to-shard>
#
# A cell is a directory + a live SQLite DB; copying it while a process writes
# corrupts it. So this refuses unless the registry says the cell is `suspended`
# (3.3) — it will run SUSPEND_CMD first if you give it one and re-check. Then it
# rsyncs twice (checksum, second pass catches anything that slipped in), verifies
# the copy (PRAGMA integrity_check + chat row counts), and ONLY THEN deletes the
# source. A failed rsync leaves the source untouched (rollback = do nothing).
#
# Env:
#   SHARD_ROOTS         comma-separated CELL_DATA_ROOT per shard, index = shard
#                       (default: /opt/platform/cells,/opt/platform-shard-1/cells)
#   SUSPEND_CMD          optional command that drains/suspends the cell; run only
#                       when the registry state is not already `suspended`
#   MIGRATE_FLAGS_FILE   optional router migrating-flags JSON; set on entry and
#                       cleared on exit so the router 503s the cell meanwhile
#   RSYNC_BIN / SQLITE_BIN  override binaries (fixture tests inject failures)
#
# Exit: 0 moved, 2 state/ranges refused, 3 rsync failed (source kept),
#       4 verification failed (source kept), 5 target differs from source
#       (source kept), 1 other.
#
# Run on the executor host (or in the executor pod) where both shard roots are
# local. Not a k8s Job: it reads/writes the hostPaths directly.

set -euo pipefail

email="${1:-}"
to_shard="${2:-}"
[ -n "$email" ] || { echo "usage: $0 <email> <to-shard>" >&2; exit 2; }
case "$to_shard" in ''|*[!0-9]*) echo "✗ <to-shard> must be a non-negative integer, got '$to_shard'" >&2; exit 2;; esac

SHARD_ROOTS="${SHARD_ROOTS:-/opt/platform/cells,/opt/platform-shard-1/cells}"
RSYNC_BIN="${RSYNC_BIN:-rsync}"
SQLITE_BIN="${SQLITE_BIN:-sqlite3}"

IFS=',' read -r -a roots <<< "$SHARD_ROOTS"
if [ "$to_shard" -ge "${#roots[@]}" ]; then
  echo "✗ to-shard $to_shard out of range: SHARD_ROOTS has ${#roots[@]} root(s)" >&2
  exit 2
fi
dst_root="${roots[$to_shard]}"
[ -n "$dst_root" ] || { echo "✗ to-shard $to_shard has an empty root" >&2; exit 2; }

# Same hash as gateway/spawner.js userIdFor: sha256(trim+lower)[:16]. Node is a
# platform dependency already; keeping one expression avoids a shell/node drift.
USER_ID="$(node -e 'const c=require("crypto");process.stdout.write(c.createHash("sha256").update(String(process.argv[1]).trim().toLowerCase()).digest("hex").slice(0,16))' "$email")"
NORM_EMAIL="$(printf '%s' "$email" | tr '[:upper:]' '[:lower:]' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"

registry_of() { echo "$1/cells-registry.db"; }
state_of() {
  local reg; reg="$(registry_of "$1")"
  [ -f "$reg" ] || { echo ""; return; }
  "$SQLITE_BIN" "$reg" "SELECT state FROM cell_registry WHERE cell_id='$USER_ID' LIMIT 1;" 2>/dev/null || true
}

# Locate the cell's current shard by finding the registry that knows it.
src_shard=""
src_state=""
for i in "${!roots[@]}"; do
  s="$(state_of "${roots[$i]}")"
  if [ -n "$s" ]; then src_shard="$i"; src_state="$s"; break; fi
done
if [ -z "$src_shard" ]; then
  echo "✗ no registry row for $NORM_EMAIL (cell $USER_ID) under any of: $SHARD_ROOTS" >&2
  exit 2
fi
if [ "$src_shard" = "$to_shard" ]; then
  echo "✗ cell $USER_ID is already on shard $to_shard" >&2
  exit 2
fi
src_root="${roots[$src_shard]}"
src_dir="$src_root/$USER_ID"
dst_dir="$dst_root/$USER_ID"

# 3.3: migration only from `suspended`. Drain first if we were given a way to.
if [ "$src_state" != "suspended" ] && [ -n "${SUSPEND_CMD:-}" ]; then
  echo "… draining cell $USER_ID (was '$src_state')"
  MIGRATE_EMAIL="$NORM_EMAIL" MIGRATE_USER_ID="$USER_ID" sh -c "$SUSPEND_CMD" || {
    echo "✗ suspend command failed; source kept" >&2; exit 1; }
  src_state="$(state_of "$src_root")"
fi
if [ "$src_state" != "suspended" ]; then
  echo "✗ refusing: cell $USER_ID is '$src_state', migration requires 'suspended'" >&2
  exit 2
fi
[ -d "$src_dir" ] || { echo "✗ registry says suspended but source dir is missing: $src_dir" >&2; exit 2; }
[ ! -e "$dst_dir" ] || { echo "✗ target already exists: $dst_dir" >&2; exit 2; }

MARKER=""
flags_edit() {
  MIGRATE_FLAGS_FILE="$MIGRATE_FLAGS_FILE" MIGRATE_EMAIL="$NORM_EMAIL" FLAGS_OP="$1" node -e '
    const fs = require("fs");
    const file = process.env.MIGRATE_FLAGS_FILE;
    const email = String(process.env.MIGRATE_EMAIL).trim().toLowerCase();
    const op = process.env.FLAGS_OP;
    let map = {};
    try {
      map = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT") {
        // Fail closed, never clobber: an unreadable flag file may be hiding
        // other cells. A "set" refuses the migration; a "clear" leaves it.
        console.warn(`migrating flags unreadable (${e.message}); leaving ${file} untouched`);
        process.exit(op === "set" ? 1 : 0);
      }
    }
    if (!map || typeof map !== "object" || Array.isArray(map)) {
      console.warn(`migrating flags malformed; leaving ${file} untouched`);
      process.exit(op === "set" ? 1 : 0);
    }
    if (op === "set") map[email] = true;
    else delete map[email];
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
  '
}
clear_flag() {
  [ -n "$MARKER" ] || return 0
  flags_edit clear || true
}
trap clear_flag EXIT
if [ -n "${MIGRATE_FLAGS_FILE:-}" ]; then
  # Read-modify-write so a concurrent migration's flag survives.
  mkdir -p "$(dirname "$MIGRATE_FLAGS_FILE")"
  flags_edit set
  MARKER=1
fi

mkdir -p "$dst_dir"
echo "… rsync pass 1: $src_dir → $dst_dir"
if ! "$RSYNC_BIN" -a --checksum "$src_dir/" "$dst_dir/"; then
  echo "✗ rsync failed; source kept, target left for inspection: $dst_dir" >&2; exit 3
fi
echo "… rsync pass 2 (catch stragglers)"
if ! "$RSYNC_BIN" -a --checksum "$src_dir/" "$dst_dir/"; then
  echo "✗ second rsync failed; source kept: $src_dir" >&2; exit 3
fi

src_db="$src_dir/data/data/app.db"
dst_db="$dst_dir/data/data/app.db"
[ -f "$dst_db" ] || { echo "✗ target app.db missing: $dst_db (source kept)" >&2; exit 4; }
integrity="$("$SQLITE_BIN" "$dst_db" 'PRAGMA integrity_check;' 2>&1 || true)"
if [ "$integrity" != "ok" ]; then
  echo "✗ target integrity_check failed: $integrity (source kept)" >&2; exit 4
fi
for table in chat_messages chat_sessions; do
  a="$("$SQLITE_BIN" "$src_db" "SELECT COUNT(*) FROM $table;" 2>/dev/null || echo '?')"
  b="$("$SQLITE_BIN" "$dst_db" "SELECT COUNT(*) FROM $table;" 2>/dev/null || echo '?')"
  if [ "$a" = "?" ] || [ "$b" = "?" ] || [ "$a" != "$b" ]; then
    echo "✗ $table row count differs (source=$a target=$b); source kept" >&2; exit 4
  fi
  echo "  $table: $a rows"
done

# Final gate before an irreversible delete: a dry-run walk must report NOTHING.
# Row counts and integrity_check cannot see an in-place edit (body changed,
# count equal), so compare the whole tree byte-for-byte. --delete also rejects
# a target that grew a file the source never had.
echo "… final verification: target must match source byte-for-byte"
if ! verify_out="$("$RSYNC_BIN" -n -a --checksum --delete --itemize-changes "$src_dir/" "$dst_dir/" 2>&1)"; then
  echo "✗ verification rsync failed: $verify_out (source kept)" >&2; exit 4
fi
if [ -n "$verify_out" ]; then
  echo "✗ target differs from source; source kept:" >&2
  printf '%s\n' "$verify_out" >&2
  exit 5
fi

echo "… deleting source $src_dir"
rm -rf "$src_dir"
echo "✓ migrated $NORM_EMAIL (cell $USER_ID) shard $src_shard → $to_shard"
echo "  next: point the shard override at shard $to_shard so new requests find it."
