#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; node --test counts a test-less file as failure, so the shard must not collect it (invoked by change acceptance.yaml)
// investment-research 故事场景判据（openspec: investment-research-story-evidence /
// investment-research-series-lookup-evidence）。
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
  console.error("usage: node scripts/test-investment-research-stories.mjs --story us-inv-demo-first-run --scenario acc-inv-first-1 | --story us-inv-series-lookup --scenario acc-inv-series-1 | --all");
  // unit shard 会按 test-*.mjs 命名收进套件并无参运行：那不是失败。
  process.exit(0);
}

const DEMO_PROMPT = "列出最近的投研数据系列，取其中三个说明指标、行数与最新日期。";
const SERIES_COUNT = 310;
const SERIES_AS_OF = "2026-11-30";
const SERIES_SOURCE = "fd-daas-mcp · alerts_list_series";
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

// acc-inv-series-1 的判据本体：domains.json 的 investment-research 条目 +
// market-catalog.json 的 fd-daas-mcp 在册声明，必须是「已登录 workspace（匿名不可达）+
// fd-daas-mcp Bearer token + alerts_list_series 返回 310 个 observations 系列
// （每个含 indicator、source、latest_date）+ 2026-11-30 双回执」的真实载荷形状。
function inspectSeriesLookup(entry, catalog) {
  const problems = [];
  const need = (cond, msg) => { if (!cond) problems.push(msg); };
  const dossier = entry?.dossier ?? {};
  const demo = entry?.demo ?? {};
  const ev = entry?.evidence ?? {};
  const ex = dossier.example_exchange ?? {};
  const wsEv = demo?.channel_evidence?.workspace ?? {};
  const includedMcp = Array.isArray(dossier?.included?.mcp) ? dossier.included.mcp : [];
  const mcp = (Array.isArray(catalog?.mcpServers) ? catalog.mcpServers : []).find((s) => s?.name === "fd-daas-mcp");

  // 前置 1：已登录 workspace（匿名不可达必须如实记录）
  need(ev.public_ok === false, `evidence.public_ok=${JSON.stringify(ev.public_ok)}（应 false：匿名不可达，需登录 workspace）`);
  need(ev.click_ok === false, `evidence.click_ok=${JSON.stringify(ev.click_ok)}（应 false：匿名不可点通）`);
  need(demo?.entry?.kind === "workspace", `demo.entry.kind=${JSON.stringify(demo?.entry?.kind)}（应 workspace 登录链接）`);
  let loginUrl = null;
  try { loginUrl = new URL(String(demo?.entry?.url ?? "")); } catch { loginUrl = null; }
  need(Boolean(loginUrl), `demo.entry.url 不是合法 URL：${demo?.entry?.url}`);
  if (loginUrl) {
    need(loginUrl.origin === "https://platform.finddatatech.cloud", `demo.entry.url 主机=${loginUrl.origin}（应 platform.finddatatech.cloud）`);
    need(loginUrl.pathname === "/login", `demo.entry.url 路径=${loginUrl.pathname}（应 /login）`);
    need(loginUrl.searchParams.get("domain") === "investment-research", `demo.entry.url domain=${loginUrl.searchParams.get("domain")}（应 investment-research）`);
    need(loginUrl.searchParams.get("prompt") === DEMO_PROMPT, `demo.entry.url 预填 prompt=${JSON.stringify(loginUrl.searchParams.get("prompt"))}（应现场请求）`);
  }
  need(Array.isArray(demo.channels) && demo.channels.includes("workspace"), "demo.channels 未声明 workspace 通道");

  // 前置 2：agent 已接 fd-daas-mcp（Bearer token 的 configTemplate + 领域登记）
  need(Boolean(mcp), "market-catalog 缺 fd-daas-mcp 条目（alerts_list_series 的工具面不在册）");
  const mcpUrl = String(mcp?.configTemplate?.url ?? "");
  need(/^https:\/\/mcp\.finddatatech\.cloud\/fd-daas-mcp\/mcp$/.test(mcpUrl), `fd-daas-mcp configTemplate.url=${JSON.stringify(mcpUrl)}（应 https://mcp.finddatatech.cloud/fd-daas-mcp/mcp）`);
  const auth = String(mcp?.configTemplate?.headers?.Authorization ?? mcp?.configTemplate?.headers?.authorization ?? "");
  need(/^Bearer\s+\S+$/.test(auth), `fd-daas-mcp configTemplate Authorization=${JSON.stringify(auth)}（应 Bearer <token>）`);
  need(includedMcp.includes("fd-daas-mcp"), `dossier.included.mcp=${JSON.stringify(includedMcp)}（应含 fd-daas-mcp）`);
  need(entry?.entry?.kind === "gateway_mcp", `entry.kind=${JSON.stringify(entry?.entry?.kind)}（应 gateway_mcp）`);
  need(String(entry?.entry?.url ?? "") === mcpUrl && Boolean(mcpUrl), `entry.url=${JSON.stringify(entry?.entry?.url)} 与 fd-daas-mcp configTemplate.url=${JSON.stringify(mcpUrl)} 不一致`);

  // 回执 1：channel_evidence.workspace verified_at=2026-11-30「alerts_list_series 返回 310 个系列」
  need(wsEv.verified_at === SERIES_AS_OF, `channel_evidence.workspace.verified_at=${JSON.stringify(wsEv.verified_at)}（应 ${SERIES_AS_OF}）`);
  const wsText = String(wsEv.evidence ?? "");
  need(wsText.includes("alerts_list_series"), `channel_evidence.workspace.evidence 缺 alerts_list_series：${wsText}`);
  need(new RegExp(`\\b${SERIES_COUNT}\\b`).test(wsText), `channel_evidence.workspace.evidence 缺 ${SERIES_COUNT} 个系列：${wsText}`);
  need(wsText.includes(SERIES_AS_OF), `channel_evidence.workspace.evidence 缺日期 ${SERIES_AS_OF}：${wsText}`);

  // 回执 2：example_exchange as_of=2026-11-30 + 同一现场请求 + 310 个 observations 系列
  need(ex.as_of === SERIES_AS_OF, `dossier.example_exchange.as_of=${JSON.stringify(ex.as_of)}（应 ${SERIES_AS_OF}）`);
  const exSource = String(ex.source ?? "");
  need(exSource.includes("fd-daas-mcp") && exSource.includes("alerts_list_series") && exSource.includes(SERIES_AS_OF), `example_exchange.source=${JSON.stringify(exSource)}（应含 fd-daas-mcp / alerts_list_series / ${SERIES_AS_OF}）`);
  const turns = Array.isArray(ex.turns) ? ex.turns : [];
  need(turns.length === 2, `example_exchange.turns 条数=${turns.length}（应 2：user + agent）`);
  const userTurn = turns.find((t) => t?.role === "user");
  const agentTurn = turns.find((t) => t?.role === "agent");
  need(userTurn?.zh === DEMO_PROMPT, `example_exchange user turn zh=${JSON.stringify(userTurn?.zh)}（应现场请求）`);
  const agentZh = String(agentTurn?.zh ?? "");
  const agentEn = String(agentTurn?.en ?? "");
  need(new RegExp(`\\b${SERIES_COUNT}\\s*个 observations 系列`).test(agentZh), `example_exchange agent turn zh 缺「${SERIES_COUNT} 个 observations 系列」：${agentZh}`);
  need(new RegExp(`\\b${SERIES_COUNT}\\s+observation series`).test(agentEn), `example_exchange agent turn en 缺「${SERIES_COUNT} observation series」：${agentEn}`);

  // 字段口径：每个系列含 indicator、source、latest_date（solves[0] 实测回执在档）
  const sol = Array.isArray(dossier.solves) ? dossier.solves[0] : null;
  const solveZh = String(sol?.evidence?.zh ?? "");
  const solveEn = String(sol?.evidence?.en ?? "");
  for (const field of ["indicator", "source", "latest_date"]) {
    need(solveZh.includes(field), `solves[0].evidence.zh 缺字段口径 ${field}：${solveZh}`);
    need(solveEn.includes(field), `solves[0].evidence.en 缺字段口径 ${field}：${solveEn}`);
  }
  need(solveZh.includes(String(SERIES_COUNT)) && solveZh.includes("alerts_list_series") && solveZh.includes(SERIES_AS_OF), `solves[0].evidence.zh 缺 ${SERIES_COUNT}/alerts_list_series/${SERIES_AS_OF} 回执锚：${solveZh}`);
  need(solveEn.includes(String(SERIES_COUNT)) && solveEn.includes("alerts_list_series") && solveEn.includes(SERIES_AS_OF), `solves[0].evidence.en 缺 ${SERIES_COUNT}/alerts_list_series/${SERIES_AS_OF} 回执锚：${solveEn}`);

  return { ok: problems.length === 0, problems };
}

