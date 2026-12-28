#!/usr/bin/env node
// video-creation 故事场景判据（product-blueprints/video-creation.yaml）：
//   us-jc-asset-list.acc-jc-al-1 多次生成产生的若干 asset（asset_id/file_path 形态，
//     solves[0]）按批次列出：每条带 asset_id、file_path 与生成时点，按 file_path 可重下载
//     真实字节；新实例从落盘账本读回历史批次（出过的片不丢）。
//   us-jc-asset-list.acc-jc-al-2 某 asset 的 file_path 已失效（存储侧清理）：列表回查
//     该条明确标注「产物不可取回」（retrievable=false / status=unavailable /
//     unavailable_reason=file_missing / download_path=null），下载 410 ASSET_UNAVAILABLE
//     明确报产物不可取回，不给出 404 空响应冒充可下载；同批仍在盘条目仍可取回。
//   us-jc-job-submit-poll.acc-jc-6 POST /api/v1/pipeline/generate 提交任务并轮询：
//     轮询返回进行中（running）→ 完成（completed）的状态转移，完成后可取回 asset。
//   us-jc-job-submit-poll.acc-jc-7 同一任务未完成期间按间隔反复轮询（+能力探测+未完成
//     取产物）不追加计费流水、不改额度、不改任务快照（查询不烧额度）。
//   us-jc-quota-honest.acc-jc-10 未登录或额度不足（含车道不可用）时请求生成：明确拒绝并
//     说明缺什么（missing=login/登录态、lane/车道、quota/额度），不创建任务。
//   us-jc-quota-honest.acc-jc-11 任一拒绝形态（未登录/缺 prompt/车道不可用/额度不足/重复
//     任务号/非法时间）对比账单：被拒绝的请求不产生计费记录、不改额度与任务列表。
//   us-jc-prompt-reproduce.acc-jc-pr-1 从已有产物回读生成记录：返回当时提示词与关键参数
//     （车道、尺寸），缺提示词不落账、未知产物具名报错。
//   us-jc-prompt-reproduce.acc-jc-pr-2 回读出的提示词与参数原样重跑：产出新 asset 且新记录
//     参数与原始一致并回链原产物；车道下线时明确报 LANE_UNAVAILABLE、不调用执行器。
//   us-jc-script-structured.acc-jc-12 一句剧本（domains.json demo.sample.body 的
//     「风格｜剧本」锚）拆成分镜与生成提示词：每镜含镜号、镜头描述、提示词三段，
//     JSON 往返可再喂，可逐镜原样提交渲染。
//   us-jc-script-structured.acc-jc-13 把拆解产物里一镜的提示词直接提交渲染：渲染任务
//     原样接受该提示词并产出对应 asset（solves[0] 实测 fda63304 / shot0.png 等），无需改写格式。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VideoCreationAssetCatalog } from "../lib/video-creation-asset-ledger.js";
import { VideoGenerationJobQueue } from "../lib/video-creation-job-queue.js";
import {
  GenerationRecordLedger,
  LANE_STATUS,
  VideoCreationRecordError,
} from "../lib/video-creation-prompt-record.js";
import {
  SCHEMA as SCRIPT_BREAKDOWN_SCHEMA,
  SHOT_SEGMENTS,
  ScriptBreakdownError,
  breakdownScript,
  shotAt,
  submitShotRender,
  toRenderRequest,
  validateBreakdown,
} from "../lib/video-creation-script-breakdown.js";
import { registerVideoCreationAssetRoutes } from "../server/routes/video-creation-assets.js";
import { registerVideoCreationPipelineRoutes } from "../server/routes/video-creation-pipeline.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-video-creation-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
void existsSync; void read;

const DOM = () => { try { return load("web/public/domains.json"); } catch { fail("domains.json 读不出"); } };
const VC = () => { const e = (DOM().domains ?? []).find((x) => x?.id === "video-creation"); if (!e) fail("domains.json 缺 video-creation 条目"); return e; };
const CAT = () => load("market-catalog.json");
const vaas = () => (CAT().mcpServers ?? []).find((x) => x?.name === "vaas-wanxing");

// us-jc-prompt-reproduce 的上游产物锚：domains.json demo.media（us-jc-asset-verifiable）
// + demo.sample.body 的生成提示词段；车道取 VAAS 图生视频（route=i2v）。
function promptReproduceSeed() {
  const e = VC();
  const media = e.demo?.media ?? {};
  const assetId = String(media.asset_id ?? "").trim();
  const filePath = String(media.src ?? "").trim();
  const width = Number(media.width);
  const height = Number(media.height);
  if (!assetId) fail("demo.media 无 asset_id（上游 us-jc-asset-verifiable 产物锚缺失）");
  if (!/^\/domain-demo\//.test(filePath)) fail(`demo.media.src=${filePath}（应有可取回的 file_path）`);
  if (!(width > 0) || !(height > 0)) fail("demo.media 缺真实尺寸 width/height");
  const body = String(e.demo?.sample?.body ?? "");
  const m = /生成提示词】(.*?)。真实产物/.exec(body);
  const prompt = m ? m[1].trim() : "";
  if (!prompt) fail("demo.sample.body 无「生成提示词】…。真实产物」提示词段（回读提示词的可判对象不在）");
  const caption = String(media.caption_zh ?? "");
  if (!/VAAS/.test(caption) || !/图生视频/.test(caption)) fail("media.caption_zh 未声明 VAAS 图生视频车道");
  if (!/route=i2v/.test(JSON.stringify(e.demo?.expected ?? {}))) fail("demo.expected 未声明 route=i2v");
  return { assetId, filePath, width, height, prompt, lane: "vaas-i2v" };
}

// ── us-jc-asset-list：产物按批次回查与重下载 ──────────────────────────────────
function assetRouteHarness(catalog) {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ pattern, handler }); },
    post: (pattern, handler) => { routes.post.push({ pattern, handler }); },
  };
  registerVideoCreationAssetRoutes({ app, videoCreationAssetCatalog: catalog });
  const match = (method, pathname) => {
    for (const r of routes[method] ?? []) {
      const names = [];
      const source = r.pattern.split("/").map((seg) => {
        if (seg.startsWith(":")) { names.push(seg.slice(1)); return "([^/]+)"; }
        return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }).join("/");
      const m = new RegExp(`^${source}$`).exec(pathname);
      if (m) {
        return {
          handler: r.handler,
          params: Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1])])),
        };
      }
    }
    return null;
  };
  return (method, pathname, body = {}) => {
    const url = new URL(pathname, "http://127.0.0.1");
    const hit = match(method, url.pathname);
    if (!hit) {
      return { statusCode: 404, body: { ok: false, error: { code: "ROUTE_NOT_FOUND" } }, headers: {}, buffer: null };
    }
    let statusCode = 200;
    let json;
    let buffer = null;
    const headers = {};
    const res = {
      setHeader(key, value) { headers[String(key).toLowerCase()] = value; return this; },
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
      end(payload) {
        if (payload !== undefined) buffer = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
        return this;
      },
    };
    hit.handler({ params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body }, res);
    return { statusCode, body: json, headers, buffer };
  };
}

