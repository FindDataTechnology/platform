// ── Cell cold data → RustFS offsite (openspec: steel-cells-cold-data-to-rustfs) ─
//
// The node disk carries BOTH image cache and hot data on cheap nodes; one Steel
// pod (Chromium images ≈7G) sharing a 30G node with 48 cells is how 2026-12-10's
// ephemeral-storage eviction happened. The hot stores MUST stay local (a SQLite
// file is mmap'd by the cell process, and moving it breaks reads mid-flight),
// but the COLD half — session transcripts, exports, browser-lane artifacts,
// knowledge backups — is "written once, read rarely" and belongs off the node.
//
// This module is that offsite layer; it never replaces the local one:
//
//   plan  → which files under a cold area are older than the retention window
//           (pure; the caller's clock is the only time source)
//   archive → tar+gzip one cell's cold set, PUT it to RustFS via lib/s3.js
//           (the hand-rolled SigV4 channel that already speaks to the live
//           RustFS), then VERIFY with a real listing — a 200 from PUT is the
//           server's word, a listing is the bucket's)
//   prune → delete local copies ONLY when the caller supplies proof the archive
//           landed (`verify` result); a window of 0 disables all deletion
//
// Honesty rules the caller can rely on:
//   · RustFS unreachable is `offsite_unavailable` — never "no cold data" and
//     never a silent empty archive;
//   · a prune never runs on an archive that did not list back;
//   · an unconfigured target is an explicit local-only no-op, not a fake green.

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { s3GetObject, s3ListObjects, s3PutFile } from "../../lib/s3.js";

// tar is spawned through createRequire so this file stays ESM and `tar` can be
// injected in tests without a process boundary.
const requireSync = createRequire(import.meta.url);

// The three cold areas under one cell root, by the names the cell layout and
// the readers already use (docs/platform-db-readme.md, lib/browser-lane-artifacts.js,
// server/custody-export.js). Hot stores (`data/data/`, `data/trace.db`) are
// deliberately absent — they are never candidates.
export const COLD_AREAS = Object.freeze([
  { id: "sessions", rel: path.join("dsh", "sessions"), contentType: "application/gzip" },
  { id: "exports", rel: "exports", contentType: "application/gzip" },
  { id: "browser", rel: path.join("workspace", "browser"), contentType: "application/gzip" },
]);

export const DEFAULT_RETENTION_DAYS = 14;
const DAY_MS = 86_400_000;

/** Retention window in days; 0 (or anything non-positive) disables pruning. */
export function retentionDays(env = process.env) {
  const raw = env?.CELL_COLD_RETENTION_DAYS;
  // "" must mean UNSET, not 0: Number("") === 0, and 0 is the "all local"
  // rollback switch — a blank env var would silently stop archiving.
  if (raw === undefined || raw === null || String(raw).trim() === "") return DEFAULT_RETENTION_DAYS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_RETENTION_DAYS;
}

/** Offsite target: CELL_COLD_S3_* first, then the deployment's custody/recording store. */
export function coldTarget(env = process.env) {
  const pick = (...names) => names.map((n) => env[n]).find(Boolean) || "";
  return {
    endpoint: pick("CELL_COLD_S3_ENDPOINT", "CUSTODY_S3_ENDPOINT", "MEETING_RECORDING_ENDPOINT"),
    bucket: pick("CELL_COLD_S3_BUCKET", "CUSTODY_S3_BUCKET", "MEETING_RECORDING_BUCKET"),
    region: pick("CELL_COLD_S3_REGION", "CUSTODY_S3_REGION", "MEETING_RECORDING_REGION") || "us-east-1",
    accessKey: pick("CELL_COLD_S3_ACCESS_KEY", "CUSTODY_S3_ACCESS_KEY", "MEETING_RECORDING_ACCESS_KEY"),
    secretKey: pick("CELL_COLD_S3_SECRET_KEY", "CUSTODY_S3_SECRET_KEY", "MEETING_RECORDING_SECRET_KEY"),
  };
}

