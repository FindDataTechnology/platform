#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// securities-trading 故事场景判据（us-sec-account-summary / us-sec-deterministic-replay）。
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
//
// 用法：node scripts/test-securities-trading-stories.mjs --story us-sec-account-summary --scenario acc-sec-1
//      node scripts/test-securities-trading-stories.mjs --story us-sec-deterministic-replay --scenario acc-sec-replay-1
//      node scripts/test-securities-trading-stories.mjs --all

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PaperTradingBoardAdapter } from "../lib/board-adapters.js";
import { MarketDataArchive, ReplayDataMissingError, replayStrategy } from "../lib/securities-replay.js";
import { registerSecuritiesReplayRoutes } from "../server/routes/securities-replay.js";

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

const CHECKS = {
  "us-sec-account-summary.acc-sec-1": accountSummaryAcc1,
  "us-sec-account-summary.acc-sec-2": publicFaceAcc2,
  "us-sec-deterministic-replay.acc-sec-replay-1": deterministicReplayAcc1,
  "us-sec-deterministic-replay.acc-sec-replay-2": deterministicReplayAcc2,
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