// Environment migration — S3 (RustFS/MinIO) adapters (openspec:
// virtualized-agent-environments, task 3.3b2). Same interface as the fs
// adapters, but the snapshot store is object storage: snapshot = tar the env
// dir → PUT; restore = GET → untar into the target dir. The S3 client and the
// tar/untar are injected, so the control flow is unit-testable with a fake
// client on real temp dirs (no bucket needed), and a real caller drops in a
// real client (minio/@aws-sdk) pointed at a reachable bucket.

import { mkdir, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import path from "node:path";

// Default tar/untar via the `tar` CLI (present in the runtime image and on
// macOS). Injected so a different environment can supply its own.
function defaultTarDir(dir) {
  const r = spawnSync("tar", ["cf", "-", "-C", dir, "."], { maxBuffer: 1024 * 1024 * 512 });
  if (r.status !== 0) throw new Error(`tar failed: ${r.stderr?.toString() || r.status}`);
  return r.stdout;
}
function defaultUntarInto(dir, buffer) {
  const r = spawnSync("tar", ["xf", "-", "-C", dir], { input: buffer, maxBuffer: 1024 * 1024 * 512 });
  if (r.status !== 0) throw new Error(`untar failed: ${r.stderr?.toString() || r.status}`);
}

/**
 * @param {object} args
 * @param {string} args.sourceRoot
 * @param {string} args.targetRoot
 * @param {string} args.bucket
 * @param {string} [args.prefix]
 * @param {{putObject:(key:string,buf:Buffer)=>Promise<any>, getObject:(key:string)=>Promise<Buffer>, deletePrefix?:(prefix:string)=>Promise<any>}} args.s3
 * @param {(dir:string)=>Buffer} [args.tarDir]
 * @param {(dir:string,buf:Buffer)=>void} [args.untarInto]
 */
export function s3MigrationAdapters({ sourceRoot, targetRoot, bucket, prefix = "env-snapshots", s3, tarDir = defaultTarDir, untarInto = defaultUntarInto }) {
  const targetDir = new Map();
  const dirFor = (envId) => targetDir.get(envId) ?? path.join(targetRoot, "default", envId);

  return {
    async snapshot(envId) {
      const src = path.join(sourceRoot, envId);
      const st = await stat(src).catch(() => null);
      if (!st || !st.isDirectory()) return { ok: false, reason: "no_source" };
      const buf = tarDir(src);
      const sha = createHash("sha256").update(buf).digest("hex");
      const key = `${prefix}/${envId}.tar`;
      await s3.putObject(key, buf);
      return { ok: true, ref: { bucket, key }, shas: { tar: sha } };
    },

    async provision(envId, target) {
      const dir = path.join(targetRoot, String(target ?? "default"), envId);
      await mkdir(dir, { recursive: true });
      targetDir.set(envId, dir);
      return { ok: true, id: dir, path: dir };
    },

    async restore(envId, ref) {
      const key = ref?.key ?? ref;
      let buf;
      try {
        buf = await s3.getObject(key);
      } catch {
        return { ok: false, reason: "no_snapshot" };
      }
      if (!buf) return { ok: false, reason: "no_snapshot" };
      const dst = dirFor(envId);
      await rm(dst, { recursive: true, force: true });
      await mkdir(dst, { recursive: true });
      untarInto(dst, buf);
      return { ok: true, path: dst };
    },

    async resume(envId) {
      const st = await stat(dirFor(envId)).catch(() => null);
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
