#!/usr/bin/env node
// ── One-shot: single-process state → gateway/cell layout (migrate-fd-prod-cells 4.1/4.2)
//
// Copies (never moves — the old tree stays as the rollback story) a
// single-process deployment's PLATFORM_DATA_DIR into the per-user cell layout
// the gateway expects:
//
//   <dataDir>/**                → <cellRoot>/<userId>/data/**   (per-cell state)
//   <dataDir>/workspace/**      → <cellRoot>/<userId>/workspace/** (agent workspace)
//   <dataDir>/data/packs.db*    → <cellRoot>/packs.db*            (gateway-level market)
//   <dataDir>/data/mp-bindings.json → <cellRoot>/mp-bindings.json (gateway-level MP binds)
//   <dshHome>/**                → <cellRoot>/<userId>/dsh/**      (dsh profile home)
//   <cellRoot>/<userId>/runtime    (mkdir — the cell's process cwd)
//
// Safety: any non-empty existing target refuses the run; --dry-run prints the
// plan with byte accounting. The platform MUST be stopped while this runs
// (SQLite WAL copies are only settled offline — the cutover checklist's
// downtime window is exactly this script's execution window).
//
//   node scripts/migrate-single-to-cell.mjs --email <owner> \
//     --data-dir /data --dsh-home /opt/dsh-home --cell-root /data/cells [--dry-run]

import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { cp, mkdir, readdir, rename, rm, stat, access, lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import { userIdFor } from "../gateway/spawner.js";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    "data-dir": { type: "string" },
    "dsh-home": { type: "string" },
    "cell-root": { type: "string" },
    "stamp-unowned": { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
  },
});

const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

const email = values.email || fail("--email <owner-email> is required");
const dataDir = path.resolve(values["data-dir"] || fail("--data-dir <single-process PLATFORM_DATA_DIR> is required"));
const dshHome = path.resolve(values["dsh-home"] || fail("--dsh-home <single-process DSH_HOME> is required"));
const cellRoot = path.resolve(values["cell-root"] || fail("--cell-root <CELL_DATA_ROOT> is required"));
const dryRun = Boolean(values["dry-run"]);

const userId = userIdFor(email);
const userRoot = path.join(cellRoot, userId);

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

// Copy plan entries: { from, to, note }. Directories copy recursively with
// symlink structure preserved (the dsh home's symlinks must stay symlinks —
// its first-restart healer owns fixing stale ones, not this script).
async function buildPlan() {
  const plan = [];
  const top = await readdir(dataDir, { withFileTypes: true });
  for (const entry of top) {
    const from = path.join(dataDir, entry.name);
    if (entry.name === "workspace") {
      plan.push({ from, to: path.join(userRoot, "workspace"), note: "agent workspace (was the AGENT_WORKSPACE pin)" });
      continue;
    }
    if (entry.name === "data") {
      // Gateway-level files leave the user tree; everything else keeps its
      // relative place under the cell's PLATFORM_DATA_DIR.
      const inner = await readdir(from, { withFileTypes: true });
      for (const f of inner) {
        const ffrom = path.join(from, f.name);
        if (/^packs\.db(-wal|-shm)?$/.test(f.name)) {
          plan.push({ from: ffrom, to: path.join(cellRoot, f.name), note: "gateway-level pack market" });
        } else if (f.name === "mp-bindings.json") {
          plan.push({ from: ffrom, to: path.join(cellRoot, "mp-bindings.json"), note: "gateway-level MP bindings" });
        } else {
          plan.push({ from: ffrom, to: path.join(userRoot, "data", "data", f.name), note: `cell state (${f.name})` });
        }
      }
      continue;
    }
    if (entry.name === "mcp.json") {
      // The spawner points MCP_CONFIG_PATH at <root>/mcp.json — beside data/,
      // not inside it (live finding 2026-10-01: inside data/ the cell boots
      // with an empty operator MCP layer).
      plan.push({ from, to: path.join(userRoot, "mcp.json"), note: "cell MCP operator config (beside data/)" });
      continue;
    }
    plan.push({ from, to: path.join(userRoot, "data", entry.name), note: `cell state (${entry.name})` });
  }
  plan.push({ from: dshHome, to: path.join(userRoot, "dsh"), note: "dsh profile home" });
  plan.push({ mkdir: path.join(userRoot, "runtime"), note: "cell process cwd (empty by design)" });
  return plan;
}

