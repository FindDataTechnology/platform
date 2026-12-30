// ── Artifact delivery via content-addressed object-storage references ────────
//
// Story us-wxr-artifact-delivery: deliverables are written to object storage
// and represented by a content hash reference (`sha256:<hex>`). Git only
// carries a small reference map (artifact name → ref/bucket/key); payload
// bytes never travel through git. The object key is derived from the content
// hash, so delivering the same bytes twice returns the same reference and
// leaves exactly one object in the store.
//
// Failure contract: when the object store is unreachable (hasObject/putObject
// throws, status 0 or non-2xx) the delivery returns `{ ok: false }`, persists
// a pending retry record, and does NOT touch the reference map — a failed
// delivery never writes a half-written reference.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { s3ListObjects, s3PutObject } from "./s3.js";

export const ARTIFACT_REF_MAP_SCHEMA = "artifact-delivery-refs/1";
export const ARTIFACT_PENDING_SCHEMA = "artifact-delivery-pending/1";
export const ARTIFACT_REF_PREFIX = "sha256:";
export const DEFAULT_ARTIFACT_PREFIX = "artifacts";

export const ARTIFACT_STORE_UNREACHABLE = "ARTIFACT_STORE_UNREACHABLE";
export const ARTIFACT_STORE_ERROR = "ARTIFACT_STORE_ERROR";

/** Typed usage/configuration error (never carries a store failure). */
export class ArtifactDeliveryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ArtifactDeliveryError";
    this.code = code;
    Object.assign(this, details);
  }
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function normalizeSha256Hex(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  const hex = raw.startsWith(ARTIFACT_REF_PREFIX) ? raw.slice(ARTIFACT_REF_PREFIX.length) : raw;
  if (!SHA256_HEX_RE.test(hex)) {
    throw new ArtifactDeliveryError("ARTIFACT_HASH_INVALID", `不是合法的 sha256 哈希：${String(value)}`);
  }
  return hex;
}

/** Normalize artifact payload input to a Buffer (string is UTF-8). */
export function normalizeArtifactBytes(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  if (typeof input === "string") return Buffer.from(input, "utf8");
  throw new ArtifactDeliveryError("ARTIFACT_PAYLOAD_INVALID", "交付产物必须是 Buffer/Uint8Array/ArrayBuffer/string");
}

/** sha256 hex digest of an artifact payload. */
export function sha256Of(input) {
  return crypto.createHash("sha256").update(normalizeArtifactBytes(input)).digest("hex");
}

/** Content hash reference: `sha256:<64 hex>`. Same bytes → same ref. */
export function contentRefForHash(hash) {
  return `${ARTIFACT_REF_PREFIX}${normalizeSha256Hex(hash)}`;
}

/** Extract the sha256 hex from a `sha256:<hex>` reference (or bare hex). */
export function sha256FromRef(ref) {
  return normalizeSha256Hex(ref);
}

function normalizePrefix(prefix) {
  const raw = String(prefix ?? DEFAULT_ARTIFACT_PREFIX).trim().replace(/^\/+|\/+$/g, "");
  const clean = raw || DEFAULT_ARTIFACT_PREFIX;
  if (clean.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new ArtifactDeliveryError("ARTIFACT_PREFIX_INVALID", `对象前缀不合法：${String(prefix)}`);
  }
  return clean;
}

/** Deterministic object key for a content hash: `<prefix>/sha256/<hex>`. */
export function objectKeyForHash(hash, { prefix = DEFAULT_ARTIFACT_PREFIX } = {}) {
  return `${normalizePrefix(prefix)}/sha256/${normalizeSha256Hex(hash)}`;
}

function hasControlCharacters(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function normalizeArtifactName(name) {
  const value = typeof name === "string" ? name.trim() : "";
  if (!value || value === "." || value === ".." || value.length > 512 || hasControlCharacters(value)) {
    throw new ArtifactDeliveryError("ARTIFACT_NAME_INVALID", `交付产物名称不合法：${JSON.stringify(name)}`);
  }
  return value;
}

function readJsonFile(file, fallback) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return fallback;
    throw err;
  }
  if (!text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ArtifactDeliveryError("ARTIFACT_FILE_CORRUPT", `${file} 不是合法 JSON：${err.message}`, { file });
  }
}

