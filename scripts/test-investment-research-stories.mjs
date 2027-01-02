#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; node --test counts a test-less file as failure, so the shard must not collect it (invoked by change acceptance.yaml)
// investment-research 故事场景判据（openspec: investment-research-story-evidence /
// investment-research-series-lookup-evidence / investment-research-agent-wiring-evidence）。
// 证据源：web/public/domains.json 与 facet 同源副本的 investment-research 条目 +
// market-catalog.json 的 fd-daas-mcp 在册声明 + agent 直连 MCP 的带日期回执
// （openspec/changes/archive/2026-12-28-investment-research-agent-wiring-evidence/receipts/，
//   判据脚本同时兼容归档前的 active 路径）；判据是
// 真实载荷的结构断言与真实接线函数（buildWorkMcpPlan），不是散文。
// 退出码：0=pass｜1=fail（具名）｜2=用法/读不出
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWorkMcpPlan, summarizeWorkMcpPlan } from "../facet/cli/work-mcp.mjs";
import { AlertHistoryArchive, DAY_MS, INCOMPLETE_LABEL } from "../lib/investment-alert-backtest.js";
import { createAlertDeliveryLog } from "../lib/alert-delivery-log.js";
import { configureChannelRuntime } from "../lib/notification-channels/index.js";
import { registerInvestmentAlertBacktestRoutes } from "../server/routes/investment-alert-backtest.js";
import { registerInvestmentAlertDeliveryLogRoutes } from "../server/routes/investment-alert-delivery-log.js";
import {
  ALERT_EVENT as ALERT_SUBSCRIBE_EVENT,
  SCHEMA as ALERT_SUBSCRIBE_SCHEMA,
  createAlertSubscriptionService,
} from "../lib/investment-alert-subscribe.js";
import { registerInvestmentAlertSubscribeRoutes } from "../server/routes/investment-alert-subscribe.js";
import {
  MISSING_LABEL as CALIBER_DIFF_MISSING_LABEL,
  SCHEMA as CALIBER_DIFF_SCHEMA,
  createCaliberDiffService,
} from "../lib/investment-caliber-diff.js";
import { registerInvestmentCaliberDiffRoutes } from "../server/routes/investment-caliber-diff.js";

import {
  SCHEMA as DASHBOARD_CALIBER_SCHEMA,
  createDashboardCaliberService,
} from "../lib/investment-dashboard-caliber.js";
import { registerInvestmentDashboardCaliberRoutes } from "../server/routes/investment-dashboard-caliber.js";
import {
  DENIAL_SCHEMA as READONLY_DENIAL_SCHEMA,
  SCHEMA as READONLY_GUARD_SCHEMA,
  WRITE_REQUIRES_AUTHORIZATION,
  WRITE_REQUIRES_AUTHORIZATION_MESSAGE as READONLY_DENIAL_MESSAGE,
  createReadOnlyGuard,
} from "../lib/investment-readonly-guard.js";
import { createReadonlySubscriptionService } from "../lib/investment-readonly-subscriptions.js";
import { registerInvestmentReadonlyGuardRoutes } from "../server/routes/investment-readonly-guard.js";
import {
  SCHEMA as SERIES_REGISTRY_SCHEMA,
  STALE_LABEL as SERIES_REGISTRY_STALE_LABEL,
  createSeriesRegistryService,
} from "../lib/investment-series-registry.js";
import { registerInvestmentSeriesRegistryRoutes } from "../server/routes/investment-series-registry.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-investment-research-stories.mjs --story <storyId> --scenario <scenarioId> | --all");
  // unit shard 会按 test-*.mjs 命名收进套件并无参运行：那不是失败。
  process.exit(0);
}

const DEMO_PROMPT = "列出最近的投研数据系列，取其中三个说明指标、行数与最新日期。";
const SERIES_COUNT = 310;
const SERIES_AS_OF = "2026-11-30";
const SERIES_SOURCE = "fd-daas-mcp · alerts_list_series";
const AGENT_STORY = "us-inv-agent-wiring";
const DAAS_ENDPOINT = "https://mcp.finddatatech.cloud/fd-daas-mcp/mcp";
const AGENT_RECEIPT_REL = "receipts/agent-direct-alerts-list-series-2026-12-27.json";
const AGENT_RECEIPT_FILE = (() => {
  const active = `openspec/changes/investment-research-agent-wiring-evidence/${AGENT_RECEIPT_REL}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-investment-research-agent-wiring-evidence"));
    if (dir) return `openspec/changes/archive/${dir}/${AGENT_RECEIPT_REL}`;
  } catch { /* archive dir not present yet */ }
  return active;
})();
const AGENT_RECEIPT_DATE = "2026-12-27";
const ALERT_SUB_STORY = "us-inv-alert-subscribe";
const ALERT_SUB_RECEIPT_REL = "receipts/alert-subscribe-2026-12-29.json";
const ALERT_SUB_RECEIPT_FILE = (() => {
  const active = `openspec/changes/investment-research-alert-subscribe/${ALERT_SUB_RECEIPT_REL}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-investment-research-alert-subscribe"));
    if (dir) return `openspec/changes/archive/${dir}/${ALERT_SUB_RECEIPT_REL}`;
  } catch { /* archive dir not present yet */ }
  return active;
})();
const ALERT_SUB_RECEIPT_DATE = "2026-12-29";
const DASHBOARD_STORY = "us-inv-dashboard-caliber";
const DASHBOARD_RECEIPT_REL = "receipts/dashboard-caliber-2026-12-29.json";
const DASHBOARD_RECEIPT_FILE = (() => {
  const active = `openspec/changes/investment-research-dashboard-caliber/${DASHBOARD_RECEIPT_REL}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-investment-research-dashboard-caliber"));
    if (dir) return `openspec/changes/archive/${dir}/${DASHBOARD_RECEIPT_REL}`;
  } catch { /* archive dir not present yet */ }
  return active;
})();
const DASHBOARD_RECEIPT_DATE = "2026-12-29";
const READONLY_GUARD_STORY = "us-inv-readonly-write-guard";
const READONLY_GUARD_RECEIPT_REL = "receipts/readonly-write-guard-2026-12-29.json";
const READONLY_GUARD_RECEIPT_FILE = (() => {
  const active = `openspec/changes/investment-research-readonly-write-guard/${READONLY_GUARD_RECEIPT_REL}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-investment-research-readonly-write-guard"));
    if (dir) return `openspec/changes/archive/${dir}/${READONLY_GUARD_RECEIPT_REL}`;
  } catch { /* archive dir not present yet */ }
  return active;
})();
const READONLY_GUARD_RECEIPT_DATE = "2026-12-29";
const ALERT_BACKTEST_STORY = "us-inv-alert-backtest";
const ALERT_BACKTEST_RECEIPT_REL = "receipts/alert-backtest-2026-12-29.json";
const ALERT_BACKTEST_RECEIPT_FILE = (() => {
  const active = `openspec/changes/investment-research-alert-backtest-evidence/${ALERT_BACKTEST_RECEIPT_REL}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-investment-research-alert-backtest-evidence"));
    if (dir) return `openspec/changes/archive/${dir}/${ALERT_BACKTEST_RECEIPT_REL}`;
  } catch { /* archive dir not present yet */ }
  return active;
})();
const ALERT_BACKTEST_RECEIPT_DATE = "2026-12-29";
const ALERT_DELIVERY_STORY = "us-inv-alert-delivery-log";
const ALERT_DELIVERY_RECEIPT_REL = "receipts/alert-delivery-log-2026-12-29.json";
const ALERT_DELIVERY_RECEIPT_FILE = (() => {
  const active = `openspec/changes/investment-research-alert-delivery-log-evidence/${ALERT_DELIVERY_RECEIPT_REL}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-investment-research-alert-delivery-log-evidence"));
    if (dir) return `openspec/changes/archive/${dir}/${ALERT_DELIVERY_RECEIPT_REL}`;
  } catch { /* archive dir not present yet */ }
  return active;
})();
const ALERT_DELIVERY_RECEIPT_DATE = "2026-12-29";
const ALERT_DELIVERY_UNREACHABLE_RE = /network_error|fetch failed|ECONNREFUSED/i;
const AGENT_CAPABILITY_SET = {
  schema: "capability-set/1",
  selected: [
    {
      id: "pack:柏讯 · 投研三镜头:mcp.fd-daas-mcp",
      kind: "mcp",
      pack: "柏讯 · 投研三镜头",
      ref: "fd-daas-mcp",
      summary: "fd-daas-mcp",
    },
  ],
};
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

// ── us-inv-agent-wiring：把数据系列以 Bearer token 接进自己的 agent ──────────

function daasCatalogEntry() {
  let catalog;
  try { catalog = load("market-catalog.json"); } catch (err) { fail(`market-catalog.json 读不出：${err?.message ?? err}`); }
  const mcp = (catalog.mcpServers ?? []).find((s) => s?.name === "fd-daas-mcp");
  if (!mcp) fail("market-catalog 缺 fd-daas-mcp 条目（agent 接线对象不在册）");
  return mcp;
}

function loadAgentReceipt() {
  let receipt;
  try { receipt = load(AGENT_RECEIPT_FILE); } catch (err) { fail(`${AGENT_RECEIPT_FILE} 读不出：${err?.message ?? err}`); }
  if (receipt?.schema !== "agent-mcp-receipt/1") fail(`receipt.schema=${JSON.stringify(receipt?.schema)}（应 agent-mcp-receipt/1）`);
  if (receipt.story !== AGENT_STORY) fail(`receipt.story=${JSON.stringify(receipt.story)}（应 ${AGENT_STORY}）`);
  if (receipt.receipt_date !== AGENT_RECEIPT_DATE) fail(`receipt.receipt_date=${JSON.stringify(receipt.receipt_date)}（应 ${AGENT_RECEIPT_DATE}，带日期回执）`);
  if (!Number.isFinite(Date.parse(String(receipt.captured_at ?? "")))) fail(`receipt.captured_at 不是合法时间：${JSON.stringify(receipt.captured_at)}`);
  return receipt;
}

// 与 us-inv-series-lookup 同口径：observations 系列逐条带 indicator / source / latest_date / row_count。
// 2026-11-30 回执是 310 个 observations 系列；2026-12-27 实测已增长到 320，故判 ≥310（同口径而非冻结计数）。
function assertObservationCaliber(series, where) {
  if (!Array.isArray(series) || series.length === 0) fail(`${where} 不是非空系列数组`);
  const observations = series.filter((s) => s?.table === "observations");
  if (observations.length < 310) fail(`${where} observations 系列数=${observations.length}（应 ≥ 310，us-inv-series-lookup 同口径）`);
  for (const [i, row] of observations.entries()) {
    if (typeof row.indicator !== "string" || !row.indicator) fail(`${where} observations[${i}].indicator 缺失`);
    if (typeof row.source !== "string" || !row.source) fail(`${where} observations[${i}].source 缺失`);
    if (!Number.isInteger(row.row_count) || row.row_count <= 0) fail(`${where} observations[${i}].row_count 不是正整数`);
    if (typeof row.latest_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.latest_date)) fail(`${where} observations[${i}].latest_date=${JSON.stringify(row.latest_date)}（应 YYYY-MM-DD）`);
  }
  return observations;
}

// 与 us-inv-series-lookup 同口径：三示例系列（indicator/source/rows/latest）在回执里逐项一致。
function compareDemoAgainstSeries(series, where) {
  let matched = 0;
  for (const exp of EXPECTED_SERIES) {
    const row = series.find((s) => s?.indicator === exp.indicator && s?.source === exp.source);
    if (!row) fail(`${where} 缺示例系列 ${exp.indicator}/${exp.source}（与 us-inv-series-lookup 不同口径）`);
    if (row.row_count !== exp.rows) fail(`${where} ${exp.indicator}.row_count=${row.row_count}（应 ${exp.rows}）`);
    if (row.latest_date !== exp.latest) fail(`${where} ${exp.indicator}.latest_date=${row.latest_date}（应 ${exp.latest}）`);
    matched += 1;
  }
  return matched;
}

// acc-inv-wire-1 的判据本体：fd-daas-mcp 在册 + configTemplate Bearer 模板 +
// agent 直连 MCP 的带日期回执字段齐全且与 demo.expected 同口径。返回 problems
// 供负例自证（任一结构缺失都必须判未通）。
function inspectAgentWiringPayload(receipt, mcp, demoExpected) {
  const problems = [];
  const need = (cond, msg) => { if (!cond) problems.push(msg); };
  const tpl = mcp?.configTemplate ?? {};
  need(tpl.url === DAAS_ENDPOINT, `fd-daas-mcp configTemplate.url=${JSON.stringify(tpl.url)}（应 ${DAAS_ENDPOINT}）`);
  need(tpl.headers?.Authorization === "Bearer <your_token>", `fd-daas-mcp configTemplate.headers.Authorization=${JSON.stringify(tpl.headers?.Authorization)}（应 Bearer <your_token> 模板）`);
  need(receipt?.endpoint === tpl.url, `receipt.endpoint=${receipt?.endpoint}（应 configTemplate.url）`);

  const wiring = receipt?.wiring ?? {};
  need(wiring.source === "market-catalog" && wiring.catalog_entry === "fd-daas-mcp", `receipt.wiring.source/catalog_entry=${wiring.source}/${wiring.catalog_entry}`);
  need(wiring.config_template_url === tpl.url && wiring.auth_template === "Bearer <your_token>" && wiring.placeholder_replaced === true, "receipt.wiring 未记录 configTemplate url / Bearer token 模板替换");
  need(wiring.transport === "http", `receipt.wiring.transport=${JSON.stringify(wiring.transport)}（应是直连 http 行）`);
  const server = receipt?.server ?? {};
  need(/fd-daas-mcp/.test(String(server.name ?? "")), `receipt.server.name=${JSON.stringify(server.name)}（不含 fd-daas-mcp）`);
  need(Number.isInteger(server.initialized_notification_status) && server.initialized_notification_status >= 200 && server.initialized_notification_status < 300, `receipt.server.initialized_notification_status=${server.initialized_notification_status}`);
  need(receipt?.tool?.name === "alerts_list_series", `receipt.tool.name=${JSON.stringify(receipt?.tool?.name)}（应 alerts_list_series）`);
  need(receipt?.tool?.readOnlyHint === true, "receipt.tool.readOnlyHint 不是 true（alerts_list_series 应只读）");
  const schemaProps = receipt?.tool?.inputSchema?.properties;
  need(Boolean(schemaProps) && typeof schemaProps === "object" && Object.keys(schemaProps).length === 0, "receipt.tool.inputSchema 不是无参调用（alerts_list_series 应无必填参数）");

  const calls = Array.isArray(receipt?.calls) ? receipt.calls : [];
  need(calls.length >= 2, `receipt.calls 条数=${calls.length}（应至少 2 次连续调用）`);
  for (const [i, call] of calls.slice(0, 2).entries()) {
    need(call?.isError !== true, `receipt.calls[${i}].isError=true`);
    try { assertObservationCaliber(call?.series, `receipt.calls[${i}]`); } catch (err) { problems.push(err.message); }
    try { compareDemoAgainstSeries(Array.isArray(call?.series) ? call.series : [], `receipt.calls[${i}]`); } catch (err) { problems.push(err.message); }
    need(call?.series_count === (Array.isArray(call?.series) ? call.series.length : -1), `receipt.calls[${i}].series_count=${call?.series_count} 与 series 长度不一致`);
  }

  // 与 us-inv-series-lookup 的 demo.expected 同一份口径（示例系列逐字段 == domains.json 的记录）
  if (Array.isArray(calls[0]?.series)) {
    const observations = calls[0].series
      .filter((s) => s?.table === "observations" && typeof s?.indicator === "string")
      .map((s) => ({ indicator: s.indicator, source: s.source, rows: s.row_count, latest: s.latest_date }));
    const parity = compareDemoFields(demoExpected, observations);
    need(parity.ok, `agent 直连回执与 demo.expected 不同口径：${parity.mismatches.join("；")}`);
  }
  return { ok: problems.length === 0, problems };
}

// acc-inv-wire-1：fd-daas-mcp 在册（configTemplate 提供 Bearer token 模板）→ agent 接线函数
// 把选中的 fd-daas-mcp 能力解析成 ACP mcpServers 行（market-catalog configTemplate.url +
// 注入 Bearer key、绝不拷贝占位符）→ agent 直连 MCP 调 alerts_list_series 的带日期回执
// 字段齐全且与 us-inv-series-lookup 同口径。
function checkAgentWiring() {
  const mcp = daasCatalogEntry();
  const e = domainPayload();
  const demoExpected = parseExpected(e.demo ?? {}, "zh");
  const receipt = loadAgentReceipt();
  const actual = inspectAgentWiringPayload(receipt, mcp, demoExpected);
  if (!actual.ok) fail(`agent 直连接线回执不合格：${actual.problems.join("；")}`);

  // 真实接线：选中 fd-daas-mcp 能力 → ACP mcpServers 行（不碰本机 mcp.json/凭证，key 用探针值）
  const probeKey = "wgk-probe-not-a-real-key";
  const plan = buildWorkMcpPlan({
    capabilitySet: AGENT_CAPABILITY_SET,
    packsDir: null,
    harness: "claude",
    env: {},
    cwd: ROOT,
    key: probeKey,
    operatorConfig: { exists: false, servers: {} },
    catalogFile: path.join(ROOT, "market-catalog.json"),
  });
  if (plan.mode !== "http") fail(`agent 接线 plan.mode=${JSON.stringify(plan.mode)}（应 http，reason=${plan.reason}）`);
  if (plan.declared !== 1 || plan.resolved?.length !== 1 || plan.skipped?.length !== 0) fail("agent 接线 declared/resolved/skipped 不一致");
  const resolved = plan.resolved[0];
  if (resolved.ref !== "fd-daas-mcp" || resolved.source !== "market-catalog" || resolved.transport !== "http") fail(`agent 接线 resolved=${JSON.stringify(resolved)}`);
  if (plan.keyUsed !== true) fail("agent 接线 plan.keyUsed 不是 true（Bearer key 未注入）");
  const row = plan.rows?.[0];
  if (!row || row.type !== "http") fail("agent 接线未产出 http mcpServers 行");
  if (row.url !== mcp.configTemplate.url) fail(`agent 接线 row.url=${row.url}（应取 configTemplate.url）`);
  const auth = (row.headers ?? []).find((h) => String(h?.name ?? "").toLowerCase() === "authorization");
  if (auth?.value !== `Bearer ${probeKey}`) fail(`agent 接线 Authorization=${JSON.stringify(auth?.value)}（应 Bearer <注入的 key>）`);
  if (JSON.stringify(plan.rows).includes("<your_token>")) fail("agent 接线行把占位符 <your_token> 原样拷上了线");
  const summary = summarizeWorkMcpPlan(plan);
  if (!summary || JSON.stringify(summary).includes(probeKey)) fail("plan 摘要泄漏了 key（应只报 keyUsed）");

  // doubao（stdio-only）走同一行映射：桥参数带同一 url 与 Authorization
  const stdioPlan = buildWorkMcpPlan({
    capabilitySet: AGENT_CAPABILITY_SET,
    packsDir: null,
    harness: "doubao",
    env: {},
    cwd: ROOT,
    key: probeKey,
    operatorConfig: { exists: false, servers: {} },
    catalogFile: path.join(ROOT, "market-catalog.json"),
  });
  if (stdioPlan.mode !== "stdio") fail(`doubao 接线 plan.mode=${JSON.stringify(stdioPlan.mode)}（应 stdio 桥）`);
  const stdioRow = stdioPlan.rows?.[0];
  const args = Array.isArray(stdioRow?.args) ? stdioRow.args : [];
  const urlIdx = args.indexOf("--url");
  const headerIdx = args.indexOf("--header");
  if (stdioRow?.type !== "stdio" || args[urlIdx + 1] !== mcp.configTemplate.url) fail("doubao stdio 桥未带 configTemplate.url");
  if (args[headerIdx + 1] !== `Authorization: Bearer ${probeKey}`) fail(`doubao stdio 桥 Authorization 参数=${JSON.stringify(args[headerIdx + 1])}`);
  if (JSON.stringify(args).includes("<your_token>")) fail("doubao stdio 桥把占位符 <your_token> 原样拷上了线");

  // 负例自证：回执/配置任一结构漂移都必须判未通
  const negatives = [
    ["receipt.endpoint 漂移", (r) => { r.endpoint = "https://mcp.finddatatech.cloud/other/mcp"; }],
    ["placeholder_replaced=false", (r) => { r.wiring.placeholder_replaced = false; }],
    ["observations 缺 latest_date", (r) => { const s = r.calls[0].series.find((x) => x.table === "observations" && x.indicator); delete s.latest_date; }],
    ["示例系列行数改错", (r) => { r.calls[0].series.find((x) => x.indicator === "000001_close").row_count = 1; }],
    ["缺第二次调用", (r) => { r.calls = r.calls.slice(0, 1); }],
    ["tool 不是 alerts_list_series", (r) => { r.tool.name = "alerts_subscribe"; }],
  ];
  for (const [label, mutate] of negatives) {
    const mutated = structuredClone(receipt);
    mutate(mutated);
    if (inspectAgentWiringPayload(mutated, mcp, demoExpected).ok) fail(`负例未变红：${label} 仍判通过`);
  }

  const calls = receipt.calls;
  const obs1 = calls[0].series.filter((s) => s?.table === "observations");
  const matched = EXPECTED_SERIES.length;
  return `agent 接线 fd-daas-mcp（market-catalog configTemplate.url + Bearer，claude http / doubao stdio 桥均无占位符）→ ${AGENT_RECEIPT_DATE} 直连 MCP 回执：${calls[0].series_count} 个系列（observations ${obs1.length} 个，indicator/source/latest_date/row_count 齐全），${matched} 个示例系列与 us-inv-series-lookup 同口径；${negatives.length} 负例自证`;
}

function seriesKey(s) {
  return [s?.table ?? "", s?.source ?? "", s?.function_name ?? "", s?.indicator ?? ""].join("|");
}

// acc-inv-wire-2 的判据本体：同一系列连续两次调用，第二次的 latest_date 不得早于第一次
// （单调不回退：允许相等或前进，不允许回退、丢失日期或整条系列消失）。
function compareLatestDateMonotonic(prevSeries, nextSeries) {
  const prev = Array.isArray(prevSeries) ? prevSeries : [];
  const next = new Map((Array.isArray(nextSeries) ? nextSeries : []).map((s) => [seriesKey(s), s]));
  const out = { ok: true, compared: 0, regressions: [], missing: [] };
  for (const a of prev) {
    const key = seriesKey(a);
    const b = next.get(key);
    if (!b) { out.missing.push(key); out.ok = false; continue; }
    const da = a?.latest_date ?? null;
    const db = b?.latest_date ?? null;
    if (da === null && db === null) continue;
    if (da !== null && db === null) { out.regressions.push(`${key}: ${da} → null`); out.ok = false; continue; }
    if (da === null) continue; // 原先无日期、现在有日期 = 前进
    out.compared += 1;
    if (db < da) { out.regressions.push(`${key}: ${da} → ${db}`); out.ok = false; }
  }
  return out;
}

// acc-inv-wire-2：agent 直连 fd-daas-mcp 后对同一系列（alerts_list_series）连续两次调用，
// 两次返回的 latest_date 逐系列单调不回退；负例自证回退/丢日期/缺系列都会判红。
function checkRepeatedCallMonotonic() {
  const receipt = loadAgentReceipt();
  const calls = Array.isArray(receipt.calls) ? receipt.calls : [];
  if (calls.length < 2) fail(`receipt.calls 条数=${calls.length}（应 2 次连续调用）`);
  const [first, second] = calls;
  if (first.id !== "call-1" || second.id !== "call-2") fail(`连续调用 id=${first.id}/${second.id}（应 call-1/call-2）`);
  const t1 = Date.parse(String(first.at ?? ""));
  const t2 = Date.parse(String(second.at ?? ""));
  if (!Number.isFinite(t1) || !Number.isFinite(t2) || !(t2 > t1)) fail(`两次调用时间不递增：${first.at} → ${second.at}`);
  if (first.isError === true || second.isError === true) fail("receipt.calls 有 isError=true 的调用");
  if (!Array.isArray(first.series) || !Array.isArray(second.series)) fail("receipt.calls 缺 series 数组");
  if (second.series.length < first.series.length) fail(`第二次系列数=${second.series.length} 少于第一次=${first.series.length}`);
  assertObservationCaliber(first.series, "receipt.calls[0]");
  assertObservationCaliber(second.series, "receipt.calls[1]");

  const r = compareLatestDateMonotonic(first.series, second.series);
  if (!r.ok) fail(`latest_date 回退：${[...r.regressions, ...r.missing.map((k) => `${k}: 第二次缺该系列`)].slice(0, 5).join("；")}`);
  if (r.compared < 310) fail(`逐系列比对 latest_date 数=${r.compared}（应 ≥ 310 个 observations 系列）`);

  // 示例三系列在两次调用里 latest_date 相同（不前进也不回退，系列没换口径）
  for (const exp of EXPECTED_SERIES) {
    const a = first.series.find((s) => s?.indicator === exp.indicator && s?.source === exp.source);
    const b = second.series.find((s) => s?.indicator === exp.indicator && s?.source === exp.source);
    if (!a || !b) fail(`两次调用缺示例系列 ${exp.indicator}/${exp.source}`);
    if (a.latest_date !== exp.latest || b.latest_date !== exp.latest) fail(`${exp.indicator}.latest_date 两次=${a.latest_date}/${b.latest_date}（应 ${exp.latest}）`);
  }

  // 负例自证：把第二次某一系列 latest_date 改早 / 丢日期 / 删系列，判据必须红
  const dated = second.series.find((s) => typeof s?.latest_date === "string" && s.latest_date > "2000-01-01");
  if (!dated) fail("负例构造失败：第二次没有带日期的系列");
  const earlier = new Date(`${dated.latest_date}T00:00:00Z`);
  earlier.setUTCDate(earlier.getUTCDate() - 1);
  const earlierStr = earlier.toISOString().slice(0, 10);
  const regressed = structuredClone(second.series);
  regressed.find((s) => seriesKey(s) === seriesKey(dated)).latest_date = earlierStr;
  if (compareLatestDateMonotonic(first.series, regressed).ok) fail(`负例未变红：${seriesKey(dated)}.latest_date 改早成 ${earlierStr} 仍判通过`);

  const lostDate = structuredClone(second.series);
  delete lostDate.find((s) => seriesKey(s) === seriesKey(dated)).latest_date;
  if (compareLatestDateMonotonic(first.series, lostDate).ok) fail("负例未变红：latest_date 丢失仍判通过");

  const missingSeries = second.series.filter((s) => seriesKey(s) !== seriesKey(dated));
  if (compareLatestDateMonotonic(first.series, missingSeries).ok) fail("负例未变红：第二次缺一个系列仍判通过");

  return `两次连续调用（${first.at} → ${second.at}）series_count=${first.series.length}/${second.series.length}；${r.compared} 个带日期系列 latest_date 逐系列不回退（回退 0、丢失 0、缺系列 0）；日期回退/丢日期/缺系列负例均判红`;
}

