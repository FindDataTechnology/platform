#!/usr/bin/env node
// ── Completion cost stamper (task-flow cost lineage) ────────────────────────
//
// USD must come from usage rows that carry THIS card's lineage key, never from
// a time-window sum (measured 20-50x overstatement on production, 2026-11-29).
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createTaskFlowDatabase } from "../server/task-flow-db.js";
import { SETTLED_USD_REASON, lineageKey, stampTaskCosts } from "../server/task-cost-stamper.js";
import { clearUsageCacheForTests } from "../server/sub2api-usage.js";

const CARD = "card_1795926712594_daa3dd";
const task = (history, extra = {}) => ({
  id: CARD,
  sessionId: `task-${CARD}`,
  flow: { flowId: "f", stationId: "s", stakedAt: "2026-01-01T00:00:00.000Z" },
  history,
  ...extra,
});
const tokens = (over = {}) => ({ time: "2026-01-01T00:00:00.000Z", tokens: { input: 10, output: 5, ...over } });
const db = () => createTaskFlowDatabase({ file: path.join(mkdtempSync(path.join(tmpdir(), "cost-stamp-")), "flows.db") });
const prices = { m1: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 } };
const metered = { SUB2API_ADMIN_KEY: "admin-x", SUB2API_BASE_URL: "https://billing.example.com" };

const usageFetch = (rows) => async () => ({ ok: true, status: 200, async json() { return { items: rows, pages: 1 }; } });

test("the lineage key is the card id", () => {
  assert.equal(lineageKey({ id: CARD }), CARD);
  assert.equal(lineageKey({}), null);
});

test("USD comes only from rows that carry this card's id", async () => {
  clearUsageCacheForTests();
  const store = db();
  const rows = [
    { request_id: `client:task-${CARD}-aaaa1111`, actual_cost: 0.30, created_at: "2026-01-01T00:00:30.000Z" },
    { request_id: `client:task-${CARD}-bbbb2222`, actual_cost: 0.20, created_at: "2026-01-01T00:00:40.000Z" },
    // Someone else's turn in the same second: must not be counted.
    { request_id: "client:task-card_OTHER-cccc3333", actual_cost: 9.99, created_at: "2026-01-01T00:00:41.000Z" },
  ];
  await stampTaskCosts({ db: store, env: metered, fetchImpl: usageFetch(rows), modelPrices: prices, tasks: [task([tokens()], { model: "m1" })] });
  const cost = store.getCost(CARD);
  assert.ok(Math.abs(cost.usd - 0.5) < 1e-9, `expected 0.50, got ${cost.usd}`);
  assert.equal(cost.basis, "gateway_actual");
  assert.equal(cost.reason, null);
});

test("no lineage row means no USD — never a window sum", async () => {
  clearUsageCacheForTests();
  const store = db();
  const rows = [{ request_id: "client:task-card_OTHER-x", actual_cost: 9.99, created_at: "2026-01-01T00:00:30.000Z" }];
  await stampTaskCosts({ db: store, env: metered, fetchImpl: usageFetch(rows), modelPrices: prices, tasks: [task([tokens()], { model: "m1" })] });
  const cost = store.getCost(CARD);
  assert.equal(cost.usd, null);
  assert.equal(cost.reason, SETTLED_USD_REASON);
  assert.equal(cost.basis, "price_table");
  assert.equal(cost.valueUsd, 20, "the card's own tokens are still priced");
});

test("a proved USD is not downgraded when the rows age out", async () => {
  clearUsageCacheForTests();
  const store = db();
  store.putCost({ taskId: CARD, usd: 0.42, basis: "gateway_actual", source: "sub2api", tokensTotal: 15, valueUsd: 20 });
  await stampTaskCosts({ db: store, env: metered, fetchImpl: usageFetch([]), modelPrices: prices, tasks: [task([tokens()], { model: "m1" })] });
  const cost = store.getCost(CARD);
  assert.equal(cost.usd, 0.42);
  assert.equal(cost.basis, "gateway_actual");
});

test("token components are itemized and priced", async () => {
  clearUsageCacheForTests();
  const store = db();
  const history = [
    { time: "2026-01-01T00:00:00.000Z", tokens: { input: 10, output: 5, cacheReadTokens: 100 } },
    { time: "2026-01-01T00:01:00.000Z", tokens: { input: 2, output: 1, cacheWriteTokens: 10 } },
  ];
  await stampTaskCosts({ db: store, env: {}, modelPrices: prices, tasks: [task(history, { model: "m1" })] });
  const cost = store.getCost(CARD);
  // (10+2)*1 + (5+1)*2 + 100*0.1 + 10*0.2 = 36
  assert.equal(cost.valueUsd, 36);
  assert.equal(cost.inputTokens, 12);
  assert.equal(cost.outputTokens, 6);
  assert.equal(cost.cacheReadTokens, 100);
  assert.equal(cost.cacheWriteTokens, 10);
  assert.equal(cost.tokensTotal, 128);
});

test("a token-bearing component with no price is partial, never a complete price_table", async () => {
  clearUsageCacheForTests();
  const store = db();
  // cacheWrite has tokens but the table has no write price: the old code summed
  // it as 0 and still stamped basis=price_table, so the short number read as
  // complete.
  const partialPrices = { m1: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: null } };
  const history = [{ time: "2026-01-01T00:00:00.000Z", tokens: { input: 10, output: 5, cacheWriteTokens: 100 } }];
  await stampTaskCosts({ db: store, env: {}, modelPrices: partialPrices, tasks: [task(history, { model: "m1" })] });
  const cost = store.getCost(CARD);
  assert.equal(cost.basis, "partial", "a missing price must not read as a complete table figure");
  assert.equal(cost.source, "partial", "source must not claim price_table for a partial sum");
  assert.equal(cost.valueUsd, 10 + 10, "the known components still price");
  assert.match(String(cost.reason), /partial: no price for cacheWrite/);
});

test("an explicit zero price is free, not partial", async () => {
  clearUsageCacheForTests();
  const store = db();
  const freePrices = { m1: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  await stampTaskCosts({ db: store, env: {}, modelPrices: freePrices, tasks: [task([tokens()], { model: "m1" })] });
  const cost = store.getCost(CARD);
  assert.equal(cost.basis, "free");
  assert.equal(cost.valueUsd, 0);
});

test("a card with no execution leaves no row", async () => {
  const store = db();
  await stampTaskCosts({ db: store, env: {}, modelPrices: prices, tasks: [task([])] });
  assert.equal(store.getCost(CARD), null);
});

test("an unpriced model yields unknown value, not zero", async () => {
  clearUsageCacheForTests();
  const store = db();
  await stampTaskCosts({ db: store, env: {}, modelPrices: {}, tasks: [task([tokens()], { model: "unpriced" })] });
  const cost = store.getCost(CARD);
  assert.equal(cost.valueUsd, null);
  assert.equal(cost.basis, "unknown");
  assert.equal(cost.tokensTotal, 15);
});