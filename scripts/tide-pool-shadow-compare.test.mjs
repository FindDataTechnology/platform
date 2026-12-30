#!/usr/bin/env node
// ── tide-pool-shadow-compare.test.mjs ──────────────────────────────────────
// node --test scripts/tide-pool-shadow-compare.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert";
import {
  legacyLanesForBeat,
  laneTrueDispatchable,
  poolStartedUnits,
  beatCompare,
  rollup,
  selfProveScenario,
  needsOf,
  ledgerRowToCard,
} from "./tide-pool-shadow-compare.mjs";

function card(overrides = {}) {
  return { taskId: `t-${Math.random().toString(36).slice(2)}`, changeId: "ch", kind: "implement", status: "ready", needs: [], priority: 0, createdAt: Date.now(), ...overrides };
}

describe("real-ledger row shape", () => {
  test("JSON needs from task_ledger become a string array", () => {
    const c = ledgerRowToCard("t-next|ch-a|implement|queued|[\"t-dep\",\"t-dep2\"]|2|1797240000000");
    assert.deepStrictEqual(needsOf(c), ["t-dep", "t-dep2"]);
    assert.strictEqual(c.priority, 2);
    assert.strictEqual(c.createdAt, 1797240000000);
  });

  test("legacy pipe-separated needs still parse, empty JSON is no needs", () => {
    assert.deepStrictEqual(needsOf({ needs: "a|b" }), ["a", "b"]);
    assert.deepStrictEqual(needsOf({ needs: "[]" }), []);
    assert.deepStrictEqual(needsOf({ needs: "not-json" }), ["not-json"]);
  });

  test("JSON needs gate both legacy lane and pool on the real shape", async () => {
    const dep = ledgerRowToCard("t-dep|ch-a|implement|done|[]|0|1797240000000");
    const next = ledgerRowToCard("t-next|ch-a|implement|queued|[\"t-dep\"]|0|1797240000001");
    assert.strictEqual(laneTrueDispatchable({ lane: { cards: [next] }, needsStatus: {} }), false);
    assert.strictEqual(laneTrueDispatchable({ lane: { cards: [next] }, needsStatus: { "t-dep": "done" } }), true);
    const units = await poolStartedUnits({ cards: [dep, next], needsStatus: { "t-dep": "done" }, slots: 3 });
    assert.strictEqual(units.length, 1);
    assert.deepStrictEqual(units[0].cardIds, ["t-next"]);
  });
});

describe("legacyLanesForBeat (old path: lane=change)", () => {
  test("launches a lane for a change with live cards even if needs unsatisfied (the spin)", () => {
    const changes = [{
      changeId: "ch-spin",
      cards: [
        card({ taskId: "s-1", changeId: "ch-spin", status: "queued", needs: ["missing-pre"] }),
        card({ taskId: "s-2", changeId: "ch-spin", kind: "review", status: "ready", needs: [] }),
      ],
    }];
    const lanes = legacyLanesForBeat({ changes });
    assert.strictEqual(lanes.length, 1, "old path launches one lane for ch-spin");
    assert.strictEqual(lanes[0].changeId, "ch-spin");
    assert.strictEqual(lanes[0].cards.length, 2);
  });

  test("skips archived changes", () => {
    const changes = [
      { changeId: "ch-a", cards: [card({ taskId: "a-1", changeId: "ch-a" })] },
      { changeId: "ch-b", archived: true, cards: [card({ taskId: "b-1", changeId: "ch-b" })] },
    ];
    const lanes = legacyLanesForBeat({ changes });
    assert.strictEqual(lanes.length, 1);
    assert.strictEqual(lanes[0].changeId, "ch-a");
  });

  test("excludes merge placeholder cards", () => {
    const changes = [{
      changeId: "ch-m",
      cards: [
        card({ taskId: "m-1", changeId: "ch-m" }),
        card({ taskId: "m-2--merge", changeId: "ch-m", kind: "review", status: "ready", needs: [] }),
      ],
    }];
    const lanes = legacyLanesForBeat({ changes });
    // only the non-merge card counts for launching
    assert.strictEqual(lanes[0].cards.length, 1);
    assert.strictEqual(lanes[0].cards[0].taskId, "m-1");
  });
});

describe("laneTrueDispatchable", () => {
  test("lane with only needs-gated cards is NOT dispatchable", () => {
    const lane = {
      changeId: "ch",
      cards: [
        card({ taskId: "c1", status: "queued", needs: ["not-done"] }),
        card({ taskId: "c2", status: "ready", needs: ["not-done-either"] }),
      ],
    };
    assert.strictEqual(laneTrueDispatchable({ lane, needsStatus: {} }), false);
  });

  test("lane with ≥1 genuinely dispatchable card IS dispatchable", () => {
    const lane = {
      changeId: "ch",
      cards: [
        card({ taskId: "c1", status: "queued", needs: ["done"] }),
        card({ taskId: "c2", status: "ready", needs: [] }),
      ],
    };
    assert.strictEqual(laneTrueDispatchable({ lane, needsStatus: { done: "done" } }), true);
  });
});