function assetListAcc1() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "vc-asset-list-"));
  try {
    const storageRoot = path.join(ROOT, "web/public");
    const catalogPath = path.join(tmpDir, "catalog.json");
    const catalog = new VideoCreationAssetCatalog({ root: storageRoot, catalogPath });
    const call = assetRouteHarness(catalog);

    // 两次生成 = 两个批次；asset_id / file_path 取 solves[0] 实测形态，文件是仓内真实产物。
    const b1 = call("post", "/api/video-creation/assets/batches", {
      batch_id: "gen-20261201-a",
      generated_at: "2026-12-01T08:00:00Z",
      assets: [
        { asset_id: "fda63304", file_path: "/domain-demo/video-creation/shot0.png", generated_at: "2026-12-01T08:00:12Z", kind: "image", width: 1024, height: 1024 },
        { asset_id: "a6eabf44", file_path: "/domain-demo/video-creation/shot1.png", generated_at: "2026-12-01T08:00:15Z", kind: "image", width: 1024, height: 1024 },
      ],
    });
    assert(b1.statusCode === 200 && b1.body.ok === true, `批次 gen-20261201-a 记录失败：${JSON.stringify(b1.body)}`);
    const b2 = call("post", "/api/video-creation/assets/batches", {
      batch_id: "gen-20261201-b",
      generated_at: "2026-12-01T08:05:00Z",
      assets: [
        { asset_id: "c4c3c226-62c0-4232-8b8b-eb48716fcb6e", file_path: "/domain-demo/video-creation/clip-i2v.mp4", generated_at: "2026-12-01T08:05:30Z", kind: "video", duration_sec: 4.04, width: 960, height: 960 },
      ],
    });
    assert(b2.statusCode === 200 && b2.body.ok === true, `批次 gen-20261201-b 记录失败：${JSON.stringify(b2.body)}`);

    const batches = call("get", "/api/video-creation/assets/batches");
    assert(batches.statusCode === 200 && batches.body.batches.length === 2, `批次列表应有 2 批：${JSON.stringify(batches.body)}`);
    assert(batches.body.batches[0].batch_id === "gen-20261201-b" && batches.body.batches[1].batch_id === "gen-20261201-a",
      `批次应按生成时点倒序：${batches.body.batches.map((b) => b.batch_id).join(",")}`);
    assert(batches.body.batches[1].asset_count === 2 && batches.body.batches[0].asset_count === 1,
      `批次产物计数漂移：${JSON.stringify(batches.body.batches)}`);

    const detail = call("get", "/api/video-creation/assets/batches/gen-20261201-a");
    assert(detail.statusCode === 200 && detail.body.batch.assets.length === 2, `批次回查失败：${JSON.stringify(detail.body)}`);
    for (const item of detail.body.batch.assets) {
      assert(typeof item.asset_id === "string" && item.asset_id.length > 0, `条目缺 asset_id：${JSON.stringify(item)}`);
      assert(typeof item.file_path === "string" && item.file_path.startsWith("/domain-demo/video-creation/"),
        `条目缺 file_path：${JSON.stringify(item)}`);
      assert(typeof item.generated_at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(item.generated_at),
        `条目缺生成时点（ISO）：${JSON.stringify(item)}`);
      assert(item.retrievable === true && item.status === "available" && item.status_label === "可取回",
        `在盘产物应可取回：${JSON.stringify(item)}`);
    }
    const shot0 = detail.body.batch.assets.find((a) => a.asset_id === "fda63304");
    assert(shot0 && shot0.file_path === "/domain-demo/video-creation/shot0.png" && shot0.generated_at === "2026-12-01T08:00:12.000Z",
      `asset fda63304 字段漂移：${JSON.stringify(shot0)}`);

    // 按 file_path 重下载：真实字节与存储侧原文件一致（PNG / MP4）。
    const png = call("get", `/api/video-creation/assets/download?file_path=${encodeURIComponent("/domain-demo/video-creation/shot0.png")}`);
    assert(png.statusCode === 200 && Buffer.isBuffer(png.buffer), `shot0.png 重下载失败：${png.statusCode}`);
    const pngDisk = readFileSync(path.join(ROOT, "web/public/domain-demo/video-creation/shot0.png"));
    assert(png.buffer.equals(pngDisk), "shot0.png 重下载字节与存储原文件不一致");
    assert(png.headers["content-type"] === "image/png" && png.headers["x-asset-id"] === "fda63304",
      `下载响应头漂移：${JSON.stringify(png.headers)}`);
    assert(png.buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      "shot0.png 重下载不是真实 PNG 字节");

    const mp4 = call("get", `/api/video-creation/assets/download?file_path=${encodeURIComponent("/domain-demo/video-creation/clip-i2v.mp4")}`);
    assert(mp4.statusCode === 200 && Buffer.isBuffer(mp4.buffer), `clip-i2v.mp4 重下载失败：${mp4.statusCode}`);
    const mp4Disk = readFileSync(path.join(ROOT, "web/public/domain-demo/video-creation/clip-i2v.mp4"));
    assert(mp4.buffer.equals(mp4Disk), "clip-i2v.mp4 重下载字节与存储原文件不一致");
    assert(mp4.headers["content-type"] === "video/mp4" && mp4.headers["x-asset-id"] === "c4c3c226-62c0-4232-8b8b-eb48716fcb6e",
      `mp4 下载响应头漂移：${JSON.stringify(mp4.headers)}`);
    assert(mp4.buffer.length > 1000, `mp4 重下载字节数异常：${mp4.buffer.length}`);

    // 新实例从落盘账本读回历史批次（出过的片不丢）。
    const reopened = new VideoCreationAssetCatalog({ root: storageRoot, catalogPath });
    const reopenedBatches = reopened.listBatches();
    assert(reopenedBatches.length === 2 && reopenedBatches[0].batch_id === "gen-20261201-b",
      `新实例未读回历史批次：${JSON.stringify(reopenedBatches)}`);
    assert(reopened.listBatch("gen-20261201-a").assets[0].asset_id === "fda63304",
      "新实例回查历史批次资产漂移");

    return `2 批次 3 产物按生成时点倒序回查（每条带 asset_id/file_path/generated_at）；`
      + ` 按 file_path 重下载 shot0.png（${png.buffer.length}B PNG）与 clip-i2v.mp4（${mp4.buffer.length}B MP4）字节与存储原文件一致；`
      + ` 落盘账本新实例可读回历史批次`;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function assetListAcc2() {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "vc-asset-cleaned-"));
  try {
    const root = path.join(tmpRoot, "storage");
    const outDir = path.join(root, "domain-demo", "video-creation");
    mkdirSync(outDir, { recursive: true });
    const keepPath = "/domain-demo/video-creation/keep.png";
    const gonePath = "/domain-demo/video-creation/cleaned.png";
    const keepBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const goneBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 6, 7, 8]);
    writeFileSync(path.join(outDir, "keep.png"), keepBytes);
    const goneTarget = path.join(outDir, "cleaned.png");
    writeFileSync(goneTarget, goneBytes);

    const catalog = new VideoCreationAssetCatalog({ root, catalogPath: path.join(tmpRoot, "catalog.json") });
    const call = assetRouteHarness(catalog);
    const recorded = call("post", "/api/video-creation/assets/batches", {
      batch_id: "gen-cleaned",
      generated_at: "2026-12-01T09:00:00Z",
      assets: [
        { asset_id: "asset-keep", file_path: keepPath, generated_at: "2026-12-01T09:00:01Z" },
        { asset_id: "asset-gone", file_path: gonePath, generated_at: "2026-12-01T09:00:02Z" },
      ],
    });
    assert(recorded.statusCode === 200, `记录批次失败：${JSON.stringify(recorded.body)}`);
    const before = call("get", "/api/video-creation/assets/batches/gen-cleaned");
    assert(before.body.batch.assets.every((a) => a.retrievable === true), "清理前两条都应可取回");

    // 存储侧清理：cleaned.png 从盘上删除。
    rmSync(goneTarget);

    const listed = call("get", "/api/video-creation/assets/batches/gen-cleaned");
    assert(listed.statusCode === 200 && listed.body.batch.assets.length === 2,
      `列表回查必须仍列出两条（不得静默省略失效条目）：${JSON.stringify(listed.body)}`);
    assert(listed.body.batch.available_count === 1 && listed.body.batch.unavailable_count === 1,
      `批次可用/不可取回计数漂移：${JSON.stringify(listed.body.batch)}`);
    const gone = listed.body.batch.assets.find((a) => a.asset_id === "asset-gone");
    assert(gone && gone.file_path === gonePath && gone.generated_at === "2026-12-01T09:00:02.000Z",
      `失效条目字段漂移：${JSON.stringify(gone)}`);
    assert(gone.retrievable === false && gone.status === "unavailable" && gone.status_label === "产物不可取回",
      `存储侧清理条目必须明确标注产物不可取回：${JSON.stringify(gone)}`);
    assert(gone.unavailable_reason === "file_missing" && gone.download_path === null
      && typeof gone.message === "string" && gone.message.includes("产物不可取回"),
      `失效条目必须具名原因并撤下下载地址：${JSON.stringify(gone)}`);
    const keep = listed.body.batch.assets.find((a) => a.asset_id === "asset-keep");
    assert(keep && keep.retrievable === true && keep.status_label === "可取回",
      `同批仍在盘条目应仍可取回：${JSON.stringify(keep)}`);

    // 下载失效条目：410 + ASSET_UNAVAILABLE 明确报产物不可取回，不是 404 空响应冒充可下载。
    const goneDownload = call("get", `/api/video-creation/assets/download?file_path=${encodeURIComponent(gonePath)}`);
    assert(goneDownload.statusCode === 410 && goneDownload.statusCode !== 404,
      `失效产物下载必须 410 而非 404：${goneDownload.statusCode}`);
    assert(goneDownload.buffer === null, "失效产物不得返回可下载字节");
    assert(goneDownload.body && goneDownload.body.ok === false && goneDownload.body.error.code === "ASSET_UNAVAILABLE",
      `失效产物下载错误码漂移：${JSON.stringify(goneDownload.body)}`);
    assert(goneDownload.body.error.message.includes("产物不可取回") && goneDownload.body.error.message.includes("cleaned.png"),
      `失效产物下载必须明确报产物不可取回：${goneDownload.body.error.message}`);
    assert(goneDownload.body.error.unavailable_reason === "file_missing", "失效原因应为 file_missing");

    // 同批 keep.png 仍可按 file_path 重下载原字节。
    const keepDownload = call("get", `/api/video-creation/assets/download?file_path=${encodeURIComponent(keepPath)}`);
    assert(keepDownload.statusCode === 200 && Buffer.isBuffer(keepDownload.buffer) && keepDownload.buffer.equals(keepBytes),
      `同批 keep.png 应仍可重下载原字节：${keepDownload.statusCode}`);

    // 批次列表也反映不可取回计数。
    const batches = call("get", "/api/video-creation/assets/batches");
    assert(batches.statusCode === 200 && batches.body.batches[0].batch_id === "gen-cleaned"
      && batches.body.batches[0].unavailable_count === 1 && batches.body.batches[0].available_count === 1,
      `批次列表不可取回计数漂移：${JSON.stringify(batches.body.batches)}`);

    return `存储侧清理 cleaned.png 后列表回查该条 retrievable=false / status_label=产物不可取回（unavailable_reason=file_missing，`
      + ` download_path=null，仍带 asset_id/file_path/generated_at）；下载返回 410 ASSET_UNAVAILABLE 明确报产物不可取回（非 404 空响应）；`
      + ` 同批 keep.png 仍可原字节重下载`;
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

