// Unit tests — cell cold-data offsite layer (steel-cells-cold-data-to-rustfs).
//
// Real temp dirs, real file bytes, real tar; the S3 seam is a fake that records
// calls (no bucket needed). The negative cases are the point: unreachable
// target must read `offsite_unavailable` (not "nothing cold"), prune must
// refuse an unverified archive, retention 0 must disable deletion, a symlink
// must never be archived (it would walk out of the cell root) — including a
// symlinked AREA ROOT, which used to be followed and made prune delete files
// outside the cell (review BLOCK A) — and an unreadable subtree must count
// into `skipped`, never read as "no cold data" (review BLOCK B).
//
// Lives in the unit shard lane (scripts/unit-shard.mjs::UNIT_DIRS →
// opt/platform) so CI actually runs it.
//
// Run: node --test opt/platform/cell-cold-data.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const {
  COLD_AREAS, archiveCellColdData, cutoffFor, objectKeyFor, planColdFiles, pruneLocal, readColdObject,
  retentionDays, coldTarget, targetConfigured, classifyDiskPressure, shouldArchiveOnPressure,
} = await import("../../../../opt/platform/cell-cold-data.js");
const { runOnce } = await import("../../../../opt/platform/cell-cold-data-cli.mjs");

const DAY = 86_400_000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cell-cold-test-"));
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Build a cell root with files of known ages under the cold areas + a hot store. */
function makeCell(id, { coldDays = 40, hotDays = 1 } = {}) {
  const root = path.join(tmp, id);
  const old = Date.now() - coldDays * DAY;
  const fresh = Date.now() - hotDays * DAY;
  fs.mkdirSync(path.join(root, "dsh", "sessions", "scope", "sess1"), { recursive: true });
  fs.writeFileSync(path.join(root, "dsh", "sessions", "scope", "sess1", "session.jsonl.zstd"), "transcript-old");
  fs.utimesSync(path.join(root, "dsh", "sessions", "scope", "sess1", "session.jsonl.zstd"), old / 1000, old / 1000);
  fs.writeFileSync(path.join(root, "dsh", "sessions", "scope", "sess1", "session.lock"), "lock-fresh");
  fs.utimesSync(path.join(root, "dsh", "sessions", "scope", "sess1", "session.lock"), fresh / 1000, fresh / 1000);
  fs.mkdirSync(path.join(root, "exports"), { recursive: true });
  fs.writeFileSync(path.join(root, "exports", "custody-old.zip"), "custody-old");
  fs.utimesSync(path.join(root, "exports", "custody-old.zip"), old / 1000, old / 1000);
  fs.mkdirSync(path.join(root, "workspace", "browser"), { recursive: true });
  fs.writeFileSync(path.join(root, "workspace", "browser", "step-0.png"), "png-old");
  fs.utimesSync(path.join(root, "workspace", "browser", "step-0.png"), old / 1000, old / 1000);
  // HOT: the sqlite index must never be a candidate even when its mtime is old.
  fs.mkdirSync(path.join(root, "data", "data"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", "data", "app.db"), "sqlite-hot");
  fs.utimesSync(path.join(root, "data", "data", "app.db"), old / 1000, old / 1000);
  return root;
}

const TARGET = { endpoint: "http://rustfs.test:9000", bucket: "fd-cold", region: "us-east-1", accessKey: "ak", secretKey: "sk" };

/** Fake S3 that records PUTs and answers listings from what it received. */
function fakeS3({ listOk = true } = {}) {
  const puts = new Map();
  return {
    puts,
    putFile: async (args) => {
      puts.set(args.key, { size: args.size, sha: args.sha256 });
      return { ok: true, status: 200 };
    },
    listObjects: async ({ prefix }) => {
      if (!listOk) return { ok: false, status: 503, error: "down", keys: [] };
      return { ok: true, status: 200, keys: [...puts.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ key: k, size: puts.get(k).size })) };
    },
  };
}

