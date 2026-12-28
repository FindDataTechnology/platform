// Settleable usage by role + period (us-yz-usage-settleable).
//
// A1: given turns exist (written through the real turn-event seam, so the daily
//     rollup is produced by production code — not hand-seeded rows), asking for
//     a role's usage over a period returns that role's total AND detail entry,
//     with total === Σ details for every field.
// A2: a period with no turns returns zero values + note「无记录」, HTTP 200.
//
// Run: node --test scripts/test-fleet-usage-settlement.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "usage-settle-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const { resolveUsagePeriod, SUM_FIELDS } = await import("../server/fleet-usage-settlement.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const fleetDb = createFleetDatabase({ file: path.join(tmpRoot, "fleets.db") });
setFleetDatabase(fleetDb);

const fleet = fleetDb.createFleet({ id: "f_usage", name: "结算舰", ownerEmail: "owner@test" });
const otherFleet = fleetDb.createFleet({ id: "f_other", name: "别家舰", ownerEmail: "other@test" });
fleetDb.createMember({
  id: "m_analyst",
  fleetId: fleet.id,
  title: "分析师",
  ref: "analyst",
  targetKind: "persona",
  targetId: "p-analyst",
  kpiSlots: [],
  cadence: null,
});
fleetDb.createMember({
  id: "m_writer",
  fleetId: fleet.id,
  title: "写手",
  ref: "writer",
  targetKind: "persona",
  targetId: "p-writer",
  kpiSlots: [],
  cadence: null,
});

const priced = (a, b, c = 0, d = 0) => ({
  inputUsd: a,
  outputUsd: b,
  cacheWriteUsd: c,
  cacheReadUsd: d,
  pricingAt: 1_700_000_000_000,
});
const turn = (over) => fleetDb.appendTurnEvent({ fleetId: fleet.id, source: "schedule", status: "ok", ...over });

// Two turns on 2026-12-20 for the analyst (two models → two daily line items),
// one on 2026-12-21 (unpriced), one in November (outside December), one for
// the writer on 2026-12-20.
turn({
  memberId: "m_analyst",
  turnId: "ta1",
  model: "model-a",
  startedAt: Date.parse("2026-12-20T10:00:00Z"),
  endedAt: Date.parse("2026-12-20T10:01:00Z"),
  usage: { input: 100, output: 40 },
  metering: { carrier: "cell-a", provider: "volc", usageCachedInput: 10, usageCacheWrite: 5, usageReasoning: 2 },
  pricing: priced(0.01, 0.02, 0.003, 0.004),
});
turn({
  memberId: "m_analyst",
  turnId: "ta2",
  model: "model-b",
  status: "failed",
  startedAt: Date.parse("2026-12-20T11:00:00Z"),
  endedAt: Date.parse("2026-12-20T11:01:00Z"),
  usage: { input: 50, output: 20 },
  metering: { carrier: "cell-a", provider: "volc", usageCachedInput: 20 },
  pricing: priced(0.005, 0.006),
});
turn({
  memberId: "m_analyst",
  turnId: "ta3",
  model: "model-a",
  startedAt: Date.parse("2026-12-21T09:00:00Z"),
  endedAt: Date.parse("2026-12-21T09:01:00Z"),
  usage: { input: 70, output: 30 },
  metering: { carrier: "cell-a", provider: "volc" },
});
turn({
  memberId: "m_analyst",
  turnId: "ta_old",
  model: "model-a",
  startedAt: Date.parse("2026-11-30T09:00:00Z"),
  endedAt: Date.parse("2026-11-30T09:01:00Z"),
  usage: { input: 999, output: 999 },
  metering: { carrier: "cell-a", provider: "volc" },
});
turn({
  memberId: "m_writer",
  turnId: "tw1",
  model: "model-a",
  startedAt: Date.parse("2026-12-20T12:00:00Z"),
  endedAt: Date.parse("2026-12-20T12:01:00Z"),
  usage: { input: 10, output: 5 },
  metering: { carrier: "cell-a", provider: "volc" },
});

function assertTotalIsDetailSum(body) {
  for (const f of SUM_FIELDS) {
    const sum = body.details.reduce((acc, d) => acc + d[f], 0);
    if (f === "costUsd") {
      assert.ok(Math.abs(body.total[f] - sum) < 1e-12, `total.${f} === Σ details.${f}`);
    } else {
      assert.equal(body.total[f], sum, `total.${f} === Σ details.${f}`);
    }
  }
}

