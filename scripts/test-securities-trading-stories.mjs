#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// securities-trading 故事场景判据（us-sec-account-summary / us-sec-deterministic-replay /
// us-sec-fill-receipt / us-sec-market-order / us-sec-limit-order / us-sec-quant-evidence /
// us-sec-order-history / us-sec-portfolio-breakdown / us-sec-reject-reasons）。
//
// 验收（product-blueprints/securities-trading.yaml）：
//   acc-sec-1 登录路径：演示账户的真实回执（domains.json demo.sample）字段齐全，
//             且登录用户自己的 paper-trading 看板真读 account / positions / fills，
//             返回 account{currency,cash_balance,equity,open_positions}、
//             positions[{symbol,quantity,avg_price}]、last_fill{symbol,side,quantity,price,ts}。
//   acc-sec-2 公开面：access=public、evidence.public_ok、channel_evidence.product 记 200+真实返回；
//             匿名可见的 demo.sample 与登录路径返回同一组字段（不额外承诺）。
//   acc-sec-replay-1 同一输入两次重放同一策略：成交序列逐笔相同（时间/价格/数量全等），
//             乱序写入/REST 两次调用同样一致（调用 lib/securities-replay + REST 路由真实现）。
//   acc-sec-replay-2 重放引用的行情已被清理：明确报数据缺失并列出缺失区间，
//             不产出缺数据的伪完整结果（错误与 409 响应都不带 fills）。
//   acc-sec-fr-1 一次成功的市价单 → 成交回执含 order_id/price/quantity/ts/fee 全机读字段；
//             REST 可按订单 id 读回执，看板 fills 行把 order_id/fee 暴露为顶层机读字段。
//   acc-sec-fr-2 成交回执与账户摘要的持仓/最近成交逐笔对照：数量与价格逐笔一致，
//             手续费计入现金变化（忽略手续费会算错现金，且对账会具名报错）。
//   acc-sec-3 一句话「买入 100 股 600519」下市价单 → 进入撮合返回 FILLED 回执/成交价/fill，
//             持仓按成交数量与均价即时更新（资金/持仓/回执/对账一致）。
//   acc-sec-4 没有实时行情时尝试下单 → 返回 no_quote 且账本不变，
//             只读账户/持仓/成交/回执/对账路径保留。
//   acc-sec-limit-1 模拟账户 + 确定性行情下限价单：返回挂单状态（待成交/部分成交/
//             全部成交/已撤）；未达价不成交且资金保持占用（reserved_cash > 0, 无持仓）。
//   acc-sec-limit-2 待成交限价单改价改量：返回新状态与旧状态对照；撤单后冻结资金释放，
//             账本流水（journal）留下 CANCEL 记录。
//   acc-sec-limit-3 撤单/改单引用不存在的订单号：明确报 ORDER_NOT_FOUND（订单不存在），
//             不静默成功、不改动账户/订单/流水。
//   acc-sec-rj-1 模拟账户 cash_balance 低于买单所需 → 提交市价买单被拒，
//             返回明确原因码 INSUFFICIENT_CASH（余额不足）且账户/成交/订单不变；
//             同一账户小额买单能成交，证明是规则拒单而非系统故障。
//   acc-sec-rj-2 对标的不存在的订单 → 拒绝原因码 SYMBOL_NOT_TRADABLE（标的不可交易），
//             市价/一句话/限价一致，区别于余额不足 INSUFFICIENT_CASH 与数量不合规 INVALID_QUANTITY。
//   acc-sec-5 调用者身份已注入（逐请求委托，body.caller 无效）调 compute_sma →
//             返回带计算证据的指标结果：value/params/warmup 齐全，evidence 六字段含
//             计算步骤（label）与参数（source 内 window=N）；同输入两次逐字段一致，越界数据点名拒绝。
//   acc-sec-6 fd-quant 在册前提下核对工具计数 → 工具清单可读（工具名/参数/evidence 语义）；
//             domains.json 记 52、market-catalog 记「58 commercial tools」两读原样带出、不裁决。
//   acc-sec-oh-1 限价单经历 提交→挂单→撤单：按订单号回查生命周期，各状态带时间戳顺序完整，
//             终态为已撤销（CANCELLED 已撤），原始记录来自限价单账本流水 journal。
//   acc-sec-oh-2 时间范围跨多日回查：按订单聚合分页取回，总量 total 可见，跨页订单 id 不重复；
//             跨日订单仍返回完整生命周期（含范围外的提交事件）。
//   acc-sec-bd-1 模拟账户有跨标的、跨策略成交 → 请求持仓拆解 → 返回按标的/策略两轴分组的
//             持仓市值与盈亏，两轴各组之和 = 账户总额（对账自洽，reconcile 复算并拒绝篡改）。
//   acc-sec-bd-2 拆解中的任一格 → 展开其计算证据 → 展示该格的成交明细（逐笔成本/已实现）
//             与取价口径（marks/provider/最近成交价），并给出分步算式可复核。
//   acc-sec-ri-1 演示账户已有交易流水 → 连续执行两次重置 → 两次都成功，最终账户摘要
//             等于初始值（期初持仓不叠加），无重复初始化痕迹。
//   acc-sec-ri-2 非演示账户请求重置 → 403 RESET_NOT_ALLOWED 被拒绝，账户/成交/回执无变化。
//   acc-sec-7 演示账户已有持仓与成交（demo.sample 实录同状态）→ POST reset →
//             一键清空持仓与成交、现金/权益回初始值 100000，复位回执可对账，复位后账户可继续演。
//
// 用法：node scripts/test-securities-trading-stories.mjs --story us-sec-account-summary --scenario acc-sec-1
//      node scripts/test-securities-trading-stories.mjs --story us-sec-deterministic-replay --scenario acc-sec-replay-1
//      node scripts/test-securities-trading-stories.mjs --story us-sec-fill-receipt --scenario acc-sec-fr-1
//      node scripts/test-securities-trading-stories.mjs --story us-sec-market-order --scenario acc-sec-3
//      node scripts/test-securities-trading-stories.mjs --story us-sec-limit-order --scenario acc-sec-limit-1
//      node scripts/test-securities-trading-stories.mjs --story us-sec-reject-reasons --scenario acc-sec-rj-1
//      node scripts/test-securities-trading-stories.mjs --story us-sec-quant-evidence --scenario acc-sec-5
//      node scripts/test-securities-trading-stories.mjs --story us-sec-order-history --scenario acc-sec-oh-1
//      node scripts/test-securities-trading-stories.mjs --story us-sec-portfolio-breakdown --scenario acc-sec-bd-1
//      node scripts/test-securities-trading-stories.mjs --story us-sec-reset-idempotent --scenario acc-sec-ri-1
//      node scripts/test-securities-trading-stories.mjs --story us-sec-reset-idempotent --scenario acc-sec-ri-2
//      node scripts/test-securities-trading-stories.mjs --story us-sec-reset-demo --scenario acc-sec-7
//      node scripts/test-securities-trading-stories.mjs --all

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PaperTradingBoardAdapter } from "../lib/board-adapters.js";
import { MarketDataArchive, ReplayDataMissingError, replayStrategy } from "../lib/securities-replay.js";
import { PaperFillLedger, REJECTION_CODES, reconcileAccountReset, reconcileFillReceipts, reconcilePortfolioBreakdown } from "../lib/securities-fill-receipt.js";
import { LimitOrderError, PaperLimitOrderLedger } from "../lib/securities-limit-order.js";
import { registerSecuritiesReplayRoutes } from "../server/routes/securities-replay.js";
import { registerSecuritiesFillReceiptRoutes } from "../server/routes/securities-fill-receipts.js";
import { registerSecuritiesLimitOrderRoutes } from "../server/routes/securities-limit-orders.js";
import { registerSecuritiesOrderHistoryRoutes } from "../server/routes/securities-order-history.js";
import { registerSecuritiesQuantRoutes } from "../server/routes/securities-quant.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOMAINS_FILE = path.join(ROOT, "web/public/domains.json");
const FACET_DOMAINS_FILE = path.join(ROOT, "facet/web/public/domains.json");
const SOLUTION_VIEW_FILE = path.join(ROOT, "web/src/components/domain/DomainSolutionView.tsx");

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-securities-trading-stories.mjs --story <id> --scenario <id> | --all");
  process.exit(0);
}

const fail = (msg) => {
  throw new Error(`fail ${story}.${scenario}: ${msg}`);
};
const assert = (cond, msg) => {
  if (!cond) fail(msg);
};
const approx = (value, expected, digits, label) => {
  const n = Number(value);
  assert(Number.isFinite(n), `${label} is not numeric: ${JSON.stringify(value)}`);
  const tol = 0.5 * 10 ** -digits;
  assert(Math.abs(n - expected) <= tol, `${label}: expected ${expected}, got ${value}`);
};

function loadEntry() {
  const data = JSON.parse(fs.readFileSync(DOMAINS_FILE, "utf8"));
  const entry = (data.domains ?? []).find((d) => d.id === "securities-trading");
  assert(entry, "web/public/domains.json is missing securities-trading");
  return entry;
}

function receiptOf(entry) {
  const sample = entry?.demo?.sample;
  assert(sample, "securities-trading has no demo.sample receipt");
  assert(sample.kind === "json", `demo.sample.kind must be json, got ${sample.kind}`);
  assert(String(sample.title ?? "").includes("真实返回"), "demo.sample title must carry 真实返回");
  const body = JSON.parse(sample.body);
  // The blueprint's recorded real receipt (2026-11-30, paper.finddatatech.cloud · pt-trial).
  assert(body?.account?.currency === "USD", "receipt account.currency must be USD");
  assert(String(body.account.cash_balance) === "69884.1600", `receipt cash_balance drift: ${body.account.cash_balance}`);
  assert(String(body.account.equity) === "100000.0000", `receipt equity drift: ${body.account.equity}`);
  assert(body.account.open_positions === 1, `receipt open_positions drift: ${body.account.open_positions}`);
  assert(Array.isArray(body.positions) && body.positions.length === 1, "receipt must carry one position");
  const pos = body.positions[0];
  assert(pos.symbol === "007355", `receipt position symbol drift: ${pos.symbol}`);
  assert(String(pos.quantity) === "7904", `receipt position quantity drift: ${pos.quantity}`);
  assert(String(pos.avg_price) === "3.81020243", `receipt position avg_price drift: ${pos.avg_price}`);
  const fill = body.last_fill;
  assert(fill.symbol === "007355" && fill.side === "BUY", "receipt last_fill symbol/side drift");
  assert(String(fill.quantity) === "7894", `receipt last_fill quantity drift: ${fill.quantity}`);
  assert(String(fill.price) === "3.81000000", `receipt last_fill price drift: ${fill.price}`);
  assert(fill.ts === "2026-10-26T07:04:06Z", `receipt last_fill ts drift: ${fill.ts}`);
  assert(sample.as_of === "2026-11-30", `receipt as_of drift: ${sample.as_of}`);
  assert(String(sample.source).includes("paper.finddatatech.cloud"), "receipt source must name paper.finddatatech.cloud");
  return { sample, body };
}

// Fixture upstream built from the SAME real receipt body: the board adapter is
// exercised against the published field names/shapes, not invented ones.
function receiptUpstream(body) {
  const account = { id: "pt-trial", name: "演示账户", ...body.account };
  const positions = body.positions.map((p) => ({ ...p }));
  const fills = [{ id: "fill-pt-trial-1", order_id: "ord-1", ...body.last_fill }];
  return {
    "/api/v1/accounts": [account],
    "/api/v1/accounts/pt-trial": account,
    "/api/v1/accounts/pt-trial/positions": positions,
    "/api/v1/accounts/pt-trial/daily-pnl": { account_id: "pt-trial", daily_pnl: "0", gaps: [], as_of: "2026-10-26T07:04:06Z" },
    "/api/v1/accounts/pt-trial/orders": [],
    "/api/v1/accounts/pt-trial/fills": fills,
    "/api/v1/strategy-runs": [],
  };
}

async function accountSummaryAcc1() {
  const entry = loadEntry();
  // status evidence: the demo account is recorded available + verified.
  assert(entry.status?.kind === "available", `status.kind must be available, got ${entry.status?.kind}`);
  assert(entry.status?.last_verified === "2026-11-30", `status.last_verified drift: ${entry.status?.last_verified}`);
  const { body } = receiptOf(entry);

  const upstream = receiptUpstream(body);
  const calls = [];
  const auth_headers = [];
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    calls.push(u.pathname + (u.search || ""));
    auth_headers.push(init?.headers?.Authorization ?? null);
    const value = upstream[u.pathname];
    if (value === undefined) return { ok: false, status: 404, text: async () => "not found" };
    return { ok: true, status: 200, json: async () => value };
  };
  const adapter = new PaperTradingBoardAdapter({
    apiBase: "https://paper.test",
    deps: {
      liveToken: () => "fdt_probe_pt_trial",
      markInvalid: () => { throw new Error("must not mark invalid on 200"); },
      fetch: fetchImpl,
    },
  });
  const out = await adapter.fetchBlocks({ email: "trader@x.io" });
  assert(out.connected === true, "logged-in board must be connected");
  assert(calls.includes("/api/v1/accounts/pt-trial/positions"), "positions endpoint was not read");
  assert(calls.includes("/api/v1/accounts/pt-trial/fills"), "fills endpoint was not read");
  assert(auth_headers.every((h) => h === "Bearer fdt_probe_pt_trial"), "every read must carry the user's own token");
  assert(!JSON.stringify(out).includes("fdt_probe_pt_trial"), "token leaked into board output");

  const byId = Object.fromEntries(out.blocks.map((b) => [b.id, b]));
  const overview = byId.overview?.data ?? {};
  assert(overview.currency === "USD", `overview.currency: ${JSON.stringify(overview.currency)}`);
  approx(overview.cash_balance, 69884.16, 4, "overview.cash_balance");
  approx(overview.equity, 100000, 4, "overview.equity");
  assert(overview.open_positions === 1, `overview.open_positions: ${JSON.stringify(overview.open_positions)}`);

  const pos = byId.positions?.data?.[0];
  assert(pos?.symbol === "007355", `positions[0].symbol: ${JSON.stringify(pos?.symbol)}`);
  approx(pos?.quantity, 7904, 0, "positions[0].quantity");
  approx(pos?.avg_price, 3.81020243, 8, "positions[0].avg_price");

  const fills = byId.fills;
  assert(fills && Array.isArray(fills.data) && fills.data.length === 1, "fills block must carry the receipt's fill");
  const last = fills.last_fill;
  assert(last?.symbol === "007355" && last?.side === "BUY", `last_fill symbol/side: ${JSON.stringify(last)}`);
  approx(last?.quantity, 7894, 0, "last_fill.quantity");
  approx(last?.price, 3.81, 8, "last_fill.price");
  assert(last?.ts === "2026-10-26T07:04:06Z", `last_fill.ts: ${JSON.stringify(last?.ts)}`);
  assert(fills.data[0].ts === last.ts && fills.data[0].symbol === last.symbol, "fills.data[0] must match last_fill");

  return `真实回执字段齐全；看板真读 ${calls.filter((c) => c.includes("pt-trial")).length} 个账户端点，`
    + `overview{currency USD, cash_balance ${overview.cash_balance}, equity ${overview.equity}, open_positions 1}、`
    + `positions[007355 ${pos.quantity} @ ${pos.avg_price}]、last_fill{007355 BUY 7894 @ 3.81 ts ${last.ts}}`;
}