describe("poolStartedUnits (pool path)", () => {
  test("produces NO units when all cards are needs-gated (negative self-proof)", async () => {
    const cards = [
      card({ taskId: "s-1", changeId: "ch-spin", status: "queued", needs: ["missing-pre"] }),
      card({ taskId: "s-2", changeId: "ch-spin", kind: "review", status: "ready", needs: ["missing-pre"] }),
    ];
    const needsStatus = {}; // nothing done → both cards needs unsatisfied
    const units = await poolStartedUnits({ cards, needsStatus, slots: 6 });
    assert.strictEqual(units.length, 0, "pool path must NOT produce tasks for all-needs-gated change");
  });

  test("produces units for dispatchable cards only", async () => {
    // dim a slot: one review needs a done task that isn't → pool starts only the dispatchable one,
    // so a regression that ignores needs would start both and drop the rate below 1.
    const cards = [
      card({ taskId: "done-1", changeId: "ch", status: "done", needs: [] }),
      card({ taskId: "next", changeId: "ch", status: "queued", needs: ["done-1"] }),
      card({ taskId: "review", changeId: "ch", kind: "review", status: "ready", needs: ["missing-done"] }),
    ];
    const units = await poolStartedUnits({ cards, needsStatus: { "done-1": "done" }, slots: 6 });
    assert.strictEqual(units.length, 1, "pool only starts the genuinely dispatchable task");
    for (const u of units) {
      assert.ok(u.dispatchable, "every started unit must carry ≥1 dispatchable card");
    }
  });

  test("batches cross-change review cards into one task (spec: review 1-5 cross change)", async () => {
    const cards = [
      card({ taskId: "a-r", changeId: "ch-a", kind: "review", status: "ready", needs: [] }),
      card({ taskId: "b-r", changeId: "ch-b", kind: "review", status: "ready", needs: [] }),
      card({ taskId: "c-r", changeId: "ch-c", kind: "review", status: "ready", needs: [] }),
    ];
    const units = await poolStartedUnits({ cards, needsStatus: {}, slots: 6 });
    // 3 reviews from 3 changes → batched into ≤1 task (max 5 per review task)
    assert.strictEqual(units.length, 1, "3 cross-change reviews should batch into one task");
    const unit = units[0];
    assert.strictEqual(unit.cardIds.length, 3, "batched task carries all 3 review cards");
  });
});

describe("beatCompare (one shadow beat)", () => {
  test("legacy rate = 0 for a fully needs-blocked change; pool path produces NO task at all", async () => {
    // ch-spin: live cards ALL needs-gated → old path launches lane, pool produces nothing.
    // This is the spec's negative self-proof: a spin lane must not be mistaken for a pool task.
    const cards = [
      card({ taskId: "s-1", changeId: "ch-spin", status: "queued", needs: ["missing"] }),
      card({ taskId: "s-2", changeId: "ch-spin", kind: "review", status: "ready", needs: ["missing"] }),
    ];
    const lanes = legacyLanesForBeat({ changes: [{ changeId: "ch-spin", cards }] });
    const poolUnits = await poolStartedUnits({ cards, needsStatus: {}, slots: 6 });
    assert.strictEqual(poolUnits.length, 0, "pool must produce no task for an all-needs-blocked change");
    const cmp = beatCompare({ lanes, poolUnits, needsStatus: {} });
    assert.strictEqual(cmp.legacy.rate, 0, "legacy rate 0 when all lanes spin with zero dispatchable cards");
    assert.strictEqual(cmp.pool.rate, 1, "pool rate 1 when no slots used (vacuous truth)");
    assert.deepStrictEqual(cmp.spinningLanes, ["ch-spin"]);
  });

  test("legacy and pool both 100% when all lanes have dispatchable cards", async () => {
    const lanes = [{
      changeId: "ch-ok",
      cards: [card({ taskId: "ok-1", status: "ready", needs: [] })],
    }];
    const poolUnits = [{ slotId: 1, taskId: "task-1", cardIds: ["ok-1"], dispatchable: true }];
    const cmp = beatCompare({ lanes, poolUnits, needsStatus: {} });
    assert.strictEqual(cmp.legacy.rate, 1);
    assert.strictEqual(cmp.pool.rate, 1);
  });
});

describe("rollup (multi-beat aggregate)", () => {
  test("aggregates rates across beats", () => {
    const beats = [
      { legacy: { started: 2, dispatchable: 1 }, pool: { started: 2, dispatchable: 2 }, spinningLanes: ["x"] },
      { legacy: { started: 3, dispatchable: 3 }, pool: { started: 3, dispatchable: 3 }, spinningLanes: [] },
    ];
    const sum = rollup(beats);
    assert.strictEqual(sum.legacy.started, 5);
    assert.strictEqual(sum.legacy.dispatchable, 4);
    assert.strictEqual(sum.legacy.rate, 4 / 5);
    assert.strictEqual(sum.pool.started, 5);
    assert.strictEqual(sum.pool.dispatchable, 5);
    assert.strictEqual(sum.pool.rate, 1);
    assert.strictEqual(sum.spinningLanesSeen, true);
  });
});

