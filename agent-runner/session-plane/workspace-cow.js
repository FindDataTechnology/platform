// ── 会话 workspace：内容寻址快照 + 卷级 COW 层（execution-plane-decoupling 6.2）──
//
// 三件事：
//   1) 快照：把一组文件（或目录）写成「内容寻址对象 + manifest」——manifest 本身也是
//      对象存储里的一个 blob（digest = sha256(canonical JSON)），文件按 path→{sha256,size}
//      索引；同内容只落一份（去重），任何 blob 被改都会在还原时对不上 sha256。
//   2) 还原：把 manifest 指向的 blob 读回目录（或导出为 [{path,b64}] 交给沙箱）。
//   3) COW：createWorkspaceCow({store, manifestDigest, rootDir}) 在本地落 base/（只读，
//      来自上一份 manifest）+ upper/（本会话可写）。读穿透 base，写只落 upper，base 永不被
//      改；commit() 把合并视图重新快照成新 manifest —— 未改的文件引用同一 blob（共享层），
//      改过的只新增一个 blob（新层）。旧 manifest 及它引用的 blob 保持不变。
//
// 安全：所有相对路径必须是 posix 相对路径，拒绝绝对路径、`..`、NUL 与解析后逃出目标目录的路径。

import fs from "node:fs";
import path from "node:path";
import { sha256Hex } from "./object-store.js";

export const WORKSPACE_MANIFEST_SCHEMA = "workspace-snapshot/1";

export class WorkspaceCowError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "WorkspaceCowError";
    this.code = code;
    this.detail = detail;
  }
}

export function normalizeRelPath(input) {
  if (typeof input !== "string") throw new WorkspaceCowError("UNSAFE_PATH", `路径必须是字符串：${JSON.stringify(input)}`);
  if (input.includes("\0")) throw new WorkspaceCowError("UNSAFE_PATH", "路径含 NUL");
  const s = input.replace(/\\/g, "/");
  if (s.startsWith("/")) throw new WorkspaceCowError("UNSAFE_PATH", `不许绝对路径：${input}`);
  const parts = [];
  for (const seg of s.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") throw new WorkspaceCowError("UNSAFE_PATH", `不许包含 ..：${input}`);
    parts.push(seg);
  }
  if (!parts.length) throw new WorkspaceCowError("UNSAFE_PATH", `空路径：${JSON.stringify(input)}`);
  return parts.join("/");
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function bodyOf(manifest) {
  return { schema: WORKSPACE_MANIFEST_SCHEMA, sessionId: manifest?.sessionId ?? null, files: manifest?.files ?? [] };
}

export function workspaceManifestDigest(bodyOrManifest) {
  return sha256Hex(Buffer.from(canonicalJson(bodyOf(bodyOrManifest)), "utf8"));
}

export function verifyWorkspaceManifest(manifest) {
  if (!manifest || typeof manifest !== "object") return { ok: false, reason: "not-object" };
  if (manifest.schema !== WORKSPACE_MANIFEST_SCHEMA) return { ok: false, reason: `bad-schema:${manifest.schema}` };
  if (!Array.isArray(manifest.files)) return { ok: false, reason: "files-not-array" };
  let prev = null;
  for (const f of manifest.files) {
    if (!f || typeof f !== "object") return { ok: false, reason: "bad-file-entry" };
    let p;
    try {
      p = normalizeRelPath(f.path);
    } catch {
      return { ok: false, reason: `unsafe-path:${f.path}` };
    }
    if (p !== f.path) return { ok: false, reason: `path-not-normalized:${f.path}` };
    if (prev !== null && p.localeCompare(prev) <= 0) return { ok: false, reason: `files-not-sorted-unique:${p}` };
    prev = p;
    if (typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256)) return { ok: false, reason: `bad-sha256:${p}` };
    if (!Number.isInteger(f.size) || f.size < 0) return { ok: false, reason: `bad-size:${p}` };
  }
  const digest = workspaceManifestDigest(manifest);
  if (manifest.digest !== digest) return { ok: false, reason: `digest-mismatch` };
  return { ok: true, digest };
}

function buildManifest({ sessionId = null, files }) {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const body = { schema: WORKSPACE_MANIFEST_SCHEMA, sessionId, files: sorted };
  return { ...body, digest: workspaceManifestDigest(body) };
}