function publicFaceAcc2() {
  const entry = loadEntry();
  const { body } = receiptOf(entry);
  assert(entry.access === "public", `access must be public, got ${entry.access}`);
  assert(entry.evidence?.public_ok === true, "evidence.public_ok must be true");
  assert(Array.isArray(entry.demo?.channels) && entry.demo.channels.includes("product"), "demo.channels must include product");
  assert(entry.demo?.kind === "web", `demo.kind must be web, got ${entry.demo?.kind}`);
  const ev = entry.demo?.channel_evidence?.product;
  assert(ev, "demo.channel_evidence.product missing");
  assert(ev.verified_at === "2026-11-30", `channel evidence verified_at drift: ${ev.verified_at}`);
  assert(/\b200\b/.test(String(ev.evidence)), "channel evidence must record the product 200");
  assert(String(ev.evidence).includes("真实返回"), "channel evidence must record 真实返回 wording");
  // Today's evidence promises exactly this much on the mirror scenario: same
  // account/position/fill field set as the login path, no extra promise.
  const loginKeys = {
    account: Object.keys(body.account).sort().join(","),
    position: Object.keys(body.positions[0]).sort().join(","),
    last_fill: Object.keys(body.last_fill).sort().join(","),
  };
  assert(loginKeys.account === "cash_balance,currency,equity,open_positions", `account keys drift: ${loginKeys.account}`);
  assert(loginKeys.position === "avg_price,quantity,symbol", `position keys drift: ${loginKeys.position}`);
  assert(loginKeys.last_fill === "price,quantity,side,symbol,ts", `last_fill keys drift: ${loginKeys.last_fill}`);
  // Public face renders demo.sample without a login gate (DomainSolutionView)
  // and both copies of the public catalog carry the identical entry.
  const view = fs.readFileSync(SOLUTION_VIEW_FILE, "utf8");
  assert(view.includes("demo.sample ? pretty("), "DomainSolutionView must read demo.sample.body");
  assert(view.includes("{demo.sample ? ("), "DomainSolutionView must render demo.sample publicly");
  const facet = JSON.parse(fs.readFileSync(FACET_DOMAINS_FILE, "utf8"));
  const facetEntry = (facet.domains ?? []).find((d) => d.id === "securities-trading");
  assert(JSON.stringify(facetEntry) === JSON.stringify(entry), "facet and web public catalog entries drifted");
  assert(fs.existsSync(path.join(ROOT, "web/public", String(entry.demo.screens?.[0]?.src ?? "").replace(/^\//, ""))), "public demo screenshot missing");

  return `access=public、public_ok、product 通道 200/真实返回；匿名 demo.sample 与登录路径同字段`
    + `(account/positions/last_fill)，DomainSolutionView 无登录门直接渲染`;
}

// ── us-sec-deterministic-replay 场景 ────────────────────────────────────────
// 确定性 fixture：2026-01-01..2026-01-09 日线，收盘 10/10/10/12/14/10/8/9/12，
// sma_cross(2,3) 产生 BUY@12（01-04）→ SELL@8（01-07）→ BUY@12（01-09）。
const REPLAY_DAY = 86_400_000;
const REPLAY_START = Date.UTC(2026, 0, 1);
const REPLAY_CLOSES = [10, 10, 10, 12, 14, 10, 8, 9, 12];
const replayBars = () => REPLAY_CLOSES.map((close, i) => ({
  ts: REPLAY_START + i * REPLAY_DAY,
  open: String(close),
  high: String(close + 1),
  low: String(close - 1),
  close: String(close),
}));
const REPLAY_REQUEST = {
  strategy: { id: "sma-cross-2-3", type: "sma_cross", params: { fast: 2, slow: 3, quantity: 100 } },
  market: [{ symbol: "600519", timeframe: "1d" }],
  from: "2026-01-01T00:00:00Z",
  to: "2026-01-09T00:00:00Z",
};

function replayRouteHarness(archive) {
  const routes = { get: {}, post: {} };
  const app = {
    get: (p, h) => { routes.get[p] = h; },
    post: (p, h) => { routes.post[p] = h; },
  };
  registerSecuritiesReplayRoutes({ app, securitiesReplayArchive: archive });
  return (method, p, body = {}) => {
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    routes[method][p]({ query: {}, body }, res);
    return { statusCode, body: json };
  };
}

function deterministicReplayAcc1() {
  const archive = new MarketDataArchive();
  const bars = replayBars();
  const ingested = archive.ingest({ symbol: "600519", timeframe: "1d", bars });
  assert(ingested.inserted === bars.length, `expected ${bars.length} bars ingested, got ${ingested.inserted}`);

  const run1 = replayStrategy({ archive, ...REPLAY_REQUEST });
  const run2 = replayStrategy({ archive, ...REPLAY_REQUEST });
  assert(run1.ok === true && run2.ok === true, "两次重放必须都成功");
  assert(run1.fills.length > 0, "策略必须产生成交，空序列不能证明确定性");
  assert(run1.fills.length === run2.fills.length, `two runs produced different fill counts: ${run1.fills.length} vs ${run2.fills.length}`);
  for (let i = 0; i < run1.fills.length; i += 1) {
    const a = run1.fills[i], b = run2.fills[i];
    assert(a.seq === i + 1 && b.seq === i + 1, `fill seq drift at ${i}`);
    assert(a.ts === b.ts, `fill ${i + 1} ts differs: ${a.ts} vs ${b.ts}`);
    assert(a.price === b.price, `fill ${i + 1} price differs: ${a.price} vs ${b.price}`);
    assert(a.quantity === b.quantity, `fill ${i + 1} quantity differs: ${a.quantity} vs ${b.quantity}`);
    assert(a.symbol === b.symbol && a.side === b.side, `fill ${i + 1} symbol/side differs`);
  }
  assert(run1.input_digest === run2.input_digest, "input_digest must match across replays");
  assert(run1.result_digest === run2.result_digest, "result_digest must match across replays");
  assert(JSON.stringify(run1.fills) === JSON.stringify(run2.fills), "fills arrays must be byte-identical");

  // 独立档案、乱序写入同一批行情：结果仍逐笔相同（确定性来自规范化，不是缓存）。
  const shuffledArchive = new MarketDataArchive();
  shuffledArchive.ingest({ symbol: "600519", timeframe: "1d", bars: [...bars].reverse() });
  const run3 = replayStrategy({ archive: shuffledArchive, ...REPLAY_REQUEST });
  assert(JSON.stringify(run3.fills) === JSON.stringify(run1.fills), "shuffled ingest produced different fills");

  // REST 面真实现：两次 POST /api/securities-trading/replay 返回同一成交序列。
  const call = replayRouteHarness(archive);
  call("post", "/api/securities-trading/market-data", { symbol: "600519", timeframe: "1d", bars });
  const http1 = call("post", "/api/securities-trading/replay", REPLAY_REQUEST);
  const http2 = call("post", "/api/securities-trading/replay", REPLAY_REQUEST);
  assert(http1.statusCode === 200 && http2.statusCode === 200, `REST replay failed: ${http1.statusCode}/${http2.statusCode}`);
  assert(http1.body.ok === true && http2.body.ok === true, "REST replay must be ok");
  assert(JSON.stringify(http1.body.fills) === JSON.stringify(http2.body.fills), "two REST replays returned different fills");
  assert(JSON.stringify(http1.body.fills) === JSON.stringify(run1.fills), "REST fills differ from library fills");

  return `两次重放 ${run1.fills.length} 笔成交逐笔全等（时间/价格/数量）：`
    + run1.fills.map((f) => `${f.side} ${f.quantity}@${f.price} ${f.ts}`).join(" / ")
    + `；input_digest/result_digest 相同，乱序写入与 REST 两次调用均一致`;
}

function deterministicReplayAcc2() {
  const archive = new MarketDataArchive();
  archive.ingest({ symbol: "600519", timeframe: "1d", bars: replayBars() });
  // 模拟保留期清档：2026-01-04 之前的 3 根行情已被清理。
  const cleaned = archive.cleanup({ before: "2026-01-04T00:00:00Z" });
  assert(cleaned.removed === 3 && cleaned.remaining === 6, `cleanup removed=${cleaned.removed} remaining=${cleaned.remaining}`);

  let error;
  try {
    replayStrategy({ archive, ...REPLAY_REQUEST });
  } catch (err) {
    error = err;
  }
  assert(error instanceof ReplayDataMissingError, "缺失行情必须抛 ReplayDataMissingError（不能给空/残缺 fills）");
  assert(error.code === "REPLAY_DATA_MISSING", `error.code drift: ${error.code}`);
  assert(String(error.message).includes("数据缺失"), `message must explicitly say 数据缺失: ${error.message}`);
  assert(Array.isArray(error.missing) && error.missing.length === 1, `expected 1 missing interval, got ${error.missing?.length}`);
  const interval = error.missing[0];
  assert(interval.symbol === "600519" && interval.timeframe === "1d", `missing interval symbol/timeframe drift: ${JSON.stringify(interval)}`);
  assert(interval.from === "2026-01-01T00:00:00.000Z" && interval.to === "2026-01-03T00:00:00.000Z",
    `missing interval endpoints drift: ${JSON.stringify(interval)}`);
  assert(interval.missing_bars === 3, `missing_bars drift: ${interval.missing_bars}`);
  assert(String(error.message).includes(interval.from) && String(error.message).includes(interval.to),
    "message must list the missing interval endpoints");
  assert(error.fills === undefined, "missing-data error must not carry any fills");

  // REST 面同形：409 + REPLAY_DATA_MISSING + 缺失区间，响应里不得有 fills/成交字段。
  const call = replayRouteHarness(archive);
  const res = call("post", "/api/securities-trading/replay", REPLAY_REQUEST);
  assert(res.statusCode === 409, `expected HTTP 409 for missing data, got ${res.statusCode}`);
  assert(res.body?.ok === false, "missing-data response must not be ok");
  assert(res.body?.error?.code === "REPLAY_DATA_MISSING", `error.code drift: ${res.body?.error?.code}`);
  assert(JSON.stringify(res.body?.error?.missing) === JSON.stringify(error.missing), "REST missing intervals differ from library error");
  assert(!("fills" in (res.body ?? {})), "missing-data response must not carry fills");
  assert(!/"side"|"quantity"|"price"/.test(JSON.stringify(res.body)), "missing-data response must not smuggle fills");

  return `清理 3 根后重放被拒（REPLAY_DATA_MISSING），缺失区间 `
    + `600519(1d) ${interval.from} ~ ${interval.to}（缺 ${interval.missing_bars} 根）；REST 409 同形且无 fills`;
}

// ── us-sec-fill-receipt 场景 ────────────────────────────────────────────────
function paperRouteHarness(ledger) {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ pattern, handler }); },
    post: (pattern, handler) => { routes.post.push({ pattern, handler }); },
  };
  registerSecuritiesFillReceiptRoutes({ app, securitiesFillLedger: ledger });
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
  return (method, pathname, body = {}) => {
    const hit = match(method, pathname);
    if (!hit) return { statusCode: 404, body: { ok: false, error: { code: "ROUTE_NOT_FOUND" } } };
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    hit.handler({ params: hit.params, query: {}, body }, res);
    return { statusCode, body: json };
  };
}

function boardFetchFrom(upstream) {
  return async (url) => {
    const pathname = new URL(url).pathname;
    const value = upstream[pathname];
    if (value === undefined) return { ok: false, status: 404, text: async () => "not found" };
    return { ok: true, status: 200, json: async () => value };
  };
}

async function fillReceiptAcc1() {
  const ledger = new PaperFillLedger({ accountId: "pt-fr", startingCash: "100000" });
  const receipt = ledger.placeMarketOrder({
    order_id: "ord-fr-1",
    symbol: "600519",
    side: "BUY",
    quantity: 100,
    price: "12.5",
    fee: "5",
    ts: "2026-12-27T01:02:03Z",
  });
  assert(receipt.status === "FILLED", `订单状态必须为 FILLED：${JSON.stringify(receipt.status)}`);
  const expected = {
    order_id: "ord-fr-1",
    price: "12.5",
    quantity: "100",
    ts: "2026-12-27T01:02:03Z",
    fee: "5",
  };
  for (const [field, value] of Object.entries(expected)) {
    assert(typeof receipt[field] === "string" && receipt[field] === value,
      `成交回执 ${field} 必须为机读字符串 ${JSON.stringify(value)}，实际 ${JSON.stringify(receipt[field])}`);
  }
  assert(receipt.notional === "1250", `receipt.notional: ${receipt.notional}`);
  assert(receipt.cash_delta === "-1255", `receipt.cash_delta: ${receipt.cash_delta}`);

  const call = paperRouteHarness(ledger);
  const read = call("get", "/api/securities-trading/paper/orders/ord-fr-1/receipt");
  assert(read.statusCode === 200 && read.body?.ok === true, `REST 读回执失败：${read.statusCode}`);
  assert(JSON.stringify(read.body.receipt) === JSON.stringify(receipt), "REST 回执与账本回执必须逐字段一致");
  const placed = call("post", "/api/securities-trading/paper/orders", {
    order_id: "ord-fr-2",
    symbol: "600519",
    side: "BUY",
    quantity: 20,
    price: "13",
    fee: "1.5",
    ts: "2026-12-27T01:03:00Z",
  });
  assert(placed.statusCode === 200, `REST 下单失败：${placed.statusCode} ${JSON.stringify(placed.body)}`);
  for (const field of ["order_id", "price", "quantity", "ts", "fee"]) {
    assert(typeof placed.body.receipt?.[field] === "string", `REST 回执缺机读字段 ${field}`);
  }
  assert(placed.body.receipt.order_id === "ord-fr-2" && placed.body.receipt.fee === "1.5",
    "REST 下单回执字段漂移");

  // 看板读面：上游 fills（服务 Decimal(8) 形状 + order_id/fee）→ fills 行顶层机读字段。
  const upstream = {
    "/api/v1/accounts": [{ id: "pt-fr", name: "演示账户", currency: "USD", cash_balance: "98745.00000000", equity: "100000.00000000", open_positions: 1 }],
    "/api/v1/accounts/pt-fr": { id: "pt-fr", name: "演示账户", currency: "USD", cash_balance: "98745.00000000", equity: "100000.00000000", open_positions: 1 },
    "/api/v1/accounts/pt-fr/positions": [{ symbol: "600519", quantity: "100.00000000", avg_price: "12.50000000" }],
    "/api/v1/accounts/pt-fr/daily-pnl": { account_id: "pt-fr", daily_pnl: "0", gaps: [], as_of: receipt.ts },
    "/api/v1/accounts/pt-fr/orders": [],
    "/api/v1/accounts/pt-fr/fills": [{
      id: receipt.id,
      order_id: receipt.order_id,
      symbol: receipt.symbol,
      side: receipt.side,
      quantity: Number(receipt.quantity).toFixed(8),
      price: Number(receipt.price).toFixed(8),
      ts: receipt.ts,
      fee: Number(receipt.fee).toFixed(8),
    }],
    "/api/v1/strategy-runs": [],
  };
  const adapter = new PaperTradingBoardAdapter({
    apiBase: "https://paper.test",
    deps: {
      liveToken: () => "fdt_probe_fr",
      markInvalid: () => { throw new Error("must not mark invalid on 200"); },
      fetch: boardFetchFrom(upstream),
    },
  });
  const out = await adapter.fetchBlocks({ email: "trader@x.io" });
  const fillsBlock = out.blocks.find((b) => b.id === "fills");
  assert(Array.isArray(fillsBlock?.data) && fillsBlock.data.length === 1, "看板 fills 块必须读到一笔成交");
  const row = fillsBlock.data[0];
  assert(row.order_id === "ord-fr-1", `fills 行 order_id: ${JSON.stringify(row.order_id)}`);
  assert(row.fee === "5", `fills 行 fee: ${JSON.stringify(row.fee)}`);
  assert(row.price === "12.5" && row.quantity === "100", `fills 行 price/quantity: ${JSON.stringify(row)}`);
  assert(row.ts === "2026-12-27T01:02:03Z", `fills 行 ts: ${JSON.stringify(row.ts)}`);

  return `市价单回执{order_id ${receipt.order_id}, price ${receipt.price}, quantity ${receipt.quantity}, `
    + `ts ${receipt.ts}, fee ${receipt.fee}} 全字符串机读字段；REST 按订单 id 可读且 POST 下单同形；`
    + `看板 fills 行顶层暴露 order_id=${row.order_id}/fee=${row.fee}`;
}

