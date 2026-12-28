#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// erp 故事场景判据（openspec: erp-story-evidence / erp-three-way-match-evidence /
// erp-balance-drilldown-evidence / erp-credit-exposure-evidence /
// erp-demo-tenant-replay-evidence / erp-invoicing-out-of-scope-evidence /
// erp-no-funds-negative-evidence）。
// 覆盖 us-erp-ledger-balance（acc-erp-1 / acc-erp-2）、
// us-erp-three-way-match（acc-erp-3 / acc-erp-4）、
// us-erp-balance-drilldown（acc-erp-10 / acc-erp-11）、
// us-erp-credit-exposure（acc-erp-8 / acc-erp-9）、
// us-erp-demo-tenant-replay（acc-erp-rp-1 / acc-erp-rp-2）、
// us-erp-invoicing-out-of-scope（acc-erp-inv-1 / acc-erp-inv-2）与
// us-erp-no-funds-negative（acc-erp-nf-1 / acc-erp-nf-2）。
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
//     余额快照对照与工具面口径器（非账本内核/支付通道替代；未知形状 fail-closed）。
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
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}（判据未定义，不是 pass）`);
  process.exit(2);
}
console.log(`pass ${story}.${scenario}: ${check()}`);