// ── us-inv-alert-backtest 场景 ──────────────────────────────────────────────
// 固定历史 fixture：2026-01-01..2026-01-10 日观测 10,11,12,15,13,9,12,16,18,11；
// 规则 gt 13 → 触发 3 次：01-04(15)、01-08(16)、01-09(18)。
const BT_INDICATOR = "000001_close";
const BT_SOURCE = "astock";
const BT_START = Date.UTC(2026, 0, 1);
const BT_VALUES = [10, 11, 12, 15, 13, 9, 12, 16, 18, 11];
const _BT_POINTS = BT_VALUES.map((value, i) => ({
  date: new Date(BT_START + i * DAY_MS).toISOString().slice(0, 10),
  value,
}));
const BT_RULE = { id: "close-above-13", indicator: BT_INDICATOR, source: BT_SOURCE, operator: "gt", threshold: 13 };
const _BT_REQUEST = { rule: BT_RULE, from: "2026-01-01", to: "2026-01-10" };
const BT_EXPECTED_TS = [
  "2026-01-04T00:00:00.000Z",
  "2026-01-08T00:00:00.000Z",
  "2026-01-09T00:00:00.000Z",
];

async function alertBacktestRouteHarness(archive, extraCtx = {}) {
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => { routes.get[p] = h; },
    post: (p, h) => { routes.post[p] = h; },
  };
  registerInvestmentAlertBacktestRoutes({ app, alertHistoryArchive: archive, ...extraCtx });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = {
      status(code) { res.statusCode = code; return this; },
      json(payload) {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify(payload));
        return this;
      },
    };
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
      const handler = routes[req.method.toLowerCase()]?.[url.pathname];
      if (!handler) {
        res.statusCode = 404;
        res.end();
        return;
      }
      handler({ query: Object.fromEntries(url.searchParams.entries()), body }, send);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/investment-research`;
  const call = async (method, p, body) => {
    const res = await fetch(`${base}${p}`, {
      method: method.toUpperCase(),
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { statusCode: res.status, body: await res.json() };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

function loadAlertBacktestReceipt() {
  try {
    return load(ALERT_BACKTEST_RECEIPT_FILE);
  } catch (e) {
    fail(`告警回放回执读不出（${ALERT_BACKTEST_RECEIPT_FILE}）：${e?.message ?? e}`);
  }
}

// 判据本体（对带日期回执载荷断言）：回执日期 + 完整/缺数据双段回放 + 无通知。
function judgeAlertBacktestReceipt(receipt) {
  const problems = [];
  if (receipt?.schema !== "investment-alert-backtest-receipt/1") {
    problems.push(`回执 schema=${JSON.stringify(receipt?.schema)}`);
  }
  if (receipt?.receipt_date !== ALERT_BACKTEST_RECEIPT_DATE) {
    problems.push(`回执缺日期/日期不符：receipt_date=${JSON.stringify(receipt?.receipt_date)}（应 ${ALERT_BACKTEST_RECEIPT_DATE}）`);
  }
  if (receipt?.story !== ALERT_BACKTEST_STORY) problems.push(`回执 story=${JSON.stringify(receipt?.story)}`);
  if (receipt?.transport !== "loopback-http") {
    problems.push(`回执 transport=${JSON.stringify(receipt?.transport)}（应 loopback-http 真实路由）`);
  }
  if (receipt?.fixture?.points?.length !== 10) {
    problems.push(`回执 fixture 点数=${receipt?.fixture?.points?.length}（应 10）`);
  }
  if (receipt?.complete_replay?.http_status !== 200) {
    problems.push(`完整回放 HTTP=${receipt?.complete_replay?.http_status}（应 200）`);
  }
  for (const p of judgeAlertBacktestComplete(receipt?.complete_replay?.body)) problems.push(`完整回放：${p}`);
  if (receipt?.missing_data_setup?.http_status !== 200 || receipt?.missing_data_setup?.body?.removed !== 3) {
    problems.push(`缺口构造 http=${receipt?.missing_data_setup?.http_status} removed=${receipt?.missing_data_setup?.body?.removed}（应 200 / 3）`);
  }
  if (receipt?.incomplete_replay?.http_status !== 200) {
    problems.push(`缺数据回放 HTTP=${receipt?.incomplete_replay?.http_status}（应 200）`);
  }
  for (const p of judgeAlertBacktestIncomplete(receipt?.incomplete_replay?.body)) problems.push(`缺数据回放：${p}`);
  const nn = receipt?.no_notification ?? {};
  if (nn.notify_callbacks_invoked !== 0) problems.push(`通知回调被调用 ${nn.notify_callbacks_invoked} 次（应 0）`);
  if (nn.lib_import_count !== 0) problems.push(`回放库 import 数=${nn.lib_import_count}（应 0）`);
  if (nn.lib_references_notification_modules !== false) problems.push("回放库引用了通知/投递模块");
  if (nn.complete_replay_notifications_sent !== 0 || nn.incomplete_replay_notifications_sent !== 0) {
    problems.push(`回执通知发送数=${nn.complete_replay_notifications_sent}/${nn.incomplete_replay_notifications_sent}（应 0/0）`);
  }
  return problems;
}

// 判据本体（对载荷断言，返回问题列表）：完整回放。
function judgeAlertBacktestComplete(body) {
  const problems = [];
  if (body?.ok !== true) problems.push("ok 不是 true");
  if (body?.complete !== true || body?.data_complete !== true) {
    problems.push(`完整区间回放 complete=${body?.complete}/${body?.data_complete}（应 true）`);
  }
  if (!Array.isArray(body?.missing) || body.missing.length !== 0) {
    problems.push(`完整区间回放 missing 应为空：${JSON.stringify(body?.missing)}`);
  }
  if (body?.trigger_count !== 3) problems.push(`trigger_count=${body?.trigger_count}（应 3，gt 13 命中 15/16/18）`);
  if (!Array.isArray(body?.triggers) || body.triggers.length !== 3) {
    problems.push(`triggers 长度=${body?.triggers?.length}（应 3）`);
  } else {
    const tsList = body.triggers.map((t) => t?.ts);
    if (JSON.stringify(tsList) !== JSON.stringify(BT_EXPECTED_TS)) {
      problems.push(`触发时点=${JSON.stringify(tsList)}（应 ${JSON.stringify(BT_EXPECTED_TS)}）`);
    }
    for (const t of body.triggers) {
      if (typeof t?.summary !== "string" || !t.summary.includes(BT_INDICATOR) || !t.summary.includes(t.date) || !t.summary.includes(String(t.value))) {
        problems.push(`触发摘要不完整：${JSON.stringify(t)}`);
      }
    }
  }
  if (body?.notifications_sent !== 0 || (Array.isArray(body?.notifications) && body.notifications.length !== 0)) {
    problems.push(`回放必须不产生通知：notifications_sent=${body?.notifications_sent} notifications=${JSON.stringify(body?.notifications)}`);
  }
  if (JSON.stringify(body).includes(INCOMPLETE_LABEL)) problems.push("完整回放不该出现「基于不完整数据」字样");
  return problems;
}

// 判据本体：缺数据回放必须明确报缺失区间 + 触发次数注明「基于不完整数据」。
function judgeAlertBacktestIncomplete(body) {
  const problems = [];
  if (body?.ok !== true) problems.push("ok 不是 true");
  if (body?.complete !== false || body?.data_complete !== false) {
    problems.push(`缺数据回放 complete=${body?.complete}/${body?.data_complete}（应 false，不冒充完整回放）`);
  }
  if (!Array.isArray(body?.missing) || body.missing.length !== 1) {
    problems.push(`missing 应列出 1 段缺失区间：${JSON.stringify(body?.missing)}`);
  } else {
    const gap = body.missing[0];
    if (gap?.from !== "2026-01-05T00:00:00.000Z" || gap?.to !== "2026-01-07T00:00:00.000Z" || gap?.missing_days !== 3) {
      problems.push(`缺失区间不对：${JSON.stringify(gap)}（应 2026-01-05 ~ 2026-01-07，缺 3 天）`);
    }
  }
  if (!String(body?.missing_summary).includes("历史区间数据缺失") || !String(body?.missing_summary).includes("2026-01-05")) {
    problems.push(`missing_summary 未明确报缺失区间：${JSON.stringify(body?.missing_summary)}`);
  }
  if (body?.count_note !== INCOMPLETE_LABEL) problems.push(`count_note=${JSON.stringify(body?.count_note)}（应「${INCOMPLETE_LABEL}」）`);
  if (!String(body?.trigger_count_label).includes(INCOMPLETE_LABEL)) {
    problems.push(`trigger_count_label=${JSON.stringify(body?.trigger_count_label)}（应含「${INCOMPLETE_LABEL}」）`);
  }
  if (!String(body?.summary?.trigger_count_label).includes(INCOMPLETE_LABEL)) {
    problems.push("summary.trigger_count_label 未注明基于不完整数据");
  }
  if (body?.trigger_count !== 3) problems.push(`trigger_count=${body?.trigger_count}（现有数据仍命中 3 次）`);
  return problems;
}

async function alertBacktestAcc1() {
  // 1) 带日期回执结构断言 + 负例自证（回执由 capture-investment-research-alert-backtest.mjs
  //    经真实 loopback HTTP 路由生成）。
  const receipt = loadAlertBacktestReceipt();
  const receiptProblems = judgeAlertBacktestReceipt(receipt);
  if (receiptProblems.length) fail(receiptProblems.join("；"));
  const receiptMutations = [
    ["回执去日期", (r) => { delete r.receipt_date; }],
    ["回执改日期", (r) => { r.receipt_date = "2026-12-28"; }],
    ["完整回放触发时点改错", (r) => { r.complete_replay.body.triggers[1].ts = "2026-01-07T00:00:00.000Z"; }],
    ["完整回放摘要清空", (r) => { r.complete_replay.body.triggers[0].summary = ""; }],
    ["完整回放通知数改 1", (r) => { r.complete_replay.body.notifications_sent = 1; }],
    ["通知回调数改 1", (r) => { r.no_notification.notify_callbacks_invoked = 1; }],
    ["回放库 import 数改 1", (r) => { r.no_notification.lib_import_count = 1; }],
  ];
  for (const [name, mutate] of receiptMutations) {
    const clone = structuredClone(receipt);
    mutate(clone);
    if (!judgeAlertBacktestReceipt(clone).length) fail(`负例未变红：${name}仍判通过`);
  }

  // 2) 真实实现路径复跑：真实 lib + 真实 REST 路由经真实 loopback HTTP 调用。
  const archive = new AlertHistoryArchive();
  const notifyCalls = [];
  const h = await alertBacktestRouteHarness(archive, {
    notify: (...args) => notifyCalls.push(args),
    deliver: (...args) => notifyCalls.push(args),
  });
  let res;
  try {
    const ingested = await h.call("post", "/alert-history", {
      indicator: receipt.fixture.indicator,
      source: receipt.fixture.source,
      points: receipt.fixture.points,
    });
    if (ingested.statusCode !== 200 || ingested.body?.inserted !== 10) {
      fail(`precondition: 写入 ${ingested.body?.inserted} 条（应 10）：${JSON.stringify(ingested.body)}`);
    }
    res = await h.call("post", "/alert-backtest", {
      rule: receipt.fixture.rule,
      from: receipt.fixture.range.from,
      to: receipt.fixture.range.to,
    });
  } finally {
    await h.close();
  }
  if (res.statusCode !== 200) fail(`loopback REST 回放状态=${res.statusCode}（应 200）：${JSON.stringify(res.body)}`);
  const problems = judgeAlertBacktestComplete(res.body);
  if (problems.length) fail(problems.join("；"));
  if (notifyCalls.length !== 0) fail(`回放调用了通知/投递 ${notifyCalls.length} 次（应 0）`);

  // 负例自证：时点改错 / 摘要清空 / 通知数改 1，同一判据都必须判红。
  const mutatedTs = structuredClone(res.body);
  mutatedTs.triggers[1].ts = "2026-01-07T00:00:00.000Z";
  if (!judgeAlertBacktestComplete(mutatedTs).length) fail("负例未变红：触发时点改错仍判通过");
  const mutatedSummary = structuredClone(res.body);
  mutatedSummary.triggers[0].summary = "";
  if (!judgeAlertBacktestComplete(mutatedSummary).length) fail("负例未变红：摘要清空仍判通过");
  const mutatedNotify = structuredClone(res.body);
  mutatedNotify.notifications_sent = 1;
  if (!judgeAlertBacktestComplete(mutatedNotify).length) fail("负例未变红：通知数改 1 仍判通过");

  // 结构性保证：纯逻辑库不 import 任何通知/投递/账本模块。
  const source = readText("lib/investment-alert-backtest.js");
  if (/^\s*import\s/m.test(source)) fail("回放库不应有任何 import（含通知/投递路径）");
  if (/notification-channels|notify-ledger|monitoring-adapter/.test(source)) fail("回放库不应引用通知模块");

  return `回执 date=${receipt.receipt_date}（loopback-http）：完整回放 2026-01-01..2026-01-10 gt 13 触发 3 次（01-04/01-08/01-09，15/16/18），逐条带时点+内容摘要；notifications_sent=0 且通知回调 0 次、回放库无 import/无通知引用；真实 loopback HTTP 路由复跑一致；负例（回执去日期/改时点/清空摘要/通知数/回调/import 与真实现时点/摘要/通知）均判红`;
}

async function alertBacktestAcc2() {
  // 1) 带日期回执断言 + 负例自证。
  const receipt = loadAlertBacktestReceipt();
  const receiptProblems = judgeAlertBacktestReceipt(receipt);
  if (receiptProblems.length) fail(receiptProblems.join("；"));
  const receiptMutations = [
    ["回执去日期", (r) => { delete r.receipt_date; }],
    ["缺数据回放 complete 改 true", (r) => {
      r.incomplete_replay.body.complete = true;
      r.incomplete_replay.body.data_complete = true;
    }],
    ["缺数据回放去掉不完整标注", (r) => {
      r.incomplete_replay.body.count_note = null;
      r.incomplete_replay.body.trigger_count_label = String(r.incomplete_replay.body.trigger_count);
    }],
    ["缺数据回放抹掉缺失区间", (r) => { r.incomplete_replay.body.missing = []; }],
    ["缺口构造 removed 改 0", (r) => { r.missing_data_setup.body.removed = 0; }],
  ];
  for (const [name, mutate] of receiptMutations) {
    const clone = structuredClone(receipt);
    mutate(clone);
    if (!judgeAlertBacktestReceipt(clone).length) fail(`负例未变红：${name}仍判通过`);
  }

  // 2) 真实实现路径复跑：真实 loopback HTTP 路由 + 真实 AlertHistoryArchive。
  const archive = new AlertHistoryArchive();
  const h = await alertBacktestRouteHarness(archive);
  let res;
  try {
    const ingested = await h.call("post", "/alert-history", {
      indicator: receipt.fixture.indicator,
      source: receipt.fixture.source,
      points: receipt.fixture.points,
    });
    if (ingested.statusCode !== 200 || ingested.body?.inserted !== 10) {
      fail(`precondition: 写入 ${ingested.body?.inserted} 条（应 10）`);
    }
    // 模拟历史缺口：2026-01-05 ~ 2026-01-07 三天数据缺失。
    const cut = await h.call("post", "/alert-history/remove-range", receipt.fixture.gap);
    if (cut.statusCode !== 200 || cut.body?.removed !== 3) {
      fail(`precondition: 删除 ${cut.body?.removed} 条（应 3）`);
    }
    res = await h.call("post", "/alert-backtest", {
      rule: receipt.fixture.rule,
      from: receipt.fixture.range.from,
      to: receipt.fixture.range.to,
    });
  } finally {
    await h.close();
  }
  if (res.statusCode !== 200) {
    fail(`缺数据回放状态=${res.statusCode}（应 200，按现有数据回放并注明不完整）：${JSON.stringify(res.body)}`);
  }
  const problems = judgeAlertBacktestIncomplete(res.body);
  if (problems.length) fail(problems.join("；"));

  // 负例自证：把 complete 改回 true 或抹掉标注，同一判据都必须判红。
  const fakeComplete = structuredClone(res.body);
  fakeComplete.complete = true;
  fakeComplete.data_complete = true;
  if (!judgeAlertBacktestIncomplete(fakeComplete).length) fail("负例未变红：complete 改 true 仍判通过");
  const noLabel = structuredClone(res.body);
  noLabel.count_note = null;
  noLabel.trigger_count_label = String(noLabel.trigger_count);
  if (!judgeAlertBacktestIncomplete(noLabel).length) fail("负例未变红：去掉不完整标注仍判通过");
  const droppedGap = structuredClone(res.body);
  droppedGap.missing = [];
  if (!judgeAlertBacktestIncomplete(droppedGap).length) fail("负例未变红：抹掉缺失区间仍判通过");

  return `回执 date=${receipt.receipt_date}（loopback-http）：缺 01-05~01-07（3 天）后回放 missing 列出缺失区间 + missing_summary 明报；trigger_count=3 且 count_note/trigger_count_label 注明「${INCOMPLETE_LABEL}」；真实 loopback HTTP 路由复跑一致；负例（回执去日期 / complete 改 true / 去掉标注 / 抹掉缺失 / 缺口 removed 改 0 与真实现负例）均判红`;
}

// ── us-inv-alert-delivery-log：订阅告警的投递有回执日志 ─────────────────────
// acc-inv-ad-1：某订阅已触发过的告警 → 查投递日志，每条含触发时间、投递时间与
//              渠道回执状态（带日期回执：2026-12-29 真实 loopback HTTP 路由 +
//              真实 webhook 渠道回执，不编造）。
// acc-inv-ad-2：一次投递失败（渠道不可达）→ 日志可见失败且含原因；渠道恢复后
//              重试成功 → 同一告警出现补投记录（原失败记录保留）。

async function startAlertHookSink(port = 0) {
  const received = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
      received.push({ method: req.method, url: req.url, body });
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const actual = server.address().port;
  return {
    received,
    port: actual,
    url: `http://127.0.0.1:${actual}/alerts`,
    close: () => {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Real loopback HTTP server hosting the real delivery-log routes. */
async function startAlertDeliveryRouteServer(log) {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ pattern, handler }); },
    post: (pattern, handler) => { routes.post.push({ pattern, handler }); },
  };
  registerInvestmentAlertDeliveryLogRoutes({ app, alertDeliveryLog: log });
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
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (code, payload) => {
      if (res.writableEnded) return;
      res.statusCode = code;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify(payload));
    };
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", async () => {
      let body = {};
      if (raw.trim()) {
        try { body = JSON.parse(raw); } catch { return send(400, { ok: false, error: { code: "INVALID_JSON" } }); }
      }
      const hit = match(req.method.toLowerCase(), url.pathname);
      if (!hit) return send(404, { ok: false, error: { code: "ROUTE_NOT_FOUND" } });
      let statusCode = 200;
      let answered = false;
      const resShim = {
        status(code) { statusCode = code; return this; },
        json(payload) { answered = true; send(statusCode, payload); return this; },
      };
      try {
        await hit.handler(
          { params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body },
          resShim,
        );
        if (!answered) send(500, { ok: false, error: { code: "NO_RESPONSE" } });
      } catch (err) {
        if (!answered) send(500, { ok: false, error: { code: "INTERNAL", message: String(err?.message ?? err) } });
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, routePath, body) => {
    const res = await fetch(`${base}${routePath}`, {
      method: method.toUpperCase(),
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { statusCode: res.status, body: await res.json() };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

function loadAlertDeliveryReceipt() {
  try {
    return load(ALERT_DELIVERY_RECEIPT_FILE);
  } catch (e) {
    fail(`投递日志回执读不出（${ALERT_DELIVERY_RECEIPT_FILE}）：${e?.message ?? e}`);
  }
}

// 单条投递日志的判据本体（返回问题列表）：已送达须有投递时间 + 回执 status=delivered；
// 失败须 deliveredAt=null + 回执 status=failed + 非空 failureReason。
function judgeAlertDeliveryEntry(entry, where) {
  const problems = [];
  if (typeof entry?.triggeredAt !== "string" || !Number.isFinite(Date.parse(entry.triggeredAt))) {
    problems.push(`${where}.triggeredAt 缺失/非法：${JSON.stringify(entry?.triggeredAt)}`);
  }
  if (typeof entry?.channel !== "string" || !entry.channel) problems.push(`${where}.channel 缺失`);
  if (entry?.status === "delivered") {
    if (typeof entry?.deliveredAt !== "string" || !Number.isFinite(Date.parse(entry.deliveredAt))) {
      problems.push(`${where}.deliveredAt 缺失/非法（已送达应有投递时间）：${JSON.stringify(entry?.deliveredAt)}`);
    }
    if (entry?.receipt?.status !== "delivered") {
      problems.push(`${where}.receipt.status=${JSON.stringify(entry?.receipt?.status)}（应 delivered）`);
    }
    if (entry?.failureReason != null) problems.push(`${where} 已送达却带 failureReason`);
  } else if (entry?.status === "failed") {
    if (entry?.deliveredAt !== null) {
      problems.push(`${where}.deliveredAt=${JSON.stringify(entry?.deliveredAt)}（失败投递不得有投递时间）`);
    }
    if (entry?.receipt?.status !== "failed") {
      problems.push(`${where}.receipt.status=${JSON.stringify(entry?.receipt?.status)}（应 failed）`);
    }
    if (typeof entry?.failureReason !== "string" || !entry.failureReason.length) {
      problems.push(`${where}.failureReason 缺失（失败必须可见且含原因）`);
    }
  } else {
    problems.push(`${where}.status=${JSON.stringify(entry?.status)}（应 delivered/failed）`);
  }
  return problems;
}

// acc-inv-ad-1 判据本体（对带日期回执载荷断言，返回问题列表）。
function judgeAlertDeliveryReceiptAcc1(receipt) {
  const problems = [];
  if (receipt?.schema !== "investment-alert-delivery-log-receipt/1") {
    problems.push(`回执 schema=${JSON.stringify(receipt?.schema)}（应 investment-alert-delivery-log-receipt/1）`);
  }
  if (receipt?.receipt_date !== ALERT_DELIVERY_RECEIPT_DATE) {
    problems.push(`回执缺日期/日期不符：receipt_date=${JSON.stringify(receipt?.receipt_date)}（应 ${ALERT_DELIVERY_RECEIPT_DATE}）`);
  }
  if (receipt?.story !== ALERT_DELIVERY_STORY) problems.push(`回执 story=${JSON.stringify(receipt?.story)}`);
  if (receipt?.transport !== "loopback-http") {
    problems.push(`回执 transport=${JSON.stringify(receipt?.transport)}（应 loopback-http 真实路由）`);
  }
  const fixtureAlerts = receipt?.fixture?.alerts;
  const expectedIds = Array.isArray(fixtureAlerts) ? fixtureAlerts.map((a) => a?.alertId) : [];
  if (expectedIds.length !== 2) problems.push(`回执 fixture.alerts=${expectedIds.length} 条（应 2）`);
  const acc1 = receipt?.acc_1 ?? {};
  if (!Array.isArray(acc1.triggers) || acc1.triggers.length !== 2) {
    problems.push(`acc_1.triggers 应 2 条（实得 ${acc1.triggers?.length}）`);
  } else {
    for (const [i, t] of acc1.triggers.entries()) {
      if (t?.http_status !== 201) problems.push(`acc_1.triggers[${i}].http_status=${t?.http_status}（应 201）`);
      const e = t?.body?.entries?.[0];
      for (const p of judgeAlertDeliveryEntry(e, `acc_1.triggers[${i}].entries[0]`)) problems.push(p);
      if (e?.status !== "delivered") problems.push(`acc_1.triggers[${i}] 状态=${JSON.stringify(e?.status)}（应 delivered）`);
    }
  }
  if (acc1.webhook_received !== 2) problems.push(`acc_1.webhook_received=${acc1.webhook_received}（应 2 次真实 POST）`);
  if (JSON.stringify(acc1.webhook_ids) !== JSON.stringify(expectedIds)) {
    problems.push(`acc_1.webhook_ids=${JSON.stringify(acc1.webhook_ids)}（应 ${JSON.stringify(expectedIds)}）`);
  }
  const log = acc1.delivery_log ?? {};
  if (log.http_status !== 200) problems.push(`acc_1.delivery_log.http_status=${log.http_status}（应 200）`);
  const entries = log.body?.entries;
  if (!Array.isArray(entries) || entries.length !== 2) {
    problems.push(`acc_1 投递日志应 2 条（实得 ${entries?.length}）`);
  } else {
    for (const [i, e] of entries.entries()) {
      for (const p of judgeAlertDeliveryEntry(e, `acc_1.entries[${i}]`)) problems.push(p);
      if (e?.status !== "delivered") problems.push(`acc_1.entries[${i}].status=${JSON.stringify(e?.status)}（应 delivered）`);
      if (e?.receipt?.status !== "delivered") problems.push(`acc_1.entries[${i}].receipt.status=${JSON.stringify(e?.receipt?.status)}（应 delivered）`);
      if (e?.channel !== "webhook") problems.push(`acc_1.entries[${i}].channel=${JSON.stringify(e?.channel)}（应 webhook）`);
      if (e?.alertId !== expectedIds[i]) problems.push(`acc_1.entries[${i}].alertId=${JSON.stringify(e?.alertId)}（应 ${JSON.stringify(expectedIds[i])}）`);
      if (e?.triggeredAt !== fixtureAlerts?.[i]?.triggeredAt) {
        problems.push(`acc_1.entries[${i}].triggeredAt=${JSON.stringify(e?.triggeredAt)}（应 ${JSON.stringify(fixtureAlerts?.[i]?.triggeredAt)}）`);
      }
    }
  }
  return problems;
}

// acc-inv-ad-2 判据本体（对带日期回执载荷断言，返回问题列表）。
function judgeAlertDeliveryReceiptAcc2(receipt) {
  const problems = [];
  if (receipt?.schema !== "investment-alert-delivery-log-receipt/1") {
    problems.push(`回执 schema=${JSON.stringify(receipt?.schema)}`);
  }
  if (receipt?.receipt_date !== ALERT_DELIVERY_RECEIPT_DATE) {
    problems.push(`回执缺日期/日期不符：receipt_date=${JSON.stringify(receipt?.receipt_date)}（应 ${ALERT_DELIVERY_RECEIPT_DATE}）`);
  }
  if (receipt?.story !== ALERT_DELIVERY_STORY) problems.push(`回执 story=${JSON.stringify(receipt?.story)}`);
  if (receipt?.transport !== "loopback-http") {
    problems.push(`回执 transport=${JSON.stringify(receipt?.transport)}（应 loopback-http 真实路由）`);
  }
  const retryAlert = receipt?.fixture?.retry_alert ?? {};
  const acc2 = receipt?.acc_2 ?? {};
  const failedEntry = acc2.failed_trigger?.body?.entries?.[0];
  if (acc2.failed_trigger?.http_status !== 201) {
    problems.push(`acc_2.failed_trigger.http_status=${acc2.failed_trigger?.http_status}（应 201）`);
  }
  for (const p of judgeAlertDeliveryEntry(failedEntry, "acc_2.failed_trigger.entries[0]")) problems.push(p);
  if (failedEntry?.status !== "failed") problems.push(`acc_2 失败触发状态=${JSON.stringify(failedEntry?.status)}（应 failed）`);
  if (!ALERT_DELIVERY_UNREACHABLE_RE.test(failedEntry?.failureReason ?? "")) {
    problems.push(`acc_2 失败原因未含渠道不可达信息：${JSON.stringify(failedEntry?.failureReason)}`);
  }
  const failedLog = acc2.failed_log ?? {};
  const failedLogEntries = failedLog.body?.entries;
  if (failedLog.http_status !== 200 || !Array.isArray(failedLogEntries) || failedLogEntries.length !== 1) {
    problems.push(`acc_2.failed_log 应 200 且 1 条失败记录（实得 ${failedLog.http_status}/${failedLogEntries?.length}）`);
  } else {
    for (const p of judgeAlertDeliveryEntry(failedLogEntries[0], "acc_2.failed_log.entries[0]")) problems.push(p);
    if (failedLogEntries[0]?.status !== "failed" || failedLogEntries[0]?.deliveredAt !== null) {
      problems.push("acc_2.failed_log 未显示失败（或失败记录带了投递时间）");
    }
    if (!ALERT_DELIVERY_UNREACHABLE_RE.test(failedLogEntries[0]?.failureReason ?? "")) {
      problems.push(`acc_2.failed_log 失败原因缺渠道不可达信息：${JSON.stringify(failedLogEntries[0]?.failureReason)}`);
    }
    if (failedLogEntries[0]?.deliveryId !== failedEntry?.deliveryId) {
      problems.push("acc_2.failed_log 与失败触发回执的 deliveryId 不一致");
    }
  }
  const retry = acc2.retry ?? {};
  const retryEntry = retry.body?.entries?.[0];
  if (retry.http_status !== 200) problems.push(`acc_2.retry.http_status=${retry.http_status}（应 200）`);
  for (const p of judgeAlertDeliveryEntry(retryEntry, "acc_2.retry.entries[0]")) problems.push(p);
  if (retryEntry?.kind !== "redelivery") problems.push(`acc_2.retry kind=${JSON.stringify(retryEntry?.kind)}（应 redelivery）`);
  if (retryEntry?.attempt !== 2) problems.push(`acc_2.retry attempt=${JSON.stringify(retryEntry?.attempt)}（应 2）`);
  if (!failedEntry?.deliveryId || retryEntry?.redeliveryOf !== failedEntry.deliveryId) {
    problems.push(`补投记录未指向原失败回执 deliveryId（redeliveryOf=${JSON.stringify(retryEntry?.redeliveryOf)}）`);
  }
  if (retryEntry?.status !== "delivered" || retryEntry?.receipt?.status !== "delivered") {
    problems.push(`acc_2.retry 重试成功后应为 delivered（实得 ${JSON.stringify(retryEntry?.status)}）`);
  }
  if (retryEntry?.triggeredAt !== retryAlert.triggeredAt) {
    problems.push(`补投记录触发时间=${JSON.stringify(retryEntry?.triggeredAt)}（应 ${JSON.stringify(retryAlert.triggeredAt)}）`);
  }
  if (acc2.redelivery_webhook_received !== 1) {
    problems.push(`acc_2.redelivery_webhook_received=${acc2.redelivery_webhook_received}（应 1 次真实补投 POST）`);
  }
  const finalLog = acc2.final_log ?? {};
  const finalEntries = finalLog.body?.entries;
  if (finalLog.http_status !== 200 || !Array.isArray(finalEntries) || finalEntries.length !== 2) {
    problems.push(`acc_2.final_log 应有 2 条（原失败+补投，实得 ${finalEntries?.length}）`);
  } else {
    if (finalEntries[0]?.status !== "failed" || finalEntries[0]?.deliveryId !== failedEntry?.deliveryId) {
      problems.push("原失败记录未被保留");
    }
    if (finalEntries[1]?.kind !== "redelivery" || finalEntries[1]?.status !== "delivered" ||
        finalEntries[1]?.alertId !== finalEntries[0]?.alertId) {
      problems.push("补投记录缺失或与失败记录不是同一告警");
    }
    if (finalEntries[0]?.triggeredAt !== finalEntries[1]?.triggeredAt) {
      problems.push("补投记录与原告警的触发时间不一致");
    }
  }
  if (acc2.retry_again?.http_status !== 409 || acc2.retry_again?.body?.error?.code !== "NO_FAILED_DELIVERY") {
    problems.push(`acc_2.retry_again 应 409 NO_FAILED_DELIVERY（实得 ${acc2.retry_again?.http_status} ${JSON.stringify(acc2.retry_again?.body?.error?.code)}）`);
  }
  return problems;
}

async function checkAlertDeliveryLog() {
  const need = (cond, msg) => { if (!cond) fail(msg); };

  // 1) 带日期回执结构断言 + 负例自证（回执由 capture-investment-research-alert-delivery-log.mjs
  //    经真实 loopback HTTP 路由 + 真实 webhook sink 生成）。
  const receipt = loadAlertDeliveryReceipt();
  const receiptProblems = judgeAlertDeliveryReceiptAcc1(receipt);
  if (receiptProblems.length) fail(receiptProblems.join("；"));
  const receiptMutations = [
    ["回执去日期", (r) => { delete r.receipt_date; }],
    ["回执改日期", (r) => { r.receipt_date = "2026-12-28"; }],
    ["投递时间置空", (r) => { r.acc_1.delivery_log.body.entries[0].deliveredAt = null; }],
    ["回执状态改 failed", (r) => { r.acc_1.delivery_log.body.entries[0].receipt.status = "failed"; }],
    ["触发时间改错", (r) => { r.acc_1.delivery_log.body.entries[0].triggeredAt = "2026-12-28T21:00:00.000Z"; }],
    ["日志删掉一条", (r) => { r.acc_1.delivery_log.body.entries.pop(); }],
    ["webhook 收到数改 0", (r) => { r.acc_1.webhook_received = 0; }],
  ];
  for (const [name, mutate] of receiptMutations) {
    const clone = structuredClone(receipt);
    mutate(clone);
    if (!judgeAlertDeliveryReceiptAcc1(clone).length) fail(`负例未变红：${name}仍判通过`);
  }

  // 2) 真实实现路径复跑：真实 lib + 真实 REST 路由经真实 loopback HTTP 调用 + 真实 webhook sink。
  const sink = await startAlertHookSink();
  configureChannelRuntime({ env: () => ({ NOTIFY_WEBHOOK_URL: sink.url }), fetchImpl: globalThis.fetch });
  const logDir = mkdtempSync(path.join(os.tmpdir(), "inv-alert-log-"));
  const clock = Date.UTC(2026, 11, 28, 2, 0, 0);
  const log = createAlertDeliveryLog({ now: () => clock, file: path.join(logDir, "log.json") });
  const routes = await startAlertDeliveryRouteServer(log);
  try {
    const fixtureAlerts = receipt.fixture.alerts;
    for (const [i, alert] of fixtureAlerts.entries()) {
      const res = await routes.call("post", "/api/investment-research/alerts/trigger", alert);
      need(res.statusCode === 201 && res.body?.ok === true,
        `触发接口失败：${res.statusCode} ${JSON.stringify(res.body)}`);
      need(res.body.entries?.[0]?.status === "delivered",
        `首条告警投递状态=${JSON.stringify(res.body.entries?.[0]?.status)}（应 delivered）`);
      need(res.body.entries[0].triggeredAt === alert.triggeredAt, `triggeredAt 与触发传入不一致（第 ${i + 1} 条）`);
    }
    need(sink.received.length === 2, `真实 webhook 渠道收到 ${sink.received.length} 次 POST（应 2 次）`);
    need(sink.received[0]?.body?.id === fixtureAlerts[0].alertId &&
         sink.received[1]?.body?.id === fixtureAlerts[1].alertId &&
         sink.received[0]?.body?.event === "investment_research.alert",
      "真实 webhook 载荷与告警不一致");

    const read = await routes.call("get",
      `/api/investment-research/alerts/delivery-log?subscriptionId=${encodeURIComponent(receipt.fixture.subscription_id)}`);
    need(read.statusCode === 200 && read.body?.ok === true, `查投递日志失败：${read.statusCode} ${JSON.stringify(read.body)}`);
    const entries = read.body.entries ?? [];
    need(entries.length === 2, `订阅 ${receipt.fixture.subscription_id} 的投递日志 ${entries.length} 条（应 2 条）`);
    for (const [i, e] of entries.entries()) {
      const problems = judgeAlertDeliveryEntry(e, `entries[${i}]`);
      if (problems.length) fail(problems.join("；"));
      need(e.status === "delivered" && e.receipt?.status === "delivered",
        `entries[${i}] 状态=${JSON.stringify(e.status)}/${JSON.stringify(e.receipt?.status)}（应 delivered）`);
      need(e.channel === "webhook", `entries[${i}].channel=${JSON.stringify(e.channel)}（应 webhook）`);
      need(e.alertId === fixtureAlerts[i].alertId, `entries[${i}].alertId=${JSON.stringify(e.alertId)}（应 ${fixtureAlerts[i].alertId}）`);
      need(e.triggeredAt === fixtureAlerts[i].triggeredAt, "投递日志的触发时间与触发时传入不一致");
    }

    // 负例自证：真实响应篡改后同一判据必须判红。
    const mutatedDeliveredAt = structuredClone(read.body);
    mutatedDeliveredAt.entries[0].deliveredAt = null;
    if (!judgeAlertDeliveryEntry(mutatedDeliveredAt.entries[0], "entries[0]").length) {
      fail("负例未变红：真实响应 deliveredAt 置空仍判通过");
    }
    const mutatedReceipt = structuredClone(read.body);
    mutatedReceipt.entries[1].receipt.status = "failed";
    if (!judgeAlertDeliveryEntry(mutatedReceipt.entries[1], "entries[1]").length) {
      fail("负例未变红：真实响应 receipt.status 改 failed 仍判通过");
    }

    // 可见面：投研详情页（壹座 + FACET）都挂载日志区并读这个接口
    const section = readText("web/src/components/domain/AlertDeliveryLogSection.tsx");
    need(/triggeredAt/.test(section) && /deliveredAt/.test(section) && /receipt\?\.status|receipt\.status/.test(section),
      "AlertDeliveryLogSection 未渲染触发时间/投递时间/渠道回执状态");
    for (const file of ["web/src/pages/DomainDetailPage.tsx", "facet/web/src/DomainDetailView.tsx"]) {
      const src = readText(file);
      need(src.includes("/api/investment-research/alerts/delivery-log"), `${file} 未接投递日志接口`);
      need(src.includes("alertDeliveryLog"), `${file} 未把投递日志传给 DomainSolutionView`);
    }
    return `回执 date=${receipt.receipt_date}（loopback-http）+ 真实 loopback HTTP 路由复跑：订阅 ${receipt.fixture.subscription_id} 两条触发告警经真实 webhook 渠道投递（2 次真实 POST），投递日志 ${entries.length} 条逐条含 triggeredAt / deliveredAt / receipt.status=delivered；投研详情页（web + FACET）已挂载日志区并读该接口；回执与真实响应负例（去日期/改日期/投递时间置空/回执状态改 failed/触发时间改错/删条目/webhook 数 0）均判红`;
  } finally {
    configureChannelRuntime({ env: () => ({}), fetchImpl: null });
    await routes.close();
    await sink.close();
  }
}

async function checkAlertDeliveryRetry() {
  const need = (cond, msg) => { if (!cond) fail(msg); };

  // 1) 带日期回执断言 + 负例自证。
  const receipt = loadAlertDeliveryReceipt();
  const receiptProblems = judgeAlertDeliveryReceiptAcc2(receipt);
  if (receiptProblems.length) fail(receiptProblems.join("；"));
  const receiptMutations = [
    ["回执去日期", (r) => { delete r.receipt_date; }],
    ["失败记录带上投递时间", (r) => { r.acc_2.failed_trigger.body.entries[0].deliveredAt = "2026-12-28T22:10:01.000Z"; }],
    ["失败记录抹掉原因", (r) => { r.acc_2.failed_trigger.body.entries[0].failureReason = ""; }],
    ["查日志不显示失败", (r) => { r.acc_2.failed_log.body.entries[0].status = "delivered"; }],
    ["补投记录 kind 改 initial", (r) => { r.acc_2.retry.body.entries[0].kind = "initial"; }],
    ["补投未指向原失败回执", (r) => { r.acc_2.retry.body.entries[0].redeliveryOf = "adl:wrong"; }],
    ["补投丢投递时间", (r) => { r.acc_2.retry.body.entries[0].deliveredAt = null; }],
    ["最终日志只剩补投（原失败被覆盖）", (r) => { r.acc_2.final_log.body.entries.shift(); }],
    ["再次重试状态改 200", (r) => { r.acc_2.retry_again.http_status = 200; }],
  ];
  for (const [name, mutate] of receiptMutations) {
    const clone = structuredClone(receipt);
    mutate(clone);
    if (!judgeAlertDeliveryReceiptAcc2(clone).length) fail(`负例未变红：${name}仍判通过`);
  }

  // 2) 真实实现路径复跑：真实 loopback HTTP 路由 + 真实 webhook 渠道（先不可达，再恢复）。
  const probe = await startAlertHookSink();
  const port = probe.port;
  await probe.close();
  configureChannelRuntime({ env: () => ({ NOTIFY_WEBHOOK_URL: `http://127.0.0.1:${port}/alerts` }), fetchImpl: globalThis.fetch });
  const clock = Date.UTC(2026, 11, 28, 3, 0, 0);
  const log = createAlertDeliveryLog({ now: () => clock });
  const routes = await startAlertDeliveryRouteServer(log);
  let sink = null;
  try {
    const retryAlert = receipt.fixture.retry_alert;
    const triggeredAt = retryAlert.triggeredAt;
    const failed = await routes.call("post", "/api/investment-research/alerts/trigger", retryAlert);
    need(failed.statusCode === 201, `触发接口失败：${failed.statusCode} ${JSON.stringify(failed.body)}`);
    const failEntry = failed.body.entries?.[0];
    for (const p of judgeAlertDeliveryEntry(failEntry, "failed.entries[0]")) fail(p);
    need(failEntry?.status === "failed", `不可达渠道应判 failed，实得 ${JSON.stringify(failEntry?.status)}`);
    need(failEntry.deliveredAt === null, "失败投递不得有 deliveredAt（未送达）");
    need(failEntry.receipt?.status === "failed", `失败回执 receipt.status=${JSON.stringify(failEntry.receipt?.status)}（应 failed）`);
    need(ALERT_DELIVERY_UNREACHABLE_RE.test(failEntry.failureReason ?? ""),
      `失败原因不含渠道不可达信息：${failEntry.failureReason}`);

    const afterFail = await routes.call("get",
      `/api/investment-research/alerts/delivery-log?alertId=${encodeURIComponent(retryAlert.alertId)}`);
    need(afterFail.statusCode === 200, `查日志失败：${afterFail.statusCode}`);
    need(afterFail.body.entries?.length === 1 && afterFail.body.entries[0].status === "failed", "查日志未显示失败记录");
    need(ALERT_DELIVERY_UNREACHABLE_RE.test(afterFail.body.entries[0].failureReason ?? ""), "查日志的失败记录缺失败原因");
    need(afterFail.body.entries[0].deliveredAt === null, "查日志的失败记录不应有 deliveredAt");

    // 负例自证：真实失败响应篡改后同一判据必须判红。
    const fakeDelivered = structuredClone(failed.body);
    fakeDelivered.entries[0].deliveredAt = "2026-12-28T03:00:01.000Z";
    if (!judgeAlertDeliveryEntry(fakeDelivered.entries[0], "entries[0]").length) {
      fail("负例未变红：失败记录带上 deliveredAt 仍判通过");
    }
    const noReason = structuredClone(afterFail.body);
    noReason.entries[0].failureReason = "";
    if (!judgeAlertDeliveryEntry(noReason.entries[0], "entries[0]").length) {
      fail("负例未变红：失败记录抹掉原因仍判通过");
    }

    // 渠道恢复：同一端口启动真实 HTTP sink → 重试成功 → 同一告警追加补投记录
    sink = await startAlertHookSink(port);
    configureChannelRuntime({ env: () => ({ NOTIFY_WEBHOOK_URL: `http://127.0.0.1:${port}/alerts` }), fetchImpl: globalThis.fetch });
    const retried = await routes.call("post",
      `/api/investment-research/alerts/${encodeURIComponent(retryAlert.alertId)}/retry`, { channel: "webhook" });
    need(retried.statusCode === 200, `重试接口失败：${retried.statusCode} ${JSON.stringify(retried.body)}`);
    const redelivery = retried.body.entries?.[0];
    need(redelivery?.kind === "redelivery", `重试记录 kind=${JSON.stringify(redelivery?.kind)}（应 redelivery）`);
    need(redelivery.redeliveryOf === failEntry.deliveryId, "补投记录未指向原失败回执 deliveryId");
    need(redelivery.status === "delivered" && redelivery.receipt?.status === "delivered", "重试成功后回执应为 delivered");
    need(typeof redelivery.deliveredAt === "string" && Number.isFinite(Date.parse(redelivery.deliveredAt)),
      "补投记录缺投递时间 deliveredAt");
    need(redelivery.triggeredAt === triggeredAt, "补投记录触发时间应与原告警一致");
    need(sink.received.length === 1, `真实渠道收到补投 POST ${sink.received.length} 次（应 1 次）`);

    const finalLog = await routes.call("get",
      `/api/investment-research/alerts/delivery-log?alertId=${encodeURIComponent(retryAlert.alertId)}`);
    const entries = finalLog.body.entries ?? [];
    need(entries.length === 2, `重试后同一告警应有 2 条记录（原失败+补投），实得 ${entries.length}`);
    need(entries[0].status === "failed" && entries[0].deliveryId === failEntry.deliveryId, "原失败记录未被保留");
    need(entries[1].kind === "redelivery" && entries[1].status === "delivered" && entries[1].alertId === entries[0].alertId,
      "补投记录缺失或与失败记录不是同一告警");
    need(entries[0].triggeredAt === entries[1].triggeredAt, "补投记录与原告警的触发时间不一致");

    // 再次重试没有失败可补 → 409 NO_FAILED_DELIVERY（不造伪记录）
    const again = await routes.call("post",
      `/api/investment-research/alerts/${encodeURIComponent(retryAlert.alertId)}/retry`, {});
    need(again.statusCode === 409 && again.body?.error?.code === "NO_FAILED_DELIVERY",
      `无失败可重试应 409 NO_FAILED_DELIVERY，实得 ${again.statusCode} ${JSON.stringify(again.body)}`);

    return `回执 date=${receipt.receipt_date}（loopback-http）+ 真实 loopback HTTP 路由复跑：渠道不可达（127.0.0.1:${port} 关闭）→ 失败记录 failureReason=${failEntry.failureReason}、deliveredAt=null；同端口恢复真实 webhook 后重试成功 → 同一告警 ${retryAlert.alertId} 追加补投记录（kind=redelivery、attempt=${redelivery.attempt}、redeliveryOf=${redelivery.redeliveryOf}），原失败记录保留；再次重试 409 NO_FAILED_DELIVERY；回执与真实响应负例（去日期/失败带投递时间/抹掉原因/查日志改 delivered/补投 kind 改 initial/redeliveryOf 改错/补投丢时间/原失败被覆盖/再次重试改 200）均判红`;
  } finally {
    configureChannelRuntime({ env: () => ({}), fetchImpl: null });
    await routes.close();
    if (sink) await sink.close();
  }
}


// ── us-inv-dashboard-caliber（看板数据与取数同口径，可直接引用）──
// acc-inv-dash-1：同一指标既有看板又有 fd-daas-mcp 系列 → 对照看板读数与
// alerts_list_series 返回的系列 latest_date（DashboardGrid 展示、KPIRow 显示刷新时间）：
// 两者一致、可逐点核对；回执=带日期的同源校准回执（320 点逐点核对 320/320 一致）。
// acc-inv-dash-2：看板由 fd-daas-mcp 系列构建 → 用 FilterBar 按指标筛选看板并引用任一格
// 读数：读数带与取数一致的 source 标识，KPIRow 刷新时间与系列 latest_date 一致。
const DASHBOARD_DEMO_INDICATORS = ["000001_close", "000001_ma10", "000300_close"];

function loadDashboardReceipt() {
  let receipt;
  try {
    receipt = load(DASHBOARD_RECEIPT_FILE);
  } catch (e) {
    fail(`看板同源校准回执读不出：${e?.message ?? e}`);
  }
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) fail("看板同源校准回执不是对象");
  return receipt;
}

function dashboardLatestNewest(latestTarget) {
  const rows = Array.isArray(latestTarget?.rows) ? [...latestTarget.rows] : [];
  rows.sort((a, b) => String(b?.date ?? "").localeCompare(String(a?.date ?? "")));
  return rows[0] ?? null;
}

// acc-inv-dash-1 判据本体：回执带日期；看板读数 latest_date/refresh_time/source 与
// alerts_list_series 系列逐点一致；KPIRow 刷新时间、DashboardGrid 格子同步一致；
// 校准逐点核对全中；篡改负例判不安全。返回 problems（空=通过）。
function judgeDashboardCalibration(receipt) {
  const problems = [];
  if (receipt?.schema !== "investment-dashboard-caliber-receipt/1") {
    problems.push(`回执 schema=${JSON.stringify(receipt?.schema)}（应 investment-dashboard-caliber-receipt/1）`);
  }
  if (receipt?.story !== DASHBOARD_STORY) problems.push(`回执 story=${JSON.stringify(receipt?.story)}（应 ${DASHBOARD_STORY}）`);
  if (receipt?.receipt_date !== DASHBOARD_RECEIPT_DATE) {
    problems.push(`回执缺日期/日期不符：receipt_date=${JSON.stringify(receipt?.receipt_date)}（应 ${DASHBOARD_RECEIPT_DATE}）`);
  }
  if (!Number.isFinite(Date.parse(String(receipt?.captured_at ?? "")))) problems.push("回执 captured_at 不是有效时间");
  const legacy = receipt?.legacy_evidence_file;
  if (legacy?.name !== "domain-demo-readings.snapshot.json" || legacy?.present !== false) {
    problems.push("缺原引文件负向对照：domain-demo-readings.snapshot.json 应记为 present=false");
  }
  const src = receipt?.source;
  if (src?.wiring?.source !== "market-catalog") problems.push(`wiring.source=${JSON.stringify(src?.wiring?.source)}（应 market-catalog）`);
  if (typeof src?.endpoint !== "string" || !src.endpoint.includes("fd-daas-mcp")) {
    problems.push(`回执 source.endpoint 不是 fd-daas-mcp：${JSON.stringify(src?.endpoint)}`);
  }
  const list = src?.alerts_list_series;
  if (!Number.isFinite(Date.parse(String(list?.called_at ?? "")))) problems.push("alerts_list_series.called_at 不是有效时间");
  if (!Number.isInteger(list?.series_count) || list.series_count <= 0) problems.push("alerts_list_series.series_count 不是正整数");
  if (!Number.isInteger(list?.observations_count) || list.observations_count <= 0) {
    problems.push("alerts_list_series.observations_count 不是正整数");
  }
  const targets = Array.isArray(list?.targets) ? list.targets : [];
  if (targets.length < DASHBOARD_DEMO_INDICATORS.length) {
    problems.push(`alerts_list_series.targets 条数=${targets.length}（至少 ${DASHBOARD_DEMO_INDICATORS.length} 条示例系列）`);
  }
  for (const indicator of DASHBOARD_DEMO_INDICATORS) {
    if (!targets.some((t) => t?.indicator === indicator && t?.source === "astock")) {
      problems.push(`alerts_list_series.targets 缺示例系列 astock:${indicator}`);
    }
  }
  const latestTargets = Array.isArray(src?.alerts_get_series_latest?.targets) ? src.alerts_get_series_latest.targets : [];
  const latestByKey = new Map();
  for (const t of targets) {
    if (typeof t?.indicator !== "string" || !t.indicator) problems.push("target.indicator 缺失");
    if (typeof t?.source !== "string" || !t.source) problems.push(`target(${t?.indicator}).source 缺失`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(t?.latest_date ?? ""))) {
      problems.push(`target(${t?.indicator}).latest_date 不是 YYYY-MM-DD：${JSON.stringify(t?.latest_date)}`);
    }
    const keyOf = `${t?.source}:${t?.indicator}`;
    const lt = latestTargets.find((x) => x?.indicator === t?.indicator && x?.source === t?.source);
    if (!lt) {
      problems.push(`alerts_get_series_latest.targets 缺 ${keyOf}`);
      continue;
    }
    if (!Number.isFinite(Date.parse(String(lt.called_at ?? "")))) problems.push(`alerts_get_series_latest(${keyOf}).called_at 不是有效时间`);
    const req = lt.request ?? {};
    if (req.source_table !== "observations" || req.date_column !== "date" || req.value_column !== "value") {
      problems.push(`alerts_get_series_latest(${keyOf}).request 口径字段不符：${JSON.stringify(req)}`);
    }
    if (req.series_filter_json?.indicator !== t.indicator || req.series_filter_json?.source !== t.source) {
      problems.push(`alerts_get_series_latest(${keyOf}).request.series_filter_json 未指向目标系列`);
    }
    const newest = dashboardLatestNewest(lt);
    if (!newest) {
      problems.push(`alerts_get_series_latest(${keyOf}).rows 为空`);
      continue;
    }
    if (newest.date !== t.latest_date) {
      problems.push(`alerts_get_series_latest(${keyOf}) 最新行日期 ${newest.date} != 系列 latest_date ${t.latest_date}`);
    }
    if (!Number.isFinite(Number(newest.value))) problems.push(`alerts_get_series_latest(${keyOf}) 最新行 value 不是数值`);
    latestByKey.set(keyOf, newest);
  }
  if (src?.alerts_get_series_latest?.tool_exposed !== true) problems.push("alerts_get_series_latest.tool_exposed 应为 true");

  const refresh = receipt?.dashboard_refresh;
  const body = refresh?.body;
  if (refresh?.status !== 200 || refresh?.method !== "POST" || refresh?.endpoint !== "POST /api/investment-research/dashboard/refresh") {
    problems.push(`看板刷新回执请求形状不符：${JSON.stringify({ status: refresh?.status, endpoint: refresh?.endpoint })}`);
  }
  if (body?.ok !== true) problems.push(`看板刷新 ok=${JSON.stringify(body?.ok)}（应 true）`);
  if (body?.schema !== DASHBOARD_CALIBER_SCHEMA) problems.push(`看板刷新 schema=${JSON.stringify(body?.schema)}（应 ${DASHBOARD_CALIBER_SCHEMA}）`);
  if (!Number.isFinite(Date.parse(String(body?.refreshed_at ?? "")))) problems.push("看板刷新 refreshed_at 不是有效时间");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body?.refresh_date ?? "")) || body.refresh_date !== String(body?.refreshed_at ?? "").slice(0, 10)) {
    problems.push(`看板 refresh_date=${JSON.stringify(body?.refresh_date)} 与 refreshed_at 不一致`);
  }
  if (body?.total !== list?.observations_count) {
    problems.push(`看板读数总数 ${body?.total} != alerts_list_series observations ${list?.observations_count}`);
  }
  if (body?.count !== body?.total) problems.push(`看板 count=${body?.count} != total=${body?.total}`);
  if (body?.readings_count !== body?.total) problems.push(`看板 readings_count=${body?.readings_count} != total=${body?.total}`);
  if (!/^[0-9a-f]{64}$/.test(String(body?.readings_digest_sha256 ?? ""))) problems.push("看板读数摘要 readings_digest_sha256 缺失/非 sha256");
  const filters = Array.isArray(body?.filters) ? body.filters : [];
  if (!filters.some((f) => f?.key === "indicator") || !filters.some((f) => f?.key === "source")) {
    problems.push("看板 FilterBar filters 缺 indicator/source 定义");
  }
  const readings = Array.isArray(body?.target_readings) ? body.target_readings : [];
  const kpiMetrics = Array.isArray(body?.target_kpi_metrics) ? body.target_kpi_metrics : [];
  const widgets = Array.isArray(body?.target_grid_widgets) ? body.target_grid_widgets : [];
  for (const t of targets) {
    const keyOf = `${t.source}:${t.indicator}`;
    const reading = readings.find((r) => r?.series_key === keyOf);
    if (!reading) {
      problems.push(`看板读数缺目标系列 ${keyOf}`);
      continue;
    }
    if (reading.indicator !== t.indicator) problems.push(`看板读数(${keyOf}).indicator 不一致`);
    if (reading.source !== t.source) problems.push(`看板读数(${keyOf}).source=${JSON.stringify(reading.source)}（应 ${t.source}）`);
    if (reading.latest_date !== t.latest_date) {
      problems.push(`看板读数(${keyOf}).latest_date=${reading.latest_date} != 系列 latest_date=${t.latest_date}`);
    }
    if (reading.refresh_time !== t.latest_date) {
      problems.push(`看板读数(${keyOf}).refresh_time=${reading.refresh_time} != 系列 latest_date=${t.latest_date}`);
    }
    if (reading.refreshed_at !== body?.refreshed_at) problems.push(`看板读数(${keyOf}).refreshed_at 与看板刷新时间不一致`);
    if (typeof reading.source_label !== "string" || !reading.source_label.includes("fd-daas-mcp") || !reading.source_label.includes("alerts_list_series")) {
      problems.push(`看板读数(${keyOf}).source_label 缺 fd-daas-mcp · alerts_list_series 标识：${JSON.stringify(reading.source_label)}`);
    }
    const newest = latestByKey.get(keyOf);
    if (newest) {
      if (reading.value_date !== t.latest_date) {
        problems.push(`看板读数(${keyOf}).value_date=${reading.value_date} != 系列 latest_date=${t.latest_date}`);
      }
      if (reading.value_date_matches_latest !== true) problems.push(`看板读数(${keyOf}).value_date_matches_latest 应为 true`);
      if (Number(reading.value) !== Number(newest.value)) {
        problems.push(`看板读数(${keyOf}).value=${reading.value} != 最新行 value=${newest.value}`);
      }
      if (String(reading.value_display) !== String(newest.value)) {
        problems.push(`看板读数(${keyOf}).value_display=${reading.value_display} != 最新行 value=${newest.value}`);
      }
    }
    const metric = kpiMetrics.find((m) => m?.key === keyOf);
    if (!metric) {
      problems.push(`KPIRow 缺指标 ${keyOf}`);
    } else {
      if (metric.hint !== `刷新时间 ${t.latest_date}`) {
        problems.push(`KPIRow(${keyOf}) 刷新时间=${JSON.stringify(metric.hint)}（应「刷新时间 ${t.latest_date}」）`);
      }
      if (metric.source !== t.source) problems.push(`KPIRow(${keyOf}).source=${JSON.stringify(metric.source)}（应 ${t.source}）`);
      if (String(metric.value) !== String(reading.value_display ?? "—")) problems.push(`KPIRow(${keyOf}) 读数与看板读数不一致`);
    }
    const widget = widgets.find((w) => w?.id === `widget:${keyOf}`);
    if (!widget) {
      problems.push(`DashboardGrid 缺格子 widget:${keyOf}`);
    } else {
      if (widget.data?.source !== t.source) problems.push(`DashboardGrid(${keyOf}).data.source 不一致`);
      if (widget.data?.latest_date !== t.latest_date) {
        problems.push(`DashboardGrid(${keyOf}).data.latest_date=${widget.data?.latest_date} != 系列 latest_date=${t.latest_date}`);
      }
      if (widget.data?.refresh_time !== t.latest_date) {
        problems.push(`DashboardGrid(${keyOf}).data.refresh_time=${widget.data?.refresh_time} != 系列 latest_date=${t.latest_date}`);
      }
      if (!String(widget.data?.source_label ?? "").includes("alerts_list_series")) {
        problems.push(`DashboardGrid(${keyOf}).data.source_label 缺 alerts_list_series 标识`);
      }
    }
  }

  const cal = receipt?.calibration;
  const calBody = cal?.body;
  if (cal?.status !== 200 || cal?.method !== "POST" || cal?.endpoint !== "POST /api/investment-research/dashboard/calibrate") {
    problems.push(`校准回执请求形状不符：${JSON.stringify({ status: cal?.status, endpoint: cal?.endpoint })}`);
  }
  const fresh = cal?.fresh_alerts_list_series;
  if (!Number.isFinite(Date.parse(String(fresh?.called_at ?? "")))) problems.push("新鲜 alerts_list_series 调用缺时间");
  if (Number.isFinite(Date.parse(String(fresh?.called_at ?? ""))) && Number.isFinite(Date.parse(String(list?.called_at ?? ""))) && Date.parse(fresh.called_at) < Date.parse(list.called_at)) {
    problems.push("新鲜 alerts_list_series 调用时间早于首次调用");
  }
  if (!Number.isInteger(fresh?.observations_count) || fresh.observations_count <= 0) {
    problems.push("新鲜 alerts_list_series observations_count 不是正整数");
  }
  if (calBody?.ok !== true) problems.push(`校准 ok=${JSON.stringify(calBody?.ok)}（应 true）`);
  if (calBody?.schema !== DASHBOARD_CALIBER_SCHEMA) problems.push(`校准 schema=${JSON.stringify(calBody?.schema)}（应 ${DASHBOARD_CALIBER_SCHEMA}）`);
  if (calBody?.refreshed_at !== body?.refreshed_at) problems.push("校准 refreshed_at 与看板刷新时间不一致");
  if (!Number.isFinite(Date.parse(String(calBody?.calibrated_at ?? "")))) problems.push("校准 calibrated_at 不是有效时间");
  if (calBody?.checked !== body?.total) problems.push(`校准 checked=${calBody?.checked} != 看板读数总数=${body?.total}`);
  if (calBody?.matched !== calBody?.checked) problems.push(`校准 matched=${calBody?.matched} != checked=${calBody?.checked}`);
  if (calBody?.mismatched !== 0) problems.push(`校准 mismatched=${calBody?.mismatched}（应 0）`);
  if (calBody?.all_match !== true) problems.push(`校准 all_match=${JSON.stringify(calBody?.all_match)}（应 true）`);
  if (!Array.isArray(calBody?.mismatches) || calBody.mismatches.length !== 0) problems.push("校准 mismatches 应为空数组");
  if (calBody?.fresh_series_count !== fresh?.observations_count) {
    problems.push(`校准 fresh_series_count=${JSON.stringify(calBody?.fresh_series_count)} != 新鲜 alerts_list_series observations=${fresh?.observations_count}`);
  }
  if (calBody?.untracked_count !== 0) problems.push(`校准 untracked_count=${JSON.stringify(calBody?.untracked_count)}（应 0）`);
  if (!Array.isArray(calBody?.untracked_series) || calBody.untracked_series.length !== 0) {
    problems.push("校准 untracked_series 应为空数组（最新系列清单不得有看板未覆盖的系列）");
  }
  const points = Array.isArray(calBody?.points) ? calBody.points : [];
  if (points.length !== calBody?.checked) problems.push(`校准逐点列表长度 ${points.length} != checked=${calBody?.checked}`);
  for (const p of points) {
    if (p?.match !== true) {
      problems.push(`校准点 ${p?.series_key} 未判一致`);
      break;
    }
    if (p.dashboard_latest_date !== p.series_latest_date) {
      problems.push(`校准点 ${p.series_key} 看板 latest_date ${p.dashboard_latest_date} != 系列 ${p.series_latest_date}`);
      break;
    }
    if (p.dashboard_refresh_time !== p.dashboard_latest_date) {
      problems.push(`校准点 ${p.series_key} 刷新时间 ${p.dashboard_refresh_time} != latest_date ${p.dashboard_latest_date}`);
      break;
    }
  }
  for (const t of targets) {
    const keyOf = `${t.source}:${t.indicator}`;
    const point = points.find((p) => p?.series_key === keyOf);
    if (!point) {
      problems.push(`校准逐点缺 ${keyOf}`);
    } else if (point.dashboard_latest_date !== t.latest_date || point.series_latest_date !== t.latest_date || point.dashboard_refresh_time !== t.latest_date) {
      problems.push(`校准点 ${keyOf} 未与系列 latest_date=${t.latest_date} 对齐`);
    }
  }
  const readback = receipt?.calibration_readback;
  const rbCal = readback?.body?.calibration ?? {};
  if (readback?.status !== 200 || readback?.body?.ok !== true || readback?.body?.calibrated !== true) {
    problems.push("校准读回不是 calibrated=true");
  }
  if (rbCal.all_match !== true || rbCal.checked !== calBody?.checked || rbCal.matched !== calBody?.matched || rbCal.mismatched !== 0 || rbCal.calibrated_at !== calBody?.calibrated_at) {
    problems.push("校准读回结果与校准响应不一致");
  }
  const tampered = receipt?.negative_controls?.tampered_calibration;
  const tb = tampered?.body;
  if (tampered?.status !== 200 || tb?.ok !== true) problems.push("篡改校准负例回执形状不符");
  if (tb?.all_match !== false) problems.push("篡改 latest_date 负例未判 all_match=false");
  if (!(tb?.mismatched >= 1) || tb?.matched !== tb?.checked - tb?.mismatched) {
    problems.push(`篡改负例 mismatched/matched 计数不自洽：${JSON.stringify({ checked: tb?.checked, matched: tb?.matched, mismatched: tb?.mismatched })}`);
  }
  const tamperedKey = tampered?.request?.tampered?.series_key;
  const hit = (Array.isArray(tb?.mismatches) ? tb.mismatches : []).find((m) => m?.series_key === tamperedKey);
  if (!hit) {
    problems.push(`篡改负例 mismatches 未点名 ${tamperedKey}`);
  } else if (!(Array.isArray(hit.reasons) && hit.reasons.some((r) => /latest_date/.test(String(r))))) {
    problems.push("篡改负例 mismatch 未给出 latest_date 不一致原因");
  }
  return problems;
}

