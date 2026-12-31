// server/routes/video-creation-pipeline.js
//
// 剧创生成任务提交/轮询/取回 REST 面（product-blueprints/video-creation.yaml
// us-jc-job-submit-poll）。规则都在 lib/video-creation-job-queue.js 的纯逻辑里：
//   POST /api/v1/pipeline/generate                              —— 提交生成任务（受理时计费一次）
//   GET  /api/v1/pipeline/generate/capabilities                 —— 只读能力探测（不触发计费）
//   GET  /api/v1/pipeline/generate/billing                      —— 计费账本流水 + 额度快照
//   GET  /api/v1/pipeline/generate/jobs                         —— 任务列表（可按 status 过滤）
//   GET  /api/v1/pipeline/generate/jobs/:jobId                  —— 轮询任务状态（只读，不计费）
//   GET  /api/v1/pipeline/generate/jobs/:jobId/asset            —— 完成后取回产物（未完成 409）
//   POST /api/v1/pipeline/generate/jobs/:jobId/complete         —— 完成回调（须带 asset_id + file_path）
//   POST /api/v1/pipeline/generate/jobs/:jobId/fail             —— 失败回调（须带原因）
//
// 查询不烧额度：poll / asset / capabilities / billing 只读，不追加流水、不改额度。
// 错单不静默成功：不存在的任务号 404 + JOB_NOT_FOUND（「任务不存在」）；
// 未登录 401 + LOGIN_REQUIRED（说明缺登录态 missing=login，不建任务、不写流水）；
// 车道不可用/额度不足 422 + LANE_UNAVAILABLE/INSUFFICIENT_QUOTA（missing=lane/quota）；
// 未完成取产物/终态再改 409；参数错误 400。

import {
  SCHEMA,
  VideoJobError,
  defaultVideoGenerationJobQueue,
} from "../../lib/video-creation-job-queue.js";

const BUSINESS_REJECTIONS = new Set(["INSUFFICIENT_QUOTA", "LANE_UNAVAILABLE"]);
const CONFLICTS = new Set(["DUPLICATE_JOB_ID", "JOB_NOT_OPEN", "JOB_NOT_COMPLETED", "JOB_FAILED"]);

function sendError(res, err) {
  if (err?.name === "VideoJobError") {
    let status = 400;
    if (err.code === "JOB_NOT_FOUND") status = 404;
    else if (err.code === "LOGIN_REQUIRED") status = 401;
    else if (BUSINESS_REJECTIONS.has(err.code)) status = 422;
    else if (CONFLICTS.has(err.code)) status = 409;
    return res.status(status).json({ ok: false, error: err.toJSON() });
  }
  return res.status(500).json({
    ok: false,
    error: { code: "INTERNAL", message: (err && err.message) || String(err) },
  });
}

export function registerVideoCreationPipelineRoutes(ctx = {}) {
  const { app } = ctx;
  if (!app) throw new Error("registerVideoCreationPipelineRoutes requires app");
  const queue = ctx.videoGenerationJobs ?? defaultVideoGenerationJobQueue;
  // 身份口径与其它路由家族一致：平台网关/测试写 req.user；auth 关闭时请求者即
  // cell 主人（隐式已登录）；auth 开启却没有 req.user → null，生成入口据此拒绝
  // LOGIN_REQUIRED 并明确说明缺登录态。身份只从会话解析，不读请求体。
  const resolveUser = (req) =>
    req?.user ??
    (typeof ctx.resolveUser === "function" ? ctx.resolveUser(req) : null) ??
    (ctx?.authEnabled ? null : { email: ctx?.cellUserEmail || "owner@local", groups: [] });

  app.post("/api/v1/pipeline/generate", (req, res) => {
    try {
      const body = req.body ?? {};
      const user = resolveUser(req);
      const job = queue.submit({ ...body, ts: body.ts ?? new Date().toISOString() }, { user });
      res.json({ ok: true, schema: SCHEMA, job, quota: queue.quota() });
    } catch (err) {
      sendError(res, err);
    }
  });

  // 静态路径先于 /jobs/:jobId 注册，避免被参数路由吞掉。
  app.get("/api/v1/pipeline/generate/capabilities", (_req, res) => {
    res.json({ ok: true, schema: SCHEMA, ...queue.capabilities() });
  });

  app.get("/api/v1/pipeline/generate/billing", (req, res) => {
    res.json({
      ok: true,
      schema: SCHEMA,
      entries: queue.billing({ job_id: req.query?.job_id }),
      quota: queue.quota(),
    });
  });

  app.get("/api/v1/pipeline/generate/jobs", (req, res) => {
    try {
      const jobs = queue.jobs({ status: req.query?.status });
      res.json({ ok: true, schema: SCHEMA, jobs, quota: queue.quota() });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/v1/pipeline/generate/jobs/:jobId", (req, res) => {
    try {
      const job = queue.poll(req.params?.jobId);
      res.json({ ok: true, schema: SCHEMA, job, quota: queue.quota() });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get("/api/v1/pipeline/generate/jobs/:jobId/asset", (req, res) => {
    try {
      const asset = queue.retrieveAsset(req.params?.jobId);
      res.json({ ok: true, schema: SCHEMA, asset });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/v1/pipeline/generate/jobs/:jobId/complete", (req, res) => {
    try {
      const body = req.body ?? {};
      const job = queue.complete(req.params?.jobId, {
        asset: body.asset,
        ts: body.ts ?? new Date().toISOString(),
      });
      res.json({ ok: true, schema: SCHEMA, job, quota: queue.quota() });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post("/api/v1/pipeline/generate/jobs/:jobId/fail", (req, res) => {
    try {
      const body = req.body ?? {};
      const job = queue.fail(req.params?.jobId, {
        reason: body.reason,
        ts: body.ts ?? new Date().toISOString(),
      });
      res.json({ ok: true, schema: SCHEMA, job, quota: queue.quota() });
    } catch (err) {
      sendError(res, err);
    }
  });
}

export { VideoJobError };
export default { registerVideoCreationPipelineRoutes };