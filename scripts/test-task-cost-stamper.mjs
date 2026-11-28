#!/usr/bin/env node
// ── Background cost stamper (run-card-bridge 3.3) ───────────────────────────
//
// The board reads task_costs, not the billing plane. This pins the stamper:
// attribution, overlap-unknown, BYO-unknown, and the local rows it writes.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createTaskFlowDatabase } from "../server/task-flow-db.js";
import { stampTaskCosts } from "../server/task-cost-stamper.js";
import { clearUsageCacheForTests } from "../server/sub2api-usage.js";

const task = (id, from, to) => ({
  id,
  flow: { flowId: "f", stationId: "s", stakedAt: from, verdict: { at: to } },
  history: [{ time: from }, { time: to }],
});

const db = () => createTaskFlowDatabase({ file: path.join(mkdtempSync(path.join(tmpdir(), "cost-stamp-")), "flows.db") });
const meteredEnv = { SUB2API_ADMIN_KEY: "admin-x", SUB2API_BASE_URL: "https://billing.example.com" };
const fetchRows = (rows) => async () => ({ ok: true, status: 200, async json() { return { items: rows, pages: 1 }; } });

test("metered: actual_cost is attributed and stamped locally", async () => {
  clearUsageCacheForTests();
  const store = db();
  const rows = [{ created_at: "2026-01-01T00:00:30.000Z", actual_cost: 0.12 }];
  const result = await stampTaskCosts({
    db: store,
    tasks: [task("t1", "2026-01-01T00:00:00.000Z", "2026-01-01T00:01:00.000Z")],
    env: meteredEnv,
    fetchImpl: fetchRows(rows),
  });
  assert.equal(result.stamped, 1);
  const cost = store.getCost("t1");
  assert.equal(cost.usd, 0.12);
  assert.equal(cost.basis, "gateway_actual");
  assert.equal(cost.source, "sub2api");
});

test("BYO deployment: usd is null with an explicit reason", async () => {
  const store = db();
  await stampTaskCosts({
    db: store,
    tasks: [task("t1", "2026-01-01T00:00:00.000Z", "2026-01-01T00:01:00.000Z")],
    env: {},
    fetchImpl: async () => { throw new Error("must not be called"); },
  });
  const cost = store.getCost("t1");
  assert.equal(cost.usd, null);
  assert.equal(cost.basis, "unknown");
  assert.match(cost.reason, /BYO/);
});

test("overlapping windows are unknown, never double counted", async () => {
  clearUsageCacheForTests();
  const store = db();
  const rows = [{ created_at: "2026-01-01T00:00:30.000Z", actual_cost: 0.5 }];
  await stampTaskCosts({
    db: store,
    tasks: [
      task("a", "2026-01-01T00:00:00.000Z", "2026-01-01T00:01:00.000Z"),
      task("b", "2026-01-01T00:00:20.000Z", "2026-01-01T00:02:00.000Z"),
    ],
    env: meteredEnv,
    fetchImpl: fetchRows(rows),
  });
  for (const id of ["a", "b"]) {
    const cost = store.getCost(id);
    assert.equal(cost.usd, null);
    assert.match(cost.reason, /overlaps/);
  }
});

test("no rows leaves an honest unknown", async () => {
  clearUsageCacheForTests();
  const store = db();
  await stampTaskCosts({
    db: store,
    tasks: [task("t1", "2026-01-01T00:00:00.000Z", "2026-01-01T00:01:00.000Z")],
    env: meteredEnv,
    fetchImpl: fetchRows([]),
  });
  const cost = store.getCost("t1");
  assert.equal(cost.usd, null);
  assert.match(cost.reason, /no usage rows/);
});