test("planColdFiles splits by mtime and never includes the hot SQLite index", () => {
  const root = makeCell("0123456789abcdef");
  const cutoffMs = Date.now() - 14 * DAY;
  const sessions = planColdFiles({ areaRoot: path.join(root, "dsh", "sessions"), cutoffMs });
  assert.deepEqual(sessions.files.map((f) => f.rel), [path.join("scope", "sess1", "session.jsonl.zstd")]);
  assert.equal(sessions.skipped, 0);
  // The whole cell: hot app.db is not under any cold area at all.
  const all = COLD_AREAS.flatMap((a) => planColdFiles({ areaRoot: path.join(root, a.rel), cutoffMs }).files.map((f) => f.rel));
  assert.ok(!all.some((r) => r.endsWith("app.db")), "hot sqlite must never be a cold candidate");
  assert.equal(all.length, 3);
});

test("a symlink inside a cold area is skipped, not followed", () => {
  const root = makeCell("fedcba9876543210");
  const outside = path.join(tmp, "outside-secret.txt");
  fs.writeFileSync(outside, "must-not-be-archived");
  fs.utimesSync(outside, (Date.now() - 40 * DAY) / 1000, (Date.now() - 40 * DAY) / 1000);
  fs.symlinkSync(outside, path.join(root, "exports", "escape.zip"));
  const plan = planColdFiles({ areaRoot: path.join(root, "exports"), cutoffMs: Date.now() - 14 * DAY });
  assert.ok(!plan.files.some((f) => f.rel === "escape.zip"));
  assert.equal(plan.skipped, 1);
});

test("a symlinked cold-area ROOT is refused as a whole, not followed (review BLOCK A)", async () => {
  // cell/exports -> outside/ means every "file under exports" actually lives
  // outside the cell; archiving it and then pruning would DELETE outside files.
  const root = path.join(tmp, "abcdefabcdefabcd");
  fs.mkdirSync(root, { recursive: true });
  const outsideDir = path.join(tmp, "outside-exports-abcdef");
  fs.mkdirSync(outsideDir, { recursive: true });
  const victim = path.join(outsideDir, "customer-data.zip");
  fs.writeFileSync(victim, "outside-the-cell");
  fs.utimesSync(victim, (Date.now() - 40 * DAY) / 1000, (Date.now() - 40 * DAY) / 1000);
  fs.symlinkSync(outsideDir, path.join(root, "exports"), "dir");

  const plan = planColdFiles({ areaRoot: path.join(root, "exports"), cutoffMs: Date.now() - 14 * DAY });
  assert.deepEqual(plan.files, [], "a symlinked area root must contribute no candidates");
  assert.ok(plan.skipped >= 1, "the refused root must count into skipped");

  // End to end: the archive must not discover the outside file either, and the
  // outside file must still exist afterwards.
  const s3 = fakeS3();
  const out = await archiveCellColdData({ cellId: "abcdefabcdefabcd", cellRoot: root, target: TARGET, nowMs: Date.now(), days: 14, putFile: s3.putFile, listObjects: s3.listObjects });
  assert.equal(out.reason, "no_cold_files", "only the symlinked area had old files; it must not be archived");
  assert.ok(out.skipped >= 1);
  assert.equal(fs.existsSync(victim), true, "outside file must survive");
});

test("pruneLocal refuses selection entries that resolve outside the archived cell root", async () => {
  const root = makeCell("1212121212121212");
  const s3 = fakeS3();
  const archived = await archiveCellColdData({ cellId: "1212121212121212", cellRoot: root, target: TARGET, nowMs: Date.now(), days: 14, putFile: s3.putFile, listObjects: s3.listObjects });
  assert.equal(archived.ok, true, JSON.stringify(archived));
  // Defense in depth: even a tampered/raced selection cannot unlink out of tree.
  const outside = path.join(tmp, "prune-victim-1212.txt");
  fs.writeFileSync(outside, "must-survive-prune");
  archived.selection[0].files.push({ abs: outside, size: 9 });
  const pruned = pruneLocal({ archiveResult: archived, days: 14 });
  assert.equal(fs.existsSync(outside), true, "outside file must never be deleted by prune");
  assert.equal(pruned.refused, 1);
  assert.equal(pruned.deleted, 3, "legit archived files still prune");
});

test("pruneLocal refuses a verified archive that does not name its cell root", () => {
  const outside = path.join(tmp, "no-root-victim.txt");
  fs.writeFileSync(outside, "x");
  const pruned = pruneLocal({ archiveResult: { ok: true, verified: true, selection: [{ areaId: "exports", files: [{ abs: outside, size: 1 }] }] }, days: 14 });
  assert.equal(pruned.deleted, 0);
  assert.equal(pruned.reason, "cell_root_unknown");
  assert.equal(fs.existsSync(outside), true);
});