test("period resolver: named windows, calendar keys and explicit ranges", () => {
  const now = Date.parse("2026-12-28T12:00:00Z"); // Monday
  const r = (input) => resolveUsagePeriod(input, { now });

  assert.equal(r({ period: "day" }).period.fromDay, "2026-12-28");
  assert.equal(r({ period: "yesterday" }).period.fromDay, "2026-12-27");
  const week = r({ period: "week" });
  assert.deepEqual([week.period.fromDay, week.period.toDay], ["2026-12-28", "2027-01-03"]);
  const month = r({ period: "month" });
  assert.deepEqual([month.period.fromDay, month.period.toDay], ["2026-12-01", "2026-12-31"]);
  const lastMonth = r({ period: "last-month" });
  assert.deepEqual([lastMonth.period.fromDay, lastMonth.period.toDay], ["2026-11-01", "2026-11-30"]);
  assert.equal(r({ period: "7d" }).period.fromDay, "2026-12-22");
  assert.equal(r({ period: "30d" }).period.fromDay, "2026-11-29");

  const day = r({ period: "2026-12-20" });
  assert.deepEqual([day.period.fromDay, day.period.toDay], ["2026-12-20", "2026-12-20"]);
  const monthKey = r({ period: "2026-02" });
  assert.deepEqual([monthKey.period.fromDay, monthKey.period.toDay], ["2026-02-01", "2026-02-28"]);
  const weekKey = r({ period: "2026-W01" });
  assert.deepEqual([weekKey.period.fromDay, weekKey.period.toDay], ["2025-12-29", "2026-01-04"]);
  const range = r({ period: "2026-12-20..2026-12-21" });
  assert.deepEqual([range.period.fromDay, range.period.toDay], ["2026-12-20", "2026-12-21"]);
  const explicit = r({ from: "2026-12-20", to: Date.parse("2026-12-21T23:00:00Z") });
  assert.deepEqual([explicit.period.fromDay, explicit.period.toDay], ["2026-12-20", "2026-12-21"]);
  const since = r({ since: Date.parse("2026-12-20T05:00:00Z") });
  assert.equal(since.period.fromDay, "2026-12-20");
  assert.equal(since.period.toDay, "2026-12-28");

  assert.equal(r({ period: "nonsense" }).ok, false);
  assert.equal(r({ period: "2026-13" }).ok, false);
  assert.equal(r({ period: "2026-W60" }).ok, false);
  assert.equal(r({ from: "2026-12-21", to: "2026-12-20" }).ok, false);
});