async function fillReceiptAcc2() {
  const ledger = new PaperFillLedger({ accountId: "pt-fr", startingCash: "100000" });
  const receipts = [
    ledger.placeMarketOrder({ order_id: "o-1", symbol: "007355", side: "BUY", quantity: 100, price: "10.5", fee: "5", ts: "2026-12-27T01:00:00Z" }),
    ledger.placeMarketOrder({ order_id: "o-2", symbol: "007355", side: "BUY", quantity: 50, price: "10.8", fee: "2.7", ts: "2026-12-27T01:05:00Z" }),
    ledger.placeMarketOrder({ order_id: "o-3", symbol: "007355", side: "SELL", quantity: 40, price: "11.2", fee: "1.12", ts: "2026-12-27T01:10:00Z" }),
  ];
  const summary = ledger.summary();
  assert(summary.account.cash_balance === "98849.18", `账本现金：${summary.account.cash_balance}`);
  assert(summary.positions.length === 1 && summary.positions[0].symbol === "007355", "持仓必须只剩 007355");
  assert(summary.positions[0].quantity === "110", `持仓数量：${summary.positions[0].quantity}`);
  assert(summary.positions[0].avg_price === "10.6", `持仓均价：${summary.positions[0].avg_price}`);
  assert(summary.last_fill.order_id === "o-3", `last_fill 必须是最新一笔 o-3：${summary.last_fill.order_id}`);
  assert(summary.last_fill.quantity === "40" && summary.last_fill.price === "11.2" && summary.last_fill.ts === "2026-12-27T01:10:00Z",
    `last_fill 字段与回执不一致：${JSON.stringify(summary.last_fill)}`);

  // 账本自对账：数量/均价逐笔重算 + 现金变化逐笔扣手续费。
  const selfRec = ledger.reconcile({ recentFills: ledger.fills() });
  assert(selfRec.ok === true, `账本对账失败：${JSON.stringify(selfRec.errors)}`);
  assert(selfRec.cash.expected_without_fees === "98858", `忽略手续费现金应为 98858：${selfRec.cash.expected_without_fees}`);
  assert(selfRec.cash.fees_total === "8.82", `手续费总额应为 8.82：${selfRec.cash.fees_total}`);
  assert(selfRec.cash.expected === "98849.18" && selfRec.cash.actual === "98849.18",
    `含手续费现金应为 98849.18：${JSON.stringify(selfRec.cash)}`);

  // 看板真读同一账户摘要/持仓/成交，再与回执逐笔对账（账户摘要 ↔ 成交回执端到端）。
  const upstream = {
    "/api/v1/accounts": [{ id: "pt-fr", name: "演示账户", currency: "USD", cash_balance: "98849.18000000", equity: "99991.18000000", open_positions: 1 }],
    "/api/v1/accounts/pt-fr": { id: "pt-fr", name: "演示账户", currency: "USD", cash_balance: "98849.18000000", equity: "99991.18000000", open_positions: 1 },
    "/api/v1/accounts/pt-fr/positions": summary.positions.map((p) => ({
      symbol: p.symbol, quantity: Number(p.quantity).toFixed(8), avg_price: Number(p.avg_price).toFixed(8),
    })),
    "/api/v1/accounts/pt-fr/daily-pnl": { account_id: "pt-fr", daily_pnl: "0", gaps: [], as_of: receipts[2].ts },
    "/api/v1/accounts/pt-fr/orders": [],
    "/api/v1/accounts/pt-fr/fills": [...receipts].reverse().map((r) => ({
      id: r.id,
      order_id: r.order_id,
      symbol: r.symbol,
      side: r.side,
      quantity: Number(r.quantity).toFixed(8),
      price: Number(r.price).toFixed(8),
      ts: r.ts,
      fee: Number(r.fee).toFixed(8),
    })),
    "/api/v1/strategy-runs": [],
  };
  const adapter = new PaperTradingBoardAdapter({
    apiBase: "https://paper.test",
    deps: {
      liveToken: () => "fdt_probe_fr",
      markInvalid: () => { throw new Error("must not mark invalid on 200"); },
      fetch: boardFetchFrom(upstream),
    },
  });
  const out = await adapter.fetchBlocks({ email: "trader@x.io" });
  const byId = Object.fromEntries(out.blocks.map((b) => [b.id, b]));
  const boardSummary = {
    account: { cash_balance: byId.overview.data.cash_balance },
    positions: byId.positions.data.map((p) => ({ symbol: p.symbol, quantity: p.quantity, avg_price: p.avg_price })),
    last_fill: byId.fills.last_fill,
  };
  const boardFills = byId.fills.data;
  assert(boardFills.length === 3, `看板应读到 3 笔成交回执，实际 ${boardFills.length}`);

  // 逐笔对照：每笔回执都能在看板最近成交里按 order_id 对上数量与价格。
  for (const receipt of receipts) {
    const row = boardFills.find((r) => r.order_id === receipt.order_id);
    assert(row, `账户摘要最近成交缺回执 ${receipt.order_id}`);
    assert(row.quantity === receipt.quantity && row.price === receipt.price,
      `订单 ${receipt.order_id} 数量/价格不一致：看板 ${row.quantity}@${row.price} vs 回执 ${receipt.quantity}@${receipt.price}`);
    assert(row.fee === receipt.fee, `订单 ${receipt.order_id} 手续费不一致`);
  }
  const boardRec = reconcileFillReceipts({
    receipts: boardFills,
    summary: boardSummary,
    recentFills: boardFills,
    openingCash: "100000",
  });
  assert(boardRec.ok === true, `账户摘要与成交回执对账失败：${JSON.stringify(boardRec.errors)}`);
  assert(boardRec.cash.fees_total === "8.82" && boardRec.cash.expected === "98849.18",
    `账户摘要对账现金口径漂移：${JSON.stringify(boardRec.cash)}`);
  assert(Math.abs(Number(boardRec.cash.expected_without_fees) - Number(boardRec.cash.expected) - 8.82) < 1e-9,
    "现金变化必须恰好计入手续费 8.82");

  // 反例：把手续费从现金变化里拿掉（98858）→ 对账必须具名报 CASH_MISMATCH，不能放绿。
  const noFee = reconcileFillReceipts({
    receipts: boardFills,
    summary: { ...boardSummary, account: { cash_balance: boardRec.cash.expected_without_fees } },
    openingCash: "100000",
  });
  assert(noFee.ok === false && noFee.errors.some((e) => e.code === "CASH_MISMATCH"),
    "忽略手续费必须被现金对账抓出来（CASH_MISMATCH）");
  // 反例：最近成交价格漂移 → LAST_FILL_MISMATCH。
  const drifted = reconcileFillReceipts({
    receipts: boardFills,
    summary: { ...boardSummary, last_fill: { ...boardSummary.last_fill, price: "11.3" } },
    openingCash: "100000",
  });
  assert(drifted.ok === false && drifted.errors.some((e) => e.code === "LAST_FILL_MISMATCH"),
    "最近成交价格漂移必须被对账抓出来（LAST_FILL_MISMATCH）");

  return `3 笔回执（BUY 100@10.5/手续费 5、BUY 50@10.8/手续费 2.7、SELL 40@11.2/手续费 1.12）`
    + `与账户摘要逐笔一致：持仓 110 @ 10.6、最近成交 o-3 40@11.2；`
    + `现金 100000 + 448 - 1550 - 8.82 = 98849.18（忽略手续费会错成 98858，被 CASH_MISMATCH 抓住）`;
}

// ── us-sec-market-order 场景 ────────────────────────────────────────────────
function marketCatalogPaperTrading() {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "market-catalog.json"), "utf8"));
  const entry = (catalog.mcpServers ?? []).find((m) => m?.name === "fd-paper-trading");
  assert(entry, "market-catalog.json 未注册 fd-paper-trading");
  assert(String(entry.description ?? "").includes("调用者身份逐请求委托"),
    `fd-paper-trading description 缺「调用者身份逐请求委托」：${entry.description}`);
  assert(String(entry.description ?? "").includes("进站 Authorization 转发"),
    "fd-paper-trading description 缺「进站 Authorization 转发」");
  assert(entry.configTemplate?.headers?.Authorization === "Bearer <your_token>",
    "fd-paper-trading 配置缺 Authorization 头模板");
  assert(String(entry.configTemplate?.url ?? "").includes("paper.finddatatech.cloud"),
    "fd-paper-trading url 未指向 paper.finddatatech.cloud");
  return entry;
}

async function marketOrderAcc3() {
  // Given：模拟账户已登录（fd-paper-trading 已注册，调用者身份逐请求委托）
  marketCatalogPaperTrading();
  const entry = loadEntry();
  assert(String(entry.intro ?? "").includes("买入 100 股 600519"),
    "domains.json intro 缺 demo 句型「买入 100 股 600519」");
  const solve = entry.dossier?.solves?.[0]?.evidence?.zh ?? "";
  assert(solve.includes("市价单返回 FILLED 与成交价"), `dossier.solves[0] 文案漂移：${solve}`);

  // When：一句话下市价单（测试注入模拟行情源报价；手续费由行情源显式给出）
  const quotes = [{ price: "12.5", fee: "5" }, { price: "13.5", fee: "5" }];
  const ledger = new PaperFillLedger({
    accountId: "pt-market",
    startingCash: "100000",
    quoteProvider: () => quotes.shift() ?? null,
  });
  const call = paperRouteHarness(ledger);

  const first = call("post", "/api/securities-trading/paper/orders", {
    sentence: "买入 100 股 600519",
    order_id: "ord-sec3-1",
    ts: "2026-12-28T09:30:00Z",
  });
  assert(first.statusCode === 200 && first.body?.ok === true,
    `一句话市价单失败：${first.statusCode} ${JSON.stringify(first.body)}`);
  const receipt1 = first.body.receipt;
  assert(receipt1.status === "FILLED" && receipt1.order_type === "MARKET",
    `订单未成交：${JSON.stringify(receipt1)}`);
  assert(receipt1.symbol === "600519" && receipt1.side === "BUY" && receipt1.quantity === "100",
    "回执标的/方向/数量漂移");
  assert(receipt1.price === "12.5" && receipt1.fee === "5", `成交价/手续费漂移：${JSON.stringify(receipt1)}`);
  assert(receipt1.ts === "2026-12-28T09:30:00Z", `回执时间非带日期 ISO：${receipt1.ts}`);
  assert(receipt1.notional === "1250" && receipt1.cash_delta === "-1255", "回执金额漂移");
  assert(first.body.fill && first.body.fill.order_id === "ord-sec3-1" && first.body.fill.price === "12.5",
    "响应必须返回 fill（含成交价）");
  assert(JSON.stringify(first.body.fill) === JSON.stringify(receipt1), "fill 与 receipt 必须是同一份回执");
  assert(JSON.stringify(first.body.position) === JSON.stringify({ symbol: "600519", quantity: "100", avg_price: "12.5" }),
    `成交后持仓漂移：${JSON.stringify(first.body.position)}`);
  assert(first.body.summary?.account?.cash_balance === "98745",
    `成交后现金漂移：${JSON.stringify(first.body.summary?.account)}`);

  // 第二笔一句话市价单：持仓按成交数量/均价更新（100@12.5 + 100@13.5 → 200 @ 13）
  const second = call("post", "/api/securities-trading/paper/orders", {
    sentence: "买入 100 股 600519",
    order_id: "ord-sec3-2",
    ts: "2026-12-28T09:31:00Z",
  });
  assert(second.statusCode === 200 && second.body?.ok === true,
    `第二笔一句话市价单失败：${second.statusCode}`);
  assert(second.body.receipt.price === "13.5", `第二笔成交价漂移：${second.body.receipt.price}`);
  assert(JSON.stringify(second.body.position) === JSON.stringify({ symbol: "600519", quantity: "200", avg_price: "13" }),
    `均价未按成交数量更新：${JSON.stringify(second.body.position)}`);

  // 即时可读：账户/持仓/成交/回执/对账与下单响应一致
  const account = call("get", "/api/securities-trading/paper/accounts/pt-market");
  assert(account.statusCode === 200 && account.body?.ok === true, "账户摘要只读失败");
  assert(account.body.account.cash_balance === "97390", `账户现金漂移：${account.body.account.cash_balance}`);
  assert(JSON.stringify(account.body.positions) === JSON.stringify([{ symbol: "600519", quantity: "200", avg_price: "13" }]),
    `账户持仓漂移：${JSON.stringify(account.body.positions)}`);
  assert(account.body.last_fill?.order_id === "ord-sec3-2", "账户最近成交不是最新一笔");
  const fills = call("get", "/api/securities-trading/paper/accounts/pt-market/fills");
  assert(fills.statusCode === 200 && fills.body?.fills?.length === 2, "成交回执列表必须有两笔");
  assert(fills.body.fills[0].order_id === "ord-sec3-2" && fills.body.fills[1].order_id === "ord-sec3-1",
    "成交回执顺序漂移");
  const receiptRead = call("get", "/api/securities-trading/paper/orders/ord-sec3-1/receipt");
  assert(receiptRead.statusCode === 200 && JSON.stringify(receiptRead.body.receipt) === JSON.stringify(receipt1),
    "按订单 id 读回执不一致");
  const reconciliation = call("get", "/api/securities-trading/paper/accounts/pt-market/reconciliation");
  assert(reconciliation.statusCode === 200 && reconciliation.body?.ok === true,
    `对账失败：${JSON.stringify(reconciliation.body?.reconciliation?.errors)}`);
  assert(reconciliation.body.reconciliation.cash.expected === "97390", "对账现金口径漂移");

  return `一句话「买入 100 股 600519」→ FILLED @12.5 fee 5（fill/position 即时返回：100 @ 12.5）；`
    + `再买 100 股 @13.5 → 持仓 200 @ 13、现金 97390；账户/成交/回执/对账一致`;
}

async function marketOrderNoQuoteAcc4() {
  const entry = loadEntry();
  const boundary = (entry.dossier?.boundaries ?? []).find((b) => /no_quote/.test(String(b?.zh ?? "")));
  assert(boundary, "domains.json boundaries 缺 no_quote 边界文案");
  assert(String(boundary.zh).includes("只读账户/持仓/成交可用"), `边界文案缺只读承诺：${boundary.zh}`);

  // 先有一笔成交与持仓（只读数据存在），随后行情源断开
  let liveQuote = { price: "12.5", fee: "5" };
  const ledger = new PaperFillLedger({
    accountId: "pt-noquote",
    startingCash: "100000",
    quoteProvider: () => liveQuote,
  });
  const call = paperRouteHarness(ledger);
  const seed = call("post", "/api/securities-trading/paper/orders", {
    sentence: "买入 100 股 600519",
    order_id: "ord-sec4-seed",
    ts: "2026-12-28T09:40:00Z",
  });
  assert(seed.statusCode === 200 && seed.body?.ok === true, `种子市价单失败：${seed.statusCode}`);
  const before = ledger.summary();

  // When：没有实时行情时尝试下单
  liveQuote = null;
  const rejected = call("post", "/api/securities-trading/paper/orders", {
    sentence: "卖出 100 股 600519",
    order_id: "ord-sec4-reject",
    ts: "2026-12-28T09:41:00Z",
  });
  assert(rejected.statusCode === 409, `no_quote 应返回 409，实际 ${rejected.statusCode}`);
  assert(rejected.body?.ok === false, "no_quote 响应不能 ok");
  assert(rejected.body?.error?.code === "no_quote",
    `no_quote error.code 漂移：${JSON.stringify(rejected.body?.error)}`);
  assert(!("receipt" in (rejected.body ?? {})) && !("fill" in (rejected.body ?? {})),
    "no_quote 响应不得携带 receipt/fill");
  assert(JSON.stringify(ledger.summary()) === JSON.stringify(before), "no_quote 被拒后账本必须不变");
  assert(ledger.fills().length === 1, "no_quote 被拒后成交数必须不变");

  // Then：只读账户/持仓/成交路径保留
  const account = call("get", "/api/securities-trading/paper/accounts/pt-noquote");
  assert(account.statusCode === 200 && account.body?.ok === true, `无行情时账户摘要不可读：${account.statusCode}`);
  assert(account.body.account.cash_balance === before.account.cash_balance, "账户现金漂移");
  assert(JSON.stringify(account.body.positions) === JSON.stringify(before.positions), "持仓漂移");
  const fills = call("get", "/api/securities-trading/paper/accounts/pt-noquote/fills");
  assert(fills.statusCode === 200 && fills.body?.ok === true && fills.body.fills?.length === 1,
    "无行情时成交路径不可读");
  assert(fills.body.fills[0].order_id === "ord-sec4-seed", "无行情时成交回执内容漂移");
  const receipt = call("get", "/api/securities-trading/paper/orders/ord-sec4-seed/receipt");
  assert(receipt.statusCode === 200 && receipt.body?.receipt?.order_id === "ord-sec4-seed",
    "无行情时按订单 id 读回执失败");
  const reconciliation = call("get", "/api/securities-trading/paper/accounts/pt-noquote/reconciliation");
  assert(reconciliation.statusCode === 200 && reconciliation.body?.ok === true, "无行情时对账路径失败");

  // 默认账本（未注入行情源）同样 no_quote，不默认成交
  const bare = paperRouteHarness(new PaperFillLedger({ accountId: "pt-bare", startingCash: "100000" }));
  const bareRejected = bare("post", "/api/securities-trading/paper/orders", {
    sentence: "买入 100 股 600519",
    ts: "2026-12-28T09:42:00Z",
  });
  assert(bareRejected.statusCode === 409 && bareRejected.body?.error?.code === "no_quote",
    `无行情源默认账本应返回 no_quote：${bareRejected.statusCode} ${JSON.stringify(bareRejected.body)}`);
  assert(!("receipt" in (bareRejected.body ?? {})), "默认账本 no_quote 不得带 receipt");

  return `无实时行情下单返回 409 no_quote（无 receipt/fill、账本不变），`
    + `只读账户/持仓/成交/回执/对账端点仍全部 200；无行情源默认账本同拒`;
}

// ── us-sec-limit-order 场景 ─────────────────────────────────────────────────
function limitOrderRouteHarness(ledger) {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ pattern, handler }); },
    post: (pattern, handler) => { routes.post.push({ pattern, handler }); },
  };
  registerSecuritiesLimitOrderRoutes({ app, securitiesLimitLedger: ledger });
  registerSecuritiesOrderHistoryRoutes({ app, securitiesLimitLedger: ledger });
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
  return (method, pathname, body = {}) => {
    const url = new URL(pathname, "http://127.0.0.1");
    const hit = match(method, url.pathname);
    if (!hit) return { statusCode: 404, body: { ok: false, error: { code: "ROUTE_NOT_FOUND" } } };
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    hit.handler({ params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body }, res);
    return { statusCode, body: json };
  };
}

function runLimitOrderTimeline() {
  const ledger = new PaperLimitOrderLedger({ accountId: "pt-lo", startingCash: "100000" });
  const call = limitOrderRouteHarness(ledger);
  const out = {};
  out.quote0 = call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-28T01:00:00Z",
  });
  out.place1 = call("post", "/api/securities-trading/paper/limit-orders", {
    order_id: "lim-1", symbol: "600519", side: "BUY", quantity: 100, price: "9.5", fee: "5", ts: "2026-12-28T01:01:00Z",
  });
  out.afterPlace = call("get", "/api/securities-trading/paper/limit-orders/lim-1");
  out.summaryAfterPlace = call("get", "/api/securities-trading/paper/limit-orders/summary");
  out.journalAfterPlace = call("get", "/api/securities-trading/paper/limit-orders/journal?order_id=lim-1");
  out.noCross = call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "10.4", quantity: 100, ts: "2026-12-28T01:02:00Z",
  });
  out.afterNoCross = call("get", "/api/securities-trading/paper/limit-orders/lim-1");
  out.summaryAfterNoCross = call("get", "/api/securities-trading/paper/limit-orders/summary");
  out.partial = call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "9.4", quantity: 40, ts: "2026-12-28T01:03:00Z",
  });
  out.afterPartial = call("get", "/api/securities-trading/paper/limit-orders/lim-1");
  out.summaryAfterPartial = call("get", "/api/securities-trading/paper/limit-orders/summary");
  out.partialList = call("get", "/api/securities-trading/paper/limit-orders?status=PARTIAL");
  out.full = call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "9.3", quantity: 100, ts: "2026-12-28T01:04:00Z",
  });
  out.afterFull = call("get", "/api/securities-trading/paper/limit-orders/lim-1");
  out.summaryAfterFull = call("get", "/api/securities-trading/paper/limit-orders/summary");
  out.filledList = call("get", "/api/securities-trading/paper/limit-orders?status=FILLED");
  out.place2 = call("post", "/api/securities-trading/paper/limit-orders", {
    order_id: "lim-2", symbol: "600519", side: "BUY", quantity: 10, price: "9.0", fee: "1", ts: "2026-12-28T01:05:00Z",
  });
  out.cancel2 = call("post", "/api/securities-trading/paper/limit-orders/lim-2/cancel", {
    ts: "2026-12-28T01:06:00Z",
  });
  out.cancelledList = call("get", "/api/securities-trading/paper/limit-orders?status=CANCELLED");
  out.summaryAfterCancel = call("get", "/api/securities-trading/paper/limit-orders/summary");
  out.ledger = ledger;
  return out;
}