// acc-inv-dash-2 判据本体：FilterBar 按指标筛选看板 → 引用的格子读数带与取数一致的
// source 标识（source / source_label / KPIRow / DashboardGrid 同一口径）、latest_date 与
// 刷新时间一致；不存在指标负例返回 0 条。返回 problems（空=通过）。
function judgeDashboardFilter(receipt) {
  const problems = [];
  if (receipt?.schema !== "investment-dashboard-caliber-receipt/1") problems.push("回执 schema 不符");
  if (receipt?.receipt_date !== DASHBOARD_RECEIPT_DATE) problems.push("回执缺日期/日期不符");
  const targets = Array.isArray(receipt?.source?.alerts_list_series?.targets) ? receipt.source.alerts_list_series.targets : [];
  const fc = receipt?.filter_check;
  const reqIndicator = fc?.request?.query?.indicator;
  if (typeof reqIndicator !== "string" || !reqIndicator) {
    problems.push(`FilterBar 筛选请求缺 indicator：${JSON.stringify(fc?.request)}`);
    return problems;
  }
  const target = targets.find((t) => t?.indicator === reqIndicator);
  if (!target) {
    problems.push(`FilterBar 筛选的指标 ${reqIndicator} 不在 alerts_list_series targets 里`);
    return problems;
  }
  if (fc?.status !== 200 || fc?.method !== "GET" || !String(fc?.endpoint ?? "").startsWith("GET /api/investment-research/dashboard?")) {
    problems.push(`FilterBar 筛选回执请求形状不符：${JSON.stringify({ status: fc?.status, endpoint: fc?.endpoint })}`);
  }
  const fb = fc?.body;
  if (fb?.ok !== true) problems.push(`筛选 ok=${JSON.stringify(fb?.ok)}（应 true）`);
  if (fb?.schema !== DASHBOARD_CALIBER_SCHEMA) problems.push(`筛选 schema=${JSON.stringify(fb?.schema)}（应 ${DASHBOARD_CALIBER_SCHEMA}）`);
  if (fb?.total !== receipt?.dashboard_refresh?.body?.total) problems.push("筛选视图 total 与看板总数不一致");
  if (fb?.count !== 1) problems.push(`按指标 ${reqIndicator} 筛选应命中 1 条：count=${fb?.count}`);
  if (fb?.filter?.indicator !== reqIndicator) problems.push(`筛选回执 filter.indicator=${JSON.stringify(fb?.filter?.indicator)}（应 ${reqIndicator}）`);
  const readings = Array.isArray(fb?.readings) ? fb.readings : [];
  if (readings.length !== 1) {
    problems.push(`按指标 ${reqIndicator} 筛选返回读数 ${readings.length} 条（应 1）`);
  } else {
    const r = readings[0];
    if (r?.indicator !== target.indicator) problems.push(`引用读数 indicator=${r?.indicator} != ${target.indicator}`);
    if (r?.source !== target.source) {
      problems.push(`引用读数 source 标识=${JSON.stringify(r?.source)}（应与取数 series source=${target.source} 一致）`);
    }
    if (r?.latest_date !== target.latest_date) {
      problems.push(`引用读数 latest_date=${r?.latest_date} != 系列 latest_date=${target.latest_date}`);
    }
    if (r?.refresh_time !== target.latest_date) {
      problems.push(`引用读数 refresh_time=${r?.refresh_time} != 系列 latest_date=${target.latest_date}`);
    }
    if (typeof r?.source_label !== "string" || !r.source_label.includes("fd-daas-mcp") || !r.source_label.includes("alerts_list_series")) {
      problems.push(`引用读数 source_label 缺取数同源标识：${JSON.stringify(r?.source_label)}`);
    }
    if (r?.value_date != null && r.value_date !== target.latest_date) {
      problems.push(`引用读数 value_date=${r.value_date} != 系列 latest_date=${target.latest_date}`);
    }
  }
  const metrics = Array.isArray(fb?.kpi?.metrics) ? fb.kpi.metrics : [];
  if (metrics.length !== 1) {
    problems.push(`筛选视图 KPIRow 指标数=${metrics.length}（应 1）`);
  } else {
    const m = metrics[0];
    if (m?.hint !== `刷新时间 ${target.latest_date}`) problems.push(`筛选视图 KPIRow 刷新时间=${JSON.stringify(m?.hint)}`);
    if (m?.source !== target.source) problems.push(`筛选视图 KPIRow source=${JSON.stringify(m?.source)}（应 ${target.source}）`);
  }
  const widgets = Array.isArray(fb?.grid?.widgets) ? fb.grid.widgets : [];
  if (widgets.length !== 1) {
    problems.push(`筛选视图 DashboardGrid 格子数=${widgets.length}（应 1）`);
  } else {
    const w = widgets[0];
    if (w?.id !== `widget:${target.source}:${target.indicator}`) problems.push(`筛选视图 DashboardGrid 格子 id=${JSON.stringify(w?.id)} 不符`);
    if (w?.data?.source !== target.source) problems.push(`筛选视图 DashboardGrid 格子 source=${JSON.stringify(w?.data?.source)}（应 ${target.source}）`);
    if (w?.data?.latest_date !== target.latest_date || w?.data?.refresh_time !== target.latest_date) {
      problems.push("筛选视图 DashboardGrid 格子 latest_date/refresh_time 与系列不一致");
    }
  }
  const filters = Array.isArray(fb?.filters) ? fb.filters : [];
  if (!filters.some((f) => f?.key === "indicator") || !filters.some((f) => f?.key === "source")) {
    problems.push("筛选视图缺 indicator/source FilterBar 定义");
  }
  const absent = receipt?.negative_controls?.absent_indicator_filter;
  if (absent?.status !== 200 || absent?.body?.ok !== true || absent?.body?.count !== 0 || (absent?.body?.readings ?? []).length !== 0) {
    problems.push("不存在指标筛选负例未返回 0 条读数");
  }
  return problems;
}

