#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; node --test counts a test-less file as failure, so the shard must not collect it (invoked by change acceptance.yaml)
// investment-research 首跑故事场景判据（openspec: investment-research-story-evidence）。
// 证据源：web/public/domains.json 与 facet 同源副本的 investment-research 条目 +
// market-catalog.json 的 fd-daas-mcp 在册声明；判据是真实载荷的结构断言，不是散文。
// 退出码：0=pass｜1=fail（具名）｜2=用法/读不出
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-investment-research-stories.mjs --story us-inv-demo-first-run --scenario acc-inv-first-1 | --all");
  // unit shard 会按 test-*.mjs 命名收进套件并无参运行：那不是失败。
  process.exit(0);
}

const STORY = "us-inv-demo-first-run";
const DEMO_PROMPT = "列出最近的投研数据系列，取其中三个说明指标、行数与最新日期。";
const FIELDS = ["indicator", "source", "rows", "latest"];
const EXPECTED_SERIES = [
  { indicator: "000001_close", source: "astock", rows: 8476, latest: "2026-11-18" },
  { indicator: "000001_ma10", source: "astock", rows: 8459, latest: "2026-11-06" },
  { indicator: "000300_close", source: "astock", rows: 5304, latest: "2026-11-06" },
];

const readText = (p) => readFileSync(path.join(ROOT, p), "utf8");
const load = (p) => JSON.parse(readText(p));
const fail = (msg) => { throw new Error(msg); };

function domainPayload() {
  let doc;
  try { doc = load("web/public/domains.json"); } catch (e) { fail(`domains.json 读不出：${e?.message ?? e}`); }
  const entry = (doc.domains ?? []).find((d) => d?.id === "investment-research");
  if (!entry) fail("domains.json 缺 investment-research 条目（首跑故事的验收对象不在了）");
  return entry;
}

function parseExpected(demo, locale) {
  const raw = demo?.expected?.[locale];
  if (typeof raw !== "string" || !raw.trim()) fail(`demo.expected.${locale} 缺失`);
  let rows;
  try { rows = JSON.parse(raw); } catch (e) { fail(`demo.expected.${locale} 不是合法 JSON：${e?.message ?? e}`); }
  if (!Array.isArray(rows)) fail(`demo.expected.${locale} 应是 JSON 数组`);
  return rows;
}

function assertSeriesShape(rows, where) {
  const want = [...FIELDS].sort();
  for (const [i, row] of rows.entries()) {
    if (!row || typeof row !== "object" || Array.isArray(row)) fail(`${where}[${i}] 不是对象`);
    const keys = Object.keys(row).sort();
    if (JSON.stringify(keys) !== JSON.stringify(want)) fail(`${where}[${i}] 字段集=${keys.join(",")}（应 ${FIELDS.join(",")}）`);
    if (typeof row.indicator !== "string" || !row.indicator) fail(`${where}[${i}].indicator 不是非空字符串`);
    if (typeof row.source !== "string" || !row.source) fail(`${where}[${i}].source 不是非空字符串`);
    if (!Number.isInteger(row.rows) || row.rows <= 0) fail(`${where}[${i}].rows 不是正整数`);
    if (typeof row.latest !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.latest)) fail(`${where}[${i}].latest 不是 YYYY-MM-DD`);
  }
}

// 逐字段核对（acc-inv-first-2 的判据本体）：三个示例系列 × 四个字段，逐项一致才判通过；
// 任一字段不一致（或缺系列）即判未通。
function compareDemoFields(expected, actual) {
  const mismatches = [];
  if (!Array.isArray(actual)) return { ok: false, checked: 0, mismatches: ["actual 不是数组"] };
  const byIndicator = new Map();
  for (const row of actual) if (row && typeof row === "object" && typeof row.indicator === "string") byIndicator.set(row.indicator, row);
  let checked = 0;
  for (const exp of expected) {
    const got = byIndicator.get(exp.indicator);
    if (!got) { mismatches.push(`${exp.indicator}: 结果里缺这个系列`); continue; }
    for (const f of FIELDS) {
      checked += 1;
      if (got[f] !== exp[f]) mismatches.push(`${exp.indicator}.${f}: 期望 ${JSON.stringify(exp[f])}，实际 ${JSON.stringify(got[f])}`);
    }
  }
  return { ok: mismatches.length === 0, checked, mismatches };
}