export async function putWorkspaceManifest({ store, manifest }) {
  const v = verifyWorkspaceManifest(manifest);
  if (!v.ok) throw new WorkspaceCowError("MANIFEST_INVALID", `manifest 不合法：${v.reason}`);
  const bytes = Buffer.from(canonicalJson(bodyOf(manifest)), "utf8");
  const put = await store.put(bytes);
  if (put.digest !== manifest.digest) {
    throw new WorkspaceCowError("MANIFEST_DIGEST_MISMATCH", `manifest 落库 digest 不一致：${put.digest} != ${manifest.digest}`);
  }
  return manifest;
}

export async function readWorkspaceManifest({ store, digest }) {
  const bytes = await store.get(digest);
  let body;
  try {
    body = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new WorkspaceCowError("MANIFEST_CORRUPT", `manifest ${digest} 不是合法 JSON`);
  }
  const actual = sha256Hex(Buffer.from(canonicalJson(bodyOf(body)), "utf8"));
  if (actual !== digest) throw new WorkspaceCowError("MANIFEST_CORRUPT", `manifest ${digest} 内容与 digest 不符（实际 ${actual}）`);
  const manifest = { ...bodyOf(body), digest };
  const v = verifyWorkspaceManifest(manifest);
  if (!v.ok) throw new WorkspaceCowError("MANIFEST_CORRUPT", `manifest ${digest} 校验失败：${v.reason}`);
  return manifest;
}

function contentOf(f) {
  if (f && typeof f === "object" && !Buffer.isBuffer(f)) {
    if (f.b64 !== undefined) return Buffer.from(String(f.b64), "base64");
    if (f.data !== undefined) return Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), "utf8");
  }
  return Buffer.isBuffer(f) ? f : Buffer.from(String(f ?? ""), "utf8");
}

/** 把一组文件（[{path, data|b64}]）写进对象存储并产出 manifest（manifest 自身也落 store）。 */
export async function snapshotWorkspaceFiles({ store, sessionId = null, files = [] } = {}) {
  if (!store) throw new WorkspaceCowError("NO_STORE", "snapshotWorkspaceFiles 需要对象存储");
  const seen = new Set();
  const out = [];
  for (const f of files) {
    const p = normalizeRelPath(f?.path);
    if (seen.has(p)) throw new WorkspaceCowError("DUPLICATE_PATH", `同一快照里路径重复：${p}`);
    seen.add(p);
    const buf = contentOf(f);
    const put = await store.put(buf);
    out.push({ path: p, sha256: put.digest, size: buf.length });
  }
  const manifest = buildManifest({ sessionId, files: out });
  return putWorkspaceManifest({ store, manifest });
}

export const snapshotWorkspacePayload = snapshotWorkspaceFiles;

/** 读 manifest → 拉回所有 blob（逐个核对 sha256）→ 返回 [{path,b64}]（给沙箱还原用）。 */
export async function materializeWorkspacePayload({ store, manifest }) {
  const v = verifyWorkspaceManifest(manifest);
  if (!v.ok) throw new WorkspaceCowError("MANIFEST_INVALID", `manifest 不合法：${v.reason}`);
  const out = [];
  for (const f of manifest.files) {
    const buf = await store.get(f.sha256);
    if (sha256Hex(buf) !== f.sha256) throw new WorkspaceCowError("OBJECT_CORRUPT", `blob ${f.sha256} 与 manifest 记录不符`);
    out.push({ path: f.path, b64: buf.toString("base64") });
  }
  return out;
}

function safeJoin(dir, rel) {
  const p = normalizeRelPath(rel);
  const root = path.resolve(dir);
  const abs = path.resolve(root, p);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new WorkspaceCowError("UNSAFE_PATH", `路径逃出目录：${rel}`);
  return abs;
}

/** 把 manifest 写回本地目录（真盘写入），逐文件核对 sha256。 */
export async function writeWorkspaceFilesToDir({ store, manifest, dir } = {}) {
  if (!dir) throw new WorkspaceCowError("NO_DIR", "writeWorkspaceFilesToDir 需要 dir");
  const payload = await materializeWorkspacePayload({ store, manifest });
  fs.mkdirSync(dir, { recursive: true });
  let bytes = 0;
  for (const f of payload) {
    const abs = safeJoin(dir, f.path);
    const buf = Buffer.from(f.b64, "base64");
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buf);
    bytes += buf.length;
  }
  return { files: payload.length, bytes };
}

