#!/usr/bin/env node
// settle-collected.mjs — settle the collected batch once the snapshot CI is green.
//
// WHY: 24 ready tasks were re-judged `unknown` because their worktrees were
// collected into main and deleted; tide-regate judged dead directories. The
// `--merged <sha>` mode fixes the judge; this script runs it across the batch
// once the snapshot that CONTAINS the merges has a green CI run.
//
// HARD PRECONDITION (verification-chain-must-reach-the-judge): the snapshot CI
// verdict for the sha given on the command line MUST be green HERE, in this
// script — not asserted by the caller. A red/unfinished snapshot exits 2.
//
// USAGE
//   node scripts/settle-collected.mjs --snapshot <public-sha> [--ci-snapshot-base <sha>] [--dry-run]
//
// --ci-snapshot-base: forwarded verbatim to every `tide-regate --ci-snapshot`.
// tide-regate proves the snapshot base covers each task's collection commit
// (J ≤ B) and exits 2 per task when it does not; this flag is how a batch settle
// states its base explicitly (offline / mirror unreachable), instead of letting
// each call re-read it from GitHub. Absent = tide-regate reads the snapshot
// subject `snapshot: paas <ref> <sha>` itself. It must be a hex sha of a commit
// present in THIS repository (a ref like `gitee/main` moves, and an
// unresolvable sha leaves the proof unmakeable) — tide-regate refuses either.
//
// The change→commit map is derived, not hand-kept: for each ready task the
// latest commit on HEAD that touched its openspec/changes/<id>/ directory is
// its collection commit.

import { execFileSync } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");

const flags = process.argv.slice(2);
const arg = (n, d) => {
  const i = flags.indexOf(`--${n}`);
  return i >= 0 ? flags[i + 1] : d;
};
const has = (n) => flags.includes(`--${n}`);

const snapshot = arg("snapshot", null);
if (!snapshot) {
  console.error("usage: settle-collected.mjs --snapshot <public-sha> [--ci-snapshot-base <sha>] [--dry-run]");
  process.exit(2);
}
// gate-snapshot-pin-discipline 2.2: the batch may state the snapshot's base
// explicitly; tide-regate still proves J ≤ B per task and refuses (exit 2,
// no event, no settle) for any task the snapshot does not cover.
const ciSnapshotBase = arg("ci-snapshot-base", null);
// A present-but-valueless flag (`--ci-snapshot-base "$BASE"` with BASE unset)
// would read as "no base stated" and every regate would silently re-derive it
// (or refuse per task) while the batch still claims to have stated one. Refuse
// before any CI query / ledger read.
if (has("ci-snapshot-base") && (typeof ciSnapshotBase !== "string" || ciSnapshotBase.trim() === "" || ciSnapshotBase.startsWith("--"))) {
  console.error(`--ci-snapshot-base: missing value — expected a sha, got ${ciSnapshotBase === undefined || ciSnapshotBase === null ? "nothing" : JSON.stringify(ciSnapshotBase)}`);
  console.error("  remedy: pass --ci-snapshot-base <sha>, or omit the flag and let each regate read the snapshot subject");
  process.exit(2);
}
const dryRun = has("dry-run");
const dbFile = arg("db", process.env.TIDE_DB ?? path.join(process.env.HOME ?? "", ".facet", "tide.db"));
const repo = process.cwd();

// ── 1. CI is the judge: read the snapshot's CI verdict ourselves. ────────────
// `gh run list --commit` matches the FULL 40-char sha only; a short sha quietly
// returns [] and would read as "no run" (the same trap that silently broke
// several watchers on 2026-12-11). Resolve via the local snapshot repo or the
// API before querying.
let snapshotFull = String(snapshot);
if (snapshotFull.length < 40) {
  try {
    snapshotFull = execFileSync("git", ["-C", arg("snapshot-repo", "/tmp/snap-push"), "rev-parse", snapshot], { encoding: "utf8", timeout: 20_000 }).trim();
  } catch {
    try {
      snapshotFull = execFileSync("gh", ["api", `repos/FindDataTechnology/platform/commits/${snapshotFull}`, "--jq", ".sha"], { encoding: "utf8", timeout: 30_000 }).trim();
    } catch { /* leave as-is; the lookup below will say "no CI run" honestly */ }
  }
}
const runs = JSON.parse(
  execFileSync("gh", ["run", "list", "--repo", "FindDataTechnology/platform", "--commit", snapshotFull, "--json", "name,status,conclusion"], { encoding: "utf8", timeout: 60_000 }),
);
const ci = runs.find((r) => r.name === "CI");
if (!ci) {
  console.error(`no CI run found for snapshot ${snapshot} — not judging`);
  process.exit(2);
}
if (ci.status !== "completed" || ci.conclusion !== "success") {
  console.error(`snapshot ${snapshot} CI is ${ci.status}/${ci.conclusion} — refuse to settle on anything but green`);
  process.exit(2);
}
console.log(`✓ snapshot ${snapshot} CI success — settling the collected batch`);

// ── 2. Which ready tasks, and what is each one's collection commit? ──────────
const db = new Database(dbFile, { readonly: true });
const ready = db.prepare("SELECT task_id, change_id FROM task_ledger WHERE status = 'ready'").all();
db.close();

const shaOf = (file) => {
  const out = execFileSync("git", ["-C", repo, "log", "--format=%H", "-1", "HEAD", "--", file], { encoding: "utf8", timeout: 20_000 }).trim();
  return /^[0-9a-f]{40}$/.test(out) ? out : null;
};

let settled = 0;
let skipped = 0;
for (const t of ready) {
  if (!t.change_id) { skipped += 1; continue; }
  const sha = shaOf(`openspec/changes/${t.change_id}/`);
  if (!sha) {
    console.log(`  · ${t.task_id}: no collection commit (change dir never committed) — left ready`);
    skipped += 1;
    continue;
  }
  // Pin every regate's CI judge to THE verified snapshot: per-task fallback
  // reads the moving gitee/main, and a peer push mid-batch would strand half
  // the set on unknown (measured 2026-12-11: main moved 3× during one settle).
  const args = ["scripts/tide-regate.mjs", t.task_id, "--merged", sha, "--ci-snapshot", snapshotFull, "--role", "verifier", "--db", dbFile];
  if (ciSnapshotBase) args.push("--ci-snapshot-base", ciSnapshotBase);
  if (dryRun) args.push("--dry-run");
  try {
    const out = execFileSync(process.execPath, args, { encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] });
    const verdict = /→ verdict (\w+)/.exec(out)?.[1] ?? "?";
    console.log(`  · ${t.task_id} (${t.change_id} @ ${sha.slice(0, 9)}): ${verdict}`);
    if (verdict === "pass") settled += 1;
  } catch (err) {
    const out = `${err.stdout ?? ""}${err.stderr ?? ""}`;
    const verdict = /→ verdict (\w+)/.exec(out)?.[1] ?? `exit ${err.status}`;
    console.log(`  · ${t.task_id} (${t.change_id} @ ${sha.slice(0, 9)}): ${verdict}`);
  }
}
console.log(`${dryRun ? "(dry-run) " : ""}settled=${settled} skipped=${skipped}`);