test("an unreadable subtree counts into skipped, never reads as 'no cold data' (review BLOCK B)", (t) => {
  if (process.getuid?.() === 0) { t.skip("root bypasses chmod 000"); return; }
  const root = path.join(tmp, "1313131313131313");
  const sessions = path.join(root, "dsh", "sessions", "scope", "sess1");
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(sessions, "session.jsonl.zstd"), "old");
  fs.utimesSync(path.join(sessions, "session.jsonl.zstd"), (Date.now() - 40 * DAY) / 1000, (Date.now() - 40 * DAY) / 1000);
  const locked = path.join(root, "dsh", "sessions", "scope");
  fs.chmodSync(locked, 0o000);
  try {
    const plan = planColdFiles({ areaRoot: path.join(root, "dsh", "sessions"), cutoffMs: Date.now() - 14 * DAY });
    assert.deepEqual(plan.files, []);
    assert.ok(plan.skipped >= 1, "an unreadable directory must be counted, not silently dropped");
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

test("a missing cold area is an honest empty, not a skip", () => {
  // ENOENT is "the area is not there", not a refusal — a cell without exports
  // must not report skipped counts forever.
  const root = path.join(tmp, "1414141414141414");
  fs.mkdirSync(root, { recursive: true });
  const plan = planColdFiles({ areaRoot: path.join(root, "exports"), cutoffMs: Date.now() - 14 * DAY });
  assert.deepEqual(plan.files, []);
  assert.equal(plan.skipped, 0);
});

test("archive PUTs one object, verifies via listing, and prune deletes only the archived set", async () => {
  const root = makeCell("1111111111111111");
  const s3 = fakeS3();
  const nowMs = Date.now();
  const archived = await archiveCellColdData({ cellId: "1111111111111111", cellRoot: root, target: TARGET, nowMs, days: 14, putFile: s3.putFile, listObjects: s3.listObjects });
  assert.equal(archived.ok, true, JSON.stringify(archived));
  assert.equal(archived.verified, true);
  assert.equal(archived.files, 3);
  assert.match(archived.key, /^cell-cold-data\/1111111111111111\/\d{4}-\d{2}-\d{2}\//);
  assert.equal(s3.puts.size, 1);

  const pruned = pruneLocal({ archiveResult: archived, days: 14 });
  assert.equal(pruned.deleted, 3);
  assert.equal(fs.existsSync(path.join(root, "dsh", "sessions", "scope", "sess1", "session.jsonl.zstd")), false);
  // Fresh lock + hot db survive.
  assert.equal(fs.existsSync(path.join(root, "dsh", "sessions", "scope", "sess1", "session.lock")), true);
  assert.equal(fs.existsSync(path.join(root, "data", "data", "app.db")), true);
});

test("unreachable RustFS is offsite_unavailable — never no_cold_files, never a fake archive", async () => {
  const root = makeCell("2222222222222222");
  const nowMs = Date.now();
  const out = await archiveCellColdData({
    cellId: "2222222222222222",
    cellRoot: root,
    target: TARGET,
    nowMs,
    days: 14,
    putFile: async () => ({ ok: false, status: 0, error: "ECONNREFUSED" }),
    listObjects: async () => ({ ok: false, status: 0, keys: [] }),
  });
  assert.equal(out.ok, false);
  assert.equal(out.reason, "offsite_unavailable");
  assert.equal(fs.existsSync(path.join(root, "dsh", "sessions", "scope", "sess1", "session.jsonl.zstd")), true, "failed archive must not touch local files");
});

test("a PUT 200 that the listing cannot confirm is verify_failed and blocks prune", async () => {
  const root = makeCell("3333333333333333");
  const archived = await archiveCellColdData({
    cellId: "3333333333333333",
    cellRoot: root,
    target: TARGET,
    nowMs: Date.now(),
    days: 14,
    putFile: async () => ({ ok: true, status: 200 }),
    listObjects: async () => ({ ok: true, status: 200, keys: [] }), // object absent
  });
  assert.equal(archived.ok, false);
  assert.equal(archived.reason, "verify_failed");
  const pruned = pruneLocal({ archiveResult: archived, days: 14 });
  assert.equal(pruned.deleted, 0);
  assert.equal(pruned.reason, "archive_not_verified");
  assert.equal(fs.existsSync(path.join(root, "exports", "custody-old.zip")), true);
});

test("retention window 0 disables pruning entirely (rollback switch)", async () => {
  const root = makeCell("4444444444444444");
  const s3 = fakeS3();
  const archived = await archiveCellColdData({
    cellId: "4444444444444444",
    cellRoot: root,
    target: TARGET,
    nowMs: Date.now(),
    days: 0,
    putFile: s3.putFile,
    listObjects: s3.listObjects,
  });
  // days 0 means "keep everything local": cutoff is Infinity so nothing is
  // selected → no upload churn, nothing deleted.
  assert.equal(archived.files, 0);
  assert.equal(archived.reason, "no_cold_files");
  const pruned = pruneLocal({ archiveResult: archived, days: 0 });
  assert.equal(pruned.deleted, 0);
  assert.equal(pruned.reason, "retention_disabled");
  assert.equal(fs.existsSync(path.join(root, "exports", "custody-old.zip")), true);
});

test("no cold files is a clean no-op, not offsite_unavailable", async () => {
  const root = path.join(tmp, "5555555555555555");
  fs.mkdirSync(path.join(root, "exports"), { recursive: true });
  const out = await archiveCellColdData({ cellId: "5555555555555555", cellRoot: root, target: TARGET, nowMs: Date.now(), days: 14 });
  assert.equal(out.ok, true);
  assert.equal(out.reason, "no_cold_files");
  assert.equal(out.files, 0);
});

test("unconfigured target is explicit, and prune refuses without a verified archive", async () => {
  const root = makeCell("6666666666666666");
  const saved = { ...process.env };
  for (const k of ["CELL_COLD_S3_ENDPOINT", "CUSTODY_S3_ENDPOINT", "MEETING_RECORDING_ENDPOINT", "CELL_COLD_S3_BUCKET", "CUSTODY_S3_BUCKET", "MEETING_RECORDING_BUCKET", "CELL_COLD_S3_ACCESS_KEY", "CUSTODY_S3_ACCESS_KEY", "MEETING_RECORDING_ACCESS_KEY", "CELL_COLD_S3_SECRET_KEY", "CUSTODY_S3_SECRET_KEY", "MEETING_RECORDING_SECRET_KEY"]) delete process.env[k];
  try {
    assert.equal(targetConfigured(coldTarget()), false);
    const out = await archiveCellColdData({ cellId: "6666666666666666", cellRoot: root, target: coldTarget(), nowMs: Date.now(), days: 14 });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "offsite_unconfigured");
  } finally {
    process.env = saved;
  }
  const pruned = pruneLocal({ archiveResult: { ok: true, verified: false }, days: 14 });
  assert.equal(pruned.deleted, 0);
  assert.equal(fs.existsSync(path.join(root, "exports", "custody-old.zip")), true);
});

test("object keys sort chronologically and retention knob reads env", () => {
  const early = objectKeyFor({ cellId: "a1b2c3d4e5f60718", stamp: new Date("2026-12-01T00:00:00Z") });
  const late = objectKeyFor({ cellId: "a1b2c3d4e5f60718", stamp: new Date("2026-12-12T00:00:00Z") });
  assert.ok(early < late, `${early} < ${late}`);
  assert.match(early, /^cell-cold-data\/a1b2c3d4e5f60718\/2026-12-01\/20261201T0000Z\.tar\.gz$/);
  assert.equal(retentionDays({ CELL_COLD_RETENTION_DAYS: "3" }), 3);
  assert.equal(retentionDays({ CELL_COLD_RETENTION_DAYS: "0" }), 0);
  assert.equal(retentionDays({}), 14);
  // An empty/whitespace value is UNSET — Number("") === 0 used to turn a blank
  // env var into the "all local" rollback and silently stop archiving.
  assert.equal(retentionDays({ CELL_COLD_RETENTION_DAYS: "" }), 14);
  assert.equal(retentionDays({ CELL_COLD_RETENTION_DAYS: "  " }), 14);
  assert.equal(cutoffFor({ nowMs: 0, days: 0 }), Number.NEGATIVE_INFINITY);
  assert.equal(cutoffFor({ nowMs: 0, days: 3 }), -3 * DAY);
});

test("disk pressure fires near/over on realistic ratios and the gate honours force", () => {
  const mk = (freeRatio) => ({ statfs: () => ({ blocks: 1000, bsize: 4096, bavail: Math.round(1000 * freeRatio) }) });
  assert.equal(classifyDiskPressure({ ...mk(0.5), rootPath: "/x" }).state, "ok");
  assert.equal(classifyDiskPressure({ ...mk(0.2), rootPath: "/x" }).state, "near");
  assert.equal(classifyDiskPressure({ ...mk(0.05), rootPath: "/x" }).state, "over");
  assert.equal(shouldArchiveOnPressure({ state: "ok" }), false);
  assert.equal(shouldArchiveOnPressure({ state: "ok" }, { force: true }), true);
  assert.equal(shouldArchiveOnPressure({ state: "over" }), true);
});

test("real tar round-trip: archive is restorable, entries are the originals' absolute paths", async () => {
  const root = makeCell("7777777777777777");
  const s3 = fakeS3();
  // Use the shipped default tar, not a fake: this is the one test that proves
  // the archive is a real tarball, not an empty file with a right name.
  const archived = await archiveCellColdData({ cellId: "7777777777777777", cellRoot: root, target: TARGET, nowMs: Date.now(), days: 14, putFile: s3.putFile, listObjects: s3.listObjects, keepArchive: true });
  assert.equal(archived.ok, true);
  const candidates = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("cell-cold-7777777777777777-") && f.endsWith(".tar.gz"));
  assert.ok(candidates.length >= 1, "archive file must exist on disk");
  const newest = candidates.sort().at(-1);
  const tarPath = path.join(os.tmpdir(), newest);
  // Listing the archive must name the ORIGINAL paths (no staging copies).
  const list = spawnSync("tar", ["tzf", tarPath], { encoding: "utf8" });
  assert.equal(list.status, 0, String(list.stderr));
  assert.ok(list.stdout.includes("session.jsonl.zstd"), "transcript entry present");
  assert.ok(list.stdout.includes("custody-old.zip"), "export entry present");
  assert.ok(list.stdout.includes("step-0.png"), "browser artifact entry present");
  // Every entry is an absolute path under the cell root — the originals
  // themselves, never a staging copy.
  const entries = list.stdout.split("\n").filter(Boolean);
  assert.ok(entries.length > 0);
  for (const e of entries) assert.ok(e.startsWith(`${root}/`), `entry not an original: ${e}`);
  // Entries are ABSOLUTE original paths, so the restore drill extracts to
  // stdout (a real restore would rewrite the prefix; that is the caller's
  // decision, and the archive stays self-describing either way).
  const one = spawnSync("tar", ["xzOf", tarPath, `${root}/exports/custody-old.zip`], { encoding: "utf8" });
  assert.equal(one.status, 0, String(one.stderr));
  assert.equal(one.stdout, "custody-old");
  fs.rmSync(tarPath, { force: true });
});

test("archive checksum is the sha256 of the real tar bytes", async () => {
  const root = makeCell("8888888888888888");
  let seen = null;
  await archiveCellColdData({
    cellId: "8888888888888888",
    cellRoot: root,
    target: TARGET,
    nowMs: Date.now(),
    days: 14,
    keepArchive: true,
    putFile: async (args) => { seen = args; return { ok: true, status: 200 }; },
    listObjects: async ({ prefix }) => ({ ok: true, status: 200, keys: [{ key: prefix }] }),
  });
  const candidates = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("cell-cold-8888888888888888-") && f.endsWith(".tar.gz")).sort();
  const file = path.join(os.tmpdir(), candidates.at(-1));
  const bytes = fs.readFileSync(file);
  assert.equal(seen.sha256, crypto.createHash("sha256").update(bytes).digest("hex"));
  assert.equal(seen.size, bytes.length);
  fs.rmSync(file, { force: true });
});