function limitOrderAcc1() {
  const run1 = runLimitOrderTimeline();
  assert(run1.quote0.statusCode === 200 && run1.quote0.body.ok === true, "确定性行情写入失败");
  assert(run1.place1.statusCode === 200 && run1.place1.body.ok === true, `限价单提交失败：${JSON.stringify(run1.place1.body)}`);
  const placed = run1.place1.body.order;
  assert(placed.status === "PENDING" && placed.status_label === "待成交",
    `未达价限价单应为待成交：${placed.status}/${placed.status_label}`);
  assert(placed.remaining_quantity === "100" && placed.reserved_cash === "955" && placed.fills.length === 0,
    `挂单字段漂移：${JSON.stringify(placed)}`);
  assert(JSON.stringify(run1.afterPlace.body.order) === JSON.stringify(placed), "GET 状态必须与提交返回一致");

  const sum0 = run1.summaryAfterPlace.body;
  assert(sum0.account.cash_balance === "100000" && sum0.account.reserved_cash === "955"
    && sum0.account.available_cash === "99045" && sum0.account.open_orders === 1,
    `待成交资金占用口径漂移：${JSON.stringify(sum0.account)}`);
  assert(sum0.fills_count === 0 && sum0.positions.length === 0, "未达价不得产生成交或持仓");
  assert(run1.journalAfterPlace.body.entries.length === 1
    && run1.journalAfterPlace.body.entries[0].type === "PLACE"
    && run1.journalAfterPlace.body.entries[0].reserved_cash_delta === "955",
    "挂单必须写入 PLACE 冻结流水");

  // 未达价（行情 10.4 > 买限价 9.5）不成交且资金继续占用。
  assert(run1.noCross.statusCode === 200 && run1.noCross.body.fills.length === 0, "未达价不得成交");
  assert(run1.afterNoCross.body.order.status === "PENDING", "未达价订单必须保持待成交");
  const sumNoCross = run1.summaryAfterNoCross.body;
  assert(sumNoCross.account.reserved_cash === "955" && sumNoCross.account.available_cash === "99045"
    && sumNoCross.fills_count === 0, `未达价后资金占用漂移：${JSON.stringify(sumNoCross.account)}`);

  // 行情 9.4 <= 限价 9.5，仅 40 股流动性 → PARTIAL（部分成交）。
  assert(run1.partial.statusCode === 200 && run1.partial.body.fills.length === 1, "行情越过限价必须成交");
  const f1 = run1.partial.body.fills[0];
  assert(f1.order_id === "lim-1" && f1.quantity === "40" && f1.price === "9.4"
    && f1.fee === "2" && f1.notional === "376" && f1.cash_delta === "-378",
    `首笔部分成交回执漂移：${JSON.stringify(f1)}`);
  const partialOrder = run1.afterPartial.body.order;
  assert(partialOrder.status === "PARTIAL" && partialOrder.status_label === "部分成交"
    && partialOrder.filled_quantity === "40" && partialOrder.remaining_quantity === "60"
    && partialOrder.reserved_cash === "573",
    `部分成交状态漂移：${JSON.stringify(partialOrder)}`);
  const sumPartial = run1.summaryAfterPartial.body;
  assert(sumPartial.account.cash_balance === "99622" && sumPartial.account.reserved_cash === "573"
    && sumPartial.account.available_cash === "99049", `部分成交资金口径漂移：${JSON.stringify(sumPartial.account)}`);
  assert(sumPartial.positions.length === 1 && sumPartial.positions[0].quantity === "40"
    && sumPartial.positions[0].avg_price === "9.4", `部分成交持仓漂移：${JSON.stringify(sumPartial.positions)}`);
  assert(run1.partialList.body.orders.length === 1 && run1.partialList.body.orders[0].order_id === "lim-1",
    "按 PARTIAL 过滤应查到 lim-1");

  // 行情 9.3 充足流动性 → 剩余 60 股成交，FILLED（全部成交）。
  assert(run1.full.statusCode === 200 && run1.full.body.fills.length === 1, "第二笔行情必须完成剩余成交");
  const f2 = run1.full.body.fills[0];
  assert(f2.quantity === "60" && f2.price === "9.3" && f2.fee === "3" && f2.cash_delta === "-561",
    `第二笔成交回执漂移：${JSON.stringify(f2)}`);
  const filledOrder = run1.afterFull.body.order;
  assert(filledOrder.status === "FILLED" && filledOrder.status_label === "全部成交"
    && filledOrder.filled_quantity === "100" && filledOrder.remaining_quantity === "0"
    && filledOrder.reserved_cash === "0" && filledOrder.avg_fill_price === "9.34",
    `全部成交状态漂移：${JSON.stringify(filledOrder)}`);
  const sumFull = run1.summaryAfterFull.body;
  assert(sumFull.account.cash_balance === "99061" && sumFull.account.reserved_cash === "0"
    && sumFull.account.available_cash === "99061" && sumFull.fills_count === 2,
    `全部成交资金口径漂移：${JSON.stringify(sumFull.account)}`);
  assert(run1.filledList.body.orders.length === 1 && run1.filledList.body.orders[0].status === "FILLED",
    "按 FILLED 过滤应查到 lim-1");

  // 再挂一单然后撤单 → CANCELLED（已撤），补齐四种状态。
  assert(run1.place2.statusCode === 200 && run1.place2.body.order.status === "PENDING"
    && run1.place2.body.order.reserved_cash === "91", `第二张挂单漂移：${JSON.stringify(run1.place2.body)}`);
  assert(run1.cancel2.statusCode === 200 && run1.cancel2.body.order.status === "CANCELLED"
    && run1.cancel2.body.order.status_label === "已撤" && run1.cancel2.body.released.cash === "91",
    `撤单后状态漂移：${JSON.stringify(run1.cancel2.body)}`);
  assert(run1.cancelledList.body.orders.length === 1 && run1.cancelledList.body.orders[0].order_id === "lim-2",
    "按 CANCELLED 过滤应查到 lim-2");
  const sumCancel = run1.summaryAfterCancel.body;
  assert(sumCancel.account.reserved_cash === "0" && sumCancel.account.available_cash === "99061"
    && sumCancel.account.cash_balance === "99061", `撤单后资金口径漂移：${JSON.stringify(sumCancel.account)}`);

  const labels = new Set([
    placed.status_label,
    partialOrder.status_label,
    filledOrder.status_label,
    run1.cancel2.body.order.status_label,
  ]);
  assert(JSON.stringify([...labels].sort()) === JSON.stringify(["全部成交", "已撤", "待成交", "部分成交"].sort()),
    `四种挂单状态标签不齐：${[...labels].join(",")}`);

  const rec = run1.ledger.reconcile();
  assert(rec.ok === true && rec.cash.expected === "99061" && rec.cash.fees_total === "5",
    `限价单成交对账失败：${JSON.stringify(rec.errors)}`);

  // 同一组确定性行情与下单输入重放两个账本：成交/订单/流水逐字段相同。
  const run2 = runLimitOrderTimeline();
  assert(JSON.stringify(run1.ledger.fills()) === JSON.stringify(run2.ledger.fills()), "两次确定性重放成交回执不一致");
  assert(JSON.stringify(run1.ledger.orders()) === JSON.stringify(run2.ledger.orders()), "两次确定性重放订单状态不一致");
  assert(JSON.stringify(run1.ledger.journal()) === JSON.stringify(run2.ledger.journal()), "两次确定性重放账本流水不一致");

  return `确定性行情 10.5→10.4→9.4×40→9.3 驱动限价单：PENDING 待成交（冻结 955）→`
    + ` 未达价不成交且资金保持占用 → PARTIAL 部分成交 40@9.4（冻结 573）→`
    + ` FILLED 全部成交 100 均价 9.34（现金 99061，手续费 5 对账通过）；`
    + ` 二单撤单 CANCELLED 已撤释放 91，四种状态齐全且重放逐字段一致`;
}

function limitOrderAcc2() {
  const ledger = new PaperLimitOrderLedger({ accountId: "pt-lo", startingCash: "100000" });
  const call = limitOrderRouteHarness(ledger);
  const quote = call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-28T02:00:00Z",
  });
  assert(quote.statusCode === 200, "行情写入失败");
  const placed = call("post", "/api/securities-trading/paper/limit-orders", {
    order_id: "lim-amend", symbol: "600519", side: "BUY", quantity: 100, price: "9.5", fee: "5", ts: "2026-12-28T02:01:00Z",
  });
  assert(placed.statusCode === 200 && placed.body.order.status === "PENDING", "挂单失败");

  // 改价改量：返回新状态与旧状态对照。
  const amend1 = call("post", "/api/securities-trading/paper/limit-orders/lim-amend/amend", {
    price: "9.8", quantity: 120, ts: "2026-12-28T02:02:00Z",
  });
  assert(amend1.statusCode === 200 && amend1.body.ok === true, `改单失败：${JSON.stringify(amend1.body)}`);
  const prev1 = amend1.body.previous;
  const next1 = amend1.body.order;
  assert(prev1.status === "PENDING" && prev1.price === "9.5" && prev1.quantity === "100" && prev1.reserved_cash === "955",
    `改单旧状态漂移：${JSON.stringify(prev1)}`);
  assert(next1.status === "PENDING" && next1.price === "9.8" && next1.quantity === "120"
    && next1.reserved_cash === "1181" && next1.notional === "1176" && next1.filled_quantity === "0",
    `改单新状态漂移：${JSON.stringify(next1)}`);
  let summary = call("get", "/api/securities-trading/paper/limit-orders/summary").body;
  assert(summary.account.reserved_cash === "1181" && summary.account.available_cash === "98819"
    && summary.account.cash_balance === "100000", `改单后冻结口径漂移：${JSON.stringify(summary.account)}`);

  // 只改价：旧/新对照仍完整（quantity 保持不变）。
  const amend2 = call("post", "/api/securities-trading/paper/limit-orders/lim-amend/amend", {
    price: "9.9", ts: "2026-12-28T02:03:00Z",
  });
  assert(amend2.statusCode === 200, "只改价失败");
  assert(amend2.body.previous.price === "9.8" && amend2.body.previous.quantity === "120"
    && amend2.body.order.price === "9.9" && amend2.body.order.quantity === "120"
    && amend2.body.order.reserved_cash === "1193", `只改价对照漂移：${JSON.stringify(amend2.body)}`);
  summary = call("get", "/api/securities-trading/paper/limit-orders/summary").body;
  assert(summary.account.reserved_cash === "1193" && summary.account.available_cash === "98807", "只改价冻结漂移");

  // 撤单：释放冻结资金，账目有记录。
  const cancelled = call("post", "/api/securities-trading/paper/limit-orders/lim-amend/cancel", {
    ts: "2026-12-28T02:04:00Z",
  });
  assert(cancelled.statusCode === 200 && cancelled.body.ok === true, `撤单失败：${JSON.stringify(cancelled.body)}`);
  const order = cancelled.body.order;
  assert(order.status === "CANCELLED" && order.status_label === "已撤" && order.cancelled_quantity === "120"
    && order.remaining_quantity === "0" && order.reserved_cash === "0", `撤单订单状态漂移：${JSON.stringify(order)}`);
  assert(cancelled.body.released.cash === "1193" && cancelled.body.released.quantity === "0",
    `撤单释放金额漂移：${JSON.stringify(cancelled.body.released)}`);
  summary = call("get", "/api/securities-trading/paper/limit-orders/summary").body;
  assert(summary.account.cash_balance === "100000" && summary.account.reserved_cash === "0"
    && summary.account.available_cash === "100000" && summary.account.open_orders === 0,
    `撤单后资金未释放：${JSON.stringify(summary.account)}`);
  assert(summary.positions.length === 0, "未成交撤单不得产生持仓");

  const entries = call("get", "/api/securities-trading/paper/limit-orders/journal?order_id=lim-amend").body.entries;
  assert(entries.map((e) => e.type).join(",") === "PLACE,AMEND,AMEND,CANCEL",
    `账本流水类型漂移：${entries.map((e) => e.type).join(",")}`);
  const timestamps = entries.map((e) => e.ts);
  assert(JSON.stringify(timestamps) === JSON.stringify([...timestamps].sort()), "账本流水时间戳必须顺序递增");
  const amendEntry = entries[1];
  assert(amendEntry.previous.price === "9.5" && amendEntry.previous.quantity === "100"
    && amendEntry.next.price === "9.8" && amendEntry.next.quantity === "120"
    && amendEntry.reserved_cash_delta === "226"
    && amendEntry.status_before === "PENDING" && amendEntry.status_after === "PENDING",
    `AMEND 流水对照缺失：${JSON.stringify(amendEntry)}`);
  const amendEntry2 = entries[2];
  assert(amendEntry2.previous.price === "9.8" && amendEntry2.next.price === "9.9"
    && amendEntry2.reserved_cash_delta === "12", `第二次 AMEND 流水漂移：${JSON.stringify(amendEntry2)}`);
  const cancelEntry = entries[3];
  assert(cancelEntry.type === "CANCEL" && cancelEntry.order_id === "lim-amend"
    && cancelEntry.released_cash === "1193" && cancelEntry.reserved_cash_delta === "-1193"
    && cancelEntry.reserved_cash === "0" && cancelEntry.available_cash === "100000"
    && cancelEntry.cash_balance === "100000" && cancelEntry.status_before === "PENDING"
    && cancelEntry.status_after === "CANCELLED", `CANCEL 账目记录漂移：${JSON.stringify(cancelEntry)}`);

  // 终态订单再次改/撤不能静默成功。
  const amendAfter = call("post", "/api/securities-trading/paper/limit-orders/lim-amend/amend", {
    price: "9.5", ts: "2026-12-28T02:05:00Z",
  });
  assert(amendAfter.statusCode === 409 && amendAfter.body.error.code === "ORDER_NOT_OPEN", "已撤订单改单必须拒绝");
  const cancelAfter = call("post", "/api/securities-trading/paper/limit-orders/lim-amend/cancel", {
    ts: "2026-12-28T02:05:00Z",
  });
  assert(cancelAfter.statusCode === 409 && cancelAfter.body.error.code === "ORDER_NOT_OPEN", "已撤订单重复撤单必须拒绝");
  assert(ledger.journal().length === 4, "被拒的终态操作不得追加流水");
  assert(ledger.summary().account.cash_balance === "100000" && ledger.summary().fills_count === 0,
    "撤单后账户必须回到未成交现金状态");

  return `待成交限价单 9.5×100（冻结 955）改价改量到 9.8×120（冻结 1181，旧/新对照返回）`
    + ` → 只改价 9.9（冻结 1193）→ 撤单 CANCELLED 已撤释放 1193、可用现金回 100000；`
    + ` 流水 PLACE→AMEND(226)→AMEND(12)→CANCEL(-1193) 带时间戳顺序完整；终态再改/再撤 409`;
}

