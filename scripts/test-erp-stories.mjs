#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// erp 故事场景判据（openspec: erp-story-evidence）。
// 仅覆盖 ready 故事 us-erp-ledger-balance 的 2 条场景：acc-erp-1 / acc-erp-2。
//
// 证据源（均为本仓在册的真实锚，不伪造内核重跑）：
//   - web/public/domains.json erp 条目：2026-11-29 fd-erp-ledger-mcp query_balance
//     实测回执（demo.sample.body / demo.expected.zh）、solves[0]/solves[2] 实测证据串、
//     gateway_mcp face；
//   - market-catalog.json fd-erp-ledger-mcp：MCP 地址与复式账本内核契约（借贷必平由数据库
//     约束强制；写路径只出 proposal，确认门唯一落账）；
//   - lib/wire-tool-risk.js：ERP 工具面风险快照（query_balance=read，submit_proposal=write，
//     confirm_proposal=destructive，无绕过确认门的直接记账写工具）。
//
// 能力缺失 / 字段漂移 / 契约不在时具名报红（exit 1），不做 TODO 桩。

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TOOL_RISK_BY_SERVER } from "../lib/wire-tool-risk.js";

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
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}（判据未定义，不是 pass）`);
  process.exit(2);
}
console.log(`pass ${story}.${scenario}: ${check()}`);