function dashboardCaliberRouteHarness(service) {
  const routes = new Map();
  const app = {
    get: (p, h) => routes.set(`GET ${p}`, h),
    post: (p, h) => routes.set(`POST ${p}`, h),
  };
  registerInvestmentDashboardCaliberRoutes({ app, dashboardCaliberService: service });
  return async (method, routePath, { query = {}, body = {} } = {}) => {
    const handler = routes.get(`${method.toUpperCase()} ${routePath}`);
    if (!handler) throw new Error(`route 未注册：${method} ${routePath}`);
    let statusCode = 200;
    let json;
    const res = { status(code) { statusCode = code; return this; }, json(payload) { json = payload; return this; } };
    await handler({ query, body }, res);
    return { statusCode, body: json };
  };
}

function dashboardSeriesFromReceipt(receipt) {
  const targets = receipt.source.alerts_list_series.targets;
  return targets.map((t) => ({
    table: t.table,
    source: t.source,
    function_name: t.function_name,
    indicator: t.indicator,
    row_count: t.row_count,
    latest_date: t.latest_date,
  }));
}

function dashboardLatestFromReceipt(receipt) {
  return receipt.source.alerts_get_series_latest.targets.map((t) => ({
    indicator: t.indicator,
    source: t.source,
    rows: t.rows,
  }));
}

function dashboardCaliberAcc1() {
  const receipt = loadDashboardReceipt();
  const problems = judgeDashboardCalibration(receipt);
  if (problems.length) fail(problems.join("；"));

  // 负例自证：回执去日期 / 看板读数 latest_date 或刷新时间改错 / KPIRow 刷新时间改错 /
  // DashboardGrid 格子改错 / source 改错 / 校准判不一致 / 校准点未一致 / 篡改负例改回通过。
  const mutations = [
    ["回执去日期", (r) => { delete r.receipt_date; }],
    ["看板读数 latest_date 改错", (r) => { r.dashboard_refresh.body.target_readings[0].latest_date = "2000-01-01"; }],
    ["看板读数 refresh_time 改错", (r) => { r.dashboard_refresh.body.target_readings[0].refresh_time = "2000-01-01"; }],
    ["KPIRow 刷新时间改错", (r) => { r.dashboard_refresh.body.target_kpi_metrics[0].hint = "刷新时间 2000-01-01"; }],
    ["DashboardGrid 格子 latest_date 改错", (r) => { r.dashboard_refresh.body.target_grid_widgets[0].data.latest_date = "2000-01-01"; }],
    ["看板读数 source 改错", (r) => { r.dashboard_refresh.body.target_readings[0].source = "other"; }],
    ["校准判不一致", (r) => { r.calibration.body.all_match = false; r.calibration.body.mismatched = 1; }],
    ["校准点 match 改 false", (r) => { r.calibration.body.points[0].match = false; }],
    ["校准漏报未跟踪系列", (r) => { r.calibration.body.untracked_count = 1; }],
    ["校准 fresh_series_count 改错", (r) => { r.calibration.body.fresh_series_count = 1; }],
    ["篡改负例改回通过", (r) => {
      r.negative_controls.tampered_calibration.body.all_match = true;
      r.negative_controls.tampered_calibration.body.mismatched = 0;
      r.negative_controls.tampered_calibration.body.mismatches = [];
    }],
  ];
  for (const [name, mutate] of mutations) {
    const clone = structuredClone(receipt);
    mutate(clone);
    if (!judgeDashboardCalibration(clone).length) fail(`负例未变红：${name}仍判通过`);
  }

  // 真实现路径复跑：真实 lib + 真实 REST 路由（series/latest 均取自回执里的活取数）。
  const series = dashboardSeriesFromReceipt(receipt);
  const latest = dashboardLatestFromReceipt(receipt);
  const service = createDashboardCaliberService({ now: () => Date.parse("2026-12-28T03:00:00.000Z") });
  const call = dashboardCaliberRouteHarness(service);
  return (async () => {
    const refreshed = await call("post", "/api/investment-research/dashboard/refresh", { body: { series, latest } });
    if (refreshed.statusCode !== 200 || refreshed.body?.ok !== true) {
      fail(`真实现看板刷新失败：${JSON.stringify(refreshed.body)}`);
    }
    if (refreshed.body.total !== series.length) fail(`真实现看板读数总数=${refreshed.body.total}（应 ${series.length}）`);
    for (const t of receipt.source.alerts_list_series.targets) {
      const keyOf = `${t.source}:${t.indicator}`;
      const reading = refreshed.body.readings.find((r) => r.series_key === keyOf);
      if (!reading) fail(`真实现看板缺读数 ${keyOf}`);
      if (reading.latest_date !== t.latest_date || reading.refresh_time !== t.latest_date) {
        fail(`真实现看板 ${keyOf} latest_date/refresh_time=${reading.latest_date}/${reading.refresh_time}（系列 ${t.latest_date}）`);
      }
      if (reading.source !== t.source) fail(`真实现看板 ${keyOf} source=${reading.source}（应 ${t.source}）`);
      const metric = refreshed.body.kpi.metrics.find((m) => m.key === keyOf);
      if (!metric || metric.hint !== `刷新时间 ${t.latest_date}`) fail(`真实现 KPIRow ${keyOf} 刷新时间不符`);
      const widget = refreshed.body.grid.widgets.find((w) => w.id === `widget:${keyOf}`);
      if (!widget || widget.data.source !== t.source || widget.data.latest_date !== t.latest_date) {
        fail(`真实现 DashboardGrid ${keyOf} 格子与系列不一致`);
      }
    }
    const calibrated = await call("post", "/api/investment-research/dashboard/calibrate", { body: { series } });
    if (calibrated.statusCode !== 200 || calibrated.body?.all_match !== true || calibrated.body?.mismatched !== 0 || calibrated.body?.checked !== series.length) {
      fail(`真实现逐点校准未全中：${JSON.stringify(calibrated.body).slice(0, 300)}`);
    }
    if (calibrated.body.fresh_series_count !== series.length || calibrated.body.untracked_count !== 0 || (calibrated.body.untracked_series ?? []).length !== 0) {
      fail(`真实现校准系列集合不一致：fresh=${calibrated.body.fresh_series_count} untracked=${calibrated.body.untracked_count}（应 ${series.length}/0）`);
    }
    // 真实现负例：系列 latest_date 漂移 1 天，校准必须报不一致并点名该系列。
    const drifted = series.map((s, i) => (i === 0 ? { ...s, latest_date: "2000-01-01" } : s));
    const drift = await call("post", "/api/investment-research/dashboard/calibrate", { body: { series: drifted } });
    if (drift.statusCode !== 200 || drift.body?.all_match !== false || drift.body?.mismatched !== 1) {
      fail(`真实现漂移校准未判不一致：${JSON.stringify(drift.body).slice(0, 300)}`);
    }
    const driftKey = `${series[0].source}:${series[0].indicator}`;
    if (drift.body.mismatches?.[0]?.series_key !== driftKey) fail(`真实现漂移校准未点名 ${driftKey}`);

    const sample = receipt.dashboard_refresh.body.target_readings[0];
    return `回执 date=${receipt.receipt_date}：alerts_list_series ${receipt.source.alerts_list_series.observations_count} 个 observations 系列 → 看板 ${receipt.dashboard_refresh.body.total} 条读数；示例 ${sample.series_key} 看板 latest_date=${sample.latest_date}、refresh_time=${sample.refresh_time}、KPIRow「${receipt.dashboard_refresh.body.target_kpi_metrics[0].hint}」与系列一致；逐点校准 ${receipt.calibration.body.checked}/${receipt.calibration.body.matched} 全中；真实现 lib+路由复跑一致，漂移 1 天负例判红；负例（去日期/改 latest_date/改刷新时间/改格子/改 source/校准判不一致）均判红`;
  })();
}