function limitOrderAcc3() {
  const ledger = new PaperLimitOrderLedger({ accountId: "pt-lo", startingCash: "100000" });
  const call = limitOrderRouteHarness(ledger);
  call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-28T03:00:00Z",
  });
  const placed = call("post", "/api/securities-trading/paper/limit-orders", {
    order_id: "lim-live", symbol: "600519", side: "BUY", quantity: 100, price: "9.5", fee: "5", ts: "2026-12-28T03:01:00Z",
  });
  assert(placed.statusCode === 200 && placed.body.order.status === "PENDING", "背景挂单失败");
  const snapshot = () => JSON.stringify({
    summary: call("get", "/api/securities-trading/paper/limit-orders/summary").body,
    orders: call("get", "/api/securities-trading/paper/limit-orders").body,
    journal: call("get", "/api/securities-trading/paper/limit-orders/journal").body,
    live: call("get", "/api/securities-trading/paper/limit-orders/lim-live").body,
  });
  const before = snapshot();

  const cancelGhost = call("post", "/api/securities-trading/paper/limit-orders/ghost-cancel/cancel", {
    ts: "2026-12-28T03:02:00Z",
  });
  assert(cancelGhost.statusCode === 404 && cancelGhost.body.ok === false, `未知订单撤单必须 404：${cancelGhost.statusCode}`);
  assert(cancelGhost.body.error.code === "ORDER_NOT_FOUND", `撤单错单 code 漂移：${cancelGhost.body.error.code}`);
  assert(cancelGhost.body.error.message.includes("订单不存在") && cancelGhost.body.error.message.includes("ghost-cancel"),
    `撤单错单必须明确报订单不存在：${cancelGhost.body.error.message}`);

  const amendGhost = call("post", "/api/securities-trading/paper/limit-orders/ghost-amend/amend", {
    price: "9.0", quantity: 50, ts: "2026-12-28T03:02:00Z",
  });
  assert(amendGhost.statusCode === 404 && amendGhost.body.ok === false, `未知订单改单必须 404：${amendGhost.statusCode}`);
  assert(amendGhost.body.error.code === "ORDER_NOT_FOUND", `改单错单 code 漂移：${amendGhost.body.error.code}`);
  assert(amendGhost.body.error.message.includes("订单不存在") && amendGhost.body.error.message.includes("ghost-amend"),
    `改单错单必须明确报订单不存在：${amendGhost.body.error.message}`);

  const getGhost = call("get", "/api/securities-trading/paper/limit-orders/ghost-get");
  assert(getGhost.statusCode === 404 && getGhost.body.error.code === "ORDER_NOT_FOUND", "查询未知订单必须 404");

  let cancelErr;
  try {
    ledger.cancelOrder("ghost-cancel", { ts: "2026-12-28T03:02:00Z" });
  } catch (err) {
    cancelErr = err;
  }
  assert(cancelErr instanceof LimitOrderError && cancelErr.code === "ORDER_NOT_FOUND"
    && cancelErr.message.includes("订单不存在"), `账本撤单未知订单未明确报错：${cancelErr?.code} ${cancelErr?.message}`);
  let amendErr;
  try {
    ledger.amendOrder("ghost-amend", { price: "9.0", ts: "2026-12-28T03:02:00Z" });
  } catch (err) {
    amendErr = err;
  }
  assert(amendErr instanceof LimitOrderError && amendErr.code === "ORDER_NOT_FOUND"
    && amendErr.message.includes("订单不存在"), `账本改单未知订单未明确报错：${amendErr?.code} ${amendErr?.message}`);
  let blankErr;
  try {
    ledger.cancelOrder("", { ts: "2026-12-28T03:02:00Z" });
  } catch (err) {
    blankErr = err;
  }
  assert(blankErr instanceof LimitOrderError && blankErr.code === "ORDER_NOT_FOUND"
    && blankErr.message.includes("订单不存在"), "空订单号撤单也必须明确报订单不存在");

  assert(snapshot() === before, "未知订单号的撤单/改单不得改变账户、订单或流水");
  assert(ledger.journal().length === 1 && ledger.orderFor("lim-live").status === "PENDING"
    && ledger.orderFor("lim-live").reserved_cash === "955", "背景挂单与冻结额度必须保持不变");

  return `不存在的订单号撤单/改单（REST 404 + ORDER_NOT_FOUND「订单不存在」，账本抛 ORDER_NOT_FOUND）`
    + ` 均明确拒绝且不静默成功；账户/订单/流水与冻结 955 保持不变`;
}

// ── us-sec-quant-evidence 场景 ──────────────────────────────────────────────
function quantRouteHarness() {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ pattern, handler }); },
    post: (pattern, handler) => { routes.post.push({ pattern, handler }); },
  };
  registerSecuritiesQuantRoutes({ app, env: {} });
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
  return (method, rawPath, { body = {}, headers = {}, user = null } = {}) => {
    const url = new URL(rawPath, "http://quant.test");
    const hit = match(method, url.pathname);
    if (!hit) return { statusCode: 404, body: { ok: false, error: { code: "ROUTE_NOT_FOUND" } } };
    let statusCode = 200;
    let json;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
    };
    hit.handler({
      params: hit.params,
      query: Object.fromEntries(url.searchParams.entries()),
      body,
      headers,
      user,
    }, res);
    return { statusCode, body: json };
  };
}

function quantEvidenceAcc5() {
  const call = quantRouteHarness();
  const input = {
    dates: ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"],
    values: [10, 20, 30, 40, 50],
    as_of: "2026-01-05",
    window: 3,
  };
  const user = { email: "quant@example.com" };
  // Given 调用者身份已注入（body.caller 不得覆盖）；When 调 compute_sma。
  const first = call("post", "/api/securities-trading/quant/tools/compute_sma", {
    body: { ...input, caller: "spoof@evil.io" },
    user,
  });
  assert(first.statusCode === 200 && first.body?.ok === true,
    `compute_sma 调用失败：${first.statusCode} ${JSON.stringify(first.body)}`);
  assert(first.body.tool === "compute_sma", `tool 漂移：${first.body.tool}`);
  assert(first.body.caller === "quant@example.com",
    `调用者身份须来自注入上下文（body.caller 无效）：${first.body.caller}`);
  assert(first.body.params?.window === 3, `params.window 漂移：${JSON.stringify(first.body.params)}`);
  assert(first.body.warmup?.value === 2, `warmup.value 漂移：${JSON.stringify(first.body.warmup)}`);
  assert(JSON.stringify(first.body.value) === JSON.stringify([null, null, 20, 30, 40]),
    `value 漂移：${JSON.stringify(first.body.value)}`);

  // Then evidence 字段含计算步骤（label）与参数（source 内 window=3）。
  const evidence = first.body.evidence;
  assert(Array.isArray(evidence) && evidence.length === 3, `evidence 条数漂移：${evidence?.length}`);
  for (const ev of evidence) {
    assert(Object.keys(ev).join(",") === "evidence_id,label,value,unit,as_of,source",
      `evidence 六字段形状漂移：${Object.keys(ev).join(",")}`);
    assert(ev.as_of === "2026-01-05", `evidence.as_of 漂移：${ev.as_of}`);
    assert(ev.source === "fd-quant:compute_sma(window=3)",
      `evidence.source 须含工具与参数：${ev.source}`);
  }
  const ids = evidence.map((e) => e.evidence_id);
  assert(new Set(ids).size === ids.length, "evidence_id 必须单次响应内唯一");
  const byLabel = Object.fromEntries(evidence.map((e) => [e.label, e.value]));
  assert(byLabel["value length"] === 5 && byLabel["value first"] === 20 && byLabel["value last"] === 40,
    `evidence 步骤读数漂移：${JSON.stringify(byLabel)}`);

  // 结果可复核：同输入两次逐字段一致；越界数据点名拒绝且不产出 value。
  const second = call("post", "/api/securities-trading/quant/tools/compute_sma", { body: input, user });
  assert(JSON.stringify(second.body) === JSON.stringify(first.body), "同输入两次调用必须逐字段一致");
  const future = call("post", "/api/securities-trading/quant/tools/compute_sma", {
    body: { ...input, as_of: "2026-01-03" },
    user,
  });
  assert(future.statusCode === 400 && future.body?.error?.code === "FUTURE_DATA"
    && String(future.body.error.message).includes("2026-01-04"),
    `晚于 as_of 的数据须点名拒绝：${future.statusCode} ${JSON.stringify(future.body)}`);
  assert(!("value" in (future.body ?? {})), "越界拒绝不得带伪造 value");

  return `compute_sma(window=3) → value [null,null,20,30,40]、warmup=2、params.window=3；`
    + `evidence 3 条(value length/first/last，source=fd-quant:compute_sma(window=3))；`
    + `caller 来自注入上下文 quant@example.com，两次调用逐字段一致，越界数据 400 点名 2026-01-04`;
}

function quantToolsAcc6() {
  const call = quantRouteHarness();
  const res = call("get", "/api/securities-trading/quant/tools", {
    headers: { "x-forwarded-email": "reader@example.com" },
  });
  assert(res.statusCode === 200 && res.body?.ok === true,
    `工具清单读取失败：${res.statusCode} ${JSON.stringify(res.body)}`);
  const tools = res.body.tools;
  assert(Array.isArray(tools) && tools.length >= 1, "工具清单必须可读且非空");
  const names = tools.map((t) => t.name);
  assert(names.includes("compute_sma"), `工具清单缺 compute_sma：${names.join(",")}`);
  assert(JSON.stringify(res.body.tool_names) === JSON.stringify(names), "tool_names 与 tools 不一致");
  const sma = tools.find((t) => t.name === "compute_sma");
  for (const key of ["name", "group", "description", "params", "evidence_steps", "evidence_semantics"]) {
    assert(sma[key] !== undefined, `工具说明缺字段 ${key}`);
  }
  assert(sma.params?.window?.default === 20 && sma.params?.as_of?.required === true, "compute_sma 参数说明漂移");
  assert(JSON.stringify(sma.evidence_semantics.fields)
    === JSON.stringify(["evidence_id", "label", "value", "unit", "as_of", "source"]),
    "evidence 六字段语义漂移");
  assert(String(sma.evidence_semantics.source_example).includes("fd-quant:compute_sma(window=20)"),
    "evidence 语义须点明参数随 source 回带");

  // 与真实登记文件对表：两种计数读数确实并存；清单原样带出、不裁决。
  const domains = JSON.parse(fs.readFileSync(DOMAINS_FILE, "utf8"));
  const entry = (domains.domains ?? []).find((d) => d.id === "securities-trading");
  const domainsTools = entry?.dossier?.included?.tools ?? entry?.included?.tools;
  assert(domainsTools === 52, `domains.json tools 读数应为 52：${domainsTools}`);
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "market-catalog.json"), "utf8"));
  const quantEntry = (catalog.mcpServers ?? []).find((s) => s?.name === "fd-quant");
  assert(quantEntry && String(quantEntry.description).includes("58 commercial tools"),
    `market-catalog fd-quant 计数读数应含「58 commercial tools」：${quantEntry?.description}`);
  const readings = res.body.catalog_readings;
  assert(readings?.domains_json_tools === 52 && readings?.market_catalog_description === "58 commercial tools",
    `清单须原样带出两种计数读数：${JSON.stringify(readings)}`);
  assert(readings.conflict === true && readings.adjudicated === false,
    "清单不得裁决 52 vs 58 计数冲突");

  return `工具清单可读（${names.join(", ")}；params/evidence 语义齐全）；`
    + `domains.json tools=52 与 market-catalog「58 commercial tools」两读并存且 adjudicated=false，不裁决计数`;
}

// ── us-sec-order-history 场景 ──────────────────────────────────────────────
function orderHistoryAcc1() {
  const ledger = new PaperLimitOrderLedger({ accountId: "pt-oh", startingCash: "100000" });
  const call = limitOrderRouteHarness(ledger);
  const quote = call("post", "/api/securities-trading/paper/quotes", {
    symbol: "600519", price: "10.5", quantity: 100, ts: "2026-12-28T01:00:00Z",
  });
  assert(quote.statusCode === 200, "行情写入失败");
  const placed = call("post", "/api/securities-trading/paper/limit-orders", {
    order_id: "oh-story-1", symbol: "600519", side: "BUY", quantity: 100, price: "9.5", fee: "5", ts: "2026-12-28T01:01:00Z",
  });
  assert(placed.statusCode === 200 && placed.body.order.status === "PENDING", `挂单失败：${JSON.stringify(placed.body)}`);

  const whileOpen = call("get", "/api/securities-trading/paper/order-history/oh-story-1");
  assert(whileOpen.statusCode === 200 && whileOpen.body.ok === true, "挂单期间回查失败");
  assert(whileOpen.body.order.status === "PENDING" && whileOpen.body.order.terminal === false
    && whileOpen.body.order.lifecycle.length === 1 && whileOpen.body.order.lifecycle[0].type === "PLACE",
    `挂单期间生命周期漂移：${JSON.stringify(whileOpen.body.order)}`);

  const cancelled = call("post", "/api/securities-trading/paper/limit-orders/oh-story-1/cancel", {
    ts: "2026-12-28T02:00:00Z",
  });
  assert(cancelled.statusCode === 200 && cancelled.body.order.status === "CANCELLED", "撤单失败");

  const res = call("get", "/api/securities-trading/paper/order-history/oh-story-1");
  assert(res.statusCode === 200 && res.body.ok === true, `回查失败：${JSON.stringify(res.body)}`);
  const order = res.body.order;
  assert(order.schema === "securities-order-history/1" && order.order_id === "oh-story-1", "回查订单标识漂移");
  assert(order.status === "CANCELLED" && order.status_label === "已撤", `终态漂移：${order.status}/${order.status_label}`);
  assert(order.terminal === true && order.terminal_status === "CANCELLED", "终态标记漂移");
  const lifecycle = order.lifecycle;
  assert(lifecycle.length === 2, `生命周期事件数漂移：${lifecycle.length}`);
  assert(JSON.stringify(lifecycle.map((e) => [e.index, e.type, e.type_label, e.status_before, e.status, e.status_label, e.ts]))
    === JSON.stringify([
      [1, "PLACE", "提交", null, "PENDING", "待成交", "2026-12-28T01:01:00Z"],
      [2, "CANCEL", "撤单", "PENDING", "CANCELLED", "已撤", "2026-12-28T02:00:00Z"],
    ]), `生命周期各状态/时间戳漂移：${JSON.stringify(lifecycle.map((e) => [e.type, e.status, e.ts]))}`);
  const tsList = lifecycle.map((e) => Date.parse(e.ts));
  assert(tsList.every((ms, i) => Number.isFinite(ms) && (i === 0 || ms > tsList[i - 1])), "生命周期时间戳必须严格递增");
  assert(lifecycle[0].detail.price === "9.5" && lifecycle[0].detail.quantity === "100"
    && lifecycle[0].detail.reserved_cash_delta === "955", "提交事件明细漂移");
  assert(lifecycle[1].detail.released_cash === "955" && lifecycle[1].detail.cancelled_quantity === "100",
    "撤单事件明细漂移");

  const range = call("get", "/api/securities-trading/paper/order-history?from=2026-12-28T00:00:00Z&to=2026-12-28T23:59:59Z");
  assert(range.statusCode === 200 && range.body.total === 1 && range.body.orders.length === 1
    && range.body.orders[0].order_id === "oh-story-1", "时间范围回查未命中该订单");
  assert(JSON.stringify(range.body.orders[0].lifecycle) === JSON.stringify(lifecycle),
    "范围回查返回的生命周期必须与单笔回查一致");

  const ghost = call("get", "/api/securities-trading/paper/order-history/ghost-oh");
  assert(ghost.statusCode === 404 && ghost.body.error.code === "ORDER_NOT_FOUND", "未知订单必须 404 ORDER_NOT_FOUND");

  return `限价单 oh-story-1（买 9.5×100 fee 5，冻结 955）提交→挂单 PENDING 待成交（挂单期间回查 terminal=false）`
    + ` → 撤单 CANCELLED 已撤释放 955：回查生命周期 [PLACE 提交 @2026-12-28T01:01:00Z → CANCEL 撤单 @2026-12-28T02:00:00Z]`
    + ` 状态序列 PENDING→CANCELLED 时间戳严格递增，终态已撤销；范围回查同形，未知订单 404`;
}