// acc-inv-series-1：登录 workspace 已就绪 + fd-daas-mcp 已接（Bearer token）→ 调 alerts_list_series
// → 返回 310 个 observations 系列（每个含 indicator、source、latest_date），回执=workspace + example_exchange。
function checkSeriesLookup() {
  const e = domainPayload();
  let catalog;
  try { catalog = load("market-catalog.json"); } catch (err) { fail(`market-catalog.json 读不出：${err?.message ?? err}`); }

  const actual = inspectSeriesLookup(e, catalog);
  if (!actual.ok) fail(`系列清单回执不合格：${actual.problems.join("；")}`);

  // 官网与壹座面两份副本必须同源（example_exchange 与 workspace 回执一致）
  let mirror;
  try { mirror = load("facet/web/public/domains.json"); } catch (err) { fail(`facet 副本读不出：${err?.message ?? err}`); }
  const mirrorEntry = (mirror.domains ?? []).find((d) => d?.id === "investment-research");
  if (!mirrorEntry) fail("facet 副本缺 investment-research 条目");
  if (JSON.stringify(mirrorEntry.dossier?.example_exchange) !== JSON.stringify(e.dossier?.example_exchange)) fail("facet 副本 example_exchange 与 web 副本不一致");
  if (JSON.stringify(mirrorEntry.demo?.channel_evidence) !== JSON.stringify(e.demo?.channel_evidence)) fail("facet 副本 channel_evidence 与 web 副本不一致");
  if (JSON.stringify(mirrorEntry.dossier?.solves?.[0]) !== JSON.stringify(e.dossier?.solves?.[0])) fail("facet 副本 solves[0] 与 web 副本不一致");

  // 负例自证：前置缺失 / 回执漂移 / 字段口径缺失，任一都必须判未通
  const negatives = [
    ["匿名可达前置被改写", (d) => { d.evidence.public_ok = true; }],
    ["演示入口不是 workspace 登录链接", (d) => { d.demo.entry.kind = "product"; }],
    ["fd-daas-mcp 缺 Bearer 模板", (d, c) => { c.mcpServers.find((s) => s.name === "fd-daas-mcp").configTemplate.headers.Authorization = ""; }],
    ["workspace 回执系列数不是 310", (d) => { d.demo.channel_evidence.workspace.evidence = "workspace: fd-daas-mcp alerts_list_series 返回 309 个系列（2026-11-30）"; }],
    ["example_exchange 系列数不是 310", (d) => { const t = d.dossier.example_exchange.turns.find((x) => x.role === "agent"); t.zh = t.zh.replace("310", "309"); t.en = t.en.replace("310", "309"); }],
    ["example_exchange as_of 漂移", (d) => { d.dossier.example_exchange.as_of = "2026-12-01"; }],
    ["字段口径缺 latest_date", (d) => { d.dossier.solves[0].evidence.zh = "fd-daas-mcp alerts_list_series 返回 310 个系列（2026-11-30 实测）"; }],
  ];
  for (const [label, mutate] of negatives) {
    const mutatedEntry = structuredClone(e);
    const mutatedCatalog = structuredClone(catalog);
    mutate(mutatedEntry, mutatedCatalog);
    if (inspectSeriesLookup(mutatedEntry, mutatedCatalog).ok) fail(`负例未变红：${label} 仍判通过`);
  }

  return `已登录 workspace 前置（public_ok/click_ok=false）+ fd-daas-mcp Bearer configTemplate + alerts_list_series ${SERIES_COUNT} 个 observations 系列（${SERIES_AS_OF}，indicator/source/latest_date 字段口径）；${negatives.length} 负例自证`;
}

