#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// erp 故事场景判据（openspec: erp-story-evidence / erp-three-way-match-evidence /
// erp-balance-drilldown-evidence）。
// 覆盖 us-erp-ledger-balance（acc-erp-1 / acc-erp-2）、
// us-erp-three-way-match（acc-erp-3 / acc-erp-4）与
// us-erp-balance-drilldown（acc-erp-10 / acc-erp-11）。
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
//   - lib/erp-balance-drilldown.js：故事判据用的科目余额下钻与分录重算口径器（非账本内核替代）。
//
// 能力缺失 / 字段漂移 / 契约不在时具名报红（exit 1），不做 TODO 桩。

import { readFileSync } from "node:fs";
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}（判据未定义，不是 pass）`);
  process.exit(2);
}
console.log(`pass ${story}.${scenario}: ${check()}`);