function dashboardCaliberAcc2() {
  const receipt = loadDashboardReceipt();
  const problems = judgeDashboardFilter(receipt);
  if (problems.length) fail(problems.join("；"));

  // 负例自证：引用读数 source 改错 / source_label 去取数标识 / latest_date 改错 /
  // 筛选计数改错 / KPIRow 丢刷新时间 / Grid 丢 source / 不存在指标负例改成有结果。
  const mutations = [
    ["筛选读数 source 改错", (r) => { r.filter_check.body.readings[0].source = "other"; }],
    ["筛选读数 source_label 去取数标识", (r) => { r.filter_check.body.readings[0].source_label = "manual"; }],
    ["筛选读数 latest_date 改错", (r) => { r.filter_check.body.readings[0].latest_date = "2000-01-01"; }],
    ["筛选计数改错", (r) => { r.filter_check.body.count = 2; }],
    ["筛选视图 KPIRow 刷新时间改错", (r) => { r.filter_check.body.kpi.metrics[0].hint = "—"; }],
    ["筛选视图 Grid source 改错", (r) => { r.filter_check.body.grid.widgets[0].data.source = "other"; }],
    ["不存在指标负例改成有结果", (r) => { r.negative_controls.absent_indicator_filter.body.count = 1; }],
  ];
  for (const [name, mutate] of mutations) {
    const clone = structuredClone(receipt);
    mutate(clone);
    if (!judgeDashboardFilter(clone).length) fail(`负例未变红：${name}仍判通过`);
  }

  const reqIndicator = receipt.filter_check.request.query.indicator;
  const target = receipt.source.alerts_list_series.targets.find((t) => t.indicator === reqIndicator);
  const series = dashboardSeriesFromReceipt(receipt);
  const latest = dashboardLatestFromReceipt(receipt);
  const service = createDashboardCaliberService({ now: () => Date.parse("2026-12-28T03:00:00.000Z") });
  const call = dashboardCaliberRouteHarness(service);
  return (async () => {
    const refreshed = await call("post", "/api/investment-research/dashboard/refresh", { body: { series, latest } });
    if (refreshed.statusCode !== 200 || refreshed.body?.ok !== true) fail(`真实现看板刷新失败：${JSON.stringify(refreshed.body)}`);
    const filtered = await call("get", "/api/investment-research/dashboard", { query: { indicator: reqIndicator } });
    if (filtered.statusCode !== 200 || filtered.body?.ok !== true) {
      fail(`真实现 FilterBar 筛选失败：${JSON.stringify(filtered.body)}`);
    }
    if (filtered.body.count !== 1) fail(`真实现按指标 ${reqIndicator} 筛选命中 ${filtered.body.count} 条（应 1）`);
    const reading = filtered.body.readings[0];
    if (reading.indicator !== target.indicator) fail(`真实现筛选读数 indicator=${reading.indicator}`);
    if (reading.source !== target.source) fail(`真实现筛选读数 source=${reading.source}（应取数 source=${target.source}）`);
    if (reading.latest_date !== target.latest_date || reading.refresh_time !== target.latest_date) {
      fail(`真实现筛选读数 latest_date/refresh_time=${reading.latest_date}/${reading.refresh_time}（系列 ${target.latest_date}）`);
    }
    if (!String(reading.source_label).includes("fd-daas-mcp") || !String(reading.source_label).includes("alerts_list_series")) {
      fail(`真实现筛选读数 source_label 缺取数同源标识：${reading.source_label}`);
    }
    const metric = filtered.body.kpi.metrics[0];
    if (!metric || metric.hint !== `刷新时间 ${target.latest_date}` || metric.source !== target.source) {
      fail(`真实现筛选视图 KPIRow 刷新时间/source 不符：${JSON.stringify(metric)}`);
    }
    const widget = filtered.body.grid.widgets[0];
    if (!widget || widget.data.source !== target.source || widget.data.latest_date !== target.latest_date) {
      fail(`真实现筛选视图 DashboardGrid 格子与系列不一致：${JSON.stringify(widget)}`);
    }
    const bySource = await call("get", "/api/investment-research/dashboard", { query: { source: target.source } });
    const expectedBySource = series.filter((s) => s.source === target.source).length;
    if (bySource.statusCode !== 200 || bySource.body?.count !== expectedBySource) {
      fail(`真实现按来源筛选命中 ${bySource.body?.count} 条（应 ${expectedBySource}）`);
    }
    for (const r of bySource.body.readings ?? []) {
      if (r.source !== target.source || typeof r.source_label !== "string" || !r.source_label.includes("alerts_list_series")) {
        fail(`真实现按来源筛选读数 source 标识不符：${JSON.stringify(r)}`);
      }
    }
    const absent = await call("get", "/api/investment-research/dashboard", { query: { indicator: "000000_nonexistent" } });
    if (absent.statusCode !== 200 || absent.body?.count !== 0) {
      fail(`真实现不存在指标筛选返回 count=${absent.body?.count}（应 0）`);
    }
    const badFilter = await call("get", "/api/investment-research/dashboard", { query: { indicator: 42 } });
    if (badFilter.statusCode !== 400 || badFilter.body?.error?.code !== "INVALID_FILTER") {
      fail(`真实现非法筛选未回 400 INVALID_FILTER：${JSON.stringify(badFilter.body)}`);
    }

    const cited = receipt.filter_check.body.readings[0];
    return `回执 date=${receipt.receipt_date}：FilterBar 按指标 ${reqIndicator} 筛选看板命中 1 条，引用读数 ${cited.series_key} 带 source=${cited.source}、source_label=「${cited.source_label}」、latest_date=${cited.latest_date}、刷新时间=${cited.refresh_time}（与 alerts_list_series 系列一致）；真实现 lib+路由复跑筛选/按来源筛选/不存在指标 0 条/非法筛选 400 INVALID_FILTER 全过；负例（改 source/去标识/改 latest_date/改计数/丢刷新时间/丢 Grid source）均判红`;
  })();
}


// ── us-inv-readonly-write-guard（openspec: investment-research-readonly-write-guard）──
// acc-inv-ro-1：只读凭证调 alerts_list_series 查询系列并读订阅告警状态成功，且全程无写入副作用。
// acc-inv-ro-2：同一只读凭证发起任一写入（新建/评估订阅、MCP 写工具）被拒绝，明确提示
// 「写入需要单独授权」，拒绝回执带日期 + 错误码 + 响应文本。
function loadReadonlyGuardReceipt() {
  let receipt;
  try {
    receipt = load(READONLY_GUARD_RECEIPT_FILE);
  } catch (e) {
    fail(`只读守卫回执读不出：${e?.message ?? e}`);
  }
  if (!receipt || typeof receipt !== "object") fail("只读守卫回执不是对象");
  return receipt;
}

function judgeReadonlyGuardReadReceipt(receipt) {
  const problems = [];
  if (receipt?.schema !== "investment-readonly-write-guard-receipt/1") {
    problems.push(`schema=${JSON.stringify(receipt?.schema)}（应 investment-readonly-write-guard-receipt/1）`);
  }
  if (receipt?.story !== READONLY_GUARD_STORY) {
    problems.push(`story=${JSON.stringify(receipt?.story)}（应 ${READONLY_GUARD_STORY}）`);
  }
  if (receipt?.receipt_date !== READONLY_GUARD_RECEIPT_DATE) {
    problems.push(`receipt_date=${JSON.stringify(receipt?.receipt_date)}（应 ${READONLY_GUARD_RECEIPT_DATE}：带日期回执）`);
  }
  if (!Number.isFinite(Date.parse(String(receipt?.captured_at ?? "")))) problems.push("captured_at 不是有效时间");

  const credential = receipt?.credential ?? {};
  if (credential.scope !== "read" || credential.write_authorized !== false) {
    problems.push(`credential=${JSON.stringify({ scope: credential.scope, write_authorized: credential.write_authorized })}（应是默认只读凭证）`);
  }

  const listed = receipt?.read_path?.alerts_list_series ?? {};
  const req = listed.request ?? {};
  const resp = listed.response ?? {};
  if (listed.status !== 200) problems.push(`alerts_list_series HTTP 状态=${JSON.stringify(listed.status)}（应 200）`);
  if (req.tool !== "alerts_list_series") problems.push(`读取请求 tool=${JSON.stringify(req.tool)}（应 alerts_list_series）`);
  if (!req.grant || req.grant.scope !== "read" || req.grant.write_authorized !== false) {
    problems.push(`读取请求 grant=${JSON.stringify(req.grant)}（应只读凭证）`);
  }
  if (resp.ok !== true) problems.push(`alerts_list_series ok=${JSON.stringify(resp.ok)}（应 true）`);
  if (resp.schema !== READONLY_GUARD_SCHEMA) {
    problems.push(`alerts_list_series schema=${JSON.stringify(resp.schema)}（应 ${READONLY_GUARD_SCHEMA}）`);
  }
  if (resp.read_only !== true || resp.write_authorized !== false || resp.scope !== "read") {
    problems.push(`alerts_list_series 守卫标记=${JSON.stringify({ read_only: resp.read_only, write_authorized: resp.write_authorized, scope: resp.scope })}（应只读放行）`);
  }
  if (resp.write_side_effects !== false) problems.push(`alerts_list_series write_side_effects=${JSON.stringify(resp.write_side_effects)}（应 false）`);
  if (resp.executed !== true || resp.upstream_called !== true) {
    problems.push("alerts_list_series 未真正执行/未调用上游");
  }
  const summary = resp.result_summary ?? {};
  if (!Number.isInteger(summary.series_count) || summary.series_count <= 0) {
    problems.push(`alerts_list_series series_count=${JSON.stringify(summary.series_count)}（应正整数）`);
  }
  if (!Number.isInteger(summary.observations_count) || summary.observations_count <= 0) {
    problems.push(`alerts_list_series observations_count=${JSON.stringify(summary.observations_count)}（应正整数）`);
  }
  if (summary.isError !== false) problems.push(`alerts_list_series isError=${JSON.stringify(summary.isError)}（应 false）`);
  const target = summary.target ?? {};
  if (typeof target.indicator !== "string" || !target.indicator) problems.push("目标系列缺 indicator");
  if (typeof target.source !== "string" || !target.source) problems.push("目标系列缺 source");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(target.latest_date ?? ""))) {
    problems.push(`目标系列 latest_date=${JSON.stringify(target.latest_date)}（应 YYYY-MM-DD）`);
  }
  const seriesKey = target.source && target.indicator ? `${target.source}:${target.indicator}` : null;

  const st = receipt?.read_path?.subscription_status ?? {};
  const stResp = st.response ?? {};
  if (st.status !== 200) problems.push(`订阅状态读取 HTTP 状态=${JSON.stringify(st.status)}（应 200）`);
  if (stResp.ok !== true || stResp.schema !== READONLY_GUARD_SCHEMA) {
    problems.push("订阅状态读取响应 ok/schema 不符");
  }
  if (stResp.read_only !== true || stResp.write_authorized !== false || stResp.scope !== "read") {
    problems.push("订阅状态读取未按只读凭证放行");
  }
  if (stResp.write_side_effects !== false) problems.push(`订阅状态读取 write_side_effects=${JSON.stringify(stResp.write_side_effects)}（应 false）`);
  if (stResp.state_unchanged !== true) problems.push("订阅状态读取未标记 state_unchanged=true");
  if (JSON.stringify(stResp.state_before) !== JSON.stringify(stResp.state_after)) {
    problems.push("订阅状态读取前后快照不一致");
  }
  const statusBody = stResp.result ?? {};
  if (statusBody.ok !== true) problems.push(`订阅状态读取 result.ok=${JSON.stringify(statusBody.ok)}（应 true）`);
  const entry = (Array.isArray(statusBody.series) ? statusBody.series : []).find((s) => s?.series_key === seriesKey);
  if (!entry) {
    problems.push(`订阅状态读取缺目标系列 ${seriesKey} 的告警状态`);
  } else {
    if (entry.alert_status !== "normal" && entry.alert_status !== "alerting") {
      problems.push(`订阅状态 alert_status=${JSON.stringify(entry.alert_status)}（应 normal/alerting）`);
    }
    if (!Number.isInteger(entry.trigger_count) || entry.trigger_count < 0) {
      problems.push(`订阅状态 trigger_count=${JSON.stringify(entry.trigger_count)}（应非负整数）`);
    }
    const setupSubId = receipt?.setup?.separate_authorization_subscribe?.response?.result?.subscription_id;
    if (!Array.isArray(entry.subscription_ids) || !entry.subscription_ids.length) {
      problems.push("订阅状态缺 subscription_ids");
    } else if (!setupSubId || !entry.subscription_ids.includes(setupSubId)) {
      problems.push(`订阅状态 subscription_ids=${JSON.stringify(entry.subscription_ids)} 未含 ${setupSubId}`);
    }
  }

  // 单独写授权对照：写授权存在时新建订阅成功（证明写入不是硬编码全拒，而是需单独授权）。
  const setup = receipt?.setup?.separate_authorization_subscribe ?? {};
  const setupResp = setup.response ?? {};
  if (setup.status !== 200 || setupResp.ok !== true) problems.push("单独写授权建订阅未成功（对照缺失）");
  if (setupResp.write_authorized !== true || setupResp.scope !== "write") {
    problems.push("单独写授权建订阅响应未标记 write_authorized=true");
  }
  if (!setup.grant?.authorization_id || setupResp.authorization_id !== setup.grant.authorization_id) {
    problems.push("单独写授权缺 authorization_id 或响应未回显");
  }
  const setupSubId = setupResp?.result?.subscription_id;
  if (typeof setupSubId !== "string" || !/^sub_\S+$/.test(setupSubId)) {
    problems.push(`单独写授权建订阅缺 subscription_id：${JSON.stringify(setupSubId)}`);
  }

  const rp = receipt?.read_path ?? {};
  if (rp.state_unchanged !== true) problems.push("读路径 state_unchanged 不是 true");
  if (JSON.stringify(rp.state_before) !== JSON.stringify(rp.state_after)) problems.push("读路径 state_before/state_after 不一致");
  if (rp.ledger_events_before !== rp.ledger_events_after) problems.push("读路径账本事件数变化（有写入副作用）");
  if (rp.deliveries_before !== rp.deliveries_after) problems.push("读路径投递数变化（有写入副作用）");
  if (rp.write_side_effects !== false) problems.push("读路径 write_side_effects 不是 false");
  return problems;
}

function judgeReadonlyGuardDenialReceipt(receipt) {
  const problems = [];
  if (receipt?.schema !== "investment-readonly-write-guard-receipt/1") {
    problems.push(`schema=${JSON.stringify(receipt?.schema)}（应 investment-readonly-write-guard-receipt/1）`);
  }
  if (receipt?.story !== READONLY_GUARD_STORY) problems.push(`story=${JSON.stringify(receipt?.story)}（应 ${READONLY_GUARD_STORY}）`);
  if (receipt?.receipt_date !== READONLY_GUARD_RECEIPT_DATE) {
    problems.push(`receipt_date=${JSON.stringify(receipt?.receipt_date)}（应 ${READONLY_GUARD_RECEIPT_DATE}）`);
  }
  if (!Number.isFinite(Date.parse(String(receipt?.captured_at ?? "")))) problems.push("captured_at 不是有效时间");
  const credential = receipt?.credential ?? {};
  if (credential.scope !== "read" || credential.write_authorized !== false) {
    problems.push("拒绝场景的凭证不是只读凭证");
  }

  const wd = receipt?.write_denials ?? {};
  const attempts = Array.isArray(wd.attempts) ? wd.attempts : [];
  if (attempts.length < 2) problems.push(`write_denials.attempts 数量=${attempts.length}（应至少 2 条写入尝试）`);
  if (!attempts.some((a) => a?.kind === "rest")) problems.push("缺 REST 写入被拒尝试");
  if (!attempts.some((a) => a?.kind === "mcp_tool")) problems.push("缺 MCP 写工具被拒尝试");

  for (const [i, attempt] of attempts.entries()) {
    const label = `${attempt?.action ?? `attempts[${i}]`}`;
    if (attempt?.status !== 403) problems.push(`${label} HTTP 状态=${JSON.stringify(attempt?.status)}（应 403）`);
    const body = attempt?.body ?? {};
    if (body.ok !== false) problems.push(`${label} body.ok=${JSON.stringify(body.ok)}（应 false）`);
    if (body.error?.code !== WRITE_REQUIRES_AUTHORIZATION) {
      problems.push(`${label} error.code=${JSON.stringify(body.error?.code)}（应 ${WRITE_REQUIRES_AUTHORIZATION}）`);
    }
    if (!String(body.error?.message ?? "").includes(READONLY_DENIAL_MESSAGE)) {
      problems.push(`${label} error.message 未提示「${READONLY_DENIAL_MESSAGE}」：${JSON.stringify(body.error?.message)}`);
    }
    const denial = attempt?.denial ?? body.denial ?? {};
    if (denial.schema !== READONLY_DENIAL_SCHEMA) {
      problems.push(`${label} denial.schema=${JSON.stringify(denial.schema)}（应 ${READONLY_DENIAL_SCHEMA}）`);
    }
    if (denial.receipt_date !== READONLY_GUARD_RECEIPT_DATE) {
      problems.push(`${label} denial.receipt_date=${JSON.stringify(denial.receipt_date)}（应 ${READONLY_GUARD_RECEIPT_DATE}）`);
    }
    if (!Number.isFinite(Date.parse(String(denial.denied_at ?? "")))) problems.push(`${label} denial.denied_at 不是有效时间`);
    if (denial.credential_scope !== "read") problems.push(`${label} denial.credential_scope=${JSON.stringify(denial.credential_scope)}（应 read）`);
    if (denial.error?.code !== WRITE_REQUIRES_AUTHORIZATION) problems.push(`${label} denial.error.code 不符`);
    if (!String(denial.error?.message ?? "").includes(READONLY_DENIAL_MESSAGE)) {
      problems.push(`${label} denial.error.message 未提示「${READONLY_DENIAL_MESSAGE}」`);
    }
    const responseText = String(denial.response_text ?? "");
    if (!responseText.includes(WRITE_REQUIRES_AUTHORIZATION) || !responseText.includes(READONLY_DENIAL_MESSAGE)) {
      problems.push(`${label} denial.response_text 缺错误码或「${READONLY_DENIAL_MESSAGE}」：${JSON.stringify(responseText)}`);
    }
    if (denial.executed !== false || denial.upstream_called !== false) {
      problems.push(`${label} 拒绝回执未标 executed=false/upstream_called=false`);
    }
    if (denial.side_effects?.wrote !== false) problems.push(`${label} 拒绝回执未标 side_effects.wrote=false`);
    if (attempt?.kind === "mcp_tool") {
      if (typeof attempt.tool !== "string" || !attempt.tool) problems.push(`${label} 缺被拒写工具名`);
      if (attempt.upstream_called !== false) problems.push(`${label} upstream_called 不是 false`);
      if (attempt.upstream_calls_delta !== 0) problems.push(`${label} upstream_calls_delta=${JSON.stringify(attempt.upstream_calls_delta)}（应 0）`);
    }
  }

  if (wd.state_unchanged !== true) problems.push("拒绝写入后 state_unchanged 不是 true");
  if (JSON.stringify(wd.state_before) !== JSON.stringify(wd.state_after)) problems.push("拒绝写入前后订阅状态快照不一致");
  if (wd.ledger_events_before !== wd.ledger_events_after) problems.push("拒绝写入后账本事件数变化");
  if (wd.deliveries_before !== wd.deliveries_after) problems.push("拒绝写入后投递数变化");

  const logged = wd.denials_logged ?? {};
  const loggedBody = logged.body ?? {};
  if (logged.status !== 200) problems.push(`拒绝回执列表 HTTP 状态=${JSON.stringify(logged.status)}（应 200）`);
  if (loggedBody.ok !== true) problems.push("拒绝回执列表 ok 不是 true");
  if (!Number.isInteger(loggedBody.count) || loggedBody.count < attempts.length) {
    problems.push(`拒绝回执列表 count=${JSON.stringify(loggedBody.count)}（应 >= ${attempts.length}）`);
  }
  const loggedRows = Array.isArray(loggedBody.denials) ? loggedBody.denials : [];
  if (loggedRows.length < attempts.length) problems.push("拒绝回执列表条目数不足");
  for (const row of loggedRows) {
    if (row?.receipt_date !== READONLY_GUARD_RECEIPT_DATE) problems.push(`拒绝回执列表条目日期不符：${JSON.stringify(row?.receipt_date)}`);
    if (row?.error?.code !== WRITE_REQUIRES_AUTHORIZATION) problems.push("拒绝回执列表条目错误码不符");
    if (!String(row?.error?.message ?? "").includes(READONLY_DENIAL_MESSAGE)) problems.push("拒绝回执列表条目缺「写入需要单独授权」提示");
    if (!String(row?.response_text ?? "").includes(WRITE_REQUIRES_AUTHORIZATION) ||
        !String(row?.response_text ?? "").includes(READONLY_DENIAL_MESSAGE)) {
      problems.push("拒绝回执列表条目 response_text 缺错误码或提示");
    }
    if (row?.executed !== false || row?.upstream_called !== false) problems.push("拒绝回执列表条目未标未执行");
  }
  const loggedIds = new Set(loggedRows.map((row) => row?.id));
  for (const attempt of attempts) {
    const id = attempt?.denial?.id ?? attempt?.body?.denial?.id;
    if (id && !loggedIds.has(id)) problems.push(`拒绝回执列表缺 ${id}`);
  }
  return problems;
}

function readonlyGuardRouteHarness({ toolInvoker } = {}) {
  const guard = createReadOnlyGuard({ now: () => Date.parse("2026-12-29T12:00:00.000Z") });
  const ledger = [];
  const deliveries = [];
  let n = 0;
  const service = createReadonlySubscriptionService({
    now: () => Date.parse("2026-12-29T12:00:00.000Z"),
    newId: (prefix) => `${prefix}_${++n}`,
    recordAlert: async (message) => {
      ledger.push(message);
      return { ok: true, messageId: `msg-${message.id}`, created: true, occurrences: 1 };
    },
    deliver: async (message, channels) => {
      deliveries.push({ message, channels });
      return {
        overallSuccess: true,
        results: channels.map((channelId) => ({ success: true, channelId, messageId: message.id, persisted: true })),
      };
    },
  });
  const routes = new Map();
  const app = {
    get: (p, h) => { routes.set(`GET ${p}`, h); },
    post: (p, h) => { routes.set(`POST ${p}`, h); },
  };
  registerInvestmentReadonlyGuardRoutes({
    app,
    readonlyGuard: guard,
    alertSubscriptionService: service,
    toolInvoker,
  });
  const call = async (method, p, { query = {}, body = {} } = {}) => {
    const handler = routes.get(`${method.toUpperCase()} ${p}`);
    if (!handler) throw new Error(`route 未注册：${method} ${p}`);
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    await handler({ query, body, headers: {} }, res);
    return { statusCode, body: json };
  };
  return { call, guard, service, ledger, deliveries };
}