async function sizeOf(p) {
  const info = await stat(p);
  if (info.isFile()) return { files: 1, bytes: info.size };
  let files = 0;
  let bytes = 0;
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) {
        files += 1;
        bytes += (await stat(full)).size;
      }
    }
  };
  await walk(p);
  return { files, bytes };
}

const mb = (b) => `${(b / 1024 / 1024).toFixed(1)}MiB`;

const plan = await buildPlan();
console.log(`owner ${email} → cell ${userId}`);
console.log(`source: ${dataDir} (+ dsh home ${dshHome})`);
console.log(`target: ${cellRoot}`);
console.log("");

let totalFiles = 0;
let totalBytes = 0;
for (const step of plan) {
  if (step.mkdir) {
    console.log(`  mkdir  ${step.note}: ${step.mkdir}`);
    continue;
  }
  const { files, bytes } = await sizeOf(step.from).catch(() => ({ files: 0, bytes: 0 }));
  totalFiles += files;
  totalBytes += bytes;
  console.log(`  copy   ${step.note}: ${step.from} → ${step.to} (${files} files, ${mb(bytes)})`);
}
console.log(`\nplan total: ${totalFiles} files, ${mb(totalBytes)}${dryRun ? " (dry run — nothing written)" : ""}`);

if (dryRun) process.exit(0);

// Atomic migration (fix-migration-atomic): copy into a staging tree INSIDE the
// cell root (same filesystem, so every move is a rename), verify it, then move
// the finished entries into place. A crash or a failed copy leaves the final
// targets untouched, so the run can simply be repeated.
const stagePrefix = `.migrate-${userId}-`;

// One rename per top-level entry. On failure, roll back what THIS attempt moved
// and keep the staging tree: rerunning resumes it (a SIGKILL between renames
// used to leave a partial target that every retry refused).
async function commitStage(dir) {
  const moved = [];
  try {
    for (const entry of await readdir(dir)) {
      if (entry === ".ready") continue; // verification marker, never committed
      const from = path.join(dir, entry);
      const to = path.join(cellRoot, entry);
      if (!(await exists(from))) continue;
      await rename(from, to);
      moved.push(to);
    }
  } catch (err) {
    for (const p of moved) await rm(p, { recursive: true, force: true }).catch(() => {});
    fail(`commit failed (${err?.message || err}); rolled back ${moved.length} entr(ies); staging kept — rerun resumes`);
  }
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

// Recover a run that died mid-commit. Only a staging tree with `.ready` (all
// copies verified) may be resumed; one without it died during copy and never
// touched a final target — remove it.
let resumed = false;
for (const name of (await readdir(cellRoot).catch(() => [])).filter((n) => n.startsWith(stagePrefix))) {
  const dir = path.join(cellRoot, name);
  if (await exists(path.join(dir, ".ready"))) {
    console.log(`resuming interrupted commit from ${name}`);
    await commitStage(dir);
    resumed = true;
  } else {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
if (resumed) {
  console.log("✓ migration complete (resumed an interrupted commit) — old tree untouched");
  process.exit(0);
}

// 4.2 safety: a non-empty target means a second run would layer copies over
// copies — refuse rather than merge.
for (const step of plan) {
  const target = step.mkdir || step.to;
  if (!(await exists(target))) continue;
  const entries = await readdir(target).catch(() => []);
  if (entries.length > 0) {
    fail(`target not empty: ${target} (${entries.length} entries) — clear it or pick a fresh cell root`);
  }
}

const stageRoot = path.join(cellRoot, `${stagePrefix}${process.pid}-${Date.now()}`);
const stage = (p) => {
  const rel = path.relative(cellRoot, p);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`migration target escapes cell root: ${p}`);
  return path.join(stageRoot, rel);
};
const stagedPlan = plan.map((s) => ({ ...s, final: s.mkdir || s.to, to: s.to && stage(s.to), mkdir: s.mkdir && stage(s.mkdir) }));

let copied = 0;
try {
  await mkdir(stageRoot, { recursive: true });
  for (const step of stagedPlan) {
    if (step.mkdir) {
      await mkdir(step.mkdir, { recursive: true });
      continue;
    }
    await mkdir(path.dirname(step.to), { recursive: true });
    await cp(step.from, step.to, { recursive: true, force: true, errorOnExist: false });
    copied += 1;
    console.log(`✓ ${step.note}`);
  }
} catch (err) {
  await rm(stageRoot, { recursive: true, force: true }).catch(() => {});
  fail(`copy failed part-way (${err?.message || err}); final targets untouched, run again`);
}

// Copy verification (4.2): compare the staged tree with its source by relative
// path and byte size, and hash the key database files. A truncated copy that
// keeps the file COUNT is exactly the case a count-only check missed.
const KEY_FILE = /(^|\/)(app\.db|packs\.db|mp-bindings\.json)$/;
const sha256 = (file) =>
  new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(file).on("error", reject).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex")));
  });
