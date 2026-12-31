// ── 会话产物对象存储（execution-plane-decoupling 6.2）────────────────────────
//
// 内容寻址（key = sha256(bytes)），两种后端同一接口：
//   createFsObjectStore({ root })      本机目录（离线回归 / 单机调度层缓存）
//   createS3ObjectStore({ ... })       S3 兼容（RustFS）：复用 lib/s3.js 手写 SigV4，不引 AWS SDK
//
// 接口：
//   put(bytes) → { digest, size, deduped }   // 同内容只落一份
//   get(digest) → Promise<Buffer>             // 缺对象抛 code=OBJECT_NOT_FOUND
//   has(digest) → Promise<boolean>
//   keyOf(digest) → string                    // 后端内部 key（审计/日志用，不是凭据）
//
// 这里的 store 只存 blob：manifest（文件路径 → digest 的清单）也是普通 blob，
// 由 workspace-cow.js 用同一个 put/get 落盘。

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const OBJECT_STORE_SCHEMA = "session-plane-object-store/1";

export function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function objectNotFound(digest) {
  const e = new Error(`object not found: ${digest}`);
  e.code = "OBJECT_NOT_FOUND";
  return e;
}

export function createFsObjectStore({ root } = {}) {
  if (!root) throw new Error("createFsObjectStore 需要 root 目录");
  const objectsDir = path.join(root, "objects");
  const fileFor = (digest) => path.join(objectsDir, String(digest).slice(0, 2), String(digest));

  async function put(bytes) {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    const digest = sha256Hex(buf);
    const file = fileFor(digest);
    if (fs.existsSync(file)) return { digest, size: buf.length, deduped: true };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
    return { digest, size: buf.length, deduped: false };
  }

  async function get(digest) {
    const file = fileFor(digest);
    if (!fs.existsSync(file)) throw objectNotFound(digest);
    return fs.readFileSync(file);
  }

  async function has(digest) {
    return fs.existsSync(fileFor(digest));
  }

  return { kind: "fs", root, keyOf: (digest) => `objects/${String(digest).slice(0, 2)}/${digest}`, put, get, has };
}

export function createS3ObjectStore({
  endpoint,
  bucket,
  accessKey,
  secretKey,
  region = "us-east-1",
  prefix = "session-plane/",
  timeoutMs = 60_000,
  // 测试可注入替身；默认动态 import lib/s3.js（平台侧宿主模块，沙箱内不加载它）
  putObject = null,
  getObject = null,
} = {}) {
  if (!endpoint || !bucket) throw new Error("createS3ObjectStore 需要 endpoint 与 bucket");
  const cleanPrefix = String(prefix || "").replace(/^\/+/, "").replace(/\/*$/, "/");
  const keyOf = (digest) => `${cleanPrefix}objects/${String(digest).slice(0, 2)}/${digest}`;
  let s3 = null;
  const loadS3 = async () => {
    if (s3) return s3;
    s3 = await import("../../lib/s3.js");
    return s3;
  };

  async function put(bytes) {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    const digest = sha256Hex(buf);
    const key = keyOf(digest);
    const call = putObject ?? (await loadS3()).s3PutObject;
    const r = await call({
      endpoint,
      bucket,
      key,
      body: buf,
      accessKey,
      secretKey,
      region,
      contentType: "application/octet-stream",
      timeoutMs,
    });
    if (!r?.ok) {
      const e = new Error(`S3 PUT ${key} 失败（status=${r?.status ?? 0}）：${r?.error ?? "unknown"}`);
      e.code = "OBJECT_PUT_FAILED";
      throw e;
    }
    return { digest, size: buf.length, deduped: false };
  }

  async function get(digest) {
    const key = keyOf(digest);
    const call = getObject ?? (await loadS3()).s3GetObject;
    const r = await call({ endpoint, bucket, key, accessKey, secretKey, region, timeoutMs });
    if (!r?.ok) {
      if (r?.status === 404) throw objectNotFound(digest);
      const e = new Error(`S3 GET ${key} 失败（status=${r?.status ?? 0}）：${r?.error ?? "unknown"}`);
      e.code = "OBJECT_GET_FAILED";
      throw e;
    }
    return Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body ?? "");
  }

  async function has(digest) {
    try {
      await get(digest);
      return true;
    } catch (e) {
      if (e?.code === "OBJECT_NOT_FOUND") return false;
      throw e;
    }
  }

  return { kind: "s3", endpoint, bucket, prefix: cleanPrefix, keyOf, put, get, has };
}