test("read-back: present / absent / offsite_unavailable are three distinct answers", async () => {
  const key = "cell-cold-data/a1b2c3d4e5f60718/2026-12-01/20261201T0000Z.tar.gz";
  const present = await readColdObject({ key, target: TARGET, getObject: async () => ({ ok: true, status: 200, body: Buffer.from("bytes") }) });
  assert.equal(present.status, "present");
  assert.equal(present.body.toString(), "bytes");

  const absent = await readColdObject({ key, target: TARGET, getObject: async () => ({ ok: false, status: 404 }) });
  assert.equal(absent.status, "absent");

  // The honesty case the spec names: a store we could not ask is NOT "gone".
  for (const answer of [{ ok: false, status: 0, error: "ECONNREFUSED" }, { ok: false, status: 503 }, { ok: false, status: 403 }]) {
    const out = await readColdObject({ key, target: TARGET, getObject: async () => answer });
    assert.equal(out.status, "offsite_unavailable", JSON.stringify(answer));
  }
});

test("read-back on an unconfigured target is offsite_unavailable, never absent", async () => {
  const saved = { ...process.env };
  for (const k of ["CELL_COLD_S3_ENDPOINT", "CUSTODY_S3_ENDPOINT", "MEETING_RECORDING_ENDPOINT"]) delete process.env[k];
  try {
    const out = await readColdObject({ key: "k", target: coldTarget(), getObject: async () => ({ ok: false, status: 404 }) });
    assert.equal(out.status, "offsite_unavailable");
    assert.equal(out.reason, "offsite_unconfigured");
  } finally {
    process.env = saved;
  }
});

