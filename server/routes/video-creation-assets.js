// server/routes/video-creation-assets.js
//
// 剧创产物按批次回查与重下载 REST 面（product-blueprints/video-creation.yaml
// us-jc-asset-list）。规则都在 lib/video-creation-asset-ledger.js 的纯逻辑里：
//   POST /api/video-creation/assets/batches                  —— 记录一个生成批次（batch_id + assets[]）
//   GET  /api/video-creation/assets/batches                  —— 批次列表（按生成时点倒序，含可用/不可取回计数）
//   GET  /api/video-creation/assets/batches/:batchId         —— 按批次回查：每条带 asset_id/file_path/generated_at 与可用性标注
//   GET  /api/video-creation/assets/download?file_path=...   —— 按 file_path 重下载同一产物真实字节
//
// 不可取回不 pretend 可下载：存储侧已清理的条目在列表里标注 status=unavailable /
// status_label=产物不可取回 / retrievable=false / download_path=null；下载返回 410
// + ASSET_UNAVAILABLE（「产物不可取回」），而不是 404 空响应。

import path from "node:path";
import {
  SCHEMA,
  defaultVideoCreationAssetCatalog,
} from "../../lib/video-creation-asset-ledger.js";

function sendError(res, err) {
  if (err?.name === "AssetCatalogError") {
    let status = 400;
    if (err.code === "BATCH_NOT_FOUND" || err.code === "ASSET_NOT_FOUND") status = 404;
    else if (err.code === "ASSET_UNAVAILABLE") status = 410;
    else if (err.code === "DUPLICATE_BATCH_ID" || err.code === "DUPLICATE_ASSET_ID") status = 409;
    return res.status(status).json({ ok: false, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerVideoCreationAssetRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerVideoCreationAssetRoutes requires app");
  const catalog = () => ctx.videoCreationAssetCatalog ?? defaultVideoCreationAssetCatalog();

  app.post("/api/video-creation/assets/batches", (req, res) => {
    try {
      const batch = catalog().recordBatch(req.body ?? {});
      res.json({ ok: true, schema: SCHEMA, batch });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/video-creation/assets/batches", (_req, res) => {
    try {
      res.json({ ok: true, schema: SCHEMA, batches: catalog().listBatches() });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/video-creation/assets/batches/:batchId", (req, res) => {
    try {
      const batch = catalog().listBatch(req.params?.batchId);
      res.json({ ok: true, schema: SCHEMA, batch });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/video-creation/assets/download", (req, res) => {
    try {
      const result = catalog().downloadAsset(req.query?.file_path);
      res.setHeader("content-type", result.content_type);
      res.setHeader("content-length", String(result.size_bytes));
      res.setHeader(
        "content-disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(result.file_path))}`,
      );
      res.setHeader("cache-control", "private, no-store");
      res.setHeader("x-asset-id", result.asset_id);
      res.setHeader("x-asset-generated-at", result.generated_at);
      res.end(result.body);
    } catch (err) {
      sendError(res, err);
    }
  });
}

export default { registerVideoCreationAssetRoutes };