test("A1: busy period — role+period summary returns the role's total with a detail entry; total === Σ details", async () => {
  const express = (await import("express")).default;
  const { createFleetRoutes } = await import("../server/routes/fleets.js");
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { authEnabled: false, cellUserEmail: "owner@test", fleetTargetResolver: (m) => ({ alive: true, label: m.targetId }) });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p) => fetch(`${base}${p}`).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  try {
    const res = await get(`/api/fleets/${fleet.id}/usage?role=m_analyst&period=2026-12-20`);
    assert.equal(res.status, 200);
    const body = res.body;
    assert.equal(body.ok, true);
    assert.equal(body.schema, "fleet-usage-settlement/v1");
    assert.equal(body.role.id, "m_analyst");
    assert.equal(body.role.ref, "analyst");
    assert.equal(body.role.known, true);
    assert.deepEqual([body.period.fromDay, body.period.toDay], ["2026-12-20", "2026-12-20"]);
    assert.equal(body.period.timezone, "UTC");
    assert.equal(body.empty, false);
    assert.equal(body.note, null);
    assert.equal(body.recordCount, 2);
    assert.equal(body.details.length, 2, "two models on the day → two line items");
    assert.ok(body.details.every((d) => d.memberId === "m_analyst" && d.day === "2026-12-20"));

    assert.equal(body.total.turns, 2);
    assert.equal(body.total.okTurns, 1);
    assert.equal(body.total.failedTurns, 1);
    assert.equal(body.total.skippedTurns, 0);
    assert.equal(body.total.inputTokens, 150);
    assert.equal(body.total.outputTokens, 60);
    assert.equal(body.total.cachedInputTokens, 30);
    assert.equal(body.total.cacheWriteTokens, 5);
    assert.equal(body.total.reasoningTokens, 2);
    assert.equal(body.total.billedInputTokens, 185);
    assert.equal(body.total.totalTokens, 245);
    assert.equal(body.total.pricedTurns, 2);
    assert.ok(Math.abs(body.total.costUsd - 0.048) < 1e-12, "0.01+0.02+0.003+0.004 + 0.005+0.006");
    assertTotalIsDetailSum(body);

    // 明细入口: the URL in the response resolves and carries the same lines.
    assert.ok(body.detailEntry && body.detailEntry.url === body.detailUrl);
    const detail = await get(body.detailUrl);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.detailView, true);
    assert.deepEqual(detail.body.details, body.details);
    assert.deepEqual(detail.body.total, body.total);
    assert.equal(detail.body.period.fromDay, "2026-12-20");
    assertTotalIsDetailSum(detail.body);

    // Role resolution by ref and by title lands on the same post.
    const byRef = await get(`/api/fleets/${fleet.id}/usage?role=analyst&period=2026-12-20`);
    assert.equal(byRef.status, 200);
    assert.equal(byRef.body.role.id, "m_analyst");
    assert.deepEqual(byRef.body.total, body.total);
    const byTitle = await get(`/api/fleets/${fleet.id}/usage?role=${encodeURIComponent("分析师")}&period=2026-12-20`);
    assert.equal(byTitle.status, 200);
    assert.equal(byTitle.body.role.id, "m_analyst");

    // Month period spans days; unpriced turn contributes turns/tokens but no money.
    const dec = await get(`/api/fleets/${fleet.id}/usage?role=m_analyst&period=2026-12`);
    assert.equal(dec.status, 200);
    assert.equal(dec.body.details.length, 3);
    assert.equal(dec.body.total.turns, 3);
    assert.equal(dec.body.total.inputTokens, 220);
    assert.equal(dec.body.total.outputTokens, 90);
    assert.equal(dec.body.total.pricedTurns, 2);
    assert.ok(Math.abs(dec.body.total.costUsd - 0.048) < 1e-12);
    assertTotalIsDetailSum(dec.body);

    // Long-range read stays on the permanent daily rollup (November survives).
    const nov = await get(`/api/fleets/${fleet.id}/usage?role=m_analyst&period=2026-11`);
    assert.equal(nov.status, 200);
    assert.equal(nov.body.total.turns, 1);
    assert.equal(nov.body.total.inputTokens, 999);
    assert.equal(nov.body.total.pricedTurns, 0);
    assert.equal(nov.body.total.costUsd, 0);

    // Explicit range and dotted period agree on the two December days.
    const range = await get(`/api/fleets/${fleet.id}/usage?role=m_analyst&from=2026-12-20&to=2026-12-21`);
    const dotted = await get(`/api/fleets/${fleet.id}/usage?role=m_analyst&period=2026-12-20..2026-12-21`);
    for (const other of [range, dotted]) {
      assert.equal(other.status, 200);
      assert.deepEqual(other.body.total, dec.body.total);
    }

    // Without a role filter the team aggregate includes both posts.
    const team = await get(`/api/fleets/${fleet.id}/usage?period=2026-12-20`);
    assert.equal(team.status, 200);
    assert.equal(team.body.role, null);
    assert.equal(team.body.total.turns, 3);
    assert.equal(team.body.total.inputTokens, 160);
    assert.equal(team.body.details.length, 3);
    assertTotalIsDetailSum(team.body);

    // Alias routes resolve to the same answer.
    const alias = await get(`/api/fleets/${fleet.id}/usage/settlement?role=m_analyst&period=2026-12-20`);
    assert.equal(alias.status, 200);
    assert.deepEqual(alias.body.total, body.total);

    // Permission + input guards.
    const foreign = await get(`/api/fleets/${otherFleet.id}/usage?role=x&period=2026-12-20`);
    assert.equal(foreign.status, 403);
    const missing = await get(`/api/fleets/no_such_fleet/usage?role=x&period=2026-12-20`);
    assert.equal(missing.status, 404);
    const badPeriod = await get(`/api/fleets/${fleet.id}/usage?role=m_analyst&period=garbage`);
    assert.equal(badPeriod.status, 400);
    assert.equal(badPeriod.body.code, "invalid_period");
  } finally {
    server.close();
  }
});

test("A2: empty period — zero totals + note「无记录」; no error, no non-zero number", async () => {
  const express = (await import("express")).default;
  const { createFleetRoutes } = await import("../server/routes/fleets.js");
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { authEnabled: false, cellUserEmail: "owner@test", fleetTargetResolver: (m) => ({ alive: true, label: m.targetId }) });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p) => fetch(`${base}${p}`).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  try {
    // Writer has a turn on 12-20 but none on 12-21.
    for (const pathQuery of [
      `/api/fleets/${fleet.id}/usage?role=m_writer&period=2026-12-21`,
      `/api/fleets/${fleet.id}/usage?role=analyst&period=2025-01-01`,
      `/api/fleets/${fleet.id}/usage?role=ghost&period=2026-12-20`,
    ]) {
      const res = await get(pathQuery);
      assert.equal(res.status, 200, `${pathQuery} stays a 200`);
      assert.equal(res.body.ok, true);
      assert.equal(res.body.empty, true);
      assert.equal(res.body.status, "no_records");
      assert.equal(res.body.note, "无记录");
      assert.equal(res.body.recordCount, 0);
      assert.deepEqual(res.body.details, []);
      for (const f of SUM_FIELDS) assert.equal(res.body.total[f], 0, `total.${f} is zero`);
      assert.ok(res.body.detailUrl && res.body.detailEntry, "detail entry still navigable");
    }

    const detail = await get(`/api/fleets/${fleet.id}/usage/details?role=m_writer&from=2026-12-21&to=2026-12-21`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.empty, true);
    assert.equal(detail.body.note, "无记录");
  } finally {
    server.close();
  }
});