export function targetConfigured(target = coldTarget()) {
  return Boolean(target.endpoint && target.bucket && target.accessKey && target.secretKey);
}

// ── planning (pure) ────────────────────────────────────────────────────────

/**
 * Files under one cold area older than `cutoffMs`. `walk` is injected so the
 * planner is testable without a filesystem; the shipped walker lstat()s every
 * entry (a symlink is NEVER followed — a cold archive must not walk out of the
 * cell root, and `cp`-style tooling has been bitten by this).
 *
 * Returns `{ files: [{ rel, abs, size, mtimeMs }], skipped: n }` where `rel` is
 * relative to the AREA root and `abs` is the file's real path. `skipped` counts
 * entries the walker refused (symlinks, unreadable), so a re-run can report the
 * gap instead of pretending the area was empty.
 */
export function planColdFiles({ areaRoot, cutoffMs, walk = walkFiles }) {
  const found = walk(areaRoot);
  const files = [];
  let skipped = 0;
  for (const f of found) {
    if (f.symlink || f.skipped) { skipped += 1; continue; }
    if (!Number.isFinite(f.mtimeMs)) { skipped += 1; continue; }
    if (f.mtimeMs >= cutoffMs) continue; // still inside the hot window
    files.push({ rel: f.rel, abs: f.abs, size: f.size, mtimeMs: f.mtimeMs });
  }
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files, skipped };
}

/** Recursive walker: every regular file under `root`, symlinks flagged not followed. */
export function walkFiles(root) {
  const out = [];
  const visit = (dir, relBase) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      // ENOENT means the area simply is not there — an honest empty. Anything
      // else (EACCES/EPERM…) is a subtree we were REFUSED; reporting it as
      // "no files" would be the exact lie the spec forbids, so it becomes a
      // sentinel the planner counts into skipped.
      if (e?.code !== "ENOENT") out.push({ rel: relBase || ".", abs: dir, size: 0, mtimeMs: NaN, skipped: true });
      return;
    }
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      const rel = relBase ? path.join(relBase, ent.name) : ent.name;
      let st;
      try {
        st = fs.lstatSync(abs);
      } catch (e) {
        if (e?.code !== "ENOENT") out.push({ rel, abs, size: 0, mtimeMs: NaN, skipped: true });
        continue;
      }
      if (st.isSymbolicLink()) {
        out.push({ rel, abs, size: 0, mtimeMs: NaN, symlink: true });
        continue;
      }
      if (st.isDirectory()) { visit(abs, rel); continue; }
      if (!st.isFile()) continue;
      out.push({ rel, abs, size: st.size, mtimeMs: st.mtimeMs, symlink: false });
    }
  };
  // The AREA ROOT itself may be a symlink (cell/exports -> outside): following
  // it would make every "cold file" live outside the cell and let prune unlink
  // them. Refuse the whole area instead.
  let rootSt;
  try {
    rootSt = fs.lstatSync(root);
  } catch (e) {
    if (e?.code !== "ENOENT") out.push({ rel: ".", abs: root, size: 0, mtimeMs: NaN, skipped: true });
    return out;
  }
  if (rootSt.isSymbolicLink()) {
    out.push({ rel: ".", abs: root, size: 0, mtimeMs: NaN, symlink: true });
    return out;
  }
  visit(root, "");
  return out;
}

/** Cutoff instant for a retention window ending at `nowMs`. Window 0 = "all local": nothing is ever cold enough, so nothing is archived or deleted. */
export function cutoffFor({ nowMs = Date.now(), days = DEFAULT_RETENTION_DAYS } = {}) {
  if (!(days > 0)) return Number.NEGATIVE_INFINITY; // rollback: every file stays "hot"
  return nowMs - days * DAY_MS;
}

// ── archive + verify + prune (IO; every seam injectable) ───────────────────