function readonlyGuardAcc1() {
  const receipt = loadReadonlyGuardReceipt();
  const problems = judgeReadonlyGuardReadReceipt(receipt);
  if (problems.length) fail(problems.join("；"));

  const mutations = [
    ["回执去日期", (r) => { r.receipt_date = ""; }],
    ["凭证改成可写", (r) => { r.credential.write_authorized = true; }],
    ["系列读取改成非只读", (r) => { r.read_path.alerts_list_series.response.read_only = false; }],
    ["系列读取标有写入副作用", (r) => { r.read_path.alerts_list_series.response.write_side_effects = true; }],
    ["系列数清零", (r) => { r.read_path.alerts_list_series.response.result_summary.series_count = 0; }],
    ["观测系列数清零", (r) => { r.read_path.alerts_list_series.response.result_summary.observations_count = 0; }],
    ["缺目标系列", (r) => { r.read_path.alerts_list_series.response.result_summary.target = {}; }],
    ["订阅状态读取标有副作用", (r) => { r.read_path.subscription_status.response.write_side_effects = true; }],
    ["订阅状态快照前后不一致", (r) => { r.read_path.subscription_status.response.state_after.subscription_count += 1; }],
    ["订阅状态缺系列", (r) => { r.read_path.subscription_status.response.result.series = []; }],
    ["订阅状态 alert_status 非法", (r) => { r.read_path.subscription_status.response.result.series[0].alert_status = "unknown"; }],
    ["读路径 state_unchanged 改 false", (r) => { r.read_path.state_unchanged = false; }],
    ["读路径账本事件数变化", (r) => { r.read_path.ledger_events_after = 1; }],
    ["读路径投递数变化", (r) => { r.read_path.deliveries_after = 1; }],
    ["缺单独写授权对照", (r) => { r.setup.separate_authorization_subscribe.response.write_authorized = false; }],
    ["单独写授权缺 authorization_id", (r) => { r.setup.separate_authorization_subscribe.response.authorization_id = null; }],
    ["单独写授权缺订阅标识", (r) => { r.setup.separate_authorization_subscribe.response.result.subscription_id = ""; }],
  ];
  for (const [name, mutate] of mutations) {
    const clone = structuredClone(receipt);
    mutate(clone);
    if (!judgeReadonlyGuardReadReceipt(clone).length) fail(`负例未变红：${name}仍判通过`);
  }

  return (async () => {
    const target = receipt.read_path.alerts_list_series.response.result_summary.target;
    const invoked = [];
    const h = readonlyGuardRouteHarness({
      toolInvoker: async (tool, args) => {
        invoked.push({ tool, args });
        return {
          structuredContent: {
            series: [{ table: "observations", indicator: target.indicator, source: target.source, latest_date: target.latest_date }],
          },
        };
      },
    });
    const list = await h.call("post", "/api/investment-research/readonly-guard/tools/call", {
      body: { tool: "alerts_list_series", arguments: {}, grant: { scope: "read" } },
    });
    if (list.statusCode !== 200 || list.body?.ok !== true || list.body?.read_only !== true || list.body?.write_side_effects !== false) {
      fail(`真实现只读列系列失败：${JSON.stringify(list.body).slice(0, 300)}`);
    }
    if (invoked.length !== 1 || invoked[0].tool !== "alerts_list_series") fail("真实现只读列系列未调用注入的上游");

    const setup = await h.call("post", "/api/investment-research/readonly-guard/alert-subscriptions", {
      body: {
        series: { indicator: target.indicator, source: target.source },
        rule: { type: "stale", max_age_days: 7 },
        channels: ["inbox"],
        grant: { scope: "write", write_authorized: true, authorization_id: "authz-replay-1" },
      },
    });
    if (setup.statusCode !== 200 || setup.body?.ok !== true || setup.body?.write_authorized !== true) {
      fail(`真实现单独写授权建订阅失败：${JSON.stringify(setup.body).slice(0, 300)}`);
    }
    const subId = setup.body?.result?.subscription_id;
    if (!/^sub_\S+$/.test(String(subId ?? ""))) fail(`真实现建订阅缺 subscription_id：${JSON.stringify(subId)}`);

    const status = await h.call("get", "/api/investment-research/readonly-guard/alert-subscriptions/status", {
      query: { indicator: target.indicator, source: target.source },
    });
    if (status.statusCode !== 200 || status.body?.ok !== true || status.body?.read_only !== true ||
        status.body?.write_side_effects !== false || status.body?.state_unchanged !== true) {
      fail(`真实现只读读订阅状态失败：${JSON.stringify(status.body).slice(0, 300)}`);
    }
    const seriesKey = `${target.source}:${target.indicator}`;
    const entry = (status.body?.result?.series ?? []).find((s) => s?.series_key === seriesKey);
    if (!entry || !Array.isArray(entry.subscription_ids) || !entry.subscription_ids.includes(subId)) {
      fail(`真实现只读读订阅状态缺 ${seriesKey}/${subId}`);
    }
    if (typeof entry.alert_status !== "string" || !entry.alert_status) fail("真实现只读读订阅状态缺 alert_status");
    if (h.ledger.length !== 0 || h.deliveries.length !== 0) fail("真实现只读读路径产生了账本/投递写入");

    return `回执 date=${receipt.receipt_date}：只读凭证经守卫调 alerts_list_series 返回 ${receipt.read_path.alerts_list_series.response.result_summary.series_count} 个系列（observations ${receipt.read_path.alerts_list_series.response.result_summary.observations_count} 个，目标 ${seriesKey} latest_date=${target.latest_date}）；读订阅告警状态 ${status.body.result.series[0].alert_status} 且读前后状态/账本/投递不变（write_side_effects=false）；单独写授权建订阅 ${subId} 成功对照；真实现 lib+路由复跑一致；负例（去日期/改凭证/非只读/副作用/缺系列/快照不一致/账本变化/缺授权对照）均判红`;
  })();
}

function readonlyGuardAcc2() {
  const receipt = loadReadonlyGuardReceipt();
  const problems = judgeReadonlyGuardDenialReceipt(receipt);
  if (problems.length) fail(problems.join("；"));

  const mutations = [
    ["回执去日期", (r) => { r.receipt_date = ""; }],
    ["拒绝 HTTP 改 200", (r) => { r.write_denials.attempts[0].status = 200; }],
    ["错误码改错", (r) => { r.write_denials.attempts[0].body.error.code = "FORBIDDEN"; }],
    ["提示文案改错", (r) => { r.write_denials.attempts[0].body.error.message = "denied"; }],
    ["拒绝回执 response_text 去提示", (r) => { r.write_denials.attempts[0].denial.response_text = "{}"; }],
    ["拒绝回执标已执行", (r) => { r.write_denials.attempts[0].denial.executed = true; }],
    ["拒绝回执标已调上游", (r) => { r.write_denials.attempts[0].denial.upstream_called = true; }],
    ["拒绝回执缺日期", (r) => { r.write_denials.attempts[0].denial.receipt_date = ""; }],
    ["拒绝后状态变化", (r) => { r.write_denials.state_after.subscription_count += 1; }],
    ["拒绝后 state_unchanged 改 false", (r) => { r.write_denials.state_unchanged = false; }],
    ["拒绝后账本事件数变化", (r) => { r.write_denials.ledger_events_after = 1; }],
    ["拒绝回执列表缺条目", (r) => { r.write_denials.denials_logged.body.denials = []; }],
    ["写工具尝试标调过上游", (r) => {
      const toolAttempt = r.write_denials.attempts.find((a) => a.kind === "mcp_tool");
      if (toolAttempt) toolAttempt.upstream_calls_delta = 1;
    }],
    ["删除写工具尝试", (r) => { r.write_denials.attempts = r.write_denials.attempts.filter((a) => a.kind !== "mcp_tool"); }],
  ];
  for (const [name, mutate] of mutations) {
    const clone = structuredClone(receipt);
    mutate(clone);
    if (!judgeReadonlyGuardDenialReceipt(clone).length) fail(`负例未变红：${name}仍判通过`);
  }

  return (async () => {
    const target = receipt.read_path.alerts_list_series.response.result_summary.target;
    const invoked = [];
    const h = readonlyGuardRouteHarness({
      toolInvoker: async (tool, args) => {
        invoked.push({ tool, args });
        return { ok: true };
      },
    });
    const deniedCreate = await h.call("post", "/api/investment-research/readonly-guard/alert-subscriptions", {
      body: { series: { indicator: target.indicator, source: target.source }, grant: { scope: "read" } },
    });
    if (deniedCreate.statusCode !== 403 || deniedCreate.body?.error?.code !== WRITE_REQUIRES_AUTHORIZATION ||
        !String(deniedCreate.body?.error?.message).includes(READONLY_DENIAL_MESSAGE)) {
      fail(`真实现只读写_建订阅未按预期拒绝：${JSON.stringify(deniedCreate.body).slice(0, 300)}`);
    }
    if (h.service.list().count !== 0) fail("真实现被拒新建订阅仍落库");

    const deniedEval = await h.call("post", "/api/investment-research/readonly-guard/alert-subscriptions/evaluate", {
      body: { series: { indicator: target.indicator, source: target.source }, latest_date: target.latest_date, as_of: "2026-12-29" },
    });
    if (deniedEval.statusCode !== 403 || deniedEval.body?.error?.code !== WRITE_REQUIRES_AUTHORIZATION) {
      fail(`真实现只读评估订阅未按预期拒绝：${JSON.stringify(deniedEval.body).slice(0, 300)}`);
    }
    if (h.ledger.length !== 0 || h.deliveries.length !== 0 || h.service.deliveryLog().count !== 0) {
      fail("真实现被拒评估产生账本/投递写入");
    }

    const deniedTool = await h.call("post", "/api/investment-research/readonly-guard/tools/call", {
      body: { tool: "alerts_create_alert_rule", arguments: { name: "demo" }, grant: { scope: "read" } },
    });
    if (deniedTool.statusCode !== 403 || deniedTool.body?.error?.code !== WRITE_REQUIRES_AUTHORIZATION ||
        !String(deniedTool.body?.error?.message).includes(READONLY_DENIAL_MESSAGE)) {
      fail(`真实现只读写工具未按预期拒绝：${JSON.stringify(deniedTool.body).slice(0, 300)}`);
    }
    if (invoked.length !== 0) fail(`真实现写工具被拒后仍调用上游 ${invoked.length} 次`);

    const logged = await h.call("get", "/api/investment-research/readonly-guard/denials", {
      query: { receipt_date: "2026-12-29" },
    });
    if (logged.statusCode !== 200 || logged.body?.count !== 3 ||
        !logged.body.denials.every((d) => d.error.code === WRITE_REQUIRES_AUTHORIZATION &&
          String(d.response_text).includes(READONLY_DENIAL_MESSAGE) && d.receipt_date === "2026-12-29")) {
      fail(`真实现拒绝回执列表不符：${JSON.stringify(logged.body).slice(0, 300)}`);
    }

    const allowed = await h.call("post", "/api/investment-research/readonly-guard/alert-subscriptions", {
      body: {
        series: { indicator: target.indicator, source: target.source },
        grant: { scope: "write", write_authorized: true, authorization_id: "authz-replay-2" },
      },
    });
    if (allowed.statusCode !== 200 || allowed.body?.write_authorized !== true) {
      fail(`真实现单独写授权对照未放行：${JSON.stringify(allowed.body).slice(0, 300)}`);
    }

    const attempts = receipt.write_denials.attempts;
    return `回执 date=${receipt.receipt_date}：只读凭证发起 ${attempts.length} 条写入（新建订阅/评估订阅/MCP 写工具）全部 403 ${WRITE_REQUIRES_AUTHORIZATION}，提示「${READONLY_DENIAL_MESSAGE}」，拒绝回执含日期/错误码/响应文本且 executed=false、upstream_called=false；订阅状态/账本/投递不变；真实现 lib+路由复跑拒绝成立且不触达服务/上游，单独写授权才放行；负例（去日期/改状态/改错误码/改提示/去响应文本/标已执行/状态变化/删写工具尝试）均判红`;
  })();
}

// ── us-inv-alert-subscribe（openspec: investment-research-alert-subscribe）──
// acc-inv-alert-1：给定 fd-daas-mcp 已接入且 alerts_list_series 可列出目标系列，
// 对指定系列建订阅返回订阅标识；系列异常时经平台统一通知路径推送且推送带系列标识，
// 回执为带日期的结构化订阅回执（subscription_id + trigger 记录 + 账本/站内信）。
// acc-inv-alert-2：已有订阅时读回每个订阅系列的当前告警状态（normal→alerting），
// 回执为带日期的状态读取回执。
const ALERT_SUB_SERIES_KEY = (indicator, source) => (source ? `${source}:${indicator}` : indicator);

function loadAlertSubscribeReceipt() {
  let receipt;
  try {
    receipt = load(ALERT_SUB_RECEIPT_FILE);
  } catch (e) {
    fail(`告警订阅回执读不出：${e?.message ?? e}`);
  }
  if (!receipt || typeof receipt !== "object") fail("告警订阅回执不是对象");
  return receipt;
}

// acc-inv-alert-1 判据本体：订阅回执必须带日期、有订阅 id、有触发记录、推送带系列标识且
// 真实送达（账本先行 + 站内信落库）。返回 problems 数组（空=通过）。
function judgeAlertSubscribeReceipt(receipt) {
  const problems = [];
  if (receipt?.schema !== "investment-alert-subscribe-receipt/1") {
    problems.push(`schema=${JSON.stringify(receipt?.schema)}（应 investment-alert-subscribe-receipt/1）`);
  }
  if (receipt?.story !== ALERT_SUB_STORY) problems.push(`story=${JSON.stringify(receipt?.story)}（应 ${ALERT_SUB_STORY}）`);
  if (receipt?.receipt_date !== ALERT_SUB_RECEIPT_DATE) {
    problems.push(`receipt_date=${JSON.stringify(receipt?.receipt_date)}（应 ${ALERT_SUB_RECEIPT_DATE}：带日期回执）`);
  }
  if (!Number.isFinite(Date.parse(String(receipt?.captured_at ?? "")))) problems.push("captured_at 不是有效时间");

  const listed = receipt?.source?.alerts_list_series ?? {};
  const target = listed?.target ?? {};
  if (!Number.isInteger(listed?.series_count) || listed.series_count <= 0) {
    problems.push(`source.alerts_list_series.series_count=${JSON.stringify(listed?.series_count)}（应是正整数，真实列表）`);
  }
  if (typeof target?.indicator !== "string" || !target.indicator) problems.push("source.alerts_list_series.target.indicator 缺失");
  if (typeof target?.source !== "string" || !target.source) problems.push("source.alerts_list_series.target.source 缺失");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(target?.latest_date ?? ""))) {
    problems.push(`source.alerts_list_series.target.latest_date=${JSON.stringify(target?.latest_date)}（应 YYYY-MM-DD）`);
  }

  const subReq = receipt?.subscribe?.request ?? {};
  const subRes = receipt?.subscribe ?? {};
  const subBody = subRes?.body ?? {};
  const subId = subBody?.subscription_id;
  const reqSeries = subReq?.series ?? {};
  if (subRes?.status !== 200) problems.push(`订阅 HTTP 状态=${JSON.stringify(subRes?.status)}（应 200）`);
  if (subBody?.ok !== true) problems.push(`订阅响应 ok=${JSON.stringify(subBody?.ok)}（应 true）`);
  if (subBody?.schema !== ALERT_SUBSCRIBE_SCHEMA) problems.push(`订阅 schema=${JSON.stringify(subBody?.schema)}（应 ${ALERT_SUBSCRIBE_SCHEMA}）`);
  if (typeof subId !== "string" || !/^sub_\S+$/.test(subId)) problems.push(`订阅标识缺失/非法：${JSON.stringify(subId)}`);
  if (subBody?.subscription?.id !== subId) problems.push("subscription.id 与 subscription_id 不一致");
  if (reqSeries?.indicator !== target?.indicator || reqSeries?.source !== target?.source) {
    problems.push(`订阅系列 ${JSON.stringify(reqSeries)} 与 alerts_list_series 目标 ${JSON.stringify({ indicator: target?.indicator, source: target?.source })} 不一致`);
  }

  const ev = receipt?.evaluate ?? {};
  const evBody = ev?.body ?? {};
  if (ev?.status !== 200) problems.push(`评估 HTTP 状态=${JSON.stringify(ev?.status)}（应 200）`);
  if (evBody?.ok !== true) problems.push(`评估响应 ok=${JSON.stringify(evBody?.ok)}（应 true）`);
  const result = (Array.isArray(evBody?.results) ? evBody.results : []).find(
    (r) => r?.subscription_id === subId && r?.triggered === true,
  );
  if (!result) {
    problems.push("evaluate 结果缺本次订阅的触发记录（subscription_id + triggered=true）");
  }
  const trigger = receipt?.trigger ?? result?.trigger ?? {};
  const triggerId = trigger?.id;
  if (typeof triggerId !== "string" || !/^trg_\S+$/.test(triggerId)) problems.push(`触发记录 id 缺失/非法：${JSON.stringify(triggerId)}`);
  if (trigger?.subscription_id !== subId) problems.push("触发记录 subscription_id 与订阅标识不一致");
  if (trigger?.series?.indicator !== target?.indicator || trigger?.series?.source !== target?.source) {
    problems.push(`触发记录 series=${JSON.stringify(trigger?.series)}（应带目标系列标识）`);
  }
  if (trigger?.indicator !== target?.indicator || trigger?.source !== target?.source) {
    problems.push("触发记录缺顶层 indicator/source 系列标识");
  }
  if (!Number.isFinite(Date.parse(String(trigger?.triggered_at ?? "")))) problems.push("触发记录 triggered_at 不是有效时间");
  if (trigger?.observed?.latest_date !== target?.latest_date) {
    problems.push(`触发记录 observed.latest_date=${JSON.stringify(trigger?.observed?.latest_date)}（应与列表 latest_date 一致）`);
  }
  if (!(Number.isFinite(trigger?.detail?.age_days) && Number.isFinite(trigger?.detail?.max_age_days) &&
        trigger.detail.age_days > trigger.detail.max_age_days)) {
    problems.push(`触发记录未体现阈值命中：${JSON.stringify(trigger?.detail)}`);
  }
  const seriesKey = ALERT_SUB_SERIES_KEY(target?.indicator, target?.source);
  if (!String(trigger?.summary ?? "").includes(seriesKey)) problems.push(`触发记录 summary 未带系列标识：${JSON.stringify(trigger?.summary)}`);

  const notif = receipt?.trigger_notification ?? {};
  const message = notif?.message ?? {};
  const payload = message?.payload ?? {};
  if (message?.event !== ALERT_SUBSCRIBE_EVENT) problems.push(`推送 event=${JSON.stringify(message?.event)}（应 ${ALERT_SUBSCRIBE_EVENT}）`);
  if (payload?.subscription_id !== subId) problems.push("推送 payload.subscription_id 与订阅标识不一致");
  if (payload?.trigger_id !== triggerId) problems.push("推送 payload.trigger_id 与触发记录 id 不一致");
  if (payload?.series?.indicator !== target?.indicator || payload?.series?.source !== target?.source) {
    problems.push(`推送 payload.series=${JSON.stringify(payload?.series)} 未带目标系列标识`);
  }
  if (payload?.series_key !== seriesKey) problems.push(`推送 payload.series_key=${JSON.stringify(payload?.series_key)}（应 ${seriesKey}）`);
  if (payload?.indicator !== target?.indicator || payload?.source !== target?.source) {
    problems.push("推送 payload 缺顶层 indicator/source 系列标识");
  }
  if (!String(payload?.title ?? "").includes(seriesKey)) problems.push(`推送标题未带系列标识：${JSON.stringify(payload?.title)}`);
  if (!String(payload?.summary ?? "").includes(seriesKey) || !String(payload?.summary ?? "").includes(String(subId))) {
    problems.push(`推送摘要未同时带系列标识与订阅标识：${JSON.stringify(payload?.summary)}`);
  }
  if (notif?.ledger?.ok !== true) problems.push(`账本记录失败：${JSON.stringify(notif?.ledger)}`);
  const envelopes = Array.isArray(notif?.ledger_envelopes) ? notif.ledger_envelopes : [];
  if (envelopes.length < 1) problems.push("缺账本 envelope（推送须账本先行）");
  else {
    const env = envelopes[0];
    if (!String(env?.title ?? "").includes(ALERT_SUBSCRIBE_EVENT) || !String(env?.title ?? "").includes(seriesKey)) {
      problems.push(`账本 envelope 标题未带事件/系列标识：${JSON.stringify(env?.title)}`);
    }
    if (!String(env?.body ?? "").includes(seriesKey) || !String(env?.body ?? "").includes(String(subId))) {
      problems.push("账本 envelope 正文未带系列标识/订阅标识");
    }
    if (env?.id && notif?.ledger?.message_id && env.id !== notif.ledger.message_id) {
      problems.push("账本 envelope id 与账本回执 message_id 不一致");
    }
  }
  const delivery = notif?.delivery ?? {};
  if (delivery?.overall_success !== true) problems.push(`推送投递未成功：${JSON.stringify(delivery)}`);
  const inboxDelivery = (Array.isArray(delivery?.results) ? delivery.results : []).find((row) => row?.channel_id === "inbox");
  if (!inboxDelivery) problems.push("投递结果缺 inbox 渠道");
  else if (inboxDelivery.success !== true || inboxDelivery.persisted !== true) {
    problems.push(`inbox 投递未落库：${JSON.stringify(inboxDelivery)}`);
  }
  const inboxRows = Array.isArray(notif?.inbox_rows) ? notif.inbox_rows : [];
  if (inboxRows.length < 1) problems.push("站内信未落库（inbox_rows 为空）");
  else if (!inboxRows.some((row) =>
    String(row?.title ?? "").includes(seriesKey) &&
    String(row?.body ?? "").includes(seriesKey) &&
    String(row?.body ?? "").includes(String(subId)))) {
    problems.push("站内信行未带系列标识与订阅标识");
  }
  return problems;
}

// acc-inv-alert-2 判据本体：状态读取回执能读回每个订阅系列的当前告警状态；
// 触发前 normal、触发后 alerting，且带订阅 id / 触发时点 / 触发次数。
function judgeAlertStatusReadReceipt(receipt) {
  const problems = [];
  const subId = receipt?.subscribe?.body?.subscription_id;
  const trigger = receipt?.trigger ?? {};
  const target = receipt?.source?.alerts_list_series?.target ?? {};
  const seriesKey = ALERT_SUB_SERIES_KEY(target?.indicator, target?.source);

  const read = receipt?.status_read ?? {};
  const body = read?.body ?? {};
  if (read?.status !== 200) problems.push(`状态读取 HTTP 状态=${JSON.stringify(read?.status)}（应 200）`);
  if (body?.ok !== true) problems.push(`状态读取 ok=${JSON.stringify(body?.ok)}（应 true）`);
  if (body?.schema !== ALERT_SUBSCRIBE_SCHEMA) problems.push(`状态读取 schema=${JSON.stringify(body?.schema)}（应 ${ALERT_SUBSCRIBE_SCHEMA}）`);
  if (!Number.isFinite(Date.parse(String(body?.as_of ?? "")))) problems.push("状态读取 as_of 不是有效时间");
  if (!Number.isInteger(body?.subscribed_series_count) || body.subscribed_series_count < 1) {
    problems.push(`subscribed_series_count=${JSON.stringify(body?.subscribed_series_count)}（应 >=1）`);
  }
  if (!Array.isArray(body?.series)) problems.push("状态读取 series 不是数组");
  const entry = (Array.isArray(body?.series) ? body.series : []).find((s) => s?.series_key === seriesKey);
  if (!entry) {
    problems.push(`状态读取缺订阅系列 ${seriesKey}`);
  } else {
    if (entry.indicator !== target?.indicator || entry.source !== target?.source) {
      problems.push(`状态读取系列字段不一致：${JSON.stringify({ indicator: entry.indicator, source: entry.source })}`);
    }
    if (entry.alert_status !== "alerting") problems.push(`订阅系列当前告警状态=${JSON.stringify(entry.alert_status)}（触发后应 alerting）`);
    if (!Array.isArray(entry.subscription_ids) || !entry.subscription_ids.includes(subId)) {
      problems.push(`订阅系列 subscription_ids=${JSON.stringify(entry.subscription_ids)} 未含 ${subId}`);
    }
    if (!Number.isInteger(entry.trigger_count) || entry.trigger_count < 1) {
      problems.push(`订阅系列 trigger_count=${JSON.stringify(entry.trigger_count)}（应 >=1）`);
    }
    if (!Number.isFinite(Date.parse(String(entry.last_triggered_at ?? "")))) {
      problems.push(`订阅系列 last_triggered_at 非法：${JSON.stringify(entry.last_triggered_at)}`);
    }
    const subs = Array.isArray(entry.subscriptions) ? entry.subscriptions : [];
    const subEntry = subs.find((s) => s?.subscription_id === subId || s?.id === subId);
    if (!subEntry) problems.push(`状态读取缺订阅 ${subId} 明细`);
    else {
      if (subEntry.status !== "alerting") problems.push(`订阅明细 status=${JSON.stringify(subEntry.status)}（应 alerting）`);
      if (!Number.isInteger(subEntry.trigger_count) || subEntry.trigger_count < 1) problems.push("订阅明细 trigger_count 应 >=1");
      if (!Number.isFinite(Date.parse(String(subEntry.last_triggered_at ?? "")))) problems.push("订阅明细 last_triggered_at 非法");
      if (subEntry.last_trigger_id !== trigger?.id) {
        problems.push(`订阅明细 last_trigger_id=${JSON.stringify(subEntry.last_trigger_id)}（应 ${JSON.stringify(trigger?.id)}）`);
      }
    }
  }

  // 触发前的状态读取应显示 normal（证明状态随异常变化，而非写死）。
  const before = receipt?.status_read_before_trigger ?? {};
  if (before?.status !== 200 || before?.body?.ok !== true) problems.push("触发前状态读取缺失/失败");
  const beforeEntry = (Array.isArray(before?.body?.series) ? before.body.series : []).find((s) => s?.series_key === seriesKey);
  if (!beforeEntry) problems.push(`触发前状态读取缺订阅系列 ${seriesKey}`);
  else {
    if (beforeEntry.alert_status !== "normal") {
      problems.push(`触发前告警状态=${JSON.stringify(beforeEntry.alert_status)}（应 normal）`);
    }
    if (!Array.isArray(beforeEntry.subscription_ids) || !beforeEntry.subscription_ids.includes(subId)) {
      problems.push("触发前状态读取缺本次订阅标识");
    }
  }
  return problems;
}

function alertSubscribeRouteHarness(service) {
  const routes = new Map();
  const app = {
    get: (p, h) => routes.set(`GET ${p}`, h),
    post: (p, h) => routes.set(`POST ${p}`, h),
  };
  registerInvestmentAlertSubscribeRoutes({ app, alertSubscriptionService: service });
  return async (method, routePath, { query = {}, body = {} } = {}) => {
    const handler = routes.get(`${method.toUpperCase()} ${routePath}`);
    if (!handler) throw new Error(`route 未注册：${method} ${routePath}`);
    let statusCode = 200;
    let json;
    const res = { status(code) { statusCode = code; return this; }, json(payload) { json = payload; return this; } };
    await handler({ query, body }, res);
    return { statusCode, body: json };
  };
}

