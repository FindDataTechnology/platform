// ── 剧创产物批次账本与回查/重下载（product-blueprints/video-creation.yaml us-jc-asset-list）──
//
// 三条纪律：
//   1. 批次是回查单位：每次生成提交一个 batch（batch_id + assets[]），每条 asset 落
//      asset_id / file_path / generated_at；按批次回查返回每条的 asset_id、file_path、
//      生成时点，以及可重下载地址（按 file_path 取回同一产物）。
//   2. 可用性以真实存储为准：列表回查时逐条检查存储根目录下的文件是否存在且是普通文件；
//      存储侧已清理的条目明确标注「产物不可取回」（status=unavailable / retrievable=false /
//      unavailable_reason=file_missing / download_path=null），不假装可下载；下载接口对这类
//      条目返回 410 ASSET_UNAVAILABLE，而不是 404 空响应冒充可下载。
//   3. 账本持久化：可选的 JSON 账本（catalogPath）原子写入（tmp + rename），新实例可读回
//      历史批次；损坏的账本报 CATALOG_CORRUPTED，不静默当空账。
//
// 范围边界：本模块是仓内的产物批次账本/回查口径器，不接剧创外部生成服务，不把
// fd-juchuang 本体搬进本仓；file_path 映射到存储根目录（默认 web/public，可经
// VIDEO_CREATION_ASSET_ROOT 覆盖），路径规范化拒绝 `..` 越界与符号链接逃逸。

import fs from "node:fs";
import path from "node:path";
import { repoRoot, storeDir } from "../paths.js";

export const SCHEMA = "video-creation-asset-catalog/1";

export const ASSET_STATUS = Object.freeze({
  AVAILABLE: "available",
  UNAVAILABLE: "unavailable",
});

export const ASSET_STATUS_LABELS = Object.freeze({
  available: "可取回",
  unavailable: "产物不可取回",
});

export const UNAVAILABLE_REASON_LABELS = Object.freeze({
  file_missing: "存储侧已清理或文件不存在",
  not_a_file: "存储路径不是文件",
  storage_unreadable: "存储侧不可读",
});

const MIME_BY_EXT = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".m4v": "video/x-m4v",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
});

function hasControlChar(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export class AssetCatalogError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "AssetCatalogError";
    this.code = code;
    Object.assign(this, extra);
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.field ? { field: this.field } : {}),
      ...(this.batch_id ? { batch_id: this.batch_id } : {}),
      ...(this.asset_id ? { asset_id: this.asset_id } : {}),
      ...(this.file_path ? { file_path: this.file_path } : {}),
      ...(this.unavailable_reason ? { unavailable_reason: this.unavailable_reason } : {}),
    };
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";

export function normalizeFilePath(value, field = "file_path") {
  if (isBlank(value)) {
    throw new AssetCatalogError("MISSING_FILE_PATH", `${field} 缺失`, { field });
  }
  if (typeof value !== "string") {
    throw new AssetCatalogError("INVALID_FILE_PATH", `${field} 必须是字符串：${JSON.stringify(value)}`, { field });
  }
  let raw = value.trim();
  if (raw.includes("\0") || raw.includes("\\") || hasControlChar(raw)) {
    throw new AssetCatalogError("INVALID_FILE_PATH", `${field} 含非法字符：${JSON.stringify(value)}`, { field });
  }
  if (raw.includes("?") || raw.includes("#")) {
    throw new AssetCatalogError("INVALID_FILE_PATH", `${field} 必须是纯路径（不含 query/hash）：${JSON.stringify(value)}`, { field });
  }
  raw = raw.replace(/\/{2,}/g, "/");
  if (!raw.startsWith("/")) raw = `/${raw}`;
  const segments = raw.split("/").filter(Boolean);
  if (segments.length === 0) {
    throw new AssetCatalogError("INVALID_FILE_PATH", `${field} 不能是存储根目录本身：${JSON.stringify(value)}`, { field });
  }
  for (const seg of segments) {
    if (seg === "." || seg === "..") {
      throw new AssetCatalogError("INVALID_FILE_PATH", `${field} 不得包含 . 或 .. 路径段（越出存储根目录）：${JSON.stringify(value)}`, { field });
    }
  }
  return `/${segments.join("/")}`;
}