// acc-inv-first-1：未登录（匿名不可达）→ 登录演示工作区（workspace 登录链接，预填现场请求）
// → 首次准备约 1–3 分钟 → 结果字段与「你应该看到」一致，回执=demo.expected + channel_evidence.workspace。
function checkFirstRun() {
  const e = domainPayload();
  const demo = e.demo ?? {};

  // 尚未登录：匿名不可达的诚实记录（不把公开 demo 写成现状）
  const ev = e.evidence ?? {};
  if (ev.public_ok !== false) fail(`evidence.public_ok=${JSON.stringify(ev.public_ok)}（应 false：匿名不可达）`);
  if (ev.click_ok !== false) fail(`evidence.click_ok=${JSON.stringify(ev.click_ok)}（应 false：匿名不可点通）`);
  if (!ev.checked_at) fail("evidence.checked_at 为空（诚实记录必须带核验时刻）");

  if (demo.prompt !== DEMO_PROMPT) fail(`demo.prompt=${JSON.stringify(demo.prompt)}（应「${DEMO_PROMPT}」）`);
  if (!Array.isArray(demo.channels) || !demo.channels.includes("workspace")) fail("demo.channels 未声明 workspace 通道");

  // 演示入口 = workspace 登录链接；登录链接预填的 prompt 必须就是这条现场请求
  const ent = demo.entry ?? {};
  if (ent.kind !== "workspace") fail(`demo.entry.kind=${JSON.stringify(ent.kind)}（应 workspace 登录链接）`);
  if (!/登录/.test(String(ent.label ?? ""))) fail(`demo.entry.label=${JSON.stringify(ent.label)}（应指明是登录入口）`);
  let loginUrl;
  try { loginUrl = new URL(String(ent.url ?? "")); } catch { fail(`demo.entry.url 不是合法 URL：${ent.url}`); }
  if (loginUrl.origin !== "https://platform.finddatatech.cloud") fail(`demo.entry.url 主机=${loginUrl.origin}（应 platform.finddatatech.cloud 演示工作区）`);
  if (loginUrl.pathname !== "/login") fail(`demo.entry.url 路径=${loginUrl.pathname}（应 /login）`);
  if (loginUrl.searchParams.get("domain") !== "investment-research") fail(`登录链接 domain=${loginUrl.searchParams.get("domain")}（应 investment-research）`);
  const prefill = loginUrl.searchParams.get("prompt") ?? "";
  if (prefill !== DEMO_PROMPT) fail(`登录链接预填 prompt 与 demo.prompt 不一致：${JSON.stringify(prefill)}`);

  // 三步步骤：登录 → 粘贴发送 → 对照「你应该看到」判字段一致
  const steps = Array.isArray(demo.steps) ? demo.steps : [];
  if (steps.length !== 3) fail(`demo.steps 条数=${steps.length}（应 3 步）`);
  const stepText = steps.map((s) => String(s?.zh ?? ""));
  if (!/登录/.test(stepText[0]) || !/准备工具|1[–-]3\s*分钟/.test(stepText[0])) fail(`demo.steps[0] 缺登录/首次准备说明：${stepText[0]}`);
  if (!/粘贴/.test(stepText[1]) || !/发送/.test(stepText[1])) fail(`demo.steps[1] 缺粘贴发送说明：${stepText[1]}`);
  if (!/对照/.test(stepText[2]) || !/字段一致/.test(stepText[2])) fail(`demo.steps[2] 缺对照/字段一致说明：${stepText[2]}`);

  // 首次准备工具约 1–3 分钟（cold_start.typical_sec=120）
  const cold = demo.cold_start ?? {};
  if (cold.typical_sec !== 120) fail(`cold_start.typical_sec=${cold.typical_sec}（应 120 = 约 1–3 分钟）`);
  if (!/1[–-]3\s*分钟/.test(String(cold.message_zh ?? ""))) fail(`cold_start.message_zh 未写 1–3 分钟：${cold.message_zh}`);

  // 「你应该看到」的真实结果字段（zh/en 同一份结果）
  const zh = parseExpected(demo, "zh");
  const en = parseExpected(demo, "en");
  if (zh.length !== 3) fail(`demo.expected.zh 系列数=${zh.length}（应 3 个示例系列）`);
  assertSeriesShape(zh, "demo.expected.zh");
  if (JSON.stringify(zh) !== JSON.stringify(EXPECTED_SERIES)) fail(`demo.expected.zh 字段与回执不一致：${JSON.stringify(zh)}`);
  if (JSON.stringify(en) !== JSON.stringify(zh)) fail("demo.expected.en 与 demo.expected.zh 不一致（同一份真实结果）");
  if (demo.expected.source !== "fd-daas-mcp · alerts_list_series") fail(`demo.expected.source=${JSON.stringify(demo.expected.source)}`);
  if (demo.expected.as_of !== "2026-11-30") fail(`demo.expected.as_of=${JSON.stringify(demo.expected.as_of)}`);

  // 回执：channel_evidence.workspace verified_at=2026-11-30，310 个系列
  const wsEv = demo.channel_evidence?.workspace ?? {};
  if (wsEv.verified_at !== "2026-11-30") fail(`channel_evidence.workspace.verified_at=${JSON.stringify(wsEv.verified_at)}（应 2026-11-30）`);
  const wsText = String(wsEv.evidence ?? "");
  if (!/alerts_list_series/.test(wsText) || !/310/.test(wsText)) fail(`channel_evidence.workspace.evidence 缺 alerts_list_series/310 个系列：${wsText}`);

  // workspace face 同为登录链接，且预填同一现场请求
  const wsFace = (Array.isArray(e.faces) ? e.faces : []).find((f) => f?.kind === "workspace");
  if (!wsFace?.url) fail("faces 缺 workspace 入口（演示工作区面不在）");
  let faceUrl;
  try { faceUrl = new URL(wsFace.url); } catch { fail(`faces[workspace].url 不是合法 URL：${wsFace.url}`); }
  if (faceUrl.searchParams.get("prompt") !== DEMO_PROMPT) fail("faces[workspace] 登录链接预填 prompt 与 demo.prompt 不一致");

  // 取数通道在册：fd-daas-mcp（alerts_list_series 的工具面）
  let catalog;
  try { catalog = load("market-catalog.json"); } catch (err) { fail(`market-catalog.json 读不出：${err?.message ?? err}`); }
  const mcp = (catalog.mcpServers ?? []).find((s) => s?.name === "fd-daas-mcp");
  if (!mcp) fail("market-catalog 缺 fd-daas-mcp 条目（alerts_list_series 的工具面不在册）");
  const configUrl = String(mcp.configTemplate?.url ?? "");
  if (!/fd-daas-mcp\/mcp$/.test(configUrl)) fail(`fd-daas-mcp configTemplate.url=${configUrl}`);

  // 官网与壹座面两份副本必须同源（demo 载荷一致）
  let mirror;
  try { mirror = load("facet/web/public/domains.json"); } catch (err) { fail(`facet 副本读不出：${err?.message ?? err}`); }
  const mirrorEntry = (mirror.domains ?? []).find((d) => d?.id === "investment-research");
  if (!mirrorEntry) fail("facet 副本缺 investment-research 条目");
  if (JSON.stringify(mirrorEntry.demo) !== JSON.stringify(demo)) fail("facet 副本的 investment-research demo 与 web 副本不一致");

  return "workspace 登录链接预填现场请求；3 步 + cold_start=120s；回执 fd-daas-mcp · alerts_list_series（as_of 2026-11-30，310 个系列）";
}