/** Atomic JSON write: temp file in the same directory + rename (no half file). */
function writeJsonAtomic(file, data) {
  const target = path.resolve(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw err;
  }
}

/** Read the git-tracked reference map. Missing file → empty map. */
export function readArtifactRefMap({ refsFile } = {}) {
  if (!refsFile) throw new ArtifactDeliveryError("ARTIFACT_REFS_FILE_REQUIRED", "refsFile 必填（git 只存引用映射）");
  const doc = readJsonFile(refsFile, null);
  if (!doc) return { schema: ARTIFACT_REF_MAP_SCHEMA, refs: {} };
  if (doc.schema !== ARTIFACT_REF_MAP_SCHEMA || !doc.refs || typeof doc.refs !== "object" || Array.isArray(doc.refs)) {
    throw new ArtifactDeliveryError("ARTIFACT_REFS_FILE_INVALID", `${refsFile} 不符合 ${ARTIFACT_REF_MAP_SCHEMA}`);
  }
  return doc;
}

/** Read pending retry records. Missing file → empty list. */
export function readPendingArtifacts({ pendingFile } = {}) {
  if (!pendingFile) throw new ArtifactDeliveryError("ARTIFACT_PENDING_FILE_REQUIRED", "pendingFile 必填");
  const doc = readJsonFile(pendingFile, null);
  if (!doc) return { schema: ARTIFACT_PENDING_SCHEMA, pending: [] };
  if (doc.schema !== ARTIFACT_PENDING_SCHEMA || !Array.isArray(doc.pending)) {
    throw new ArtifactDeliveryError("ARTIFACT_PENDING_FILE_INVALID", `${pendingFile} 不符合 ${ARTIFACT_PENDING_SCHEMA}`);
  }
  return doc;
}

function resolveStore(store) {
  if (!store || typeof store.putObject !== "function") {
    throw new ArtifactDeliveryError("ARTIFACT_STORE_REQUIRED", "store.putObject 必填");
  }
  const bucket = String(store.bucket ?? "").trim();
  if (!bucket) throw new ArtifactDeliveryError("ARTIFACT_STORE_BUCKET_REQUIRED", "store.bucket 必填");
  return { store, bucket };
}

function resolvePayload({ bytes, sourcePath }) {
  if (bytes !== undefined && bytes !== null) return normalizeArtifactBytes(bytes);
  if (sourcePath) {
    try {
      return fs.readFileSync(sourcePath);
    } catch (err) {
      throw new ArtifactDeliveryError(
        "ARTIFACT_SOURCE_UNREADABLE",
        `读取交付产物失败：${sourcePath}（${err?.code || err?.message || err}）`,
      );
    }
  }
  throw new ArtifactDeliveryError("ARTIFACT_PAYLOAD_REQUIRED", "deliverArtifact 需要 bytes 或 sourcePath");
}

async function storeHasObject(store, key) {
  if (typeof store.hasObject !== "function") return false;
  const out = await store.hasObject({ key });
  if (typeof out === "boolean") return out;
  if (out && typeof out === "object" && typeof out.exists === "boolean") return out.exists;
  return Boolean(out);
}

function storeFailureOf(result) {
  const status = Number(result?.status ?? 0);
  const err = new Error(String(result?.error || `object store returned HTTP ${status || "error"}`));
  err.code = status > 0 ? ARTIFACT_STORE_ERROR : ARTIFACT_STORE_UNREACHABLE;
  err.status = status;
  return err;
}

async function storePutObject(store, payload) {
  const result = await store.putObject(payload);
  if (result === false) return { ok: false, status: 0, error: "object store rejected putObject" };
  if (result && typeof result === "object" && result.ok === false) return result;
  return { ok: true, status: Number(result?.status ?? 200) };
}

