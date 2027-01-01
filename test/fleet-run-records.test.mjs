// Run records read face (yizuo us-yz-runs-and-usage-visible).
//
// One place for "what did this team do, what did it spend": cells (execution
// cells from turn claims), turns (chronological), and usage (totals +
// chronological timeline + per-role settlement slice). Real route + real
// fleet DB + real turn-claim store — no mock rows shaped by hand.
//
// A1: a team that has been on duty and produced turns answers cells / turns /
//     usage in chronological order, settleable by role (null ≠ 0 for
//     unreported usage / unpriced cost).
// A2: an empty workspace answers an explicit empty state, never a fabricated
//     statistic.
//
// Run: node --test test/fleet-run-records.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import Database from "better-sqlite3";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-run-records-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createTurnClaimStore } = await import("../lib/turn-claim-store.js");
const { turnRefFor } = await import("../lib/turn-claim.js");
const { buildFleetRunRecords } = await import("../lib/fleet-run-records.js");

const fleetDb = createFleetDatabase({ file: path.join(tmpRoot, "fleets.db") });
setFleetDatabase(fleetDb);

const claimsDb = new Database(":memory:");
const turnClaims = createTurnClaimStore({ db: claimsDb });

const CELL_A = `cell:${"a".repeat(16)}`;
const CELL_B = `cell:${"b".repeat(16)}`;
const T0 = Date.now() - 120_000;

// ── fixtures ────────────────────────────────────────────────────────────────

const fleet = fleetDb.createFleet({ id: "f_records", name: "值班队", ownerEmail: "owner@test" });
for (const [id, title] of [
  ["m_up", "上游岗"],
  ["m_down", "下游岗"],
]) {
  fleetDb.createMember({
    id,
    fleetId: fleet.id,
    title,
    targetKind: "persona",
    targetId: `p-${id}`,
    kpiSlots: [],
    cadence: null,
  });
}
const emptyFleet = fleetDb.createFleet({ id: "f_empty", name: "空队", ownerEmail: "owner@test" });
fleetDb.createMember({
  id: "m_one",
  fleetId: emptyFleet.id,
  title: "唯一岗",
  targetKind: "persona",
  targetId: "p-m_one",
  kpiSlots: [],
  cadence: null,
});

// Run headers (the detail face resolves a run by header; a turn row alone is not a run).
fleetDb.insertRun({ runId: "run_a", fleetId: fleet.id, rootSource: "cron", rootMemberId: "m_up", startedAt: T0 });
fleetDb.insertRun({
  runId: "run_b",
  fleetId: fleet.id,
  rootSource: "manual",
  rootMemberId: "m_up",
  startedAt: T0 + 5_000,
});

function claimTurn({ turnId, runId, memberId, cell, carrierInstance, startedAt }) {
  const out = turnClaims.claim({
    turnRef: turnRefFor({ driver: "platform", source: cell, runId, turnId }),
    driver: "platform",
    source: cell,
    runId,
    turnId,
    fleetId: fleet.id,
    memberId,
    sessionId: `sess-${turnId}`,
    carrier: "cell",
    carrierInstance,
    startedAt,
  });
  assert.equal(out.ok, true, `claim ${turnId} written`);
}

claimTurn({ turnId: "turn_1", runId: "run_a", memberId: "m_up", cell: CELL_A, carrierInstance: "inst-a", startedAt: T0 });
claimTurn({
  turnId: "turn_2",
  runId: "run_a",
  memberId: "m_down",
  cell: CELL_B,
  carrierInstance: "inst-b",
  startedAt: T0 + 2_000,
});
claimTurn({
  turnId: "turn_3",
  runId: "run_b",
  memberId: "m_up",
  cell: CELL_A,
  carrierInstance: "inst-a",
  startedAt: T0 + 5_000,
});
// turn_4 deliberately has NO claim → unattributed, never guessed into a cell.

