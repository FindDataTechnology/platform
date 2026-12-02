// Environment migration — real filesystem adapters (openspec:
// virtualized-agent-environments, task 3.3b). The concrete adapter set the
// executor (environment-migration-run.js) drives: snapshot the env dir to a
// store, provision a target dir, restore from the snapshot, verify, and
// release/discard on failure.
//
// The store is a directory; an S3/RustFS adapter is the same interface with
// upload/download instead of copy (point snapshotRoot at a mounted bucket or
// swap cp for a client — the executor never changes). Real fs, so the whole
// flow is testable on temp dirs and runnable inside a pod.

import { cp, mkdir, rm, stat, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

async function shaOfFile(dir, name) {
  try {
    return createHash("sha256").update(await readFile(path.join(dir, name))).digest("hex");
  } catch {
    return null;
  }
}

/**
 * @param {object} args
 * @param {string} args.sourceRoot   envId dirs on the source host's data root
 * @param {string} args.snapshotRoot snapshot store (a mounted bucket is fine)
 * @param {string} args.targetRoot   the target host's data root
 * @param {string[]} [args.integrityFiles] files whose sha must survive (default ["app.db"])
 */
export function fsMigrationAdapters({ sourceRoot, snapshotRoot, targetRoot, integrityFiles = ["app.db"] }) {
  // provision() picks the target dir; restore()/resume() read it back here (the
  // executor does not thread the provision result through, so the adapter holds
  // it). One adapter instance serves one migration.
  const targetDir = new Map();
  const dirFor = (envId) => targetDir.get(envId) ?? path.join(targetRoot, "default", envId);

  return {
    async snapshot(envId) {
      const src = path.join(sourceRoot, envId);
      const st = await stat(src).catch(() => null);
      if (!st || !st.isDirectory()) return { ok: false, reason: "no_source" };
      const ref = path.join(snapshotRoot, envId);
      await mkdir(snapshotRoot, { recursive: true });
      await rm(ref, { recursive: true, force: true });
      await cp(src, ref, { recursive: true });
      const shas = {};
      for (const f of integrityFiles) shas[f] = await shaOfFile(ref, f);
      return { ok: true, ref, shas };
    },

    async provision(envId, target) {
      const dir = path.join(targetRoot, String(target ?? "default"), envId);
      await mkdir(dir, { recursive: true });
      targetDir.set(envId, dir);
      return { ok: true, id: dir, path: dir };
    },

    async restore(envId, ref) {
      const src = typeof ref === "string" ? ref : ref?.ref;
      const st = await stat(src).catch(() => null);
      if (!st) return { ok: false, reason: "no_snapshot" };
      const dst = dirFor(envId);
      await rm(dst, { recursive: true, force: true });
      await cp(src, dst, { recursive: true });
      return { ok: true, path: dst };
    },

    async resume(envId) {
      const dir = dirFor(envId);
      const st = await stat(dir).catch(() => null);
      if (!st || !st.isDirectory()) return { ok: false, reason: "target_missing" };
      return { ok: true };
    },

    async discard(prov) {
      if (prov?.path) await rm(prov.path, { recursive: true, force: true });
    },

    async release(prov) {
      if (prov?.path) await rm(prov.path, { recursive: true, force: true });
    },
  };
}