const sha256file = (file) =>
  new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    const s = fs.createReadStream(file);
    s.on("data", (c) => h.update(c));
    s.on("error", reject);
    s.on("end", () => resolve(h.digest("hex")));
  });

/**
 * tar+gzip a selection straight from the original files — NO staging copies.
 * A staging tree doubles the write on the very disk the archiver exists to
 * relieve; on 2026-12-12 that pushed cheap-7 over its eviction line while this
 * drill ran. Entry names stay the files' absolute paths (`-P`), so an archive
 * is self-describing: you can tell which cell and area every entry came from.
 *
 * `tarDir`/`spawnTar` are injectable; the default shells out to the `tar` CLI
 * (present in the runtime image and on macOS).
 */
export function archiveSelection({ selections, outFile, spawnTar = defaultSpawnTar, listDir = os.tmpdir() }) {
  const listFile = path.join(listDir, `cell-cold-list-${process.pid}-${Date.now()}.txt`);
  const abs = [];
  for (const sel of selections) for (const f of sel.files) abs.push(f.abs);
  if (abs.length === 0) throw new Error("archiveSelection needs at least one file");
  fs.writeFileSync(listFile, `${abs.join("\n")}\n`);
  try {
    // -P keeps absolute entry names; --no-recursion makes the list exact;
    // -T reads it. gzip is tar's own -z.
    spawnTar(["czf", outFile, "-P", "--no-recursion", "-T", listFile]);
  } finally {
    fs.rmSync(listFile, { force: true });
  }
}

function defaultSpawnTar(args) {
  const { spawnSync } = requireSync("node:child_process");
  const r = spawnSync("tar", args, { encoding: "utf8", timeout: 900_000 });
  if (r.status !== 0) throw new Error(`tar failed: ${String(r.stderr || r.status).slice(0, 300)}`);
}

/**
 * Object key for one cell-day archive. Zero-padded date + timestamp so keys
 * sort chronologically inside a prefix (the operator drill greps them in `ls`).
 */
export function objectKeyFor({ cellId, stamp = new Date() }) {
  const iso = stamp.toISOString(); // 2026-12-12T11:29:00.000Z
  const day = iso.slice(0, 10);
  const compact = iso.slice(0, 16).replace(/[-:]/g, ""); // 20261212T1129
  return `cell-cold-data/${safeSeg(cellId)}/${day}/${compact}Z.tar.gz`;
}

/** Filesystem-safe segment for a cell id / key part. */
export function safeSeg(value) {
  return String(value ?? "unknown")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120) || "unknown";
}

/**
 * Archive one cell's cold set to RustFS and prove it landed.
 *
 * `{ ok: true, key, bytes, sha256, files, verified, listed }` on success.
 * `{ ok: false, reason: "offsite_unavailable" | "no_cold_files" | ..., ... }`
 * otherwise — `offsite_unavailable` distinguishes "RustFS said no" from
 * "there was nothing cold", which is the one distinction the spec demands.
 */