function walkFiles(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    const rel = path.relative(base, abs).split(path.sep).join("/");
    if (ent.isSymbolicLink()) continue;
    if (ent.isDirectory()) walkFiles(abs, base, out);
    else if (ent.isFile()) out.push(rel);
  }
  return out;
}

/** 目录 → 内容寻址快照（真盘扫描）。 */
export async function snapshotWorkspaceDir({ store, sessionId = null, dir } = {}) {
  if (!dir) throw new WorkspaceCowError("NO_DIR", "snapshotWorkspaceDir 需要 dir");
  const files = walkFiles(dir)
    .sort()
    .map((p) => ({ path: p, data: fs.readFileSync(path.join(dir, p)) }));
  return snapshotWorkspaceFiles({ store, sessionId, files });
}

/**
 * 卷级 COW 工作区：base/（只读基线，来自 manifestDigest）+ upper/（本层写入）。
 * 读穿透、写只进 upper、commit() 产出新 manifest；旧基线永远不被修改。
 */
export function createWorkspaceCow({ store, manifestDigest = null, rootDir } = {}) {
  if (!rootDir) throw new WorkspaceCowError("NO_ROOT", "createWorkspaceCow 需要 rootDir");
  const baseDir = path.join(rootDir, "base");
  const upperDir = path.join(rootDir, "upper");
  let current = null;

  async function init() {
    fs.mkdirSync(baseDir, { recursive: true });
    fs.mkdirSync(upperDir, { recursive: true });
    if (manifestDigest) {
      const manifest = await readWorkspaceManifest({ store, digest: manifestDigest });
      await writeWorkspaceFilesToDir({ store, manifest, dir: baseDir });
      for (const f of manifest.files) {
        const abs = safeJoin(baseDir, f.path);
        fs.chmodSync(abs, 0o444);
      }
      current = manifest;
    }
    return api;
  }

  function readFile(rel) {
    const p = normalizeRelPath(rel);
    const up = safeJoin(upperDir, p);
    if (fs.existsSync(up) && fs.statSync(up).isFile()) return fs.readFileSync(up);
    const base = safeJoin(baseDir, p);
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return fs.readFileSync(base);
    throw new WorkspaceCowError("NOT_FOUND", `工作区里没有文件 ${p}`);
  }

  function writeFile(rel, data) {
    const p = normalizeRelPath(rel);
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
    const up = safeJoin(upperDir, p);
    fs.mkdirSync(path.dirname(up), { recursive: true });
    fs.writeFileSync(up, buf);
    return { path: p, size: buf.length, sha256: sha256Hex(buf) };
  }

  function has(rel) {
    try {
      const p = normalizeRelPath(rel);
      return fs.existsSync(safeJoin(upperDir, p)) || fs.existsSync(safeJoin(baseDir, p));
    } catch {
      return false;
    }
  }

  function list() {
    const all = new Set([...walkFiles(baseDir), ...walkFiles(upperDir)]);
    return [...all].sort();
  }

  function stat(rel) {
    const p = normalizeRelPath(rel);
    const up = safeJoin(upperDir, p);
    if (fs.existsSync(up) && fs.statSync(up).isFile()) return { size: fs.statSync(up).size, source: "upper" };
    const base = safeJoin(baseDir, p);
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return { size: fs.statSync(base).size, source: "base" };
    return null;
  }

  // 合并视图快照成新 manifest：未改文件复用 base 的 blob（同 sha256），改过/新增的写新 blob。
  async function commit({ sessionId = null } = {}) {
    const files = list().map((p) => ({ path: p, data: readFile(p) }));
    const manifest = await snapshotWorkspaceFiles({ store, sessionId, files });
    return manifest;
  }

  function destroy() {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }

  const api = {
    rootDir,
    baseDir,
    upperDir,
    init,
    readFile,
    writeFile,
    has,
    list,
    stat,
    commit,
    destroy,
    currentManifest: () => current,
    baselineDigest: () => manifestDigest,
  };
  return api;
}