const priced = (usd) => ({
  inputUsd: usd,
  outputUsd: 0,
  cacheWriteUsd: 0,
  cacheReadUsd: 0,
  pricingAt: 1_700_000_000_000,
});
const turn = (over) =>
  fleetDb.appendTurnEvent({
    fleetId: fleet.id,
    source: "cron",
    status: "ok",
    ...over,
  });

// Insert turn_2 BEFORE turn_1 so the proof that the output is chronological
// cannot pass just by insertion order.
turn({
  memberId: "m_down",
  turnId: "turn_2",
  runId: "run_a",
  parentTurnId: "turn_1",
  edgeKind: "handoff",
  startedAt: T0 + 2_000,
  endedAt: T0 + 4_000,
  usage: { input: 200, output: 40 },
  pricing: priced(0.75),
  metering: { carrier: "cell", carrierInstance: "inst-b" },
});
turn({
  memberId: "m_up",
  turnId: "turn_1",
  runId: "run_a",
  startedAt: T0,
  endedAt: T0 + 1_000,
  usage: { input: 100, output: 20 },
  pricing: priced(0.25),
  metering: { carrier: "cell", carrierInstance: "inst-a" },
});
turn({
  memberId: "m_up",
  turnId: "turn_3",
  runId: "run_b",
  startedAt: T0 + 5_000,
  endedAt: T0 + 6_000,
  usage: { input: 50, output: 10 },
  metering: { carrier: "cell", carrierInstance: "inst-a" },
});
turn({
  memberId: "m_down",
  turnId: "turn_4",
  runId: "run_b",
  status: "failed",
  errorKind: "timeout",
  error: "timed out",
  startedAt: T0 + 7_000,
  endedAt: T0 + 8_000,
});