export async function archiveCellColdData({
  cellId,
  cellRoot,
  target = coldTarget(),
  nowMs = Date.now(),
  days = retentionDays(),
  putFile = s3PutFile,
  listObjects = s3ListObjects,
  spawnTar = defaultSpawnTar,
  keepArchive = false,
  statfs = defaultStatfs,
} = {}) {
  if (!cellId) throw new Error("archiveCellColdData needs cellId");
  if (!cellRoot) throw new Error("archiveCellColdData needs cellRoot");
  const cutoffMs = cutoffFor({ nowMs, days });
  const selections = [];
  let skipped = 0;
  for (const area of COLD_AREAS) {
    const areaRoot = path.join(cellRoot, area.rel);
    const plan = planColdFiles({ areaRoot, cutoffMs });
    skipped += plan.skipped;
    if (plan.files.length) selections.push({ areaId: area.id, files: plan.files });
  }
  const fileCount = selections.reduce((n, s) => n + s.files.length, 0);
  if (fileCount === 0) return { ok: true, key: null, files: 0, skipped, reason: "no_cold_files" };

  if (!targetConfigured(target)) return { ok: false, reason: "offsite_unconfigured", files: fileCount, skipped };

  // The archive itself needs temp space roughly equal to the input (gzip of
  // already-compressed transcripts barely shrinks). Refusing up front beats
  // filling the disk the archiver exists to relieve: on 2026-12-12 a drill on
  // an 83%-full node contributed to that node's DiskPressure eviction.
  const st = statfs(os.tmpdir());
  const avail = Number(st.bavail) * Number(st.bsize);
  const inputBytes = selections.reduce((n, s) => n + s.files.reduce((m, f) => m + (f.size || 0), 0), 0);
  if (Number.isFinite(avail) && avail < inputBytes) {
    return { ok: false, reason: "insufficient_temp_space", files: fileCount, skipped, needBytes: inputBytes, availBytes: avail };
  }

  const key = objectKeyFor({ cellId, stamp: new Date(nowMs) });
  const archivePath = path.join(os.tmpdir(), `cell-cold-${safeSeg(cellId)}-${nowMs}.tar.gz`);
  try {
    archiveSelection({ selections, outFile: archivePath, spawnTar });
    const size = fs.statSync(archivePath).size;
    const sha256 = await sha256file(archivePath);
    const put = await putFile({
      ...target,
      key,
      filePath: archivePath,
      sha256,
      size,
      contentType: "application/gzip",
    });
    if (!put?.ok) {
      return { ok: false, reason: "offsite_unavailable", status: put?.status ?? 0, error: put?.error, key, files: fileCount, skipped };
    }
    // The listing is the judge: a PUT 200 is the server's word, an object in
    // the listing is the bucket's. An unverifiable archive is NOT a success —
    // and the caller must not prune on it.
    const listed = await listObjects({ ...target, prefix: key });
    const verified = Boolean(listed?.ok && listed.keys?.some((k) => k.key === key));
    if (!verified) {
      return { ok: false, reason: "verify_failed", status: listed?.status ?? 0, error: listed?.error, key, files: fileCount, skipped };
    }
    // The exact selection rides on the result: prune deletes ONLY what this
    // archive covered. Re-planning at prune time would delete files that aged
    // into the window after the upload — never archived, gone.
    const selection = selections.map((s) => ({ areaId: s.areaId, files: s.files.map((f) => ({ abs: f.abs, size: f.size })) }));
    return { ok: true, key, bytes: size, sha256, files: fileCount, skipped, verified, listed: listed.keys.length, selection, cellRoot: path.resolve(cellRoot) };
  } finally {
    if (!keepArchive) fs.rmSync(archivePath, { force: true });
  }
}

/**
 * Delete the local copies one VERIFIED archive covered. THIS IS THE ONLY
 * DELETION PATH, and it requires the `archive` result itself — a caller cannot
 * pass a raw key and get unlinking, and a file that aged into the window after
 * the upload is never touched (the result carries the exact selection, not a
 * re-plan). `days <= 0` is the rollback switch: retention window 0 means "all
 * local" (the archive still uploads; nothing is removed).
 *
 * Returns `{ deleted: n, bytes, reason? }`.
 */