test("read-back retries a transient 5xx once and still says offsite_unavailable after giving up", async () => {
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    return calls === 1 ? { ok: false, status: 503 } : { ok: true, status: 200, body: Buffer.from("x") };
  };
  const out = await readColdObject({ key: "k", target: TARGET, getObject: flaky, retryDelayMs: 1 });
  assert.equal(out.status, "present");
  assert.equal(calls, 2);

  let always = 0;
  const down = async () => { always += 1; return { ok: false, status: 503 }; };
  const gone = await readColdObject({ key: "k", target: TARGET, getObject: down, retries: 1, retryDelayMs: 1 });
  assert.equal(gone.status, "offsite_unavailable");
  assert.equal(always, 2);
  // A 404 is definitive: never retried, never conflated with a store outage.
  let hits = 0;
  const absent = await readColdObject({ key: "k", target: TARGET, getObject: async () => { hits += 1; return { ok: false, status: 404 }; }, retryDelayMs: 1 });
  assert.equal(absent.status, "absent");
  assert.equal(hits, 1);
});

test("refuses to archive when temp space cannot hold the input (eviction guard)", async () => {
  const root = makeCell("9999999999999999");
  const out = await archiveCellColdData({
    cellId: "9999999999999999",
    cellRoot: root,
    target: TARGET,
    nowMs: Date.now(),
    days: 14,
    statfs: () => ({ blocks: 1000, bsize: 4096, bavail: 0 }),
    putFile: async () => { throw new Error("must not PUT"); },
    listObjects: async () => ({ ok: true, status: 200, keys: [] }),
  });
  assert.equal(out.ok, false);
  assert.equal(out.reason, "insufficient_temp_space");
  assert.ok(out.needBytes > 0);
  assert.equal(fs.existsSync(path.join(root, "exports", "custody-old.zip")), true);
});

