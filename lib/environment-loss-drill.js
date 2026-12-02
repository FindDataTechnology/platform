// Environment node-loss drill (openspec: virtualized-agent-environments,
// task 3.3b — the live drill the unit tests cannot be).
//
// A REAL env dir with a REAL sqlite app.db is seeded on a source host,
// snapshotted through the real migration adapters, the source is then
// DESTROYED (env-level node-loss simulation — the node itself is never
// cordoned), and the env is rebuilt+resumed from the snapshot on a target
// host. "No drift" is checked against a manifest captured at seed time:
// every file digest, the sqlite quick_check, the row counts and the identity
// row must all match, or the drill FAILS. The check must be able to fire:
// `tamperSeeded` mutates the env between manifest and snapshot to prove the
// verifier actually rejects drifted bytes.

import { mkdir, readdir, readFile, rm, stat, writeFile, appendFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { planMigration } from "./environment-migration-plan.js";

async function sha256File(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

async function walkFiles(dir, base = dir) {
  const out = [];
  for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walkFiles(p, base)));
    else if (e.isFile()) out.push({ rel: path.relative(base, p), abs: p });
  }
  return out;
}

/** Recompute the seed manifest from any restored env dir (real bytes in). */
export async function makeManifest(envDir) {
  const files = {};
  for (const f of await walkFiles(envDir)) files[f.rel] = await sha256File(f.abs);
  const dbFile = path.join(envDir, "app.db");
  let db = { quickCheck: "missing", drillKvRows: 0, identityRows: 0 };
  let identity = { envId: null, seededAt: null, marker: null };
  try {
    const idRaw = JSON.parse(await readFile(path.join(envDir, "identity.json"), "utf8"));
    identity = { envId: idRaw.envId ?? null, seededAt: idRaw.seededAt ?? null, marker: idRaw.marker ?? null };
  } catch { /* identity.json absent → stays null */ }
  if (await stat(dbFile).then(() => true).catch(() => false)) {
    const d = new DatabaseSync(dbFile);
    try {
      const qc = d.prepare("PRAGMA quick_check").get();
      db = {
        quickCheck: qc?.quick_check ?? "unknown",
        drillKvRows: d.prepare("SELECT COUNT(*) AS c FROM drill_kv").get().c,
        identityRows: d.prepare("SELECT COUNT(*) AS c FROM env_identity").get().c,
      };
    } finally {
      d.close();
    }
  }
  return { files, db, identity };
}

/**
 * Seed a SCRATCH env: a throwaway dir with a real sqlite app.db and an
 * identity file. Never points at, or touches, any real cell's data.
 */
export async function seedScratchEnv({ root, envId, rows = 5, marker = "scratch-drill-env" } = {}) {
  const envDir = path.join(root, envId);
  await rm(envDir, { recursive: true, force: true });
  await mkdir(envDir, { recursive: true });
  const seededAt = Date.now();
  const db = new DatabaseSync(path.join(envDir, "app.db"));
  try {
    db.exec("CREATE TABLE drill_kv (k TEXT PRIMARY KEY, v TEXT)");
    db.exec("CREATE TABLE env_identity (env_id TEXT, seeded_at INTEGER, marker TEXT)");
    const ins = db.prepare("INSERT INTO drill_kv (k, v) VALUES (?, ?)");
    for (let i = 0; i < rows; i += 1) ins.run(`k${i}`, `v${i}-${seededAt}`);
    db.prepare("INSERT INTO env_identity (env_id, seeded_at, marker) VALUES (?, ?, ?)").run(envId, seededAt, marker);
  } finally {
    db.close();
  }
  await writeFile(path.join(envDir, "identity.json"), JSON.stringify({ envId, seededAt, marker }, null, 2));
  return { envDir, manifest: await makeManifest(envDir) };
}

/** Compare a rebuilt manifest against the seed manifest. Every drift is named. */
export function diffManifests(before, after) {
  const drift = [];
  const names = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  for (const f of names) {
    if (!before.files[f]) drift.push({ kind: "extra_file", file: f });
    else if (!after.files[f]) drift.push({ kind: "missing_file", file: f });
    else if (before.files[f] !== after.files[f]) drift.push({ kind: "content_changed", file: f });
  }
  for (const k of ["quickCheck", "drillKvRows", "identityRows"]) {
    if (before.db[k] !== after.db[k]) drift.push({ kind: "db_differs", field: k, seeded: before.db[k], rebuilt: after.db[k] });
  }
  if (after.db.quickCheck !== "ok") drift.push({ kind: "db_unhealthy", quickCheck: after.db.quickCheck });
  for (const k of ["envId", "seededAt", "marker"]) {
    if (before.identity[k] !== after.identity[k]) drift.push({ kind: "identity_differs", field: k, seeded: before.identity[k], rebuilt: after.identity[k] });
  }
  return { ok: drift.length === 0, drift };
}