function failureCodeOf(err) {
  if (typeof err?.code === "string" && err.code.startsWith("ARTIFACT_STORE_")) return err.code;
  return Number(err?.status) > 0 ? ARTIFACT_STORE_ERROR : ARTIFACT_STORE_UNREACHABLE;
}

function upsertPendingFailure({
  pendingFile, name, ref, sha256, bytes, bucket, key, prefix, contentType, sourcePath, code, error, now,
}) {
  const doc = readPendingArtifacts({ pendingFile });
  const index = doc.pending.findIndex((entry) => entry?.name === name);
  const previous = index >= 0 ? doc.pending[index] : null;
  const stamp = now();
  const record = {
    id: name,
    name,
    ref,
    sha256,
    bytes,
    bucket,
    key,
    prefix,
    contentType,
    sourcePath: sourcePath ? path.resolve(sourcePath) : null,
    status: "pending",
    attempts: (previous && previous.sha256 === sha256 ? Number(previous.attempts) || 0 : 0) + 1,
    lastCode: code,
    lastError: String(error ?? "").slice(0, 500),
    createdAt: previous?.createdAt ?? stamp,
    lastAttemptAt: stamp,
  };
  if (index >= 0) doc.pending[index] = record;
  else doc.pending.push(record);
  writeJsonAtomic(pendingFile, doc);
  return record;
}

function removePendingByName({ pendingFile, name }) {
  const doc = readPendingArtifacts({ pendingFile });
  if (doc.pending.length === 0) return false;
  const kept = doc.pending.filter((entry) => entry?.name !== name);
  if (kept.length === doc.pending.length) return false;
  doc.pending = kept;
  writeJsonAtomic(pendingFile, doc);
  return true;
}

/**
 * Deliver one artifact through an object store and record its content-hash
 * reference in the git-tracked reference map.
 *
 * @param {object} args
 * @param {string} args.name            logical artifact name (key in the ref map)
 * @param {Buffer|Uint8Array|string} [args.bytes] payload bytes
 * @param {string} [args.sourcePath]    file path payload (used when `bytes` is absent)
 * @param {object} args.store           { bucket, putObject({key,body,contentType,sha256,ref}), hasObject?({key}) }
 * @param {string} args.refsFile        JSON reference map path (small, git-friendly)
 * @param {string} args.pendingFile     JSON pending retry journal path
 * @param {string} [args.prefix]        object key prefix (default: store.prefix or "artifacts")
 * @param {string} [args.contentType]
 * @param {() => string} [args.now]
 */