async function indexTree(root) {
  const out = new Map();
  const walk = async (dir, rel) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full, r);
      else if (e.isSymbolicLink()) out.set(r, { link: true });
      else if (e.isFile()) {
        try {
          out.set(r, { size: (await lstat(full)).size, key: KEY_FILE.test(r) });
        } catch { /* vanished mid-walk — the missing-entry check reports it */ }
      }
    }
  };
  await walk(root, "");
  return out;
}
async function verifyCopy(from, to) {
  const [src, staged] = await Promise.all([indexTree(from), indexTree(to)]);
  const problems = [];
  for (const [rel, meta] of src) {
    const got = staged.get(rel);
    if (!got) { problems.push(`missing ${rel}`); continue; }
    if (!!meta.link !== !!got.link) { problems.push(`symlink mismatch ${rel}`); continue; }
    if (!meta.link && meta.size !== got.size) problems.push(`size ${rel}: staged ${got.size} vs source ${meta.size}`);
  }
  for (const rel of staged.keys()) if (!src.has(rel)) problems.push(`extra ${rel}`);
  if (problems.length) return problems;
  for (const [rel, meta] of src) {
    if (!meta.key || meta.link) continue;
    if ((await sha256(path.join(from, rel))) !== (await sha256(path.join(to, rel)))) problems.push(`hash ${rel}`);
  }
  return problems;
}

const verifyProblems = [];
for (const step of stagedPlan) {
  if (step.mkdir) continue;
  verifyProblems.push(...(await verifyCopy(step.from, step.to)).map((p) => `${step.note}: ${p}`));
}
if (verifyProblems.length) {
  await rm(stageRoot, { recursive: true, force: true }).catch(() => {});
  fail(`copy verification failed (nothing moved):\n  - ${verifyProblems.slice(0, 20).join("\n  - ")}`);
}

// Ownership attribution (session-ownership: a scoped list matches owner
// strictly, so unowned rows would vanish from the owner's view). Sessions
// created before the single-process era's ownership stamping — and any created
// auth-off — are the single user's by definition; stamp them on the MIGRATED
// copy only. The source tree stays byte-identical for rollback.
if (values["stamp-unowned"]) {
  const { default: Database } = await import("better-sqlite3");
  const cellDb = new Database(stage(path.join(userRoot, "data", "data", "app.db")));
  const info = cellDb
    .prepare("UPDATE chat_sessions SET owner = ? WHERE owner IS NULL OR owner = ''")
    .run(email);
  cellDb.pragma("wal_checkpoint(TRUNCATE)");
  cellDb.close();
  console.log(`✓ stamped ${info.changes} unowned session(s) → ${email}`);
}

// Mark the staging tree committable; only now may a crash be resumed as a
// commit (before this point the tree is verified against the source).
await writeFile(path.join(stageRoot, ".ready"), String(Date.now()));
await commitStage(stageRoot);
console.log(`\n${copied} copy step(s); verified ${totalFiles} files, ${mb(totalBytes)}`);
console.log("✓ migration complete — old tree untouched (rollback = run the platform single-process against it)");