function alertSubscribeAcc1() {
  const receipt = loadAlertSubscribeReceipt();
  const problems = judgeAlertSubscribeReceipt(receipt);
  if (problems.length) fail(problems.join("；"));
  const target = receipt.source.alerts_list_series.target;
  const series = { indicator: target.indicator, source: target.source };

  // 负例自证：去日期 / 去订阅 id / 去触发记录 / 推送丢系列标识 / 投递失败 / 站内信空，同一判据都必须判红。
  const noDate = structuredClone(receipt);
  delete noDate.receipt_date;
  if (!judgeAlertSubscribeReceipt(noDate).length) fail("负例未变红：回执去日期仍判通过");
  const noSubId = structuredClone(receipt);
  noSubId.subscribe.body.subscription_id = null;
  if (!judgeAlertSubscribeReceipt(noSubId).length) fail("负例未变红：订阅标识置空仍判通过");
  const noTrigger = structuredClone(receipt);
  noTrigger.trigger = {};
  noTrigger.evaluate.body.results = [];
  if (!judgeAlertSubscribeReceipt(noTrigger).length) fail("负例未变红：删触发记录仍判通过");
  const lostSeries = structuredClone(receipt);
  lostSeries.trigger_notification.message.payload.series = {};
  lostSeries.trigger_notification.message.payload.series_key = "";
  lostSeries.trigger_notification.message.payload.title = "数据异常";
  lostSeries.trigger_notification.inbox_rows = [];
  if (!judgeAlertSubscribeReceipt(lostSeries).length) fail("负例未变红：推送丢系列标识仍判通过");
  const failedDelivery = structuredClone(receipt);
  failedDelivery.trigger_notification.delivery.overall_success = false;
  if (!judgeAlertSubscribeReceipt(failedDelivery).length) fail("负例未变红：投递失败仍判通过");

  // 真实现路径复跑：真实 lib + 真实 REST 路由（内存接缝只替外部投递回执，顺序/载荷/状态均为真代码）。
  const seq = [];
  const delivered = [];
  const service = createAlertSubscriptionService({
    now: () => Date.parse("2026-12-29T02:00:00.000Z"),
    newId: (() => { let n = 0; return (prefix) => `${prefix}_${++n}`; })(),
    recordAlert: async () => {
      seq.push("ledger");
      return { ok: true, messageId: "msg_live", created: true, occurrences: 1 };
    },
    deliver: async (message, channels) => {
      seq.push("deliver");
      delivered.push({ message, channels: [...channels] });
      return {
        overallSuccess: true,
        results: channels.map((channelId) => ({ success: true, channelId, persisted: true })),
      };
    },
  });
  const call = alertSubscribeRouteHarness(service);
  return (async () => {
    const created = await call("post", "/api/investment-research/alert-subscriptions", {
      body: { series, rule: { type: "stale", max_age_days: 7 }, channels: ["inbox"] },
    });
    if (created.statusCode !== 200 || !/^sub_\S+$/.test(String(created.body?.subscription_id ?? ""))) {
      fail(`真实现建订阅失败：${JSON.stringify(created.body)}`);
    }
    const subId = created.body.subscription_id;
    const evaluated = await call("post", "/api/investment-research/alert-subscriptions/evaluate", {
      body: { series, latest_date: target.latest_date, as_of: ALERT_SUB_RECEIPT_DATE },
    });
    if (evaluated.statusCode !== 200 || evaluated.body?.triggered !== 1) {
      fail(`真实现异常评估未触发：${JSON.stringify(evaluated.body)}`);
    }
    const result = evaluated.body.results[0];
    if (result.subscription_id !== subId) fail("真实现触发记录未带订阅标识");
    if (result.notification?.message?.payload?.series?.indicator !== series.indicator ||
        result.notification?.message?.payload?.series?.source !== series.source) {
      fail("真实现推送未带系列标识");
    }
    if (JSON.stringify(seq) !== JSON.stringify(["ledger", "deliver"])) {
      fail(`真实现推送顺序应为账本先行再投递，实际 ${JSON.stringify(seq)}`);
    }
    if (delivered.length !== 1 || !delivered[0].channels.includes("inbox")) fail("真实现未投递 inbox");
    return `回执 ${receipt.receipt_date}：fd-daas-mcp alerts_list_series 列出 ${receipt.source.alerts_list_series.series_count} 个系列（目标 ${series.source}:${series.indicator} latest_date=${target.latest_date}）；回执订阅 ${receipt.subscribe.body.subscription_id} 返回标识，异常触发 ${receipt.trigger.id} 经账本先行推送并落站内信（带 series_key/indicator/source + subscription_id）；真实现路由复跑建订阅 ${subId} 同链路 ledger→deliver；负例（日期/订阅 id/触发记录/系列标识/投递）均判红`;
  })();
}

function alertSubscribeAcc2() {
  const receipt = loadAlertSubscribeReceipt();
  const problems = judgeAlertStatusReadReceipt(receipt);
  if (problems.length) fail(problems.join("；"));
  const target = receipt.source.alerts_list_series.target;
  const series = { indicator: target.indicator, source: target.source };
  const subId = receipt.subscribe.body.subscription_id;
  const triggerId = receipt.trigger.id;

  // 负例自证：抹掉订阅系列 / 状态改 normal / 去订阅 id / 去触发时点 / HTTP 改 500，同一判据都必须判红。
  const dropSeries = structuredClone(receipt);
  dropSeries.status_read.body.series = [];
  if (!judgeAlertStatusReadReceipt(dropSeries).length) fail("负例未变红：抹掉订阅系列仍判通过");
  const wrongStatus = structuredClone(receipt);
  wrongStatus.status_read.body.series[0].alert_status = "normal";
  if (!judgeAlertStatusReadReceipt(wrongStatus).length) fail("负例未变红：告警状态改 normal 仍判通过");
  const dropId = structuredClone(receipt);
  dropId.status_read.body.series[0].subscription_ids = [];
  if (!judgeAlertStatusReadReceipt(dropId).length) fail("负例未变红：去订阅标识仍判通过");
  const dropTs = structuredClone(receipt);
  dropTs.status_read.body.series[0].last_triggered_at = null;
  if (!judgeAlertStatusReadReceipt(dropTs).length) fail("负例未变红：去触发时点仍判通过");
  const badHttp = structuredClone(receipt);
  badHttp.status_read.status = 500;
  if (!judgeAlertStatusReadReceipt(badHttp).length) fail("负例未变红：状态读取 HTTP 500 仍判通过");

  // 真实现路径复跑：两个订阅系列（目标触发 alerting，另一系列正常 normal），
  // 触发后读回各自当前状态，再喂正常点验证状态回到 normal 且历史触发计数保留。
  const service = createAlertSubscriptionService({
    now: () => Date.parse("2026-12-29T02:00:00.000Z"),
    newId: (() => { let n = 0; return (prefix) => `${prefix}_${++n}`; })(),
    recordAlert: async (message) => ({ ok: true, messageId: `msg-${message.id}`, created: true, occurrences: 1 }),
    deliver: async (message, channels) => ({
      overallSuccess: true,
      results: channels.map((channelId) => ({ success: true, channelId, persisted: true })),
    }),
  });
  const call = alertSubscribeRouteHarness(service);
  return (async () => {
    const a = await call("post", "/api/investment-research/alert-subscriptions", {
      body: { series, rule: { type: "stale", max_age_days: 7 } },
    });
    const otherSeries = { indicator: "000300_close", source: "astock" };
    const b = await call("post", "/api/investment-research/alert-subscriptions", {
      body: { series: otherSeries, rule: { operator: "gt", threshold: 999999 } },
    });
    if (a.statusCode !== 200 || b.statusCode !== 200) fail("真实现状态复跑建订阅失败");
    const before = await call("get", "/api/investment-research/alert-subscriptions/status");
    if (before.body?.subscribed_series_count !== 2) fail(`真实现状态读取缺订阅系列：${JSON.stringify(before.body)}`);
    if (before.body.series.every((s) => s.alert_status === "normal") !== true) fail("真实现触发前状态应全 normal");
    await call("post", "/api/investment-research/alert-subscriptions/evaluate", {
      body: { series, latest_date: target.latest_date, as_of: ALERT_SUB_RECEIPT_DATE },
    });
    const after = await call("get", "/api/investment-research/alert-subscriptions/status");
    const entry = after.body?.series?.find((s) => s.series_key === ALERT_SUB_SERIES_KEY(series.indicator, series.source));
    const other = after.body?.series?.find((s) => s.series_key === ALERT_SUB_SERIES_KEY(otherSeries.indicator, otherSeries.source));
    if (!entry || entry.alert_status !== "alerting" || !entry.subscription_ids.includes(a.body.subscription_id)) {
      fail(`真实现触发后状态未读回 alerting：${JSON.stringify(entry)}`);
    }
    if (!other || other.alert_status !== "normal") fail(`真实现另一订阅系列状态应 normal：${JSON.stringify(other)}`);
    // 喂一条新鲜数据：当前告警状态回到 normal，历史触发计数仍在。
    await call("post", "/api/investment-research/alert-subscriptions/evaluate", {
      body: { series, latest_date: "2026-12-27", as_of: ALERT_SUB_RECEIPT_DATE },
    });
    const cleared = await call("get", "/api/investment-research/alert-subscriptions/status");
    const clearedEntry = cleared.body?.series?.find((s) => s.series_key === ALERT_SUB_SERIES_KEY(series.indicator, series.source));
    if (!clearedEntry || clearedEntry.alert_status !== "normal" || clearedEntry.trigger_count < 1) {
      fail(`真实现新鲜数据后状态应 normal 且保留触发计数：${JSON.stringify(clearedEntry)}`);
    }
    return `回执 ${receipt.receipt_date}：触发前订阅系列 ${series.source}:${series.indicator} 状态 normal；触发 ${triggerId} 后 GET status 读回 alerting、subscription_ids 含 ${subId}、trigger_count>=1、last_triggered_at/last_trigger_id 齐；真实现双系列复跑读回 alerting/normal 并随新鲜数据回到 normal（历史计数保留）；负例（缺系列/状态改错/缺订阅 id/缺时点/HTTP500）均判红`;
  })();
}


// ── us-inv-series-registry（数据系列有可浏览的登记册：口径、频率、来源）──
// acc-inv-reg-1：数据面已登记多个系列（outcomes[0] 指标值与来源标识）→ 浏览系列登记册 →
// 每个系列列出名称、口径说明、更新频率与来源，并可按关键词过滤。
// acc-inv-reg-2：某系列登记信息过期（来源停更/超期未更新）→ 浏览登记册 →
// 该系列标注「来源停更」与最后更新时间，不显示成正常在架。
// 证据路径：真实 lib/investment-series-registry.js + 真实 REST 路由
// server/routes/investment-series-registry.js 经真实 loopback HTTP 复跑（http.createServer + fetch），
// 配负例自证（篡改响应字段/在架状态使同一判据判红）。
const SERIES_REGISTRY_STORY = "us-inv-series-registry";
const SERIES_REGISTRY_T0 = Date.parse("2026-12-29T03:00:00.000Z");
const SERIES_REGISTRY_STALE_KEYS = ["astock-legacy:000001_ma10", "wind-old:shibor_on"];
const SERIES_REGISTRY_FIXTURE = [
  {
    indicator: "000001_close",
    name: "平安银行收盘价",
    caliber_description: "沪深 A 股日线收盘价（前复权）",
    frequency: "每日",
    source: "astock",
    last_updated: "2026-12-18",
  },
  {
    indicator: "000300_close",
    name: "沪深300收盘价",
    caliber: "沪深 300 指数日收盘点位",
    frequency: "daily",
    source: "astock",
    last_updated: "2026-12-06",
  },
  {
    indicator: "macro_cpi_yoy",
    name: "CPI 同比",
    caliber_description: "全国居民消费价格指数同比增速",
    frequency: "monthly",
    source: "macro",
    last_updated: "2026-12-15",
  },
  {
    indicator: "000001_ma10",
    name: "平安银行 10 日均线",
    caliber_description: "近 10 个交易日收盘价简单移动平均",
    frequency: "每日",
    source: "astock-legacy",
    last_updated: "2026-09-30",
    source_status: "stopped",
  },
  {
    indicator: "shibor_on",
    name: "隔夜 Shibor",
    caliber_description: "上海银行间同业拆放利率隔夜品种",
    frequency: "每交易日",
    source: "wind-old",
    last_updated: "2026-10-01",
  },
];