export async function deliverArtifact({
  name,
  bytes,
  sourcePath,
  contentType = "application/octet-stream",
  store,
  refsFile,
  pendingFile,
  prefix,
  now = () => new Date().toISOString(),
} = {}) {
  const artifactName = normalizeArtifactName(name);
  const payload = resolvePayload({ bytes, sourcePath });
  const { store: adapter, bucket } = resolveStore(store);
  if (!refsFile) throw new ArtifactDeliveryError("ARTIFACT_REFS_FILE_REQUIRED", "refsFile 必填（git 只存引用映射）");
  if (!pendingFile) throw new ArtifactDeliveryError("ARTIFACT_PENDING_FILE_REQUIRED", "pendingFile 必填（失败保留待重试记录）");
  // Validate the existing files BEFORE touching the store: a corrupt journal
  // must not lead to an upload whose reference cannot be recorded.
  readArtifactRefMap({ refsFile });
  readPendingArtifacts({ pendingFile });

  const sha256 = sha256Of(payload);
  const ref = contentRefForHash(sha256);
  const effectivePrefix = normalizePrefix(prefix ?? adapter.prefix ?? DEFAULT_ARTIFACT_PREFIX);
  const key = objectKeyForHash(sha256, { prefix: effectivePrefix });

  let deduplicated = false;
  try {
    const exists = await storeHasObject(adapter, key);
    if (exists) {
      deduplicated = true;
    } else {
      const put = await storePutObject(adapter, { key, body: payload, contentType, sha256, ref });
      if (!put.ok) throw storeFailureOf(put);
    }
  } catch (err) {
    const code = failureCodeOf(err);
    const message = String(err?.message || err).slice(0, 500);
    let pending = null;
    let pendingSaved = false;
    let pendingError = null;
    try {
      pending = upsertPendingFailure({
        pendingFile, name: artifactName, ref, sha256, bytes: payload.length, bucket, key,
        prefix: effectivePrefix, contentType, sourcePath, code, error: message, now,
      });
      pendingSaved = true;
    } catch (writeErr) {
      pendingError = String(writeErr?.message || writeErr);
    }
    return {
      ok: false,
      name: artifactName,
      code,
      error: message,
      ref: null,
      sha256,
      bytes: payload.length,
      bucket,
      key,
      pending,
      pendingSaved,
      ...(pendingError ? { pendingError } : {}),
    };
  }

  // Store accepted the object → now (and only now) update the reference map.
  const map = readArtifactRefMap({ refsFile });
  const existing = Object.hasOwn(map.refs, artifactName) ? map.refs[artifactName] : null;
  let mapUpdated = false;
  if (!existing || existing.ref !== ref) {
    map.refs[artifactName] = {
      name: artifactName,
      ref,
      sha256,
      bytes: payload.length,
      bucket,
      key,
      contentType,
      deliveredAt: existing?.ref === ref && existing?.deliveredAt ? existing.deliveredAt : now(),
    };
    writeJsonAtomic(refsFile, map);
    mapUpdated = true;
  }
  let pendingCleared = false;
  try {
    pendingCleared = removePendingByName({ pendingFile, name: artifactName });
  } catch (err) {
    return {
      ok: true,
      name: artifactName,
      ref,
      sha256,
      bytes: payload.length,
      bucket,
      key,
      deduplicated,
      mapUpdated,
      pendingCleared: false,
      pendingError: String(err?.message || err),
    };
  }
  return {
    ok: true,
    name: artifactName,
    ref,
    sha256,
    bytes: payload.length,
    bucket,
    key,
    deduplicated,
    mapUpdated,
    pendingCleared,
  };
}

function bumpPendingFailure({ pendingFile, record, code, error, now }) {
  const doc = readPendingArtifacts({ pendingFile });
  const index = doc.pending.findIndex((entry) => entry?.name === record.name);
  if (index < 0) return record;
  const next = {
    ...doc.pending[index],
    status: "pending",
    attempts: (Number(doc.pending[index].attempts) || 0) + 1,
    lastCode: code,
    lastError: String(error ?? "").slice(0, 500),
    lastAttemptAt: now(),
  };
  doc.pending[index] = next;
  writeJsonAtomic(pendingFile, doc);
  return next;
}

/**
 * Retry pending deliveries after the object store comes back. Each record is
 * re-read from its `sourcePath` (or `resolvePayload(record)`), its sha256 must
 * still match the recorded hash, and only a successful store write moves the
 * reference into the map and removes the pending record.
 */
