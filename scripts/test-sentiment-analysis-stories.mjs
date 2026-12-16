#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-sentiment-analysis-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(read(p));
void existsSync; void read;

const ANN = () => { try { return load("market-annotations.json"); } catch { fail("market-annotations.json 读不出"); } };
const briefs = () => { const acc = []; const walk = (o) => { if (Array.isArray(o)) { for (const v of o) walk(v); } else if (o && typeof o === "object") { if (typeof o.brief === "string") acc.push(o.brief); for (const v of Object.values(o)) walk(v); } }; walk(ANN()); return acc; };
const briefHas = (re) => briefs().some((b) => re.test(b));
const CAT = () => load("market-catalog.json");
const sentDesc = () => ((CAT().mcpServers ?? []).find((x) => /fd-sentiment|情绪打分/.test((x.name ?? "") + (x.description ?? "")))?.description) ?? "";

const CHECKS = {
  "us-ss-batch-score.acc-ss-batch-1": () => {
    const d = sentDesc();
    if (!/score_batch|情绪打分|Sentiment scoring/.test(d)) fail("fd-sentiment 条目未声明打分 MCP 面");
    if (!briefHas(/batch jobs|batch/)) fail("market-annotations 无批处理注解（计数返回形态无可判对象）");
    return "打分 MCP 面在册且注解有 batch jobs 锚";
  },
  "us-ss-batch-score.acc-ss-batch-2": () => {
    if (!briefHas(/retry_failed|retry/)) fail("market-annotations 无 retry_failed 注解（只重跑失败项的语义无可判对象）");
    return "retry_failed 注解在";
  },
  "us-ss-audit.acc-ss-audit-1": () => {
    if (!briefHas(/evidence_spans/)) fail("注解未见 evidence_spans（逐字子串+char span 的审计语义无可判对象）");
    if (!briefHas(/score.*band.*confidence|SentimentScore/)) fail("注解未见 score/band/confidence 三联");
    return "evidence_spans + score/band/confidence 注解在";
  },
  "us-ss-audit.acc-ss-audit-2": () => {
    if (!briefHas(/no model call/)) fail("注解未声明「不调用模型」（审计读取的核心语义）");
    if (!briefHas(/found false|found=false|Returns found false/)) fail("注解未声明 found=false 语义（不拿邻近记录冒充）");
    return "no-model-call + found=false 注解在";
  },
  "us-ss-model-version.acc-ss-version-1": () => {
    if (!briefHas(/declared_matches_actual/)) fail("注解未见 declared_matches_actual（漂移标注的可判对象不在）");
    return "declared_matches_actual 注解在";
  },
  "us-ss-model-version.acc-ss-version-2": () => {
    if (!briefHas(/prompt_version/) || !briefHas(/filter/)) fail("注解未见 prompt_version 过滤语义（版本并存的可判对象不在）");
    return "prompt_version 过滤注解在";
  },
  "us-ss-not-index.acc-ss-index-1": () => {
    if (!briefHas(/per-band/)) fail("注解未见 per-band 计数（分布统计而非指数的形态无可判对象）");
    if (!/非情绪指数|not a sentiment index|明确非/.test(sentDesc())) fail("fd-sentiment 描述未声明「非情绪指数」");
    return "per-band 注解 + 非指数声明在";
  },
  "us-ss-not-index.acc-ss-index-2": () => {
    const p = "docs/fleet-templates/staging/teams/intel-sentiment.json";
    if (!existsSync(path.join(ROOT, p))) fail(`${p} 不在（「模型分」文案纪律的可判对象不在）`);
    let team;
    try { team = JSON.parse(read(p)); } catch { fail(`${p} 不是合法 JSON`); }
    const t = JSON.stringify(team);
    if (!/模型分/.test(t)) fail("团队模板未标注「模型分」口径");
    if (!/prompt_version|口径/.test(t)) fail("团队模板未记打分口径版本");
    return "团队模板「模型分」+口径版本条款在";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