// ── CLI argument validation + exit-code mapping (review should-fix 1/2/8) ──

function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CELL_COLD_S3_|CUSTODY_S3_|MEETING_RECORDING_)/.test(k)) delete env[k];
  return env;
}

test("runOnce rejects a cell id that would escape cellsRoot, and a non-numeric --days", async () => {
  const out = await runOnce({ cellsRoot: tmp, cellId: "../../etc", force: true, days: 14 });
  assert.equal(out.ok, false);
  assert.equal(out.reason, "invalid_cell_id");

  const badDays = await runOnce({ cellsRoot: tmp, cellId: "1111111111111111", force: true, days: Number.NaN });
  assert.equal(badDays.ok, false);
  assert.equal(badDays.reason, "invalid_days");
});

test("CLI exit codes: 2 = unconfigured target, 1 = bad usage, and an invalid --cell never archives", () => {
  const cli = path.resolve(HERE, "../../../../opt/platform/cell-cold-data-cli.mjs");
  const env = cleanEnv();
  const unconfigured = spawnSync(process.execPath, [cli], { env, encoding: "utf8", timeout: 30_000 });
  assert.equal(unconfigured.status, 2, unconfigured.stdout + unconfigured.stderr);

  const badCell = spawnSync(process.execPath, [cli, "--cell", "../../etc", "--force"], { env, encoding: "utf8", timeout: 30_000 });
  assert.equal(badCell.status, 1, badCell.stdout + badCell.stderr);
  assert.match(badCell.stdout, /invalid_cell_id/);
});
