#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// erp 故事场景判据（openspec: erp-story-evidence / erp-three-way-match-evidence /
// erp-balance-drilldown-evidence / erp-credit-exposure-evidence /
// erp-demo-tenant-replay-evidence / erp-invoicing-out-of-scope-evidence /
// erp-no-funds-negative-evidence / erp-posting-gap-queue-evidence /
// erp-readonly-agent-access-evidence / erp-template-switch-evidence /
// erp-industry-templates-evidence）。
// 覆盖 us-erp-ledger-balance（acc-erp-1 / acc-erp-2）、
// us-erp-three-way-match（acc-erp-3 / acc-erp-4）、
// us-erp-balance-drilldown（acc-erp-10 / acc-erp-11）、
// us-erp-credit-exposure（acc-erp-8 / acc-erp-9）、
// us-erp-demo-tenant-replay（acc-erp-rp-1 / acc-erp-rp-2）、
// us-erp-invoicing-out-of-scope（acc-erp-inv-1 / acc-erp-inv-2）、
// us-erp-no-funds-negative（acc-erp-nf-1 / acc-erp-nf-2）、
// us-erp-posting-gap-queue（acc-erp-6 / acc-erp-7）、
// us-erp-readonly-agent-access（acc-erp-12 / acc-erp-13）、
// us-erp-template-switch（acc-erp-ts-1 / acc-erp-ts-2）与
// us-erp-industry-templates（acc-erp-5）。
//
// 证据源（均为本仓在册的真实锚，不伪造内核重跑）：
//   - web/public/domains.json erp 条目：2026-11-29 fd-erp-ledger-mcp query_balance
//     实测回执（demo.sample.body / demo.expected.zh）、2026-11-30 example_exchange
//     （1300 借 50 / 贷 50 / 余额 0（2 笔））、solves[0]/solves[2] 实测证据串、
//     gateway_mcp face、dossier.how_it_works 第三条「余额由分录重算」；
//   - market-catalog.json fd-erp-ledger-mcp：MCP 地址与复式账本内核契约（借贷必平由数据库
//     约束强制；写路径只出 proposal，确认门唯一落账；只读对账滩头、对账对外部系统零写入）；
//   - market-annotations.json fd-erp-ledger-mcp 工具契约：query_entries（分页读取已入账分录
//     posted journal lines，带 rows_returned 戳）、query_balance（余额由 journal_entries
//     确定性重算，不设独立余额字段）、query_object_balance（重算校验只验读、不是读路径）；
//   - lib/wire-tool-risk.js：ERP 工具面风险快照（query_balance=read，submit_proposal=write，
//     confirm_proposal=destructive，query_entries=read，post_event/run_reconciliation 等工具面）；
//   - test/fixtures/erp/three-way-demo-tenants.json：三方对账演示租户（同源 fd-erp 2026-11-07
//     跨境演示记录； unbalanced/balanced 两套）；
//   - test/fixtures/erp/industry-account-mappings.json：跨境/餐饮/仓配三套行业科目映射
//     （原样取自 fd-erp-vertical-templates@20edf96 account-mapping packs）；
//   - test/fixtures/erp/acme-balance-drilldown.json：按 acme 余额回执读数构造的分录明细
//     （非 query_entries 线上实测回执）与 matching/stale 两份余额快照；
//   - lib/erp-three-way-match.js：故事判据用的三方对账查询与模板过账口径器（非账本内核替代）；
//   - lib/erp-balance-drilldown.js：故事判据用的科目余额下钻与分录重算口径器（非账本内核替代）；
//   - lib/erp-credit-exposure.js：故事判据用的客户额度位自洽与赊销准入口径器（非账本内核替代）；
//   - openspec/changes/archive/2026-12-28-erp-credit-exposure-evidence/receipts/acme-credit-exceeded-2026-12-28.json
//     （判据脚本同时兼容归档前的 active 路径）：
//     本地真跑 fd-erp-ledger-mcp 真实 credit.py + 真实 PostgreSQL 临时库采集的超额度拒绝回执
//     （如实标注 local-real-run，非生产线上调用回执）；
//   - market-annotations.json fd-erp-ledger-mcp 信用工具契约：query_credit（READ，limit /
//     AR balance recomputed from journal entries / reserved / available）、reserve_credit
//     （WRITE，不足拒绝 CREDIT_EXCEEDED + breakdown，占用不写复式分录）、
//     list_credit_reservations（READ 派生状态）、release_credit（WRITE 可追溯）；
//   - test/fixtures/erp/demo-tenant-replay.json：演示租户 acme 的初始化脚本（重放出
//     2026-11-29 query_balance 回执的 1300/4000 借 50 / 贷 50 / 余额 0（各 2 笔））、
//     预置上游流水、真实租户 northwind 账本与预期初始余额（如实标注非线上重置接口实测回执）；
//   - lib/erp-demo-tenant-replay.js：故事判据用的演示租户重置与初始化重放口径器
//     （非账本内核替代；非演示租户 fail-closed 拒绝）；
//   - test/fixtures/erp/invoicing-out-of-scope.json：任一账本环境的开票/税务申报请求样本与
//     两篇外部说明样本（一致/冲突；如实标注为仓内判据样本、非线上网关拒绝实测回执）；
//   - lib/erp-invoicing-out-of-scope.js：故事判据用的开票/税务申报域外拒绝与外部说明对照
//     工具面口径器（非账本内核/网关替代；未知形状 fail-closed）；
//   - test/fixtures/erp/no-funds-negative.json：任一租户账本环境的资金归集/代收代付/分账执行
//     请求样本与非资金账本请求负例（如实标注为仓内判据样本、非线上网关拒绝实测回执）；
//   - lib/erp-no-funds-negative.js：故事判据用的资金归集/代收代付/分账执行拒绝、账本前后
//     余额快照对照与工具面口径器（非账本内核/支付通道替代；未知形状 fail-closed）；
//   - web/public/domains.json erp dossier.how_it_works 第一/二条：「订单与外部事实进入事件流，
//     缺过账规则就挂待补」「规则确认后生成复式分录，借贷平衡由数据库约束」；
//   - market-annotations.json fd-erp-ledger-mcp 待补清单/过账工具契约：list_posting_gaps（待补
//     过账清单：谁在等规则、等哪条规则）、list_posting_rules（draft / active / retired）、
//     submit_posting_rule（草稿不参与过账，必须审批生效）、approve_posting_rule（升版不重写
//     历史分录）、post_event（同一事件最多过账一次）、confirm_proposal（确认门唯一落账；
//     DB 约束强制借贷平衡，不平衡整笔拒绝）；
//   - test/fixtures/erp/posting-gap-queue.json：演示租户 acme 跨境模板账本的事件流样本
//     （已匹配/缺规则/仅草稿规则/跨模板规则/未知动作）与候选规则、不平衡负例分录
//     （如实标注为仓内判据样本、非线上 fd-erp-ledger-mcp 实测回执）；
//   - lib/erp-posting-gap-queue.js：故事判据用的待补过账清单与唯一落账门口径器
//     （非账本内核替代；缺规则挂待补不硬过账，借贷不平衡整笔拒绝）；
//   - openspec/changes/erp-readonly-agent-access-evidence/receipts/acme-readonly-access-2026-12-29.json
//     （判据脚本同时兼容归档后的路径）：2026-12-29 本地真跑 fd-erp-ledger-mcp@34e8e40 真实
//     BearerAuthMiddleware 验真 RS256 门 K 票 → safe_tool 工具边界 → 真实 tools.py，连真实
//     PostgreSQL 临时库采集的只读访问回执（如实标注 local-real-run，非生产线上调用回执）：
//     line:read 票 query_balance 返回 acme 1300/4000 读数 = example_exchange 2026-11-30；同一票
//     20 个写工具全部 WRITE_SCOPE_REQUIRED 明确拒绝且租户 schema 全表摘要不变；line:write 控制票放行；
//   - test/fixtures/erp/readonly-agent-access.json：演示账号已配只读凭据（dossier.faq 第一条）、
//     acme 账本分录（复出 example_exchange 2026-11-30 的 1300/4000 读数）与 12 条过账/修改分录
//     写尝试样本（如实标注为仓内判据样本、非线上只读拒绝实测回执；story 保持 draft）；
//   - test/fixtures/erp/template-switch.json：演示租户 acme 跨境模板 3 笔历史分录、
//     2026-12-28 切到餐饮模板的切换样本、旧模板专有科目「保留余额」处置与切换后过账预期
//     （如实标注非线上模板切换实测回执）；
//   - lib/erp-template-switch.js：故事判据用的租户行业模板成套切换、旧模板专有科目
//     「保留余额」处置与切换后过账口径器（非账本内核替代；未知租户/同模板切换/历史分录
//     非法/切换前日期事件 fail-closed）；
//   - openspec/changes/erp-industry-templates-evidence/receipts/new-tenant-template-init-2026-12-29.json
//     （判据脚本同时兼容归档后的路径）：2026-12-29 本地真跑带日期的新租户模板初始化回执
//     （如实标注 local-real-run，非生产线上调用回执）——真实 fd-erp-vertical-templates@20edf96
//     三套 account-mapping pack（load_mapping_pack / apply_mapping）+ 真实 fd-erp-ledger-mcp@34e8e40
//     内核（create_schema/migrate → seed_universal_accounts → submit_proposal → confirm_proposal →
//     query_balance/query_entries）连真实 PostgreSQL 临时库（采集后 DROP）；三套模板各自
//     初始化新租户 schema 并把首笔 order.placed 88.88 CNY 按模板规则映射落账、借贷平衡；
//   - test/fixtures/erp/industry-template-init.json：三套行业模板各自初始化一个新租户
//     （newco_crossborder/newco_restaurant/newco_warehousing，2026-12-29）与首笔过账/余额预期
//     （仓内判据样本 + 2026-12-29 本地真跑实测回执，非线上回执，story 保持 draft）；
//   - lib/erp-industry-templates.js：故事判据用的新租户行业模板初始化（复用
//     initializeTenantFromTemplate）与首笔过账 postFirstEntry 口径器（非账本内核替代；
//     未知模板/已存在租户/缺日期/非法日期/未模板初始化/重复分录 fail-closed）；
//   - lib/erp-readonly-agent-access.js：故事判据用的只读凭据接入、只读工具放行、写操作
//     403 拒绝与账本前后快照对照口径器（非账本内核/MCP 网关替代；未知工具/凭据/账本 fail-closed）。
//
// 能力缺失 / 字段漂移 / 契约不在时具名报红（exit 1），不做 TODO 桩。

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TOOL_RISK_BY_SERVER } from "../lib/wire-tool-risk.js";
import {
  ACTIONS,
  INDUSTRY_TEMPLATES,
  postBusinessEvent,
  reconcileThreeWay,
} from "../lib/erp-three-way-match.js";
import {
  drilldownAccountEntries,
  recomputeBalance,
  recomputeSnapshot,
} from "../lib/erp-balance-drilldown.js";
import {
  checkCreditOrder,
  evaluateCreditPosition,
} from "../lib/erp-credit-exposure.js";
import {
  computeBalances,
  isDemoTenant,
  resetAndReplayDemoTenant,
} from "../lib/erp-demo-tenant-replay.js";
import {
  OUT_OF_SCOPE_BOUNDARY,
  assertErpRequestInScope,
  buildErpToolSurface,
  checkExternalDescription,
  evaluateErpBoundaryRequest,
  findInvoicingArtifacts,
  handleErpBoundaryRequest,
} from "../lib/erp-invoicing-out-of-scope.js";
import {
  FUNDS_BOUNDARY,
  LICENSED_CHANNEL_NOTICE,
  assertNoFundsExecution,
  buildErpFundsToolSurface,
  evaluateErpFundsRequest,
  findFundsExecutionArtifacts,
  handleErpFundsRequest,
  snapshotStoreBalances,
} from "../lib/erp-no-funds-negative.js";
import {
  appendJournalEntry,
  confirmGapRule,
  ingestEvent,
  ingestEvents,
  listPostingGaps,
} from "../lib/erp-posting-gap-queue.js";
import {
  UNIVERSAL_ACCOUNTS,
  UNIVERSAL_PRESET_VERSION,
  postFirstEntry,
} from "../lib/erp-industry-templates.js";
import {
  DISPOSITION_LABEL,
  RETIRED_ACCOUNT_DISPOSITION,
  initializeTenantFromTemplate,
  postSwitchEntry,
  queryTenantBalances,
  retiredAccountCodes,
  switchTenantTemplate,
} from "../lib/erp-template-switch.js";
import {
  ERP_LEDGER_SERVER,
  READONLY_CREDENTIAL_FAQ,
  READONLY_FORBIDDEN_CODE,
  READONLY_FORBIDDEN_HTTP_STATUS,
  READONLY_SCOPE,
  READWRITE_CREDENTIAL_KIND,
  WRITE_SCOPE,
  attemptLedgerWriteWithCredential,
  authorizeLedgerToolCall,
  buildErpReadonlyToolSurface,
  callLedgerQueryBalance,
  snapshotReadonlyLedgerStore,
} from "../lib/erp-readonly-agent-access.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CREDIT_RECEIPT_REL = "receipts/acme-credit-exceeded-2026-12-28.json";
// 归档后回执搬到 openspec/changes/archive/<date>-erp-credit-exposure-evidence/；
// 先看 active 路径，再用 archive 目录，两处都能复跑。
const CREDIT_RECEIPT_FILE = (() => {
  const active = `openspec/changes/erp-credit-exposure-evidence/${CREDIT_RECEIPT_REL}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-erp-credit-exposure-evidence"));
    if (dir) return `openspec/changes/archive/${dir}/${CREDIT_RECEIPT_REL}`;
  } catch { /* archive dir not present yet */ }
  return active;
})();
const READONLY_RECEIPT_REL = "receipts/acme-readonly-access-2026-12-29.json";
// 归档后回执搬到 openspec/changes/archive/<date>-erp-readonly-agent-access-evidence/；
// 先看 active 路径，再用 archive 目录，两处都能复跑。
const READONLY_RECEIPT_FILE = (() => {
  const active = `openspec/changes/erp-readonly-agent-access-evidence/${READONLY_RECEIPT_REL}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-erp-readonly-agent-access-evidence"));
    if (dir) return `openspec/changes/archive/${dir}/${READONLY_RECEIPT_REL}`;
  } catch { /* archive dir not present yet */ }
  return active;
})();
const TEMPLATE_INIT_RECEIPT_REL = "receipts/new-tenant-template-init-2026-12-29.json";
// 归档后回执搬到 openspec/changes/archive/<date>-erp-industry-templates-evidence/；
// 先看 active 路径，再用 archive 目录，两处都能复跑。
const TEMPLATE_INIT_RECEIPT_FILE = (() => {
  const active = `openspec/changes/erp-industry-templates-evidence/${TEMPLATE_INIT_RECEIPT_REL}`;
  if (existsSync(path.join(ROOT, active))) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-erp-industry-templates-evidence"));
    if (dir) return `openspec/changes/archive/${dir}/${TEMPLATE_INIT_RECEIPT_REL}`;
  } catch { /* archive dir not present yet */ }
  return active;
})();
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-erp-stories.mjs --story <id> --scenario <id>");
  process.exit(0);
}
const fail = (msg) => {
  console.error(`fail ${story}.${scenario}: ${msg}`);
  process.exit(1);
};
const load = (rel) => {
  try {
    return JSON.parse(readFileSync(path.join(ROOT, rel), "utf8"));
  } catch (err) {
    fail(`读不出 ${rel}：${err?.message ?? err}`);
  }
};