function orderHistoryAcc2() {
  const ledger = new PaperLimitOrderLedger({ accountId: "pt-oh", startingCash: "100000" });
  const call = limitOrderRouteHarness(ledger);
  const place = (order_id, ts) => {
    const res = call("post", "/api/securities-trading/paper/limit-orders", {
      order_id, symbol: "600519", side: "BUY", quantity: 10, price: "9.0", fee: "1", ts,
    });
    assert(res.statusCode === 200 && res.body.order.status === "PENDING", `挂单 ${order_id} 失败：${JSON.stringify(res.body)}`);
  };
  const cancel = (order_id, ts) => {
    const res = call("post", `/api/securities-trading/paper/limit-orders/${order_id}/cancel`, { ts });
    assert(res.statusCode === 200 && res.body.order.status === "CANCELLED", `撤单 ${order_id} 失败：${JSON.stringify(res.body)}`);
  };
  place("oh-d1-a", "2026-12-26T01:00:00Z");
  place("oh-span", "2026-12-26T02:00:00Z");
  place("oh-d1-b", "2026-12-26T03:00:00Z");
  cancel("oh-d1-b", "2026-12-26T04:00:00Z");
  place("oh-d2-a", "2026-12-27T01:00:00Z");
  place("oh-d2-b", "2026-12-27T02:00:00Z");
  cancel("oh-d2-b", "2026-12-27T03:00:00Z");
  place("oh-d3-a", "2026-12-28T01:00:00Z");
  place("oh-d3-b", "2026-12-28T03:00:00Z");
  cancel("oh-d3-b", "2026-12-28T04:00:00Z");
  cancel("oh-span", "2026-12-28T02:00:00Z");

  const rangeQuery = (extra) =>
    call("get", `/api/securities-trading/paper/order-history?from=2026-12-26T00:00:00Z&to=2026-12-28T23:59:59Z&page_size=2${extra}`);

  const pages = [];
  const collected = [];
  for (let page = 1; page <= 4; page += 1) {
    const res = rangeQuery(`&page=${page}`);
    assert(res.statusCode === 200 && res.body.ok === true, `分页回查第 ${page} 页失败`);
    assert(res.body.total === 7 && res.body.total_pages === 4,
      `第 ${page} 页总量不可见/漂移：${res.body.total}/${res.body.total_pages}`);
    assert(res.body.has_more === (page < 4), `第 ${page} 页 has_more 漂移`);
    assert(res.body.page === page && res.body.page_size === 2, `第 ${page} 页分页参数漂移`);
    pages.push(res.body.orders.map((o) => o.order_id));
    collected.push(...res.body.orders.map((o) => o.order_id));
  }
  assert(JSON.stringify(pages) === JSON.stringify([
    ["oh-d3-b", "oh-span"],
    ["oh-d3-a", "oh-d2-b"],
    ["oh-d2-a", "oh-d1-b"],
    ["oh-d1-a"],
  ]), `多日分页排序漂移：${JSON.stringify(pages)}`);
  assert(collected.length === 7 && new Set(collected).size === 7, `跨页订单 id 重复：${collected.join(",")}`);
  assert(JSON.stringify([...new Set(collected)].sort())
    === JSON.stringify(["oh-d1-a", "oh-d1-b", "oh-d2-a", "oh-d2-b", "oh-d3-a", "oh-d3-b", "oh-span"]),
    "分页并集必须覆盖全部 7 笔订单");

  const beyond = rangeQuery("&page=99");
  assert(beyond.statusCode === 200 && beyond.body.total === 7 && beyond.body.orders.length === 0
    && beyond.body.has_more === false, "越界页必须返回空页且总量仍可见");

  // 跨日订单 oh-span（day1 提交、day3 撤单）：只查 day3 仍命中（matched_events=1），且返回完整两步生命周期。
  const day3 = call("get", "/api/securities-trading/paper/order-history?from=2026-12-28T00:00:00Z&to=2026-12-28T23:59:59Z");
  assert(day3.statusCode === 200 && day3.body.total === 3
    && JSON.stringify(day3.body.orders.map((o) => o.order_id)) === JSON.stringify(["oh-d3-b", "oh-span", "oh-d3-a"]),
    `单日回查漂移：${JSON.stringify(day3.body.orders?.map((o) => o.order_id))}`);
  const span = day3.body.orders.find((o) => o.order_id === "oh-span");
  assert(span.matched_events === 1 && span.lifecycle.length === 2
    && JSON.stringify(span.lifecycle.map((e) => [e.type, e.status, e.ts])) === JSON.stringify([
      ["PLACE", "PENDING", "2026-12-26T02:00:00Z"],
      ["CANCEL", "CANCELLED", "2026-12-28T02:00:00Z"],
    ]), `跨日订单生命周期不完整：${JSON.stringify(span.lifecycle)}`);

  const day2 = call("get", "/api/securities-trading/paper/order-history?from=2026-12-27T00:00:00Z&to=2026-12-27T23:59:59Z");
  assert(day2.statusCode === 200 && day2.body.total === 2
    && JSON.stringify(day2.body.orders.map((o) => o.order_id)) === JSON.stringify(["oh-d2-b", "oh-d2-a"]),
    "跨多日回查单日切片漂移");

  return `跨三日 7 笔限价单（含跨日订单 oh-span day1 提交/day3 撤单 与多笔当日撤单）：page_size=2 分页 4 页取回`
    + ` [oh-d3-b, oh-span | oh-d3-a, oh-d2-b | oh-d2-a, oh-d1-b | oh-d1-a]，每页 total=7/total_pages=4/has_more 正确，`
    + ` 跨页订单 id 无重复且并集=7 笔；day3 单日回查 total=3 命中跨日 oh-span（matched_events=1，完整 PLACE→CANCEL 两步生命周期）`;
}

// ── us-sec-portfolio-breakdown：持仓按标的与策略双维度拆解 ─────────────────