export function normalizeGeneratedAt(value, field = "generated_at") {
  if (isBlank(value)) {
    throw new AssetCatalogError("MISSING_GENERATED_AT", `${field} 缺失（每条产物必须带生成时点）`, { field });
  }
  const ms = typeof value === "number" ? value : (typeof value === "string" ? Date.parse(value.trim()) : Number.NaN);
  if (!Number.isFinite(ms)) {
    throw new AssetCatalogError("INVALID_GENERATED_AT", `${field} 不是可解析的时间：${JSON.stringify(value)}`, { field });
  }
  return new Date(ms).toISOString();
}

function resolveUnderRoot(root, normalizedFilePath, field = "file_path") {
  const rootAbs = path.resolve(root);
  const target = path.resolve(rootAbs, `.${normalizedFilePath}`);
  if (target !== rootAbs && !target.startsWith(rootAbs + path.sep)) {
    throw new AssetCatalogError("INVALID_FILE_PATH", `${field} 越出存储根目录：${normalizedFilePath}`, { field, file_path: normalizedFilePath });
  }
  return target;
}

function unavailableMessage(filePath, reason) {
  const label = UNAVAILABLE_REASON_LABELS[reason] ?? UNAVAILABLE_REASON_LABELS.storage_unreadable;
  return `产物不可取回：${filePath}（${label}）`;
}

function errorCodeOf(err) {
  return typeof err?.code === "string" ? err.code : "";
}

export class VideoCreationAssetCatalog {
  constructor({ root, catalogPath = null } = {}) {
    if (typeof root !== "string" || !root.trim()) {
      throw new AssetCatalogError("MISSING_STORAGE_ROOT", "存储根目录 root 必填（用于把 file_path 映射到真实文件）");
    }
    this.root = path.resolve(root);
    this.catalogPath = catalogPath ? path.resolve(catalogPath) : null;
    this.batches = [];
    this.batchIndex = new Map();
    this.assetIndex = new Map();
    this.assetsByPath = new Map();
    this.#load();
  }

