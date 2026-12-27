#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// securities-trading 故事场景判据（us-sec-account-summary / us-sec-deterministic-replay /
// us-sec-fill-receipt）。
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
//
// 用法：node scripts/test-securities-trading-stories.mjs --story us-sec-account-summary --scenario acc-sec-1
//      node scripts/test-securities-trading-stories.mjs --story us-sec-deterministic-replay --scenario acc-sec-replay-1
//      node scripts/test-securities-trading-stories.mjs --story us-sec-fill-receipt --scenario acc-sec-fr-1
//      node scripts/test-securities-trading-stories.mjs --all

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PaperTradingBoardAdapter } from "../lib/board-adapters.js";
import { MarketDataArchive, ReplayDataMissingError, replayStrategy } from "../lib/securities-replay.js";
import { PaperFillLedger, reconcileFillReceipts } from "../lib/securities-fill-receipt.js";
import { registerSecuritiesReplayRoutes } from "../server/routes/securities-replay.js";
import { registerSecuritiesFillReceiptRoutes } from "../server/routes/securities-fill-receipts.js";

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

const CHECKS = {
  "us-sec-account-summary.acc-sec-1": accountSummaryAcc1,
  "us-sec-account-summary.acc-sec-2": publicFaceAcc2,
  "us-sec-deterministic-replay.acc-sec-replay-1": deterministicReplayAcc1,
  "us-sec-deterministic-replay.acc-sec-replay-2": deterministicReplayAcc2,
  "us-sec-fill-receipt.acc-sec-fr-1": fillReceiptAcc1,
  "us-sec-fill-receipt.acc-sec-fr-2": fillReceiptAcc2,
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