async function seriesRegistryRouteHarness(service) {
  const routes = new Map();
  const app = {
    get: (p, h) => routes.set(`GET ${p}`, h),
    post: (p, h) => routes.set(`POST ${p}`, h),
  };
  registerInvestmentSeriesRegistryRoutes({ app, seriesRegistryService: service });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const handler = routes.get(`${req.method} ${url.pathname}`);
    if (!handler) {
      res.statusCode = 404;
      res.end();
      return;
    }
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
      const send = {
        status(code) { res.statusCode = code; return this; },
        json(payload) {
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify(payload));
          return this;
        },
      };
      handler({ query: Object.fromEntries(url.searchParams.entries()), body }, send);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, routePath, { query = {}, body } = {}) => {
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) search.set(k, String(v));
    }
    const qs = search.toString();
    const res = await fetch(`${base}${routePath}${qs ? `?${qs}` : ""}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { statusCode: res.status, body: await res.json() };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

// acc-inv-reg-1 判据本体：浏览登记册响应里每个系列都必须带非空的名称、口径说明、
// 更新频率（含频率标签）与来源；缺任一项即判未通。返回 problems（空=通过）。
function judgeSeriesRegistryBrowse(body) {
  const problems = [];
  if (body?.ok !== true) problems.push(`ok=${JSON.stringify(body?.ok)}（应 true）`);
  if (body?.schema !== SERIES_REGISTRY_SCHEMA) problems.push(`schema=${JSON.stringify(body?.schema)}（应 ${SERIES_REGISTRY_SCHEMA}）`);
  const list = Array.isArray(body?.series) ? body.series : null;
  if (!list) return [...problems, "series 不是数组"];
  if (body?.count !== list.length) problems.push(`count=${JSON.stringify(body?.count)} 与 series 条数 ${list.length} 不一致`);
  for (const s of list) {
    const key = s?.series_key ?? s?.indicator ?? "?";
    for (const field of ["name", "caliber_description", "frequency", "frequency_label", "source", "last_updated"]) {
      if (typeof s?.[field] !== "string" || !s[field].trim()) problems.push(`系列 ${key} 缺 ${field}`);
    }
  }
  return problems;
}

// acc-inv-reg-2 判据本体：每个过期/停更系列必须标 status=source_stopped、
// status_label=「来源停更」、stale=true、on_shelf=false 且带最后更新时间；
// 缺系列或任何一条被标成在架即判未通。返回 problems（空=通过）。
function judgeSeriesRegistryStale(body, staleKeys) {
  const problems = [];
  if (body?.ok !== true) problems.push(`ok=${JSON.stringify(body?.ok)}（应 true）`);
  if (body?.schema !== SERIES_REGISTRY_SCHEMA) problems.push(`schema=${JSON.stringify(body?.schema)}（应 ${SERIES_REGISTRY_SCHEMA}）`);
  const list = Array.isArray(body?.series) ? body.series : [];
  for (const key of staleKeys) {
    const s = list.find((x) => x?.series_key === key);
    if (!s) {
      problems.push(`登记册缺过期系列 ${key}`);
      continue;
    }
    if (s.status !== "source_stopped") problems.push(`${key} status=${JSON.stringify(s.status)}（应 source_stopped）`);
    if (s.status_label !== SERIES_REGISTRY_STALE_LABEL) {
      problems.push(`${key} status_label=${JSON.stringify(s.status_label)}（应「${SERIES_REGISTRY_STALE_LABEL}」）`);
    }
    if (s.stale !== true) problems.push(`${key} stale=${JSON.stringify(s.stale)}（应 true）`);
    if (s.on_shelf !== false) problems.push(`${key} on_shelf=${JSON.stringify(s.on_shelf)}（应 false，不得显示成正常在架）`);
    if (typeof s.last_updated !== "string" || !s.last_updated.trim()) problems.push(`${key} 缺最后更新时间 last_updated`);
  }
  return problems;
}

function seriesRegistryAcc1() {
  return (async () => {
    const service = createSeriesRegistryService({ now: () => SERIES_REGISTRY_T0 });
    const h = await seriesRegistryRouteHarness(service);
    try {
      const reg = await h.call("POST", "/api/investment-research/series-registry/register", {
        body: { series: SERIES_REGISTRY_FIXTURE },
      });
      if (reg.statusCode !== 200 || reg.body?.ok !== true || reg.body?.registered !== 5 || reg.body?.total !== 5) {
        fail(`真实登记失败：HTTP ${reg.statusCode} ${JSON.stringify(reg.body).slice(0, 300)}`);
      }

      const all = await h.call("GET", "/api/investment-research/series-registry");
      if (all.statusCode !== 200) fail(`浏览登记册失败：HTTP ${all.statusCode}`);
      const problems = judgeSeriesRegistryBrowse(all.body);
      if (problems.length) fail(problems.join("；"));
      if (all.body.total !== 5 || all.body.count !== 5) {
        fail(`登记册 total/count=${all.body.total}/${all.body.count}（应 5/5）`);
      }
      const close = all.body.series.find((s) => s.series_key === "astock:000001_close");
      if (!close || close.name !== "平安银行收盘价" || close.caliber_description !== "沪深 A 股日线收盘价（前复权）" ||
          close.frequency !== "daily" || close.frequency_label !== "每日" || close.source !== "astock") {
        fail(`示例系列 astock:000001_close 字段不符：${JSON.stringify(close)}`);
      }
      const macro = all.body.series.find((s) => s.series_key === "macro:macro_cpi_yoy");
      if (!macro || macro.name !== "CPI 同比" || macro.frequency !== "monthly" || macro.frequency_label !== "每月" ||
          macro.source !== "macro" || macro.caliber_description !== "全国居民消费价格指数同比增速") {
        fail(`示例系列 macro:macro_cpi_yoy 字段不符：${JSON.stringify(macro)}`);
      }

      // 负例自证：抹掉名称/口径说明/更新频率/来源，同一判据都必须判红。
      for (const [name, mutate] of [
        ["去名称", (b) => { b.series[0].name = ""; }],
        ["去口径说明", (b) => { b.series[0].caliber_description = ""; }],
        ["去更新频率", (b) => { delete b.series[0].frequency; }],
        ["去来源", (b) => { b.series[0].source = ""; }],
        ["计数改错", (b) => { b.count = b.series.length + 1; }],
      ]) {
        const clone = structuredClone(all.body);
        mutate(clone);
        if (!judgeSeriesRegistryBrowse(clone).length) fail(`负例未变红：${name}仍判通过`);
      }

      // 关键词过滤（真实 HTTP GET）：按名称 / 口径说明 / 来源（大小写不敏感）/ 频率标签 / 多词 AND / 无命中。
      const filtered = async (query, expect) => {
        const res = await h.call("GET", "/api/investment-research/series-registry", { query });
        if (res.statusCode !== 200) fail(`关键词过滤 ${JSON.stringify(query)} HTTP ${res.statusCode}`);
        const p = judgeSeriesRegistryBrowse(res.body);
        if (p.length) fail(`关键词过滤 ${JSON.stringify(query)} 响应字段不全：${p.join("；")}`);
        if (res.body.count !== expect.count) {
          fail(`关键词过滤 ${JSON.stringify(query)} 命中 ${res.body.count} 条（应 ${expect.count}）`);
        }
        const wantKeys = expect.keys ?? [];
        const gotKeys = res.body.series.map((s) => s.series_key).sort();
        if (JSON.stringify(gotKeys) !== JSON.stringify([...wantKeys].sort())) {
          fail(`关键词过滤 ${JSON.stringify(query)} 命中 ${JSON.stringify(gotKeys)}（应 ${JSON.stringify(wantKeys)}）`);
        }
        if (res.body.total !== 5) fail(`关键词过滤后 total=${res.body.total}（应仍为全量 5）`);
        return res.body;
      };
      await filtered({ q: "平安银行收盘" }, { count: 1, keys: ["astock:000001_close"] });
      await filtered({ q: "消费价格" }, { count: 1, keys: ["macro:macro_cpi_yoy"] });
      await filtered({ q: "MACRO" }, { count: 1, keys: ["macro:macro_cpi_yoy"] });
      await filtered({ q: "每月" }, { count: 1, keys: ["macro:macro_cpi_yoy"] });
      await filtered({ q: "astock 300" }, { count: 1, keys: ["astock:000300_close"] });
      await filtered({ keyword: "不存在的系列" }, { count: 0, keys: [] });
      await filtered({ source: "astock" }, { count: 2, keys: ["astock:000001_close", "astock:000300_close"] });
      await filtered({ frequency: "日更" }, {
        count: 3,
        keys: ["astock:000001_close", "astock:000300_close", "astock-legacy:000001_ma10"],
      });

      return `真实 loopback HTTP 登记 5 个系列（含 outcomes 指标值+来源标识 astock:000001_close / astock:000300_close / macro:macro_cpi_yoy）→ GET 浏览 5/5 每条带名称、口径说明、更新频率(+标签)与来源；关键词过滤按名称/口径/来源(大小写不敏感)/频率/多词 AND 命中准确、无命中返回空列表且 total 仍 5；负例（去名称/口径/频率/来源/计数错）均判红`;
    } finally {
      await h.close();
    }
  })();
}

function seriesRegistryAcc2() {
  return (async () => {
    const service = createSeriesRegistryService({ now: () => SERIES_REGISTRY_T0 });
    const h = await seriesRegistryRouteHarness(service);
    try {
      const reg = await h.call("POST", "/api/investment-research/series-registry/register", {
        body: { series: SERIES_REGISTRY_FIXTURE },
      });
      if (reg.statusCode !== 200 || reg.body?.ok !== true || reg.body?.total !== 5) {
        fail(`真实登记失败：HTTP ${reg.statusCode} ${JSON.stringify(reg.body).slice(0, 300)}`);
      }

      const all = await h.call("GET", "/api/investment-research/series-registry");
      if (all.statusCode !== 200 || all.body?.ok !== true) fail(`浏览登记册失败：HTTP ${all.statusCode}`);
      if (all.body.active_count !== 3 || all.body.stale_count !== 2) {
        fail(`登记册 active/stale 计数=${all.body.active_count}/${all.body.stale_count}（应 3/2）`);
      }
      const problems = judgeSeriesRegistryStale(all.body, SERIES_REGISTRY_STALE_KEYS);
      if (problems.length) fail(problems.join("；"));
      const ma10 = all.body.series.find((s) => s.series_key === "astock-legacy:000001_ma10");
      if (ma10.last_updated !== "2026-09-30" || ma10.stale_reason !== "source_stopped") {
        fail(`显式停更系列 astock-legacy:000001_ma10 字段不符：${JSON.stringify(ma10)}`);
      }
      const shibor = all.body.series.find((s) => s.series_key === "wind-old:shibor_on");
      if (shibor.last_updated !== "2026-10-01" || shibor.stale_reason !== "stale_last_updated") {
        fail(`超期未更新系列 wind-old:shibor_on 字段不符：${JSON.stringify(shibor)}`);
      }

      // 负例自证：停更系列改成在架 / 标签改错 / 丢最后更新时间 / 从列表消失，同一判据都必须判红。
      for (const [name, mutate] of [
        ["停更系列改成在架", (b) => {
          const s = b.series.find((x) => x.series_key === "astock-legacy:000001_ma10");
          s.status = "active"; s.status_label = "在架"; s.stale = false; s.on_shelf = true;
        }],
        ["停更标签改错", (b) => { b.series.find((x) => x.series_key === "wind-old:shibor_on").status_label = "在架"; }],
        ["停更丢最后更新时间", (b) => { b.series.find((x) => x.series_key === "astock-legacy:000001_ma10").last_updated = ""; }],
        ["停更系列从列表消失", (b) => {
          b.series = b.series.filter((x) => x.series_key !== "wind-old:shibor_on");
        }],
      ]) {
        const clone = structuredClone(all.body);
        mutate(clone);
        if (!judgeSeriesRegistryStale(clone, SERIES_REGISTRY_STALE_KEYS).length) fail(`负例未变红：${name}仍判通过`);
      }

      // 不显示成正常在架：status=active 结果不含停更/超期系列，每条都在架。
      const active = await h.call("GET", "/api/investment-research/series-registry", { query: { status: "active" } });
      if (active.statusCode !== 200 || active.body?.ok !== true) fail(`status=active 浏览失败：HTTP ${active.statusCode}`);
      if (active.body.count !== 3 || active.body.stale_count !== 0) {
        fail(`status=active 命中/过期计数=${active.body.count}/${active.body.stale_count}（应 3/0）`);
      }
      if (!active.body.series.every((s) => s.on_shelf === true && s.status === "active")) {
        fail("status=active 结果含不在架系列");
      }
      if (active.body.series.some((s) => SERIES_REGISTRY_STALE_KEYS.includes(s.series_key))) {
        fail(`status=active 仍含停更/过期系列：${JSON.stringify(active.body.series.map((s) => s.series_key))}`);
      }

      // status=stopped 只列停更/过期系列，每条都带「来源停更」与最后更新时间。
      const stopped = await h.call("GET", "/api/investment-research/series-registry", { query: { status: "stopped" } });
      if (stopped.statusCode !== 200 || stopped.body?.count !== 2) {
        fail(`status=stopped 命中 ${stopped.body?.count} 条（应 2）`);
      }
      const stoppedProblems = judgeSeriesRegistryStale(stopped.body, SERIES_REGISTRY_STALE_KEYS);
      if (stoppedProblems.length) fail(`status=stopped：${stoppedProblems.join("；")}`);

      // 关键词过滤后停更系列仍保持「来源停更」标注（不会因过滤被改写成在架）。
      const filtered = await h.call("GET", "/api/investment-research/series-registry", { query: { q: "平安银行" } });
      if (filtered.statusCode !== 200 || filtered.body?.count !== 2) {
        fail(`q=平安银行 命中 ${filtered.body?.count} 条（应 2：在架收盘价 + 停更均线）`);
      }
      const filteredMa10 = filtered.body.series.find((s) => s.series_key === "astock-legacy:000001_ma10");
      if (!filteredMa10 || filteredMa10.status_label !== SERIES_REGISTRY_STALE_LABEL || filteredMa10.on_shelf !== false ||
          filteredMa10.last_updated !== "2026-09-30") {
        fail(`关键词过滤后停更系列标注丢失：${JSON.stringify(filteredMa10)}`);
      }

      // 自定义 stale_after_days + as_of：同一系列在到期前为在架、到期后标「来源停更」。
      const weekly = await h.call("POST", "/api/investment-research/series-registry/register", {
        body: {
          indicator: "weekly_note",
          name: "周度库存",
          caliber_description: "样本仓库周度库存口径",
          frequency: "weekly",
          source: "custom",
          last_updated: "2026-12-20",
          stale_after_days: 5,
        },
      });
      if (weekly.statusCode !== 200 || weekly.body?.ok !== true) fail("自定义 stale_after_days 登记失败");
      const atT0 = await h.call("GET", "/api/investment-research/series-registry", { query: { q: "周度库存" } });
      if (atT0.statusCode !== 200 || atT0.body?.count !== 1 ||
          atT0.body.series[0].status !== "source_stopped" || atT0.body.series[0].status_label !== SERIES_REGISTRY_STALE_LABEL) {
        fail(`stale_after_days=5 到期后未标来源停更：${JSON.stringify(atT0.body?.series?.[0])}`);
      }
      const earlier = await h.call("GET", "/api/investment-research/series-registry", {
        query: { q: "周度库存", as_of: "2026-12-23" },
      });
      if (earlier.statusCode !== 200 || earlier.body?.count !== 1 ||
          earlier.body.series[0].status !== "active" || earlier.body.series[0].on_shelf !== true) {
        fail(`as_of=2026-12-23 到期前应为在架：${JSON.stringify(earlier.body?.series?.[0])}`);
      }

      return `真实 loopback HTTP 登记 5 个系列（3 在架 + 2 过期：astock-legacy:000001_ma10 显式停更 last_updated=2026-09-30、wind-old:shibor_on 超期 last_updated=2026-10-01）→ GET 浏览 active/stale=3/2，过期系列均标 status=source_stopped、status_label=「来源停更」、stale=true、on_shelf=false 且带最后更新时间；status=active 不含停更/过期系列，status=stopped 仅列 2 条且逐条带「来源停更」与最后更新时间；关键词过滤后标注不变；stale_after_days=5 系列到期前后 as_of 行为可判；负例（改成在架/标签错/丢更新时间/缺系列）均判红`;
    } finally {
      await h.close();
    }
  })();
}


// ── us-inv-caliber-diff（同一指标两口径差异可直接对比）──
// acc-inv-cd-1：某指标存在两个口径的读数 → 请求并排对比 →
// 返回两口径数值与差值，各自带出处与时点。
// acc-inv-cd-2：某口径缺数据 → 对比 → 明示「该口径缺报」而非以零值参与对比。
// 证据路径：真实 lib/investment-caliber-diff.js + 真实 REST 路由
// server/routes/investment-caliber-diff.js 经真实 loopback HTTP 复跑（http.createServer + fetch），
// 配负例自证（抹掉出处/时点、改错差值、把缺报折算成零值使同一判据判红）。
const CALIBER_DIFF_STORY = "us-inv-caliber-diff";
const CALIBER_DIFF_T0 = Date.parse("2026-12-29T03:00:00.000Z");
const CALIBER_DIFF_INDICATOR = "000001_close";
const CALIBER_DIFF_RECONCILE = {
  indicator: CALIBER_DIFF_INDICATOR,
  caliber: "对账",
  value: 12.5,
  source: "fd-daas-mcp · alerts_get_series_latest",
  as_of: "2026-12-27",
};
const CALIBER_DIFF_FLASH = {
  indicator: CALIBER_DIFF_INDICATOR,
  caliber: "快报",
  value: 12.1,
  source: "投研快报 · 每日盘后",
  as_of: "2026-12-28T08:30:00+08:00",
};

async function caliberDiffRouteHarness(service) {
  const routes = new Map();
  const app = {
    get: (p, h) => routes.set(`GET ${p}`, h),
    post: (p, h) => routes.set(`POST ${p}`, h),
  };
  registerInvestmentCaliberDiffRoutes({ app, caliberDiffService: service });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const handler = routes.get(`${req.method} ${url.pathname}`);
    if (!handler) {
      res.statusCode = 404;
      res.end();
      return;
    }
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
      const send = {
        status(code) { res.statusCode = code; return this; },
        json(payload) {
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify(payload));
          return this;
        },
      };
      handler({ query: Object.fromEntries(url.searchParams.entries()), body }, send);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, routePath, { query = {}, body } = {}) => {
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null) search.set(k, String(v));
    }
    const qs = search.toString();
    const res = await fetch(`${base}${routePath}${qs ? `?${qs}` : ""}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { statusCode: res.status, body: await res.json() };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

// acc-inv-cd-1 判据本体：并排对比响应必须带两口径（status=present）的有限数值、
// 各自非空出处 source 与时点 as_of，且 delta 等于左数值 − 右数值；缺任一即判未通。
function judgeCaliberDiffPresent(body) {
  const problems = [];
  if (body?.ok !== true) problems.push(`ok=${JSON.stringify(body?.ok)}（应 true）`);
  if (body?.schema !== CALIBER_DIFF_SCHEMA) problems.push(`schema=${JSON.stringify(body?.schema)}（应 ${CALIBER_DIFF_SCHEMA}）`);
  if (body?.comparable !== true) problems.push(`comparable=${JSON.stringify(body?.comparable)}（应 true）`);
  const entries = Array.isArray(body?.calibers) ? body.calibers : null;
  if (!entries || entries.length !== 2) return [...problems, `calibers 应为 2 条（实际 ${entries?.length ?? JSON.stringify(body?.calibers)}）`];
  for (const [i, entry] of entries.entries()) {
    const side = i === 0 ? "left" : "right";
    const name = entry?.label ?? entry?.caliber ?? side;
    if (entry?.side !== side) problems.push(`${side} side=${JSON.stringify(entry?.side)}（应 ${side}）`);
    if (entry?.status !== "present" || entry?.present !== true || entry?.missing !== false) {
      problems.push(`${name} 未标 present（status=${JSON.stringify(entry?.status)} present=${JSON.stringify(entry?.present)} missing=${JSON.stringify(entry?.missing)}）`);
    }
    if (typeof entry?.value !== "number" || !Number.isFinite(entry.value)) {
      problems.push(`${name} 读数不是有限数值：${JSON.stringify(entry?.value)}`);
    }
    if (typeof entry?.source !== "string" || !entry.source.trim()) problems.push(`${name} 缺出处 source`);
    if (typeof entry?.as_of !== "string" || !entry.as_of.trim()) problems.push(`${name} 缺时点 as_of`);
  }
  if (problems.length === 0) {
    const wantDelta = Number.parseFloat((entries[0].value - entries[1].value).toPrecision(15));
    if (body?.delta_definition !== `${entries[0].label} − ${entries[1].label}`) {
      problems.push(`delta_definition=${JSON.stringify(body?.delta_definition)}（应 ${entries[0].label} − ${entries[1].label}）`);
    }
    if (body?.delta !== wantDelta) problems.push(`delta=${JSON.stringify(body?.delta)}（应 ${wantDelta}）`);
  }
  if (Array.isArray(body?.missing) && body.missing.length > 0) {
    problems.push(`两口径齐全时 missing 应为空：${JSON.stringify(body.missing)}`);
  }
  return problems;
}

// acc-inv-cd-2 判据本体：缺报口径必须 status=missing、value/source/as_of=null、
// message=「该口径缺报」；comparable=false 且 delta/delta_abs/delta_pct=null，
// 绝不把缺报折算成 0 参与对比；缺报口径不在 missing / missing_calibers 或 delta 非空即判未通。
function judgeCaliberDiffMissing(body, missingCaliber) {
  const problems = [];
  if (body?.ok !== true) problems.push(`ok=${JSON.stringify(body?.ok)}（应 true）`);
  if (body?.schema !== CALIBER_DIFF_SCHEMA) problems.push(`schema=${JSON.stringify(body?.schema)}（应 ${CALIBER_DIFF_SCHEMA}）`);
  if (body?.comparable !== false) problems.push(`comparable=${JSON.stringify(body?.comparable)}（应 false，缺报时不可比）`);
  if (body?.delta !== null) problems.push(`delta=${JSON.stringify(body?.delta)}（应 null，缺报不得以零值参与对比）`);
  if (body?.delta_abs !== null) problems.push(`delta_abs=${JSON.stringify(body?.delta_abs)}（应 null）`);
  if (body?.delta_pct !== null) problems.push(`delta_pct=${JSON.stringify(body?.delta_pct)}（应 null）`);
  const entries = Array.isArray(body?.calibers) ? body.calibers : null;
  if (!entries || entries.length !== 2) return [...problems, `calibers 应为 2 条（实际 ${entries?.length ?? JSON.stringify(body?.calibers)}）`];
  const entry = entries.find((e) => e?.caliber === missingCaliber);
  if (!entry) {
    problems.push(`calibers 缺缺报口径 ${missingCaliber}`);
  } else {
    if (entry.status !== "missing") problems.push(`${missingCaliber} status=${JSON.stringify(entry.status)}（应 missing）`);
    if (entry.present !== false) problems.push(`${missingCaliber} present=${JSON.stringify(entry.present)}（应 false）`);
    if (entry.missing !== true) problems.push(`${missingCaliber} missing=${JSON.stringify(entry.missing)}（应 true）`);
    if (entry.value !== null) problems.push(`${missingCaliber} value=${JSON.stringify(entry.value)}（应 null，不得以 0 顶替）`);
    if (entry.source !== null) problems.push(`${missingCaliber} source=${JSON.stringify(entry.source)}（应 null）`);
    if (entry.as_of !== null) problems.push(`${missingCaliber} as_of=${JSON.stringify(entry.as_of)}（应 null）`);
    if (entry.message !== CALIBER_DIFF_MISSING_LABEL) {
      problems.push(`${missingCaliber} message=${JSON.stringify(entry.message)}（应「${CALIBER_DIFF_MISSING_LABEL}」）`);
    }
  }
  if (!Array.isArray(body?.missing) || !body.missing.some((m) => m?.caliber === missingCaliber && m?.message === CALIBER_DIFF_MISSING_LABEL)) {
    problems.push(`missing 未明示 ${missingCaliber} 缺报：${JSON.stringify(body?.missing)}`);
  }
  if (!Array.isArray(body?.missing_calibers) || !body.missing_calibers.includes(missingCaliber)) {
    problems.push(`missing_calibers=${JSON.stringify(body?.missing_calibers)}（应含 ${missingCaliber}）`);
  }
  if (typeof body?.missing_message !== "string" || !body.missing_message.includes(CALIBER_DIFF_MISSING_LABEL)) {
    problems.push(`missing_message 未明示「${CALIBER_DIFF_MISSING_LABEL}」：${JSON.stringify(body?.missing_message)}`);
  }
  if (typeof body?.summary !== "string" || !body.summary.includes(CALIBER_DIFF_MISSING_LABEL)) {
    problems.push(`summary 未明示「${CALIBER_DIFF_MISSING_LABEL}」：${JSON.stringify(body?.summary)}`);
  }
  return problems;
}

function caliberDiffAcc1() {
  return (async () => {
    if (CALIBER_DIFF_MISSING_LABEL !== "该口径缺报") fail(`缺报文案应为「该口径缺报」，实际=${JSON.stringify(CALIBER_DIFF_MISSING_LABEL)}`);
    const service = createCaliberDiffService({ now: () => CALIBER_DIFF_T0 });
    const h = await caliberDiffRouteHarness(service);
    try {
      const recorded = await h.call("POST", "/api/investment-research/caliber-readings", {
        body: { readings: [CALIBER_DIFF_RECONCILE, CALIBER_DIFF_FLASH] },
      });
      if (recorded.statusCode !== 200 || recorded.body?.ok !== true || recorded.body?.recorded !== 2) {
        fail(`真实登记口径读数失败：HTTP ${recorded.statusCode} ${JSON.stringify(recorded.body).slice(0, 300)}`);
      }

      const diff = await h.call("GET", "/api/investment-research/caliber-diff", {
        query: { indicator: CALIBER_DIFF_INDICATOR },
      });
      if (diff.statusCode !== 200) fail(`并排对比失败：HTTP ${diff.statusCode}`);
      const problems = judgeCaliberDiffPresent(diff.body);
      if (problems.length) fail(problems.join("；"));
      const [left, right] = diff.body.calibers;
      if (left.caliber !== "reconcile" || left.label !== "对账" || left.value !== 12.5) {
        fail(`对账口径不符：${JSON.stringify(left)}`);
      }
      if (left.source !== CALIBER_DIFF_RECONCILE.source || left.as_of !== CALIBER_DIFF_RECONCILE.as_of) {
        fail(`对账口径出处/时点不符：${JSON.stringify(left)}`);
      }
      if (right.caliber !== "flash" || right.label !== "快报" || right.value !== 12.1) {
        fail(`快报口径不符：${JSON.stringify(right)}`);
      }
      if (right.source !== CALIBER_DIFF_FLASH.source || right.as_of !== CALIBER_DIFF_FLASH.as_of) {
        fail(`快报口径出处/时点不符：${JSON.stringify(right)}`);
      }
      if (diff.body.delta !== 0.4 || diff.body.delta_definition !== "对账 − 快报" || diff.body.delta_abs !== 0.4) {
        fail(`差值不符：delta=${diff.body.delta} delta_definition=${diff.body.delta_definition} delta_abs=${diff.body.delta_abs}`);
      }

      // POST 并排对比与 GET 同口径（两口径数值、差值与各自出处/时点一致）。
      const viaPost = await h.call("POST", "/api/investment-research/caliber-diff", {
        body: { indicator: CALIBER_DIFF_INDICATOR },
      });
      if (viaPost.statusCode !== 200) fail(`POST 并排对比失败：HTTP ${viaPost.statusCode}`);
      const postProblems = judgeCaliberDiffPresent(viaPost.body);
      if (postProblems.length) fail(`POST 对比：${postProblems.join("；")}`);
      if (viaPost.body.delta !== 0.4 || viaPost.body.calibers[0].source !== CALIBER_DIFF_RECONCILE.source ||
          viaPost.body.calibers[1].as_of !== CALIBER_DIFF_FLASH.as_of) {
        fail(`POST 对比与 GET 不一致：${JSON.stringify({ delta: viaPost.body.delta, calibers: viaPost.body.calibers })}`);
      }

      // 口径顺序可指定：快报 − 对账 = -0.4。
      const reversed = await h.call("GET", "/api/investment-research/caliber-diff", {
        query: { indicator: CALIBER_DIFF_INDICATOR, calibers: "快报,对账" },
      });
      if (reversed.statusCode !== 200) fail(`反向对比失败：HTTP ${reversed.statusCode}`);
      const reversedProblems = judgeCaliberDiffPresent(reversed.body);
      if (reversedProblems.length) fail(`反向对比：${reversedProblems.join("；")}`);
      if (reversed.body.delta !== -0.4 || reversed.body.delta_definition !== "快报 − 对账") {
        fail(`反向差值不符：delta=${reversed.body.delta} delta_definition=${reversed.body.delta_definition}`);
      }

      // 负例自证：抹掉出处/时点、改错差值、清掉数值，同一判据都必须判红。
      for (const [name, mutate] of [
        ["抹掉对账出处", (b) => { b.calibers[0].source = ""; }],
        ["抹掉快报时点", (b) => { b.calibers[1].as_of = ""; }],
        ["改错差值", (b) => { b.delta = 0; }],
        ["清掉快报数值", (b) => { b.calibers[1].value = null; }],
        ["comparable 改 false", (b) => { b.comparable = false; }],
      ]) {
        const clone = structuredClone(diff.body);
        mutate(clone);
        if (!judgeCaliberDiffPresent(clone).length) fail(`负例未变红：${name}仍判通过`);
      }

      return `真实 loopback HTTP 登记对账 12.5（出处 fd-daas-mcp · alerts_get_series_latest，时点 2026-12-27）与快报 12.1（出处 投研快报 · 每日盘后，时点 2026-12-28T08:30:00+08:00）→ GET/POST 并排对比均返回两口径数值与差值 0.4（对账 − 快报）、各自带出处与时点；反向口径顺序差值 -0.4；负例（去出处/去时点/错差值/缺数值/可比性错）均判红`;
    } finally {
      await h.close();
    }
  })();
}

function caliberDiffAcc2() {
  return (async () => {
    const service = createCaliberDiffService({ now: () => CALIBER_DIFF_T0 });
    const h = await caliberDiffRouteHarness(service);
    try {
      // 只登记对账口径，快报口径缺数据。
      const recorded = await h.call("POST", "/api/investment-research/caliber-readings", {
        body: CALIBER_DIFF_RECONCILE,
      });
      if (recorded.statusCode !== 200 || recorded.body?.ok !== true || recorded.body?.recorded !== 1) {
        fail(`登记对账口径失败：HTTP ${recorded.statusCode} ${JSON.stringify(recorded.body).slice(0, 300)}`);
      }

      const diff = await h.call("GET", "/api/investment-research/caliber-diff", {
        query: { indicator: CALIBER_DIFF_INDICATOR },
      });
      if (diff.statusCode !== 200) fail(`缺报对比失败：HTTP ${diff.statusCode}`);
      const problems = judgeCaliberDiffMissing(diff.body, "flash");
      if (problems.length) fail(problems.join("；"));
      const missingEntry = diff.body.calibers.find((entry) => entry.caliber === "flash");
      if (missingEntry?.side !== "right" || !diff.body.missing_message.includes("不以零值参与对比") ||
          !diff.body.summary.includes("差值不计算") || !diff.body.summary.includes("快报：该口径缺报")) {
        fail(`缺报明示不完整：${JSON.stringify({ missingEntry, missing_message: diff.body.missing_message, summary: diff.body.summary })}`);
      }
      if (diff.body.delta === -12.5 || diff.body.delta === 12.5 || diff.body.delta === 0) {
        fail(`缺报被折算成零值参与对比：delta=${diff.body.delta}`);
      }
      if (JSON.stringify(diff.body.calibers).includes('"value":0')) {
        fail(`缺报口径被写成 0 值：${JSON.stringify(diff.body.calibers)}`);
      }
      const presentEntry = diff.body.calibers.find((entry) => entry.caliber === "reconcile");
      if (presentEntry?.status !== "present" || presentEntry.value !== 12.5 ||
          presentEntry.source !== CALIBER_DIFF_RECONCILE.source || presentEntry.as_of !== CALIBER_DIFF_RECONCILE.as_of) {
        fail(`有数据口径未保留数值/出处/时点：${JSON.stringify(presentEntry)}`);
      }

      // 负例自证：把缺报当 0 / 标成 present / 去掉「该口径缺报」文案 / 算出差值，同一判据都必须判红。
      for (const [name, mutate] of [
        ["缺报值写成 0", (b) => { b.calibers[1].value = 0; }],
        ["缺报标成 present", (b) => { b.calibers[1].status = "present"; b.calibers[1].present = true; b.calibers[1].missing = false; }],
        ["缺报文案抹掉", (b) => { b.calibers[1].message = ""; b.missing = []; b.missing_calibers = []; b.missing_message = null; }],
        ["差值为 0 仍算出", (b) => { b.delta = 0; }],
        ["差值当零值算", (b) => { b.delta = 12.5; }],
        ["comparable 改 true", (b) => { b.comparable = true; }],
        ["缺报口径从 calibers 消失", (b) => { b.calibers = b.calibers.filter((e) => e.caliber !== "flash"); }],
      ]) {
        const clone = structuredClone(diff.body);
        mutate(clone);
        if (!judgeCaliberDiffMissing(clone, "flash").length) fail(`负例未变红：${name}仍判通过`);
      }

      // 反向缺对账口径：只登记快报的指标同样明示缺报、差值 null。
      const onlyFlash = await h.call("POST", "/api/investment-research/caliber-readings", {
        body: { indicator: "000001_ma10", caliber: "快报", value: 8.8, source: "投研快报 · 每日盘后", as_of: "2026-12-28" },
      });
      if (onlyFlash.statusCode !== 200 || onlyFlash.body?.ok !== true) fail("登记快报口径失败");
      const reverseMissing = await h.call("POST", "/api/investment-research/caliber-diff", {
        body: { indicator: "000001_ma10" },
      });
      if (reverseMissing.statusCode !== 200) fail(`反向缺报对比失败：HTTP ${reverseMissing.statusCode}`);
      const reverseProblems = judgeCaliberDiffMissing(reverseMissing.body, "reconcile");
      if (reverseProblems.length) fail(`反向缺报：${reverseProblems.join("；")}`);
      if (reverseMissing.body.calibers[0].side !== "left" || reverseMissing.body.calibers[1].value !== 8.8) {
        fail(`反向缺报响应不符：${JSON.stringify(reverseMissing.body.calibers)}`);
      }

      // 两口径都缺报：分别明示「该口径缺报」，delta 仍为 null。
      const none = await h.call("POST", "/api/investment-research/caliber-diff", {
        body: { indicator: "未登记指标" },
      });
      if (none.statusCode !== 200) fail(`双缺报对比失败：HTTP ${none.statusCode}`);
      const noneProblems = judgeCaliberDiffMissing(none.body, "reconcile");
      if (noneProblems.length) fail(`双缺报：${noneProblems.join("；")}`);
      if (none.body.calibers.some((entry) => entry.status !== "missing" || entry.value !== null || entry.message !== CALIBER_DIFF_MISSING_LABEL)) {
        fail(`双缺报未逐条明示：${JSON.stringify(none.body.calibers)}`);
      }

      // 真实的 0 是有效读数：与缺报严格区分，参与对比。
      const zeroRecorded = await h.call("POST", "/api/investment-research/caliber-readings", {
        body: { readings: [
          { indicator: "000300_close", caliber: "对账", value: 0, source: "对账底稿", as_of: "2026-12-27" },
          { indicator: "000300_close", caliber: "快报", value: 1.5, source: "投研快报", as_of: "2026-12-28" },
        ] },
      });
      if (zeroRecorded.statusCode !== 200 || zeroRecorded.body?.recorded !== 2) fail("登记真实 0 读数失败");
      const zeroIsReal = await h.call("GET", "/api/investment-research/caliber-diff", {
        query: { indicator: "000300_close" },
      });
      if (zeroIsReal.statusCode !== 200 || zeroIsReal.body?.comparable !== true ||
          zeroIsReal.body.calibers[0].status !== "present" || zeroIsReal.body.calibers[0].value !== 0 ||
          zeroIsReal.body.delta !== -1.5) {
        fail(`真实 0 未按有效读数参与对比：${JSON.stringify(zeroIsReal.body)}`);
      }

      return `真实 loopback HTTP 只登记对账口径 → GET 对比返回 200：comparable=false、delta/delta_abs/delta_pct 均为 null，快报口径 status=missing、value/source/as_of=null、message=「该口径缺报」，missing_message/summary 均明示「该口径缺报」且注明「不以零值参与对比」「差值不计算」，未出现 value:0 或 -12.5/12.5 差值；反向缺对账口径、双口径都缺报同样逐条明示且不计算差值；真实 0 读数仍可比（delta=-1.5）；负例（缺报写 0/标 present/抹文案/算差值/可比性错/缺条目）均判红`;
    } finally {
      await h.close();
    }
  })();
}


const CHECKS = {
  "us-inv-demo-first-run.acc-inv-first-1": checkFirstRun,
  "us-inv-demo-first-run.acc-inv-first-2": checkFieldParity,
  "us-inv-series-lookup.acc-inv-series-1": checkSeriesLookup,
  "us-inv-series-lookup.acc-inv-series-2": checkSeriesFieldParity,
  [`${AGENT_STORY}.acc-inv-wire-1`]: checkAgentWiring,
  [`${AGENT_STORY}.acc-inv-wire-2`]: checkRepeatedCallMonotonic,
  "us-inv-alert-backtest.acc-inv-bt-1": alertBacktestAcc1,
  "us-inv-alert-backtest.acc-inv-bt-2": alertBacktestAcc2,
  "us-inv-alert-delivery-log.acc-inv-ad-1": checkAlertDeliveryLog,
  "us-inv-alert-delivery-log.acc-inv-ad-2": checkAlertDeliveryRetry,
  [`${DASHBOARD_STORY}.acc-inv-dash-1`]: dashboardCaliberAcc1,
  [`${DASHBOARD_STORY}.acc-inv-dash-2`]: dashboardCaliberAcc2,
  [`${READONLY_GUARD_STORY}.acc-inv-ro-1`]: readonlyGuardAcc1,
  [`${READONLY_GUARD_STORY}.acc-inv-ro-2`]: readonlyGuardAcc2,
  [`${ALERT_SUB_STORY}.acc-inv-alert-1`]: alertSubscribeAcc1,
  [`${ALERT_SUB_STORY}.acc-inv-alert-2`]: alertSubscribeAcc2,
  [`${SERIES_REGISTRY_STORY}.acc-inv-reg-1`]: seriesRegistryAcc1,
  [`${SERIES_REGISTRY_STORY}.acc-inv-reg-2`]: seriesRegistryAcc2,
  [`${CALIBER_DIFF_STORY}.acc-inv-cd-1`]: caliberDiffAcc1,
  [`${CALIBER_DIFF_STORY}.acc-inv-cd-2`]: caliberDiffAcc2,
};

async function runOne(key) {
  const check = CHECKS[key];
  if (!check) return { key, unknown: true };
  try {
    return { key, detail: await check() };
  } catch (err) {
    return { key, error: err?.message ?? String(err) };
  }
}

if (all) {
  let failed = 0;
  for (const key of Object.keys(CHECKS)) {
    const r = await runOne(key);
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
const result = await runOne(key);
if (result.error) {
  console.error(`FAIL ${key}: ${result.error}`);
  process.exit(1);
}
console.log(`pass ${key}: ${result.detail}`);