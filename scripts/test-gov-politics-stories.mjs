#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// gov-politics 故事场景判据（openspec: gov-politics-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSourceAlertRouter, detectSourceAnomaly } from "../lib/source-alert-router.js";
import { guardWatermarkRegression } from "../lib/gov-watermark-regression.js";
import { expandDossierTimeline } from "../lib/entity-dossier-timeline.js";
import { askWhatWouldOverturn, readEntityDossier } from "../lib/entity-dossier.js";
import { askPolicyScope, readPolicyScope } from "../lib/policy-scope-citation.js";
import { diffSourceStream } from "../lib/gov-stream-diff.js";
import { readSourceWatermark } from "../lib/gov-watermark-api.js";
import { readRegimeTimeseries, readSharedToolFaceSession } from "../lib/regime-timeseries.js";
import { exportResearchDataset, renderResearchDataset, UNREACHABLE_LABEL } from "../lib/gov-research-dataset-export.js";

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
// 实体档案样例（us-gov-entity-dossier 上游形状）；GOV_STORIES_DOSSIER_FILE 可指向变异副本证判据会红。
const DOSSIER = () => {
  const p = process.env.GOV_STORIES_DOSSIER_FILE;
  try { return p ? JSON.parse(readFileSync(p, "utf8")) : load("test/fixtures/gov/entity-dossier.json"); }
  catch { fail(`实体档案读不出（${p ?? "test/fixtures/gov/entity-dossier.json"}）`); }
};
// 研究数据包样例（us-gov-export-dataset 上游形状）；GOV_STORIES_RESEARCH_FILE 可指向变异副本证判据会红。
const RESEARCH = () => {
  const p = process.env.GOV_STORIES_RESEARCH_FILE;
  try { return p ? JSON.parse(readFileSync(p, "utf8")) : load("test/fixtures/gov/research-dataset.json"); }
  catch { fail(`研究数据包样例读不出（${p ?? "test/fixtures/gov/research-dataset.json"}）`); }
};
// 实体档案+判断信封契约样例（合成形状，非 virtual/zhengxin 实时回执）；
// GOV_STORIES_ENTITY_DOSSIER_FILE 可指向变异副本证判据会红，真实回执缺失时蓝图仍保持 draft。
const ENTITY_DOSSIER = () => {
  const p = process.env.GOV_STORIES_ENTITY_DOSSIER_FILE;
  try {
    const raw = p ? JSON.parse(readFileSync(p, "utf8")) : load("test/fixtures/gov/zhengxin-entity-dossier.json");
    return raw && typeof raw === "object" && raw.payload ? raw.payload : raw;
  } catch { fail(`实体档案信封样例读不出（${p ?? "test/fixtures/gov/zhengxin-entity-dossier.json"}）`); }
};
// 政策文件作用面契约样例（合成形状，非 virtual/zhengxin 实时回执）；
// GOV_STORIES_POLICY_SCOPE_FILE 可指向变异副本证判据会红，真实回执缺失时蓝图仍保持 draft。
const POLICY_SCOPE_DOC = () => {
  const p = process.env.GOV_STORIES_POLICY_SCOPE_FILE;
  try {
    const raw = p ? JSON.parse(readFileSync(p, "utf8")) : load("test/fixtures/gov/zhengxin-policy-scope.json");
    return raw && typeof raw === "object" ? raw : {};
  } catch { fail(`政策作用面样例读不出（${p ?? "test/fixtures/gov/zhengxin-policy-scope.json"}）`); }
};
const POLICY_SCOPE = () => {
  const doc = POLICY_SCOPE_DOC();
  return doc && typeof doc === "object" && doc.payload ? doc.payload : doc;
};
// 政体指标时序 + 同工具面会话契约样例（合成形状，非 virtual/zhengxin / fd-zhengxin-reference 实时回执）；
// GOV_STORIES_REGIME_FILE 可指向变异副本证判据会红，真实回执缺失时蓝图仍保持 draft。
const REGIME_DOC = () => {
  const p = process.env.GOV_STORIES_REGIME_FILE;
  try { return p ? JSON.parse(readFileSync(p, "utf8")) : load("test/fixtures/gov/zhengxin-regime-timeseries.json"); }
  catch { fail(`政体指标契约样例读不出（${p ?? "test/fixtures/gov/zhengxin-regime-timeseries.json"}）`); }
};
const REGIME = () => {
  const doc = REGIME_DOC();
  return doc && typeof doc === "object" && doc.regime_timeseries ? doc.regime_timeseries : doc;
};
// 信息流两时点差分样例（stream_health 水位端点 + list_since 分页契约形状，合成样例非 fd-info 实时回执）；
// GOV_STORIES_STREAM_DIFF_FILE 可指向变异副本证判据会红。
const STREAM_DIFF_DOC = () => {
  const p = process.env.GOV_STORIES_STREAM_DIFF_FILE;
  try { return p ? JSON.parse(readFileSync(p, "utf8")) : load("test/fixtures/gov/stream-diff.json"); }
  catch { fail(`信息流差分样例读不出（${p ?? "test/fixtures/gov/stream-diff.json"}）`); }
};
// 水位机读样例（stream_health 快照契约形状，合成样例非 fd-info 实时回执）；
// GOV_STORIES_WATERMARK_FILE 可指向变异副本证判据会红，真实回执缺失时蓝图仍保持 draft。
const WATERMARK_DOC = () => {
  const p = process.env.GOV_STORIES_WATERMARK_FILE;
  try { return p ? JSON.parse(readFileSync(p, "utf8")) : load("test/fixtures/gov/watermark-api.json"); }
  catch { fail(`水位机读样例读不出（${p ?? "test/fixtures/gov/watermark-api.json"}）`); }
};
// sample.body 是 1000 字截断的 JSON：只解析闭合的整行对象，截断的末行不计入。
const rows = () => {
  const body = String(GOV().demo?.sample?.body ?? "");
  const parsed = (body.match(/\{"source":"[^"]+",[^}]*\}/g) ?? []).map((r) => JSON.parse(r));
  if (parsed.length < 4) fail(`sample.body 只解析出 ${parsed.length} 行完整 source（期望 ≥4）`);
  return parsed;
};

const FIELDS = ["status", "watermark_published", "watermark_item_id", "last_success_at", "last_error", "consecutive_failures", "lag_p95_seconds"];
const bySource = (id) => { const r = rows().find((x) => x.source === id); if (!r) fail(`样例缺 source=${id}`); return r; };
// 水位回退护栏样例（stream_health 两轮快照契约形状，合成样例非 fd-info 实时回执）；
// GOV_STORIES_WATERMARK_REGRESSION_FILE 可指向变异副本证判据会红。
const WATERMARK_REGRESSION_DOC = () => {
  const p = process.env.GOV_STORIES_WATERMARK_REGRESSION_FILE;
  try { return p ? JSON.parse(readFileSync(p, "utf8")) : load("test/fixtures/gov/watermark-regression.json"); }
  catch { fail(`水位回退护栏样例读不出（${p ?? "test/fixtures/gov/watermark-regression.json"}）`); }
};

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
  // ── us-gov-watermark-regression-guard：水位回退不被当成正常推进吞掉 ──
  "us-gov-watermark-regression-guard.acc-gov-reg-1": () => {
    // 判词（契约形状，合成样例，非 fd-info 实时回执）：上一轮 T1/I1 → 下一轮
    // watermark_published 早于 T1 或 watermark_item_id 不回指 I1 → 返回该源 regression 标记，
    // 上次水位（T1/I1）与当前读数并排保留，高水位保留 T1/I1 不被静默覆盖。
    const doc = WATERMARK_REGRESSION_DOC();
    if (doc?._fixture?.kind !== "synthetic-contract-shape" || doc?._fixture?.not_a_receipt !== true) {
      fail("水位回退护栏样例必须显式标注合成契约形状（非实时回执）");
    }
    const source = doc.source;
    const previous = doc.previous_round;
    const previousRow = (previous?.sources ?? []).find((row) => row?.source === source);
    if (!previousRow?.watermark_published || !previousRow?.watermark_item_id) {
      fail(`样例上一轮缺 ${source} 的水位 T1/I1`);
    }
    const T1 = previousRow.watermark_published;
    const I1 = previousRow.watermark_item_id;

    // 场景 A：watermark_published 早于 T1
    const regressedTime = guardWatermarkRegression({
      source,
      previous,
      stream_health: doc.current_round_time_regressed,
    });
    if (!regressedTime.ok) fail(`水位早于 T1 样例未跑通：${JSON.stringify(regressedTime.gaps)}`);
    if (regressedTime.regression !== true || regressedTime.classification !== "regression") {
      fail(`水位早于 T1 未标 regression：regression=${regressedTime.regression} classification=${regressedTime.classification}`);
    }
    if (!regressedTime.reasons.includes("watermark_time_regressed")) {
      fail(`水位早于 T1 未给出 watermark_time_regressed：${JSON.stringify(regressedTime.reasons)}`);
    }
    if (regressedTime.previous?.watermark_published !== T1 || regressedTime.previous?.watermark_item_id !== I1) {
      fail(`上次水位 ${T1}/${I1} 未原样保留：${JSON.stringify(regressedTime.previous)}`);
    }
    const regressedCurrent = regressedTime.current;
    if (
      !regressedCurrent ||
      regressedCurrent.watermark_published === T1 ||
      !(regressedCurrent.watermark_published_ms < regressedTime.previous.watermark_published_ms)
    ) {
      fail(`当前读数未与上次水位并排保留：${JSON.stringify(regressedCurrent)}`);
    }
    if (regressedTime.high_watermark?.watermark_published !== T1 || regressedTime.high_watermark?.watermark_item_id !== I1) {
      fail(`回退后高水位被覆盖：${JSON.stringify(regressedTime.high_watermark)}（应保留 ${T1}/${I1}）`);
    }
    if (regressedTime.preserved_previous !== true) fail("回退后 preserved_previous 不为 true");

    // 场景 B：watermark_item_id 不回指 I1（同水位时间不同条目 id）
    const unlinked = guardWatermarkRegression({
      source,
      previous,
      stream_health: doc.current_round_item_unlinked,
    });
    if (!unlinked.ok) fail(`条目不回指样例未跑通：${JSON.stringify(unlinked.gaps)}`);
    if (unlinked.regression !== true || !unlinked.reasons.includes("watermark_item_unlinked")) {
      fail(`条目 id 不回指 I1 未标 regression/watermark_item_unlinked：${JSON.stringify({ regression: unlinked.regression, reasons: unlinked.reasons })}`);
    }
    if (unlinked.previous?.watermark_item_id !== I1 || unlinked.current?.watermark_item_id === I1) {
      fail("条目不回指样例未并排保留上一轮/当前条目 id");
    }
    if (unlinked.high_watermark?.watermark_published !== T1 || unlinked.high_watermark?.watermark_item_id !== I1) {
      fail(`条目不回指时高水位未保留 ${T1}/${I1}：${JSON.stringify(unlinked.high_watermark)}`);
    }

    // 负例对照：正常推进（时间更晚 + 新条目）不得误报回退，高水位应推进到新水位
    const advanced = guardWatermarkRegression({
      source,
      previous,
      stream_health: doc.current_round_advance,
    });
    if (!advanced.ok) fail(`正常推进样例未跑通：${JSON.stringify(advanced.gaps)}`);
    if (advanced.regression !== false || advanced.classification !== "ok") {
      fail(`正常推进被误报回退：regression=${advanced.regression} reasons=${JSON.stringify(advanced.reasons)}`);
    }
    const advanceRow = (doc.current_round_advance?.sources ?? []).find((row) => row?.source === source);
    if (!advanceRow) fail("正常推进样例缺目标来源行");
    if (
      advanced.high_watermark?.watermark_published !== advanceRow.watermark_published ||
      advanced.high_watermark?.watermark_item_id !== advanceRow.watermark_item_id
    ) {
      fail("正常推进后高水位未更新为当前读数");
    }
    return `${source} T1=${T1} I1=${I1}：水位早于 T1 → regression（保留 ${T1}/${I1} 并排当前读数）；` +
      "条目 id 不回指 I1 → regression + watermark_item_unlinked；正常推进不误报且高水位更新" +
      "（合成契约样例，非 fd-info 实时回执）";
  },
  "us-gov-watermark-regression-guard.acc-gov-reg-2": () => {
    // 判词：某来源当前 watermark_published=null（demo.sample 中的 govcn）与上一轮非空水位对照 →
    // 判为异常候选并附 lag_p95_seconds 与 consecutive_failures，不把 null 当作 0 或正常水位。
    const doc = WATERMARK_REGRESSION_DOC();
    if (doc?._fixture?.kind !== "synthetic-contract-shape" || doc?._fixture?.not_a_receipt !== true) {
      fail("水位回退护栏样例必须显式标注合成契约形状（非实时回执）");
    }
    const previous = doc.previous_round;
    const prevGov = (previous?.sources ?? []).find((row) => row?.source === "govcn");
    if (!prevGov?.watermark_published || !prevGov?.watermark_item_id) {
      fail("样例上一轮缺 govcn 非空水位 T1/I1");
    }
    const T1 = prevGov.watermark_published;
    const I1 = prevGov.watermark_item_id;

    const govcn = bySource("govcn");
    if (govcn.watermark_published !== null) {
      fail(`demo.sample govcn 水位应为 null，实为 ${JSON.stringify(govcn.watermark_published)}`);
    }

    const out = guardWatermarkRegression({
      source: "govcn",
      previous,
      stream_health: { sources: [govcn] },
    });
    if (!out.ok) fail(`govcn null 水位对照未跑通：${JSON.stringify(out.gaps)}`);
    if (out.anomaly_candidate !== true) {
      fail(`govcn null 水位未判为异常候选：classification=${out.classification}`);
    }
    if (out.classification === "ok") fail("govcn null 水位被当成正常水位");
    if (!out.reasons.includes("watermark_missing_after_watermark")) {
      fail(`govcn null 水位未标 watermark_missing_after_watermark：${JSON.stringify(out.reasons)}`);
    }
    if (out.current?.watermark_published !== null || out.current?.watermark_published_ms !== null) {
      fail(`当前 null 水位被改写：${JSON.stringify(out.current)}`);
    }
    if (out.lag_p95_seconds !== govcn.lag_p95_seconds) {
      fail(`异常候选未附 lag_p95_seconds=${govcn.lag_p95_seconds}，实为 ${out.lag_p95_seconds}`);
    }
    if (out.consecutive_failures !== govcn.consecutive_failures) {
      fail(`异常候选未附 consecutive_failures=${govcn.consecutive_failures}，实为 ${out.consecutive_failures}`);
    }
    if (out.previous?.watermark_published !== T1 || out.previous?.watermark_item_id !== I1) {
      fail("govcn 上次非空水位未并排保留");
    }
    if (out.high_watermark?.watermark_published !== T1 || out.high_watermark?.watermark_item_id !== I1) {
      fail(`govcn 高水位被 null 覆盖：${JSON.stringify(out.high_watermark)}（应保留 ${T1}/${I1}）`);
    }
    if (out.current?.watermark_published === 0 || out.high_watermark?.watermark_published === 0) {
      fail("null 水位被当作 0");
    }

    // 失败计数非零时同样随异常候选附出，不被吞掉
    const failing = { ...govcn, consecutive_failures: 3 };
    const failOut = guardWatermarkRegression({
      source: "govcn",
      previous,
      stream_health: { sources: [failing] },
    });
    if (!failOut.ok || failOut.anomaly_candidate !== true || failOut.consecutive_failures !== 3) {
      fail(`govcn 失败计数未随异常候选附出：${JSON.stringify({ ok: failOut.ok, anomaly_candidate: failOut.anomaly_candidate, consecutive_failures: failOut.consecutive_failures })}`);
    }
    return `govcn 当前 watermark_published=null vs 上一轮 ${T1}/${I1} → anomaly_candidate，` +
      `附 lag_p95_seconds=${out.lag_p95_seconds}、consecutive_failures=${out.consecutive_failures}；` +
      "null 保持 null 非 0 非正常水位，高水位保留上次非空读数（合成契约样例 + demo.sample 真实字段形状）";
  },
  "us-gov-dossier-timeline.acc-gov-tl-1": () => {
    // 判词：从实体档案展开完整时间线——事件按时间升序、每条带来源、条数与档案计数一致。
    const raw = DOSSIER();
    const rawEvents = Array.isArray(raw?.events) ? raw.events : [];
    if (rawEvents.length < 2) fail(`实体档案样例事件不足（${rawEvents.length}）`);
    if (!(raw?.counts?.events > 0)) fail("实体档案样例缺 counts.events 计数");
    const out = expandDossierTimeline(raw);
    if (out.count !== out.declared_count) fail(`展开条数 ${out.count} ≠ 档案计数 ${out.declared_count}`);
    if (!out.count_matches) fail(`count_matches=false（count=${out.count}, declared=${out.declared_count}）`);
    if (out.declared_count !== raw.counts.events) fail(`declared_count=${out.declared_count} 与档案计数 ${raw.counts.events} 不一致`);
    if (out.events.length !== rawEvents.length) fail(`展开 ${out.events.length} 条 ≠ 档案记录 ${rawEvents.length} 条（有记录被丢弃）`);
    for (let i = 0; i < out.events.length; i += 1) {
      const ev = out.events[i];
      if (typeof ev.time_ms !== "number") fail(`事件 ${ev.id} 时间不可解析：${JSON.stringify(ev.time)}`);
      if (i > 0 && out.events[i - 1].time_ms > ev.time_ms) fail(`事件未按时间排序：${out.events[i - 1].id} → ${ev.id}`);
      if (!ev.source?.id || !ev.source?.label) fail(`事件 ${ev.id} 缺来源`);
    }
    // 样例故意乱序，确认展开确实做了排序
    const rawSorted = rawEvents.map((e) => e.time).every((t, i, a) => i === 0 || a[i - 1] <= t);
    if (rawSorted) fail("档案样例本身有序，无法证明展开排序生效");
    return `${out.count} 条事件按时间升序、每条带来源，条数==档案计数 ${out.declared_count}`;
  },
  "us-gov-dossier-timeline.acc-gov-tl-2": () => {
    // 判词：来源冲突两记录并排标注（两来源各自读数），两条都留在时间线里不被静默丢弃。
    const out = expandDossierTimeline(DOSSIER());
    if (out.conflicts.length !== 1) fail(`期望 1 组来源冲突，实为 ${out.conflicts.length}`);
    const conflict = out.conflicts[0];
    if (conflict.status !== "conflict") fail(`冲突组 status=${conflict.status}`);
    if (conflict.readings.length < 2) fail(`冲突组只保留 ${conflict.readings.length} 条读数`);
    const sourceIds = new Set(conflict.readings.map((r) => r.source?.id).filter(Boolean));
    if (sourceIds.size < 2) fail(`冲突组来源不足两侧：${[...sourceIds].join(",") || "无"}`);
    const readings = new Set(conflict.readings.map((r) => r.reading));
    if (readings.size < 2) fail("冲突组两侧读数相同，不构成来源冲突");
    for (const r of conflict.readings) {
      if (!r.reading) fail(`冲突记录 ${r.event_id} 缺读数`);
      if (!r.source?.id) fail(`冲突记录 ${r.event_id} 缺来源`);
      const ev = out.events.find((e) => e.id === r.event_id);
      if (!ev) fail(`冲突记录 ${r.event_id} 被静默丢弃`);
      if (ev.conflict?.id !== conflict.id || ev.conflict?.status !== "conflict") fail(`事件 ${r.event_id} 未标注冲突组 ${conflict.id}`);
    }
    const sideBySide = conflict.readings.map((r) => `${r.source.id}=${r.reading}`).join(" | ");
    return `冲突组 ${conflict.id} 并排保留两侧读数（${sideBySide}），两记录均在时间线 ${out.count} 条中`;
  },
  "us-gov-entity-dossier.acc-gov-9": () => {
    // 判词（仅契约形状，合成样例，非实时回执）：按人物取档案/谱系 → 身份+出处+出入边
    // 逐条带 ref+完整判断信封（结论/依据链/置信度/我可能错在哪/什么会推翻它）+无行动建议。
    const payload = ENTITY_DOSSIER();
    const out = readEntityDossier(payload);
    if (!out.entity?.ref || !out.entity?.label) fail("实体档案缺 identity（ref/label）");
    if (out.coverage?.status !== "available") fail(`coverage.status=${out.coverage?.status}（期望 available）`);
    if (out.resolution?.status !== "found") fail(`resolution.status=${out.resolution?.status}（期望 found）`);
    const prov = out.provenance;
    if (!prov?.source || !prov?.stable_id || !prov?.as_of_valid || !prov?.attribution) {
      fail(`档案缺可核 provenance（source/stable_id/as_of/attribution）：${JSON.stringify(prov)}`);
    }
    const outEdges = out.genealogy?.out ?? [];
    const inEdges = out.genealogy?.in ?? [];
    if (outEdges.length === 0 || inEdges.length === 0) fail(`谱系缺出边或入边（出=${outEdges.length} 入=${inEdges.length}）`);
    if (!out.genealogy.count_matches) fail(`谱系条数不符：count=${out.genealogy.count} declared=${out.genealogy.declared_count}`);
    for (const edge of [...outEdges, ...inEdges]) {
      if (!edge.ref || edge.provenance_missing) fail(`关系边缺出处 ref：${edge.other || edge.other_id || edge.id}`);
    }
    if (!out.envelope || !out.envelope.complete || !out.envelope_complete) {
      fail(`判断信封不完整：${JSON.stringify(out.envelope?.gaps ?? out.gaps)}`);
    }
    const env = out.envelope;
    const missingFields = ["conclusion", "confidence", "may_be_wrong", "would_overturn"].filter((f) => !env[f]);
    if (missingFields.length > 0) fail(`判断信封缺字段：${missingFields.join(",")}`);
    if (!["high", "medium", "low"].includes(env.confidence)) fail(`confidence 不在闭集：${env.confidence}`);
    if (!Array.isArray(env.evidence) || env.evidence.length === 0) fail("判断信封缺依据链");
    for (const ev of env.evidence) if (!ev.ref) fail("依据链条目缺 ref（出处不可核）");
    if (!out.no_action_advice?.ok) fail(`档案含行动建议：${(out.no_action_advice?.matches ?? []).join(" | ")}`);
    if (!out.ok) fail(`档案契约判定未过：${JSON.stringify(out.gaps)}`);
    return `${out.entity.label}：${out.genealogy.count} 条关系边逐条带 ref（出 ${outEdges.length}/入 ${inEdges.length}），` +
      `provenance ${prov.source}@${prov.as_of}，信封四字段+${env.evidence.length} 条依据链完整，无行动建议` +
      "（合成契约样例，非 virtual/zhengxin 实时回执）";
  },
  "us-gov-entity-dossier.acc-gov-10": () => {
    // 判词：追问「什么会推翻这条判断」→ 只从信封取明确可检验的推翻条件（触发+可观察谓词+具体锚点），
    // 模糊或缺失条件 fail-closed，不编造替代文本。
    const payload = ENTITY_DOSSIER();
    const out = readEntityDossier(payload);
    const answer = askWhatWouldOverturn(out);
    if (!answer.ok) fail(`追问「什么会推翻这条判断」未答：${answer.reason}（${JSON.stringify(answer.gaps)}）`);
    if (!Array.isArray(answer.conditions) || answer.conditions.length === 0) fail("信封内无推翻条件");
    for (const cond of answer.conditions) {
      if (!cond.text || !cond.testable) fail(`推翻条件不可检验：${cond.text}（${cond.reason}）`);
    }
    if (!answer.answer || answer.source !== "envelope.would_overturn") fail("回答未锚回信封 would_overturn");

    const vaguePayload = JSON.parse(JSON.stringify(payload));
    vaguePayload.judgment.would_overturn = "如果有新证据";
    const vague = askWhatWouldOverturn(vaguePayload);
    if (vague.ok) fail("模糊条件「如果有新证据」不得判为可检验");
    if (vague.reason !== "overturn_not_testable") fail(`模糊条件 reason=${vague.reason}（期望 overturn_not_testable）`);
    if (vague.conditions.length !== 1 || vague.conditions[0].testable !== false) fail("模糊条件应原样保留并标 testable=false");
    if (vague.answer !== undefined) fail("模糊条件不得生成回答（不编造推翻条件）");

    const missingPayload = JSON.parse(JSON.stringify(payload));
    missingPayload.judgment.would_overturn = "";
    const missing = askWhatWouldOverturn(missingPayload);
    if (missing.ok) fail("空 would_overturn 不得判过");
    if (missing.reason !== "would_overturn_missing") fail(`缺失条件 reason=${missing.reason}（期望 would_overturn_missing）`);
    if (missing.conditions.length !== 0) fail("缺失条件不得凭空生成条件");
    if (missing.answer !== undefined) fail("缺失条件不得生成回答");

    const conds = answer.conditions.map((c) => c.text).join(" | ");
    return `信封内 ${answer.conditions.length} 条推翻条件逐条可检验（${conds.slice(0, 80)}…）；` +
      "模糊/缺失条件负例均 fail-closed 且不编造（合成契约样例，非实时回执）";
  },
  "us-gov-policy-scope-citation.acc-gov-scope-1": () => {
    // 判词（合同形状，合成样例，非实时回执）：按一份政策文件问作用对象与生效期限 →
    // 逐条给原文条款锚点（条/款/段）+原文+解读+ref，附完整判断信封（含我可能错在哪、
    // 什么会推翻它且可检验），不给行动建议；缺原文/夹带建议/模糊推翻条件 fail-closed。
    const catalog = load("market-catalog.json");
    const zx = (catalog?.mcpServers ?? []).find((s) => s?.name === "fd-zhengxin");
    if (!zx) fail("market-catalog 缺 fd-zhengxin 条目");
    const desc = String(zx.description ?? "");
    for (const needle of ["政策文件作用面解读", "我可能错在哪", "什么会推翻它", "不给行动建议"]) {
      if (!desc.includes(needle)) fail(`fd-zhengxin 合同描述缺「${needle}」`);
    }
    const doc = POLICY_SCOPE_DOC();
    if (doc?._fixture?.kind !== "synthetic-contract-shape" || doc?._fixture?.not_a_receipt !== true) {
      fail("政策作用面样例必须显式标注合成契约形状（非实时回执）");
    }
    const payload = POLICY_SCOPE();
    const question = "这份政策的作用对象与生效期限是什么？";
    const out = askPolicyScope(payload, { question });
    if (!out.ok) fail(`政策作用面解读未过：${JSON.stringify(out.gaps)}`);
    if (!out.document?.id || !out.document?.title) fail("缺 policy document id/title");
    if (!out.provenance?.source || !out.provenance?.stable_id || !out.provenance?.as_of_valid || !out.provenance?.attribution) {
      fail(`缺可核 provenance：${JSON.stringify(out.provenance)}`);
    }
    for (const topic of ["scope", "effective_period"]) {
      if (!out.topics.includes(topic)) fail(`问题未解析出 topic=${topic}（实为 ${out.topics.join(",")}）`);
    }
    let anchored = 0;
    for (const answer of out.answers) {
      if (!answer.ok) fail(`topic ${answer.topic} 解读未过：${JSON.stringify(answer.gaps)}`);
      if (!answer.readings?.length) fail(`topic ${answer.topic} 无逐条解读`);
      for (const reading of answer.readings) {
        if (!reading.anchor?.complete || !reading.anchor?.label) fail(`条款 ${reading.id} 缺条/款/段锚点`);
        if (!/(?:条|款|段)/.test(reading.anchor.label)) fail(`条款 ${reading.id} 锚点不是条/款/段：${reading.anchor.label}`);
        if (!reading.quote) fail(`条款 ${reading.id} 缺原文引用`);
        if (!reading.interpretation) fail(`条款 ${reading.id} 缺解读`);
        if (!reading.ref) fail(`条款 ${reading.id} 缺出处 ref`);
        anchored += 1;
      }
    }
    if (anchored < 3) fail(`逐条锚定解读仅 ${anchored} 条（期望 ≥3：作用对象 1 + 生效期限 2）`);
    const env = out.envelope;
    if (!out.envelope_complete || !env?.complete) fail(`判断信封不完整：${JSON.stringify(env?.gaps ?? out.gaps)}`);
    for (const field of ["conclusion", "confidence", "may_be_wrong", "would_overturn"]) {
      if (!env[field]) fail(`判断信封缺字段 ${field}`);
    }
    if (!["high", "medium", "low"].includes(env.confidence)) fail(`confidence 不在闭集：${env.confidence}`);
    if (!Array.isArray(env.evidence) || env.evidence.length === 0) fail("判断信封缺依据链");
    for (const ev of env.evidence) if (!ev.ref) fail("依据链条目缺 ref（出处不可核）");
    if (!env.overturn_testable || env.overturn_conditions.some((c) => !c.testable)) {
      fail(`推翻条件不可检验：${JSON.stringify(env.overturn_conditions)}`);
    }
    if (!out.no_action_advice?.ok) fail(`解读含行动建议：${(out.no_action_advice?.matches ?? []).join(" | ")}`);

    // 负例：删掉一条原文 → 显式 quote_missing 缺口，不编造引用
    const noQuotePayload = JSON.parse(JSON.stringify(payload));
    const victimId = noQuotePayload.readings[0].id;
    delete noQuotePayload.readings[0].quote;
    const noQuote = readPolicyScope(noQuotePayload);
    if (noQuote.ok) fail("缺原文仍判过");
    if (!noQuote.gaps.some((g) => g.stage === "citation" && g.reason === "quote_missing" && g.item === victimId)) {
      fail(`缺原文未返回 quote_missing 缺口：${JSON.stringify(noQuote.gaps)}`);
    }
    const noQuoteReading = noQuote.readings.find((r) => r.id === victimId);
    if (noQuoteReading?.quote !== null) fail("缺原文 reading 不得编造 quote");

    // 负例：判断里夹带行动建议 → guard 拦截
    const advicePayload = JSON.parse(JSON.stringify(payload));
    advicePayload.judgment.may_be_wrong = "建议读者支持该政策并投票参与。";
    const advice = readPolicyScope(advicePayload);
    if (advice.ok) fail("含行动建议仍判过");
    if (advice.no_action_advice.ok) fail("行动建议未被拦截");
    if (!advice.gaps.some((g) => g.stage === "guard" && g.reason === "action_advice_detected")) {
      fail("行动建议未留下 guard 缺口");
    }

    // 负例：模糊的推翻条件 → fail-closed
    const vaguePayload = JSON.parse(JSON.stringify(payload));
    vaguePayload.judgment.would_overturn = "如果有新证据";
    const vague = readPolicyScope(vaguePayload);
    if (vague.ok || vague.envelope?.overturn_testable) fail("模糊推翻条件不得判过");
    if (!vague.envelope?.overturn_conditions.some((c) => c.testable === false)) {
      fail("模糊条件应原样保留并标 testable=false");
    }

    return `${out.document.title}：${anchored} 条条款解读逐条带条/款/段锚点+原文+解读+ref，` +
      `信封四字段+${env.evidence.length} 条依据链完整，推翻条件 ${env.overturn_conditions.length} 条可检验，无行动建议；` +
      "删原文/夹带建议/模糊推翻条件负例均 fail-closed（合成契约样例，非 virtual/zhengxin 实时回执）";
  },
  "us-gov-policy-scope-citation.acc-gov-scope-2": () => {
    // 判词：同一问题两条口径冲突条款 → 并排呈现两条原文与各自解读，不静默择一；
    // 无原文可引 → 显式缺口+reason，不编造条款出处。
    const payload = POLICY_SCOPE();
    const out = readPolicyScope(payload);
    if (!Array.isArray(out.conflicts) || out.conflicts.length === 0) fail("冲突条款未被标出");
    const conflict = out.conflicts.find((c) => c.topic === "effective_period") ?? out.conflicts[0];
    if (conflict.status !== "conflict") fail(`冲突组 status=${conflict.status}（期望 conflict）`);
    if (conflict.resolved || conflict.silent_choice) fail("冲突组不得静默择一");
    if (!Array.isArray(conflict.readings) || conflict.readings.length < 2) {
      fail(`冲突组只呈现 ${conflict.readings?.length ?? 0} 侧（期望 ≥2）`);
    }
    const quotes = new Set();
    const interpretations = new Set();
    for (const side of conflict.readings) {
      if (!side.quote) fail(`冲突侧 ${side.id} 缺原文`);
      if (!side.interpretation) fail(`冲突侧 ${side.id} 缺解读`);
      if (!side.anchor?.complete) fail(`冲突侧 ${side.id} 缺条/款/段锚点`);
      const flat = out.readings.find((r) => r.id === side.id);
      if (!flat) fail(`冲突侧 ${side.id} 被从平铺解读中静默丢弃`);
      if (flat.quote !== side.quote || flat.interpretation !== side.interpretation) {
        fail(`冲突侧 ${side.id} 与平铺解读不一致（疑似择一后改写）`);
      }
      quotes.add(side.quote);
      interpretations.add(side.interpretation);
    }
    if (quotes.size < 2) fail("并排两侧原文相同，未呈现两条口径冲突条款");
    if (interpretations.size < 2) fail("并排两侧解读相同，未呈现各自解读");

    // 问「作用对象与生效期限」：答案里生效期限并排呈现两条款，不择一
    const answer = askPolicyScope(out, { question: "这份政策的作用对象与生效期限分别是什么？" });
    const period = answer.answers?.find((a) => a.topic === "effective_period");
    if (!period) fail("答案缺 effective_period");
    const periodConflict = period.conflicts?.find((c) => c.status === "conflict");
    if (!periodConflict || periodConflict.readings.length < 2) fail("答案未并排呈现两条冲突条款");
    for (const side of periodConflict.readings) {
      if (!side.quote || !side.interpretation) fail(`并排呈现缺原文或解读：${side.id}`);
    }

    // 无原文可引：显式返回缺口与 reason，不编造条款出处
    const noTextPayload = JSON.parse(JSON.stringify(payload));
    const victim = noTextPayload.readings.find((r) => r.id === "r-term-2");
    if (!victim) fail("样例缺 r-term-2");
    delete victim.quote;
    delete victim.anchor;
    delete victim.ref;
    const noText = readPolicyScope(noTextPayload);
    if (noText.ok) fail("无原文可引仍判过");
    const citationReasons = noText.gaps
      .filter((g) => g.stage === "citation" && g.item === "r-term-2")
      .map((g) => g.reason);
    for (const reason of ["quote_missing", "anchor_missing"]) {
      if (!citationReasons.includes(reason)) {
        fail(`无原文/锚点未返回 ${reason}：${JSON.stringify(citationReasons)}`);
      }
    }
    const bare = noText.readings.find((r) => r.id === "r-term-2");
    if (!bare) fail("无原文 reading 被整个丢弃（应保留缺口条目）");
    if (bare.quote !== null) fail("无原文 reading 不得编造 quote");
    if (bare.anchor?.label !== null) fail("无锚点 reading 不得编造条款锚点");
    if (bare.ref !== null) fail("无原文/锚点时不得编造条款出处 ref");
    const bareConflict = noText.conflicts.find((c) => c.id === conflict.id);
    if (!bareConflict) fail("无原文时冲突组被丢弃");
    if (bareConflict.status !== "incomplete") fail(`无原文侧冲突组应标 incomplete，实为 ${bareConflict.status}`);
    if (bareConflict.readings.length !== 2) fail("无原文侧仍须保留两侧条目（一侧显式缺失）");
    if (!noText.gaps.some((g) => g.stage === "conflict" && g.reason === "side_citation_missing")) {
      fail("无原文侧未标出 side_citation_missing 缺口");
    }

    // 全文无原文（上游显式 gap+reason）→ 不生成条款，缺口保留
    const emptyPayload = {
      document: JSON.parse(JSON.stringify(payload.document)),
      readings: [],
      reason: "原文未入库",
      gaps: [{ stage: "citation", reason: "original_text_unavailable" }],
      judgment: JSON.parse(JSON.stringify(payload.judgment)),
    };
    const empty = readPolicyScope(emptyPayload);
    if (empty.ok) fail("无原文可引仍判过");
    if (empty.readings.length !== 0) fail("无原文可引不得编造 readings");
    if (!empty.gaps.some((g) => g.reason === "original_text_unavailable")) fail("上游缺口 reason 未透传");
    if (!empty.gaps.some((g) => g.stage === "readings" && g.reason === "missing" && g.detail === "原文未入库")) {
      fail("readings 缺失未显式返回缺口与 reason");
    }

    const sideBySide = conflict.readings
      .map((s) => `${s.anchor.label}「${s.quote.slice(0, 16)}…」`)
      .join(" | ");
    return `冲突组 ${conflict.id} 并排保留两侧原文+解读（${sideBySide}）；` +
      "无原文/无锚点返回 quote_missing/anchor_missing 且不编造出处；readings 为空时透传缺口+reason" +
      "（合成契约样例，非 virtual/zhengxin 实时回执）";
  },
  // ── us-gov-regime-indicators：政体指标经同一工具面取用 ──
  "us-gov-regime-indicators.acc-gov-7": () => {
    // 判词（仅契约形状，合成样例，非实时回执）：经 virtual/zhengxin（或 fd-zhengxin-reference）
    // MCP 面调 regime_timeseries → 返回国家×年的 v2x_* 指标序列，逐结果带口径（indicator_note）
    // 与 provenance（source+snapshot_version）；空结果带 reason 才判过，缺口径/缺出处/空无 reason
    // 均 fail-closed，不编造字段。
    const catalog = load("market-catalog.json");
    const zxRef = (catalog?.mcpServers ?? []).find((s) => s?.name === "fd-zhengxin-reference");
    if (!zxRef) fail("market-catalog 缺 fd-zhengxin-reference 条目");
    const desc = String(zxRef.description ?? "");
    for (const needle of ["政体指标时序", "V-Dem v2x_* 聚合指数", "口径与 provenance", "空结果必带 reason"]) {
      if (!desc.includes(needle)) fail(`fd-zhengxin-reference 合同描述缺「${needle}」`);
    }
    const annotations = load("market-annotations.json");
    const toolAnn = annotations?.entries?.["fd-zhengxin-reference"]?.annotation?.tools?.regime_timeseries;
    if (!toolAnn) fail("market-annotations 缺 fd-zhengxin-reference.regime_timeseries 工具注解");
    if (!/indicator_notes and provenance/i.test(String(toolAnn?.canonical?.brief ?? ""))) {
      fail("regime_timeseries 注解未写明 indicator_notes 与 provenance");
    }
    const doc = REGIME_DOC();
    if (doc?._fixture?.kind !== "synthetic-contract-shape" || doc?._fixture?.not_a_receipt !== true) {
      fail("政体指标样例必须显式标注合成契约形状（非实时回执）");
    }
    const payload = REGIME();
    const out = readRegimeTimeseries(payload);
    if (!out.ok) fail(`政体指标时序未过：${JSON.stringify(out.gaps)}`);
    if (out.empty) fail("样例不应为空结果");
    if (out.rows.length < 4) fail(`行数不足（${out.rows.length}，期望 ≥4 国家×年）`);
    if (out.counts.series < 2) fail(`序列数不足（${out.counts.series}，期望 ≥2）`);
    if (!out.count_matches) fail(`声明条数 ${out.declared_count} 与返回 ${out.rows.length} 不一致`);
    for (const row of out.rows) {
      if (!row.country) fail(`行 ${row.id} 缺国家`);
      if (!/^v2x_/.test(String(row.indicator ?? ""))) fail(`行 ${row.id} 指标不是 v2x_*：${row.indicator}`);
      if (!Number.isInteger(row.year)) fail(`行 ${row.id} 缺年份`);
      if (typeof row.value !== "number") fail(`行 ${row.id} 缺数值`);
      if (!row.indicator_note) fail(`行 ${row.id} 缺口径 indicator_note`);
      const prov = row.provenance;
      if (!prov?.source || !prov?.snapshot_version || !prov?.complete) {
        fail(`行 ${row.id} 缺 provenance（source/snapshot_version）：${JSON.stringify(prov)}`);
      }
    }
    for (const series of out.series) {
      if (!series.indicator_note) fail(`序列 ${series.key} 缺口径`);
      if (series.points.length < 2) fail(`序列 ${series.key} 点数不足（${series.points.length}）`);
      const years = series.points.map((p) => p.year);
      if (!years.every((y, i) => i === 0 || years[i - 1] < y)) fail(`序列 ${series.key} 年份未升序/有重复：${years.join(",")}`);
    }

    // 负例 1：口径缺失 → 显式 gap，不编造说明
    const noNotePayload = JSON.parse(JSON.stringify(payload));
    if (!noNotePayload.indicator_notes || !("v2x_liberal" in noNotePayload.indicator_notes)) {
      fail("样例缺 v2x_liberal 的口径 map（无从验证缺口径负例）");
    }
    delete noNotePayload.indicator_notes.v2x_liberal;
    const noNote = readRegimeTimeseries(noNotePayload);
    if (noNote.ok) fail("缺口径仍判过");
    const noteVictim = noNote.rows.find((row) => row.indicator === "v2x_liberal");
    if (noteVictim?.indicator_note !== null) fail("缺口径行不得编造 indicator_note");
    if (!noNote.gaps.some((g) => g.stage === "caliber" && g.reason === "indicator_note_missing")) {
      fail(`缺口径未返回 indicator_note_missing：${JSON.stringify(noNote.gaps)}`);
    }

    // 负例 2：provenance 缺失 → 显式 gap，不编造出处
    const noProvPayload = JSON.parse(JSON.stringify(payload));
    delete noProvPayload.provenance;
    const noProv = readRegimeTimeseries(noProvPayload);
    if (noProv.ok) fail("缺 provenance 仍判过");
    if (!noProv.gaps.some((g) => g.stage === "provenance")) fail("缺 provenance 未返回 provenance 缺口");

    // 负例 3：空结果无 reason → fail-closed；带 reason → 合法空结果
    const emptyNoReason = readRegimeTimeseries({ rows: [] });
    if (emptyNoReason.ok) fail("空结果无 reason 仍判过");
    if (!emptyNoReason.gaps.some((g) => g.stage === "empty" && g.reason === "empty_without_reason")) {
      fail("空结果无 reason 未返回 empty_without_reason");
    }
    const emptyWithReason = readRegimeTimeseries({ rows: [], reason: "country_not_in_snapshot" });
    if (!emptyWithReason.ok || !emptyWithReason.empty || emptyWithReason.reason !== "country_not_in_snapshot") {
      fail(`空结果带 reason 应判过并原样保留 reason，实为 ok=${emptyWithReason.ok} reason=${emptyWithReason.reason}`);
    }

    // 负例 4：非 v2x_* / 缺数值 → 显式 gap
    const badIndicator = JSON.parse(JSON.stringify(payload));
    badIndicator.rows[0].indicator = "polity2";
    const nonV2x = readRegimeTimeseries(badIndicator);
    if (nonV2x.ok || !nonV2x.gaps.some((g) => g.reason === "indicator_not_v2x")) fail("非 v2x_* 指标未判红");
    const noValue = JSON.parse(JSON.stringify(payload));
    delete noValue.rows[0].value;
    const missingValue = readRegimeTimeseries(noValue);
    if (missingValue.ok || !missingValue.gaps.some((g) => g.reason === "value_missing")) fail("缺数值未判红");

    const seriesSummary = out.series.map((s) => `${s.indicator}[${s.years.join(",")}]`).join(" / ");
    return `${out.rows.length} 行（${out.counts.countries} 国×${out.counts.indicators} 指标）逐行带 v2x_*+口径+provenance` +
      `（${out.provenance.source}@${out.provenance.snapshot_version}），序列 ${seriesSummary} 按年升序；` +
      "缺口径/缺 provenance/空无 reason/非 v2x_* 负例均 fail-closed（合成契约样例，非 virtual/zhengxin 实时回执）";
  },
  "us-gov-regime-indicators.acc-gov-8": () => {
    // 判词（仅契约形状，合成样例，非实时回执）：同一次会话/同一工具面先取 stream_health
    // 再取 regime_timeseries → 两类结果出自同一 gateway_mcp 网关面（domains.json faces 登记
    // virtual/zhengxin），换面/未登记/顺序反了均 fail-closed。
    const faces = Array.isArray(GOV().faces) ? GOV().faces : [];
    const zxFace = faces.find(
      (f) => f?.kind === "gateway_mcp" && /\/virtual\/zhengxin\/?$/.test(String(f?.url ?? "")),
    );
    if (!zxFace) fail("domains.json gov-politics.faces 缺 gateway_mcp virtual/zhengxin 登记");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(zxFace.verified_at ?? ""))) {
      fail(`virtual/zhengxin 登记缺 verified_at 日期：${zxFace.verified_at}`);
    }
    const doc = REGIME_DOC();
    if (doc?._fixture?.kind !== "synthetic-contract-shape" || doc?._fixture?.not_a_receipt !== true) {
      fail("同工具面会话样例必须显式标注合成契约形状（非实时回执）");
    }
    const session = doc?.shared_face_session;
    if (!session || !Array.isArray(session.calls)) fail("样例缺 shared_face_session.calls");
    const out = readSharedToolFaceSession(session, { registeredFaces: faces });
    if (!out.ok) fail(`同工具面会话未过：${JSON.stringify(out.gaps)}`);
    if (!out.same_face) fail("两类结果不在同一 MCP 面");
    if (!out.face_kind_ok || out.face.kind !== "gateway_mcp") fail(`面类型不是 gateway_mcp：${out.face.kind}`);
    if (out.face.registered !== true) fail("工具面未登记在 domains.json faces");
    if (out.face.url_normalized !== "https://mcp.finddatatech.cloud/virtual/zhengxin") {
      fail(`工具面 URL 不是 virtual/zhengxin：${out.face.url}`);
    }
    if (!out.order_ok) fail(`调用顺序不是先 stream_health 后 regime_timeseries：${out.order.join(" → ")}`);
    if (out.counts.stream_health_calls < 1 || out.counts.regime_timeseries_calls < 1) {
      fail("会话缺 stream_health 或 regime_timeseries 调用");
    }
    if (!out.stream_health?.ok || out.stream_health.count < 1) fail("stream_health 调用无有效源结果");
    if (!out.regime?.ok || out.regime.rows.length < 1) fail("regime_timeseries 调用无有效指标行");
    for (const row of out.regime.rows) {
      if (!row.indicator_note || !row.provenance?.complete) fail(`同面会话内指标行 ${row.id} 缺口径或 provenance`);
    }

    // 负例 1：两类结果来自不同面（fd-info vs virtual/zhengxin）→ 不判过
    const splitFace = JSON.parse(JSON.stringify(session));
    splitFace.calls[1].face.url = "https://mcp.finddatatech.cloud/fd-info/mcp";
    const split = readSharedToolFaceSession(splitFace, { registeredFaces: faces });
    if (split.ok) fail("两类结果来自不同 MCP 面仍判过");
    if (split.same_face) fail("不同面未标 same_face=false");
    if (!split.gaps.some((g) => g.stage === "face" && g.reason === "face_mismatch")) {
      fail("不同面未返回 face_mismatch");
    }

    // 负例 2：面未登记在 domains.json faces → 不判过
    const unregistered = JSON.parse(JSON.stringify(session));
    const otherUrl = "https://mcp.finddatatech.cloud/virtual/unregistered/";
    unregistered.face.url = otherUrl;
    for (const call of unregistered.calls) if (call.face) call.face.url = otherUrl;
    const unreg = readSharedToolFaceSession(unregistered, { registeredFaces: faces });
    if (unreg.ok || unreg.face.registered !== false) fail("未登记面仍判过");
    if (!unreg.gaps.some((g) => g.reason === "face_not_registered")) fail("未登记面未返回 face_not_registered");

    // 负例 3：顺序反了（先指标后 stream_health）→ 不判过
    const reversed = JSON.parse(JSON.stringify(session));
    reversed.calls.reverse();
    const rev = readSharedToolFaceSession(reversed, { registeredFaces: faces });
    if (rev.ok || rev.order_ok) fail("先指标后 stream_health 仍判过");
    if (!rev.gaps.some((g) => g.reason === "call_order_not_stream_first")) fail("顺序反了未返回 call_order_not_stream_first");

    return `同一 gateway_mcp 面 ${out.face.url}（domains.json verified_at=${zxFace.verified_at}）` +
      `会话内顺序 ${out.order.join(" → ")}：stream_health ${out.stream_health.count} 源 + ` +
      `regime_timeseries ${out.regime.rows.length} 行（逐行口径+provenance）；` +
      "换面/未登记/顺序反负例均 fail-closed（合成契约样例，非 virtual/zhengxin 实时回执）";
  },
  // ── us-gov-stream-diff：两个时点之间信息流的变化可查 ──
  "us-gov-stream-diff.acc-gov-diff-1": () => {
    // 判词（契约形状，合成样例，非 fd-info 实时回执）：某来源有连续水位记录 →
    // 指定区间回查 → 返回新增/更新条目清单（每条带条目 id 与时间），条目都落在两端水位区间内，
    // 最新条目对得上终点水位；陈旧/区间外/他源条目不得混入；终点不吻合/分页未翻完 fail-closed。
    const doc = STREAM_DIFF_DOC();
    if (doc?._fixture?.kind !== "synthetic-contract-shape" || doc?._fixture?.not_a_receipt !== true) {
      fail("信息流差分样例必须显式标注合成契约形状（非实时回执）");
    }
    const catalog = load("market-catalog.json");
    const fdInfo = (catalog?.mcpServers ?? []).find((s) => s?.name === "fd-info");
    if (!fdInfo) fail("market-catalog 缺 fd-info 条目");
    for (const tool of ["list_since", "stream_health"]) {
      if (!String(fdInfo.description ?? "").includes(tool)) fail(`fd-info 合同描述缺工具 ${tool}`);
    }
    const annotations = load("market-annotations.json");
    const listSinceAnn = annotations?.entries?.["fd-info"]?.annotation?.tools?.list_since;
    if (!listSinceAnn) fail("market-annotations 缺 fd-info.list_since 工具注解");
    if (!/next_cursor/.test(String(listSinceAnn?.canonical?.brief ?? ""))) {
      fail("fd-info list_since 注解未写明 next_cursor 分页");
    }

    const from = doc.snapshots?.at_start;
    const to = doc.snapshots?.at_end;
    const pages = doc.list_since;
    if (!from || !to || !Array.isArray(pages)) fail("样例缺 snapshots.at_start/at_end 或 list_since 分页");
    const out = diffSourceStream({ source: doc.source, from, to, list_since: pages });
    if (!out.ok) fail(`两时点差分未过：${JSON.stringify(out.gaps)}`);
    if (out.empty) fail("有水位推进时不应为空差分");
    const expected = [
      ["cn-gov:2026-12-06:doc-0006", "new", "2026-12-06T00:00:00Z"],
      ["cn-gov:2026-12-01:doc-0001", "updated", "2026-12-05T11:00:00Z"],
      ["cn-gov:2026-12-05:doc-0005", "new", "2026-12-05T09:30:00Z"],
      ["cn-gov:2026-12-04:doc-0004", "new", "2026-12-04T08:00:00Z"],
    ];
    const actual = out.items.map((item) => [item.id, item.change, item.time]);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      fail(`差分条目与预期不符：${JSON.stringify(actual)}`);
    }
    const fromMs = Date.parse(out.watermarks.from.watermark_published);
    const toMs = Date.parse(out.watermarks.to.watermark_published);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || !(fromMs < toMs)) {
      fail(`两端水位不可比：from=${fromMs} to=${toMs}`);
    }
    for (const item of out.items) {
      if (!item.id || !item.time) fail(`条目缺 id 或时间：${JSON.stringify(item)}`);
      if (!Number.isFinite(item.time_ms)) fail(`条目 ${item.id} 时间不可解析：${item.time}`);
      if (!(item.time_ms > fromMs && item.time_ms <= toMs)) fail(`条目 ${item.id} 不在两端水位区间 (from, to] 内`);
      if (item.source !== doc.source) fail(`条目 ${item.id} 来源不是 ${doc.source}`);
    }
    if (!out.watermark_diff.changed) fail("两端水位未判为变化");
    if (out.watermark_diff.end_item_match !== true) fail("差分与终点水位不吻合（end_item_match≠true）");
    if (out.watermark_diff.newest_published_item_id !== out.watermarks.to.watermark_item_id) {
      fail(`最新条目 ${out.watermark_diff.newest_published_item_id} ≠ 终点水位条目 ${out.watermarks.to.watermark_item_id}`);
    }
    const ids = new Set(out.items.map((item) => item.id));
    for (const excluded of [
      "cn-gov:2026-12-03:doc-0002",
      "cn-gov:2026-12-02:doc-0000",
      "cn-gov:2026-12-07:doc-0007",
      "cninfo:2026-12-05:doc-9001",
    ]) {
      if (ids.has(excluded)) fail(`陈旧/区间外/他源条目 ${excluded} 混入清单`);
    }
    if (out.counts.new !== 3 || out.counts.updated !== 1) {
      fail(`新增/更新计数不符：new=${out.counts.new} updated=${out.counts.updated}`);
    }
    if (
      out.counts.scanned !==
      out.counts.items +
        out.counts.excluded_stale +
        out.counts.excluded_after_interval +
        out.counts.excluded_out_of_source
    ) {
      fail("扫描条数 ≠ 返回 + 各类排除之和");
    }
    if (!out.listing.complete || out.counts.pages !== pages.length) {
      fail(`分页未按 next_cursor 走完：pages=${out.counts.pages} complete=${out.listing.complete}`);
    }

    // 负例：终点水位条目对不上 → fail-closed，不拿别的条目凑数
    const wrongEnd = JSON.parse(JSON.stringify(to));
    const endRow = (wrongEnd.sources ?? []).find((row) => row?.source === doc.source);
    if (!endRow) fail("样例终点快照缺目标来源行");
    endRow.watermark_item_id = "cn-gov:2026-12-06:doc-9999";
    const mismatch = diffSourceStream({ source: doc.source, from, to: wrongEnd, list_since: pages });
    if (mismatch.ok) fail("终点水位条目对不上仍判过");
    if (!mismatch.gaps.some((g) => g.stage === "diff" && g.reason === "end_watermark_item_mismatch")) {
      fail(`终点水位不吻合未返回 end_watermark_item_mismatch：${JSON.stringify(mismatch.gaps)}`);
    }
    // 负例：分页没翻完（只剩首页且 next_cursor 未清）→ fail-closed
    const partial = diffSourceStream({ source: doc.source, from, to, list_since: [pages[0]] });
    if (partial.ok || partial.listing.complete) fail("分页未翻完仍判过");
    if (!partial.gaps.some((g) => g.stage === "listing" && g.reason === "list_incomplete")) {
      fail("分页未翻完未返回 list_incomplete");
    }
    return `${out.source} 两端水位 ${out.watermarks.from.watermark_published} → ${out.watermarks.to.watermark_published}：` +
      `${out.counts.items} 条（新增 ${out.counts.new} / 更新 ${out.counts.updated}）逐条带 id+时间且都在区间内，` +
      `最新条目对得上终点水位（${out.watermark_diff.newest_published_item_id}），陈旧/区间外/他源均排除；` +
      "终点不吻合/分页未翻完负例均 fail-closed（合成契约样例，非 fd-info 实时回执）";
  },
  "us-gov-stream-diff.acc-gov-diff-2": () => {
    // 判词：区间内该来源无变化 → 回查明确返回空并附两端水位，不拿陈旧条目凑数；
    // 两端水位变了但列表为空时不得伪装成「无变化」空结果（fail-closed）。
    const doc = STREAM_DIFF_DOC();
    if (doc?._fixture?.kind !== "synthetic-contract-shape" || doc?._fixture?.not_a_receipt !== true) {
      fail("信息流差分样例必须显式标注合成契约形状（非实时回执）");
    }
    const start = doc.snapshots?.at_start;
    const end = doc.snapshots?.at_end;
    const pages = doc.list_since;
    if (!start || !end || !Array.isArray(pages)) fail("样例缺 snapshots.at_start/at_end 或 list_since");
    // 两端水位相同（该来源区间内无变化），列表里仍带着终点水位条目本身与更早的陈旧条目
    const out = diffSourceStream({ source: doc.source, from: end, to: end, list_since: pages });
    if (!out.ok) fail(`无变化回查未过：${JSON.stringify(out.gaps)}`);
    if (!out.empty || out.reason !== "no_change") {
      fail(`无变化应明确返回空（empty=${out.empty} reason=${out.reason}）`);
    }
    if (out.items.length !== 0) fail(`无变化却返回了 ${out.items.length} 条陈旧条目凑数`);
    const fromWm = out.watermarks?.from;
    const toWm = out.watermarks?.to;
    if (!fromWm || !toWm) fail("空差分未附两端水位");
    for (const [side, wm] of [["from", fromWm], ["to", toWm]]) {
      if (
        wm.watermark_published !== "2026-12-06T00:00:00Z" ||
        wm.watermark_item_id !== "cn-gov:2026-12-06:doc-0006"
      ) {
        fail(`${side} 端水位不符：${JSON.stringify(wm)}`);
      }
    }
    if (out.counts.excluded_stale <= 0) fail("样例陈旧条目未被识别/排除（excluded_stale=0）");
    if (
      out.counts.scanned !==
      out.counts.excluded_stale + out.counts.excluded_after_interval + out.counts.excluded_out_of_source
    ) {
      fail("扫描条数 ≠ 排除条数之和（应全部排除、0 条返回）");
    }
    const emptyList = diffSourceStream({ source: doc.source, from: end, to: end, list_since: doc.empty_list_since });
    if (!emptyList.ok || !emptyList.empty || emptyList.reason !== "no_change") fail("空列表无变化回查未判过");
    if (
      emptyList.watermarks?.from?.watermark_item_id !== "cn-gov:2026-12-06:doc-0006" ||
      emptyList.watermarks?.to?.watermark_item_id !== "cn-gov:2026-12-06:doc-0006"
    ) {
      fail("空列表回查未附两端水位");
    }
    // 负例：两端水位变了但列表为空 → 不可伪装成「无变化」空结果，必须 fail-closed
    const changedEmpty = diffSourceStream({
      source: doc.source,
      from: start,
      to: end,
      list_since: doc.empty_list_since,
    });
    if (changedEmpty.ok) fail("水位已变但列表为空仍判过");
    if (changedEmpty.reason === "no_change") fail("水位已变却报 no_change");
    if (!changedEmpty.gaps.some((g) => g.stage === "diff" && g.reason === "diff_empty_despite_watermark_change")) {
      fail(`水位已变空列表未返回 diff_empty_despite_watermark_change：${JSON.stringify(changedEmpty.gaps)}`);
    }
    return `无变化回查明确返回空（reason=no_change）并附两端水位 ` +
      `${fromWm.watermark_published}/${fromWm.watermark_item_id}；` +
      `${out.counts.scanned} 条陈旧/区间外/他源条目全部排除不计入（stale ${out.counts.excluded_stale}），不凑数；` +
      "水位变而列表空负例 fail-closed（合成契约样例，非 fd-info 实时回执）";
  },