const BREAKDOWN_MARKS = {
  "600519": { price: "15", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z" },
  "007355": { price: "7.5", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z" },
};
const BREAKDOWN_FILLS = [
  { order_id: "bd-1", symbol: "600519", side: "BUY", quantity: "100", price: "10", fee: "5", strategy: "trend", ts: "2026-12-20T01:00:00Z" },
  { order_id: "bd-2", symbol: "600519", side: "BUY", quantity: "50", price: "12", fee: "3", strategy: "mean-revert", ts: "2026-12-21T01:00:00Z" },
  { order_id: "bd-3", symbol: "007355", side: "BUY", quantity: "200", price: "5", fee: "2", strategy: "trend", ts: "2026-12-22T01:00:00Z" },
  { order_id: "bd-4", symbol: "600519", side: "SELL", quantity: "40", price: "13", fee: "2.08", strategy: "trend", ts: "2026-12-23T01:00:00Z" },
  { order_id: "bd-5", symbol: "007355", side: "BUY", quantity: "100", price: "6", fee: "1.5", strategy: "value", ts: "2026-12-24T01:00:00Z" },
];

// 种子：跨标的（600519/007355）、跨策略（trend/mean-revert/value）的成交全部经 REST 下单
function seedBreakdownRoutes() {
  const ledger = new PaperFillLedger({
    accountId: "pt-bd",
    startingCash: "100000",
    markPriceProvider: ({ symbol }) => BREAKDOWN_MARKS[symbol] ?? null,
  });
  const call = paperRouteHarness(ledger);
  for (const fill of BREAKDOWN_FILLS) {
    const res = call("post", "/api/securities-trading/paper/orders", fill);
    assert(res.statusCode === 200 && res.body?.ok === true,
      `种子成交 ${fill.order_id} 失败：${res.statusCode} ${JSON.stringify(res.body)}`);
    assert(res.body.receipt.strategy === fill.strategy,
      `回执必须带 strategy=${fill.strategy}：${JSON.stringify(res.body.receipt.strategy)}`);
  }
  return { ledger, call };
}

const cents = (v) => Math.round(Number(v) * 100);
const sumCents = (rows, field) => rows.reduce((acc, row) => acc + cents(row[field]), 0);

async function portfolioBreakdownAcc1() {
  const { call } = seedBreakdownRoutes();

  // When：请求持仓拆解
  const res = call("get", "/api/securities-trading/paper/accounts/pt-bd/breakdown");
  assert(res.statusCode === 200 && res.body?.ok === true,
    `持仓拆解失败：${res.statusCode} ${JSON.stringify(res.body)}`);
  const b = res.body;
  assert(b.schema === "securities-portfolio-breakdown/1", `schema 漂移：${b.schema}`);
  assert(b.account_id === "pt-bd", `account_id 漂移：${b.account_id}`);

  // Then 1：按两轴分组的持仓市值与盈亏（逐组数值可核）
  assert(JSON.stringify(b.by_symbol.map((g) => [g.symbol, g.quantity, g.market_value, g.unrealized_pnl, g.realized_pnl, g.fees_total, g.pnl, g.cell_count])) === JSON.stringify([
    ["007355", "300", "2250", "650", "0", "3.5", "646.5", 2],
    ["600519", "110", "1650", "450", "120", "10.08", "559.92", 2],
  ]), `按标的轴分组漂移：${JSON.stringify(b.by_symbol)}`);
  assert(JSON.stringify(b.by_strategy.map((g) => [g.strategy, g.quantity, g.market_value, g.unrealized_pnl, g.realized_pnl, g.fees_total, g.pnl, g.cell_count])) === JSON.stringify([
    ["mean-revert", "50", "750", "150", "0", "3", "147", 1],
    ["trend", "260", "2400", "800", "120", "9.08", "910.92", 2],
    ["value", "100", "750", "150", "0", "1.5", "148.5", 1],
  ]), `按策略轴分组漂移：${JSON.stringify(b.by_strategy)}`);
  assert(b.cells.length === 4, `(symbol × strategy) 格数应为 4：${b.cells.length}`);
  assert(JSON.stringify(b.cells.map((c) => [c.cell_id, c.quantity, c.cost_basis, c.mark_price, c.market_value, c.unrealized_pnl, c.realized_pnl, c.fees_total, c.pnl])) === JSON.stringify([
    ["007355::trend", "200", "1000", "7.5", "1500", "500", "0", "2", "498"],
    ["007355::value", "100", "600", "7.5", "750", "150", "0", "1.5", "148.5"],
    ["600519::mean-revert", "50", "600", "15", "750", "150", "0", "3", "147"],
    ["600519::trend", "60", "600", "15", "900", "300", "120", "7.08", "412.92"],
  ]), `单元格数值漂移：${JSON.stringify(b.cells)}`);

  // Then 2：各组之和 = 账户总额（独立复算，不只看 reconciliation 布尔）
  const account = b.account;
  assert(account.cash_balance === "97306.42" && account.market_value === "3900" && account.equity === "101206.42",
    `账户三项漂移：${JSON.stringify({ cash: account.cash_balance, mv: account.market_value, equity: account.equity })}`);
  assert(account.starting_equity === "100000" && account.total_pnl === "1206.42",
    `期初权益/总盈亏漂移：${JSON.stringify({ starting: account.starting_equity, pnl: account.total_pnl })}`);
  assert(account.unrealized_pnl === "1100" && account.realized_pnl === "120" && account.fees_total === "13.58",
    `盈亏拆分漂移：${JSON.stringify({ unrealized: account.unrealized_pnl, realized: account.realized_pnl, fees: account.fees_total })}`);
  for (const [label, rows] of [["by_symbol", b.by_symbol], ["by_strategy", b.by_strategy], ["cells", b.cells]]) {
    for (const [field, accountField] of [["market_value", "market_value"], ["pnl", "total_pnl"], ["unrealized_pnl", "unrealized_pnl"], ["realized_pnl", "realized_pnl"], ["fees_total", "fees_total"], ["cost_basis", "cost_basis"]]) {
      assert(sumCents(rows, field) === cents(account[accountField]),
        `${label} 之和(${field})=${sumCents(rows, field)} ≠ 账户 ${accountField}=${account[accountField]}`);
    }
  }
  assert(cents(account.cash_balance) + cents(account.market_value) === cents(account.equity),
    "现金 + 持仓市值 ≠ 账户权益");
  assert(cents(account.equity) - cents(account.starting_equity) === cents(account.total_pnl),
    "权益 − 期初权益 ≠ 总盈亏");
  assert(cents(account.unrealized_pnl) + cents(account.realized_pnl) - cents(account.fees_total) === cents(account.total_pnl),
    "未实现 + 已实现 − 手续费 ≠ 总盈亏");
  assert(b.reconciliation?.ok === true && b.reconciliation.errors.length === 0,
    `对账必须自洽：${JSON.stringify(b.reconciliation?.errors)}`);

  // 与只读账户摘要同源：成本口径权益 = summary.account.equity，持仓数量一致
  const summary = call("get", "/api/securities-trading/paper/accounts/pt-bd");
  assert(summary.statusCode === 200 && summary.body.account.equity === account.cost_equity,
    `摘要 equity=${summary.body?.account?.equity} ≠ 拆解 cost_equity=${account.cost_equity}`);
  assert(JSON.stringify(summary.body.positions.map((p) => [p.symbol, p.quantity])) === JSON.stringify([["007355", "300"], ["600519", "110"]]),
    `摘要持仓与按标的轴不一致：${JSON.stringify(summary.body.positions)}`);

  // 负例：篡改按策略组市值 → 对账具名报错（对账自洽不是空口号）
  const tampered = structuredClone(b);
  tampered.by_strategy[0].market_value = "9999";
  const rec = reconcilePortfolioBreakdown(tampered);
  assert(rec.ok === false && rec.errors.some((e) => e.code === "STRATEGY_GROUP_MISMATCH"),
    `篡改策略组后对账必须报 STRATEGY_GROUP_MISMATCH：${JSON.stringify(rec.errors)}`);

  return `跨 2 标的 × 3 策略共 5 笔成交 → 4 个 (symbol×strategy) 格；按标的 007355/600519 与按策略`
    + ` mean-revert/trend/value 两轴分组市值合计 2250+1650=2400+750+750=3900=account.market_value，`
    + ` 盈亏合计 646.5+559.92=910.92+147+148.5=1206.42=account.total_pnl；`
    + ` 现金 97306.42 + 市值 3900 = 权益 101206.42，权益−期初 100000=1206.42，reconciliation.ok=true；`
    + ` 篡改策略组市值被 reconcilePortfolioBreakdown 具名拒绝（STRATEGY_GROUP_MISMATCH）`;
}

async function portfolioBreakdownAcc2() {
  const { call } = seedBreakdownRoutes();
  const breakdown = call("get", "/api/securities-trading/paper/accounts/pt-bd/breakdown").body;
  assert(breakdown?.ok === true && breakdown.cells.length === 4, "拆解种子失败");
  const target = breakdown.cells.find((c) => c.cell_id === "600519::trend");
  assert(target, "拆解缺少 600519::trend 格");
  assert(target.evidence_path === "/api/securities-trading/paper/accounts/pt-bd/breakdown/cells/600519%3A%3Atrend",
    `格证据路径漂移：${target.evidence_path}`);

  // When：展开该格的计算证据
  const res = call("get", target.evidence_path);
  assert(res.statusCode === 200 && res.body?.ok === true,
    `格证据失败：${res.statusCode} ${JSON.stringify(res.body)}`);
  const ev = res.body;
  assert(ev.kind === "cell_evidence" && ev.schema === "securities-portfolio-breakdown/1",
    `证据 kind/schema 漂移：${ev.kind}/${ev.schema}`);
  assert(JSON.stringify(ev.cell) === JSON.stringify(target), "证据里的 cell 必须与拆解中的格逐字段一致");

  // Then 1：该格的成交明细（只含 600519 × trend；卖出带 cost_removed/realized_pnl）
  assert(JSON.stringify(ev.fills) === JSON.stringify([
    {
      order_id: "bd-1", ts: "2026-12-20T01:00:00Z", side: "BUY", strategy: "trend",
      quantity: "100", price: "10", fee: "5", notional: "1000", cash_delta: "-1005",
      cost_removed: null, realized_pnl: null,
    },
    {
      order_id: "bd-4", ts: "2026-12-23T01:00:00Z", side: "SELL", strategy: "trend",
      quantity: "40", price: "13", fee: "2.08", notional: "520", cash_delta: "517.92",
      cost_removed: "400", realized_pnl: "120",
    },
  ]), `成交明细漂移：${JSON.stringify(ev.fills)}`);

  // Then 2：取价口径（价/来源/时点/引用）
  assert(JSON.stringify(ev.valuation) === JSON.stringify({
    symbol: "600519", price: "15", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z", reference: null,
  }), `取价口径漂移：${JSON.stringify(ev.valuation)}`);

  // Then 3：分步算式可复核（成交汇总 → 成本/已实现 → 取价 → 未实现 → 合计盈亏）
  assert(JSON.stringify(ev.calculation?.steps?.map((s) => s.id)) === JSON.stringify(["fills", "cost_basis", "valuation", "unrealized_pnl", "pnl"]),
    `算式步骤漂移：${JSON.stringify(ev.calculation?.steps?.map((s) => s.id))}`);
  const steps = Object.fromEntries(ev.calculation.steps.map((s) => [s.id, s]));
  for (const step of ev.calculation.steps) {
    assert(typeof step.formula === "string" && step.formula.length > 0, `步骤 ${step.id} 缺 formula`);
  }
  assert(JSON.stringify(steps.fills.result) === JSON.stringify({ buy_notional: "1000", sell_notional: "520", buy_fees: "5", sell_fees: "2.08", fees_total: "7.08" }),
    `成交汇总结果漂移：${JSON.stringify(steps.fills.result)}`);
  assert(JSON.stringify(steps.cost_basis.result) === JSON.stringify({ quantity: "60", cost_basis: "600", avg_cost: "10", realized_pnl: "120" }),
    `成本/已实现结果漂移：${JSON.stringify(steps.cost_basis.result)}`);
  assert(steps.cost_basis.inputs.cost_removed_total === "400", `卖出成本扣除漂移：${steps.cost_basis.inputs.cost_removed_total}`);
  assert(JSON.stringify(steps.valuation.inputs) === JSON.stringify({ mark_price: "15", source: "researcher_mark", as_of: "2026-12-28T08:00:00Z", reference: null }),
    `取价算式输入漂移：${JSON.stringify(steps.valuation.inputs)}`);
  assert(steps.valuation.result.market_value === "900" && steps.unrealized_pnl.result.unrealized_pnl === "300"
    && steps.pnl.result.pnl === "412.92", "市值/未实现/合计盈亏算式结果漂移");

  // 无 provider 的账户：取价口径如实回退最近成交价（source/as_of/reference 都可追）
  const fbLedger = new PaperFillLedger({ accountId: "pt-bd-fb", startingCash: "100000" });
  const fbCall = paperRouteHarness(fbLedger);
  fbCall("post", "/api/securities-trading/paper/orders", BREAKDOWN_FILLS[0]);
  fbCall("post", "/api/securities-trading/paper/orders", BREAKDOWN_FILLS[3]);
  const fb = fbCall("get", "/api/securities-trading/paper/accounts/pt-bd-fb/breakdown").body;
  assert(fb?.ok === true, `无 provider 拆解失败：${JSON.stringify(fb)}`);
  assert(JSON.stringify(fb.valuations) === JSON.stringify([{
    symbol: "600519", price: "13", source: "last_fill_price", as_of: "2026-12-23T01:00:00Z", reference: "order:bd-4",
  }]), `最近成交价取价口径漂移：${JSON.stringify(fb.valuations)}`);
  const fbEv = fbCall("get", fb.cells[0].evidence_path).body;
  assert(fbEv.valuation.source === "last_fill_price" && fbEv.valuation.reference === "order:bd-4"
    && fbEv.calculation.steps.find((s) => s.id === "valuation").inputs.source === "last_fill_price",
    "回退取价口径必须同时出现在 valuation 与算式 valuation 步骤");

  // 负例：未知格 404 CELL_NOT_FOUND；未知账户 404 ACCOUNT_NOT_FOUND
  const missingCell = call("get", "/api/securities-trading/paper/accounts/pt-bd/breakdown/cells/600519%3A%3Anope");
  assert(missingCell.statusCode === 404 && missingCell.body?.error?.code === "CELL_NOT_FOUND",
    `未知格应 404 CELL_NOT_FOUND：${missingCell.statusCode} ${JSON.stringify(missingCell.body)}`);
  const missingAccount = call("get", "/api/securities-trading/paper/accounts/other/breakdown");
  assert(missingAccount.statusCode === 404 && missingAccount.body?.error?.code === "ACCOUNT_NOT_FOUND",
    `未知账户应 404 ACCOUNT_NOT_FOUND：${missingAccount.statusCode}`);

  return `格 600519::trend 证据：2 笔成交（bd-1 BUY 100@10 fee5；bd-4 SELL 40@13 fee2.08 → 成本扣除 400、已实现 120），`
    + ` 取价口径 researcher_mark 15 @ 2026-12-28T08:00:00Z；五步算式给出市值 900、未实现 300、pnl 412.92；`
    + ` 无 provider 账户回退 last_fill_price 13 @ 2026-12-23T01:00:00Z（order:bd-4）；未知格/未知账户 404 具名`;
}

// ── us-sec-reject-reasons 场景 ──────────────────────────────────────────────
async function rejectReasonsAcc1() {
  assert(REJECTION_CODES.INSUFFICIENT_CASH === "INSUFFICIENT_CASH", "拒单原因码词表缺少 INSUFFICIENT_CASH");

  // Given：模拟账户 cash_balance=500 低于买单所需（100×10 + 5 手续费 = 1005）
  const ledger = new PaperFillLedger({ accountId: "pt-rj-1", startingCash: "500" });
  const call = paperRouteHarness(ledger);
  const before = JSON.stringify(ledger.summary());

  // When：提交结构化市价买单
  const rejected = call("post", "/api/securities-trading/paper/orders", {
    order_id: "ord-rj-1", symbol: "600519", side: "BUY", quantity: 100, price: "10", fee: "5",
    ts: "2026-12-29T01:00:00Z",
  });
  assert(rejected.statusCode === 422,
    `余额不足应 422，实际 ${rejected.statusCode} ${JSON.stringify(rejected.body)}`);
  assert(rejected.body?.ok === false, "拒单响应不能 ok=true");
  assert(rejected.body?.error?.code === REJECTION_CODES.INSUFFICIENT_CASH,
    `余额不足原因码漂移：${JSON.stringify(rejected.body?.error)}`);
  assert(String(rejected.body.error.message).includes("余额不足"),
    `拒单说明须含余额不足：${rejected.body.error.message}`);
  assert(rejected.body.error.field === "cash_balance",
    `拒单字段应指向 cash_balance：${JSON.stringify(rejected.body.error)}`);
  assert(!("receipt" in rejected.body) && !("fill" in rejected.body),
    "被拒单响应不得携带 receipt/fill");
  assert(JSON.stringify(ledger.summary()) === before, "被拒买单不得改账户摘要");
  assert(ledger.fills().length === 0 && ledger.receiptFor("ord-rj-1") === null,
    "被拒买单不得入账或生成回执");

  // 只读账户面保持不变
  const account = call("get", "/api/securities-trading/paper/accounts/pt-rj-1");
  assert(account.statusCode === 200 && account.body.account.cash_balance === "500",
    `拒单后账户现金漂移：${JSON.stringify(account.body?.account)}`);
  assert(JSON.stringify(account.body.positions) === "[]" && account.body.fills_count === 0,
    "拒单后持仓/成交数必须不变");
  const fills = call("get", "/api/securities-trading/paper/accounts/pt-rj-1/fills");
  assert(fills.statusCode === 200 && fills.body.fills.length === 0, "拒单后成交列表必须为空");

  // 一句话市价买单同拒（行情源给出报价，但资金校验仍会拒绝该单）
  const sentenceLedger = new PaperFillLedger({
    accountId: "pt-rj-1s", startingCash: "500", quoteProvider: () => ({ price: "10", fee: "5" }),
  });
  const sentenceCall = paperRouteHarness(sentenceLedger);
  const sentenceBefore = JSON.stringify(sentenceLedger.summary());
  const sentenceRejected = sentenceCall("post", "/api/securities-trading/paper/orders", {
    sentence: "买入 100 股 600519", order_id: "ord-rj-1s", ts: "2026-12-29T01:00:30Z",
  });
  assert(sentenceRejected.statusCode === 422
    && sentenceRejected.body?.error?.code === REJECTION_CODES.INSUFFICIENT_CASH,
  `一句话余额不足应 422 INSUFFICIENT_CASH：${sentenceRejected.statusCode} ${JSON.stringify(sentenceRejected.body)}`);
  assert(JSON.stringify(sentenceLedger.summary()) === sentenceBefore, "一句话被拒买单不得改账户");

  // 同一账户改下 10 股 @10 + fee 5 正常成交（现金 500 - 105 = 395），证明是规则拒绝而非系统故障
  const ok = call("post", "/api/securities-trading/paper/orders", {
    order_id: "ord-rj-1-ok", symbol: "600519", side: "BUY", quantity: 10, price: "10", fee: "5",
    ts: "2026-12-29T01:01:00Z",
  });
  assert(ok.statusCode === 200 && ok.body?.receipt?.status === "FILLED",
    `小额买单应正常成交：${ok.statusCode} ${JSON.stringify(ok.body)}`);
  assert(ok.body.summary.account.cash_balance === "395",
    `小额成交后现金漂移：${JSON.stringify(ok.body.summary?.account)}`);

  return `cash_balance=500 低于 100 股 @10+fee5 所需 1005 → 422 INSUFFICIENT_CASH（message 含余额不足、`
    + ` field=cash_balance、无 receipt/fill）；账户摘要/持仓/成交逐字段不变且不入账；`
    + `同一账户 10 股 @10+fee5 正常成交（现金 395）；一句话市价买单同拒`;
}

async function rejectReasonsAcc2() {
  assert(REJECTION_CODES.SYMBOL_NOT_TRADABLE === "SYMBOL_NOT_TRADABLE"
    && REJECTION_CODES.INVALID_QUANTITY === "INVALID_QUANTITY",
  "拒单原因码词表缺少 SYMBOL_NOT_TRADABLE / INVALID_QUANTITY");

  // Given：现金充足账户（默认可交易标的 600519/007355）
  const ledger = new PaperFillLedger({ accountId: "pt-rj-2", startingCash: "100000" });
  const call = paperRouteHarness(ledger);
  const before = JSON.stringify(ledger.summary());

  // When：提交标的不存在的市价买单
  const rejected = call("post", "/api/securities-trading/paper/orders", {
    order_id: "ord-rj-2", symbol: "999999", side: "BUY", quantity: 100, price: "10", fee: "5",
    ts: "2026-12-29T02:00:00Z",
  });
  assert(rejected.statusCode === 422,
    `标的不可交易应 422，实际 ${rejected.statusCode} ${JSON.stringify(rejected.body)}`);
  assert(rejected.body?.ok === false, "拒单响应不能 ok=true");
  assert(rejected.body?.error?.code === REJECTION_CODES.SYMBOL_NOT_TRADABLE,
    `标的原因码漂移：${JSON.stringify(rejected.body?.error)}`);
  assert(String(rejected.body.error.message).includes("标的不可交易")
    && String(rejected.body.error.message).includes("999999"),
  `拒单说明须指明标的不可交易与 999999：${rejected.body.error.message}`);
  assert(rejected.body.error.field === "symbol" && rejected.body.error.symbol === "999999",
    `标的错误必须点名 symbol=999999：${JSON.stringify(rejected.body.error)}`);
  assert(!("receipt" in rejected.body) && !("fill" in rejected.body),
    "被拒单响应不得携带 receipt/fill");
  assert(JSON.stringify(ledger.summary()) === before, "标的不可交易拒单不得改账户摘要");
  assert(ledger.fills().length === 0 && ledger.receiptFor("ord-rj-2") === null,
    "标的不可交易拒单不得入账或生成回执");

  // 一句话未知标的：即使没有行情源也必须先报 SYMBOL_NOT_TRADABLE，而不是 no_quote
  const sentence = call("post", "/api/securities-trading/paper/orders", {
    sentence: "买入 100 股 999999", order_id: "ord-rj-2-sentence", ts: "2026-12-29T02:00:30Z",
  });
  assert(sentence.statusCode === 422
    && sentence.body?.error?.code === REJECTION_CODES.SYMBOL_NOT_TRADABLE,
  `一句话未知标的应 422 SYMBOL_NOT_TRADABLE：${sentence.statusCode} ${JSON.stringify(sentence.body)}`);
  assert(JSON.stringify(ledger.summary()) === before, "一句话未知标的拒单不得改账户");

  // 限价单同一标的：422 SYMBOL_NOT_TRADABLE，且账户/订单/流水不变
  const limitLedger = new PaperLimitOrderLedger({ accountId: "pt-rj-2-lo", startingCash: "100000" });
  const limitCall = limitOrderRouteHarness(limitLedger);
  const limitBefore = JSON.stringify({
    summary: limitCall("get", "/api/securities-trading/paper/limit-orders/summary").body,
    orders: limitCall("get", "/api/securities-trading/paper/limit-orders").body,
  });
  const limit = limitCall("post", "/api/securities-trading/paper/limit-orders", {
    order_id: "ord-rj-2-limit", symbol: "999999", side: "BUY", quantity: 100, price: "10", fee: "5",
    ts: "2026-12-29T02:01:00Z",
  });
  assert(limit.statusCode === 422 && limit.body?.error?.code === REJECTION_CODES.SYMBOL_NOT_TRADABLE,
    `限价未知标的应 422 SYMBOL_NOT_TRADABLE：${limit.statusCode} ${JSON.stringify(limit.body)}`);
  assert(limit.body.error.field === "symbol" && limit.body.error.symbol === "999999",
    `限价标的错误必须点名 symbol=999999：${JSON.stringify(limit.body.error)}`);
  assert(limitLedger.orders().length === 0 && limitLedger.journal().length === 0,
    "标的不可交易限价单不得落单或记账");
  const limitAfter = JSON.stringify({
    summary: limitCall("get", "/api/securities-trading/paper/limit-orders/summary").body,
    orders: limitCall("get", "/api/securities-trading/paper/limit-orders").body,
  });
  assert(limitAfter === limitBefore, "限价标的不可交易拒单不得改账户/订单/流水");

  // 与余额不足、数量不合规的拒绝原因码两两不同
  const lowCash = new PaperFillLedger({ accountId: "pt-rj-2-cash", startingCash: "500" });
  const lowCall = paperRouteHarness(lowCash);
  const poor = lowCall("post", "/api/securities-trading/paper/orders", {
    order_id: "ord-rj-2-cash", symbol: "600519", side: "BUY", quantity: 100, price: "10", fee: "5",
    ts: "2026-12-29T02:02:00Z",
  });
  assert(poor.statusCode === 422 && poor.body?.error?.code === REJECTION_CODES.INSUFFICIENT_CASH,
    `对照余额不足应 422 INSUFFICIENT_CASH：${poor.statusCode} ${JSON.stringify(poor.body)}`);
  const badQty = call("post", "/api/securities-trading/paper/orders", {
    order_id: "ord-rj-2-qty", symbol: "600519", side: "BUY", quantity: 0, price: "10", fee: "5",
    ts: "2026-12-29T02:03:00Z",
  });
  assert(badQty.statusCode === 422 && badQty.body?.error?.code === REJECTION_CODES.INVALID_QUANTITY,
    `对照数量不合规应 422 INVALID_QUANTITY：${badQty.statusCode} ${JSON.stringify(badQty.body)}`);
  assert(badQty.body.error.field === "quantity", "数量拒单必须点名 field=quantity");
  assert(rejected.body.error.code !== poor.body.error.code
    && rejected.body.error.code !== badQty.body.error.code
    && poor.body.error.code !== badQty.body.error.code,
  "标的不可交易/余额不足/数量不合规三种原因码必须两两不同");
  assert(JSON.stringify(ledger.summary()) === before, "对照拒单不得改账户摘要");

  // 可交易标的 600519 仍正常成交（证明系统可用）
  const ok = call("post", "/api/securities-trading/paper/orders", {
    order_id: "ord-rj-2-ok", symbol: "600519", side: "BUY", quantity: 100, price: "10", fee: "5",
    ts: "2026-12-29T02:04:00Z",
  });
  assert(ok.statusCode === 200 && ok.body?.receipt?.status === "FILLED",
    `可交易标的应正常成交：${ok.statusCode} ${JSON.stringify(ok.body)}`);
  assert(ok.body.summary.account.cash_balance === "98995",
    `可交易标的成交后现金漂移：${JSON.stringify(ok.body.summary?.account)}`);

  return `标的 999999 市价单/一句话/限价单均 422 SYMBOL_NOT_TRADABLE（field=symbol 点名 999999、`
    + ` 无 receipt/fill、账户与流水逐字段不变），区别于 INSUFFICIENT_CASH 与 INVALID_QUANTITY（均 422 但码不同）；`
    + `可交易标的 600519 正常成交（现金 98995）`;
}

// ── us-sec-reset-idempotent 场景 ────────────────────────────────────────────
function resetIdempotentAcc1() {
  const ledger = new PaperFillLedger({
    accountId: "paper-demo",
    startingCash: "100000",
    openingPositions: [{ symbol: "007355", quantity: "10", avg_price: "3.81" }],
    demo: true,
  });
  const call = paperRouteHarness(ledger);
  const initial = call("get", "/api/securities-trading/paper/accounts/paper-demo");
  assert(initial.statusCode === 200 && initial.body?.ok === true,
    `读取初始摘要失败：${JSON.stringify(initial)}`);

  // Given：演示账户已有交易流水（2 笔市价成交：买入 + 卖出）
  const buy = call("post", "/api/securities-trading/paper/orders", {
    order_id: "ri-buy-1", symbol: "600519", side: "BUY", quantity: 100, price: "10.5", fee: "5",
    strategy: "trend", ts: "2026-12-27T01:02:03Z",
  });
  assert(buy.statusCode === 200, `演示账户买入失败：${JSON.stringify(buy.body)}`);
  const sell = call("post", "/api/securities-trading/paper/orders", {
    order_id: "ri-sell-1", symbol: "600519", side: "SELL", quantity: 40, price: "11.2", fee: "1.12",
    strategy: "trend", ts: "2026-12-27T02:00:00Z",
  });
  assert(sell.statusCode === 200, `演示账户卖出失败：${JSON.stringify(sell.body)}`);
  const before = call("get", "/api/securities-trading/paper/accounts/paper-demo").body;
  assert(before.fills_count === 2 && before.positions.length === 2 && before.account.cash_balance === "99391.88",
    `演示账户前置流水未建立：${JSON.stringify(before)}`);

  // When：连续执行两次重置
  const r1 = call("post", "/api/securities-trading/paper/accounts/paper-demo/reset", { ts: "2026-12-28T10:00:00Z" });
  const r2 = call("post", "/api/securities-trading/paper/accounts/paper-demo/reset", { ts: "2026-12-28T10:00:01Z" });
  // Then：两次都返回成功，最终摘要等于初始值，无重复初始化痕迹
  assert(r1.statusCode === 200 && r1.body?.ok === true,
    `第一次重置失败：${r1.statusCode} ${JSON.stringify(r1.body)}`);
  assert(r2.statusCode === 200 && r2.body?.ok === true,
    `第二次重置失败：${r2.statusCode} ${JSON.stringify(r2.body)}`);
  assert(r1.body.schema === "securities-account-reset/1" && r2.body.schema === "securities-account-reset/1",
    "复位回执 schema 漂移");
  assert(r1.body.reconciliation?.ok === true && r2.body.reconciliation?.ok === true,
    `复位后对账失败：${JSON.stringify([r1.body.reconciliation, r2.body.reconciliation])}`);
  assert(JSON.stringify(r1.body.before) === JSON.stringify({
    account: before.account,
    positions: before.positions,
    last_fill: before.last_fill,
    fills_count: before.fills_count,
  }), "第一次复位 before 应等于复位前摘要");
  assert(JSON.stringify(r1.body.cleared) === JSON.stringify({ positions: 2, fills: 2, orders: 2 }),
    `第一次复位 cleared 漂移：${JSON.stringify(r1.body.cleared)}`);
  assert(JSON.stringify(r2.body.cleared) === JSON.stringify({ positions: 1, fills: 0, orders: 0 }),
    `第二次复位 cleared 应为只剩期初持仓 1（无残留流水）：${JSON.stringify(r2.body.cleared)}`);
  assert(JSON.stringify(r2.body.before) === JSON.stringify(r1.body.after),
    "第二次复位前摘要应等于第一次复位后摘要");
  assert(JSON.stringify(r2.body.after) === JSON.stringify(r1.body.after),
    `两次复位的最终摘要不一致：${JSON.stringify(r2.body.after)} vs ${JSON.stringify(r1.body.after)}`);

  const after = call("get", "/api/securities-trading/paper/accounts/paper-demo");
  assert(after.statusCode === 200 && JSON.stringify(after.body) === JSON.stringify(initial.body),
    `重置后摘要不等于初始值：${JSON.stringify(after.body)} vs ${JSON.stringify(initial.body)}`);
  assert(after.body.positions.length === 1 && after.body.positions[0].quantity === "10",
    `期初持仓被重复初始化：${JSON.stringify(after.body.positions)}`);
  assert(after.body.account.cash_balance === "100000" && after.body.account.open_positions === 1,
    `重置后现金/持仓数未回初始值：${JSON.stringify(after.body.account)}`);
  assert(after.body.fills_count === 0 && after.body.last_fill === null,
    `重置后成交未清空：${JSON.stringify({ fills_count: after.body.fills_count, last_fill: after.body.last_fill })}`);
  const fills = call("get", "/api/securities-trading/paper/accounts/paper-demo/fills").body;
  assert(Array.isArray(fills.fills) && fills.fills.length === 0, `重置后仍残留成交：${JSON.stringify(fills)}`);
  const oldReceipt = call("get", "/api/securities-trading/paper/orders/ri-buy-1/receipt");
  assert(oldReceipt.statusCode === 404, `重置后旧回执应消失：${oldReceipt.statusCode}`);

  // 重置后可继续复用：下一笔订单序号回到初始 000001，且对账通过
  const next = call("post", "/api/securities-trading/paper/orders", {
    symbol: "600519", side: "BUY", quantity: 10, price: "10", fee: "1", ts: "2026-12-28T10:01:00Z",
  });
  assert(next.statusCode === 200 && next.body.receipt?.order_id === "ord-paper-demo-000001",
    `重置后复用序号未回初始：${JSON.stringify(next.body?.receipt)}`);
  const rec = call("get", "/api/securities-trading/paper/accounts/paper-demo/reconciliation").body;
  assert(rec.ok === true, `重置后继续下单对账失败：${JSON.stringify(rec.reconciliation?.errors)}`);

  return `演示账户 2 笔成交流水（BUY 100@10.5 fee5 → SELL 40@11.2 fee1.12，现金 99391.88）→ 连续两次`
    + ` POST reset 均 200；最终摘要与初始值逐字段一致（现金 100000、期初持仓 007355×10 单份、`
    + `fills_count=0、last_fill=null）、成交清空且无重复初始化痕迹；复位后下一笔订单序号回到`
    + ` ord-paper-demo-000001，对账通过`;
}

function resetNonDemoAcc2() {
  const ledger = new PaperFillLedger({ accountId: "pt-live", startingCash: "100000" });
  const call = paperRouteHarness(ledger);
  const placed = call("post", "/api/securities-trading/paper/orders", {
    order_id: "ri-live-1", symbol: "600519", side: "BUY", quantity: 100, price: "10.5", fee: "5",
    ts: "2026-12-27T01:02:03Z",
  });
  assert(placed.statusCode === 200, `非演示账户下单失败：${JSON.stringify(placed.body)}`);
  const beforeAccount = call("get", "/api/securities-trading/paper/accounts/pt-live").body;
  const beforeFills = call("get", "/api/securities-trading/paper/accounts/pt-live/fills").body;

  // When：非演示账户请求重置
  const res = call("post", "/api/securities-trading/paper/accounts/pt-live/reset", { ts: "2026-12-28T10:00:00Z" });
  // Then：被拒绝，账户无变化
  assert(res.statusCode === 403 && res.body?.ok === false,
    `非演示账户重置应 403：${res.statusCode} ${JSON.stringify(res.body)}`);
  assert(res.body.error?.code === "RESET_NOT_ALLOWED" && res.body.error?.field === "accountId",
    `拒绝码漂移：${JSON.stringify(res.body.error)}`);
  const afterAccount = call("get", "/api/securities-trading/paper/accounts/pt-live").body;
  const afterFills = call("get", "/api/securities-trading/paper/accounts/pt-live/fills").body;
  assert(JSON.stringify(afterAccount) === JSON.stringify(beforeAccount), "被拒重置后账户摘要变化");
  assert(JSON.stringify(afterFills) === JSON.stringify(beforeFills), "被拒重置后成交流水变化");
  assert(call("get", "/api/securities-trading/paper/orders/ri-live-1/receipt").statusCode === 200,
    "被拒重置后原回执应仍可读");
  assert(ledger.reconcile().ok === true, "被拒重置后对账应仍通过");

  // 旁证：未知账户重置 404 ACCOUNT_NOT_FOUND，不误报 RESET_NOT_ALLOWED
  const missing = call("post", "/api/securities-trading/paper/accounts/nope/reset");
  assert(missing.statusCode === 404 && missing.body?.error?.code === "ACCOUNT_NOT_FOUND",
    `未知账户重置应 404 ACCOUNT_NOT_FOUND：${missing.statusCode} ${JSON.stringify(missing.body)}`);

  return `非演示账户 pt-live 已有 1 笔成交后请求重置 → HTTP 403 RESET_NOT_ALLOWED（field=accountId）；`
    + `摘要/成交/回执与请求前逐字段一致，对账仍通过；未知账户重置 404 ACCOUNT_NOT_FOUND`;
}

// ── us-sec-reset-demo 场景 ──────────────────────────────────────────────────
// acc-sec-7：Given 演示账户已有持仓与成交（demo.sample 实录，web/public/domains.json）；
// When POST /api/securities-trading/paper/accounts/{id}/reset（对应蓝图点名的
// POST /api/v1/accounts/{id}/reset 的仓内账本 REST 面）；Then 一键清空持仓与现金回初始值，
// 复位回执可对账，复位后账户可继续演（演示账户可复用）。
function resetDemoAcc7() {
  const entry = loadEntry();
  const { body: demo } = receiptOf(entry);
  const demoPosition = demo.positions[0];
  const demoFill = demo.last_fill;

  // Given：演示账户 pt-trial 已有与 demo.sample 同状态的持仓与成交（期初现金 100000、期初无持仓）
  const startingCash = "100000";
  const ledger = new PaperFillLedger({ accountId: "pt-trial", startingCash, demo: true });
  const call = paperRouteHarness(ledger);
  const seedFills = [
    // 两笔无手续费买入喂成 demo.sample 的同一状态：007355 ×7904 @ 3.81020243，最近成交 BUY 7894 @ 3.81
    { order_id: "demo-seed-1", symbol: "007355", side: "BUY", quantity: 10, price: "3.97", fee: "0", ts: "2026-10-25T07:04:06Z" },
    { order_id: "demo-seed-2", symbol: "007355", side: "BUY", quantity: 7894, price: "3.81", fee: "0", ts: demoFill.ts },
  ];
  for (const fill of seedFills) {
    const seeded = call("post", "/api/securities-trading/paper/orders", fill);
    assert(seeded.statusCode === 200 && seeded.body?.receipt?.status === "FILLED",
      `演示账户种子成交 ${fill.order_id} 失败：${seeded.statusCode} ${JSON.stringify(seeded.body)}`);
  }
  const before = call("get", "/api/securities-trading/paper/accounts/pt-trial");
  assert(before.statusCode === 200, `演示账户摘要读取失败：${before.statusCode}`);
  assert(Number(before.body.account.cash_balance) === Number(demo.account.cash_balance),
    `复位前现金应等于 demo.sample：${before.body.account.cash_balance} vs ${demo.account.cash_balance}`);
  assert(Number(before.body.account.equity) === Number(demo.account.equity),
    `复位前权益应等于 demo.sample：${before.body.account.equity} vs ${demo.account.equity}`);
  assert(before.body.account.open_positions === demo.account.open_positions,
    `复位前持仓数应等于 demo.sample：${before.body.account.open_positions}`);
  assert(before.body.positions.length === 1
    && before.body.positions[0].symbol === demoPosition.symbol
    && before.body.positions[0].quantity === String(demoPosition.quantity)
    && before.body.positions[0].avg_price === String(demoPosition.avg_price),
  `复位前持仓应与 demo.sample 一致：${JSON.stringify(before.body.positions)}`);
  assert(before.body.fills_count === 2, `复位前成交数应为 2：${before.body.fills_count}`);
  const lastFill = before.body.last_fill;
  assert(lastFill?.symbol === demoFill.symbol && lastFill?.side === demoFill.side
    && lastFill?.quantity === String(demoFill.quantity)
    && Number(lastFill?.price) === Number(demoFill.price)
    && lastFill?.ts === demoFill.ts,
  `复位前最近成交应与 demo.sample 一致：${JSON.stringify(lastFill)}`);

  // When：POST 一键复位
  const resetAt = "2026-12-29T01:00:00Z";
  const res = call("post", "/api/securities-trading/paper/accounts/pt-trial/reset", { ts: resetAt });
  assert(res.statusCode === 200 && res.body?.ok === true,
    `一键复位应成功：${res.statusCode} ${JSON.stringify(res.body)}`);
  const receipt = res.body;
  assert(receipt.schema === "securities-account-reset/1", `复位回执 schema 漂移：${receipt.schema}`);
  assert(receipt.account_id === "pt-trial" && receipt.reset_at === resetAt,
    `复位回执账户/时间漂移：${JSON.stringify({ account_id: receipt.account_id, reset_at: receipt.reset_at })}`);
  assert(JSON.stringify(receipt.cleared) === JSON.stringify({ positions: 1, fills: 2, orders: 2 }),
    `复位清理计数漂移：${JSON.stringify(receipt.cleared)}`);
  assert(JSON.stringify(receipt.before) === JSON.stringify({
    account: before.body.account,
    positions: before.body.positions,
    last_fill: before.body.last_fill,
    fills_count: before.body.fills_count,
  }), "复位回执 before 必须与复位前账户摘要逐字段一致");

  // Then：一键清空持仓与现金回初始值（现金/权益 100000，无持仓、无成交、对账自洽）
  const after = receipt.after;
  assert(after?.account?.cash_balance === startingCash,
    `复位后现金未回初始值：${after?.account?.cash_balance}`);
  assert(after.account.equity === startingCash,
    `复位后权益未回初始值：${after.account.equity}`);
  assert(after.account.open_positions === 0,
    `复位后持仓数未清零：${after.account.open_positions}`);
  assert(Array.isArray(after.positions) && after.positions.length === 0,
    `复位后持仓未清空：${JSON.stringify(after.positions)}`);
  assert(after.fills_count === 0 && after.last_fill === null,
    `复位后成交未清空：fills_count=${after.fills_count}`);
  assert(receipt.reconciliation?.ok === true && (receipt.reconciliation.errors ?? []).length === 0,
    `复位后对账未通过：${JSON.stringify(receipt.reconciliation?.errors)}`);

  // 只读面回读同源：摘要/成交/旧回执/对账/拆解都回到初始态
  const account = call("get", "/api/securities-trading/paper/accounts/pt-trial");
  assert(account.statusCode === 200
    && JSON.stringify(account.body.account) === JSON.stringify(after.account)
    && JSON.stringify(account.body.positions) === JSON.stringify(after.positions)
    && account.body.last_fill === null && account.body.fills_count === 0,
  `复位后摘要未回初始态：${JSON.stringify(account.body)}`);
  const fills = call("get", "/api/securities-trading/paper/accounts/pt-trial/fills");
  assert(fills.statusCode === 200 && Array.isArray(fills.body.fills) && fills.body.fills.length === 0,
    `复位后成交列表未清空：${JSON.stringify(fills.body)}`);
  const oldReceipt = call("get", "/api/securities-trading/paper/orders/demo-seed-2/receipt");
  assert(oldReceipt.statusCode === 404, `复位后旧成交回执应不可读：${oldReceipt.statusCode}`);
  const reconciliation = call("get", "/api/securities-trading/paper/accounts/pt-trial/reconciliation");
  assert(reconciliation.statusCode === 200
    && reconciliation.body.reconciliation.errors.some((e) => e.code === "NO_RECEIPTS")
    && reconciliation.body.reconciliation.cash.actual === startingCash
    && reconciliation.body.reconciliation.positions.length === 0,
  `复位后对账端点未回初始态：${JSON.stringify(reconciliation.body?.reconciliation)}`);
  const breakdown = call("get", "/api/securities-trading/paper/accounts/pt-trial/breakdown");
  assert(breakdown.statusCode === 200
    && breakdown.body.account.cash_balance === startingCash
    && breakdown.body.account.market_value === "0"
    && breakdown.body.cells.length === 0
    && breakdown.body.reconciliation.ok === true,
  `复位后持仓拆解未回空账户：${JSON.stringify(breakdown.body?.account)}`);

  // 复位对账不是空口号：篡改后的摘要被 reconcileAccountReset 具名抓住
  const tampered = structuredClone(after);
  tampered.account.cash_balance = before.body.account.cash_balance;
  tampered.account.open_positions = before.body.account.open_positions;
  tampered.positions = before.body.positions;
  const tamperRec = reconcileAccountReset({ summary: tampered, startingCash, openingPositions: [] });
  assert(tamperRec.ok === false
    && tamperRec.errors.some((e) => e.code === "RESET_CASH_MISMATCH")
    && tamperRec.errors.some((e) => e.code === "RESET_POSITIONS_MISMATCH"),
  `篡改复位后摘要应被具名拒绝：${JSON.stringify(tamperRec.errors)}`);

  // 可复用：复位后可重新下单继续演，订单序号从 1 重新起算
  const replay = call("post", "/api/securities-trading/paper/orders", {
    symbol: "007355", side: "BUY", quantity: 100, price: "10", fee: "5", ts: "2026-12-29T01:01:00Z",
  });
  assert(replay.statusCode === 200 && replay.body?.receipt?.status === "FILLED",
    `复位后重新下单失败：${replay.statusCode} ${JSON.stringify(replay.body)}`);
  assert(replay.body.receipt.order_id === "ord-pt-trial-000001",
    `复位后订单序号应从 1 重新起算：${replay.body.receipt.order_id}`);
  assert(replay.body.summary.account.cash_balance === "98995" && replay.body.summary.fills_count === 1,
    `复位后重新下单未按初始现金入账：${JSON.stringify(replay.body.summary?.account)}`);

  // 旁证：未知账户复位 404 ACCOUNT_NOT_FOUND
  const unknown = call("post", "/api/securities-trading/paper/accounts/other/reset", {});
  assert(unknown.statusCode === 404 && unknown.body?.error?.code === "ACCOUNT_NOT_FOUND",
    `未知账户复位应 404 ACCOUNT_NOT_FOUND：${unknown.statusCode} ${JSON.stringify(unknown.body)}`);

  return `演示账户 pt-trial 复位前：持仓 007355×${demoPosition.quantity} @${demoPosition.avg_price}、`
    + `${before.body.fills_count} 笔成交（BUY ${demoFill.quantity} @ ${demoFill.price}）、现金 ${before.body.account.cash_balance}（与 demo.sample 一致）；`
    + `POST /accounts/pt-trial/reset → 200（schema=securities-account-reset/1，cleared={positions:1,fills:2,orders:2}），`
    + `持仓清空、现金/权益回初始值 ${startingCash}、fills_count=0、last_fill=null、reconciliation.ok=true；`
    + `旧回执 404、拆解空账户；复位后重新下单 ord-pt-trial-000001 现金 98995（演示账户可复用）；未知账户 404`;
}

const CHECKS = {
  "us-sec-account-summary.acc-sec-1": accountSummaryAcc1,
  "us-sec-account-summary.acc-sec-2": publicFaceAcc2,
  "us-sec-deterministic-replay.acc-sec-replay-1": deterministicReplayAcc1,
  "us-sec-deterministic-replay.acc-sec-replay-2": deterministicReplayAcc2,
  "us-sec-fill-receipt.acc-sec-fr-1": fillReceiptAcc1,
  "us-sec-fill-receipt.acc-sec-fr-2": fillReceiptAcc2,
  "us-sec-market-order.acc-sec-3": marketOrderAcc3,
  "us-sec-market-order.acc-sec-4": marketOrderNoQuoteAcc4,
  "us-sec-limit-order.acc-sec-limit-1": limitOrderAcc1,
  "us-sec-limit-order.acc-sec-limit-2": limitOrderAcc2,
  "us-sec-limit-order.acc-sec-limit-3": limitOrderAcc3,
  "us-sec-quant-evidence.acc-sec-5": quantEvidenceAcc5,
  "us-sec-quant-evidence.acc-sec-6": quantToolsAcc6,
  "us-sec-order-history.acc-sec-oh-1": orderHistoryAcc1,
  "us-sec-order-history.acc-sec-oh-2": orderHistoryAcc2,
  "us-sec-portfolio-breakdown.acc-sec-bd-1": portfolioBreakdownAcc1,
  "us-sec-portfolio-breakdown.acc-sec-bd-2": portfolioBreakdownAcc2,
  "us-sec-reject-reasons.acc-sec-rj-1": rejectReasonsAcc1,
  "us-sec-reject-reasons.acc-sec-rj-2": rejectReasonsAcc2,
  "us-sec-reset-idempotent.acc-sec-ri-1": resetIdempotentAcc1,
  "us-sec-reset-idempotent.acc-sec-ri-2": resetNonDemoAcc2,
  "us-sec-reset-demo.acc-sec-7": resetDemoAcc7,
};

if (all) {
  let failed = false;
  for (const [key, check] of Object.entries(CHECKS)) {
    const [s, sc] = key.split(".");
    try {
      const detail = await check();
      console.log(`pass ${s}.${sc}: ${detail}`);
    } catch (err) {
      failed = true;
      console.error(err?.message || String(err));
    }
  }
  process.exit(failed ? 1 : 0);
}

const check = CHECKS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}`);
  process.exit(2);
}
try {
  const detail = await check();
  console.log(`pass ${story}.${scenario}: ${detail}`);
} catch (err) {
  console.error(err?.message || String(err));
  process.exit(1);
}