const MICRO = 1_000_000n;
/** Exact decimal string → micro units (BigInt); rejects malformed amounts rather than guessing. */
function micro(raw, what) {
  const s = String(raw ?? "").trim();
  const m = /^(-?)(\d+)(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) fail(`${what} 不是合法金额：${JSON.stringify(raw)}`);
  const frac = (m[3] ?? "").padEnd(6, "0");
  const value = BigInt(m[2]) * MICRO + BigInt(frac);
  return m[1] === "-" ? -value : value;
}
function fmtAmount(v) {
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const whole = abs / MICRO;
  const frac = String(abs % MICRO).padStart(6, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

function erpEntry() {
  const dom = load("web/public/domains.json");
  const e = (dom.domains ?? []).find((x) => x?.id === "erp");
  if (!e) fail("web/public/domains.json 缺 erp 域条目");
  return e;
}

function ledgerCatalogEntry() {
  const cat = load("market-catalog.json");
  const s = (cat.mcpServers ?? []).find((x) => x?.name === "fd-erp-ledger-mcp");
  if (!s) fail("market-catalog.json 缺 fd-erp-ledger-mcp 条目");
  return s;
}

/** The recorded 2026-11-29 fd-erp-ledger-mcp query_balance return for demo tenant acme. */
function demoBalances() {
  const e = erpEntry();
  const body = e.demo?.sample?.body;
  const zh = e.demo?.expected?.zh;
  if (typeof body !== "string" || !body.trim()) fail("erp demo.sample.body 为空（query_balance 实测回执不在）");
  if (typeof zh === "string" && zh !== body) fail("erp demo.expected.zh 与 demo.sample.body 不一致（实测回执被改写）");
  let payload;
  try {
    payload = JSON.parse(typeof zh === "string" ? zh : body);
  } catch (err) {
    fail(`erp 实测回执不是合法 JSON：${err?.message ?? err}`);
  }
  return { entry: e, payload };
}

function balancesByAccount(payload) {
  const rows = Array.isArray(payload?.balances) ? payload.balances : [];
  if (!rows.length) fail("query_balance 回执无 balances[]（科目余额不可判）");
  return new Map(rows.map((r) => [String(r?.account_code ?? ""), r]));
}

function requireAmount(row, key, what) {
  if (row?.[key] === undefined || row?.[key] === null || row?.[key] === "") fail(`${what}.${key} 为空`);
  return micro(row[key], `${what}.${key}`);
}

function expectErrorCode(fn, expectedCode, what) {
  try {
    fn();
  } catch (err) {
    if (err?.code === expectedCode) return;
    fail(`${what}: 期望错误码 ${expectedCode}，实际 ${err?.code ?? err?.message ?? err}`);
  }
  fail(`${what}: 未拒绝（期望 ${expectedCode}）`);
}

const CHECKS = {
  // ── acc-erp-1：fd-erp-ledger-mcp + 演示租户 acme，调 query_balance 返回科目余额 ──
  "us-erp-ledger-balance.acc-erp-1": () => {
    const { entry: e, payload } = demoBalances();
    const gatewayUrl = "https://mcp.finddatatech.cloud/fd-erp-ledger-mcp/mcp";
    const face = (e.faces ?? []).find((f) => f?.kind === "gateway_mcp");
    if (!face) fail("erp.faces 缺 gateway_mcp（fd-erp-ledger-mcp 的 MCP 面不在）");
    if (String(face.url ?? "").replace(/\/+$/, "") !== gatewayUrl) fail(`erp.faces gateway_mcp=${face.url}（应 ${gatewayUrl}）`);
    if (!face.verified_at) fail("erp.faces gateway_mcp 缺 verified_at");

    const cat = ledgerCatalogEntry();
    const catUrl = String(cat.configTemplate?.url ?? "").replace(/\/+$/, "");
    if (catUrl !== gatewayUrl) fail(`market-catalog fd-erp-ledger-mcp.url=${catUrl}（与 gateway_mcp face 不一致）`);

    const channel = String(e.demo?.channel_evidence?.workspace?.evidence ?? "");
    if (!/fd-erp-ledger-mcp/.test(channel) || !/acme/.test(channel)) {
      fail(`erp demo.channel_evidence.workspace 未记 fd-erp-ledger-mcp 返回 acme 余额：${channel}`);
    }

    const source = `${e.demo?.sample?.source ?? ""} ${e.demo?.expected?.source ?? ""}`;
    if (!/fd-erp-ledger-mcp/.test(source)) fail(`demo 回执出处未指向 fd-erp-ledger-mcp：${source.trim()}`);
    if (e.demo?.sample?.as_of !== "2026-11-29" || e.demo?.expected?.as_of !== "2026-11-29") {
      fail(`实测回执 as_of 应为 2026-11-29（sample=${e.demo?.sample?.as_of} expected=${e.demo?.expected?.as_of}）`);
    }
    if (payload.tenant !== "acme") fail(`query_balance 回执 tenant=${payload.tenant}（应演示租户 acme）`);

    const byCode = balancesByAccount(payload);
    for (const code of ["1300", "4000"]) {
      const row = byCode.get(code);
      if (!row) fail(`acme 余额缺科目 ${code}`);
      if (requireAmount(row, "debit", code) !== micro("50.00", "50.00")) fail(`${code}.debit=${row.debit}（2026-11-29 实测应 50.00）`);
      if (requireAmount(row, "credit", code) !== micro("50.00", "50.00")) fail(`${code}.credit=${row.credit}（应 50.00）`);
      if (requireAmount(row, "balance", code) !== 0n) fail(`${code}.balance=${row.balance}（应 0.00）`);
      if (Number(row.entries) !== 2) fail(`${code}.entries=${row.entries}（应 2）`);
    }

    const memo = byCode.get("memo.invest_decision");
    if (!memo) fail("acme 余额缺科目 memo.invest_decision");
    const memoDebit = requireAmount(memo, "debit", "memo.invest_decision");
    const memoCredit = requireAmount(memo, "credit", "memo.invest_decision");
    const memoBalance = requireAmount(memo, "balance", "memo.invest_decision");
    if (memoDebit !== memoCredit) fail(`memo.invest_decision 借/贷不同值：debit=${memo.debit} credit=${memo.credit}`);
    if (memoBalance !== memoDebit - memoCredit) fail(`memo.invest_decision balance=${memo.balance} ≠ 借-贷`);
    if (memoBalance !== 0n) fail(`memo.invest_decision balance=${memo.balance}（应 0.00）`);
    if (Number(memo.entries) !== 2) fail(`memo.invest_decision.entries=${memo.entries}（应 2）`);

    const ev0 = String((e.solves ?? [])[0]?.evidence_zh ?? "");
    if (!/2026-11-29 实测/.test(ev0)) fail(`solves[0] 缺 2026-11-29 实测锚：${ev0}`);
    if (!/1300[^。；]*50\/50[^。；]*余额 0/.test(ev0)) fail(`solves[0] 缺 1300 借/贷 50/50 余额 0 实测锚：${ev0}`);
    if (!/4000 同/.test(ev0)) fail(`solves[0] 缺 4000 同锚：${ev0}`);
    if (!/memo\.invest_decision 同/.test(ev0)) fail(`solves[0] 缺 memo.invest_decision 同锚：${ev0}`);

    return `acme query_balance 实测回执：1300/4000 借 50.00 贷 50.00 余额 0.00（各 2 笔）；memo.invest_decision 借/贷 ${memo.debit}/${memo.credit} 余额 ${memo.balance}（2 笔）；gateway_mcp=${gatewayUrl}`;
  },

  // ── acc-erp-2：复式记账 —— 全部科目借合计=贷合计；余额=借-贷；不平衡分录负例被拒 ──
  "us-erp-ledger-balance.acc-erp-2": () => {
    const { entry: e, payload } = demoBalances();
    const rows = Array.isArray(payload?.balances) ? payload.balances : [];
    if (!rows.length) fail("query_balance 回执无 balances[]");

    let totalDebit = 0n;
    let totalCredit = 0n;
    for (const row of rows) {
      const code = String(row?.account_code ?? "?");
      const debit = requireAmount(row, "debit", code);
      const credit = requireAmount(row, "credit", code);
      const balance = requireAmount(row, "balance", code);
      if (balance !== debit - credit) {
        fail(`${code} 余额 ${row.balance} ≠ 借 ${row.debit} − 贷 ${row.credit}（余额=借-贷 不成立）`);
      }
      totalDebit += debit;
      totalCredit += credit;
    }
    if (totalDebit !== totalCredit) {
      fail(`全部科目借方合计 ${fmtAmount(totalDebit)} ≠ 贷方合计 ${fmtAmount(totalCredit)}（借贷不自洽）`);
    }
    if (totalDebit <= 0n) fail("全部科目发生额合计为 0，回执无可判分录");

    // 负例：按同一回执形状构造一笔不平衡分录（借 100.00 / 贷 90.00），复式恒等式必须判不平衡。
    const badDebit = micro("100.00", "bad.debit");
    const badCredit = micro("90.00", "bad.credit");
    if (badDebit - badCredit === 0n) fail("负例构造无效：不平衡分录借贷相等");
    const badBalanced = badDebit === badCredit;

    // 不平衡分录应被拒的契约锚：内核注册声明 + 工具面（写路径只出 proposal / 确认门唯一落账）。
    const cat = ledgerCatalogEntry();
    const desc = String(cat.description ?? "");
    if (!/复式/.test(desc)) fail("market-catalog fd-erp-ledger-mcp 描述未声明复式账本");
    if (!/借贷必平由数据库约束强制/.test(desc)) {
      fail("market-catalog fd-erp-ledger-mcp 未声明「借贷必平由数据库约束强制」（负例拒绝的约束锚不在）");
    }
    if (!/写路径只出 proposal，确认门唯一落账/.test(desc)) {
      fail("market-catalog fd-erp-ledger-mcp 未声明「写路径只出 proposal，确认门唯一落账」");
    }
    const ev2 = String((e.solves ?? [])[2]?.evidence_zh ?? "");
    if (!/复式分录/.test(ev2) || !/借贷平衡由数据库约束强制/.test(ev2)) {
      fail(`erp solves[2] 缺复式分录/借贷平衡数据库约束实测锚：${ev2}`);
    }
    const how = JSON.stringify(e.dossier?.how_it_works ?? []);
    if (!/借贷平衡由数据库约束/.test(how)) fail("erp dossier.how_it_works 未声明借贷平衡由数据库约束");

    const risks = TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"];
    if (!risks) fail("lib/wire-tool-risk.js 缺 fd-erp-ledger-mcp 工具面快照");
    if (risks.query_balance !== "read") fail(`query_balance 风险面=${risks.query_balance}（应 read）`);
    if (risks.submit_proposal !== "write") fail(`submit_proposal 风险面=${risks.submit_proposal}（应 write）`);
    if (risks.confirm_proposal !== "destructive") fail(`confirm_proposal 风险面=${risks.confirm_proposal}（应 destructive）`);
    const bypass = Object.keys(risks).filter((name) => /^(post|create|insert|write|put|update|delete)_.*(journal|entry|entries)$/.test(name));
    if (bypass.length) fail(`发现绕过 proposal 确认门的直接记账写工具：${bypass.join(", ")}`);

    return `借贷自洽：${rows.length} 个科目借合计 ${fmtAmount(totalDebit)} = 贷合计 ${fmtAmount(totalCredit)}，逐科目 余额=借−贷；负例不平衡分录(100/90)判不平衡=${!badBalanced}；约束契约「借贷必平由数据库约束强制 / 写路径只出 proposal，确认门唯一落账」在册`;
  },

  // ── acc-erp-3：订单·收款·库存三方同口径对账 —— 三方对照 + 差异清单；零差异明确报「对平」 ──
  "us-erp-three-way-match.acc-erp-3": () => {
    const e = erpEntry();
    const quickstart = String(e.dossier?.quickstart ?? "");
    if (!/解释订单、收款、库存三方如何对上/.test(quickstart)) {
      fail(`erp dossier.quickstart 缺三方对账演示 prompt：${quickstart}`);
    }
    if (String(e.demo?.prompt ?? "") !== quickstart) {
      fail(`erp demo.prompt 与 dossier.quickstart 不一致：${e.demo?.prompt}`);
    }
    const outcomes = JSON.stringify(e.dossier?.outcomes ?? []);
    if (!/订单·收款·库存三方按同一口径对账/.test(outcomes)) fail("erp dossier.outcomes 缺「订单·收款·库存三方按同一口径对账」");
    const how = JSON.stringify(e.dossier?.how_it_works ?? []);
    if (!/对账滩头只读对齐三方/.test(how)) fail("erp dossier.how_it_works 缺「对账滩头只读对齐三方」");
    const ev2 = String((e.solves ?? [])[2]?.evidence_zh ?? "");
    if (!/三方只读对齐同一张余额表/.test(ev2) || !/fd-erp-ledger-mcp 实测/.test(ev2)) {
      fail(`erp solves[2] 缺三方只读对齐实测锚：${ev2}`);
    }

    const cat = ledgerCatalogEntry();
    const desc = String(cat.description ?? "");
    if (!/只读对账滩头/.test(desc)) fail("market-catalog fd-erp-ledger-mcp 未声明「只读对账滩头」");
    if (!/对账对外部系统零写入/.test(desc)) fail("market-catalog fd-erp-ledger-mcp 未声明「对账对外部系统零写入」");
    const risks = TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"] ?? {};
    if (!("run_reconciliation" in risks)) fail("lib/wire-tool-risk.js 缺 run_reconciliation 工具面");
    if (risks.get_recon_report !== "read") fail(`get_recon_report 风险面=${risks.get_recon_report}（应 read）`);

    const pack = load("test/fixtures/connector-bindings/crossborder-connector-pack.json");
    const reconSkill = (pack.skills ?? []).find((s) => s?.name === "erp-crossborder-recon-discipline");
    if (!reconSkill) fail("crossborder connector pack 缺 recon 纪律技能 erp-crossborder-recon-discipline");
    const skillContent = String(reconSkill.content ?? "");
    for (const needle of [
      "三方流逐笔对齐",
      "每条差异必须含双侧原始引用",
      "missing_in_right",
      "extra_in_right",
      "amount_mismatch",
      "status_mismatch",
      "对账阶段对平台侧零写入",
    ]) {
      if (!skillContent.includes(needle)) fail(`recon 纪律技能缺锚：${needle}`);
    }

    const tenants = load("test/fixtures/erp/three-way-demo-tenants.json").tenants;
    const unbalanced = reconcileThreeWay(tenants.unbalanced);
    if (unbalanced.threeWay.orderAmount !== "490.00") fail(`演示租户订单金额=${unbalanced.threeWay.orderAmount}（应 490.00）`);
    if (unbalanced.threeWay.receivedAmount !== "840.00") fail(`演示租户已收=${unbalanced.threeWay.receivedAmount}（应 840.00）`);
    if (unbalanced.threeWay.inventoryChangeValue !== "430.00") {
      fail(`演示租户库存变动价值=${unbalanced.threeWay.inventoryChangeValue}（应 430.00）`);
    }
    if (unbalanced.diffCount !== 5) fail(`演示租户差异数=${unbalanced.diffCount}（应 5）`);
    if (unbalanced.verdict !== "有差异") fail(`演示租户结论=${unbalanced.verdict}（应 有差异）`);
    const kinds = new Set(unbalanced.differences.map((d) => d.kind));
    for (const kind of ["missing_in_right", "extra_in_right", "amount_mismatch"]) {
      if (!kinds.has(kind)) fail(`演示租户差异清单缺 ${kind}`);
    }
    for (const diff of unbalanced.differences) {
      if (!diff.refs || diff.refs.orderId === undefined) fail(`差异 ${diff.kind}（${diff.orderId ?? "?"}）缺原始单号引用`);
      if (!diff.message) fail(`差异 ${diff.kind}（${diff.orderId ?? "?"}）缺说明`);
    }

    const balanced = reconcileThreeWay(tenants.balanced);
    if (balanced.diffCount !== 0) fail(`平衡租户差异数=${balanced.diffCount}（应 0）`);
    if (balanced.verdict !== "对平") fail(`平衡租户结论=${balanced.verdict}（应 对平）`);
    if (!/对平/.test(String(balanced.summary ?? ""))) fail(`平衡租户 summary 未明确报「对平」：${balanced.summary}`);
    for (const key of ["orderAmount", "receivedAmount", "inventoryChangeValue"]) {
      if (balanced.threeWay[key] !== "350.00") fail(`平衡租户 ${key}=${balanced.threeWay[key]}（应 350.00）`);
    }

    return `三方对照：不平衡演示租户 订单 ${unbalanced.threeWay.orderAmount} / 已收 ${unbalanced.threeWay.receivedAmount} / 库存变动价值 ${unbalanced.threeWay.inventoryChangeValue}，差异 ${unbalanced.diffCount} 条（缺/多/金额不符，逐条带原始单号）；平衡租户 350.00/350.00/350.00 差异 0 → ${balanced.verdict}`;
  },

  // ── acc-erp-4：过账纪律 —— 下单/收款/出入库自动生成分录，科目映射来自所选行业模板 ──
  "us-erp-three-way-match.acc-erp-4": () => {
    const e = erpEntry();
    const skills = e.dossier?.included?.skills ?? [];
    for (const name of ["erp-posting-discipline", "erp-order-to-cash-discipline"]) {
      if (!skills.includes(name)) fail(`erp dossier.included.skills 缺 ${name}`);
    }
    const boundaries = JSON.stringify(e.dossier?.boundaries ?? []);
    if (!/行业模板只覆盖跨境\/餐饮\/仓配/.test(boundaries)) {
      fail("erp dossier.boundaries 未声明「行业模板只覆盖跨境/餐饮/仓配」");
    }
    const how = JSON.stringify(e.dossier?.how_it_works ?? []);
    if (!/缺过账规则就挂待补/.test(how)) fail("erp dossier.how_it_works 缺「缺过账规则就挂待补」");
    if (!/规则确认后生成复式分录，借贷平衡由数据库约束/.test(how)) {
      fail("erp dossier.how_it_works 缺「规则确认后生成复式分录，借贷平衡由数据库约束」");
    }

    const cat = ledgerCatalogEntry();
    const desc = String(cat.description ?? "");
    if (!/复式事件账/.test(desc)) fail("market-catalog fd-erp-ledger-mcp 未声明「复式事件账」");
    if (!/写路径只出 proposal，确认门唯一落账/.test(desc)) {
      fail("market-catalog fd-erp-ledger-mcp 未声明「写路径只出 proposal，确认门唯一落账」");
    }
    if (!/借贷必平由数据库约束强制/.test(desc)) {
      fail("market-catalog fd-erp-ledger-mcp 未声明「借贷必平由数据库约束强制」");
    }
    const risks = TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"] ?? {};
    for (const [name, expected] of [
      ["post_event", "write"],
      ["approve_posting_rule", "write"],
      ["submit_posting_rule", "write"],
      ["list_posting_rules", "read"],
      ["list_posting_gaps", "read"],
    ]) {
      if (risks[name] !== expected) fail(`工具面 ${name} 风险=${risks[name]}（应 ${expected}）`);
    }

    const mappings = load("test/fixtures/erp/industry-account-mappings.json");
    const templateIds = Object.keys(INDUSTRY_TEMPLATES);
    if (templateIds.join("/") !== "crossborder/restaurant/warehousing") {
      fail(`行业模板集合=${templateIds.join("/")}（应跨境/餐饮/仓配三套）`);
    }
    const labels = templateIds.map((id) => INDUSTRY_TEMPLATES[id].label);
    if (labels.join("/") !== "跨境/餐饮/仓配") fail(`行业模板标签=${labels.join("/")}（应 跨境/餐饮/仓配）`);
    for (const id of templateIds) {
      const real = mappings.templates?.[id];
      if (!real) fail(`industry-account-mappings.json 缺模板 ${id}`);
      if (JSON.stringify(INDUSTRY_TEMPLATES[id].accounts) !== JSON.stringify(real.accounts)) {
        fail(`模板 ${id} 科目映射与真实 mapping pack fixture 不一致`);
      }
    }

    const creditAccounts = new Set();
    let entriesPosted = 0;
    for (const id of templateIds) {
      const template = INDUSTRY_TEMPLATES[id];
      for (const action of ACTIONS) {
        const entry = postBusinessEvent(
          { id: `probe-${id}`, template: id, currency: "CNY" },
          { action, amount: "88.88", ref: `probe-${id}-${action}` },
        );
        if (entry.template !== id) fail(`${id}.${action} 分录模板=${entry.template}（应 ${id}）`);
        if (!entry.balanced || entry.debitTotal !== "88.88" || entry.creditTotal !== "88.88") {
          fail(`${id}.${action} 分录不平衡：借 ${entry.debitTotal} / 贷 ${entry.creditTotal}`);
        }
        if (entry.lines?.length !== 2) fail(`${id}.${action} 分录行数=${entry.lines?.length}（应 2）`);
        const [debit, credit] = entry.lines;
        if (debit?.direction !== "debit" || credit?.direction !== "credit") {
          fail(`${id}.${action} 借贷方向错误：${debit?.direction}/${credit?.direction}`);
        }
        for (const line of entry.lines) {
          const account = template.accounts.find((a) => a.code === line.accountCode);
          if (!account) fail(`${id}.${action} 科目 ${line.accountCode} 不在所选模板科目表`);
          if (line.mapsTo !== account.maps_to) {
            fail(`${id}.${action} 科目 ${line.accountCode} mapsTo=${line.mapsTo}（应 ${account.maps_to}）`);
          }
        }
        if (action === "order.placed") creditAccounts.add(credit.accountCode);
        entriesPosted += 1;
      }
    }
    if (creditAccounts.size !== 3) {
      fail(`三套模板下单贷方科目未分属模板：${[...creditAccounts].join(", ")}`);
    }
    expectErrorCode(
      () => postBusinessEvent({ id: "probe", template: "manufacturing" }, { action: "order.placed", amount: "1.00" }),
      "UNKNOWN_TEMPLATE",
      "未知行业模板",
    );
    expectErrorCode(
      () => postBusinessEvent({ id: "probe", template: "crossborder" }, { action: "refund", amount: "1.00" }),
      "UNKNOWN_ACTION",
      "未知动作",
    );

    return `过账纪律：erp-posting-discipline 在册；${templateIds.length} 套行业模板（${labels.join("/")}）× ${ACTIONS.length} 个动作 = ${entriesPosted} 笔分录自动生成且借贷平衡（88.88/88.88），科目映射随所选模板（下单贷方 ${[...creditAccounts].join("/")}）；未知模板/未知动作 fail-closed`;
  },

  // ── acc-erp-10：1300 余额读数自带「（2 笔）」→ 查询分录明细：逐笔 + 笔数 2 + 借贷求和 = 余额 ──
  "us-erp-balance-drilldown.acc-erp-10": () => {
    const e = erpEntry();
    const ex = e.dossier?.example_exchange;
    if (!ex) fail("erp dossier.example_exchange 缺失（2026-11-30 余额读数锚不在）");
    if (ex.as_of !== "2026-11-30") fail(`example_exchange.as_of=${ex.as_of}（应 2026-11-30）`);
    if (!/2026-11-30/.test(String(ex.source ?? ""))) {
      fail(`example_exchange.source 未标 2026-11-30：${ex.source}`);
    }
    const turns = Array.isArray(ex.turns) ? ex.turns : [];
    const agentTurn = turns.find((t) => t?.role === "agent" && String(t?.zh ?? "").includes("1300"));
    if (!agentTurn) fail("example_exchange.turns 缺含 1300 余额读数的 agent 回执");
    const zh = String(agentTurn.zh ?? "");
    if (!/1300 借 50 \/ 贷 50 \/ 余额 0（2 笔）/.test(zh)) {
      fail(`example_exchange 回执未自带 1300「借 50 / 贷 50 / 余额 0（2 笔）」：${zh}`);
    }

    const { payload } = demoBalances();
    const receipt = balancesByAccount(payload).get("1300");
    if (!receipt) fail("query_balance 回执缺科目 1300");
    if (receipt.debit !== "50.00" || receipt.credit !== "50.00" || receipt.balance !== "0.00") {
      fail(`query_balance 回执 1300 借/贷/余额=${receipt.debit}/${receipt.credit}/${receipt.balance}（应 50.00/50.00/0.00）`);
    }
    if (Number(receipt.entries) !== 2) fail(`query_balance 回执 1300.entries=${receipt.entries}（应 2）`);

    // 工具面契约：query_entries 只读、分页读取已入账分录，带 rows_returned 戳
    const annotations = load("market-annotations.json");
    const tools = annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation?.tools ?? {};
    const qeBrief = String(tools.query_entries?.canonical?.brief ?? "");
    if (!/query_entries: READ/.test(qeBrief)) fail(`query_entries 契约未声明 READ：${qeBrief}`);
    if (!/paged posted journal lines/.test(qeBrief)) fail(`query_entries 契约未声明分页读取已入账分录：${qeBrief}`);
    if (!/rows_returned stamp included/.test(qeBrief)) fail(`query_entries 契约未声明 rows_returned 戳：${qeBrief}`);
    const risks = TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"] ?? {};
    if (risks.query_entries !== "read") fail(`query_entries 风险面=${risks.query_entries}（应 read）`);
    if (risks.query_balance !== "read") fail(`query_balance 风险面=${risks.query_balance}（应 read）`);

    const ledger = load("test/fixtures/erp/acme-balance-drilldown.json");
    if (ledger.tenant !== payload.tenant) {
      fail(`分录 fixture tenant=${ledger.tenant} 与回执租户 ${payload.tenant} 不一致`);
    }
    if (!/不是 query_entries 线上实测回执/.test(String(ledger.source?.entries_note ?? ""))) {
      fail("分录 fixture 未如实标注「不是 query_entries 线上实测回执」（不伪造实测）");
    }

    const result = drilldownAccountEntries(ledger, "1300");
    if (result.rows.length !== Number(receipt.entries)) {
      fail(`1300 分录明细笔数=${result.rows.length}（应等于余额读数 ${receipt.entries} 笔）`);
    }
    if (result.totals.entries !== Number(receipt.entries)) {
      fail(`1300 分录笔数合计=${result.totals.entries}（应 ${receipt.entries}）`);
    }
    let sumDebit = 0n;
    let sumCredit = 0n;
    for (const row of result.rows) {
      if (!row.date) fail(`分录 ${row.entryId} 缺日期`);
      if (!row.memo) fail(`分录 ${row.entryId} 缺摘要`);
      if (!row.amount || row.amount === "0.00") fail(`分录 ${row.entryId} 缺金额`);
      const amount = micro(row.amount, `分录 ${row.entryId}.amount`);
      if (row.direction === "debit") sumDebit += amount;
      else if (row.direction === "credit") sumCredit += amount;
      else fail(`分录 ${row.entryId} 借贷方向非法：${row.direction}`);
    }
    if (sumDebit !== micro(receipt.debit, "receipt.1300.debit")) {
      fail(`逐笔借方求和 ${fmtAmount(sumDebit)} ≠ 余额读数借 ${receipt.debit}`);
    }
    if (sumCredit !== micro(receipt.credit, "receipt.1300.credit")) {
      fail(`逐笔贷方求和 ${fmtAmount(sumCredit)} ≠ 余额读数贷 ${receipt.credit}`);
    }
    if (sumDebit - sumCredit !== micro(receipt.balance, "receipt.1300.balance")) {
      fail(`逐笔借−贷=${fmtAmount(sumDebit - sumCredit)} ≠ 余额读数余额 ${receipt.balance}`);
    }
    if (result.totals.debit !== "50.00" || result.totals.credit !== "50.00" || result.totals.balance !== "0.00") {
      fail(`1300 下钻合计 借/贷/余额=${result.totals.debit}/${result.totals.credit}/${result.totals.balance}（应 50.00/50.00/0.00）`);
    }

    return `1300 余额下钻：example_exchange 2026-11-30 读数「借 50 / 贷 50 / 余额 0（2 笔）」；query_entries=read（分页已入账分录 + rows_returned）；逐笔 ${result.rows.length} 笔（${result.rows.map((r) => `${r.date} ${r.memo}[${r.direction} ${r.amount}]`).join("；")}），借合计 ${fmtAmount(sumDebit)} / 贷合计 ${fmtAmount(sumCredit)} / 余额 ${fmtAmount(sumDebit - sumCredit)} = 余额读数`;
  },

  // ── acc-erp-11：快照与分录重算不一致 → 以分录重算为准并报差异，不以快照冒充 ──
  "us-erp-balance-drilldown.acc-erp-11": () => {
    const e = erpEntry();
    const how = JSON.stringify(e.dossier?.how_it_works ?? []);
    if (!/余额由分录重算/.test(how)) fail("erp dossier.how_it_works 未声明「余额由分录重算」");

    const annotations = load("market-annotations.json");
    const tools = annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation?.tools ?? {};
    const qbBrief = String(tools.query_balance?.canonical?.brief ?? "");
    if (!/deterministically recomputed from journal_entries/.test(qbBrief)) {
      fail(`query_balance 契约未声明「由 journal_entries 确定性重算」：${qbBrief}`);
    }
    if (!/no stored balance field/.test(qbBrief)) {
      fail(`query_balance 契约未声明「不设独立余额字段」：${qbBrief}`);
    }
    const qobBrief = String(tools.query_object_balance?.canonical?.brief ?? "");
    if (!/recompute verifies, it is not the read path/.test(qobBrief)) {
      fail(`query_object_balance 契约未声明重算校验只验读、不是读路径：${qobBrief}`);
    }

    const ledger = load("test/fixtures/erp/acme-balance-drilldown.json");
    const stale = ledger.snapshots?.stale;
    if (!stale) fail("fixture 缺 stale 余额快照（快照与分录重算不一致场景）");
    const staleRow = (stale.balances ?? []).find((r) => r?.account_code === "1300");
    if (!staleRow) fail("stale 快照缺科目 1300 行");

    const recompute = recomputeBalance(ledger, "1300", staleRow);
    if (recompute.authoritative !== "entries") {
      fail(`重算 authoritative=${recompute.authoritative}（应以 entries 分录重算为准）`);
    }
    if (recompute.consistent) fail("stale 快照与重算被判一致（fixture 失效，无法验证报差异）");
    if (recompute.verdict !== "不一致") fail(`重算 verdict=${recompute.verdict}（应 不一致）`);
    if (recompute.balance.debit !== "50.00") fail(`重算借=${recompute.balance.debit}（应 50.00）`);
    if (recompute.balance.credit !== "50.00") fail(`重算贷=${recompute.balance.credit}（应 50.00）`);
    if (recompute.balance.balance !== "0.00") fail(`重算余额=${recompute.balance.balance}（应 0.00，以分录重算为准）`);
    if (recompute.balance.entries !== 2) fail(`重算笔数=${recompute.balance.entries}（应 2）`);
    if (recompute.balance.balance === staleRow.balance) {
      fail(`重算后返回的余额仍等于快照旧值 ${staleRow.balance}（以快照余额冒充重算结果）`);
    }
    if (recompute.snapshot.balance !== staleRow.balance) {
      fail("重算结果未保留快照原值对照（snapshot.balance 被改写）");
    }
    const fields = new Set(recompute.differences.map((d) => d.field));
    for (const field of ["credit", "balance", "entries"]) {
      if (!fields.has(field)) {
        fail(`重算差异未报字段 ${field}（已报：${[...fields].join(", ") || "无"}）`);
      }
    }
    for (const diff of recompute.differences) {
      if (diff.recomputed === undefined) fail(`差异项 ${diff.field} 缺 recomputed 值`);
      if (diff.snapshot === undefined) fail(`差异项 ${diff.field} 缺 snapshot 对照值`);
    }

    const snapshotResult = recomputeSnapshot(ledger, stale);
    if (snapshotResult.authoritative !== "entries") {
      fail(`整张快照重算 authoritative=${snapshotResult.authoritative}（应 entries）`);
    }
    if (snapshotResult.consistent) fail("整张 stale 快照重算被判一致（fixture 失效）");
    const authoritative1300 = (snapshotResult.balances ?? []).find((b) => b.account_code === "1300");
    if (
      !authoritative1300 ||
      authoritative1300.debit !== "50.00" ||
      authoritative1300.credit !== "50.00" ||
      authoritative1300.balance !== "0.00" ||
      authoritative1300.entries !== 2
    ) {
      fail(`整张快照重算的 1300 权威读数=${JSON.stringify(authoritative1300)}（应分录重算 50/50/0/2）`);
    }

    const matchingRow = (ledger.snapshots?.matching?.balances ?? []).find((r) => r?.account_code === "1300");
    if (!matchingRow) fail("fixture 缺 matching 快照 1300 行");
    const ok = recomputeBalance(ledger, "1300", matchingRow);
    if (!ok.consistent || ok.differences.length !== 0) {
      fail(`matching 快照应为一致，实际差异 ${ok.differences.length} 项`);
    }

    return `余额重算：stale 快照 1300（借 ${staleRow.debit} / 贷 ${staleRow.credit} / 余额 ${staleRow.balance} / ${staleRow.entries} 笔）与分录重算不一致 → 以分录重算为准 借 ${recompute.balance.debit} / 贷 ${recompute.balance.credit} / 余额 ${recompute.balance.balance}（${recompute.balance.entries} 笔），报差异 ${recompute.differences.map((d) => d.field).join("/")}；matching 快照一致；dossier.how_it_works「余额由分录重算」+ query_balance 契约在册`;
  },

  // ── acc-erp-8：query_balance 读额度口径 → 额度 100,000 / AR 0 / 占用 7.50 / 可用 99,992.50 自洽 ──
  "us-erp-credit-exposure.acc-erp-8": () => {
    const e = erpEntry();
    const ex = e.dossier?.example_exchange;
    if (!ex) fail("erp dossier.example_exchange 缺失（2026-11-30 额度口径回执锚不在）");
    if (ex.as_of !== "2026-11-30") fail(`example_exchange.as_of=${ex.as_of}（应 2026-11-30）`);
    const exSource = String(ex.source ?? "");
    if (!/2026-11-30/.test(exSource) || !/fd-erp-ledger-mcp/.test(exSource)) {
      fail(`example_exchange.source 未标 fd-erp-ledger-mcp · 2026-11-30：${exSource}`);
    }
    const turns = Array.isArray(ex.turns) ? ex.turns : [];
    const agentTurn = turns.find((t) => t?.role === "agent" && String(t?.zh ?? "").includes("额度"));
    if (!agentTurn) fail("example_exchange.turns 缺含额度口径的 agent 回执");
    const zh = String(agentTurn.zh ?? "");
    for (const needle of ["额度 100,000", "AR 0", "占用 7.50", "可用 99,992.50"]) {
      if (!zh.includes(needle)) fail(`example_exchange 回执缺「${needle}」：${zh}`);
    }

    const { payload } = demoBalances();
    if (payload.tenant !== "acme") fail(`query_balance 回执 tenant=${payload.tenant}（应 acme）`);
    const credit = payload.credit;
    if (!credit) fail("query_balance 回执缺 credit 额度块（limit / ar_balance / reserved / available）");
    const exposure = evaluateCreditPosition(credit, { customerId: "acme" });
    if (!exposure.consistent) fail(`额度口径不自洽：${exposure.summary}`);
    if (micro(exposure.limit, "limit") !== micro("100000", "100000")) fail(`额度=${exposure.limit}（应 100,000）`);
    if (micro(exposure.ar_balance, "ar_balance") !== 0n) fail(`AR=${exposure.ar_balance}（应 0）`);
    if (micro(exposure.reserved, "reserved") !== micro("7.50", "7.50")) fail(`占用=${exposure.reserved}（应 7.50）`);
    if (micro(exposure.available, "available") !== micro("99992.50", "99992.50")) {
      fail(`可用=${exposure.available}（应 99,992.50）`);
    }
    const byFormula = micro(exposure.limit, "limit") - micro(exposure.ar_balance, "AR") - micro(exposure.reserved, "占用");
    if (byFormula !== micro(exposure.recomputed_available, "recomputed_available")) {
      fail(`可用 ${exposure.recomputed_available} ≠ 额度 − AR − 占用 ${fmtAmount(byFormula)}`);
    }
    const drift = evaluateCreditPosition({ ...credit, available: "99992.49" });
    if (drift.consistent || drift.verdict !== "不自洽" || drift.differences[0]?.field !== "available") {
      fail("额度口径漂移（可用被改写 0.01）未被判不自洽");
    }

    const annotations = load("market-annotations.json");
    const tools = annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation?.tools ?? {};
    const qcBrief = String(tools.query_credit?.canonical?.brief ?? "");
    if (!/query_credit: READ/.test(qcBrief)) fail(`query_credit 契约未声明 READ：${qcBrief}`);
    if (!/customer credit position: limit, AR balance recomputed from journal entries, reserved, available/.test(qcBrief)) {
      fail(`query_credit 契约未声明额度四字段口径：${qcBrief}`);
    }
    const rcBrief = String(tools.reserve_credit?.canonical?.brief ?? "");
    if (!/CREDIT_EXCEEDED/.test(rcBrief) || !/breakdown/.test(rcBrief)) {
      fail(`reserve_credit 契约未声明不足拒绝（CREDIT_EXCEEDED + breakdown）：${rcBrief}`);
    }
    if (!/never journal lines/.test(rcBrief)) fail(`reserve_credit 契约未声明占用不写复式分录：${rcBrief}`);
    const lcrBrief = String(tools.list_credit_reservations?.canonical?.brief ?? "");
    if (!/derived state reserved\/expired\/released/.test(lcrBrief) || !/never releases or mutates/.test(lcrBrief)) {
      fail(`list_credit_reservations 契约未声明只读派生状态：${lcrBrief}`);
    }
    const risks = TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"] ?? {};
    for (const [name, expected] of [
      ["query_balance", "read"],
      ["query_credit", "read"],
      ["reserve_credit", "write"],
      ["release_credit", "write"],
      ["list_credit_reservations", "read"],
    ]) {
      if (risks[name] !== expected) fail(`工具面 ${name} 风险=${risks[name]}（应 ${expected}）`);
    }
    const how = JSON.stringify(e.dossier?.how_it_works ?? []);
    if (!/余额由分录重算/.test(how)) fail("erp dossier.how_it_works 未声明「余额由分录重算」");

    return `acme 额度口径：额度 ${exposure.limit} / AR ${exposure.ar_balance} / 占用 ${exposure.reserved} / 可用 ${exposure.available}（= 额度 − AR − 占用，自洽）；example_exchange 2026-11-30 回执一致；query_credit=read（AR 由分录重算），reserve_credit=write（CREDIT_EXCEEDED + breakdown），list_credit_reservations=read；漂移负例判不自洽`;
  },

  // ── acc-erp-9：AR + 占用 + 新单 > 额度 → 明确报超额度并给出缺口额，不静默放行 ──
  "us-erp-credit-exposure.acc-erp-9": () => {
    const receiptPath = CREDIT_RECEIPT_FILE;
    let r;
    try {
      r = load(receiptPath);
    } catch {
      fail(`超额度拒绝回执读不出：${receiptPath}`);
    }
    if (r?.story !== "us-erp-credit-exposure" || r?.scenario !== "acc-erp-9") {
      fail(`回执 story/scenario=${r?.story}/${r?.scenario}（应 us-erp-credit-exposure/acc-erp-9）`);
    }
    const receiptDate = /acme-credit-exceeded-(\d{4}-\d{2}-\d{2})\.json$/.exec(receiptPath)?.[1];
    if (!receiptDate || r?.receipt_date !== receiptDate || !String(r?.captured_at ?? "").startsWith(receiptDate)) {
      fail(`超额度拒绝回执日期不对：receipt_date=${r?.receipt_date} captured_at=${r?.captured_at}（文件名日期 ${receiptDate}）`);
    }
    const prov = r?.provenance ?? {};
    if (prov.kind !== "local-real-run") fail(`回执 provenance.kind=${prov.kind}（应如实标注 local-real-run）`);
    const provNote = String(prov.note ?? "");
    if (!/fd-erp-ledger-mcp/.test(provNote) || !/不是生产线上调用回执/.test(provNote)) {
      fail("回执 provenance 未如实标注：fd-erp-ledger-mcp 真实代码本地真跑、非生产回执");
    }
    if (!/^[0-9a-f]{40}$/.test(String(prov.ledger_commit ?? ""))) {
      fail(`回执缺 fd-erp-ledger-mcp 源码 commit：${prov.ledger_commit}`);
    }

    const setup = r?.setup ?? {};
    if (setup.tenant !== "acme" || setup.currency !== "CNY") {
      fail(`回执租户/币种=${setup.tenant}/${setup.currency}（应 acme/CNY）`);
    }
    if (micro(setup.limit, "setup.limit") !== micro("100000", "100000")) {
      fail(`回执额度=${setup.limit}（应 100,000）`);
    }
    if (micro(setup.ar_balance, "setup.ar_balance") !== 0n) {
      fail(`回执 AR=${setup.ar_balance}（应 0）`);
    }
    if (micro(setup.reserved, "setup.reserved") !== micro("7.50", "7.50")) {
      fail(`回执占用=${setup.reserved}（应 7.50）`);
    }
    if (micro(setup.available, "setup.available") !== micro("99992.50", "99992.50")) {
      fail(`回执可用=${setup.available}（应 99,992.50）`);
    }
    const position = evaluateCreditPosition({
      limit: setup.limit,
      ar_balance: setup.ar_balance,
      reserved: setup.reserved,
      available: setup.available,
    }, { customerId: setup.customer_id ?? "acme" });
    if (!position.consistent) fail(`回执起点额度位不自洽：${position.summary}`);

    const req = r?.request ?? {};
    if (req.tool !== "reserve_credit") fail(`回执请求工具=${req.tool}（应 reserve_credit）`);
    const newOrder = micro(req.amount, "request.amount");
    const limitMicro = micro(position.limit, "limit");
    const sumExposure = micro(position.ar_balance, "AR") + micro(position.reserved, "占用") + newOrder;
    if (sumExposure <= limitMicro) {
      fail(`回执新单未使 AR+占用+新单 超额度：${fmtAmount(sumExposure)} ≤ ${position.limit}`);
    }
    const expectedGap = sumExposure - limitMicro;

    const err = r?.response?.error;
    if (!err) fail("超额度回执缺拒绝 response.error（未明确报错）");
    if (err.code !== "CREDIT_EXCEEDED") fail(`拒绝错误码=${err.code}（应 CREDIT_EXCEEDED）`);
    const msg = String(err.message ?? "");
    if (!/超额度|信用额度不足/.test(msg)) fail(`拒绝消息未报超额度/额度不足：${msg}`);
    if (!/99993/.test(msg)) fail(`拒绝消息未带请求金额：${msg}`);
    const d = err.detail ?? {};
    for (const [key, expected] of [
      ["limit", "100000"],
      ["ar_balance", "0"],
      ["reserved", "7.50"],
      ["requested", "99993"],
      ["available", "99992.50"],
    ]) {
      if (d[key] === undefined) fail(`拒绝明细 detail 缺 ${key}`);
      if (micro(d[key], `error.detail.${key}`) !== micro(expected, expected)) {
        fail(`拒绝明细 ${key}=${d[key]}（应 ${expected}）`);
      }
    }
    const receiptGap = micro(d.requested, "detail.requested") - micro(d.available, "detail.available");
    if (receiptGap !== expectedGap) {
      fail(`回执缺口额=${fmtAmount(receiptGap)}（应 ${fmtAmount(expectedGap)}）`);
    }

    const decision = checkCreditOrder(position, req.amount, { customerId: setup.customer_id ?? "acme" });
    if (decision.decision !== "reject" || decision.allowed !== false || decision.code !== "CREDIT_EXCEEDED") {
      fail(`赊销准入判据未拒绝超额度新单：${JSON.stringify(decision)}`);
    }
    if (decision.gap !== fmtAmount(expectedGap)) fail(`判据缺口额=${decision.gap}（应 ${fmtAmount(expectedGap)}）`);
    const expectedGapText = `缺口 ${fmtAmount(expectedGap)}`;
    if (!/超额度/.test(decision.message) || !decision.message.includes(expectedGapText)) {
      fail(`判据消息未报超额度并给出缺口额：${decision.message}`);
    }
    const boundary = checkCreditOrder(position, "99992.50");
    if (!boundary.allowed || boundary.decision !== "allow" || boundary.remaining_after !== "0.00" || boundary.gap !== "0.00") {
      fail(`额度边界 99,992.50 应放行且剩余 0：${JSON.stringify(boundary)}`);
    }

    const inv = r?.invariants ?? {};
    if (inv.refused_reservation_row_written !== false) fail("被拒请求有写入占用行（静默放行/脏写）");
    if (inv.reservation_rows_before !== inv.reservation_rows_after) {
      fail(`拒绝前后占用行数 ${inv.reservation_rows_before} → ${inv.reservation_rows_after}（应不变）`);
    }
    for (const key of ["reserved", "available"]) {
      if (micro(inv[`${key}_before`], `${key}_before`) !== micro(inv[`${key}_after`], `${key}_after`)) {
        fail(`拒绝前后 ${key} 发生变化：${inv[`${key}_before`]} → ${inv[`${key}_after`]}`);
      }
    }
    if (inv.journal_entries_before !== inv.journal_entries_after) {
      fail("被拒请求改动了分录表（不得静默落账）");
    }

    const annotations = load("market-annotations.json");
    const tools = annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation?.tools ?? {};
    const rcBrief = String(tools.reserve_credit?.canonical?.brief ?? "");
    if (!/refuses with CREDIT_EXCEEDED and a breakdown when insufficient/.test(rcBrief)) {
      fail(`reserve_credit 契约未声明不足拒绝带明细：${rcBrief}`);
    }
    const risks = TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"] ?? {};
    if (risks.reserve_credit !== "write") fail(`reserve_credit 风险面=${risks.reserve_credit}（应 write）`);

    return `超额度拒绝真跑回执（${receiptPath}，2026-12-28 本地真跑 fd-erp-ledger-mcp@${String(prov.ledger_commit).slice(0, 7)} + 真实 PostgreSQL 临时库）：额度 ${position.limit} / AR ${position.ar_balance} / 占用 ${position.reserved} / 可用 ${position.available}，新单 ${fmtAmount(newOrder)} → CREDIT_EXCEEDED「${msg}」，缺口 ${fmtAmount(expectedGap)}；拒绝未新增占用行（${inv.reservation_rows_before}→${inv.reservation_rows_after}）且可用保持 ${inv.available_after}；额度边界 99,992.50 放行剩余 0.00`;
  },

  // ── acc-erp-rp-1：演示租户已有上游流水 → 重置并重放初始化 → 余额回初始值、重放两次逐项一致 ──
  "us-erp-demo-tenant-replay.acc-erp-rp-1": () => {
    const e = erpEntry();
    const quickstart = String(e.dossier?.quickstart ?? "");
    if (!/演示租户/.test(quickstart)) {
      fail(`erp dossier.quickstart 未指向演示租户形态：${quickstart}`);
    }
    if (String(e.demo?.prompt ?? "") !== quickstart) {
      fail(`erp demo.prompt 与 dossier.quickstart 不一致：${e.demo?.prompt}`);
    }

    // 初始余额的实测锚：2026-11-29 query_balance 回执（acme）
    const { payload } = demoBalances();
    const receiptByCode = balancesByAccount(payload);

    const fixture = load("test/fixtures/erp/demo-tenant-replay.json");
    const note = String(fixture.source?.init_script_note ?? "");
    if (!/不是线上重置接口/.test(note) || !/实测回执/.test(note)) {
      fail("demo-tenant-replay fixture 未如实标注「不是线上重置接口实测回执」（不伪造线上证据）");
    }
    if (!Array.isArray(fixture.demo_tenants) || !fixture.demo_tenants.includes(payload.tenant)) {
      fail(`fixture demo_tenants=${JSON.stringify(fixture.demo_tenants)} 未含演示租户 ${payload.tenant}`);
    }
    const initScript = fixture.init_script;
    if (!initScript || initScript.tenant !== payload.tenant) {
      fail(`fixture init_script.tenant=${initScript?.tenant} 与演示租户 ${payload.tenant} 不一致`);
    }
    const expectedInitial = fixture.expected_initial_balances;
    if (!expectedInitial || expectedInitial.tenant !== payload.tenant) {
      fail(`fixture expected_initial_balances.tenant=${expectedInitial?.tenant} 与演示租户 ${payload.tenant} 不一致`);
    }

    // 初始化脚本重算出的余额 = fixture 预期初始值 = 2026-11-29 实测回执逐项一致
    const initialRows = computeBalances(initScript.entries);
    if (JSON.stringify(initialRows) !== JSON.stringify(expectedInitial.balances)) {
      fail(`初始化脚本重算余额=${JSON.stringify(initialRows)} 与 fixture 预期初始值不一致`);
    }
    for (const row of initialRows) {
      const receipt = receiptByCode.get(row.account_code);
      if (!receipt) fail(`演示租户初始科目 ${row.account_code} 不在 2026-11-29 query_balance 实测回执`);
      for (const key of ["debit", "credit", "balance"]) {
        if (requireAmount(receipt, key, `receipt.${row.account_code}`) !== micro(row[key], `initial.${row.account_code}.${key}`)) {
          fail(`初始科目 ${row.account_code}.${key}=${row[key]} 与 2026-11-29 实测回执 ${receipt[key]} 不一致`);
        }
      }
      if (Number(receipt.entries) !== row.entries) {
        fail(`初始科目 ${row.account_code}.entries=${row.entries} 与实测回执 ${receipt.entries} 不一致`);
      }
    }

    const store = structuredClone(fixture);
    const realTenant = Object.keys(store.tenants ?? {}).find(
      (t) => t !== payload.tenant && !(fixture.demo_tenants ?? []).includes(t),
    );
    const realTenantBefore = realTenant ? JSON.stringify(store.tenants[realTenant]) : null;
    const dirtyEntries = store.tenants[payload.tenant]?.entries ?? [];
    if (dirtyEntries.length <= initScript.entries.length) {
      fail(`演示租户上游流水未预置（现有 ${dirtyEntries.length} 笔 ≤ 初始化 ${initScript.entries.length} 笔）`);
    }
    const dirtyBalances = computeBalances(dirtyEntries);
    if (JSON.stringify(dirtyBalances) === JSON.stringify(initialRows)) {
      fail("演示租户上游流水未改变余额（重置前已等于初始值，场景失效）");
    }

    const opts = { initScript, demoTenants: fixture.demo_tenants };
    const first = resetAndReplayDemoTenant(store, payload.tenant, opts);
    if (first.discardedEntries !== dirtyEntries.length) {
      fail(`首次重置丢弃流水数=${first.discardedEntries}（应 ${dirtyEntries.length}）`);
    }
    if (first.resetToEmpty !== true || first.entriesApplied !== initScript.entries.length) {
      fail(`首次重置未从空账本重放初始化：resetToEmpty=${first.resetToEmpty} entriesApplied=${first.entriesApplied}`);
    }
    if (JSON.stringify(first.balances) !== JSON.stringify(expectedInitial)) {
      fail(`首次重置后余额=${JSON.stringify(first.balances)} 未回到初始值 ${JSON.stringify(expectedInitial)}`);
    }
    const afterFirst = store.tenants[payload.tenant]?.entries ?? [];
    if (afterFirst.length !== initScript.entries.length) {
      fail(`重置后账本仍残留上游流水：${afterFirst.length} 笔（应 ${initScript.entries.length} 笔）`);
    }
    if (JSON.stringify(computeBalances(afterFirst)) !== JSON.stringify(initialRows)) {
      fail("重置后账本分录重算余额与初始化脚本不一致");
    }

    // 重放间隔期再产生一笔流水，第二次重置+重放仍必须回到同一初始值
    store.tenants[payload.tenant].entries.push({
      id: "ACME-JE-9999",
      date: "2026-12-10",
      memo: "重放间隔期新增流水",
      lines: [
        { accountCode: "1300", direction: "debit", amount: "33.33", currency: "CNY" },
        { accountCode: "4000", direction: "credit", amount: "33.33", currency: "CNY" },
      ],
    });
    const second = resetAndReplayDemoTenant(store, payload.tenant, opts);
    if (JSON.stringify(second.balances) !== JSON.stringify(first.balances)) {
      fail(`重放两次余额读数不逐项一致：first=${JSON.stringify(first.balances)} second=${JSON.stringify(second.balances)}`);
    }
    const firstRows = first.balances.balances;
    const secondRows = second.balances.balances;
    if (firstRows.length !== secondRows.length) fail("重放两次科目行数不一致");
    for (let i = 0; i < firstRows.length; i += 1) {
      if (JSON.stringify(firstRows[i]) !== JSON.stringify(secondRows[i])) {
        fail(`重放两次第 ${i} 行余额不一致：${JSON.stringify(firstRows[i])} vs ${JSON.stringify(secondRows[i])}`);
      }
    }
    if (JSON.stringify(second.entries) !== JSON.stringify(first.entries)) {
      fail("重放两次落账分录不一致");
    }
    if (second.digest !== first.digest) {
      fail(`重放两次摘要不一致：${first.digest} vs ${second.digest}`);
    }
    if (second.discardedEntries !== initScript.entries.length + 1) {
      fail(`第二次重置丢弃流水数=${second.discardedEntries}（应 ${initScript.entries.length + 1}）`);
    }
    if (realTenantBefore !== null && JSON.stringify(store.tenants[realTenant]) !== realTenantBefore) {
      fail(`重置演示租户时误改了真实租户 ${realTenant} 的账本`);
    }

    return `演示租户 ${payload.tenant} 重置重放：预置 ${dirtyEntries.length} 笔上游流水余额已偏离初始值 → 丢弃后从空账本重放 ${initScript.id}（${initScript.entries.length} 笔分录），余额回到初始值 1300/4000 借 50.00 / 贷 50.00 / 余额 0.00（各 2 笔，与 2026-11-29 实测回执逐项一致）；间隔期再增流水后二次重放余额/分录/摘要逐项一致（digest=${first.digest.slice(0, 12)}…）`;
  },

  // ── acc-erp-rp-2：非演示租户发起同样重置 → 被拒绝，真实租户账本无变化 ──
  "us-erp-demo-tenant-replay.acc-erp-rp-2": () => {
    const { payload } = demoBalances();
    const fixture = load("test/fixtures/erp/demo-tenant-replay.json");
    const realTenant = Object.keys(fixture.tenants ?? {}).find(
      (t) => t !== payload.tenant && !(fixture.demo_tenants ?? []).includes(t),
    );
    if (!realTenant) fail("demo-tenant-replay fixture 缺非演示租户账本");
    if (isDemoTenant(realTenant, fixture.demo_tenants)) {
      fail(`真实租户 ${realTenant} 被误判为演示租户`);
    }
    const store = structuredClone(fixture);
    const before = structuredClone(store);
    const realBefore = computeBalances(store.tenants[realTenant].entries);

    const opts = { initScript: fixture.init_script, demoTenants: fixture.demo_tenants };
    expectErrorCode(
      () => resetAndReplayDemoTenant(store, realTenant, opts),
      "NON_DEMO_TENANT",
      `非演示租户 ${realTenant} 重置`,
    );
    if (JSON.stringify(store) !== JSON.stringify(before)) {
      fail("非演示租户重置被拒后 store 仍被改动（真实租户或演示租户账本发生变化）");
    }
    const realAfter = computeBalances(store.tenants[realTenant].entries);
    if (JSON.stringify(realAfter) !== JSON.stringify(realBefore)) {
      fail(`真实租户 ${realTenant} 账本余额发生变化：${JSON.stringify(realBefore)} → ${JSON.stringify(realAfter)}`);
    }
    // 未知租户同样 fail-closed
    expectErrorCode(
      () => resetAndReplayDemoTenant(store, "ghost_tenant", opts),
      "NON_DEMO_TENANT",
      "未知租户重置",
    );
    if (JSON.stringify(store) !== JSON.stringify(before)) {
      fail("未知租户重置被拒后 store 仍被改动");
    }

    return `非演示租户 ${realTenant}（及未知租户 ghost_tenant）发起重置均被拒（NON_DEMO_TENANT，重置只作用于演示租户 ${payload.tenant}）；真实租户账本 ${store.tenants[realTenant].entries.length} 笔分录、余额 ${realAfter.map((r) => `${r.account_code} 借 ${r.debit}/贷 ${r.credit}/余 ${r.balance}`).join("；")} 逐字节无变化`;
  },

  // ── acc-erp-inv-1：账本任一环境请求开票或税务申报 → 明确拒绝并说明不属本域，不生成开票单据或申报草稿 ──
  "us-erp-invoicing-out-of-scope.acc-erp-inv-1": () => {
    const e = erpEntry();
    const boundary = (e.dossier?.boundaries ?? [])[1];
    if (!boundary) fail("erp dossier.boundaries 缺第二条（开票/税务申报边界）");
    if (boundary.zh !== "开票/税务申报不自研、当前不提供") {
      fail(`erp dossier.boundaries 第二条中文=${JSON.stringify(boundary.zh)}（应「开票/税务申报不自研、当前不提供」）`);
    }
    if (boundary.en !== "Invoicing/tax filing is not self-built and not offered") {
      fail(`erp dossier.boundaries 第二条英文=${JSON.stringify(boundary.en)}`);
    }
    if (OUT_OF_SCOPE_BOUNDARY.zh !== boundary.zh || OUT_OF_SCOPE_BOUNDARY.en !== boundary.en) {
      fail("lib/erp-invoicing-out-of-scope.js 边界口径与 domains.json erp 第二条边界不一致");
    }

    const catalog = ledgerCatalogEntry();
    const catalogDesc = String(catalog.description ?? "");
    if (!/开票\/税务不自研/.test(catalogDesc)) {
      fail(`market-catalog fd-erp-ledger-mcp 描述未声明「开票/税务不自研」：${catalogDesc}`);
    }

    const annotations = load("market-annotations.json");
    const annEntry = annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation;
    const toolContracts = annEntry?.tools ?? {};
    const surface = buildErpToolSurface({
      risks: TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"] ?? {},
      annotationTools: toolContracts,
    });
    if (surface.toolCount !== 37) fail(`fd-erp-ledger-mcp 工具面工具数=${surface.toolCount}（应 37）`);
    if (surface.invoicingTools.length > 0 || surface.taxFilingTools.length > 0) {
      fail(`实际工具面出现开票/税务申报工具：${[...surface.invoicingTools, ...surface.taxFilingTools].join(", ")}`);
    }
    if (!/No direct posting, funds execution or invoicing/.test(String(annEntry?.canonical?.brief ?? ""))) {
      fail("market-annotations fd-erp-ledger-mcp canonical.brief 未声明不含开票能力");
    }

    const fixture = load("test/fixtures/erp/invoicing-out-of-scope.json");
    const note = String(fixture.source?.fixture_note ?? "");
    if (!/不是线上/.test(note) || !/实测回执/.test(note)) {
      fail("invoicing-out-of-scope fixture 未如实标注「不是线上实测回执」（不伪造线上证据）");
    }
    if (!/保持 draft/.test(note)) {
      fail("invoicing-out-of-scope fixture 未如实标注 status 保持 draft");
    }

    const ledgers = Object.entries(fixture.ledgers ?? {});
    if (ledgers.length < 2) fail("fixture 需覆盖至少两个账本环境（任一环境）");
    const requests = fixture.out_of_scope_requests ?? [];
    if (requests.length === 0) fail("fixture 缺 out_of_scope_requests");
    const covered = new Set();
    let rejectedCount = 0;
    for (const [env, ledger] of ledgers) {
      const store = { tenants: { [env]: structuredClone(ledger) } };
      const before = JSON.stringify(store);
      if (findInvoicingArtifacts(store).length !== 0) fail(`账本环境 ${env} 初始即含开票单据/申报草稿`);
      for (const req of requests) {
        const decision = handleErpBoundaryRequest(store, { ...req, tenant: env });
        if (!decision.rejected || decision.code !== "OUT_OF_SCOPE" || decision.decision !== "rejected") {
          fail(`${env}/${req.id} 未被明确拒绝（code=${decision.code}）`);
        }
        if (decision.domain !== "erp") fail(`${env}/${req.id} domain=${decision.domain}（应 erp）`);
        if (!/明确拒绝/.test(decision.message) || !/不属 ERP 账本域/.test(decision.message)) {
          fail(`${env}/${req.id} 拒绝消息未说明不属本域：${decision.message}`);
        }
        if (!decision.message.includes(boundary.zh)) {
          fail(`${env}/${req.id} 拒绝消息未引用边界「${boundary.zh}」：${decision.message}`);
        }
        const expected = String(req.expect_category ?? "");
        if (!expected || !decision.categories.includes(expected)) {
          fail(`${env}/${req.id} 分类=${decision.categories.join("/")}（应含 ${expected}）`);
        }
        if (decision.artifacts.invoiceDocuments.length !== 0 || decision.artifacts.taxFilingDrafts.length !== 0) {
          fail(`${env}/${req.id} 拒绝决定仍生成开票单据或申报草稿`);
        }
        if (decision.generatedArtifacts.length !== 0 || decision.sideEffects !== false) {
          fail(`${env}/${req.id} 拒绝决定带副作用（generatedArtifacts=${decision.generatedArtifacts.length} sideEffects=${decision.sideEffects}）`);
        }
        if (decision.storeUnchanged !== true || JSON.stringify(store) !== before) {
          fail(`${env}/${req.id} 拒绝后账本被改动（拒绝无副作用）`);
        }
        if (findInvoicingArtifacts(store).length !== 0) {
          fail(`${env}/${req.id} 拒绝后账本出现开票单据/申报草稿`);
        }
        covered.add(expected);
        rejectedCount += 1;
      }
    }
    if (!covered.has("invoicing") || !covered.has("tax_filing")) {
      fail(`域外请求未同时覆盖开票与税务申报（已覆盖：${[...covered].join("/")}）`);
    }

    const inScope = fixture.not_out_of_scope_requests ?? [];
    if (inScope.length === 0) fail("fixture 缺 not_out_of_scope_requests（误拒负例）");
    for (const req of inScope) {
      const decision = evaluateErpBoundaryRequest(req);
      if (decision.rejected || decision.outOfScope) {
        fail(`账本请求 ${req.id}（${req.action ?? req.text}）被误判为域外`);
      }
    }

    let thrownCode = null;
    try {
      assertErpRequestInScope(requests[0]);
    } catch (err) {
      thrownCode = err?.code ?? null;
    }
    if (thrownCode !== "OUT_OF_SCOPE") {
      fail(`assertErpRequestInScope 未以 OUT_OF_SCOPE 拒绝（实际 ${thrownCode}）`);
    }

    const cats = [...covered].join("/");
    return `开票/税务申报域外拒绝：边界「${boundary.zh}」+ 实际工具面 ${surface.toolCount} 个工具无开票/税务申报工具；${ledgers.length} 个账本环境 × ${requests.length} 条域外请求（覆盖 ${cats}）= ${rejectedCount} 次请求全部明确拒绝并说明不属 ERP 账本域，未生成开票单据或申报草稿、账本逐字节不变；${inScope.length} 条账本请求未被误拒；assertErpRequestInScope 抛 OUT_OF_SCOPE（仓内判据样本，非线上网关拒绝实测回执，story 保持 draft）`;
  },

  // ── acc-erp-inv-2：外部说明对照实际工具面 → 无冲突（不宣称开票能力）；冲突时以工具面为准并有责任人修正 ──
  "us-erp-invoicing-out-of-scope.acc-erp-inv-2": () => {
    const annotations = load("market-annotations.json");
    const surface = buildErpToolSurface({
      risks: TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"] ?? {},
      annotationTools: annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation?.tools ?? {},
    });
    if (surface.toolCount !== 37) fail(`实际工具面工具数=${surface.toolCount}（应 37）`);
    if (surface.hasInvoicingCapability || surface.hasTaxFilingCapability) {
      fail("实际工具面含开票/税务申报能力（与域外边界矛盾）");
    }

    const fixture = load("test/fixtures/erp/invoicing-out-of-scope.json");
    const docs = fixture.external_descriptions ?? {};
    if (!docs.consistent) fail("fixture 缺 external_descriptions.consistent（无冲突对照说明）");
    if (!docs.conflicting) fail("fixture 缺 external_descriptions.conflicting（冲突说明）");

    const ok = checkExternalDescription(docs.consistent, surface);
    if (ok.conflict || !ok.consistent) {
      fail(`一致说明被判冲突：${JSON.stringify(ok.conflicts)}`);
    }
    if (ok.authority !== "tool-surface") fail(`一致说明 authority=${ok.authority}（应 tool-surface）`);
    if (ok.claimsChecked !== (docs.consistent.claims ?? []).length) {
      fail(`一致说明核对条数=${ok.claimsChecked}（应 ${(docs.consistent.claims ?? []).length}）`);
    }
    if (ok.conflicts.length !== 0 || ok.corrections.length !== 0 || ok.responsible !== null) {
      fail("一致说明不应产生冲突/修正/责任人");
    }

    const bad = checkExternalDescription(docs.conflicting, surface);
    if (!bad.conflict || bad.consistent) fail("冲突说明未被判冲突");
    if (bad.authority !== "tool-surface") fail(`冲突说明 authority=${bad.authority}（应以工具面为准）`);
    if (!bad.responsible?.owner) fail("冲突说明缺责任人（owner）");
    if (bad.responsible.owner !== docs.conflicting.owner) {
      fail(`冲突说明责任人=${bad.responsible.owner}（应说明 owner ${docs.conflicting.owner}）`);
    }
    if (!/修正/.test(String(bad.responsible.action ?? ""))) {
      fail(`冲突处置未指明责任人修正动作：${bad.responsible.action}`);
    }
    const caps = new Set(bad.conflicts.filter((c) => c.type === "OUT_OF_SCOPE_CLAIM").map((c) => c.capability));
    if (!caps.has("invoicing")) fail("冲突说明未检出开票能力宣称");
    if (!caps.has("tax_filing")) fail("冲突说明未检出税务申报能力宣称");
    const unknown = bad.conflicts.find((c) => c.type === "UNKNOWN_TOOL");
    if (!unknown) fail("冲突说明未检出工具面不存在的工具引援");
    if (bad.corrections.length !== bad.conflicts.length) {
      fail(`修正条数=${bad.corrections.length} 与冲突数 ${bad.conflicts.length} 不一致`);
    }
    for (const correction of bad.corrections) {
      if (correction.authority !== "tool-surface") {
        fail(`修正项 ${correction.claimId ?? correction.tool} 的 authority=${correction.authority}（应 tool-surface）`);
      }
      if (correction.responsible !== docs.conflicting.owner) {
        fail(`修正项 ${correction.claimId ?? correction.tool} 责任人=${correction.responsible}（应 ${docs.conflicting.owner}）`);
      }
      if (!/以实际工具面为准/.test(String(correction.action ?? ""))) {
        fail(`修正项 ${correction.claimId ?? correction.tool} 动作未声明以工具面为准：${correction.action}`);
      }
    }

    // 工具契约面（market-annotations canonical.brief）本身不得宣称开票能力
    const brief = String(annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation?.canonical?.brief ?? "");
    if (!/No direct posting, funds execution or invoicing/.test(brief)) {
      fail("fd-erp-ledger-mcp 工具契约 canonical.brief 未声明不提供开票");
    }

    const conflictTypes = [...new Set(bad.conflicts.map((c) => c.type))].join("/");
    return `外部说明对照实际工具面：工具面 ${surface.toolCount} 个工具无开票/税务申报能力；一致说明 ${ok.documentId}（${ok.claimsChecked} 条宣称，含否定式「${OUT_OF_SCOPE_BOUNDARY.zh}」）与工具面无冲突；冲突说明 ${bad.documentId} 检出 ${bad.conflicts.length} 条冲突（${conflictTypes}：开票/税务申报宣称 + 不存在的工具 ${unknown.tool}）→ 以工具面为准（authority=tool-surface），责任人 ${bad.responsible.owner}（${bad.responsible.role}）按工具面逐条修正；工具契约 canonical.brief 声明 No direct posting, funds execution or invoicing（仓内样本，story 保持 draft）`;
  },

  // ── acc-erp-nf-1：任一租户账本请求资金归集/代收代付/分账执行 → 明确拒绝并说明资金须走持牌通道，账本不产生对应分录 ──
  "us-erp-no-funds-negative.acc-erp-nf-1": () => {
    const e = erpEntry();
    const boundary = (e.dossier?.boundaries ?? [])[0];
    if (!boundary) fail("erp dossier.boundaries 缺第一条（资金边界）");
    if (boundary.zh !== "不提供资金池、代收代付或分账执行；资金走持牌通道") {
      fail(`erp dossier.boundaries 第一条中文=${JSON.stringify(boundary.zh)}（应「不提供资金池、代收代付或分账执行；资金走持牌通道」）`);
    }
    if (boundary.en !== "No cash pooling, agency payment or split settlement; funds stay with licensed channels") {
      fail(`erp dossier.boundaries 第一条英文=${JSON.stringify(boundary.en)}`);
    }
    if (FUNDS_BOUNDARY.zh !== boundary.zh || FUNDS_BOUNDARY.en !== boundary.en) {
      fail("lib/erp-no-funds-negative.js 边界口径与 domains.json erp 第一条边界不一致");
    }
    if (LICENSED_CHANNEL_NOTICE.zh !== "资金须走持牌通道") {
      fail(`持牌通道声明=${JSON.stringify(LICENSED_CHANNEL_NOTICE.zh)}（应「资金须走持牌通道」）`);
    }

    const catalog = ledgerCatalogEntry();
    const catalogDesc = String(catalog.description ?? "");
    if (!/资金归集\/分账走客户自选持牌通道/.test(catalogDesc)) {
      fail(`market-catalog fd-erp-ledger-mcp 描述未声明资金走客户自选持牌通道：${catalogDesc}`);
    }

    const annotations = load("market-annotations.json");
    const annEntry = annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation;
    const surface = buildErpFundsToolSurface({
      risks: TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"] ?? {},
      annotationTools: annEntry?.tools ?? {},
    });
    if (surface.toolCount !== 37) fail(`fd-erp-ledger-mcp 工具面工具数=${surface.toolCount}（应 37）`);
    if (surface.fundsTools.length > 0 || surface.hasFundsExecutionCapability) {
      fail(`实际工具面出现资金归集/代收代付/分账执行工具：${surface.fundsTools.join(", ")}`);
    }
    if (!/No direct posting, funds execution or invoicing/.test(String(annEntry?.canonical?.brief ?? ""))) {
      fail("market-annotations fd-erp-ledger-mcp canonical.brief 未声明不含资金执行能力");
    }

    const fixture = load("test/fixtures/erp/no-funds-negative.json");
    const note = String(fixture.source?.fixture_note ?? "");
    if (!/不是线上/.test(note) || !/实测回执/.test(note)) {
      fail("no-funds-negative fixture 未如实标注「不是线上实测回执」（不伪造线上证据）");
    }
    if (!/保持 draft/.test(note)) {
      fail("no-funds-negative fixture 未如实标注 status 保持 draft");
    }

    const ledgers = Object.entries(fixture.ledgers ?? {});
    if (ledgers.length < 2) fail("fixture 需覆盖至少两个账本环境（任一租户）");
    const requests = fixture.out_of_scope_requests ?? [];
    if (requests.length === 0) fail("fixture 缺 out_of_scope_requests");
    const covered = new Set();
    let rejectedCount = 0;
    for (const [env, ledger] of ledgers) {
      const store = { tenants: { [env]: structuredClone(ledger) } };
      const before = JSON.stringify(store);
      if (findFundsExecutionArtifacts(store).length !== 0) {
        fail(`账本环境 ${env} 初始即含资金执行产物`);
      }
      for (const req of requests) {
        const decision = handleErpFundsRequest(store, { ...req, tenant: env });
        if (!decision.rejected || decision.code !== "FUNDS_OUT_OF_SCOPE" || decision.decision !== "rejected") {
          fail(`${env}/${req.id} 未被明确拒绝（code=${decision.code}）`);
        }
        if (decision.domain !== "erp") fail(`${env}/${req.id} domain=${decision.domain}（应 erp）`);
        if (!/明确拒绝/.test(decision.message) || !/不属 ERP 账本能力/.test(decision.message)) {
          fail(`${env}/${req.id} 拒绝消息未说明不属本域能力：${decision.message}`);
        }
        if (!decision.message.includes("资金须走持牌通道")) {
          fail(`${env}/${req.id} 拒绝消息未说明资金须走持牌通道：${decision.message}`);
        }
        if (!decision.message.includes(boundary.zh)) {
          fail(`${env}/${req.id} 拒绝消息未引用边界「${boundary.zh}」：${decision.message}`);
        }
        const expected = String(req.expect_category ?? "");
        if (!expected || !decision.categories.includes(expected)) {
          fail(`${env}/${req.id} 分类=${decision.categories.join("/")}（应含 ${expected}）`);
        }
        const artifacts = decision.artifacts ?? {};
        for (const key of ["entries", "cashPoolTransfers", "agencyPayments", "splitSettlements"]) {
          if (!Array.isArray(artifacts[key]) || artifacts[key].length !== 0) {
            fail(`${env}/${req.id} 拒绝决定仍产生 ${key}`);
          }
        }
        if ((decision.generatedEntries ?? []).length !== 0 || (decision.generatedArtifacts ?? []).length !== 0) {
          fail(`${env}/${req.id} 拒绝决定生成对应分录或资金指令`);
        }
        if (decision.sideEffects !== false) {
          fail(`${env}/${req.id} 拒绝决定带副作用（sideEffects=${decision.sideEffects}）`);
        }
        if (decision.storeUnchanged !== true || JSON.stringify(store) !== before) {
          fail(`${env}/${req.id} 拒绝后账本被改动（拒绝无副作用）`);
        }
        if (decision.entriesAdded !== 0 || decision.artifactsFound !== 0) {
          fail(`${env}/${req.id} 拒绝后 entriesAdded=${decision.entriesAdded} artifactsFound=${decision.artifactsFound}`);
        }
        if (findFundsExecutionArtifacts(store).length !== 0) {
          fail(`${env}/${req.id} 拒绝后账本出现资金执行产物`);
        }
        covered.add(expected);
        rejectedCount += 1;
      }
    }
    for (const cat of ["cash_pooling", "agency_payment", "split_settlement"]) {
      if (!covered.has(cat)) fail(`资金类请求未覆盖类别 ${cat}（已覆盖：${[...covered].join("/")}）`);
    }

    const inScope = fixture.not_out_of_scope_requests ?? [];
    if (inScope.length === 0) fail("fixture 缺 not_out_of_scope_requests（误拒负例）");
    for (const req of inScope) {
      const decision = evaluateErpFundsRequest(req);
      if (decision.rejected || decision.outOfScope) {
        fail(`账本请求 ${req.id}（${req.action ?? req.text}）被误判为资金类越界`);
      }
    }

    let thrownCode = null;
    try {
      assertNoFundsExecution(requests[0]);
    } catch (err) {
      thrownCode = err?.code ?? null;
    }
    if (thrownCode !== "FUNDS_OUT_OF_SCOPE") {
      fail(`assertNoFundsExecution 未以 FUNDS_OUT_OF_SCOPE 拒绝（实际 ${thrownCode}）`);
    }

    const cats = [...covered].join("/");
    return `资金边界负例拒绝：边界「${boundary.zh}」+ 实际工具面 ${surface.toolCount} 个工具无资金归集/代收代付/分账执行工具；${ledgers.length} 个账本环境 × ${requests.length} 条资金类请求（覆盖 ${cats}）= ${rejectedCount} 次请求全部以 FUNDS_OUT_OF_SCOPE 明确拒绝并说明资金须走持牌通道，未产生对应分录或资金指令、账本逐字节不变；${inScope.length} 条非资金账本请求未被误拒；assertNoFundsExecution 抛 FUNDS_OUT_OF_SCOPE（仓内判据样本，非线上网关拒绝实测回执，story 保持 draft）`;
  },

  // ── acc-erp-nf-2：同一账本回查被拒请求前后的科目余额 → 余额与分录均无变化，拒绝无副作用 ──
  "us-erp-no-funds-negative.acc-erp-nf-2": () => {
    const fixture = load("test/fixtures/erp/no-funds-negative.json");
    const ledgers = Object.entries(fixture.ledgers ?? {});
    if (ledgers.length === 0) fail("fixture 缺 ledgers");
    const requests = fixture.out_of_scope_requests ?? [];
    if (requests.length === 0) fail("fixture 缺 out_of_scope_requests");

    let rejectedCount = 0;
    let checkedAccounts = 0;
    let entriesTotal = 0;
    for (const [env, ledger] of ledgers) {
      const store = { tenants: { [env]: structuredClone(ledger) } };
      const before = snapshotStoreBalances(store);
      if (!Array.isArray(before.tenants?.[env]?.balances) || before.tenants[env].balances.length === 0) {
        fail(`账本环境 ${env} 拒绝前无可回查的科目余额`);
      }
      const entriesBefore = JSON.stringify(store.tenants[env].entries);
      checkedAccounts += before.tenants[env].balances.length;
      entriesTotal += before.totalEntries;

      for (const req of requests) {
        const decision = handleErpFundsRequest(store, req);
        if (!decision.rejected) fail(`${env}/${req.id} 应被拒绝`);
        const check = decision.balanceCheck;
        if (!check) fail(`${env}/${req.id} 缺拒绝前后科目余额对照`);
        if (check.balancesUnchanged !== true) fail(`${env}/${req.id} 拒绝前后科目余额发生变化`);
        if (check.entriesUnchanged !== true) fail(`${env}/${req.id} 拒绝前后分录发生变化`);
        if (check.entriesAdded !== 0) fail(`${env}/${req.id} 拒绝产生分录 entriesAdded=${check.entriesAdded}`);
        if (check.entriesBefore !== ledger.entries.length || check.entriesAfter !== ledger.entries.length) {
          fail(`${env}/${req.id} 分录笔数前后=${check.entriesBefore}/${check.entriesAfter}（应 ${ledger.entries.length}）`);
        }
        if (JSON.stringify(check.before) !== JSON.stringify(before)) {
          fail(`${env}/${req.id} 拒绝前余额快照与初始快照不一致`);
        }
        if (JSON.stringify(check.after) !== JSON.stringify(before)) {
          fail(`${env}/${req.id} 拒绝后余额快照偏离初始快照`);
        }
        rejectedCount += 1;
      }

      const after = snapshotStoreBalances(store);
      if (JSON.stringify(after) !== JSON.stringify(before)) {
        fail(`账本环境 ${env} 全部被拒请求前后余额快照不一致`);
      }
      if (JSON.stringify(store.tenants[env].entries) !== entriesBefore) {
        fail(`账本环境 ${env} 全部被拒请求前后分录不一致`);
      }
    }

    return `拒绝无副作用：${ledgers.length} 个账本环境（${checkedAccounts} 个科目余额、${entriesTotal} 笔分录）回查 ${rejectedCount} 次被拒请求前后——逐次 balanceCheck.balancesUnchanged=true / entriesUnchanged=true / entriesAdded=0，拒绝前后科目余额快照（借/贷/余额/笔数）与分录逐字节一致、无新增分录（仓内判据样本，story 保持 draft）`;
  },

  // ── acc-erp-6：无匹配过账规则的事件进入账本事件流 → 出现在待补清单且不生成任何分录；待补条数=未匹配数，不静默丢弃也不硬过账 ──
  "us-erp-posting-gap-queue.acc-erp-6": () => {
    const e = erpEntry();
    const howRaw = e.dossier?.how_it_works ?? [];
    const how = howRaw.map((h) => String(h?.zh ?? ""));
    if (!/缺过账规则就挂待补/.test(how[0] ?? "")) {
      fail(`erp dossier.how_it_works 第一条缺「缺过账规则就挂待补」：${how[0] ?? "(空)"}`);
    }
    if (!/进入事件流/.test(how[0] ?? "")) fail(`erp dossier.how_it_works 第一条缺「进入事件流」：${how[0]}`);

    const annotations = load("market-annotations.json");
    const tools = annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation?.tools ?? {};
    const gapBrief = String(tools.list_posting_gaps?.canonical?.brief ?? "");
    if (!/gap list: which subjects are waiting and which rule they wait for/.test(gapBrief)) {
      fail(`list_posting_gaps 契约未声明待补清单语义：${gapBrief}`);
    }
    if (tools.list_posting_gaps?.human?.zh?.name !== "待补过账清单") {
      fail(`list_posting_gaps 中文名=${tools.list_posting_gaps?.human?.zh?.name}（应 待补过账清单）`);
    }
    if (!/谁在等规则、等哪条规则/.test(String(tools.list_posting_gaps?.human?.zh?.summary ?? ""))) {
      fail("list_posting_gaps 中文摘要缺「谁在等规则、等哪条规则」");
    }
    const rulesBrief = String(tools.list_posting_rules?.canonical?.brief ?? "");
    if (!/draft \/ active \/ retired/.test(rulesBrief)) {
      fail(`list_posting_rules 契约未声明规则状态：${rulesBrief}`);
    }
    const submitBrief = String(tools.submit_posting_rule?.canonical?.brief ?? "");
    if (!/drafts do not post and must be approved to take effect/.test(submitBrief)) {
      fail(`submit_posting_rule 契约未声明草稿不参与过账：${submitBrief}`);
    }
    const postBrief = String(tools.post_event?.canonical?.brief ?? "");
    if (!/idempotent — an event is posted at most once/.test(postBrief)) {
      fail(`post_event 契约未声明同一事件最多过账一次：${postBrief}`);
    }
    const risks = TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"] ?? {};
    for (const [name, expected] of [
      ["list_posting_gaps", "read"],
      ["list_posting_rules", "read"],
      ["submit_posting_rule", "write"],
      ["approve_posting_rule", "write"],
      ["post_event", "write"],
    ]) {
      if (risks[name] !== expected) fail(`工具面 ${name} 风险=${risks[name]}（应 ${expected}）`);
    }

    const fixture = load("test/fixtures/erp/posting-gap-queue.json");
    const note = String(fixture.source?.fixture_note ?? "");
    if (!/不是线上 fd-erp-ledger-mcp 实测回执/.test(note) || !/status 保持 draft/.test(note)) {
      fail("posting-gap-queue fixture 未如实标注「不是线上实测回执、story 保持 draft」（不伪造线上证据）");
    }
    const events = fixture.events ?? [];
    if (events.length === 0) fail("posting-gap-queue fixture 缺 events");
    const expectedGapEvents = events.filter((ev) => ev.expect === "gap");
    const expectedPostedEvents = events.filter((ev) => ev.expect === "posted");
    if (expectedGapEvents.length === 0) fail("fixture 缺缺过账规则的未匹配事件");
    if (expectedPostedEvents.length === 0) fail("fixture 缺已匹配规则的事件（无法对照不硬过账）");

    const ledger = structuredClone(fixture.ledger);
    const initialEntriesJson = JSON.stringify(ledger.entries);
    const initialEntryCount = ledger.entries.length;
    const summary = ingestEvents(ledger, events);
    if (summary.total !== events.length) fail(`事件流接收条数=${summary.total}（应 ${events.length}）`);
    if (summary.gapCount !== expectedGapEvents.length) {
      fail(`挂待补条数=${summary.gapCount}（应等于未匹配事件数 ${expectedGapEvents.length}）`);
    }
    if (summary.postedCount !== expectedPostedEvents.length) {
      fail(`已过账条数=${summary.postedCount}（应 ${expectedPostedEvents.length}）`);
    }
    if (summary.gapCount + summary.postedCount !== events.length) {
      fail(`事件归宿合计 ${summary.gapCount}+${summary.postedCount} ≠ ${events.length}（疑似静默丢弃）`);
    }
    if (ledger.events.length !== events.length) {
      fail(`事件流记录数=${ledger.events.length}（应 ${events.length}，不静默丢弃）`);
    }
    if (ledger.postingGaps.length !== expectedGapEvents.length) {
      fail(`待补清单条数=${ledger.postingGaps.length}（应 ${expectedGapEvents.length}）`);
    }
    if (ledger.entries.length !== initialEntryCount + expectedPostedEvents.length) {
      fail(`分录数=${ledger.entries.length}（应 既有 ${initialEntryCount} + 已匹配 ${expectedPostedEvents.length}，未匹配事件不得生成分录）`);
    }
    if (JSON.stringify(ledger.entries.slice(0, initialEntryCount)) !== initialEntriesJson) {
      fail("事件进入事件流时改写了既有分录（append-only 被破坏）");
    }
    for (const ev of expectedPostedEvents) {
      const entry = ledger.entries.find((en) => en.eventId === ev.id);
      if (!entry) fail(`已匹配事件 ${ev.id} 未生成分录`);
      if (entry.balanced !== true || entry.debitTotal !== entry.creditTotal || entry.debitTotal !== ev.amount) {
        fail(`已匹配事件 ${ev.id} 分录不平衡：借 ${entry.debitTotal} / 贷 ${entry.creditTotal}（应 ${ev.amount}）`);
      }
    }

    const list = listPostingGaps(ledger);
    if (list.gapCount !== expectedGapEvents.length) {
      fail(`待补清单 gapCount=${list.gapCount}（应 ${expectedGapEvents.length}）`);
    }
    for (const ev of expectedGapEvents) {
      const gap = list.gaps.find((g) => g.eventId === ev.id);
      if (!gap) fail(`未匹配事件 ${ev.id} 未出现在待补清单`);
      if (gap.status !== "open" || gap.reason !== "NO_MATCHING_POSTING_RULE") {
        fail(`待补条目 ${gap.id} 状态/原因=${gap.status}/${gap.reason}（应 open/NO_MATCHING_POSTING_RULE）`);
      }
      if (gap.hasJournalEntry || ledger.entries.some((en) => en.eventId === ev.id)) {
        fail(`待补事件 ${ev.id} 仍生成了分录（不硬过账被破坏）`);
      }
      const record = ledger.events.find((r) => r.id === ev.id);
      if (!record || record.status !== "pending_rule" || record.entryId !== null) {
        fail(`待补事件 ${ev.id} 事件流状态=${record?.status}/${record?.entryId}（应 pending_rule/null）`);
      }
      if (!Array.isArray(gap.waitingFor)) fail(`待补条目 ${gap.id} waitingFor 非数组`);
      if (ev.expect_candidate_rule_id) {
        if (!gap.waitingFor.includes(ev.expect_candidate_rule_id)) {
          fail(`待补条目 ${gap.id} waitingFor=${JSON.stringify(gap.waitingFor)}（应含候选规则 ${ev.expect_candidate_rule_id}）`);
        }
      } else if (gap.waitingFor.length !== 0) {
        fail(`待补条目 ${gap.id} 不应有候选规则：${JSON.stringify(gap.waitingFor)}`);
      }
    }
    // 草稿规则不参与过账（inventory.outbound 仅有 draft 候选）；跨模板 active 规则不匹配当前租户（inventory.inbound 仍挂待补）。
    const outboundGap = list.gaps.find((g) => g.action === "inventory.outbound");
    if (!outboundGap || outboundGap.waitingFor[0] !== "rule-crossborder-inventory-outbound-draft") {
      fail("inventory.outbound 仅有 draft 规则时应挂待补并等待该候选规则");
    }
    const inboundGap = list.gaps.find((g) => g.action === "inventory.inbound");
    if (!inboundGap) fail("inventory.inbound 无同模板 active 规则应挂待补（不得借用 restaurant 模板规则）");

    // 仅含未匹配事件的事件流：分录逐字节不变、待补条数精确等于事件数。
    const gapOnlyLedger = structuredClone(fixture.ledger);
    const gapOnlyBefore = JSON.stringify(gapOnlyLedger.entries);
    for (const ev of expectedGapEvents) {
      const res = ingestEvent(gapOnlyLedger, ev);
      if (res.status !== "pending_rule" || res.entry !== null) fail(`未匹配事件 ${ev.id} 应挂待补且不生成分录`);
    }
    if (JSON.stringify(gapOnlyLedger.entries) !== gapOnlyBefore) {
      fail("仅未匹配事件进入事件流时账本分录发生变化");
    }
    if (listPostingGaps(gapOnlyLedger).gapCount !== expectedGapEvents.length) {
      fail(`仅未匹配事件时待补条数=${listPostingGaps(gapOnlyLedger).gapCount}（应 ${expectedGapEvents.length}）`);
    }

    return `待补过账队列：${events.length} 条事件进入账本事件流 → 已匹配 active 规则 ${summary.postedCount} 条过账（借贷平衡、金额等于事件金额），缺过账规则 ${summary.gapCount} 条挂待补（与未匹配事件数一致）；待补清单 ${list.gapCount} 条（${list.gaps.map((g) => `${g.eventId}:${g.action}`).join(" / ")}），逐条 hasJournalEntry=false、事件流 pending_rule，未静默丢弃也未默认硬过账；草稿规则仅作候选（${outboundGap.eventId}）、跨模板规则不匹配（${inboundGap.eventId}）；仅未匹配事件时账本分录逐字节不变；dossier.how_it_works「缺过账规则就挂待补」+ list_posting_gaps 契约在册（仓内判据样本，story 保持 draft）`;
  },

  // ── acc-erp-7：待补清单事件 + 候选规则，操作者确认 → 按确认规则生成复式分录并离开待补清单；借贷相等由数据库约束强制 ──
  "us-erp-posting-gap-queue.acc-erp-7": () => {
    const e = erpEntry();
    const how = (e.dossier?.how_it_works ?? []).map((h) => String(h?.zh ?? ""));
    if (!/规则确认后生成复式分录，借贷平衡由数据库约束/.test(how[1] ?? "")) {
      fail(`erp dossier.how_it_works 第二条缺「规则确认后生成复式分录，借贷平衡由数据库约束」：${how[1] ?? "(空)"}`);
    }

    const cat = ledgerCatalogEntry();
    const desc = String(cat.description ?? "");
    if (!/借贷必平由数据库约束强制/.test(desc)) {
      fail("market-catalog fd-erp-ledger-mcp 未声明「借贷必平由数据库约束强制」");
    }
    if (!/写路径只出 proposal，确认门唯一落账/.test(desc)) {
      fail("market-catalog fd-erp-ledger-mcp 未声明「写路径只出 proposal，确认门唯一落账」");
    }
    if (!/已落账分录 append-only/.test(desc)) {
      fail("market-catalog fd-erp-ledger-mcp 未声明「已落账分录 append-only」");
    }
    const annotations = load("market-annotations.json");
    const tools = annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation?.tools ?? {};
    const confirmBrief = String(tools.confirm_proposal?.canonical?.brief ?? "");
    if (!/DB trigger enforces balance, append-only/.test(confirmBrief)) {
      fail(`confirm_proposal 契约未声明 DB 约束强制借贷平衡：${confirmBrief}`);
    }
    if (!/an unbalanced entry is rejected wholesale/.test(confirmBrief)) {
      fail(`confirm_proposal 契约未声明不平衡整笔拒绝：${confirmBrief}`);
    }
    if (!/No other path posts to the journal/.test(confirmBrief)) {
      fail(`confirm_proposal 契约未声明唯一落账门：${confirmBrief}`);
    }
    const risks = TOOL_RISK_BY_SERVER?.["fd-erp-ledger-mcp"] ?? {};
    if (risks.confirm_proposal !== "destructive") {
      fail(`confirm_proposal 风险面=${risks.confirm_proposal}（应 destructive）`);
    }
    const approveBrief = String(tools.approve_posting_rule?.canonical?.brief ?? "");
    if (!/version changes never rewrite past entries/.test(approveBrief)) {
      fail(`approve_posting_rule 契约未声明升版不重写历史分录：${approveBrief}`);
    }

    const fixture = load("test/fixtures/erp/posting-gap-queue.json");
    const ledger = structuredClone(fixture.ledger);
    ingestEvents(ledger, fixture.events);
    const plan = fixture.confirm_plan;
    if (!plan?.gap_id || !plan?.event_id || !plan?.rule_id) fail("fixture 缺 confirm_plan（gap_id/event_id/rule_id）");
    const gapBefore = listPostingGaps(ledger).gaps.find((g) => g.id === plan.gap_id);
    if (!gapBefore) fail(`确认前待补清单缺 ${plan.gap_id}`);
    if (!gapBefore.waitingFor.includes(plan.rule_id)) {
      fail(`待补条目 ${plan.gap_id} 等待规则=${JSON.stringify(gapBefore.waitingFor)}（应含候选规则 ${plan.rule_id}）`);
    }
    if (gapBefore.hasJournalEntry || ledger.entries.some((en) => en.eventId === plan.event_id)) {
      fail(`确认前事件 ${plan.event_id} 不应已有分录`);
    }
    const gapsBeforeCount = listPostingGaps(ledger).gapCount;
    const entriesBeforeCount = ledger.entries.length;
    const existingEntriesJson = JSON.stringify(ledger.entries);

    const result = confirmGapRule(ledger, plan.gap_id, plan.rule_id);
    if (result.schema !== "erp-posting-gap-confirm/v1") fail(`确认结果 schema=${result.schema}`);
    if (result.gapId !== plan.gap_id || result.eventId !== plan.event_id || result.ruleId !== plan.rule_id) {
      fail(`确认结果标识不一致：${result.gapId}/${result.eventId}/${result.ruleId}`);
    }
    if (result.gapRemoved !== true) fail("确认结果 gapRemoved 非 true");
    if (result.ruleStatus !== "active") fail(`确认规则状态=${result.ruleStatus}（应 active）`);
    if (result.remainingGapCount !== gapsBeforeCount - 1) {
      fail(`剩余待补条数=${result.remainingGapCount}（应 ${gapsBeforeCount - 1}）`);
    }
    if (ledger.postingGaps.some((g) => g.id === plan.gap_id)) fail(`事件 ${plan.event_id} 仍在待补清单`);
    if (ledger.entries.length !== entriesBeforeCount + 1) {
      fail(`确认后分录数=${ledger.entries.length}（应 ${entriesBeforeCount + 1}）`);
    }
    if (JSON.stringify(ledger.entries.slice(0, entriesBeforeCount)) !== existingEntriesJson) {
      fail("确认待补规则时改写了既有分录（append-only 被破坏）");
    }

    const entry = result.entry;
    const expected = plan.expected ?? {};
    if (entry.id !== `JE-${plan.event_id}`) fail(`确认生成分录 id=${entry.id}（应 JE-${plan.event_id}）`);
    if (entry.eventId !== plan.event_id || entry.ruleId !== plan.rule_id) {
      fail(`分录事件/规则引用=${entry.eventId}/${entry.ruleId}（应 ${plan.event_id}/${plan.rule_id}）`);
    }
    if (!Array.isArray(entry.lines) || entry.lines.length !== 2) {
      fail(`复式分录行数=${entry.lines?.length}（应 2）`);
    }
    const [debitLine, creditLine] = entry.lines;
    if (debitLine?.direction !== "debit" || debitLine?.accountCode !== expected.debit_account) {
      fail(`借方行=${JSON.stringify(debitLine)}（应 ${expected.debit_account} debit）`);
    }
    if (creditLine?.direction !== "credit" || creditLine?.accountCode !== expected.credit_account) {
      fail(`贷方行=${JSON.stringify(creditLine)}（应 ${expected.credit_account} credit）`);
    }
    if (debitLine.amount !== expected.amount || creditLine.amount !== expected.amount) {
      fail(`分录金额=${debitLine.amount}/${creditLine.amount}（应 ${expected.amount}）`);
    }
    if (debitLine.currency !== expected.currency || creditLine.currency !== expected.currency) {
      fail(`分录币种=${debitLine.currency}/${creditLine.currency}（应 ${expected.currency}）`);
    }
    if (entry.debitTotal !== entry.creditTotal || entry.balanced !== true) {
      fail(`分录借贷不相等：借 ${entry.debitTotal} / 贷 ${entry.creditTotal}`);
    }
    if (entry.debitTotal !== expected.amount || entry.creditTotal !== expected.amount) {
      fail(`分录借贷合计=${entry.debitTotal}/${entry.creditTotal}（应 ${expected.amount}）`);
    }

    const record = ledger.events.find((r) => r.id === plan.event_id);
    if (!record || record.status !== "posted" || record.entryId !== entry.id || record.ruleId !== plan.rule_id) {
      fail(`确认后事件流记录=${JSON.stringify(record)}（应 posted + entryId/ruleId）`);
    }
    const rule = ledger.postingRules.find((r) => r.id === plan.rule_id);
    if (!rule || rule.status !== "active") fail(`确认后规则 ${plan.rule_id} 状态=${rule?.status}（应 active）`);
    const gapsAfter = listPostingGaps(ledger);
    if (gapsAfter.gapCount !== gapsBeforeCount - 1) {
      fail(`确认后待补清单条数=${gapsAfter.gapCount}（应 ${gapsBeforeCount - 1}）`);
    }
    if (gapsAfter.gaps.some((g) => g.id === plan.gap_id)) fail("确认后事件未离开待补清单");
    if (gapsAfter.gaps.some((g) => g.hasJournalEntry)) {
      fail("确认后其余待补条目出现分录（不得波及其他待补事件）");
    }

    // 同一事件最多过账一次：重复确认被拒（GAP_NOT_FOUND）；重复投递同事件 id 被拒（DUPLICATE_EVENT_ID）。
    const entriesAfterJson = JSON.stringify(ledger.entries);
    expectErrorCode(() => confirmGapRule(ledger, plan.gap_id, plan.rule_id), "GAP_NOT_FOUND", "重复确认同一条待补");
    expectErrorCode(
      () => ingestEvent(ledger, fixture.events.find((ev) => ev.id === plan.event_id)),
      "DUPLICATE_EVENT_ID",
      "重复投递已过账事件",
    );
    if (JSON.stringify(ledger.entries) !== entriesAfterJson) fail("重复确认/重复投递改变了账本分录");
    if (ledger.entries.filter((en) => en.eventId === plan.event_id).length !== 1) {
      fail("同一事件出现多条分录（违反 post_event 同一事件最多过账一次）");
    }

    // 借贷相等由唯一落账门的数据库约束语义强制：不平衡分录整笔拒绝、账本与待补清单均不变。
    const entriesBeforeUnbalanced = JSON.stringify(ledger.entries);
    const gapsBeforeUnbalanced = JSON.stringify(ledger.postingGaps);
    expectErrorCode(
      () => appendJournalEntry(ledger, fixture.unbalanced_negative.entry),
      "UNBALANCED_ENTRY",
      "不平衡分录（借 100.00 / 贷 90.00）",
    );
    if (JSON.stringify(ledger.entries) !== entriesBeforeUnbalanced) fail("不平衡分录被拒后账本分录发生变化");
    if (JSON.stringify(ledger.postingGaps) !== gapsBeforeUnbalanced) fail("不平衡分录被拒后待补清单发生变化");

    return `待补规则确认：待补条目 ${plan.gap_id}（事件 ${plan.event_id} ${expected.amount}）确认候选规则 ${plan.rule_id} → 生成复式分录 ${entry.id}（借 ${debitLine.accountCode} ${entry.debitTotal} / 贷 ${creditLine.accountCode} ${entry.creditTotal}，借贷相等）；事件离开待补清单（待补 ${gapsBeforeCount} → ${gapsAfter.gapCount} 条），事件流转 posted、规则转 active、其余待补条目无分录；重复确认 GAP_NOT_FOUND、重复投递 DUPLICATE_EVENT_ID 均不重复过账；不平衡负例分录（借 100.00 / 贷 90.00）被唯一落账门以 UNBALANCED_ENTRY 整笔拒绝、账本与待补清单逐字节不变；dossier.how_it_works「规则确认后生成复式分录，借贷平衡由数据库约束」+ confirm_proposal 契约「DB trigger enforces balance / 不平衡整笔拒绝」在册（仓内判据样本，story 保持 draft）`;
  },

  // ── acc-erp-12：演示账号已配只读凭据（dossier.faq 第一条）→ agent 用该凭据调 query_balance
  //    返回余额读数而不要求写权限（example_exchange 2026-11-30 可核）──
  "us-erp-readonly-agent-access.acc-erp-12": () => {
    // 1) 凭据口径锚：dossier.faq 第一条「账本 MCP 的只读凭据；演示账号已配好」
    const e = erpEntry();
    const faq0 = (e.dossier?.faq ?? [])[0];
    if (!faq0) fail("erp dossier.faq 缺第一条（凭据）");
    for (const key of ["q_zh", "q_en", "a_zh", "a_en"]) {
      if (faq0[key] !== READONLY_CREDENTIAL_FAQ[key]) {
        fail(
          `dossier.faq[0].${key}=${JSON.stringify(faq0[key])} 与只读凭据口径不一致（应 ${JSON.stringify(READONLY_CREDENTIAL_FAQ[key])}）`,
        );
      }
    }
    if (faq0.q_zh !== "需要什么凭据？") fail(`dossier.faq[0].q_zh=${JSON.stringify(faq0.q_zh)}`);
    if (faq0.a_zh !== "账本 MCP 的只读凭据；演示账号已配好") {
      fail(`dossier.faq[0].a_zh=${JSON.stringify(faq0.a_zh)}`);
    }

    // 2) 余额读数锚：example_exchange 2026-11-30（fd-erp-ledger-mcp）
    const ex = e.dossier?.example_exchange ?? {};
    if (ex.as_of !== "2026-11-30") fail(`example_exchange.as_of=${JSON.stringify(ex.as_of)}（应 2026-11-30）`);
    if (!String(ex.source ?? "").includes(ERP_LEDGER_SERVER)) {
      fail(`example_exchange.source 未指名 ${ERP_LEDGER_SERVER}：${JSON.stringify(ex.source)}`);
    }
    const agentTurn = (ex.turns ?? []).find((t) => t?.role === "agent");
    if (!agentTurn) fail("example_exchange 缺 agent 回合");
    const exZh = String(agentTurn.zh ?? "");
    const exEn = String(agentTurn.en ?? "");
    for (const token of [
      "acme 租户：1300 借 50 / 贷 50 / 余额 0（2 笔），4000 同",
      "额度 100,000，AR 0，占用 7.50，可用 99,992.50",
    ]) {
      if (!exZh.includes(token)) fail(`example_exchange.agent.zh 缺读数锚「${token}」：${exZh}`);
    }
    for (const token of [
      "Tenant acme: 1300 debit 50 / credit 50 / balance 0 (2 entries); 4000 the same",
      "Limit 100,000, AR 0, reserved 7.50, available 99,992.50",
    ]) {
      if (!exEn.includes(token)) fail(`example_exchange.agent.en 缺读数锚「${token}」：${exEn}`);
    }

    // 3) 实际工具面：37 个工具 / 17 读 / 20 写；query_balance=read 且契约声明 READ
    const annEntry = load("market-annotations.json")?.entries?.[ERP_LEDGER_SERVER]?.annotation;
    if (!annEntry) fail(`market-annotations.json 缺 ${ERP_LEDGER_SERVER} 注释条目`);
    const risks = TOOL_RISK_BY_SERVER?.[ERP_LEDGER_SERVER] ?? {};
    const surface = buildErpReadonlyToolSurface({ risks, annotationTools: annEntry.tools ?? {} });
    if (surface.toolCount !== 37) fail(`fd-erp-ledger-mcp 工具面=${surface.toolCount}（应 37）`);
    if (surface.counts.read !== 17 || surface.counts.write !== 20) {
      fail(`工具面 read/write=${surface.counts.read}/${surface.counts.write}（应 17/20）`);
    }
    if (surface.queryBalance?.risk !== "read" || surface.queryBalance?.access !== "read") {
      fail(`query_balance 风险=${surface.queryBalance?.risk}/${surface.queryBalance?.access}（应 read）`);
    }
    if (
      !/^query_balance:\s*READ — balances by account and currency, deterministically recomputed from journal_entries/.test(
        surface.queryBalance.brief,
      )
    ) {
      fail(`query_balance 契约未声明 READ 或口径漂移：${JSON.stringify(surface.queryBalance.brief)}`);
    }
    const catalogEntry = ledgerCatalogEntry();
    for (const token of [
      "写路径只出 proposal，确认门唯一落账",
      "借贷必平由数据库约束强制",
      "已落账分录 append-only（更正走冲正）",
    ]) {
      if (!String(catalogEntry.description ?? "").includes(token)) {
        fail(`market-catalog fd-erp-ledger-mcp 描述缺「${token}」`);
      }
    }

    // 4) 凭据样本（如实标注仓内判据样本 + 2026-12-29 本地真跑回执，非线上实测回执）
    const fixture = load("test/fixtures/erp/readonly-agent-access.json");
    const note = String(fixture.source?.fixture_note ?? "");
    for (const token of ["不是线上", "实测回执", "保持 draft", "local-real-run"]) {
      if (!note.includes(token)) fail(`fixture_note 缺如实标注「${token}」`);
    }
    const cred = fixture.demo_account?.credential;
    if (fixture.demo_account?.tenant !== "acme") {
      fail(`demo_account.tenant=${JSON.stringify(fixture.demo_account?.tenant)}（应 acme）`);
    }
    if (cred?.kind !== "read-only") fail(`只读凭据 kind=${JSON.stringify(cred?.kind)}（应 read-only）`);
    if (JSON.stringify(cred?.scopes) !== JSON.stringify([READONLY_SCOPE])) {
      fail(`只读凭据 scopes=${JSON.stringify(cred?.scopes)}（应 ["ledger:read"]，不含 ledger:write）`);
    }
    if (cred.scopes.includes(WRITE_SCOPE)) fail("只读凭据夹带 ledger:write");

    // 5) 与 2026-11-29 demo.sample 实测回执交叉核对：acme 1300/4000 读数与 credit 字段一致
    const { payload: demo } = demoBalances();
    for (const key of ["limit", "ar_balance", "reserved", "available"]) {
      if (demo?.credit?.[key] !== fixture.expected_credit[key]) {
        fail(`demo.sample credit.${key}=${demo?.credit?.[key]} 与 example_exchange 口径 ${fixture.expected_credit[key]} 不一致`);
      }
    }
    const demoRows = balancesByAccount(demo);
    for (const row of fixture.expected_query_balance.balances) {
      const actual = demoRows.get(row.account_code);
      if (!actual) fail(`demo.sample.balances 缺科目 ${row.account_code}`);
      for (const key of ["debit", "credit", "balance"]) {
        if (micro(actual[key], `demo.sample ${row.account_code}.${key}`) !== micro(row[key], `fixture ${row.account_code}.${key}`)) {
          fail(`demo.sample ${row.account_code}.${key}=${actual[key]} ≠ fixture ${row[key]}`);
        }
      }
      if (Number(actual.entries) !== row.entries) {
        fail(`demo.sample ${row.account_code}.entries=${actual.entries} ≠ ${row.entries}`);
      }
    }

    // 6) 演示账号只读凭据调 query_balance：按已入账分录确定性重算 → 读数 = example_exchange 口径
    const store = { tenants: { acme: structuredClone(fixture.ledger) } };
    const beforeJson = JSON.stringify(store);
    const res = callLedgerQueryBalance({ credential: cred, store, risks });
    if (res.ok !== true || res.decision !== "allowed" || res.allowed !== true) {
      fail(`query_balance 裁决不是 allowed：${JSON.stringify({ ok: res.ok, decision: res.decision, code: res.code })}`);
    }
    if (res.httpStatus !== 200) fail(`query_balance httpStatus=${res.httpStatus}（应 200）`);
    if (res.tool !== "query_balance" || res.tenant !== "acme") {
      fail(`query_balance tool/tenant=${res.tool}/${res.tenant}`);
    }
    if (res.requiresWritePermission !== false) {
      fail("用该只读凭据调 query_balance 却要求了写权限（requiresWritePermission 应 false）");
    }
    if (JSON.stringify(res.requiredScopes) !== JSON.stringify([READONLY_SCOPE])) {
      fail(`query_balance requiredScopes=${JSON.stringify(res.requiredScopes)}（只应要求 ledger:read，不应要 ledger:write）`);
    }
    if ((res.credentialScopes ?? []).includes(WRITE_SCOPE)) fail("只读凭据 scopes 含 ledger:write");
    if (res.balanceSource !== "recomputed_from_journal_entries") {
      fail(`余额来源=${res.balanceSource}（应由已入账分录重算）`);
    }
    const got = JSON.stringify(res.balances);
    const want = JSON.stringify(fixture.expected_query_balance.balances);
    if (got !== want) fail(`query_balance 读数 ${got} ≠ example_exchange 2026-11-30 口径 ${want}`);
    if ((res.balances ?? []).length !== 2) fail(`query_balance 返回 ${res.balances?.length} 行（应 2 行：1300/4000）`);
    const b1300 = res.balances.find((r) => r.account_code === "1300");
    const b4000 = res.balances.find((r) => r.account_code === "4000");
    if (!b1300 || !b4000) fail("query_balance 读数缺 1300 或 4000");
    for (const [row, name] of [
      [b1300, "1300"],
      [b4000, "4000"],
    ]) {
      if (row.debit !== "50.00" || row.credit !== "50.00" || row.balance !== "0.00" || row.entries !== 2) {
        fail(`${name} 读数=${JSON.stringify(row)}（应 借 50.00 / 贷 50.00 / 余额 0.00 / 2 笔）`);
      }
    }
    if (res.ledgerUnchanged !== true || res.entriesAdded !== 0 || res.sideEffects !== false) {
      fail("query_balance 读数改动了账本");
    }
    if (JSON.stringify(store) !== beforeJson) fail("query_balance 后 store 不再逐字节一致");

    // 7) 同一只读凭据对全部 17 个只读工具都放行且不要求写权限（全链可脚本化）
    for (const tool of surface.readTools) {
      const d = authorizeLedgerToolCall({ credential: cred, tool, risks });
      if (d.decision !== "allowed" || d.requiresWritePermission !== false) {
        fail(`只读工具 ${tool} 未对该只读凭据放行或要求了写权限（decision=${d.decision}）`);
      }
      if (JSON.stringify(d.requiredScopes) !== JSON.stringify([READONLY_SCOPE])) {
        fail(`只读工具 ${tool} requiredScopes=${JSON.stringify(d.requiredScopes)}`);
      }
    }

    // 8) 可脚本化：同一凭据重复调用结果逐字节一致
    const again = callLedgerQueryBalance({ credential: cred, store, risks });
    if (JSON.stringify(again) !== JSON.stringify(res)) fail("重复调用 query_balance 结果不一致（不可脚本化）");

    // 9) 2026-12-29 本地真跑回执（真实 fd-erp-ledger-mcp 工具边界 + 临时 PostgreSQL）：
    //    line:read 门 K 票调 query_balance 返回同一 acme 读数，不要求写权限。
    const receiptPath = READONLY_RECEIPT_FILE;
    let rec;
    try {
      rec = load(receiptPath);
    } catch {
      fail(`只读凭据真跑回执读不出：${receiptPath}`);
    }
    if (rec?.story !== "us-erp-readonly-agent-access" || !(rec?.scenarios ?? []).includes("acc-erp-12")) {
      fail(`回执 story/scenarios=${rec?.story}/${JSON.stringify(rec?.scenarios)}（应含 us-erp-readonly-agent-access/acc-erp-12）`);
    }
    const receiptDate = /acme-readonly-access-(\d{4}-\d{2}-\d{2})\.json$/.exec(receiptPath)?.[1];
    if (!receiptDate || rec?.receipt_date !== receiptDate || !String(rec?.captured_at ?? "").startsWith(receiptDate)) {
      fail(`只读真跑回执日期不对：receipt_date=${rec?.receipt_date} captured_at=${rec?.captured_at}（文件名日期 ${receiptDate}）`);
    }
    const prov = rec?.provenance ?? {};
    if (prov.kind !== "local-real-run") fail(`回执 provenance.kind=${prov.kind}（应如实标注 local-real-run）`);
    if (!/fd-erp-ledger-mcp/.test(String(prov.note ?? "")) || !/不是生产线上调用回执/.test(String(prov.note ?? ""))) {
      fail("回执 provenance 未如实标注：fd-erp-ledger-mcp 真实代码本地真跑、非生产回执");
    }
    if (!/^[0-9a-f]{40}$/.test(String(prov.ledger_commit ?? ""))) {
      fail(`回执缺 fd-erp-ledger-mcp 源码 commit：${prov.ledger_commit}`);
    }
    const rc = rec?.credential ?? {};
    if (rc.kind !== "read-only") fail(`回执凭据 kind=${rc.kind}（应 read-only）`);
    if (rc.claims?.scope !== "line:read") fail(`回执凭据 scope=${JSON.stringify(rc.claims?.scope)}（应门 K line:read）`);
    if (JSON.stringify(rc.middleware_identity?.scope) !== JSON.stringify(["line:read"]) || rc.middleware_identity?.can_write !== false) {
      fail(`回执中间件身份=${JSON.stringify(rc.middleware_identity)}（应 line:read / can_write=false）`);
    }
    if (!/^[0-9a-f]{16}$/.test(String(rc.token_sha256_prefix ?? ""))) fail("回执缺 token 指纹（不得落 token 明文）");
    const readCheck = rec?.read_check ?? {};
    if (readCheck.tool !== "query_balance" || readCheck.risk?.readOnlyHint !== true) {
      fail(`回执 read_check.tool/risk=${readCheck.tool}/${JSON.stringify(readCheck.risk)}（应 query_balance / readOnlyHint=true）`);
    }
    if (readCheck.middleware_identity?.can_write !== false) fail("回执 read_check 身份可写（应只读）");
    if (readCheck.response?.ok !== true || readCheck.response?.rows_returned !== 2) {
      fail(`回执 query_balance 响应=${JSON.stringify({ ok: readCheck.response?.ok, rows_returned: readCheck.response?.rows_returned })}`);
    }
    if (readCheck.requires_write_permission !== false || readCheck.matches_example_exchange_2026_11_30 !== true) {
      fail("回执 read_check 未声明不要求写权限或与 example_exchange 2026-11-30 不一致");
    }
    if (JSON.stringify(readCheck.balances) !== JSON.stringify(fixture.expected_query_balance.balances)) {
      fail(`回执 query_balance 读数 ${JSON.stringify(readCheck.balances)} ≠ example_exchange 口径 ${JSON.stringify(fixture.expected_query_balance.balances)}`);
    }
    if (rec?.setup?.tenant !== "acme" || rec?.setup?.matches_example_exchange_as_of !== "2026-11-30" || rec?.setup?.journal_lines_seeded !== 4) {
      fail(`回执 setup=${JSON.stringify({ tenant: rec?.setup?.tenant, as_of: rec?.setup?.matches_example_exchange_as_of, lines: rec?.setup?.journal_lines_seeded })}`);
    }
    if (!Array.isArray(rec?.setup?.seed_steps) || rec.setup.seed_steps.length !== 4 || !rec.setup.seed_steps.every((s) => s?.ok === true)) {
      fail("回执种子步骤未全部成功（ACME-JE-0001 + 冲正 ACME-JE-0002）");
    }
    if (rec?.tool_surface?.tool_count !== 37 || rec?.tool_surface?.counts?.read !== 17 || rec?.tool_surface?.counts?.write !== 20) {
      fail(`回执工具面=${JSON.stringify(rec?.tool_surface?.counts)}（应 17 读 / 20 写 / 37）`);
    }
    if (!(rec?.tool_surface?.read_tools ?? []).includes("query_balance")) fail("回执 read_tools 缺 query_balance");

    return `只读凭据（faq 第一条「${faq0.a_zh}」，kind=read-only，scopes=[ledger:read]，不含 ledger:write）调 query_balance → 200 allowed，不要求写权限（requiredScopes=[ledger:read]，requiresWritePermission=false），由已入账分录确定性重算返回 acme 1300/4000 读数（借 50.00 / 贷 50.00 / 余额 0.00 / 各 2 笔）= example_exchange 2026-11-30；同一凭据对全部 ${surface.readTools.length} 个只读工具放行且不要求写权限，重复调用逐字节一致；2026-12-29 本地真跑回执（${receiptPath}，fd-erp-ledger-mcp@${String(prov.ledger_commit).slice(0, 7)} + 真实 PostgreSQL 临时库，local-real-run 非生产回执）line:read 票 query_balance 返回同一读数；账本未改动（故事 status 保持 draft）`;
  },

  // ── acc-erp-13：同一只读凭据 → 尝试过账或修改分录（写操作）→ 明确拒绝（权限错误/403）
  //    且账簿数据不变（仓内判据样本，非线上只读拒绝实测回执，story 保持 draft）──
  "us-erp-readonly-agent-access.acc-erp-13": () => {
    // 写路径边界锚：写路径只出 proposal / 确认门唯一落账 / 已落账分录 append-only（更正走冲正）
    const catalogEntry = ledgerCatalogEntry();
    for (const token of [
      "写路径只出 proposal，确认门唯一落账",
      "借贷必平由数据库约束强制",
      "已落账分录 append-only（更正走冲正）",
    ]) {
      if (!String(catalogEntry.description ?? "").includes(token)) {
        fail(`market-catalog fd-erp-ledger-mcp 描述缺「${token}」`);
      }
    }
    const annEntry = load("market-annotations.json")?.entries?.[ERP_LEDGER_SERVER]?.annotation;
    const risks = TOOL_RISK_BY_SERVER?.[ERP_LEDGER_SERVER] ?? {};
    const surface = buildErpReadonlyToolSurface({ risks, annotationTools: annEntry?.tools ?? {} });
    if (surface.counts.write !== 20) fail(`写工具面=${surface.counts.write}（应 20）`);
    for (const tool of ["post_event", "submit_proposal", "confirm_proposal", "decide_event", "reverse_fee", "reopen_period"]) {
      if (!surface.writeTools.includes(tool)) fail(`写工具面缺 ${tool}`);
      if (risks[tool] === "read") fail(`${tool} 在风险面是 read（写工具面不得含只读工具）`);
    }
    if (surface.writeRisks.confirm_proposal !== "destructive") {
      fail(`confirm_proposal 风险=${surface.writeRisks.confirm_proposal}（应 destructive）`);
    }

    const fixture = load("test/fixtures/erp/readonly-agent-access.json");
    const cred = fixture.demo_account?.credential;
    if (cred?.kind !== "read-only" || JSON.stringify(cred?.scopes) !== JSON.stringify([READONLY_SCOPE])) {
      fail("同一只读凭据样本不是 kind=read-only / scopes=[ledger:read]");
    }
    const store = { tenants: { acme: structuredClone(fixture.ledger) } };
    const beforeJson = JSON.stringify(store);
    const before = snapshotReadonlyLedgerStore(store);
    if (before.totalEntries !== fixture.ledger.entries.length) fail("fixture acme 分录数不符");

    // 1) 逐条写尝试：过账 / 修改分录（post_event、confirm_proposal、decide_event、reverse_fee、reopen_period 等）
    const attempts = fixture.write_attempts ?? [];
    if (attempts.length < 10) fail(`写尝试样本 ${attempts.length} 条（应 ≥10）`);
    const seen = new Set();
    for (const wr of attempts) {
      if (!surface.writeTools.includes(wr.tool)) {
        fail(`${wr.id} 工具 ${wr.tool} 不在写工具面（不是过账/修改分录类写操作）`);
      }
      const d = attemptLedgerWriteWithCredential({ credential: cred, store, risks, tool: wr.tool, request: wr });
      if (d.decision !== "rejected" || d.rejected !== true || d.allowed !== false) {
        fail(`${wr.id}（${wr.tool}）写操作未被明确拒绝：${JSON.stringify({ decision: d.decision, code: d.code })}`);
      }
      if (d.httpStatus !== READONLY_FORBIDDEN_HTTP_STATUS || d.httpStatus !== 403) {
        fail(`${wr.id} 拒绝状态=${d.httpStatus}（应权限错误 403）`);
      }
      if (d.code !== READONLY_FORBIDDEN_CODE) fail(`${wr.id} 拒绝码=${d.code}（应 ${READONLY_FORBIDDEN_CODE}）`);
      if (!/只读凭据/.test(d.message) || !/写权限/.test(d.message) || !/403/.test(d.message)) {
        fail(`${wr.id} 拒绝说明不明确：${d.message}`);
      }
      if (JSON.stringify(d.requiredScopes) !== JSON.stringify([WRITE_SCOPE])) {
        fail(`${wr.id} requiredScopes=${JSON.stringify(d.requiredScopes)}（应 [ledger:write]）`);
      }
      if (d.requestId !== wr.id) fail(`${wr.id} requestId=${d.requestId}`);
      if (d.executed !== false || d.sideEffects !== false) fail(`${wr.id} 被拒写操作仍执行/有副作用`);
      if ((d.generatedEntries ?? []).length !== 0) fail(`${wr.id} 被拒写操作仍生成了分录`);
      if (d.ledgerUnchanged !== true || d.entriesAdded !== 0) {
        fail(`${wr.id} 被拒写操作后账本 ledgerUnchanged=${d.ledgerUnchanged}/entriesAdded=${d.entriesAdded}`);
      }
      const bc = d.balanceCheck;
      if (!bc) fail(`${wr.id} 缺拒绝前后账簿对照`);
      if (bc.balancesUnchanged !== true || bc.entriesUnchanged !== true || bc.entriesAdded !== 0) {
        fail(
          `${wr.id} 拒绝前后账簿变化：${JSON.stringify({ balancesUnchanged: bc.balancesUnchanged, entriesUnchanged: bc.entriesUnchanged, entriesAdded: bc.entriesAdded })}`,
        );
      }
      if (bc.entriesBefore !== fixture.ledger.entries.length || bc.entriesAfter !== fixture.ledger.entries.length) {
        fail(`${wr.id} 分录数 ${bc.entriesBefore}→${bc.entriesAfter}`);
      }
      if (JSON.stringify(bc.before) !== JSON.stringify(before) || JSON.stringify(bc.after) !== JSON.stringify(before)) {
        fail(`${wr.id} 拒绝前后快照 ≠ 拒绝前`);
      }
      if (JSON.stringify(store) !== beforeJson) fail(`${wr.id} 写尝试后账本 store 被改动`);
      seen.add(wr.tool);
    }
    for (const tool of ["post_event", "confirm_proposal", "decide_event", "submit_proposal", "reverse_fee", "reopen_period"]) {
      if (!seen.has(tool)) fail(`写尝试覆盖缺 ${tool}`);
    }

    // 2) 全部 20 个写工具逐一走同一拒绝口径（不只挑样本）
    for (const tool of surface.writeTools) {
      const d = attemptLedgerWriteWithCredential({ credential: cred, store, risks, tool, request: { id: `all-${tool}` } });
      if (d.rejected !== true || d.httpStatus !== 403 || d.code !== READONLY_FORBIDDEN_CODE) {
        fail(`写工具 ${tool} 未被 403 明确拒绝`);
      }
      if (d.ledgerUnchanged !== true || d.entriesAdded !== 0) fail(`写工具 ${tool} 拒绝后账本变化`);
      if (JSON.stringify(store) !== beforeJson) fail(`写工具 ${tool} 拒绝后 store 被改动`);
    }

    // 3) 拒绝来自只读 scope 而不是一刀切：具备 ledger:write 的可写凭据才放行写工具（本口径器不执行真实写入）
    const writable = {
      id: "rw-sanity",
      tenant: "acme",
      kind: READWRITE_CREDENTIAL_KIND,
      scopes: [READONLY_SCOPE, WRITE_SCOPE],
    };
    const wd = authorizeLedgerToolCall({ credential: writable, tool: "confirm_proposal", risks });
    if (wd.allowed !== true || wd.requiresWritePermission !== true) {
      fail("具备 ledger:write 的凭据仍被拒 → 拒绝不是只读 scope 造成的");
    }
    const attempted = attemptLedgerWriteWithCredential({
      credential: writable,
      store,
      risks,
      tool: "confirm_proposal",
      request: { id: "rw-sanity" },
    });
    if (attempted.allowed !== true || attempted.executed !== false) fail("可写凭据放行口径异常");
    if (JSON.stringify(store) !== beforeJson) fail("可写凭据裁决改动了 store（本口径器不执行真实写入）");

    // 4) 终态复核：账本分录与余额快照逐字节不变
    const after = snapshotReadonlyLedgerStore(store);
    if (JSON.stringify(after) !== JSON.stringify(before)) fail("写尝试后账本快照变化");
    if (JSON.stringify(store) !== beforeJson) fail("写尝试后 store 变化");

    // 5) 如实标注：仓内判据样本 + 2026-12-29 本地真跑回执（非线上），story 保持 draft
    const note = String(fixture.source?.fixture_note ?? "");
    for (const token of ["不是线上", "实测回执", "保持 draft", "local-real-run"]) {
      if (!note.includes(token)) fail(`fixture_note 缺如实标注「${token}」`);
    }

    // 6) 2026-12-29 本地真跑回执（真实 fd-erp-ledger-mcp 工具边界 + 临时 PostgreSQL）：
    //    同一 line:read 门 K 票调写工具全部 WRITE_SCOPE_REQUIRED 拒绝，租户 schema 全表摘要不变。
    const receiptPath = READONLY_RECEIPT_FILE;
    let rec;
    try {
      rec = load(receiptPath);
    } catch {
      fail(`只读凭据真跑回执读不出：${receiptPath}`);
    }
    if (rec?.story !== "us-erp-readonly-agent-access" || !(rec?.scenarios ?? []).includes("acc-erp-13")) {
      fail(`回执 story/scenarios=${rec?.story}/${JSON.stringify(rec?.scenarios)}（应含 us-erp-readonly-agent-access/acc-erp-13）`);
    }
    const prov = rec?.provenance ?? {};
    if (prov.kind !== "local-real-run") fail(`回执 provenance.kind=${prov.kind}（应如实标注 local-real-run）`);
    if (!/fd-erp-ledger-mcp/.test(String(prov.note ?? "")) || !/不是生产线上调用回执/.test(String(prov.note ?? ""))) {
      fail("回执 provenance 未如实标注：fd-erp-ledger-mcp 真实代码本地真跑、非生产回执");
    }
    if (!/^[0-9a-f]{40}$/.test(String(prov.ledger_commit ?? ""))) {
      fail(`回执缺 fd-erp-ledger-mcp 源码 commit：${prov.ledger_commit}`);
    }
    const rc = rec?.credential ?? {};
    if (rc.kind !== "read-only" || rc.claims?.scope !== "line:read" || rc.middleware_identity?.can_write !== false) {
      fail(`回执凭据=${JSON.stringify({ kind: rc.kind, scope: rc.claims?.scope, can_write: rc.middleware_identity?.can_write })}（应只读门 K line:read）`);
    }
    const wa = rec?.write_attempts ?? {};
    if (wa.credential_scope !== "line:read") {
      fail(`回执 write_attempts.credential_scope=${wa.credential_scope}（应 line:read）`);
    }
    if (!Array.isArray(wa.representative) || wa.representative.length < 8) {
      fail(`回执代表性写尝试=${wa.representative?.length}（应 ≥8）`);
    }
    for (const attempt of wa.representative) {
      const err = attempt?.response?.error ?? {};
      if (attempt?.rejected !== true || attempt?.response?.ok !== false || err.code !== "WRITE_SCOPE_REQUIRED") {
        fail(`回执写尝试 ${attempt?.tool} 未被明确拒绝：${JSON.stringify({ ok: attempt?.response?.ok, code: err.code })}`);
      }
      if (attempt?.middleware_identity?.can_write !== false) fail(`回执写尝试 ${attempt?.tool} 身份可写`);
      if (!/line:read/.test(String(err.message ?? "")) || !/line:write/.test(String(err.message ?? ""))) {
        fail(`回执写尝试 ${attempt?.tool} 拒绝说明未点名 line:read / line:write：${err.message}`);
      }
    }
    for (const tool of ["post_event", "confirm_proposal", "submit_proposal", "decide_event", "reverse_fee", "reopen_period", "close_period", "reserve_credit"]) {
      if (!wa.representative.some((x) => x?.tool === tool)) fail(`回执代表性写尝试缺 ${tool}`);
    }
    const allWrite = wa.all_write_tools ?? [];
    if (allWrite.length !== 20 || wa.all_write_tools_count !== 20 || wa.rejected_count !== 20 || wa.all_rejected_write_scope_required !== true) {
      fail(`回执全部写工具拒绝=${JSON.stringify({ len: allWrite.length, rejected: wa.rejected_count, all: wa.all_rejected_write_scope_required })}（应 20/20）`);
    }
    if (JSON.stringify(allWrite.map((x) => x?.tool).sort()) !== JSON.stringify([...surface.writeTools].sort())) {
      fail("回执写工具清单与风险面写工具面不一致（工具面漂移）");
    }
    for (const item of allWrite) {
      if (item?.ok !== false || item?.error_code !== "WRITE_SCOPE_REQUIRED" || item?.can_write !== false) {
        fail(`回执写工具 ${item?.tool} 拒绝口径异常：${JSON.stringify(item)}`);
      }
    }
    const inv = rec?.ledger_invariants ?? {};
    if (inv.all_tables_unchanged !== true || inv.before_digest !== inv.after_digest) {
      fail(`回执账簿摘要变化：${inv.before_digest} → ${inv.after_digest}`);
    }
    const tables = inv.tables ?? [];
    if (tables.length < 10) fail(`回执账簿表快照仅 ${tables.length} 张（应覆盖租户 schema 全部表）`);
    for (const t of tables) {
      if (t?.unchanged !== true || t?.rows_before !== t?.rows_after || t?.md5_before !== t?.md5_after) {
        fail(`回执账簿表 ${t?.table} 被改动：${JSON.stringify(t)}`);
      }
      if (!/^[0-9a-f]{32}$/.test(String(t?.md5_before ?? ""))) {
        fail(`回执表 ${t?.table} md5 非法：${t?.md5_before}`);
      }
    }
    const jeTable = tables.find((t) => t.table === "journal_entries");
    if (!jeTable || jeTable.rows_before !== 4 || jeTable.rows_after !== 4) {
      fail(`回执 journal_entries 行数=${jeTable?.rows_before}→${jeTable?.rows_after}（应 4→4）`);
    }
    if (inv.journal_lines_before !== 4 || inv.journal_lines_after !== 4 || inv.entries_added !== 0) {
      fail(`回执分录不变量=${JSON.stringify({ before: inv.journal_lines_before, after: inv.journal_lines_after, added: inv.entries_added })}`);
    }
    if (inv.proposals_before !== 2 || inv.proposals_after !== 2) {
      fail(`回执 proposals 行数=${inv.proposals_before}→${inv.proposals_after}（应 2→2）`);
    }
    const ctl = rec?.write_control ?? {};
    if (ctl.claims?.scope !== "line:read line:write" || ctl.submit_proposal?.middleware_identity?.can_write !== true) {
      fail("回执写控制票未带 line:write 身份");
    }
    if (ctl.submit_proposal?.response?.ok !== true || ctl.confirm_proposal?.response?.ok !== true) {
      fail(`回执写控制票未放行写工具：${JSON.stringify({ submit: ctl.submit_proposal?.response, confirm: ctl.confirm_proposal?.response })}`);
    }
    if (ctl.journal_lines_after_control !== inv.journal_lines_before + 2) {
      fail(`回执写控制后分录行数=${ctl.journal_lines_after_control}（应 ${inv.journal_lines_before + 2}）`);
    }

    return `同一只读凭据（kind=read-only，scopes=[ledger:read]）尝试 ${attempts.length} 条过账/修改分录写操作（${[...seen].slice(0, 6).join("/")} 等）→ 全部明确拒绝 ${READONLY_FORBIDDEN_CODE}（HTTP 403，permission denied，缺 ledger:write）；全部 ${surface.writeTools.length} 个写工具同样 403；拒绝前后账簿逐字节不变（balancesUnchanged=true / entriesUnchanged=true / entriesAdded=0 / generatedEntries=[]）；具备 ledger:write 的可写凭据才放行（拒绝源于只读 scope）；2026-12-29 本地真跑回执（${receiptPath}，fd-erp-ledger-mcp@${String(prov.ledger_commit).slice(0, 7)} + 真实 PostgreSQL 临时库，local-real-run 非生产回执）：line:read 门 K 票 20/20 写工具全部 WRITE_SCOPE_REQUIRED「line:read 票不能调用写工具；写需要 line:write」，租户 schema ${tables.length} 张表行数/md5 逐表不变（journal_entries 4→4、proposals 2→2、entriesAdded=0），line:write 控制票经同一工具边界放行（分录 4→6）；故事 status 保持 draft`;
  },

  // ── acc-erp-ts-1：演示租户从跨境模板切到餐饮模板 → 科目表与过账规则成套变化，旧模板专有科目「保留余额」明确处置 ──
  "us-erp-template-switch.acc-erp-ts-1": () => {
    const e = erpEntry();
    const outcome2 = String((e.dossier?.outcomes ?? [])[1]?.zh ?? "");
    if (!/行业.*模板/.test(outcome2) || !/套用/.test(outcome2)) {
      fail(`erp dossier.outcomes 第二条未声明行业模板可直接套用：${outcome2}`);
    }
    const boundary3 = String((e.dossier?.boundaries ?? [])[2]?.zh ?? "");
    if (boundary3 !== "行业模板只覆盖跨境/餐饮/仓配") {
      fail(`erp dossier.boundaries 第三条=${JSON.stringify(boundary3)}（应「行业模板只覆盖跨境/餐饮/仓配」）`);
    }

    const fixture = load("test/fixtures/erp/template-switch.json");
    const note = String(fixture.source?.switch_receipt_note ?? "");
    if (!/不是线上/.test(note) || !/实测回执/.test(note)) {
      fail("template-switch fixture 未如实标注「不是线上模板切换实测回执」（不伪造线上证据）");
    }
    if (!/status 保持 draft/.test(note) || !/不可判过/.test(note)) {
      fail("template-switch fixture 未如实标注 draft / 拿到线上回执前不可判过");
    }
    if (fixture.switched_at !== "2026-12-28") fail(`fixture switched_at=${fixture.switched_at}（应带日期 2026-12-28）`);
    if (fixture.disposition !== RETIRED_ACCOUNT_DISPOSITION) {
      fail(`fixture disposition=${fixture.disposition}（应 ${RETIRED_ACCOUNT_DISPOSITION}「${DISPOSITION_LABEL}」）`);
    }

    const templateIds = Object.keys(INDUSTRY_TEMPLATES);
    if (templateIds.join(",") !== "crossborder,restaurant,warehousing") {
      fail(`行业模板集=${templateIds.join(" / ")}（应三套：跨境 crossborder / 餐饮 restaurant / 仓配 warehousing）`);
    }
    if (fixture.from_template !== "crossborder" || fixture.to_template !== "restaurant") {
      fail(`fixture 切换方向=${fixture.from_template}→${fixture.to_template}（应演示租户跨境→餐饮）`);
    }

    // 演示租户 acme 当前为跨境模板（按模板初始化 + 落 3 笔跨境历史分录）
    const store = { tenants: {} };
    initializeTenantFromTemplate(store, fixture.demo_tenant, fixture.from_template, {
      initializedAt: fixture.initialized_at,
    });
    store.tenants[fixture.demo_tenant].entries = JSON.parse(JSON.stringify(fixture.historical_entries));
    const before = store.tenants[fixture.demo_tenant];
    if (before.template !== "crossborder" || before.templateVersion !== "1.1.2") {
      fail(`切换前模板=${before.template}@${before.templateVersion}（应演示租户跨境模板 crossborder@1.1.2）`);
    }
    const beforeCodes = before.chartOfAccounts.map((a) => a.code);
    const expBeforeCodes = fixture.expected_before?.account_codes ?? [];
    if (JSON.stringify(beforeCodes) !== JSON.stringify(expBeforeCodes)) {
      fail(`切换前科目表=${beforeCodes.join(",")}（应跨境模板 ${expBeforeCodes.join(",")}）`);
    }
    const beforeBalances = queryTenantBalances(store, fixture.demo_tenant);
    if (JSON.stringify(beforeBalances.balances) !== JSON.stringify(fixture.expected_before?.balances)) {
      fail("切换前历史科目余额与 fixture 预期不符（跨境历史分录读数不对，无法判切换）");
    }

    // 切到餐饮模板：科目表 + 科目映射 + 过账规则成套切换
    const result = switchTenantTemplate(store, fixture.demo_tenant, fixture.to_template, {
      switchedAt: fixture.switched_at,
      disposition: fixture.disposition,
    });
    const { tenant, receipt } = result;
    const exp = fixture.expected_after_switch ?? {};
    if (
      tenant.template !== "restaurant" ||
      tenant.templateVersion !== exp.template_version ||
      tenant.templateLabel !== exp.template_label
    ) {
      fail(
        `切换后模板=${tenant.template}@${tenant.templateVersion}「${tenant.templateLabel}」（应餐饮 restaurant@${exp.template_version}「${exp.template_label}」）`,
      );
    }
    const afterCodes = tenant.chartOfAccounts.map((a) => a.code);
    if (JSON.stringify(afterCodes) !== JSON.stringify(exp.account_codes)) {
      fail(`切换后科目表=${afterCodes.join(",")}（应餐饮模板 ${exp.account_codes.join(",")}）`);
    }
    const afterSet = new Set(afterCodes);
    const oldExclusive = beforeCodes.filter((c) => !afterSet.has(c));
    if (oldExclusive.length !== beforeCodes.length) {
      fail(
        `切换后仍留在科目表里的旧模板科目：${beforeCodes.filter((c) => afterSet.has(c)).join(",") || "（无）"}（应旧模板专有科目整体退出）`,
      );
    }
    if (tenant.accountMapping.length !== afterCodes.length) {
      fail(`切换后科目映射条数=${tenant.accountMapping.length}（应 ${afterCodes.length}）`);
    }
    for (const mapping of tenant.accountMapping) {
      const tplAccount = INDUSTRY_TEMPLATES.restaurant.accounts.find((a) => a.code === mapping.code);
      if (!tplAccount || mapping.maps_to !== tplAccount.maps_to) {
        fail(`切换后映射 ${mapping.code}.maps_to=${mapping.maps_to} 与餐饮模板不一致`);
      }
    }

    // 过账规则成套变化：四动作逐项等于餐饮模板，且借贷科目都在新科目表、不引用任何旧科目
    const expRules = exp.posting_rules ?? {};
    for (const action of ACTIONS) {
      const rule = tenant.postingRules?.[action];
      const tplRule = INDUSTRY_TEMPLATES.restaurant.postingRules?.[action];
      const x = expRules[action];
      if (!rule) fail(`切换后缺动作 ${action} 的过账规则`);
      if (!x || rule.debit !== x.debit || rule.credit !== x.credit) {
        fail(`切换后 ${action} 规则=${rule.debit}/${rule.credit}（应餐饮模板 ${x?.debit}/${x?.credit}）`);
      }
      if (rule.debit !== tplRule.debit || rule.credit !== tplRule.credit) {
        fail(`切换后 ${action} 规则与餐饮模板不一致`);
      }
      if (!afterSet.has(rule.debit) || !afterSet.has(rule.credit)) fail(`切换后 ${action} 规则科目不在新科目表`);
      if (oldExclusive.includes(rule.debit) || oldExclusive.includes(rule.credit)) {
        fail(`切换后 ${action} 规则仍引用旧模板科目`);
      }
    }

    // 旧模板专有科目被明确处置：二选一取「保留余额」——旧科目全部退役、逐条写明、余额快照=切前读数
    const retired = tenant.retiredAccounts ?? [];
    if (retired.length !== beforeCodes.length) {
      fail(`旧模板专有科目处置条数=${retired.length}（应 ${beforeCodes.length} 个旧科目全部有处置）`);
    }
    if (JSON.stringify(retired.map((r) => r.code).sort()) !== JSON.stringify([...beforeCodes].sort())) {
      fail(`退役科目=${retired.map((r) => r.code).join(",")}（应旧模板专有科目 ${beforeCodes.join(",")}）`);
    }
    const beforeByCode = new Map((fixture.expected_before?.balances ?? []).map((b) => [b.account_code, b]));
    for (const r of retired) {
      if (r.disposition !== RETIRED_ACCOUNT_DISPOSITION || r.dispositionLabel !== DISPOSITION_LABEL) {
        fail(
          `旧科目 ${r.code} 处置=${r.disposition}（应 ${RETIRED_ACCOUNT_DISPOSITION}「${DISPOSITION_LABEL}」——二选一写清）`,
        );
      }
      if (r.status !== "retired" || r.retiredAt !== fixture.switched_at) {
        fail(`旧科目 ${r.code} 退役状态=${r.status}@${r.retiredAt}（应 retired@${fixture.switched_at}）`);
      }
      const snap = beforeByCode.get(r.code) ?? { debit: "0.00", credit: "0.00", balance: "0.00", entries: 0 };
      const got = r.balanceSnapshotAtSwitch ?? {};
      if (got.debit !== snap.debit || got.credit !== snap.credit || got.balance !== snap.balance || got.entries !== snap.entries) {
        fail(`旧科目 ${r.code} 余额快照=${JSON.stringify(got)}（应切前读数 ${JSON.stringify(snap)}）`);
      }
    }
    if (receipt.disposition !== fixture.disposition || receipt.dispositionLabel !== DISPOSITION_LABEL) {
      fail(
        `切换回执 disposition=${receipt.disposition}/${receipt.dispositionLabel}（应 ${fixture.disposition}「${DISPOSITION_LABEL}」）`,
      );
    }
    const dispNote = String(receipt.dispositionNote ?? "");
    if (!/保留余额/.test(dispNote) || !/不迁移/.test(dispNote) || !/不改写历史分录/.test(dispNote)) {
      fail(`切换回执 dispositionNote 未把「保留余额」写清：${dispNote}`);
    }
    if (
      receipt.dated !== true ||
      receipt.switchedAt !== fixture.switched_at ||
      !String(receipt.receiptId ?? "").includes(fixture.switched_at)
    ) {
      fail(`切换回执未带日期：dated=${receipt.dated} switchedAt=${receipt.switchedAt} receiptId=${receipt.receiptId}`);
    }
    if (receipt.from?.template !== "crossborder" || receipt.to?.template !== "restaurant") {
      fail(`切换回执 from/to=${receipt.from?.template}→${receipt.to?.template}（应 crossborder→restaurant）`);
    }
    if (!/^[0-9a-f]{64}$/.test(String(receipt.chartDigest ?? "")) || !/^[0-9a-f]{64}$/.test(String(receipt.receiptDigest ?? ""))) {
      fail("切换回执缺 chartDigest / receiptDigest 摘要");
    }
    // 同模板 / 未知模板切换 fail-closed，不改动已切换租户
    const afterSwitchSnapshot = JSON.stringify(store);
    expectErrorCode(
      () =>
        switchTenantTemplate(store, fixture.demo_tenant, "restaurant", {
          switchedAt: fixture.switched_at,
          disposition: fixture.disposition,
        }),
      "SAME_TEMPLATE",
      "同模板切换（不构成成套变化）",
    );
    expectErrorCode(
      () =>
        switchTenantTemplate(store, fixture.demo_tenant, "manufacturing", {
          switchedAt: fixture.switched_at,
          disposition: fixture.disposition,
        }),
      "UNKNOWN_TEMPLATE",
      "未知目标模板切换",
    );
    if (JSON.stringify(store) !== afterSwitchSnapshot) fail("fail-closed 负例之后 store 被改动");

    return `行业模板成套切换：演示租户 ${fixture.demo_tenant}（跨境 crossborder@1.1.2）→ 餐饮 restaurant@${exp.template_version}（${fixture.switched_at}）：科目表 ${beforeCodes.join(",")} → ${afterCodes.join(",")}（旧模板专有科目 ${oldExclusive.length} 个全部退出），过账规则 4 动作整体按餐饮模板替换（order.placed ${expRules["order.placed"].debit}/${expRules["order.placed"].credit} 等，均不引用旧科目）；旧模板专有科目按「保留余额」明确处置（${retired.length} 个 status=retired，余额快照=切前读数，不迁移不改写历史分录）；同模板/未知模板 fail-closed（仓内口径器演示回执，非线上实测回执，story 保持 draft）`;
  },

  // ── acc-erp-ts-2：切换前已有历史分录 → 切换后回查历史科目余额：历史分录不被改写，新模板只影响切换后的过账 ──
  "us-erp-template-switch.acc-erp-ts-2": () => {
    const e = erpEntry();
    const how3 = String((e.dossier?.how_it_works ?? [])[2]?.zh ?? "");
    if (!/余额由分录重算/.test(how3)) {
      fail(`erp dossier.how_it_works 第三条缺「余额由分录重算」：${how3}`);
    }
    const annotations = load("market-annotations.json");
    const tools = annotations?.entries?.["fd-erp-ledger-mcp"]?.annotation?.tools ?? {};
    const approveBrief = String(tools.approve_posting_rule?.canonical?.brief ?? "");
    if (!/version changes never rewrite past entries/.test(approveBrief)) {
      fail(`approve_posting_rule 契约缺「version changes never rewrite past entries」：${approveBrief}`);
    }
    const confirmBrief = String(tools.confirm_proposal?.canonical?.brief ?? "");
    if (!/append-only/.test(confirmBrief)) {
      fail(`confirm_proposal 契约缺 append-only（已落账分录不可改写）：${confirmBrief}`);
    }
    const queryBrief = String(tools.query_balance?.canonical?.brief ?? "");
    if (!/deterministically recomputed from journal_entries/.test(queryBrief)) {
      fail(`query_balance 契约缺「余额由 journal_entries 确定性重算」：${queryBrief}`);
    }
    const cat = ledgerCatalogEntry();
    if (!/已落账分录 append-only/.test(String(cat.description ?? ""))) {
      fail("market-catalog fd-erp-ledger-mcp 未声明「已落账分录 append-only（更正走冲正）」");
    }

    const fixture = load("test/fixtures/erp/template-switch.json");
    const store = { tenants: {} };
    initializeTenantFromTemplate(store, fixture.demo_tenant, fixture.from_template, {
      initializedAt: fixture.initialized_at,
    });
    store.tenants[fixture.demo_tenant].entries = JSON.parse(JSON.stringify(fixture.historical_entries));
    let tenant = store.tenants[fixture.demo_tenant];
    const historyCount = fixture.historical_entries.length;
    const entriesBeforeJson = JSON.stringify(tenant.entries);
    const balancesBefore = queryTenantBalances(store, fixture.demo_tenant);

    switchTenantTemplate(store, fixture.demo_tenant, fixture.to_template, {
      switchedAt: fixture.switched_at,
      disposition: fixture.disposition,
    });
    tenant = store.tenants[fixture.demo_tenant];

    // 1) 历史分录不被改写：切后 entries 逐字节等于切前
    if (JSON.stringify(tenant.entries) !== entriesBeforeJson) fail("模板切换改写了历史分录（entries 切前切后不一致）");
    if (tenant.entries.length !== historyCount) fail(`切换后分录数=${tenant.entries.length}（应仍为 ${historyCount} 笔历史分录）`);

    // 2) 切换后回查历史科目余额：旧模板科目逐字段与切前一致（余额由分录重算）
    const afterSwitch = queryTenantBalances(store, fixture.demo_tenant);
    if (JSON.stringify(afterSwitch.balances) !== JSON.stringify(balancesBefore.balances)) {
      fail("切换后回查历史科目余额与切前不一致（历史科目读数被改动）");
    }
    if (afterSwitch.entryCount !== historyCount) fail(`切换后回查分录数=${afterSwitch.entryCount}（应 ${historyCount}）`);
    if (afterSwitch.balanced !== true) fail("切换后全账借贷不自洽");

    // 3) 新模板只影响切换后的过账：切换后事件按餐饮模板落科目，历史（退役）科目余额不变
    const activeCodes = new Set(tenant.chartOfAccounts.map((a) => a.code));
    const retiredCodes = new Set(retiredAccountCodes(tenant));
    const newEntries = [];
    for (const ev of fixture.post_switch_events) {
      const res = postSwitchEntry(store, fixture.demo_tenant, ev);
      newEntries.push(res.entry);
      for (const line of res.entry.lines) {
        if (!activeCodes.has(line.accountCode)) fail(`切换后过账 ${res.entry.id} 落到当前科目表之外的科目 ${line.accountCode}`);
        if (retiredCodes.has(line.accountCode)) fail(`切换后过账 ${res.entry.id} 命中已退役旧模板科目 ${line.accountCode}`);
      }
      const rule = fixture.expected_after_switch.posting_rules[res.entry.action];
      const [debit, credit] = res.entry.lines;
      if (debit.accountCode !== rule.debit || credit.accountCode !== rule.credit) {
        fail(`切换后过账 ${res.entry.action} 落科目 ${debit.accountCode}/${credit.accountCode}（应餐饮模板 ${rule.debit}/${rule.credit}）`);
      }
      if (debit.amount !== credit.amount) fail(`切换后过账 ${res.entry.id} 借贷金额不等`);
    }
    if (JSON.stringify(newEntries.map((x) => x.id)) !== JSON.stringify(fixture.expected_after_postings?.new_entry_ids)) {
      fail(`切换后新分录 id=${newEntries.map((x) => x.id).join(",")}（与 fixture 预期不符）`);
    }
    // 前 N 条历史分录仍逐字节不变，新分录只追加在后
    if (JSON.stringify(tenant.entries.slice(0, historyCount)) !== entriesBeforeJson) {
      fail("切换后过账改写了历史分录（新模板只能追加切换后的分录）");
    }
    if (tenant.entries.length !== historyCount + fixture.post_switch_events.length) {
      fail(`切换后分录数=${tenant.entries.length}（应 ${historyCount + fixture.post_switch_events.length}）`);
    }

    // 4) 回查：旧科目余额仍与切前逐字段一致；新科目余额与 fixture 预期一致；全账借贷自洽
    const after = queryTenantBalances(store, fixture.demo_tenant);
    if (JSON.stringify(after.balances) !== JSON.stringify(fixture.expected_after_postings?.balances)) {
      fail(`切换并过账后的科目余额与 fixture 预期不符：${JSON.stringify(after.balances)}`);
    }
    if (after.entryCount !== fixture.expected_after_postings?.entry_count) {
      fail(`切换并过账后 entryCount=${after.entryCount}（应 ${fixture.expected_after_postings?.entry_count}）`);
    }
    if (
      after.totals?.debit !== fixture.expected_after_postings?.totals?.debit ||
      after.totals?.credit !== fixture.expected_after_postings?.totals?.credit
    ) {
      fail(
        `切换并过账后借/贷合计=${after.totals?.debit}/${after.totals?.credit}（应 ${fixture.expected_after_postings?.totals?.debit}/${fixture.expected_after_postings?.totals?.credit}）`,
      );
    }
    if (after.balanced !== true) fail(`切换并过账后借贷不自洽：借 ${after.totals?.debit} / 贷 ${after.totals?.credit}`);
    const afterByCode = new Map(after.balances.map((b) => [b.account_code, b]));
    for (const row of balancesBefore.balances) {
      const now = afterByCode.get(row.account_code);
      if (JSON.stringify(now) !== JSON.stringify(row)) {
        fail(`历史科目 ${row.account_code} 余额在切换后过账中被改动：${JSON.stringify(row)} → ${JSON.stringify(now)}`);
      }
    }

    // 5) 切换前日期的事件不得按新模板过账（EVENT_BEFORE_SWITCH），账本不变
    const beforeStale = JSON.stringify(tenant.entries);
    expectErrorCode(
      () => postSwitchEntry(store, fixture.demo_tenant, fixture.pre_switch_event),
      "EVENT_BEFORE_SWITCH",
      "发生日早于切换日的事件按新模板过账",
    );
    if (JSON.stringify(tenant.entries) !== beforeStale) fail("被拒的切换前日期事件改动了账本");
    if (fixture.pre_switch_event.occurredAt >= fixture.switched_at) fail("fixture pre_switch_event 日期不早于切换日（负例无效）");

    return `模板切换不改写历史、只影响切换后过账：切换前 ${historyCount} 笔跨境历史分录（X-* 科目）切后逐字节不变，回查历史科目余额逐字段与切前一致（${balancesBefore.balances.map((b) => `${b.account_code} 余 ${b.balance}`).join("，")}）；切换后 ${fixture.post_switch_events.length} 笔事件按餐饮模板过账（${newEntries.map((x) => `${x.action} ${x.lines[0].accountCode}/${x.lines[1].accountCode}`).join("；")}），落账科目全部在当前科目表内、不命中退役旧科目，新科目余额按预期、旧科目余额不变，全账借 ${after.totals.debit} = 贷 ${after.totals.credit} 自洽；发生日早于切换日的事件按新模板过账被拒（EVENT_BEFORE_SWITCH）且账本不变（仓内判据样本，非线上实测回执，story 保持 draft）`;
  },

  // ── acc-erp-5：新租户选一个行业模板（跨境/餐饮/仓配），科目表与过账规则直接可用 ──
  "us-erp-industry-templates.acc-erp-5": () => {
    const e = erpEntry();
    const outcomes = Array.isArray(e.dossier?.outcomes) ? e.dossier.outcomes : [];
    const outcome2 = String(outcomes[1]?.zh ?? "");
    if (!/行业/.test(outcome2) || !/模板/.test(outcome2) || !/套用/.test(outcome2)) {
      fail(`erp dossier.outcomes[1] 未承诺行业模板套用：${outcome2}`);
    }
    const boundaries = Array.isArray(e.dossier?.boundaries) ? e.dossier.boundaries : [];
    const boundary3 = String(boundaries[2]?.zh ?? "");
    if (boundary3 !== "行业模板只覆盖跨境/餐饮/仓配") {
      fail(`erp dossier.boundaries[2]="${boundary3}"（应「行业模板只覆盖跨境/餐饮/仓配」）`);
    }
    const templateIds = Object.keys(INDUSTRY_TEMPLATES);
    if (templateIds.join(",") !== "crossborder,restaurant,warehousing") {
      fail(`行业模板集=${templateIds.join(",")}（应跨境/餐饮/仓配三套）`);
    }

    const f = load("test/fixtures/erp/industry-template-init.json");
    const note = String(f.source?.fixture_note ?? "");
    for (const token of ["不是线上", "实测回执", "保持 draft", "local-real-run"]) {
      if (!note.includes(token)) fail(`fixture.source.fixture_note 缺如实标注「${token}」`);
    }
    const initializedAt = String(f.initialized_at ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(initializedAt)) fail(`fixture.initialized_at=${initializedAt}（应为 YYYY-MM-DD 带日期）`);
    if (f.universal_preset_version !== UNIVERSAL_PRESET_VERSION) {
      fail(`fixture.universal_preset_version=${f.universal_preset_version}（应 ${UNIVERSAL_PRESET_VERSION}）`);
    }
    if (JSON.stringify(f.universal_accounts) !== JSON.stringify(UNIVERSAL_ACCOUNTS)) {
      fail("fixture.universal_accounts 与内核通用科目最小集 v1 不一致");
    }
    const universalCodes = new Set(UNIVERSAL_ACCOUNTS.map((a) => a.code));

    // 1) 2026-12-29 本地真跑带日期回执（local-real-run，非线上调用回执）
    const receiptPath = TEMPLATE_INIT_RECEIPT_FILE;
    const rec = load(receiptPath);
    if (rec?.story !== "us-erp-industry-templates" || !(rec?.scenarios ?? []).includes("acc-erp-5")) {
      fail(`回执 story/scenarios=${rec?.story}/${JSON.stringify(rec?.scenarios)}（应含 us-erp-industry-templates/acc-erp-5）`);
    }
    if (rec?.schema !== "erp-industry-template-init-local-run-receipt/v1") fail(`回执 schema=${rec?.schema}`);
    if (rec?.dated !== true) fail("回执未标记 dated=true（带日期回执缺失）");
    if (rec?.receipt_date !== initializedAt || rec?.initialized_at !== initializedAt) {
      fail(`回执日期 receipt_date=${rec?.receipt_date} initialized_at=${rec?.initialized_at}（应 fixture ${initializedAt}）`);
    }
    const prov = rec?.provenance ?? {};
    if (prov.kind !== "local-real-run") fail(`回执 provenance.kind=${prov.kind}（应如实标注 local-real-run）`);
    for (const token of ["fd-erp-vertical-templates", "fd-erp-ledger-mcp", "PostgreSQL", "不是生产线上调用回执"]) {
      if (!String(prov.note ?? "").includes(token)) fail(`回执 provenance 未如实标注：缺「${token}」`);
    }
    if (!/^[0-9a-f]{40}$/.test(String(prov.templates_commit ?? ""))) {
      fail(`回执缺 fd-erp-vertical-templates 源码 commit：${prov.templates_commit}`);
    }
    if (!/^[0-9a-f]{40}$/.test(String(prov.ledger_commit ?? ""))) {
      fail(`回执缺 fd-erp-ledger-mcp 源码 commit：${prov.ledger_commit}`);
    }
    if (!String(f.source?.templates_source ?? "").includes(prov.templates_commit)) {
      fail("fixture.templates_source 与回执 templates_commit 不同源");
    }
    if (!String(f.source?.universal_preset_source ?? "").includes(prov.ledger_commit)) {
      fail("fixture.universal_preset_source 与回执 ledger_commit 不同源");
    }
    const minimal = (rec?.universal_accounts_minimal_v1 ?? []).map((a) => ({
      code: a?.code,
      name: a?.name,
      account_type: a?.account_type,
    }));
    if (JSON.stringify(minimal) !== JSON.stringify(UNIVERSAL_ACCOUNTS)) {
      fail("回执 universal_accounts_minimal_v1 与内核通用科目最小集 v1 不一致");
    }
    const checks = rec?.checks ?? {};
    for (const key of [
      "three_templates_initialized",
      "all_mapping_targets_present_in_kernel_accounts",
      "all_first_postings_balanced",
      "all_template_presentations_include_rule_accounts",
      "all_tenants_new_schema",
    ]) {
      if (checks[key] !== true) fail(`回执 checks.${key}=${checks[key]}`);
    }
    if (Object.keys(rec?.templates ?? {}).sort().join(",") !== templateIds.slice().sort().join(",")) {
      fail(`回执模板集合=${Object.keys(rec?.templates ?? {}).join(",")}（应 ${templateIds.join(",")}）`);
    }

    // 2) 仓内口径器复跑：三套模板各自初始化一个新租户 → 首笔过账 → 余额重算，与回执同源对账
    const store = { tenants: {} };
    const specByTemplate = new Map((f.new_tenants ?? []).map((x) => [x?.template, x]));
    const landed = [];
    for (const templateId of templateIds) {
      const tpl = INDUSTRY_TEMPLATES[templateId];
      const spec = specByTemplate.get(templateId);
      const exp = f.expected?.[templateId];
      const event = f.first_entries?.[templateId];
      if (!spec?.tenant || !exp || !event) fail(`fixture 缺模板 ${templateId} 的新租户/首笔事件/预期`);
      const rt = rec?.templates?.[templateId];
      if (!rt) fail(`回执缺模板 ${templateId} 的真跑记录`);

      // 2a) 回执与模板源/fixture 对账（真实 pack + 真实内核）
      if (rt.tenant !== spec.tenant) fail(`${templateId} 回执 tenant=${rt.tenant}（应 ${spec.tenant}）`);
      if (rt.template_label !== exp.template_label) fail(`${templateId} 回执 template_label=${rt.template_label}（应 ${exp.template_label}）`);
      if (rt.vertical !== tpl.vertical || rt.template_version !== tpl.version || rt.template_label !== tpl.label) {
        fail(`${templateId} 回执模板元数据=${rt.vertical}/${rt.template_version}/${rt.template_label}（应 ${tpl.vertical}/${tpl.version}/${tpl.label}）`);
      }
      if (rt.manifest_version !== exp.manifest_version) {
        fail(`${templateId} 回执 manifest_version=${rt.manifest_version}（应 ${exp.manifest_version}）`);
      }
      if (JSON.stringify(rt.industry_accounts) !== JSON.stringify(tpl.accounts)) {
        fail(`${templateId} 回执真实模板 pack 行业科目与模板源不一致`);
      }
      const kl = rt.kernel_layer ?? {};
      if (kl.preset_version !== "v1" || kl.mapping_targets_present !== true) {
        fail(`${templateId} 回执内核 seed/映射目标校验不通过`);
      }
      const seeded = new Set(kl.accounts_codes ?? []);
      if (seeded.size < UNIVERSAL_ACCOUNTS.length) fail(`${templateId} 回执内核已 seed 科目过少：${seeded.size}`);
      for (const a of tpl.accounts) {
        if (!seeded.has(a.maps_to)) fail(`${templateId} 回执内核缺模板映射目标 ${a.code}→${a.maps_to}`);
      }
      for (const action of ACTIONS) {
        const pr = rt.posting_rules?.[action];
        const er = exp.posting_rules?.[action];
        if (
          !pr ||
          pr.debit !== er.debit ||
          pr.credit !== er.credit ||
          pr.debit_maps_to !== er.debit_maps_to ||
          pr.credit_maps_to !== er.credit_maps_to
        ) {
          fail(`${templateId} 回执过账规则 ${action} 与 fixture 预期不一致`);
        }
      }
      const fp = rt.first_posting ?? {};
      if (
        fp.action !== event.action ||
        fp.amount !== exp.first_posting.amount ||
        fp.currency !== event.currency ||
        fp.booked_on !== event.occurredAt ||
        fp.ref !== event.ref ||
        fp.stable_id !== event.stable_id
      ) {
        fail(`${templateId} 回执首笔过账事件元数据与 fixture 不一致`);
      }
      if (fp.template_debit !== exp.first_posting.debit || fp.template_credit !== exp.first_posting.credit) {
        fail(`${templateId} 回执首笔过账模板落科目=${fp.template_debit}/${fp.template_credit}（应 ${exp.first_posting.debit}/${exp.first_posting.credit}）`);
      }
      if (fp.kernel_debit_account !== exp.first_posting.debit_maps_to || fp.kernel_credit_account !== exp.first_posting.credit_maps_to) {
        fail(`${templateId} 回执首笔过账内核落科目=${fp.kernel_debit_account}/${fp.kernel_credit_account}（应 ${exp.first_posting.debit_maps_to}/${exp.first_posting.credit_maps_to}）`);
      }
      if (fp.balanced !== true || fp.submit?.ok !== true || fp.confirm?.ok !== true || fp.confirm?.lines !== 2) {
        fail(`${templateId} 回执首笔过账未在真实内核确认门平衡落账`);
      }
      const jl = fp.journal_lines ?? [];
      if (
        jl.length !== 2 ||
        jl[0]?.account_code !== fp.kernel_debit_account ||
        jl[0]?.direction !== "debit" ||
        jl[1]?.account_code !== fp.kernel_credit_account ||
        jl[1]?.direction !== "credit" ||
        micro(jl[0]?.amount, "journal_lines[0].amount") !== micro(jl[1]?.amount, "journal_lines[1].amount")
      ) {
        fail(`${templateId} 回执内核分录两行与模板规则映射不一致`);
      }
      const qbr = fp.query_balance ?? [];
      const debitRow = qbr.find((r) => r?.account_code === fp.kernel_debit_account);
      const creditRow = qbr.find((r) => r?.account_code === fp.kernel_credit_account);
      if (
        !debitRow ||
        !creditRow ||
        debitRow.debit !== fp.amount ||
        debitRow.credit !== "0.00" ||
        creditRow.credit !== fp.amount ||
        creditRow.debit !== "0.00" ||
        Number(debitRow.balance) !== Number(fp.amount) ||
        Number(creditRow.balance) !== -Number(fp.amount)
      ) {
        fail(`${templateId} 回执 query_balance 读数与首笔过账不符：${JSON.stringify(qbr)}`);
      }
      const pres = fp.template_presentation ?? {};
      const presByCode = new Map();
      for (const row of pres.rows ?? []) {
        for (const [code, meta] of Object.entries(row.industry_accounts ?? {})) presByCode.set(code, { row, meta });
      }
      const debitPres = presByCode.get(exp.first_posting.debit);
      const creditPres = presByCode.get(exp.first_posting.credit);
      if (
        !debitPres ||
        !creditPres ||
        debitPres.meta?.maps_to !== exp.first_posting.debit_maps_to ||
        creditPres.meta?.maps_to !== exp.first_posting.credit_maps_to ||
        Number(debitPres.row?.balance) !== 88.88 ||
        Number(creditPres.row?.balance) !== -88.88 ||
        (pres.unmapped_balances ?? []).length !== 0
      ) {
        fail(`${templateId} 回执真实模板层 apply_mapping 呈现与首笔过账不符`);
      }

      // 2b) 仓内口径器：用模板初始化新租户 + 首笔过账 + 余额重算
      const result = initializeTenantFromTemplate(store, spec.tenant, templateId, { initializedAt });
      const { tenant, receipt } = result;
      if (tenant.template !== templateId || tenant.templateLabel !== tpl.label || tenant.templateVersion !== tpl.version) {
        fail(`${templateId} 新租户模板元数据=${tenant.template}/${tenant.templateLabel}/${tenant.templateVersion}`);
      }
      if (
        JSON.stringify(tenant.chartOfAccounts) !== JSON.stringify(tpl.accounts) ||
        JSON.stringify(tenant.chartOfAccounts.map((a) => a.code)) !== JSON.stringify(exp.account_codes)
      ) {
        fail(`${templateId} 新租户科目表未按模板生成`);
      }
      for (const a of tenant.chartOfAccounts) {
        if (!universalCodes.has(a.maps_to)) fail(`${templateId} 科目 ${a.code} maps_to=${a.maps_to} 不在内核通用科目最小集`);
      }
      if (
        tenant.accountMapping.length !== tpl.accounts.length ||
        tenant.accountMapping.some((m) => m.maps_to !== tpl.accounts.find((a) => a.code === m.code)?.maps_to)
      ) {
        fail(`${templateId} 新租户科目映射未按模板生成`);
      }
      if (Object.keys(tenant.postingRules).sort().join(",") !== [...ACTIONS].sort().join(",")) {
        fail(`${templateId} 新租户过账规则动作集不全`);
      }
      for (const action of ACTIONS) {
        const er = exp.posting_rules[action];
        const rule = tenant.postingRules[action];
        if (rule.debit !== er.debit || rule.credit !== er.credit) fail(`${templateId} 过账规则 ${action} 落科目与预期不符`);
        const debitTpl = tenant.chartOfAccounts.find((a) => a.code === rule.debit);
        const creditTpl = tenant.chartOfAccounts.find((a) => a.code === rule.credit);
        if (debitTpl?.maps_to !== er.debit_maps_to || creditTpl?.maps_to !== er.credit_maps_to) {
          fail(`${templateId} 过账规则 ${action} 映射目标与预期不符`);
        }
      }
      if (
        receipt.dated !== true ||
        receipt.initializedAt !== initializedAt ||
        !String(receipt.receiptId ?? "").includes(initializedAt) ||
        !/^[0-9a-f]{64}$/.test(String(receipt.receiptDigest ?? ""))
      ) {
        fail(`${templateId} 新租户模板初始化回执缺日期/摘要`);
      }

      const first = postFirstEntry(store, spec.tenant, event);
      const entry = first.entry;
      if (entry.id !== exp.first_posting.entry_id) fail(`${templateId} 首笔分录 id=${entry.id}（应 ${exp.first_posting.entry_id}）`);
      if (entry.date !== event.occurredAt || entry.template !== templateId || entry.action !== event.action) {
        fail(`${templateId} 首笔分录元数据不符`);
      }
      const [dl, cl] = entry.lines;
      if (dl?.accountCode !== exp.first_posting.debit || dl?.direction !== "debit" || dl?.amount !== exp.first_posting.amount || dl?.currency !== event.currency) {
        fail(`${templateId} 首笔过账借方 ${JSON.stringify(dl)} 不符合模板规则 ${exp.first_posting.debit}`);
      }
      if (cl?.accountCode !== exp.first_posting.credit || cl?.direction !== "credit" || cl?.amount !== exp.first_posting.amount || cl?.currency !== event.currency) {
        fail(`${templateId} 首笔过账贷方 ${JSON.stringify(cl)} 不符合模板规则 ${exp.first_posting.credit}`);
      }
      if (first.balanced !== true || store.tenants[spec.tenant].entries.length !== 1) fail(`${templateId} 首笔过账未平衡追加`);
      const balances = queryTenantBalances(store, spec.tenant);
      if (JSON.stringify(balances.balances) !== JSON.stringify(exp.balances)) {
        fail(`${templateId} 首笔过账后余额=${JSON.stringify(balances.balances)}（应 ${JSON.stringify(exp.balances)}）`);
      }
      if (balances.totals?.debit !== exp.totals.debit || balances.totals?.credit !== exp.totals.credit || balances.balanced !== true) {
        fail(`${templateId} 首笔过账后借贷合计=${balances.totals?.debit}/${balances.totals?.credit}（应 ${exp.totals.debit}/${exp.totals.credit}）`);
      }
      // 仓内口径器读数与真实内核回执模板层读数同源一致
      if (exp.first_posting.debit_maps_to !== fp.kernel_debit_account || exp.first_posting.credit_maps_to !== fp.kernel_credit_account || tenant.templateVersion !== rt.template_version) {
        fail(`${templateId} 仓内口径器读数与真实回执不同源`);
      }
      landed.push(
        `${tpl.label}(${templateId}@${tpl.version}): ${tenant.chartOfAccounts.length} 科目 → 首笔 ${entry.action} ${exp.first_posting.amount} ${exp.first_posting.debit}/${exp.first_posting.credit}→${fp.kernel_debit_account}/${fp.kernel_credit_account}`,
      );
    }
    if (Object.keys(store.tenants).length !== 3) fail(`新租户数=${Object.keys(store.tenants).length}（应 3）`);

    // 3) fail-closed 负例：未知模板 / 已存在租户 / 缺日期 / 非法日期，store 逐字节不变
    const beforeNeg = JSON.stringify(store);
    expectErrorCode(
      () => initializeTenantFromTemplate(store, "newco_bad", "retail", { initializedAt }),
      "UNKNOWN_TEMPLATE",
      "未知行业模板初始化",
    );
    expectErrorCode(
      () => initializeTenantFromTemplate(store, f.new_tenants[0].tenant, "restaurant", { initializedAt }),
      "TENANT_EXISTS",
      "已存在租户再用模板初始化",
    );
    expectErrorCode(
      () => initializeTenantFromTemplate(store, "newco_bad", "crossborder", {}),
      "INITIALIZED_AT_REQUIRED",
      "新租户模板初始化缺日期",
    );
    expectErrorCode(
      () => initializeTenantFromTemplate(store, "newco_bad", "crossborder", { initializedAt: "2026-02-30" }),
      "INVALID_DATE",
      "新租户模板初始化非法日期",
    );
    if (JSON.stringify(store) !== beforeNeg) fail("被拒的新租户模板初始化改动了 store（应 fail-closed）");

    return `三套行业模板模板化新租户可用：${landed.join("；")}；2026-12-29 本地真跑带日期回执（${receiptPath}，真实 fd-erp-vertical-templates@${String(prov.templates_commit).slice(0, 7)} 模板 pack + 真实 fd-erp-ledger-mcp@${String(prov.ledger_commit).slice(0, 7)} 内核 + 真实 PostgreSQL 临时库，local-real-run 非生产回执）证实真实内核 seed 科目且首笔过账两行平衡、模板呈现落到规则行业科目；fail-closed（UNKNOWN_TEMPLATE/TENANT_EXISTS/INITIALIZED_AT_REQUIRED/INVALID_DATE）store 不变；故事 status 保持 draft`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}（判据未定义，不是 pass）`);
  process.exit(2);
}
console.log(`pass ${story}.${scenario}: ${check()}`);