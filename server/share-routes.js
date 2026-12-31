// ── Share package REST face (openspec: memory-share-package 1.2) ─────────────
//
// 回执状态机 sent → viewed 的 HTTP 面：
//   POST /api/share/packages            发送方创建分享包（需登录/分享者身份）
//   POST /api/share/packages/:id/deliver 记送达回执（kind='sent'；状态仍是 sent）
//   POST /api/share/packages/:id/open   接收者打开：写 viewed 回执 + viewed 事件
//   GET  /api/share/packages/:id/status 发送方读状态：未打开 = sent，绝不伪装 viewed
//   GET  /api/share/packages/:id        读取分享包（不可变快照 + 现行版本指针）
//
// 诚实回执的两条硬线（1.2 验收）：
//   1. 从未打开过的包读状态永远是 `sent`，响应体里不出现 viewed / 已读 字样；
//   2. 重复打开每次追加一条 viewed 事件，但 first_viewed_at 保持首次查看时间不变。
//
// 期限/撤回（410）由 1.3 在读取（GET :id）与 open 两条通道前加闸：先判撤回再判过期，
// 命中返回 410 且响应体不含包正文；撤回通道 POST /packages/:id/revoke 只追加 revoked 事件。
//
//   POST /api/share/packages/:id/revoke  责任人撤回（之后立即 410）
//
// 场景卡投影（memory-scene-projection / S-ms-scene-projection）：
//   GET /api/share/scenes/:scene/card?identity=<身份>&audience=external|internal[&generic=1]
//     按身份与授权范围投影场景卡；未选身份 400 要求先选（generic=1 显式取「通用」版本）；
//     未知身份 400 列可选身份；越界/未标外发/标记已撤/缺页的条目一律排除且不带出正文。

import { Router } from "express";
import * as dbModule from "../db.js";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { SharePackageError, SharePackageStore } from "../lib/share-package.js";
import { SceneProjectionError, loadSceneManifests, projectSceneCard } from "../lib/scene-projection.js";

function sendError(res, err) {
  if (err instanceof SharePackageError) {
    return res.status(err.status || 400).json({
      error: err.message,
      code: err.code,
      ...(err.details && typeof err.details === "object" ? err.details : {}),
    });
  }
  console.error("[share-routes] unexpected error:", err);
  return res.status(500).json({ error: "分享服务内部错误", code: "SHARE_INTERNAL_ERROR" });
}

function resolveRecipient(req, body = {}) {
  return (
    body.recipient ??
    body.viewer ??
    body.openedBy ??
    body.opened_by ??
    (req.headers?.["x-share-recipient"] !== undefined
      ? String(req.headers["x-share-recipient"])
      : undefined) ??
    req.user?.email ??
    null
  );
}

export function createShareRoutes(app, ctx = null) {
  let store = ctx?.store ?? null;
  const getStore = () => {
    if (!store) {
      store = new SharePackageStore({
        db: ctx?.db ?? dbModule.getDb(),
        now: ctx?.now,
        pages: ctx?.pages ?? null,
        ensureSchema: ctx?.ensureSchema ?? true,
      });
    }
    return store;
  };

  const router = Router();

  // 发送方创建分享包（1.1 的不可变快照；回执从 sent 态起步）。
  router.post("/packages", (req, res) => {
    try {
      const body = req.body ?? {};
      const sharedBy = body.sharedBy ?? body.shared_by ?? req.user?.email ?? null;
      const pkg = getStore().createPackage({
        pageId: body.pageId ?? body.page_id,
        sharedBy,
        audience: body.audience,
        expiresAt: body.expiresAt ?? body.expires_at,
        metadata: body.metadata,
      });
      res.status(201).json({ package: pkg });
    } catch (err) {
      sendError(res, err);
    }
  });

  // 送达回执：分享包交到接收者手里但尚未打开 → 只写 sent 回执 + delivered 事件。
  router.post("/packages/:id/deliver", (req, res) => {
    try {
      const body = req.body ?? {};
      const receipt = getStore().markDelivered(req.params.id, {
        recipient: resolveRecipient(req, body),
        at: body.at ?? body.deliveredAt,
        metadata: body.metadata,
      });
      res.json({ receipt, status: getStore().getReceiptStatus(req.params.id) });
    } catch (err) {
      sendError(res, err);
    }
  });

  // 责任人撤回（1.3）：撤回后立即 410；此前回执/事件原样保留，revoked 事件可审计。
  router.post("/packages/:id/revoke", (req, res) => {
    try {
      const body = req.body ?? {};
      const result = getStore().revokePackage(req.params.id, {
        by: body.by ?? body.actor ?? body.revokedBy ?? req.user?.email ?? null,
        reason: body.reason,
        at: body.at ?? body.revokedAt,
      });
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  // 接收者打开：产生 viewed 回执；重复打开不覆盖 first_viewed_at。
  // 1.3：过期/撤回的包在这里被闸门拦下（410，响应体无正文）。
  router.post("/packages/:id/open", (req, res) => {
    try {
      const body = req.body ?? {};
      const view = getStore().recordView(req.params.id, {
        recipient: resolveRecipient(req, body),
        at: body.at ?? body.viewedAt,
        metadata: body.metadata,
      });
      const pkg = getStore().getPackage(req.params.id);
      res.json({
        package: pkg,
        receipt: view.receipt,
        first_view: view.first_view,
        first_viewed_at: view.first_viewed_at,
        status: getStore().getReceiptStatus(req.params.id),
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  // 发送方读状态：未打开 = sent（未查看），绝不返回 viewed / 已读。
  router.get("/packages/:id/status", (req, res) => {
    try {
      res.json(getStore().getReceiptStatus(req.params.id));
    } catch (err) {
      sendError(res, err);
    }
  });

  // 读取分享包本体（只读快照 + 现行版本指针）。
  router.get("/packages/:id", (req, res) => {
    try {
      res.json({ package: getStore().getPackage(req.params.id) });
    } catch (err) {
      sendError(res, err);
    }
  });

  // 场景卡按身份投影（memory-scene-projection）：清单来自 ctx.sceneManifests 或
  // SHARE_SCENE_CARDS_DIR（缺省仓内 scene-cards/，存在才加载；没有 = 该场景未配置 → 404）。
  let sceneManifests = ctx?.sceneManifests && typeof ctx.sceneManifests === "object" ? ctx.sceneManifests : null;
  const getSceneManifests = () => {
    if (sceneManifests) return sceneManifests;
    const dir =
      ctx?.sceneCardsDir ||
      process.env.SHARE_SCENE_CARDS_DIR ||
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scene-cards");
    sceneManifests = loadSceneManifests(dir);
    return sceneManifests;
  };
  router.get("/scenes/:scene/card", (req, res) => {
    try {
      const scene = String(req.params.scene || "").trim();
      const manifests = getSceneManifests();
      const manifest = manifests[scene];
      if (!manifest) {
        const known = Object.keys(manifests);
        throw new SceneProjectionError(
          "SCENE_UNKNOWN",
          `未知场景「${scene}」（已配置场景：${known.length ? known.join("、") : "无"}）`,
          404,
          { scene, known },
        );
      }
      const shareStore = getStore();
      const genericRaw = String(req.query.generic ?? "").trim().toLowerCase();
      const card = projectSceneCard({
        manifest,
        scene,
        identity: req.query.identity,
        generic: genericRaw === "1" || genericRaw === "true",
        audience: req.query.audience ?? "external",
        db: shareStore.db,
        store: shareStore,
        now: ctx?.now,
      });
      res.json({ card });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.use("/api/share", router);
  return router;
}