export function pruneLocal({ archiveResult, days = retentionDays() } = {}) {
  if (!(days > 0)) return { deleted: 0, bytes: 0, reason: "retention_disabled" };
  if (!archiveResult?.ok || !archiveResult.verified || !Array.isArray(archiveResult.selection)) {
    return { deleted: 0, bytes: 0, reason: "archive_not_verified" };
  }
  if (!archiveResult.cellRoot) return { deleted: 0, bytes: 0, refused: 0, reason: "cell_root_unknown" };
  const rootReal = fs.realpathSync(archiveResult.cellRoot);
  let deleted = 0;
  let bytes = 0;
  let refused = 0;
  for (const sel of archiveResult.selection) {
    for (const f of sel.files) {
      // Defense in depth: whatever the selection claims, unlink only a real
      // regular file whose REAL path is inside the archived cell root. A raced
      // or tampered entry (or a symlinked intermediate dir) must not delete
      // outside the cell.
      let st;
      let real;
      try {
        real = fs.realpathSync(f.abs);
        st = fs.lstatSync(real);
      } catch {
        continue; /* vanished mid-prune — the archive already has it */
      }
      if (!real.startsWith(`${rootReal}${path.sep}`) || !st.isFile()) { refused += 1; continue; }
      try {
        fs.unlinkSync(real);
        deleted += 1;
        bytes += st.size;
      } catch {
        refused += 1;
      }
    }
  }
  return refused ? { deleted, bytes, refused } : { deleted, bytes };
}

// ── read-back (the cold read face) ─────────────────────────────────────────
//
// The spec's one semantic promise: "远端不可达 ≠ 数据不存在". A reader asking
// for a file that was archived must get four DISTINCT answers, not one:
//
//   present          the object is in the bucket; `body` carries its bytes
//   absent           the bucket answered and the object is not there (404/NoSuchKey)
//   offsite_unavailable  the bucket could not be asked at all (network/auth/5xx)
//   local            the caller should read the local path (still inside the window)
//
// Collapsing `offsite_unavailable` into `absent` is the exact failure the spec
// forbids — a user would be told their history is gone when the store is just
// unreachable.
export async function readColdObject({ key, target = coldTarget(), getObject = s3GetObject, retries = 2, retryDelayMs = 300 } = {}) {
  if (!key) throw new Error("readColdObject needs key");
  if (!targetConfigured(target)) return { status: "offsite_unavailable", reason: "offsite_unconfigured" };
  let got;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    got = await getObject({ ...target, key });
    if (got?.ok || got?.status === 404) break;
    // A fresh upload can 404 for a beat on eventually-consistent stores; the
    // 404 break above still wins, so this retry only covers "could not ask".
    if (attempt < retries) await new Promise((r) => setTimeout(r, retryDelayMs));
  }
  if (got?.ok) return { status: "present", body: got.body, statusCode: got.status };
  if (got?.status === 404) return { status: "absent", statusCode: 404 };
  // Any other answer (0 = network error, 401/403 = credential, 5xx = server)
  // means "could not ask", never "not there".
  return { status: "offsite_unavailable", statusCode: got?.status ?? 0, error: got?.error ?? null };
}

// ── disk watermark (the capacity gate the proposal names) ──────────────────

/**
 * Classify a filesystem against the eviction line. `statfs` is injected so the
 * policy is testable; the shipped default uses `fs.statfsSync` (Node ≥18.15).
 * The threshold is deliberately ABOVE kubelet's evictionHard (5%): a node that
 * waits until 5% free is already being evicted.
 */
export function classifyDiskPressure({ statfs = defaultStatfs, rootPath, minFreeRatio = 0.15 } = {}) {
  const s = statfs(rootPath);
  const total = Number(s.blocks) * Number(s.bsize);
  const avail = Number(s.bavail) * Number(s.bsize);
  if (!(total > 0)) return { state: "unknown", totalBytes: 0, availBytes: 0, freeRatio: null };
  const freeRatio = avail / total;
  const state = freeRatio < minFreeRatio ? "over" : freeRatio < minFreeRatio * 2 ? "near" : "ok";
  return { state, totalBytes: total, availBytes: avail, freeRatio };
}

function defaultStatfs(p) {
  return fs.statfsSync(p);
}

/** Should the archiver run now? true when disk is `near`/`over` or the caller forces it. */
export function shouldArchiveOnPressure(pressure, { force = false } = {}) {
  return force || pressure?.state === "near" || pressure?.state === "over";
}