export async function retryPendingArtifacts({
  store,
  refsFile,
  pendingFile,
  resolvePayload: resolvePayloadHook,
  now = () => new Date().toISOString(),
} = {}) {
  resolveStore(store);
  if (!refsFile) throw new ArtifactDeliveryError("ARTIFACT_REFS_FILE_REQUIRED", "refsFile 必填");
  if (!pendingFile) throw new ArtifactDeliveryError("ARTIFACT_PENDING_FILE_REQUIRED", "pendingFile 必填");
  readArtifactRefMap({ refsFile });
  const snapshot = [...readPendingArtifacts({ pendingFile }).pending];
  const delivered = [];
  const remaining = [];
  for (const record of snapshot) {
    let payload;
    try {
      if (typeof resolvePayloadHook === "function") {
        const supplied = await resolvePayloadHook(record);
        if (supplied !== undefined && supplied !== null) payload = normalizeArtifactBytes(supplied);
      }
      if (!payload) {
        if (!record?.sourcePath) {
          throw new ArtifactDeliveryError(
            "ARTIFACT_PENDING_SOURCE_MISSING",
            `待重试记录 ${record?.name} 没有 sourcePath，且未提供 resolvePayload`,
          );
        }
        payload = fs.readFileSync(record.sourcePath);
      }
    } catch (err) {
      const code = typeof err?.code === "string" ? err.code : "ARTIFACT_PENDING_SOURCE_UNREADABLE";
      remaining.push(bumpPendingFailure({ pendingFile, record, code, error: err?.message || err, now }));
      continue;
    }
    const actualHash = sha256Of(payload);
    if (actualHash !== record.sha256) {
      remaining.push(bumpPendingFailure({
        pendingFile,
        record,
        code: "ARTIFACT_PENDING_CONTENT_CHANGED",
        error: `待重试产物内容已变化（期望 ${record.sha256}，实际 ${actualHash}）`,
        now,
      }));
      continue;
    }
    const result = await deliverArtifact({
      name: record.name,
      bytes: payload,
      contentType: record.contentType,
      store,
      refsFile,
      pendingFile,
      prefix: record.prefix,
      now,
    });
    if (result.ok) delivered.push(result);
    else remaining.push(result.pending ?? record);
  }
  return { ok: remaining.length === 0, attempted: snapshot.length, delivered, remaining };
}

/**
 * Directory-backed object store for local/smoke runs. Production uses
 * `createS3ArtifactStore`; both expose the same `{ bucket, hasObject, putObject }`.
 */
export function createDirectoryArtifactStore({ root, bucket = "artifacts", prefix = DEFAULT_ARTIFACT_PREFIX } = {}) {
  if (!root) throw new ArtifactDeliveryError("ARTIFACT_STORE_ROOT_REQUIRED", "directory store 需要 root");
  const base = path.resolve(root);
  const objectPath = (key) => path.join(base, bucket, ...String(key).split("/"));
  return {
    kind: "directory",
    bucket,
    prefix,
    async hasObject({ key }) {
      return fs.existsSync(objectPath(key));
    },
    async putObject({ key, body }) {
      try {
        const file = objectPath(key);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
        fs.writeFileSync(tmp, body);
        fs.renameSync(tmp, file);
        return { ok: true, status: 200 };
      } catch (err) {
        return { ok: false, status: 0, error: String(err?.message || err) };
      }
    },
  };
}

/**
 * S3-compatible (SigV4) object store adapter backed by lib/s3.js. `hasObject`
 * lists the exact content-addressed key so a repeated delivery skips the PUT;
 * any non-2xx/network failure is surfaced as a typed store failure.
 */
export function createS3ArtifactStore({
  endpoint,
  bucket,
  accessKey,
  secretKey,
  region = "us-east-1",
  prefix = DEFAULT_ARTIFACT_PREFIX,
  timeoutMs = 60000,
  listTimeoutMs = 15000,
} = {}) {
  if (!endpoint || !bucket || !accessKey || !secretKey) {
    throw new ArtifactDeliveryError(
      "ARTIFACT_S3_CONFIG_REQUIRED",
      "S3 object store 需要 endpoint/bucket/accessKey/secretKey",
    );
  }
  return {
    kind: "s3",
    bucket,
    prefix,
    async hasObject({ key }) {
      const result = await s3ListObjects({
        endpoint, bucket, prefix: key, accessKey, secretKey, region, maxKeys: 10, timeoutMs: listTimeoutMs,
      });
      if (!result.ok) {
        const err = new Error(String(result.error || `object store unreachable (HTTP ${result.status})`));
        err.code = Number(result.status) > 0 ? ARTIFACT_STORE_ERROR : ARTIFACT_STORE_UNREACHABLE;
        err.status = result.status;
        throw err;
      }
      return result.keys.some((item) => item.key === key);
    },
    async putObject({ key, body, contentType }) {
      const result = await s3PutObject({
        endpoint, bucket, key, body, accessKey, secretKey, region, contentType, timeoutMs,
      });
      if (!result.ok) return result;
      return { ok: true, status: result.status ?? 200 };
    },
  };
}