// acc-inv-first-2：拿到结果后对照 demo.expected 逐字段核对 indicator、source、rows、latest；
// 三个示例系列四字段逐项一致才判通过，任一字段不一致即判未通（负例自证）。
function checkFieldParity() {
  const e = domainPayload();
  const demo = e.demo ?? {};
  const zh = parseExpected(demo, "zh");
  assertSeriesShape(EXPECTED_SERIES, "acceptance");

  // 1) 真实「你应该看到」结果（demo.expected.zh）逐字段对照回执值
  const actual = compareDemoFields(EXPECTED_SERIES, zh);
  if (!actual.ok) fail(`字段不一致：${actual.mismatches.join("；")}`);
  if (actual.checked !== 12) fail(`核对字段数=${actual.checked}（应 3 系列 × 4 字段 = 12）`);

  // 2) 负例自证：四个字段各自改一处、缺一个系列，必须红
  const negatives = [
    ["rows", 0, 8477],
    ["source", 1, "akshare"],
    ["latest", 2, "2026-11-07"],
    ["indicator", 0, "000001_xxx"],
  ];
  for (const [field, idx, value] of negatives) {
    const mutated = structuredClone(zh);
    mutated[idx][field] = value;
    const r = compareDemoFields(EXPECTED_SERIES, mutated);
    if (r.ok) fail(`负例未变红：${mutated[idx].indicator}.${field} 改成 ${JSON.stringify(value)} 仍判通过`);
  }
  const missing = compareDemoFields(EXPECTED_SERIES, zh.slice(0, 2));
  if (missing.ok) fail("负例未变红：少一个示例系列仍判通过");

  return `3 示例系列 × indicator/source/rows/latest = ${actual.checked} 项逐项一致；任一字段不一致即判未通（4 字段 + 缺系列负例自证）`;
}

const CHECKS = {
  [`${STORY}.acc-inv-first-1`]: checkFirstRun,
  [`${STORY}.acc-inv-first-2`]: checkFieldParity,
};

function runOne(key) {
  const check = CHECKS[key];
  if (!check) return { key, unknown: true };
  try {
    return { key, detail: check() };
  } catch (err) {
    return { key, error: err?.message ?? String(err) };
  }
}

if (all) {
  let failed = 0;
  for (const key of Object.keys(CHECKS)) {
    const r = runOne(key);
    if (r.error) { console.error(`FAIL ${r.key}: ${r.error}`); failed += 1; }
    else console.log(`pass ${r.key}: ${r.detail}`);
  }
  process.exit(failed ? 1 : 0);
}

const key = `${story}.${scenario}`;
if (!CHECKS[key]) {
  console.error(`FAIL ${key}: unknown story/scenario pair — 判据未定义（不是 pass）`);
  process.exit(2);
}
const result = runOne(key);
if (result.error) {
  console.error(`FAIL ${key}: ${result.error}`);
  process.exit(1);
}
console.log(`pass ${key}: ${result.detail}`);