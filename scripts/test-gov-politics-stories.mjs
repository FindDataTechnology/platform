#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// gov-politics 故事场景判据（openspec: gov-politics-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSourceAlertRouter, detectSourceAnomaly } from "../lib/source-alert-router.js";
import { expandDossierTimeline } from "../lib/entity-dossier-timeline.js";
import { askWhatWouldOverturn, readEntityDossier } from "../lib/entity-dossier.js";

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
// 实体档案+判断信封契约样例（合成形状，非 virtual/zhengxin 实时回执）；
// GOV_STORIES_ENTITY_DOSSIER_FILE 可指向变异副本证判据会红，真实回执缺失时蓝图仍保持 draft。
const ENTITY_DOSSIER = () => {
  const p = process.env.GOV_STORIES_ENTITY_DOSSIER_FILE;
  try {
    const raw = p ? JSON.parse(readFileSync(p, "utf8")) : load("test/fixtures/gov/zhengxin-entity-dossier.json");
    return raw && typeof raw === "object" && raw.payload ? raw.payload : raw;
  } catch { fail(`实体档案信封样例读不出（${p ?? "test/fixtures/gov/zhengxin-entity-dossier.json"}）`); }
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
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${await check()}`);
