#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// gov-politics 故事场景判据（openspec: gov-politics-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSourceAlertRouter, detectSourceAnomaly } from "../lib/source-alert-router.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-gov-politics-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

// 负例对照口：GOV_STORIES_DOMAINS_FILE 指向变异副本即可证判据会红（本仓文件不动）。
const DOM = () => {
  const p = process.env.GOV_STORIES_DOMAINS_FILE;
  try { return p ? JSON.parse(readFileSync(p, "utf8")) : load("web/public/domains.json"); }
  catch { fail(`domains.json 读不出（${p ?? "web/public/domains.json"}）`); }
};
const GOV = () => { const e = (DOM().domains ?? []).find((x) => x?.id === "gov-politics"); if (!e) fail("domains.json 缺 gov-politics"); return e; };
// sample.body 是 1000 字截断的 JSON：只解析闭合的整行对象，截断的末行不计入。
const rows = () => {
  const body = String(GOV().demo?.sample?.body ?? "");
  const parsed = (body.match(/\{"source":"[^"]+",[^}]*\}/g) ?? []).map((r) => JSON.parse(r));
  if (parsed.length < 4) fail(`sample.body 只解析出 ${parsed.length} 行完整 source（期望 ≥4）`);
  return parsed;
};

const FIELDS = ["status", "watermark_published", "watermark_item_id", "last_success_at", "last_error", "consecutive_failures", "lag_p95_seconds"];
const bySource = (id) => { const r = rows().find((x) => x.source === id); if (!r) fail(`样例缺 source=${id}`); return r; };

const CHECKS = {
  "us-gov-source-streams.acc-gov-1": () => {
    if (!/stream_health/.test(String(GOV().demo?.expected?.source ?? ""))) fail("demo.expected.source 不指向 fd-info/stream_health");
    // 全景：acc-gov-1 要求四源每条含全部七字段（不只是某处出现过字段名）
    for (const r of rows()) for (const f of FIELDS) if (!(f in r)) fail(`source=${r.source} 缺字段 ${f}`);
    return `${rows().length} 源 × ${FIELDS.length} 字段齐 + stream_health MCP 声明在`;
  },
  "us-gov-source-streams.acc-gov-2": () => {
    // 判词：lag_p95_seconds 与 watermark_published 同条共存，且 govcn 的真实滞后值可定量读出
    for (const r of rows()) {
      if (!("lag_p95_seconds" in r)) fail(`source=${r.source} 缺 lag_p95_seconds`);
      if (!("watermark_published" in r)) fail(`source=${r.source} 缺 watermark_published（对照无从谈起）`);
    }
    const gov = bySource("govcn");
    if (gov.watermark_published !== null) fail(`govcn.watermark_published 期望 null，实为 ${JSON.stringify(gov.watermark_published)}`);
    if (!(gov.lag_p95_seconds >= 1e8 && gov.lag_p95_seconds < 1e9)) fail(`govcn.lag_p95_seconds 期望 ≈3.1e8（1e8–1e9），实为 ${gov.lag_p95_seconds}`);
    return `四源 watermark/lag 同条共存；govcn null 水位 + lag=${gov.lag_p95_seconds}s（≈3.1e8）`;
  },
  "us-gov-source-health.acc-gov-3": () => {
    for (const r of rows()) for (const f of ["status", "last_success_at", "consecutive_failures", "last_error"]) if (!(f in r)) fail(`source=${r.source} 缺健康字段 ${f}`);
    if (!GOV().demo?.sample?.as_of) fail("sample 缺 as_of 时间戳");
    // 蓝图写的真实读数：cn-gov/cninfo/news-rss 均 status=ok、consecutive_failures=0、last_error=null
    for (const id of ["cn-gov", "cninfo", "news-rss"]) {
      const r = bySource(id);
      if (r.status !== "ok" || r.consecutive_failures !== 0 || r.last_error !== null) {
        fail(`source=${id} 健康读数与蓝图不符：status=${r.status} failures=${r.consecutive_failures} last_error=${JSON.stringify(r.last_error)}`);
      }
    }
    return `四源健康四字段齐 + 三源 ok/0/null 真实读数 + as_of=${GOV().demo.sample.as_of}`;
  },
  "us-gov-source-health.acc-gov-4": () => {
    const prod = GOV().demo?.channel_evidence?.product ?? {};
    if (!/zhengxin\.finddatatech\.cloud 200/.test(String(prod.evidence ?? ""))) fail("channel_evidence.product 无「zhengxin.finddatatech.cloud 200」证据");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(prod.verified_at ?? ""))) fail(`channel_evidence.product.verified_at 不是日期：${prod.verified_at}`);
    return `官网证据（${prod.verified_at} zhengxin 200）在`;
  },
  "us-gov-anomaly-surface.acc-gov-5": () => {
    const src = String(GOV().demo?.expected?.source ?? "");
    if (!/stream_health/.test(src)) fail("demo.expected.source 不指向 stream_health");
    const prompt = String(GOV().demo?.prompt ?? "");
    if (!/水位异常/.test(prompt)) fail("demo.prompt 不是「指出哪个来源当前水位异常」那一问");
    return "异常面锚到 stream_health MCP（prompt 即现场请求）";
  },
  "us-gov-anomaly-surface.acc-gov-6": () => {
    // 判词：govcn 可被客观识别——null 水位 + lag 比其余最大者大两个数量级以上，不依赖主观措辞
    const gov = bySource("govcn");
    if (gov.watermark_published !== null) fail("govcn.watermark_published 非 null——客观异常候选不成立");
    const others = rows().filter((r) => r.source !== "govcn").map((r) => r.lag_p95_seconds);
    const maxOther = Math.max(...others);
    if (!(gov.lag_p95_seconds / maxOther > 100)) fail(`govcn lag 仅比其余最大者大 ${(gov.lag_p95_seconds / maxOther).toFixed(1)}×（判据要求 >100×，即两个数量级）`);
    return `govcn 客观异常候选：null 水位 + lag ${Math.round(gov.lag_p95_seconds / maxOther)}× 于其余最大源`;
  },
  "us-gov-alert-routing.acc-gov-route-1": async () => {
    // 判词：fd-info/stream_health 样例里 govcn 水位异常；异常持续超过一个轮询窗口后
    // 按配置严重度走对应通道（严重→即时通道，轻微→摘要），同一异常同通道不重复发送。
    const sampleRows = rows();
    const asOf = Date.parse("2026-12-06T12:20:00Z");
    const govcn = sampleRows.find((r) => r.source === "govcn");
    if (!govcn) fail("样例缺 source=govcn");
    const govCheck = detectSourceAnomaly(govcn, {now: asOf});
    if (!govCheck.anomalous) fail("样例 govcn 未被判为水位异常");
    if (!govCheck.reasons.includes("watermark_missing")) fail(`govcn 异常未标出 watermark_missing：${govCheck.reasons.join(",")}`);
    for (const r of sampleRows.filter((x) => x.source !== "govcn")) {
      if (detectSourceAnomaly(r, {now: asOf}).anomalous) fail(`样例 ${r.source} 不应判为异常（基线健康源被误报）`);
    }
    // 轻微异常对照：基于真实 news-rss 行只抬高 lag，保留水位与最近成功时间 → 仅 lag_exceeded（minor → 摘要）
    const newsRss = sampleRows.find((r) => r.source === "news-rss");
    if (!newsRss) fail("样例缺 source=news-rss");
    const minorRow = {...newsRss, lag_p95_seconds: 100_000_000};

    let clock = asOf;
    const calls = [];
    const router = createSourceAlertRouter({
      pollWindowMs: 5 * 60 * 1000,
      channels: {minor: ["digest"], severe: ["inbox", "email", "webhook"]},
      now: () => clock,
      deliver: async (message, channels) => {
        calls.push({event: message.event, channels: [...channels]});
        return {overallSuccess: true, results: channels.map((channelId) => ({success: true, channelId, messageId: message.id}))};
      },
      recordAlert: async () => ({ok: true}),
    });

    let out = await router.check({sources: [govcn, minorRow]});
    for (const id of ["govcn", "news-rss"]) {
      const first = out.results.find((r) => r.source === id);
      if (first?.action !== "pending") fail(`首轮 ${id} 应 pending（窗口未满不发），实为 ${first?.action}`);
    }
    if (calls.length !== 0) fail(`轮询窗口内不应发送通知，实际发了 ${calls.length} 次`);

    clock += 5 * 60 * 1000;
    out = await router.check({sources: [govcn, minorRow]});
    const firing = out.results.find((r) => r.source === "govcn");
    if (firing?.action !== "firing" || firing?.severity !== "severe") fail(`govcn 超窗后应 firing/severe，实为 ${firing?.action}/${firing?.severity}`);
    if (JSON.stringify(firing.channels) !== JSON.stringify(["inbox", "email", "webhook"])) fail(`govcn 严重通道=${JSON.stringify(firing.channels)}（应 inbox/email/webhook）`);
    const minorFiring = out.results.find((r) => r.source === "news-rss");
    if (minorFiring?.action !== "firing" || minorFiring?.severity !== "minor") fail(`news-rss 轻微异常应 firing/minor，实为 ${minorFiring?.action}/${minorFiring?.severity}`);
    if (JSON.stringify(minorFiring.channels) !== JSON.stringify(["digest"])) fail(`news-rss 轻微通道=${JSON.stringify(minorFiring.channels)}（应 digest）`);
    if (calls.length !== 1 || JSON.stringify(calls[0].channels) !== JSON.stringify(["inbox", "email", "webhook"])) fail("即时通道只应收到 govcn 严重告警一次，轻微异常不得进即时通道");
    if (router.digest().length !== 1 || router.digest()[0].source !== "news-rss") fail("轻微异常应进摘要且仅 1 条");

    clock += 5 * 60 * 1000;
    out = await router.check({sources: [govcn, minorRow]});
    for (const id of ["govcn", "news-rss"]) {
      const again = out.results.find((r) => r.source === id);
      if (again?.action !== "suppressed") fail(`同一异常第二轮 ${id} 应 suppressed（同通道不重复轰炸），实为 ${again?.action}`);
    }
    if (calls.length !== 1) fail(`同一异常重查后即时通道重复发送 ${calls.length} 次`);
    if (router.digest().length !== 1) fail("同一轻微异常在摘要里重复堆积");
    return "govcn 样例水位异常超 1 窗口→severe 走 inbox/email/webhook；lag 轻微异常→minor 进摘要；重查 suppressed 不重复";
  },
  "us-gov-alert-routing.acc-gov-route-2": async () => {
    // 判词：异常源恢复更新后，下一次健康检查发解除通知，附停更时长，且与初始告警同一通道。
    const sampleRows = rows();
    const asOf = Date.parse("2026-12-06T12:20:00Z");
    const govcn = sampleRows.find((r) => r.source === "govcn");
    if (!govcn) fail("样例缺 source=govcn");
    const lastGoodMs = Date.parse(govcn.last_success_at);
    if (!Number.isFinite(lastGoodMs)) fail("govcn 样例 last_success_at 不可解析");

    let clock = asOf;
    const calls = [];
    const router = createSourceAlertRouter({
      pollWindowMs: 5 * 60 * 1000,
      channels: {minor: ["digest"], severe: ["inbox", "email", "webhook"]},
      now: () => clock,
      deliver: async (message, channels) => {
        calls.push({event: message.event, channels: [...channels], payload: message.payload});
        return {overallSuccess: true, results: channels.map((channelId) => ({success: true, channelId, messageId: message.id}))};
      },
      recordAlert: async () => ({ok: true}),
    });
    await router.check({sources: [govcn]});
    clock += 5 * 60 * 1000;
    let out = await router.check({sources: [govcn]});
    const firing = out.results.find((r) => r.source === "govcn");
    if (firing?.action !== "firing") fail(`初始告警未发出（${firing?.action}）`);
    const initialChannels = [...firing.channels];
    if (calls.length !== 1) fail("初始告警应立即通道发送一次");

    // 下一次健康检查：govcn 恢复更新（新水位 + 新 last_success_at）
    clock += 5 * 60 * 1000;
    const recoveredAt = clock;
    const recovered = {
      ...govcn,
      status: "ok",
      watermark_published: "2026-12-06T12:30:00Z",
      watermark_item_id: "wm-recovered",
      last_success_at: new Date(recoveredAt).toISOString(),
      last_error: null,
      consecutive_failures: 0,
      lag_p95_seconds: 1200,
    };
    out = await router.check({sources: [recovered]});
    const resolved = out.results.find((r) => r.source === "govcn");
    if (resolved?.action !== "resolved") fail(`恢复后应 resolved，实为 ${resolved?.action}`);
    if (JSON.stringify(resolved.channels) !== JSON.stringify(initialChannels)) fail(`解除通道=${JSON.stringify(resolved.channels)} 与初始告警=${JSON.stringify(initialChannels)} 不一致`);
    const expectedDowntimeMs = recoveredAt - lastGoodMs;
    if (resolved.downtime_ms !== expectedDowntimeMs) fail(`停更时长 ms=${resolved.downtime_ms}（应 ${expectedDowntimeMs}）`);
    if (calls.length !== 2) fail(`恢复后应新增 1 次解除通知，实为 ${calls.length} 次调用`);
    const resCall = calls[1];
    if (resCall.event !== "source.anomaly.resolved") fail(`解除通知 event=${resCall.event}`);
    if (JSON.stringify(resCall.channels) !== JSON.stringify(initialChannels)) fail("解除通知通道与初始告警不一致");
    if (resCall.payload?.downtime_ms !== expectedDowntimeMs || resCall.payload?.downtime_seconds !== Math.round(expectedDowntimeMs / 1000)) fail("解除通知未附正确停更时长");
    if (!/停更时长/.test(String(resCall.payload?.summary ?? ""))) fail("解除通知摘要未写明停更时长");
    if (router.state().length !== 0) fail("解除后活跃异常未清空");
    return `恢复检查发出解除通知，同通道 ${JSON.stringify(initialChannels)}，停更时长 ${resolved.downtime_seconds}s`;
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${await check()}`);