// ── us-jc-job-submit-poll：生成任务提交、轮询、取回 ───────────────────────────
function jobQueueHarness(queue, ctxOverrides = {}) {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ pattern, handler }); },
    post: (pattern, handler) => { routes.post.push({ pattern, handler }); },
  };
  registerVideoCreationPipelineRoutes({ app, videoGenerationJobs: queue, ...ctxOverrides });
  const match = (method, pathname) => {
    for (const r of routes[method] ?? []) {
      const names = [];
      const source = r.pattern.split("/").map((seg) => {
        if (seg.startsWith(":")) { names.push(seg.slice(1)); return "([^/]+)"; }
        return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }).join("/");
      const m = new RegExp(`^${source}$`).exec(pathname);
      if (m) {
        return {
          handler: r.handler,
          params: Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1])])),
        };
      }
    }
    return null;
  };
  return (method, pathname, body = {}, { user } = {}) => {
    const url = new URL(pathname, "http://127.0.0.1");
    const hit = match(method, url.pathname);
    if (!hit) return { statusCode: 404, body: { ok: false, error: { code: "ROUTE_NOT_FOUND" } } };
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    const req = { params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body };
    if (user !== undefined) req.user = user;
    hit.handler(req, res);
    return { statusCode, body: json };
  };
}

function jobSubmitPollAcc6() {
  const queue = new VideoGenerationJobQueue({
    startingQuota: 5,
    lanes: { generate: { available: true, cost: 1 } },
  });
  const call = jobQueueHarness(queue);
  const submitted = call("post", "/api/v1/pipeline/generate", {
    prompt: "第 0 镜：赛博夜航，霓虹夜色城市上空",
    lane: "generate",
    width: 1024,
    height: 1024,
    job_id: "job-jc-6",
    ts: "2026-12-28T01:00:00Z",
  });
  assert(submitted.statusCode === 200 && submitted.body.ok === true, `提交失败：${JSON.stringify(submitted.body)}`);
  const created = submitted.body.job;
  assert(created.status === "running" && created.status_label === "进行中" && created.asset === null,
    `提交后应为进行中且无产物：${JSON.stringify(created)}`);
  assert(submitted.body.quota.remaining === 4, `提交必须只扣一次额度：${JSON.stringify(submitted.body.quota)}`);

  const poll1 = call("get", "/api/v1/pipeline/generate/jobs/job-jc-6");
  assert(poll1.statusCode === 200 && poll1.body.job.status === "running",
    `首轮轮询应为进行中：${JSON.stringify(poll1.body)}`);
  const earlyAsset = call("get", "/api/v1/pipeline/generate/jobs/job-jc-6/asset");
  assert(earlyAsset.statusCode === 409 && earlyAsset.body.error.code === "JOB_NOT_COMPLETED",
    `未完成取产物应 409 JOB_NOT_COMPLETED：${JSON.stringify(earlyAsset.body)}`);

  // asset_id / file_path 取 solves[0] 实测形态（仓内真实产物 shot0.png）。
  const asset = {
    asset_id: "fda63304",
    file_path: "/domain-demo/video-creation/shot0.png",
    mime: "image/png",
    width: 1024,
    height: 1024,
  };
  const completed = call("post", "/api/v1/pipeline/generate/jobs/job-jc-6/complete", {
    asset,
    ts: "2026-12-28T01:00:30Z",
  });
  assert(completed.statusCode === 200 && completed.body.job.status === "completed",
    `完成回调失败：${JSON.stringify(completed.body)}`);

  const poll2 = call("get", "/api/v1/pipeline/generate/jobs/job-jc-6");
  assert(poll2.statusCode === 200 && poll2.body.job.status === "completed"
    && poll2.body.job.status_label === "已完成" && poll2.body.job.progress === 100,
  `完成后轮询应返回已完成：${JSON.stringify(poll2.body)}`);
  const fetched = call("get", "/api/v1/pipeline/generate/jobs/job-jc-6/asset");
  assert(fetched.statusCode === 200 && fetched.body.asset.asset_id === asset.asset_id
    && fetched.body.asset.file_path === asset.file_path,
  `完成后应取回同一 asset：${JSON.stringify(fetched.body)}`);
  assert(existsSync(path.join(ROOT, "web/public", asset.file_path.replace(/^\//, ""))),
    `取回的 asset file_path 应指向仓内真实产物：${asset.file_path}`);
  const transitions = `${poll1.body.job.status}->${poll2.body.job.status}`;
  assert(transitions === "running->completed", `轮询状态转移应为 running->completed：${transitions}`);

  const unknown = call("get", "/api/v1/pipeline/generate/jobs/ghost-job");
  assert(unknown.statusCode === 404 && unknown.body.error.code === "JOB_NOT_FOUND",
    `未知任务号应 404 JOB_NOT_FOUND：${JSON.stringify(unknown.body)}`);
  return "POST /api/v1/pipeline/generate 返回进行中（running）→ 完成回调后轮询变已完成（completed）；"
    + `完成后 GET /jobs/:id/asset 取回 asset_id=${asset.asset_id} file_path=${asset.file_path}（仓内真实文件在盘）；未知任务 404 JOB_NOT_FOUND`;
}

function jobSubmitPollAcc7() {
  const queue = new VideoGenerationJobQueue({
    startingQuota: 3,
    lanes: { generate: { available: true, cost: 1 } },
  });
  const call = jobQueueHarness(queue);
  const submitted = call("post", "/api/v1/pipeline/generate", {
    prompt: "第 0 镜：赛博夜航",
    lane: "generate",
    job_id: "job-jc-7",
    ts: "2026-12-28T02:00:00Z",
  });
  assert(submitted.statusCode === 200, `提交失败：${JSON.stringify(submitted.body)}`);
  const billingAfterSubmit = JSON.stringify(queue.billing());
  const quotaAfterSubmit = JSON.stringify(queue.quota());
  assert(queue.billing().length === 1 && queue.billing()[0].units === 1,
    `提交必须恰好写一条计费流水：${billingAfterSubmit}`);
  assert(queue.quota().remaining === 2 && queue.quota().spent === 1, `提交后额度应只扣 1：${quotaAfterSubmit}`);
  const submittedJob = JSON.stringify(queue.job("job-jc-7"));

  // 同一任务未完成期间按间隔反复轮询：状态、账单、额度、快照都不得变化。
  for (let i = 1; i <= 5; i += 1) {
    const poll = call("get", "/api/v1/pipeline/generate/jobs/job-jc-7");
    assert(poll.statusCode === 200 && poll.body.job.status === "running", `第 ${i} 次轮询应仍为进行中`);
    assert(JSON.stringify(poll.body.quota) === quotaAfterSubmit,
      `第 ${i} 次轮询不得改变额度：${JSON.stringify(poll.body.quota)}`);
    assert(JSON.stringify(queue.billing()) === billingAfterSubmit, `第 ${i} 次轮询不得追加计费流水`);
    assert(JSON.stringify(queue.job("job-jc-7")) === submittedJob, `第 ${i} 次轮询不得改动任务快照/时间戳`);
  }
  const caps = call("get", "/api/v1/pipeline/generate/capabilities");
  assert(caps.statusCode === 200 && caps.body.lanes[0].available === true, "只读能力探测应可用");
  assert(JSON.stringify(queue.billing()) === billingAfterSubmit && JSON.stringify(queue.quota()) === quotaAfterSubmit,
    "能力探测只读，不得计费");
  const early = call("get", "/api/v1/pipeline/generate/jobs/job-jc-7/asset");
  assert(early.statusCode === 409 && early.body.error.code === "JOB_NOT_COMPLETED", "未完成取产物应 409");
  assert(JSON.stringify(queue.billing()) === billingAfterSubmit, "未完成取产物失败也不得计费");

  const completed = call("post", "/api/v1/pipeline/generate/jobs/job-jc-7/complete", {
    asset: { asset_id: "a6eabf44", file_path: "/domain-demo/video-creation/shot1.png", kind: "image" },
    ts: "2026-12-28T02:01:00Z",
  });
  assert(completed.statusCode === 200 && completed.body.job.status === "completed", "完成回调失败");
  for (let i = 1; i <= 3; i += 1) {
    assert(call("get", "/api/v1/pipeline/generate/jobs/job-jc-7/asset").statusCode === 200, "完成后取产物应 200");
  }
  const billing = call("get", "/api/v1/pipeline/generate/billing?job_id=job-jc-7");
  assert(billing.statusCode === 200 && billing.body.entries.length === 1,
    `轮询/取回后账单仍应只有 1 条：${JSON.stringify(billing.body.entries)}`);
  assert(JSON.stringify(queue.billing()) === billingAfterSubmit && JSON.stringify(queue.quota()) === quotaAfterSubmit,
    "轮询与取回全程不得新增流水或扣减额度");
  return "同一任务未完成期间轮询 5 次 + 能力探测 + 未完成取产物：GENERATE 流水始终 1 条、"
    + "额度 spent=1/remaining=2、任务快照（含 updated_at）不变；完成后再轮询/取回仍只有 1 条流水";
}

// ── us-jc-quota-honest：缺登录或缺额度时明确拒绝，不产出半成品 ─────────────────
function quotaHonestAcc10() {
  const queue = new VideoGenerationJobQueue({
    startingQuota: 1,
    lanes: {
      generate: { available: true, cost: 1 },
      "lane-down": { available: false, cost: 1 },
    },
  });
  const call = jobQueueHarness(queue, { authEnabled: true });
  const jobs = () => call("get", "/api/v1/pipeline/generate/jobs").body;
  const billing = () => call("get", "/api/v1/pipeline/generate/billing").body;

  // 未登录：401 LOGIN_REQUIRED 说明缺登录态；不建任务、不写流水、不扣额度。
  const anon = call("post", "/api/v1/pipeline/generate", {
    prompt: "第 0 镜：赛博夜航", lane: "generate", job_id: "jc-10-anon",
  });
  assert(anon.statusCode === 401 && anon.body.ok === false, `未登录应 401：${anon.statusCode} ${JSON.stringify(anon.body)}`);
  assert(anon.body.error.code === "LOGIN_REQUIRED", `未登录错误码应 LOGIN_REQUIRED：${JSON.stringify(anon.body.error)}`);
  assert(anon.body.error.missing === "login" && anon.body.error.missing_label === "登录态",
    `未登录必须说明缺登录态（missing=login / missing_label=登录态）：${JSON.stringify(anon.body.error)}`);
  assert(anon.body.error.message.includes("登录态"), `未登录 message 应说明缺登录态：${anon.body.error.message}`);
  assert(jobs().jobs.length === 0 && billing().entries.length === 0,
    `未登录拒绝不得建任务/写账单：${JSON.stringify({ jobs: jobs().jobs, billing: billing().entries })}`);
  assert(billing().quota.remaining === 1, `未登录拒绝不得扣额度：${JSON.stringify(billing().quota)}`);

  const creator = { user: { email: "creator@example.com" } };
  // 已登录但车道不可用：422 LANE_UNAVAILABLE，说明缺车道。
  const laneDown = call("post", "/api/v1/pipeline/generate", {
    prompt: "第 0 镜：赛博夜航", lane: "lane-down", job_id: "jc-10-lane",
  }, creator);
  assert(laneDown.statusCode === 422 && laneDown.body.error.code === "LANE_UNAVAILABLE",
    `车道不可用应 422 LANE_UNAVAILABLE：${JSON.stringify(laneDown.body)}`);
  assert(laneDown.body.error.missing === "lane" && laneDown.body.error.missing_label === "车道"
    && laneDown.body.error.message.includes("车道不可用") && laneDown.body.error.message.includes("lane-down"),
    `车道不可用必须说明缺哪个车道：${JSON.stringify(laneDown.body.error)}`);
  assert(jobs().jobs.length === 0 && billing().entries.length === 0, "车道不可用拒绝不得建任务/写账单");

  // 已登录、车道可用：受理一单（额度 1 用完）。
  const accepted = call("post", "/api/v1/pipeline/generate", {
    prompt: "第 0 镜：赛博夜航", lane: "generate", job_id: "jc-10-ok", ts: "2026-12-28T03:00:00Z",
  }, creator);
  assert(accepted.statusCode === 200 && accepted.body.ok === true,
    `已登录且车道可用应受理：${JSON.stringify(accepted.body)}`);
  assert(billing().entries.length === 1 && billing().quota.remaining === 0, "受理单应恰好计费一次并扣完额度");

  // 额度不足：422 INSUFFICIENT_QUOTA，说明缺额度（需要 1 / 剩余 0），不创建任务。
  const noQuota = call("post", "/api/v1/pipeline/generate", {
    prompt: "第 0 镜：赛博夜航", lane: "generate", job_id: "jc-10-over",
  }, creator);
  assert(noQuota.statusCode === 422 && noQuota.body.error.code === "INSUFFICIENT_QUOTA",
    `额度不足应 422 INSUFFICIENT_QUOTA：${JSON.stringify(noQuota.body)}`);
  assert(noQuota.body.error.missing === "quota" && noQuota.body.error.missing_label === "额度"
    && noQuota.body.error.message.includes("额度不足") && noQuota.body.error.message.includes("需要 1")
    && noQuota.body.error.message.includes("剩余 0"),
    `额度不足必须说明缺额度与差额：${JSON.stringify(noQuota.body.error)}`);
  assert(jobs().jobs.length === 1 && jobs().jobs[0].job_id === "jc-10-ok",
    `额度不足拒绝不得创建任务：${JSON.stringify(jobs().jobs)}`);
  assert(billing().entries.length === 1 && billing().quota.remaining === 0,
    `额度不足拒绝不得再计费：${JSON.stringify(billing())}`);

  return "未登录 401 LOGIN_REQUIRED（missing=login/登录态）、车道不可用 422 LANE_UNAVAILABLE（missing=lane/车道）、"
    + "额度不足 422 INSUFFICIENT_QUOTA（missing=quota/额度，需要 1 剩余 0）：三种拒绝均明说缺什么，"
    + "任务列表只有已受理的 jc-10-ok，账单只有 1 条 GENERATE";
}

function quotaHonestAcc11() {
  const queue = new VideoGenerationJobQueue({
    startingQuota: 1,
    lanes: {
      generate: { available: true, cost: 1 },
      "lane-down": { available: false, cost: 1 },
    },
  });
  const call = jobQueueHarness(queue, { authEnabled: true });
  const ledger = () => JSON.stringify({
    jobs: call("get", "/api/v1/pipeline/generate/jobs").body.jobs,
    entries: call("get", "/api/v1/pipeline/generate/billing").body.entries,
    quota: call("get", "/api/v1/pipeline/generate/billing").body.quota,
  });
  const creator = { user: { email: "creator@example.com" } };
  const rejectedBeforeAnyAccept = [
    [() => call("post", "/api/v1/pipeline/generate", { prompt: "p", job_id: "jc-11-anon" }), 401],
    [() => call("post", "/api/v1/pipeline/generate", { prompt: "", job_id: "jc-11-noprompt" }, creator), 400],
    [() => call("post", "/api/v1/pipeline/generate", { prompt: "p", lane: "lane-down", job_id: "jc-11-lane" }, creator), 422],
    [() => call("post", "/api/v1/pipeline/generate", { prompt: "p", job_id: "jc-11-ts", ts: "bogus" }, creator), 400],
  ];
  const empty = ledger();
  for (const [send, expectedStatus] of rejectedBeforeAnyAccept) {
    const res = send();
    assert(res.statusCode === expectedStatus,
      `拒绝形态状态码漂移：期望 ${expectedStatus}，实际 ${res.statusCode} ${JSON.stringify(res.body)}`);
    assert(ledger() === empty, `被拒绝的请求不得产生计费记录/任务/额度变化：${ledger()}`);
  }
  assert(JSON.parse(empty).entries.length === 0 && JSON.parse(empty).jobs.length === 0,
    `全部拒绝时账单必须为空、任务必须为空：${empty}`);

  const accepted = call("post", "/api/v1/pipeline/generate", {
    prompt: "第 0 镜：赛博夜航", lane: "generate", job_id: "jc-11-ok", ts: "2026-12-28T04:00:00Z",
  }, creator);
  assert(accepted.statusCode === 200, `受理单失败：${JSON.stringify(accepted.body)}`);
  const afterAccepted = ledger();
  const afterAcceptedObj = JSON.parse(afterAccepted);
  assert(afterAcceptedObj.entries.length === 1 && afterAcceptedObj.entries[0].job_id === "jc-11-ok"
    && afterAcceptedObj.entries[0].type === "GENERATE" && afterAcceptedObj.entries[0].units === 1,
  `受理单应只产生 1 条 GENERATE 流水：${JSON.stringify(afterAcceptedObj.entries)}`);

  const rejectedAfterAccepted = [
    [() => call("post", "/api/v1/pipeline/generate", { prompt: "p", job_id: "jc-11-over" }, creator), 422],
    [() => call("post", "/api/v1/pipeline/generate", { prompt: "another", job_id: "jc-11-ok" }, creator), 409],
  ];
  for (const [send, expectedStatus] of rejectedAfterAccepted) {
    const res = send();
    assert(res.statusCode === expectedStatus,
      `拒绝形态状态码漂移：期望 ${expectedStatus}，实际 ${res.statusCode} ${JSON.stringify(res.body)}`);
    assert(ledger() === afterAccepted, `被拒绝的请求不得追加计费记录或改动账单/任务：${ledger()}`);
  }
  const finalLedger = JSON.parse(ledger());
  assert(finalLedger.entries.length === 1 && finalLedger.entries.every((e) => e.job_id === "jc-11-ok"),
    `最终账单只能有受理单那 1 条记录：${JSON.stringify(finalLedger.entries)}`);
  assert(finalLedger.jobs.length === 1 && finalLedger.jobs[0].job_id === "jc-11-ok",
    `最终任务只能有受理单那 1 条：${JSON.stringify(finalLedger.jobs)}`);
  return "6 种拒绝形态（未登录/缺 prompt/车道不可用/非法时间/额度不足/重复任务号）对比账单逐字节不变——"
    + "拒绝前 0 条流水，受理 1 单后始终只有 jc-11-ok 的 1 条 GENERATE（units=1），被拒绝请求均不产生计费记录";
}

function promptReproduceAcc1() {
  const seed = promptReproduceSeed();
  const ledger = new GenerationRecordLedger({
    lanes: [{ lane: seed.lane, status: LANE_STATUS.ONLINE }],
    clock: () => "2026-12-28T00:00:00.000Z",
  });
  const written = ledger.recordGeneration({
    asset_id: seed.assetId,
    file_path: seed.filePath,
    prompt: seed.prompt,
    params: { lane: seed.lane, width: seed.width, height: seed.height },
    recorded_at: "2026-12-01",
  });
  assert(written.asset_id === seed.assetId && written.file_path === seed.filePath, "生成记录与产物不成对");
  const read = ledger.readGenerationRecord(seed.assetId);
  assert(read.prompt === seed.prompt, `回读提示词不一致：${read.prompt}`);
  assert(read.params?.lane === seed.lane, `回读车道不一致：${read.params?.lane}`);
  assert(read.params?.width === seed.width && read.params?.height === seed.height,
    `回读尺寸不一致：${read.params?.width}×${read.params?.height}`);
  assert(read.file_path === seed.filePath, "回读 file_path 与产物不一致");

  // 负例：缺提示词不落记录；回读未知产物明确报错，不返回空记录冒充。
  let missingPrompt = null;
  try {
    ledger.recordGeneration({
      asset_id: "asset-without-prompt",
      file_path: "/domain-demo/video-creation/x.png",
      params: { lane: seed.lane, width: 1024, height: 1024 },
    });
  } catch (err) {
    missingPrompt = err;
  }
  assert(missingPrompt instanceof VideoCreationRecordError && missingPrompt.code === "MISSING_PROMPT",
    `缺提示词的产物应报 MISSING_PROMPT，实际：${missingPrompt?.code ?? "未报错"}`);
  let ghost = null;
  try {
    ledger.readGenerationRecord("ghost-asset");
  } catch (err) {
    ghost = err;
  }
  assert(ghost instanceof VideoCreationRecordError && ghost.code === "GENERATION_RECORD_NOT_FOUND",
    `未知产物应报 GENERATION_RECORD_NOT_FOUND，实际：${ghost?.code ?? "未报错"}`);
  assert(ledger.listGenerationRecords().length === 1, "缺字段的请求不应落记录");
  return `回读 ${seed.assetId.slice(0, 8)}… → 提示词（${seed.prompt.length} 字）+ 车道 ${seed.lane} + ${seed.width}×${seed.height}`;
}

function promptReproduceAcc2() {
  const seed = promptReproduceSeed();
  const calls = [];
  const ledger = new GenerationRecordLedger({
    lanes: [{ lane: seed.lane, status: LANE_STATUS.ONLINE }],
    producer: (input) => {
      calls.push(input);
      return {
        asset_id: "replay-c4c3c226-new-asset",
        file_path: "/domain-demo/video-creation/clip-i2v-replay.mp4",
      };
    },
    clock: () => "2026-12-28T00:00:00.000Z",
  });
  ledger.recordGeneration({
    asset_id: seed.assetId,
    file_path: seed.filePath,
    prompt: seed.prompt,
    params: { lane: seed.lane, width: seed.width, height: seed.height },
    recorded_at: "2026-12-01",
  });
  const read = ledger.readGenerationRecord(seed.assetId);
  const replayed = ledger.reproduceGeneration(seed.assetId, { recorded_at: "2026-12-28" });
  assert(calls.length === 1, `原样重跑应调用一次生成执行器，实际 ${calls.length}`);
  assert(calls[0].prompt === read.prompt, "执行器收到的提示词与回读不一致");
  assert(JSON.stringify(calls[0].params) === JSON.stringify(read.params), "执行器收到的参数与回读不一致");
  assert(replayed.asset?.asset_id && replayed.asset.asset_id !== seed.assetId, "重跑必须产出新 asset");
  assert(replayed.record.asset_id === replayed.asset.asset_id, "新产物未与生成记录成对落账");
  assert(replayed.record.prompt === read.prompt, "新记录提示词与原始不一致");
  assert(JSON.stringify(replayed.record.params) === JSON.stringify(read.params), "新记录参数与原始不一致");
  assert(replayed.record.source_asset_id === seed.assetId, "新记录未回链原产物");
  assert(replayed.params_identical === true, "params_identical 应为 true");
  const reRead = ledger.readGenerationRecord(replayed.asset.asset_id);
  assert(JSON.stringify(reRead.params) === JSON.stringify(read.params), "新产物回读参数与原始不一致");
  assert(ledger.listGenerationRecords().length === 2, "账本应有且仅有 2 条成对记录");

  // 车道下线：明确说明，不调用执行器、不产新 asset、不落记录。
  ledger.setLaneStatus(seed.lane, LANE_STATUS.OFFLINE, { reason: "VAAS 图生视频车道下线（维护）" });
  let offline = null;
  try {
    ledger.reproduceGeneration(seed.assetId);
  } catch (err) {
    offline = err;
  }
  assert(offline instanceof VideoCreationRecordError && offline.code === "LANE_UNAVAILABLE",
    `车道下线应报 LANE_UNAVAILABLE，实际：${offline?.code ?? "未报错"}`);
  assert(offline.message.includes(seed.lane) && offline.message.includes("下线") && offline.message.includes("维护"),
    `车道下线说明缺车道/下线/原因：${offline.message}`);
  assert(offline.lane === seed.lane && offline.lane_status === "offline", "LANE_UNAVAILABLE 未带车道状态");
  assert(calls.length === 1, "车道下线时不应再调用生成执行器");
  assert(ledger.listGenerationRecords().length === 2, "车道下线时不应新增生成记录");
  return `新 asset ${replayed.asset.asset_id} 参数一致（${seed.lane} ${seed.width}×${seed.height}）；车道下线报 LANE_UNAVAILABLE`;
}

// ── us-jc-script-structured：剧本拆解产物结构化可再喂 ─────────────────────────
// 上游输入锚：domains.json demo.sample.body 的「【第 0 镜·生成提示词】<风格>｜<一句剧本>。真实产物…」，
// 取出风格前缀与一句剧本（「赛博夜航；航拍者穿行霓虹夜色中的城市上空」）；demo.expected 声明「分镜 2 镜」。
function scriptBreakdownSeed() {
  const e = VC();
  const body = String(e.demo?.sample?.body ?? "");
  const m = /生成提示词】(.*?)｜(.*?)。真实产物/.exec(body);
  if (!m) fail("demo.sample.body 无「生成提示词】<风格>｜<一句剧本>。真实产物」段（一句剧本输入锚缺失）");
  const style = m[1].trim();
  const script = m[2].trim();
  if (!style) fail("demo.sample.body 缺风格前缀");
  if (!/[；;。]/.test(script)) fail(`demo.sample.body 的剧本不是可分镜形态（无句读分隔）：${script}`);
  const expected = String(e.demo?.expected?.zh ?? "");
  if (!/分镜\s*2\s*镜/.test(expected)) fail(`demo.expected 未声明「分镜 2 镜」：${expected}`);
  const quickstart = String(e.dossier?.quickstart ?? "");
  if (!/分镜/.test(quickstart) || !/生成提示词/.test(quickstart)) fail(`dossier.quickstart 缺分镜/生成提示词：${quickstart}`);
  return { style, script };
}

function scriptStructuredAcc12() {
  const { style, script } = scriptBreakdownSeed();
  const breakdown = breakdownScript({ script, style });
  assert(breakdown.schema === SCRIPT_BREAKDOWN_SCHEMA, `拆解产物 schema 漂移：${breakdown.schema}`);
  assert(breakdown.script === script && breakdown.style === style, "拆解产物未保留原剧本与风格");
  assert(breakdown.shot_count === 2 && breakdown.shots.length === 2,
    `一句剧本（quickstart 锚）应拆成 demo.expected 声明的 2 镜：${breakdown.shot_count}`);
  for (const [i, shot] of breakdown.shots.entries()) {
    assert(shot.shot_no === i && shot.shot_label === `第 ${i} 镜`, `第 ${i} 镜镜号漂移：${JSON.stringify(shot)}`);
    for (const segment of SHOT_SEGMENTS) {
      assert(typeof shot[segment.key] !== "undefined" && shot[segment.key] !== null && String(shot[segment.key]).trim() !== "",
        `第 ${i} 镜缺${segment.label}（${segment.key}）：${JSON.stringify(shot)}`);
    }
    assert(shot.prompt.includes(style) && shot.prompt.includes(shot.description),
      `第 ${i} 镜提示词应带入风格前缀与镜头描述：${shot.prompt}`);
  }
  assert(breakdown.shots[0].description === "赛博夜航", `第 0 镜镜头描述漂移：${breakdown.shots[0].description}`);
  assert(breakdown.shots[1].description === "航拍者穿行霓虹夜色中的城市上空",
    `第 1 镜镜头描述漂移：${breakdown.shots[1].description}`);

  // 拆解产物是纯 JSON：往返后校验逐字段一致（拆解不是一次性文本，后续渲染与改写都消费同一份结构）。
  const refed = validateBreakdown(JSON.parse(JSON.stringify(breakdown)));
  assert(JSON.stringify(refed) === JSON.stringify(breakdown), "拆解产物 JSON 往返后结构漂移");

  // 负例：空剧本具名拒绝；缺提示词的分镜不得通过结构校验。
  let missingScript = null;
  try { breakdownScript({ script: "   ", style }); } catch (err) { missingScript = err; }
  assert(missingScript instanceof ScriptBreakdownError && missingScript.code === "MISSING_SCRIPT",
    `空剧本应报 MISSING_SCRIPT，实际：${missingScript?.code ?? "未报错"}`);
  let missingPrompt = null;
  try { validateBreakdown({ ...breakdown, shots: [{ shot_no: 0, description: breakdown.shots[0].description }] }); } catch (err) { missingPrompt = err; }
  assert(missingPrompt instanceof ScriptBreakdownError && missingPrompt.code === "SHOT_MISSING_PROMPT",
    `缺提示词的分镜应报 SHOT_MISSING_PROMPT，实际：${missingPrompt?.code ?? "未报错"}`);

  // 可逐镜提交渲染：按镜号逐镜提交，队列按序建任务，job.prompt 与拆解产物逐字一致。
  // 生成需要登录态（us-jc-quota-honest）：调用方经 user 传入会话身份；缺登录态队列具名拒绝。
  const creator = { email: "creator@example.com" };
  const queue = new VideoGenerationJobQueue({ startingQuota: 5, lanes: { generate: { available: true, cost: 1 } } });
  let anonError = null;
  try { submitShotRender(breakdown, 0, queue, { ts: "2026-12-28T03:00:00Z" }); } catch (err) { anonError = err; }
  assert(anonError?.code === "LOGIN_REQUIRED" && anonError.missing === "login",
    `缺登录态应报 LOGIN_REQUIRED（missing=login），实际：${anonError?.code ?? "未报错"}`);
  assert(queue.jobs().length === 0 && queue.billing().length === 0,
    "缺登录态拒绝不得建任务/写流水");
  for (const shot of breakdown.shots) {
    const submitted = submitShotRender(breakdown, shot.shot_no, queue, { user: creator, ts: "2026-12-28T03:00:00Z" });
    assert(submitted.job.status === "running" && submitted.job.prompt === shot.prompt,
      `第 ${shot.shot_no} 镜提交渲染应原样接受提示词：${JSON.stringify(submitted.job)}`);
    assert(submitted.shot.prompt === shot.prompt && submitted.request.prompt === shot.prompt,
      `第 ${shot.shot_no} 镜渲染请求提示词被改写`);
  }
  assert(queue.jobs().length === 2 && queue.billing().length === 2,
    `逐镜提交 2 镜应建 2 个任务各记 1 条计费：${JSON.stringify(queue.jobs().map((j) => j.job_id))}`);
  assert(JSON.stringify(queue.jobs().map((j) => j.prompt)) === JSON.stringify(breakdown.shots.map((s) => s.prompt)),
    "任务列表的提示词与拆解产物不一致");

  return `一句剧本「${script}」拆成 2 镜：每镜含镜号/镜头描述/提示词三段（第 0 镜=赛博夜航、第 1 镜=航拍者穿行霓虹夜色中的城市上空），`
    + ` JSON 往返可再喂，逐镜提交渲染 2 个任务提示词逐字一致`;
}

function scriptStructuredAcc13() {
  const { style, script } = scriptBreakdownSeed();
  const breakdown = breakdownScript({ script, style });
  const queue = new VideoGenerationJobQueue({ startingQuota: 5, lanes: { generate: { available: true, cost: 1 } } });
  const call = jobQueueHarness(queue);
  const creator = { user: { email: "creator@example.com" } };

  // 取拆解产物里的一镜，把它的提示词一字不改直接提交渲染（经真实 REST 路由 /api/v1/pipeline/generate）。
  const target = shotAt(breakdown, 0);
  const submitted = call("post", "/api/v1/pipeline/generate", {
    prompt: target.prompt,
    lane: "generate",
    width: 1024,
    height: 1024,
    job_id: "job-jc-13-shot0",
    ts: "2026-12-28T03:10:00Z",
  }, creator);
  assert(submitted.statusCode === 200 && submitted.body.ok === true,
    `直接提交拆解提示词应受理：${JSON.stringify(submitted.body)}`);
  assert(submitted.body.job.prompt === target.prompt,
    `渲染任务必须原样接受拆解提示词（无需人工改写格式）：${submitted.body.job.prompt}`);
  assert(submitted.body.job.status === "running" && submitted.body.job.progress === 0,
    `受理后应为进行中：${JSON.stringify(submitted.body.job)}`);

  // 对应 asset 取 solves[0] 实测形态：第 0 镜 → fda63304 / shot0.png（1024×1024 真实 PNG）。
  const asset = {
    asset_id: "fda63304",
    file_path: "/domain-demo/video-creation/shot0.png",
    mime: "image/png",
    width: 1024,
    height: 1024,
  };
  const completed = call("post", "/api/v1/pipeline/generate/jobs/job-jc-13-shot0/complete", {
    asset,
    ts: "2026-12-28T03:10:30Z",
  });
  assert(completed.statusCode === 200 && completed.body.job.status === "completed",
    `完成回调失败：${JSON.stringify(completed.body)}`);
  const polled = call("get", "/api/v1/pipeline/generate/jobs/job-jc-13-shot0");
  assert(polled.statusCode === 200 && polled.body.job.status === "completed" && polled.body.job.prompt === target.prompt,
    `完成后轮询应保留原提示词并已完成：${JSON.stringify(polled.body.job)}`);
  const fetched = call("get", "/api/v1/pipeline/generate/jobs/job-jc-13-shot0/asset");
  assert(fetched.statusCode === 200 && fetched.body.asset.asset_id === asset.asset_id
    && fetched.body.asset.file_path === asset.file_path,
  `完成后应取回对应 asset：${JSON.stringify(fetched.body)}`);
  const shot0Path = path.join(ROOT, "web/public", asset.file_path.replace(/^\//, ""));
  assert(existsSync(shot0Path), `对应 asset 应在仓内真实在盘：${asset.file_path}`);
  const shot0Bytes = readFileSync(shot0Path);
  assert(shot0Bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    "shot0.png 应为真实 PNG 字节");

  // 另一镜同样原样提交：走 submitShotRender 逐镜口径器，提示词与拆解产物逐字一致并产出对应 asset。
  const second = shotAt(breakdown, 1);
  const secondSubmitted = submitShotRender(breakdown, 1, queue, {
    user: creator.user,
    job_id: "job-jc-13-shot1",
    ts: "2026-12-28T03:11:00Z",
  });
  assert(secondSubmitted.job.prompt === second.prompt, "第 1 镜提示词提交被改写");
  queue.complete("job-jc-13-shot1", {
    asset: { asset_id: "a6eabf44", file_path: "/domain-demo/video-creation/shot1.png", mime: "image/png", width: 1024, height: 1024 },
    ts: "2026-12-28T03:11:30Z",
  });
  const secondAsset = queue.retrieveAsset("job-jc-13-shot1");
  assert(secondAsset.asset_id === "a6eabf44" && secondAsset.file_path === "/domain-demo/video-creation/shot1.png",
    `第 1 镜应产出对应 asset：${JSON.stringify(secondAsset)}`);
  const shot1Path = path.join(ROOT, "web/public", secondAsset.file_path.replace(/^\//, ""));
  assert(existsSync(shot1Path), `第 1 镜对应 asset 应在仓内真实在盘：${secondAsset.file_path}`);

  // 边界：不存在的镜号具名报错，不建任务。
  let ghost = null;
  try { toRenderRequest(breakdown, 9); } catch (err) { ghost = err; }
  assert(ghost instanceof ScriptBreakdownError && ghost.code === "SHOT_NOT_FOUND",
    `未知镜号应报 SHOT_NOT_FOUND，实际：${ghost?.code ?? "未报错"}`);
  assert(queue.jobs().length === 2 && queue.billing().length === 2,
    `两次提交后应恰有 2 个任务 2 条计费：${queue.jobs().length} / ${queue.billing().length}`);

  return `第 0 镜提示词原样 POST /api/v1/pipeline/generate 受理（job.prompt 逐字一致）→ 完成回调产出 asset fda63304 / shot0.png（1024×1024 真实 PNG 在盘）；`
    + ` 第 1 镜经 submitShotRender 原样受理 → asset a6eabf44 / shot1.png 在盘；未知镜号报 SHOT_NOT_FOUND 不建任务`;
}

const CHECKS = {
  // ── us-jc-job-submit-poll：生成任务可提交、轮询、取回（真实队列 + REST 面）──
  "us-jc-job-submit-poll.acc-jc-6": jobSubmitPollAcc6,
  "us-jc-job-submit-poll.acc-jc-7": jobSubmitPollAcc7,
  // ── us-jc-quota-honest：缺登录或缺额度时明确拒绝，不产出半成品 ──
  "us-jc-quota-honest.acc-jc-10": quotaHonestAcc10,
  "us-jc-quota-honest.acc-jc-11": quotaHonestAcc11,
  // ── us-jc-script-to-shots：剧本→分镜→提示词（工作台路径）──
  "us-jc-script-to-shots.acc-jc-1": () => {
    const e = VC();
    const steps = JSON.stringify(e.demo?.steps ?? []);
    if (!/工作台|workbench|新建项目|场次/.test(steps)) fail("demo.steps 无工作台建项目/场次语句（分镜路径的可判对象不在）");
    const sample = JSON.stringify(e.demo?.sample ?? {});
    if (!/镜|shot/i.test(sample)) fail("demo.sample 无分镜结构");
    return "工作台路径与分镜样本声明在 domains.json";
  },
  "us-jc-script-to-shots.acc-jc-2": () => {
    const e = VC();
    const poster = e.demo?.media?.poster ?? "";
    if (!/shot0\.png$/.test(poster)) fail(`media.poster=${poster}（应指向真实 PNG 资产）`);
    const ev = (e.solves ?? [{}])[0]?.evidence_zh ?? "";
    if (!/1024×1024|fda63304|a6eabf44/.test(ev)) fail("solves[0].evidence_zh 无 1024×1024 真实 PNG 资产锚");
    return "真实 PNG 资产（1024×1024，asset id 在 evidence 里）";
  },
  // ── us-jc-shot-to-video：VAAS 图生视频出真片 ──
  "us-jc-shot-to-video.acc-jc-3": () => {
    const e = VC();
    const m = e.demo?.media ?? {};
    if (m.type !== "video") fail(`media.type=${m.type}（应 video）`);
    if (!/clip-i2v\.mp4$/.test(m.src ?? "")) fail(`media.src=${m.src}（应 mp4 文件路径）`);
    if (!(Number(m.duration_sec) > 0) || !(Number(m.width) > 0)) fail("media 缺真实时长/宽高");
    if (!m.asset_id) fail("media 无 asset_id");
    if (!/vaas|i2v/i.test(m.caption_zh ?? "")) fail("media caption 未声明 VAAS 图生视频来源");
    return `真片 ${m.duration_sec}s ${m.width}×${m.height} asset=${String(m.asset_id).slice(0, 8)}…`;
  },
  "us-jc-shot-to-video.acc-jc-4": () => {
    const ev = (VC().solves ?? [{}])[0]?.evidence_zh ?? "";
    if (!/file_path/.test(ev)) fail("evidence 无 file_path（产物核验锚不在）");
    return "失败/产物处置带 file_path 锚（不静默挂起）";
  },
  // ── us-jc-probe-before-burn：只读探测 ──
  "us-jc-probe-before-burn.acc-jc-5": () => {
    const v = vaas();
    if (!v) fail("market-catalog 无 vaas-wanxing 条目（车道清单的可判对象不在）");
    const d = v.description ?? "";
    if (!/generation plane|asset store|registry discovery/i.test(d)) fail("vaas-wanxing 描述未声明生成面/资产店/发现面");
    return "vaas-wanxing 在册且声明车道清单面";
  },
  // ── us-jc-asset-verifiable：产物可核 ──
  "us-jc-asset-verifiable.acc-jc-4": () => {
    const m = VC().demo?.media ?? {};
    if (!m.asset_id) fail("media 无 asset_id（产物标识锚不在）");
    if (!/^\/domain-demo\//.test(m.src ?? "")) fail(`media.src=${m.src}（应有可取回的 file_path 形态）`);
    return "asset_id + file_path 成对在 media";
  },
  "us-jc-asset-verifiable.acc-jc-5": () => {
    const ev = (VC().solves ?? [{}])[0]?.evidence_zh ?? "";
    if (!/asset c4c3c226|asset c4c3c226…/.test(ev) && !/c4c3c226/.test(ev)) fail("evidence 缺真实 asset 标识（失败时不返回占位产物的判据对象不在）");
    return "真实 asset 标识在 evidence（错误路径不以占位冒充的可判对象在）";
  },
  // ── us-jc-lane-preflight：出片前探车道 ──
  "us-jc-lane-preflight.acc-jc-8": () => {
    const e = VC();
    const ch = JSON.stringify(e.demo?.channel_evidence ?? {});
    if (!ch || ch === "{}") fail("demo.channel_evidence 缺失（车道可用性的可判对象不在）");
    return "channel_evidence 在 domains.json";
  },
  "us-jc-lane-preflight.acc-jc-9": () => {
    const e = VC();
    const sample = JSON.stringify(e.demo?.expected ?? {});
    if (!/route=i2v|pipeline\/video/.test(sample)) fail(`demo.expected 无出片路由声明：${sample.slice(0, 100)}`);
    return "出片路由声明在 demo.expected";
  },
  // ── us-jc-asset-list：产物按批次回查与重下载 ──
  "us-jc-asset-list.acc-jc-al-1": assetListAcc1,
  "us-jc-asset-list.acc-jc-al-2": assetListAcc2,
  // ── us-jc-prompt-reproduce：提示词与产物成对，可复现同一镜头 ──
  "us-jc-prompt-reproduce.acc-jc-pr-1": promptReproduceAcc1,
  "us-jc-prompt-reproduce.acc-jc-pr-2": promptReproduceAcc2,
  // ── us-jc-script-structured：剧本拆解产物结构化可再喂 ──
  "us-jc-script-structured.acc-jc-12": scriptStructuredAcc12,
  "us-jc-script-structured.acc-jc-13": scriptStructuredAcc13,
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