/** The node-loss step: the env dir ceases to exist on the source host. */
export async function destroyEnvDir(envDir) {
  await rm(envDir, { recursive: true, force: true });
  const gone = await stat(envDir).then(() => false).catch(() => true);
  return { destroyed: envDir, gone };
}

/**
 * Drive the full drill: seed → snapshot (real adapters) → DESTROY the source
 * → rebuild+resume on the planned target → verify identity/no-drift.
 * The executor's discipline is preserved: snapshot is mandatory and any
 * failed step discards the target. `tamperSeeded` (test/negative-proof hook)
 * mutates the seeded env AFTER its manifest is captured — the verifier MUST
 * then fail, proving the drift check fires on real data.
 *
 * @param {object} args
 * @param {string} args.seedRoot where the scratch env is created (source host)
 * @param {object} args.sourceAdapters fsMigrationAdapters/s3MigrationAdapters bound to the source host
 * @param {object} args.targetAdapters same interface bound to the target host
 * @param {string} [args.envId] default scratch-drill-<ts>
 * @param {object} [args.required] placement requirement (capabilities/dims)
 * @param {Array} [args.candidates] placement candidates (decision half is real)
 * @param {string|null} [args.currentHostId]
 * @param {(envDir:string)=>Promise<void>} [args.tamperSeeded]
 */
export async function runNodeLossDrill({
  seedRoot, sourceAdapters, targetAdapters, envId = `drill-${Date.now()}`,
  required = {}, candidates = [], currentHostId = null, tamperSeeded = null,
} = {}) {
  const plan = planMigration({ envId, currentHostId, required, candidates });
  if (!plan.migrate) return { ok: false, stage: "plan", reason: plan.reason, target: plan.target, envId };

  const seeded = await seedScratchEnv({ root: seedRoot, envId });
  await tamperSeeded?.(seeded.envDir);

  const snap = await sourceAdapters.snapshot(envId);
  if (!snap?.ok || !snap.ref) return { ok: false, stage: "snapshot", reason: snap?.reason ?? "no_ref", envId };

  const lossAt = Date.now();
  const loss = await destroyEnvDir(seeded.envDir);

  const prov = await targetAdapters.provision(envId, plan.target);
  if (!prov?.ok) {
    await targetAdapters.release?.(prov);
    return { ok: false, stage: "provision", envId, snapshotRef: snap.ref };
  }
  const restore = await targetAdapters.restore(envId, snap.ref);
  if (!restore?.ok) {
    await targetAdapters.discard?.(prov);
    return { ok: false, stage: "restore", reason: restore?.reason, envId, snapshotRef: snap.ref, rollback: "target_discarded_snapshot_intact" };
  }
  const resume = await targetAdapters.resume(envId);
  if (!resume?.ok) {
    await targetAdapters.discard?.(prov);
    return { ok: false, stage: "resume", reason: resume?.reason, envId, snapshotRef: snap.ref, rollback: "target_discarded_snapshot_intact" };
  }

  const rebuilt = await makeManifest(restore.path);
  const diff = diffManifests(seeded.manifest, rebuilt);
  const resumedAt = Date.now();
  return {
    ok: diff.ok,
    envId,
    evidence: {
      envId,
      target: plan.target,
      snapshotRef: typeof snap.ref === "string" ? snap.ref : JSON.stringify(snap.ref),
      snapshotShas: snap.shas ?? null,
      lossAt,
      resumedAt,
      rtoSeconds: Math.round(((resumedAt - lossAt) / 1000) * 1000) / 1000,
      sourceDestroyed: loss.gone,
      identityNoDrift: diff.ok,
      drift: diff.drift,
      seeded: seeded.manifest,
      rebuiltPath: restore.path,
      tampered: Boolean(tamperSeeded),
      manifestMatch: { db: rebuilt.db, identity: rebuilt.identity },
    },
  };
}

/** Negative-proof helper: mutate the seeded env so verification must fail. */
export async function tamperIdentityFile(envDir) {
  await appendFile(path.join(envDir, "identity.json"), "\n--tampered");
}