async function startRoutesServer(extra = {}) {
  const express = (await import("express")).default;
  const { createFleetRoutes } = await import("../server/routes/fleets.js");
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, {
    authEnabled: false,
    cellUserEmail: "owner@test",
    fleetTargetResolver: (m) => ({ alive: true, label: m.targetId }),
    turnClaims,
    ...extra,
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

// ── A1 ──────────────────────────────────────────────────────────────────────

test("A1: run records expose cells, turns and usage in chronological order, settleable by role", async () => {
  const { server, base } = await startRoutesServer();
  try {
    const res = await fetch(`${base}/api/fleets/${fleet.id}/run-records`);
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.empty, false, "a fleet with turns is not empty");
    assert.equal(body.reason, null);
    assert.equal(body.cellsSource, "turn_claims");
    assert.equal(body.truncated, false);
    assert.equal(body.unattributedTurns, 1, "one unclaimed turn stays unattributed");

    // turns: chronological by startedAt, not by insert order.
    assert.deepEqual(
      body.turns.map((t) => t.turnId),
      ["turn_1", "turn_2", "turn_3", "turn_4"],
    );
    for (let i = 1; i < body.turns.length; i += 1) {
      assert.ok(body.turns[i - 1].startedAt <= body.turns[i].startedAt, "turn timestamps non-decreasing");
    }
    assert.equal(body.turns[0].role, "上游岗");
    assert.equal(body.turns[1].role, "下游岗");
    assert.equal(body.turns[0].cell, CELL_A);
    assert.equal(body.turns[0].cellId, "a".repeat(16));
    assert.equal(body.turns[1].cell, CELL_B);
    assert.equal(body.turns[2].cell, CELL_A);
    assert.equal(body.turns[3].cell, null, "unclaimed turn is unattributed, never a guessed cell");
    assert.equal(body.turns[0].durationMs, 1_000);
    assert.deepEqual(body.turns[0].usage, { input: 100, output: 20 });
    assert.ok(Math.abs(body.turns[0].cost.totalUsd - 0.25) < 1e-9);
    assert.equal(body.turns[2].cost, null, "unpriced turn stays null, never a fake 0");
    assert.equal(body.turns[3].usage, null, "unreported usage stays null, never a fake 0");

    // cells: chronological by first turn, with per-cell usage/cost.
    assert.equal(body.cells.length, 2);
    assert.deepEqual(
      body.cells.map((c) => c.cell),
      [CELL_A, CELL_B],
    );
    assert.ok(body.cells[0].firstTurnAt <= body.cells[1].firstTurnAt);
    assert.equal(body.cells[0].turns, 2);
    assert.deepEqual(body.cells[0].turnIds, ["turn_1", "turn_3"]);
    assert.equal(body.cells[0].input, 150);
    assert.equal(body.cells[0].output, 30);
    assert.equal(body.cells[0].total, 180);
    assert.equal(body.cells[0].pricedTurns, 1);
    assert.equal(body.cells[0].unpricedTurns, 1);
    assert.ok(Math.abs(body.cells[0].costUsd - 0.25) < 1e-9);
    assert.equal(body.cells[1].turns, 1);
    assert.equal(body.cells[1].input, 200);
    assert.ok(Math.abs(body.cells[1].costUsd - 0.75) < 1e-9);

    // usage totals: exact sums + honest sample sizes.
    const totals = body.usage.totals;
    assert.equal(totals.turns, 4);
    assert.equal(totals.meteredTurns, 3);
    assert.equal(totals.missingUsageTurns, 1);
    assert.equal(totals.input, 350);
    assert.equal(totals.output, 70);
    assert.equal(totals.total, 420);
    assert.equal(totals.pricedTurns, 2);
    assert.equal(totals.unpricedTurns, 2);
    assert.ok(Math.abs(totals.costUsd - 1.0) < 1e-9);
    assert.equal(totals.settlement.complete, false, "unmetered/unpriced turns keep settlement partial");

    // usage timeline: chronological, same order as turns; absence stays null.
    assert.equal(body.usage.timeline.length, 4);
    assert.deepEqual(
      body.usage.timeline.map((e) => e.turnId),
      ["turn_1", "turn_2", "turn_3", "turn_4"],
    );
    for (let i = 1; i < body.usage.timeline.length; i += 1) {
      assert.ok(body.usage.timeline[i - 1].at <= body.usage.timeline[i].at, "usage timeline non-decreasing");
    }
    assert.equal(body.usage.timeline[3].metered, false);
    assert.equal(body.usage.timeline[3].total, null);
    assert.equal(body.usage.timeline[3].costUsd, null);

    // usage by role: settlement slice per post, sums reconcile with totals.
    assert.equal(body.usage.byRole.length, 2);
    assert.deepEqual(
      body.usage.byRole.map((r) => r.memberId),
      ["m_up", "m_down"],
    );
    assert.ok(body.usage.byRole[0].firstTurnAt <= body.usage.byRole[1].firstTurnAt);
    const up = body.usage.byRole.find((r) => r.memberId === "m_up");
    const down = body.usage.byRole.find((r) => r.memberId === "m_down");
    assert.equal(up.role, "上游岗");
    assert.equal(up.turns, 2);
    assert.equal(up.meteredTurns, 2);
    assert.equal(up.input, 150);
    assert.equal(up.output, 30);
    assert.equal(up.total, 180);
    assert.equal(up.pricedTurns, 1);
    assert.equal(up.unpricedTurns, 1);
    assert.ok(Math.abs(up.costUsd - 0.25) < 1e-9);
    assert.equal(up.settlement.complete, false);
    assert.equal(down.role, "下游岗");
    assert.equal(down.turns, 2);
    assert.equal(down.meteredTurns, 1);
    assert.equal(down.missingUsageTurns, 1);
    assert.equal(down.input, 200);
    assert.equal(down.output, 40);
    assert.equal(down.pricedTurns, 1);
    assert.equal(down.unpricedTurns, 1);
    assert.ok(Math.abs(down.costUsd - 0.75) < 1e-9);
    assert.equal(
      body.usage.byRole.reduce((s, r) => s + r.input, 0),
      totals.input,
    );
    assert.equal(
      body.usage.byRole.reduce((s, r) => s + r.output, 0),
      totals.output,
    );
    assert.ok(
      Math.abs(
        body.usage.byRole.reduce((s, r) => s + (r.costUsd ?? 0), 0) - totals.costUsd,
      ) < 1e-9,
    );
  } finally {
    server.close();
  }
});

// ── A2 ──────────────────────────────────────────────────────────────────────

test("A2: empty workspace answers an explicit empty state, never fabricated statistics", async () => {
  assert.equal(fleetDb.listFleetTurnsChronological(emptyFleet.id).length, 0, "fixture has no turns");
  const { server, base } = await startRoutesServer();
  try {
    const res = await fetch(`${base}/api/fleets/${emptyFleet.id}/run-records`);
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.empty, true);
    assert.equal(body.reason, "no_turns");
    assert.deepEqual(body.cells, []);
    assert.deepEqual(body.turns, []);
    assert.equal(body.usage, null, "no usage object at all — not zeros posing as a reading");
    assert.equal(body.totals, undefined);
    assert.equal(body.unattributedTurns, undefined);
    // Nothing numeric that could be read as a measured spend / token count.
    const text = JSON.stringify(body);
    assert.ok(
      !/costUsd|pricedTurns|usage\s*:\s*\{|"total"\s*:\s*\d/.test(text),
      "no fabricated numeric stats in the empty payload",
    );

    // The pre-existing spend read face agrees: no priced cost is fabricated.
    const spend = fleetDb.spendProjection(emptyFleet.id);
    assert.equal(spend.allTime.costUsd, null);
  } finally {
    server.close();
  }
});

// ── pure builder guards ─────────────────────────────────────────────────────

test("builder: a fully metered and priced slice reports complete settlement; missing claims stay unavailable", () => {
  const t0 = 1_800_000_000_000;
  const one = [
    {
      id: 1,
      turnId: "t_full",
      runId: "r1",
      memberId: "m1",
      status: "ok",
      startedAt: t0,
      endedAt: t0 + 500,
      usage: { input: 10, output: 5 },
      cost: { inputUsd: 0.1, outputUsd: 0.02, cacheWriteUsd: 0, cacheReadUsd: 0, pricingAt: t0 },
    },
  ];
  const complete = buildFleetRunRecords({
    fleet: { id: "f", name: "F" },
    turns: one,
    claims: [{ turn_id: "t_full", source: CELL_A, carrier: "cell", carrier_instance: "inst-a" }],
    members: [{ id: "m1", title: "岗一" }],
    now: t0,
  });
  assert.equal(complete.empty, false);
  assert.equal(complete.cellsSource, "turn_claims");
  assert.equal(complete.unattributedTurns, 0);
  assert.equal(complete.cells[0].cell, CELL_A);
  assert.equal(complete.usage.totals.settlement.complete, true);
  assert.ok(Math.abs(complete.usage.totals.costUsd - 0.12) < 1e-9);
  assert.equal(complete.usage.byRole[0].settlement.complete, true);

  const noClaims = buildFleetRunRecords({
    fleet: { id: "f", name: "F" },
    turns: one,
    claims: null,
    members: [{ id: "m1", title: "岗一" }],
    now: t0,
  });
  assert.equal(noClaims.cellsSource, "unavailable");
  assert.deepEqual(noClaims.cells, []);
  assert.equal(noClaims.unattributedTurns, 1);
  assert.equal(noClaims.turns[0].cell, null, "no claim store → no guessed cell");

  // A claim whose source is not a cell address (crew `project:…`) is not a cell.
  const crew = buildFleetRunRecords({
    fleet: { id: "f", name: "F" },
    turns: one,
    claims: [{ turn_id: "t_full", source: "project:repo@host" }],
    members: [{ id: "m1", title: "岗一" }],
    now: t0,
  });
  assert.equal(crew.turns[0].cell, null);
  assert.equal(crew.unattributedTurns, 1);
});

test.after(() => {
  try {
    turnClaims?.sweep?.();
  } catch {
    /* noop */
  }
  try {
    fleetDb.close();
  } catch {
    /* shared handle */
  }
  try {
    claimsDb.close();
  } catch {
    /* shared handle */
  }
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});