describe("selfProveScenario (deterministic built-in scenario)", () => {
  test("ch-spin is the negative case: all cards needs-gated for legacy but not for pool", () => {
    const s = selfProveScenario();
    // ch-healthy has done+queued with needs; ch-spin has needs-gated implement + review
    const lanes = legacyLanesForBeat({ changes: s.changes });
    const spinLane = lanes.find((l) => l.changeId === "ch-spin");
    assert.ok(spinLane, "legacy launches lane for ch-spin");
    // But needsStatus only has ch-healthy-1 done
    assert.strictEqual(laneTrueDispatchable({ lane: spinLane, needsStatus: s.needsStatus }), false);
  });
});

describe("spec scenario: 池喂满 — 18 slots fed within beats with ≥1 dispatchable card each", () => {
  test("18 dispatchable implement tasks → 18 slots started, all true-dispatchable", async () => {
    // create 18 changes each with one ready implement card (no needs)
    const cards = [];
    for (let i = 1; i <= 18; i++) {
      cards.push(card({ taskId: `t-${i}`, changeId: `ch-${i}`, status: "ready", needs: [] }));
    }
    const units = await poolStartedUnits({ cards, needsStatus: {}, slots: 18 });
    assert.strictEqual(units.length, 18, "all 18 slots should be filled");
    for (const u of units) {
      assert.ok(u.dispatchable, `slot ${u.slotId} task ${u.taskId} must be true-dispatchable`);
    }
  });
});

describe("CLI: node tide-pool-shadow-compare.mjs --hours 1", () => {
  test("self-prove runs and exits 0", async () => {
    const { execFileSync } = await import("node:child_process");
    const out = execFileSync(process.execPath, ["scripts/tide-pool-shadow-compare.mjs", "--self-prove", "--hours", "1"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    });
    assert.match(out, /self-prove 1h/);
    assert.match(out, /pool.*真可派率 100%/);
  });

  test("default command exits 0 on a real ledger slice (or self-prove when absent)", async () => {
    const { execFileSync } = await import("node:child_process");
    const out = execFileSync(process.execPath, ["scripts/tide-pool-shadow-compare.mjs", "--hours", "1"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
    });
    assert.match(out, /tide pool shadow-compare/);
    assert.match(out, /pool\(card→task\):.*真可派率 100%/);
  });
});

describe("unpinned-branch pins (round-3 dispatch)", () => {
  test("needsBlockedCount names each change whose live cards are all needs-gated", async () => {
    const cards = [
      card({ taskId: "b-1", changeId: "ch-blocked", status: "ready", needs: ["missing"] }),
      card({ taskId: "b-2", changeId: "ch-blocked", status: "queued", needs: ["missing"] }),
      card({ taskId: "g-1", changeId: "ch-go", status: "ready", needs: [] }),
    ];
    const lanes = legacyLanesForBeat({
      changes: [
        { changeId: "ch-blocked", cards: cards.filter((c) => c.changeId === "ch-blocked") },
        { changeId: "ch-go", cards: cards.filter((c) => c.changeId === "ch-go") },
      ],
    });
    const poolUnits = await poolStartedUnits({ cards, needsStatus: {}, slots: 6 });
    const cmp = beatCompare({ lanes, poolUnits, needsStatus: {} });
    assert.deepStrictEqual(cmp.needsBlockedCount, ["ch-blocked"],
      "only the all-gated change is named; ch-go must not appear");
  });

  test("rollup of zero beats reports vacuous rates 1 and no spin seen", () => {
    const sum = rollup([]);
    assert.strictEqual(sum.beats, 0);
    assert.strictEqual(sum.legacy.rate, 1);
    assert.strictEqual(sum.pool.rate, 1);
    assert.strictEqual(sum.spinningLanesSeen, false);
  });

  test("poolStartedUnits with fewer slots than tasks fills only slotCount units", async () => {
    const cards = Array.from({ length: 5 }, (_, i) =>
      card({ taskId: `p-${i}`, changeId: `ch-${i}`, status: "ready", needs: [] }));
    const units = await poolStartedUnits({ cards, needsStatus: {}, slots: 2 });
    assert.strictEqual(units.length, 2, "2 slots → exactly 2 started units");
    for (const u of units) assert.ok(u.dispatchable);
  });

  test("needsOf passes through real array form and treats null/blank as no needs", () => {
    assert.deepStrictEqual(needsOf({ needs: ["x", "y"] }), ["x", "y"]);
    assert.deepStrictEqual(needsOf({ needs: null }), []);
    assert.deepStrictEqual(needsOf({ needs: "  " }), []);
    assert.deepStrictEqual(needsOf(undefined), []);
  });
});

/*
 * Run: node --test scripts/tide-pool-shadow-compare.test.mjs
 */