  #load() {
    if (!this.catalogPath || !fs.existsSync(this.catalogPath)) return;
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(this.catalogPath, "utf8"));
    } catch (err) {
      throw new AssetCatalogError("CATALOG_CORRUPTED", `产物账本读不出：${this.catalogPath}（${err?.message ?? err}）`);
    }
    if (!doc || typeof doc !== "object" || doc.schema !== SCHEMA || !Array.isArray(doc.batches)) {
      throw new AssetCatalogError("CATALOG_CORRUPTED", `产物账本格式不符（需 schema=${SCHEMA} 与 batches[]）：${this.catalogPath}`);
    }
    try {
      const knownBatches = new Map();
      const knownAssets = new Map();
      const loaded = [];
      for (const raw of doc.batches) {
        const batch = this.#normalizeBatchInput(raw, { knownBatches, knownAssets });
        knownBatches.set(batch.batch_id, batch);
        for (const asset of batch.assets) knownAssets.set(asset.asset_id, asset);
        loaded.push(batch);
      }
      this.#commit(loaded);
    } catch (err) {
      this.batches = [];
      this.batchIndex = new Map();
      this.assetIndex = new Map();
      this.assetsByPath = new Map();
      throw new AssetCatalogError("CATALOG_CORRUPTED", `产物账本条目非法：${this.catalogPath}（${err?.message ?? err}）`);
    }
  }

  #normalizeBatchInput(input, { knownBatches = this.batchIndex, knownAssets = this.assetIndex } = {}) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new AssetCatalogError("INVALID_BATCH", "批次必须是对象（batch_id + assets[]）");
    }
    const batchId = typeof input.batch_id === "string" ? input.batch_id.trim() : "";
    if (!batchId) {
      throw new AssetCatalogError("MISSING_BATCH_ID", "batch_id 缺失（批次回查需要批次标识）", { field: "batch_id" });
    }
    if (knownBatches.has(batchId)) {
      throw new AssetCatalogError("DUPLICATE_BATCH_ID", `批次已存在：${batchId}`, { batch_id: batchId });
    }
    const rawAssets = input.assets;
    if (!Array.isArray(rawAssets) || rawAssets.length === 0) {
      throw new AssetCatalogError("MISSING_ASSETS", "批次必须包含非空 assets[]（产物列表）", { batch_id: batchId });
    }
    const batchGeneratedRaw = isBlank(input.generated_at) ? null : input.generated_at;
    const seenAssetIds = new Set();
    const assets = rawAssets.map((raw, i) => {
      const at = `assets[${i}]`;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new AssetCatalogError("INVALID_ASSET", `${at} 必须是对象`, { field: at });
      }
      const assetId = typeof raw.asset_id === "string" ? raw.asset_id.trim() : "";
      if (!assetId) {
        throw new AssetCatalogError("MISSING_ASSET_ID", `${at}.asset_id 缺失`, { field: `${at}.asset_id` });
      }
      if (knownAssets.has(assetId) || seenAssetIds.has(assetId)) {
        throw new AssetCatalogError("DUPLICATE_ASSET_ID", `产物已存在：${assetId}`, { asset_id: assetId });
      }
      seenAssetIds.add(assetId);
      const filePath = normalizeFilePath(raw.file_path, `${at}.file_path`);
      resolveUnderRoot(this.root, filePath, `${at}.file_path`);
      const generatedRaw = isBlank(raw.generated_at) ? batchGeneratedRaw : raw.generated_at;
      const generatedAt = normalizeGeneratedAt(generatedRaw, `${at}.generated_at`);
      const asset = { asset_id: assetId, file_path: filePath, generated_at: generatedAt };
      if (!isBlank(raw.kind)) asset.kind = String(raw.kind).trim();
      if (!isBlank(raw.mime)) asset.mime = String(raw.mime).trim();
      for (const key of ["width", "height", "duration_sec"]) {
        if (raw[key] === undefined || raw[key] === null) continue;
        const n = Number(raw[key]);
        if (!Number.isFinite(n) || n < 0) {
          throw new AssetCatalogError("INVALID_ASSET_METADATA", `${at}.${key} 必须是非负数字：${JSON.stringify(raw[key])}`, { field: `${at}.${key}` });
        }
        asset[key] = n;
      }
      return asset;
    });
    const batchGeneratedAt = normalizeGeneratedAt(batchGeneratedRaw ?? assets[0].generated_at, "generated_at");
    return { batch_id: batchId, generated_at: batchGeneratedAt, assets };
  }

  #persist(nextBatches) {
    if (!this.catalogPath) return;
    let tmp = null;
    try {
      fs.mkdirSync(path.dirname(this.catalogPath), { recursive: true });
      tmp = `${this.catalogPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
      fs.writeFileSync(tmp, `${JSON.stringify({ schema: SCHEMA, batches: nextBatches }, null, 2)}\n`);
      fs.renameSync(tmp, this.catalogPath);
    } catch (err) {
      if (tmp) {
        try { fs.unlinkSync(tmp); } catch { /* best-effort cleanup */ }
      }
      throw new AssetCatalogError("CATALOG_WRITE_FAILED", `产物账本写入失败：${this.catalogPath}（${err?.message ?? err}）`);
    }
  }

  #commit(batches) {
    const cloned = batches.map((batch) => ({
      batch_id: batch.batch_id,
      generated_at: batch.generated_at,
      assets: batch.assets.map((asset) => ({ ...asset })),
    }));
    const batchIndex = new Map();
    const assetIndex = new Map();
    const assetsByPath = new Map();
    for (const batch of cloned) {
      batchIndex.set(batch.batch_id, batch);
      for (const asset of batch.assets) {
        const record = { ...asset, batch_id: batch.batch_id };
        assetIndex.set(asset.asset_id, record);
        const rows = assetsByPath.get(asset.file_path) ?? [];
        rows.push(record);
        assetsByPath.set(asset.file_path, rows);
      }
    }
    this.batches = cloned;
    this.batchIndex = batchIndex;
    this.assetIndex = assetIndex;
    this.assetsByPath = assetsByPath;
  }

  #availability(filePath) {
    const target = resolveUnderRoot(this.root, filePath);
    let info = null;
    let reason = null;
    try {
      info = fs.statSync(target);
    } catch (err) {
      reason = errorCodeOf(err) === "ENOENT" || errorCodeOf(err) === "ENOTDIR" ? "file_missing" : "storage_unreadable";
      return { info: null, reason };
    }
    if (!info.isFile()) {
      return { info: null, reason: "not_a_file" };
    }
    return { info, reason: null };
  }

  #assetView(record) {
    const { info, reason } = this.#availability(record.file_path);
    const retrievable = Boolean(info && info.isFile());
    const view = {
      batch_id: record.batch_id,
      asset_id: record.asset_id,
      file_path: record.file_path,
      generated_at: record.generated_at,
    };
    for (const key of ["kind", "mime", "width", "height", "duration_sec"]) {
      if (record[key] !== undefined) view[key] = record[key];
    }
    view.status = retrievable ? ASSET_STATUS.AVAILABLE : ASSET_STATUS.UNAVAILABLE;
    view.status_label = retrievable ? ASSET_STATUS_LABELS.available : ASSET_STATUS_LABELS.unavailable;
    view.retrievable = retrievable;
    if (retrievable) {
      view.size_bytes = info.size;
      view.download_path = `/api/video-creation/assets/download?file_path=${encodeURIComponent(record.file_path)}`;
    } else {
      view.unavailable_reason = reason;
      view.download_path = null;
      view.message = unavailableMessage(record.file_path, reason);
    }
    return view;
  }

  /** 记录一个生成批次（batch_id + assets[]）；原子落盘后返回该批次的回查视图。 */
  recordBatch(input) {
    const batch = this.#normalizeBatchInput(input);
    const nextBatches = [...this.batches, batch];
    this.#persist(nextBatches);
    this.#commit(nextBatches);
    return this.listBatch(batch.batch_id);
  }

  /** 批次列表（按生成时点倒序，含每批可用/不可取回计数）。 */
  listBatches() {
    const rows = this.batches.map((batch) => {
      const view = this.listBatch(batch.batch_id);
      return {
        batch_id: view.batch_id,
        generated_at: view.generated_at,
        asset_count: view.asset_count,
        available_count: view.available_count,
        unavailable_count: view.unavailable_count,
      };
    });
    rows.sort((a, b) => {
      const diff = Date.parse(b.generated_at) - Date.parse(a.generated_at);
      if (diff !== 0) return diff;
      if (a.batch_id < b.batch_id) return -1;
      if (a.batch_id > b.batch_id) return 1;
      return 0;
    });
    return rows;
  }

  /** 按批次回查：每条带 asset_id、file_path、generated_at 与实时可用性标注。 */
  listBatch(batchId) {
    const id = typeof batchId === "string" ? batchId.trim() : "";
    if (!id) {
      throw new AssetCatalogError("MISSING_BATCH_ID", "batch_id 缺失", { field: "batch_id" });
    }
    const batch = this.batchIndex.get(id);
    if (!batch) {
      throw new AssetCatalogError("BATCH_NOT_FOUND", `批次不存在：${batchId}`, { batch_id: String(batchId) });
    }
    const assets = batch.assets.map((asset) => this.#assetView({ ...asset, batch_id: batch.batch_id }));
    const available = assets.filter((asset) => asset.retrievable).length;
    return {
      batch_id: batch.batch_id,
      generated_at: batch.generated_at,
      asset_count: assets.length,
      available_count: available,
      unavailable_count: assets.length - available,
      assets,
    };
  }

  /** 按 asset_id 回查单条（含实时可用性标注）；不存在时具名报 ASSET_NOT_FOUND。 */
  assetFor(assetId) {
    const id = typeof assetId === "string" ? assetId.trim() : "";
    const record = id ? this.assetIndex.get(id) : null;
    if (!record) {
      throw new AssetCatalogError("ASSET_NOT_FOUND", `产物不存在：${assetId}`, { asset_id: String(assetId ?? "") });
    }
    return this.#assetView(record);
  }

  /** 按 file_path 重下载：取回登记的同一产物字节；存储已清理时具名抛 ASSET_UNAVAILABLE。 */
  downloadAsset(filePathInput) {
    const filePath = normalizeFilePath(filePathInput);
    const records = this.assetsByPath.get(filePath);
    if (!records || records.length === 0) {
      throw new AssetCatalogError("ASSET_NOT_FOUND", `产物不存在：${filePath}（未在批次账本中登记）`, { file_path: filePath });
    }
    const record = records[records.length - 1];
    const target = resolveUnderRoot(this.root, filePath);
    let info = null;
    try {
      info = fs.statSync(target);
    } catch (err) {
      const reason = errorCodeOf(err) === "ENOENT" || errorCodeOf(err) === "ENOTDIR" ? "file_missing" : "storage_unreadable";
      throw new AssetCatalogError("ASSET_UNAVAILABLE", unavailableMessage(filePath, reason), {
        file_path: filePath,
        asset_id: record.asset_id,
        unavailable_reason: reason,
      });
    }
    if (!info.isFile()) {
      throw new AssetCatalogError("ASSET_UNAVAILABLE", unavailableMessage(filePath, "not_a_file"), {
        file_path: filePath,
        asset_id: record.asset_id,
        unavailable_reason: "not_a_file",
      });
    }
    let realRoot;
    let real;
    try {
      realRoot = fs.realpathSync(this.root);
      real = fs.realpathSync(target);
    } catch {
      throw new AssetCatalogError("ASSET_UNAVAILABLE", unavailableMessage(filePath, "storage_unreadable"), {
        file_path: filePath,
        asset_id: record.asset_id,
        unavailable_reason: "storage_unreadable",
      });
    }
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
      throw new AssetCatalogError("INVALID_FILE_PATH", `file_path 通过符号链接越出存储根目录：${filePath}`, {
        field: "file_path",
        file_path: filePath,
      });
    }
    let body;
    try {
      body = fs.readFileSync(real);
    } catch {
      throw new AssetCatalogError("ASSET_UNAVAILABLE", unavailableMessage(filePath, "storage_unreadable"), {
        file_path: filePath,
        asset_id: record.asset_id,
        unavailable_reason: "storage_unreadable",
      });
    }
    const content_type = record.mime || MIME_BY_EXT[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    return {
      asset_id: record.asset_id,
      batch_id: record.batch_id,
      file_path: record.file_path,
      generated_at: record.generated_at,
      content_type,
      size_bytes: body.length,
      body,
    };
  }
}

export function defaultCatalogOptions(env = process.env) {
  const root = env.VIDEO_CREATION_ASSET_ROOT || repoRoot("web", "public");
  const catalogPath = env.VIDEO_CREATION_ASSET_CATALOG || path.join(storeDir("data"), "video-creation-assets.json");
  return { root, catalogPath };
}

let cachedDefault = null;

export function defaultVideoCreationAssetCatalog() {
  if (!cachedDefault) cachedDefault = new VideoCreationAssetCatalog(defaultCatalogOptions());
  return cachedDefault;
}