// acc-inv-series-2 的判据本体：三个系列的行数与最新日期必须与 demo.expected 逐项一致，
// 且与 example_exchange 的 agent 回执文本（zh/en）逐条对得上。
function inspectSeriesRows(rows, exTurns) {
  const cmp = compareDemoFields(EXPECTED_SERIES, rows);
  const problems = [...cmp.mismatches];
  const agentTurn = Array.isArray(exTurns) ? exTurns.find((t) => t?.role === "agent") : null;
  const agentZh = String(agentTurn?.zh ?? "");
  const agentEn = String(agentTurn?.en ?? "");
  for (const exp of EXPECTED_SERIES) {
    const zhNeedle = `${exp.indicator} ${exp.rows} 行（${exp.latest}）`;
    const enNeedle = `${exp.indicator} ${exp.rows} rows (${exp.latest})`;
    if (!agentZh.includes(zhNeedle)) problems.push(`example_exchange agent zh 缺「${zhNeedle}」`);
    if (!agentEn.includes(enNeedle)) problems.push(`example_exchange agent en 缺「${enNeedle}」`);
  }
  return { ok: problems.length === 0, checked: cmp.checked, problems };
}

// acc-inv-series-2：取 000001_close / 000001_ma10 / 000300_close 三个系列核对行数与最新日期，
// 字段与 demo.expected 一致（source=fd-daas-mcp · alerts_list_series，as_of=2026-11-30）。
function checkSeriesFieldParity() {
  const e = domainPayload();
  const demo = e.demo ?? {};
  const zh = parseExpected(demo, "zh");
  const en = parseExpected(demo, "en");
  assertSeriesShape(EXPECTED_SERIES, "acceptance");
  assertSeriesShape(zh, "demo.expected.zh");
  if (JSON.stringify(zh) !== JSON.stringify(EXPECTED_SERIES)) fail(`demo.expected.zh 字段与回执不一致：${JSON.stringify(zh)}`);
  if (JSON.stringify(en) !== JSON.stringify(zh)) fail("demo.expected.en 与 demo.expected.zh 不一致（同一份真实结果）");
  if (demo.expected?.source !== SERIES_SOURCE) fail(`demo.expected.source=${JSON.stringify(demo.expected?.source)}（应 ${SERIES_SOURCE}）`);
  if (demo.expected?.as_of !== SERIES_AS_OF) fail(`demo.expected.as_of=${JSON.stringify(demo.expected?.as_of)}（应 ${SERIES_AS_OF}）`);

  const exTurns = e.dossier?.example_exchange?.turns;
  const actual = inspectSeriesRows(zh, exTurns);
  if (!actual.ok) fail(`三系列行数与最新日期核对未通过：${actual.problems.join("；")}`);
  if (actual.checked !== 12) fail(`核对字段数=${actual.checked}（应 3 系列 × 4 字段 = 12）`);

  // 负例自证：任一行数/最新日期/来源/指标改一处、缺一个系列，必须判未通
  const negatives = [
    ["000001_close 行数改错", (rows) => { rows[0].rows = 8477; }],
    ["000001_ma10 最新日期改错", (rows) => { rows[1].latest = "2026-11-07"; }],
    ["000300_close 来源改错", (rows) => { rows[2].source = "akshare"; }],
    ["000001_close 指标改错", (rows) => { rows[0].indicator = "000001_xxx"; }],
    ["缺 000300_close 系列", (rows) => { rows.splice(2, 1); }],
  ];
  for (const [label, mutate] of negatives) {
    const mutated = structuredClone(zh);
    mutate(mutated);
    if (inspectSeriesRows(mutated, exTurns).ok) fail(`负例未变红：${label} 仍判通过`);
  }
  // 回执交叉负例：example_exchange 里的行数改写也必须判未通
  const mutatedTurns = structuredClone(exTurns);
  const agentTurn = mutatedTurns.find((t) => t?.role === "agent");
  agentTurn.zh = agentTurn.zh.replace("8476 行（2026-11-18）", "8477 行（2026-11-18）");
  if (inspectSeriesRows(zh, mutatedTurns).ok) fail("负例未变红：example_exchange agent zh 行数改写后仍判通过");

  return `000001_close 8476 行（2026-11-18）、000001_ma10 8459 行（2026-11-06）、000300_close 5304 行（2026-11-06）与 demo.expected 逐字段一致（${actual.checked} 项），并与 example_exchange 回执文本互证；${negatives.length} 负例 + 回执改写负例自证`;
}

const CHECKS = {
  "us-inv-demo-first-run.acc-inv-first-1": checkFirstRun,
  "us-inv-demo-first-run.acc-inv-first-2": checkFieldParity,
  "us-inv-series-lookup.acc-inv-series-1": checkSeriesLookup,
  "us-inv-series-lookup.acc-inv-series-2": checkSeriesFieldParity,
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