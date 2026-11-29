#!/usr/bin/env node
// ── Completion cost stamper (run-card-bridge 3.3) ───────────────────────────
//
// The board reads task_costs and never calls the billing plane. The stamper
// makes NO external call either: it prices the card's OWN tokens from a price
// table. A settled USD is deliberately not written — measured on production, a
// time-window attribution stamped 20-50x the card's real spend because the
// window captured every other call the same cell made.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createTaskFlowDatabase } from "../server/task-flow-db.js";
import { SETTLED_USD_REASON, stampTaskCosts } from "../server/task-cost-stamper.js";

const task = (id, history, extra = {}) => ({
  id,
  flow: { flowId: "f", stationId: "s", stakedAt: "2026-01-01T00:00:00.000Z" },
  history,
  ...extra,
});

const db = () => createTaskFlowDatabase({ file: path.join(mkdtempSync(path.join(tmpdir(), "cost-stamp-")), "flows.db") });
const prices = { m1: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 } };

test("token components are itemized and priced from the card's own history", () => {
  const store = db();
  stampTaskCosts({
    db: store,
    env: {},
    modelPrices: prices,
    tasks: [task("t1", [
      { time: "2026-01-01T00:00:00.000Z", tokens: { input: 10, output: 5, cacheReadTokens: 100 } },
      { time: "2026-01-01T00:01:00.000Z", tokens: { input: 2, output: 1, cacheWriteTokens: 10 } },
    ], { model: "m1" })],
  });
  const cost = store.getCost("t1");
  // (10+2)*1 + (5+1)*2 + 100*0.1 + 10*0.2 = 12 + 12 + 10 + 2
  assert.equal(cost.valueUsd, 36);
  assert.equal(cost.inputTokens, 12);
  assert.equal(cost.outputTokens, 6);
  assert.equal(cost.cacheReadTokens, 100);
  assert.equal(cost.cacheWriteTokens, 10);
  assert.equal(cost.tokensTotal, 128);
  assert.equal(cost.basis, "price_table");
});

test("no settled USD is claimed, and the reason says why", () => {
  const store = db();
  stampTaskCosts({
    db: store,
    env: {},
    modelPrices: prices,
    tasks: [task("t1", [{ time: "2026-01-01T00:00:00.000Z", tokens: { input: 10, output: 5 } }], { model: "m1" })],
  });
  const cost = store.getCost("t1");
  assert.equal(cost.usd, null, "a time-window sum is not this card's settlement");
  assert.equal(cost.reason, SETTLED_USD_REASON);
});

test("no price row means the value is unknown, not zero", () => {
  const store = db();
  stampTaskCosts({
    db: store,
    env: {},
    modelPrices: {},
    tasks: [task("t1", [{ time: "2026-01-01T00:00:00.000Z", tokens: { input: 10 } }], { model: "unpriced" })],
  });
  const cost = store.getCost("t1");
  assert.equal(cost.valueUsd, null);
  assert.equal(cost.basis, "unknown");
  assert.equal(cost.tokensTotal, 10);
});

test("a card with no execution leaves no row (not a zero row)", () => {
  const store = db();
  stampTaskCosts({ db: store, env: {}, modelPrices: prices, tasks: [task("t1", [])] });
  assert.equal(store.getCost("t1"), null);
});

test("stamping the same numbers twice is a no-op", () => {
  const store = db();
  const tasks = [task("t1", [{ time: "2026-01-01T00:00:00.000Z", tokens: { input: 10, output: 5 } }], { model: "m1" })];
  assert.equal(stampTaskCosts({ db: store, env: {}, modelPrices: prices, tasks }).stamped, 1);
  assert.equal(stampTaskCosts({ db: store, env: {}, modelPrices: prices, tasks }).stamped, 0, "no churn");
});

test("the stamper makes no network call at all", () => {
  const store = db();
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = () => { called = true; throw new Error("network is forbidden here"); };
  try {
    stampTaskCosts({ db: store, env: {}, modelPrices: prices, tasks: [task("t1", [{ time: "2026-01-01T00:00:00.000Z", tokens: { input: 1 } }], { model: "m1" })] });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(called, false);
});