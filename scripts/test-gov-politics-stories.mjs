#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// gov-politics 故事场景判据（openspec: gov-politics-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