// ── us-gov-watermark-api：水位可机读——按来源取当前水位与更新时间 ──
  "us-gov-watermark-api.acc-gov-wm-1": () => {
    // 判词（契约形状，合成样例，非 fd-info 实时回执）：某来源有连续水位记录 →
    // 按来源机读请求水位 → 返回当前水位值、对应条目 id 与更新时间，全部机读；
    // 残缺/非法时间/零水位/来源不匹配一律 fail-closed，不拿部分对象冒充。
    const doc = WATERMARK_DOC();
    if (doc?._fixture?.kind !== "synthetic-contract-shape" || doc?._fixture?.not_a_receipt !== true) {
      fail("水位机读样例必须显式标注合成契约形状（非实时回执）");
    }
    const catalog = load("market-catalog.json");
    const fdInfo = (catalog?.mcpServers ?? []).find((s) => s?.name === "fd-info");
    if (!fdInfo) fail("market-catalog 缺 fd-info 条目");
    if (!String(fdInfo.description ?? "").includes("stream_health")) fail("fd-info 合同描述缺 stream_health");
    const annotations = load("market-annotations.json");
    const streamHealthAnn = annotations?.entries?.["fd-info"]?.annotation?.tools?.stream_health;
    if (!streamHealthAnn) fail("market-annotations 缺 fd-info.stream_health 工具注解");
    const brief = String(streamHealthAnn?.canonical?.brief ?? "");
    if (!/watermark/i.test(brief) || !/last success/i.test(brief)) {
      fail("fd-info stream_health 注解未写明 watermark 与最近成功时间");
    }

    const source = doc.expected_source;
    const snapshot = doc.stream_health;
    if (!source || !Array.isArray(snapshot?.sources)) fail("样例缺 expected_source 或 stream_health.sources");
    const out = readSourceWatermark({ source, stream_health: snapshot });
    if (!out.ok) fail(`水位机读请求未过：${JSON.stringify(out.gaps)}`);
    if (out.state !== "watermark" || out.has_watermark !== true) {
      fail(`有水位来源应返回 state=watermark/has_watermark=true：state=${out.state}`);
    }
    const expectedRow = snapshot.sources.find((row) => row?.source === source);
    if (!expectedRow) fail(`样例快照缺来源 ${source}`);
    for (const [field, expected] of [
      ["watermark_published", "2026-12-04T00:00:00Z"],
      ["watermark_item_id", "fe660be18facca16f3f5a3c688b4043ad74cba8f"],
      ["updated_at", "2026-12-06T12:16:45Z"],
      ["last_success_at", "2026-12-06T12:16:45Z"],
    ]) {
      if (out[field] !== expected) fail(`${field} 期望 ${expected}，实为 ${JSON.stringify(out[field])}`);
    }
    if (expectedRow.watermark_published !== out.watermark_published) fail("快照锚点与期望水位不一致（变异样例）");
    if (out.watermark?.published_at !== "2026-12-04T00:00:00Z") fail("watermark.published_at 期望 2026-12-04T00:00:00Z");
    if (out.watermark?.item_id !== "fe660be18facca16f3f5a3c688b4043ad74cba8f") {
      fail("watermark.item_id 期望 fe660be18facca16f3f5a3c688b4043ad74cba8f");
    }
    if (out.watermark?.updated_at !== "2026-12-06T12:16:45Z") fail("watermark.updated_at 期望 2026-12-06T12:16:45Z");
    if (!Number.isFinite(out.watermark?.published_ms) || !Number.isFinite(out.watermark?.updated_ms)) {
      fail("watermark 时间未给出可比较的毫秒字段");
    }
    if (out.watermark.updated_ms !== Date.parse("2026-12-06T12:16:45Z")) fail("watermark.updated_ms 不可机读对齐");
    const roundTripped = JSON.parse(JSON.stringify(out));
    if (roundTripped.watermark?.item_id !== "fe660be18facca16f3f5a3c688b4043ad74cba8f") fail("结果不可无损 JSON 机读");
    if (roundTripped.watermark === 0 || typeof roundTripped.watermark !== "object") fail("机读 watermark 形状异常");

    // 经 MCP 传输包装（content[].text）与单行载荷同样可取
    const viaMcp = readSourceWatermark(
      { content: [{ type: "text", text: JSON.stringify(snapshot) }] },
      { source },
    );
    if (!viaMcp.ok || viaMcp.watermark_item_id !== "fe660be18facca16f3f5a3c688b4043ad74cba8f") {
      fail(`MCP content 包装形状未按来源取到水位：${JSON.stringify(viaMcp.gaps)}`);
    }
    const viaRow = readSourceWatermark({ ...expectedRow });
    if (!viaRow.ok || viaRow.watermark_published !== "2026-12-04T00:00:00Z") {
      fail(`单行载荷未按来源取到水位：${JSON.stringify(viaRow.gaps)}`);
    }

    // 负例：水位时间残缺 / 零 / 缺条目 id → fail-closed，不返回部分对象
    for (const [label, mutate, expectedReason] of [
      ["非法水位时间", (row) => { row.watermark_published = "not-a-time"; }, "watermark_time_invalid"],
      ["零水位", (row) => { row.watermark_published = 0; }, "watermark_time_invalid"],
      ["缺条目 id", (row) => { row.watermark_item_id = null; }, "watermark_item_id_missing"],
      ["缺更新时间", (row) => { row.last_success_at = null; }, "updated_at_missing"],
    ]) {
      const mutated = JSON.parse(JSON.stringify(snapshot));
      mutate(mutated.sources.find((row) => row?.source === source));
      const bad = readSourceWatermark({ source, stream_health: mutated });
      if (bad.ok || bad.watermark !== null) fail(`${label} 仍返回了水位对象`);
      if (!bad.gaps.some((g) => g.reason === expectedReason)) {
        fail(`${label} 未返回 ${expectedReason}：${JSON.stringify(bad.gaps)}`);
      }
    }
    const mismatch = readSourceWatermark({ source, stream_health: snapshot.sources.find((r) => r.source !== source) });
    if (mismatch.ok || !mismatch.gaps.some((g) => g.reason === "source_mismatch")) {
      fail("单行来源不匹配未 fail-closed");
    }
    return `${source} 水位机读：published=${out.watermark_published} item=${out.watermark_item_id} ` +
      `updated=${out.updated_at}（毫秒可解析，JSON 无损）；MCP 包装/单行同答；` +
      "残缺/零水位/缺条目/缺更新时间/来源不匹配负例均 fail-closed（合成契约样例，非 fd-info 实时回执）";
  },
  "us-gov-watermark-api.acc-gov-wm-2": () => {
    // 判词：某来源从未成功抓取 → 请求水位 → 明确返回「无水位」状态（state=no_watermark,
    // has_watermark=false, watermark=null），不返回 0 或空对象冒充；
    // 未知来源与损坏载荷 fail-closed，不伪装成无水位。
    const doc = WATERMARK_DOC();
    if (doc?._fixture?.kind !== "synthetic-contract-shape" || doc?._fixture?.not_a_receipt !== true) {
      fail("水位机读样例必须显式标注合成契约形状（非实时回执）");
    }
    const snapshot = doc.stream_health;
    const never = doc.never_succeeded_source;
    const missing = doc.missing_watermark_source;
    if (!Array.isArray(snapshot?.sources)) fail("样例缺 stream_health.sources");
    const neverRow = snapshot.sources.find((row) => row?.source === never);
    if (!neverRow) fail(`样例快照缺从未成功来源 ${never}`);
    if (neverRow.watermark_published !== null || neverRow.last_success_at !== null) {
      fail("样例从未成功来源应无 watermark_published 与 last_success_at");
    }

    const out = readSourceWatermark({ source: never, stream_health: snapshot });
    if (!out.ok) fail(`无水位请求本身应成功返回状态：${JSON.stringify(out.gaps)}`);
    if (out.state !== "no_watermark") fail(`从未成功来源应 state=no_watermark，实为 ${out.state}`);
    if (out.has_watermark !== false) fail("从未成功来源 has_watermark 应为 false");
    if (out.reason !== "never_succeeded") fail(`无水位原因期望 never_succeeded，实为 ${out.reason}`);
    if (out.watermark !== null) fail(`无水位时 watermark 必须为 null，实为 ${JSON.stringify(out.watermark)}`);
    if (out.watermark === 0 || (typeof out.watermark === "object" && out.watermark !== null)) {
      fail("无水位不得以 0 或空对象冒充");
    }
    for (const field of ["watermark_published", "watermark_item_id", "updated_at", "updated_ms", "last_success_at"]) {
      if (out[field] !== null) fail(`无水位时 ${field} 必须为 null，实为 ${JSON.stringify(out[field])}`);
    }
    const serialized = JSON.stringify(out);
    if (!/"state":"no_watermark"/.test(serialized) || !/"watermark":null/.test(serialized)) {
      fail("无水位状态不可 JSON 机读");
    }

    // 已成功抓取但尚无水位（govcn）→ 同样明确 no_watermark，但保留最近成功时间
    const missingRow = snapshot.sources.find((row) => row?.source === missing);
    if (!missingRow) fail(`样例快照缺无水位来源 ${missing}`);
    const noWm = readSourceWatermark({ source: missing, stream_health: snapshot });
    if (!noWm.ok || noWm.state !== "no_watermark" || noWm.has_watermark !== false || noWm.watermark !== null) {
      fail(`已成功但无水位来源未返回 no_watermark/null：state=${noWm.state} wm=${JSON.stringify(noWm.watermark)}`);
    }
    if (noWm.reason !== "watermark_missing") fail(`已成功但无水位原因期望 watermark_missing，实为 ${noWm.reason}`);
    if (noWm.last_success_at !== "2026-12-05T21:17:06Z") fail("已成功但无水位应保留 last_success_at=2026-12-05T21:17:06Z");
    if (missingRow.last_success_at !== "2026-12-05T21:17:06Z") fail("样例无水位行 last_success_at 与期望不一致（变异样例）");

    // 负例：未知来源 / 载荷缺失 → fail-closed，不当作无水位
    const unknown = readSourceWatermark({ source: "no-such-source", stream_health: snapshot });
    if (unknown.ok || unknown.state !== "error") fail("未知来源仍判过");
    if (!unknown.gaps.some((g) => g.reason === "source_not_found")) fail("未知来源未返回 source_not_found");
    const noPayload = readSourceWatermark({ source: never });
    if (noPayload.ok || !noPayload.gaps.some((g) => g.reason === "payload_missing")) {
      fail("缺载荷未 fail-closed");
    }
    return `${never} 明确返回 state=no_watermark（reason=never_succeeded, watermark=null，非 0/空对象）；` +
      `${missing} 返回 no_watermark（reason=watermark_missing，保留 last_success_at=${noWm.last_success_at}）；` +
      "未知来源/缺载荷负例 fail-closed（合成契约样例，非 fd-info 实时回执）";
  },
  // ── us-gov-export-dataset：研究结论可整批导出（带出处的数据包） ──
  "us-gov-export-dataset.acc-gov-export-1": async () => {
    // 判词：一次研究引用的多条信息流条目 + 若干政体指标整批导出；逐条含出处
    //（来源+条目 id+取数时间）；条目数与被引用数一致（不丢条、不多出条目）。
    const research = RESEARCH();
    const citations = Array.isArray(research?.citations) ? research.citations : [];
    if (citations.length < 4) fail(`研究样例被引用条目不足（${citations.length}，期望 ≥4）`);
    const pack = await exportResearchDataset(research, { now: "2026-12-28T00:00:00.000Z" });
    if (pack.referenced_count !== citations.length) fail(`被引用数 ${pack.referenced_count} ≠ 引用清单 ${citations.length} 条`);
    if (pack.total !== pack.referenced_count) fail(`条目数 ${pack.total} ≠ 被引用数 ${pack.referenced_count}`);
    if (pack.items.length !== citations.length) fail(`导出 ${pack.items.length} 条 ≠ 被引用 ${citations.length} 条（条目数与被引用数不一致）`);
    if (pack.count_matches !== true) fail("count_matches 不为 true");
    const streamCount = pack.counts?.stream_entries ?? 0;
    const indicatorCount = pack.counts?.regime_indicators ?? 0;
    if (streamCount < 2) fail(`信息流条目仅 ${streamCount} 条（期望多条）`);
    if (indicatorCount < 2) fail(`政体指标仅 ${indicatorCount} 条（期望若干）`);
    for (const [i, item] of pack.items.entries()) {
      const src = item.provenance?.source;
      const id = item.provenance?.item_id;
      const fetchedAt = item.provenance?.fetched_at;
      if (!src || !id || !fetchedAt) {
        fail(`第 ${i + 1} 条 ${item.citation_id ?? ""} 缺出处三件套：source=${JSON.stringify(src)} item_id=${JSON.stringify(id)} fetched_at=${JSON.stringify(fetchedAt)}`);
      }
      if (citations[i]?.source && citations[i].source !== src) fail(`第 ${i + 1} 条来源 ${src} 与引用 ${citations[i].source} 不一致`);
      if (citations[i]?.item_id && citations[i].item_id !== id) fail(`第 ${i + 1} 条条目 id ${id} 与引用 ${citations[i].item_id} 不一致`);
      if (citations[i]?.fetched_at && citations[i].fetched_at !== fetchedAt) fail(`第 ${i + 1} 条取数时间 ${fetchedAt} 与引用 ${citations[i].fetched_at} 不一致`);
      if (!item.snapshot || typeof item.snapshot !== "object") fail(`第 ${i + 1} 条缺取数时快照`);
    }
    const md = renderResearchDataset(pack, "markdown");
    for (const item of pack.items) {
      if (!md.includes(item.provenance.item_id)) fail(`markdown 出处清单缺条目 ${item.citation_id} 的条目 id`);
      if (!md.includes(`来源 ${item.provenance.source}`)) fail(`markdown 出处清单缺条目 ${item.citation_id} 的来源`);
      if (!md.includes(`取数时间：${item.provenance.fetched_at}`)) fail(`markdown 出处清单缺条目 ${item.citation_id} 的取数时间`);
    }
    return `${pack.total} 条（信息流 ${streamCount} + 政体指标 ${indicatorCount}）整批导出，条目数==被引用数 ${pack.referenced_count}，逐条出处三件套齐`;
  },
  "us-gov-export-dataset.acc-gov-export-2": async () => {
    // 判词：某条引用此刻已不可取 → 该条标注「取数时有效，现不可达」并保留快照，不静默剔除。
    const research = RESEARCH();
    const citations = Array.isArray(research?.citations) ? research.citations : [];
    if (citations.length < 2) fail(`研究样例条目不足（${citations.length}）`);
    const broken = citations[1];
    if (!broken?.item_id || !broken?.snapshot) fail("样例第 2 条引用缺 item_id 或 snapshot");
    const pack = await exportResearchDataset(research, {
      now: "2026-12-28T00:00:00.000Z",
      checkReference: (citation) => (citation.item_id === broken.item_id ? { reachable: false, reason: "上游条目已下线" } : true),
    });
    if (pack.items.length !== citations.length) fail(`不可达条目被剔除：导出 ${pack.items.length} / 被引用 ${citations.length}`);
    if (pack.unreachable_count !== 1) fail(`unreachable_count 应为 1，实为 ${pack.unreachable_count}`);
    if (pack.total !== pack.referenced_count) fail(`条目数 ${pack.total} ≠ 被引用数 ${pack.referenced_count}`);
    const item = pack.items.find((x) => x.citation_id === broken.citation_id || x.provenance?.item_id === broken.item_id);
    if (!item) fail(`不可达引用 ${broken.item_id} 不在数据包内`);
    if (item.source_status?.reachable !== false) fail(`不可达条目 ${broken.item_id} 未标为不可达`);
    if (!String(item.source_status?.label ?? "").includes(UNREACHABLE_LABEL)) fail(`不可达条目未标注「${UNREACHABLE_LABEL}」：${item.source_status?.label}`);
    if (JSON.stringify(item.snapshot) !== JSON.stringify(broken.snapshot)) fail(`不可达条目 ${broken.item_id} 的快照未原样保留`);
    if (item.snapshot_retained !== true) fail("不可达条目 snapshot_retained 不为 true");
    for (const other of pack.items.filter((x) => x !== item)) {
      if (other.source_status?.reachable !== true) fail(`其余可取条目 ${other.citation_id ?? other.provenance?.item_id} 被误标不可达`);
    }
    const md = renderResearchDataset(pack, "markdown");
    if (!md.includes(UNREACHABLE_LABEL)) fail("markdown 清单未标注「取数时有效，现不可达」");
    if (!md.includes(broken.item_id)) fail("markdown 清单剔除了不可达条目");
    return `不可达条目 ${broken.item_id} 留在数据包（${pack.items.length}/${citations.length}）并标「${UNREACHABLE_LABEL}」，快照原样保留`;
  },
  // ── us-gov-empty-vs-error：空结果与通道/区间故障分离 ──
  "us-gov-empty-vs-error.acc-gov-ee-1": () => {
    const doc = STREAM_DIFF_DOC();
    const end = doc.snapshots.at_end;
    const empty = diffSourceStream({ source: doc.source, from: end, to: end, list_since: doc.empty_list_since });
    if (!empty.ok || !empty.empty || empty.reason !== "no_change") {
      fail(`无变化应为 ok+empty(success) 且 reason=no_change，实为 ok=${empty.ok} empty=${empty.empty} reason=${empty.reason}`);
    }
    const failed = diffSourceStream({ source: "cn-gov" });
    if (failed.ok !== false) fail("缺端点和列表的故障请求不应判过");
    if (!Array.isArray(failed.gaps) || failed.gaps.length === 0) fail("故障请求应返回可机读 gaps（原因清单）");
    if (failed.reason === "no_change") fail("故障不得伪装成 no_change 空结果");
    const reasons = failed.gaps.map((g) => `${g.stage}:${g.reason}`);
    for (const needle of ["endpoint:from_missing", "endpoint:to_missing", "listing:listing_missing"]) {
      if (!reasons.includes(needle)) fail(`故障原因缺 ${needle}：${reasons.join(",")}`);
    }
    return `无变化回查返回 ok=true/empty=true/reason=no_change 且附两端水位；缺端点/列表的故障返回 ok=false 与 gaps=[${reasons.join(", ")}]，空结果与故障形态分离`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${await check()}`);
