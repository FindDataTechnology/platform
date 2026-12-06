// Team steward sweep tests (optimize-steward-default-agent 3.1–3.4).
// Pure planner + a fake-DB runner: no server, no dsh, no network.
// Run: node --test scripts/test-team-steward-sweep.mjs

import test from "node:test";
import assert from "node:assert/strict";
import {
  isoWeekKey,
  detectTeamGaps,
  matchMarketGaps,
  planStewardProposals,
  runStewardSweep,
  attachStewardSweep,
} from "../server/team-steward-sweep.js";
import { loadLocalMarketItems } from "../server/team-steward-market.js";

test("loadLocalMarketItems returns coarse market entries and degrades to []", () => {
  const items = loadLocalMarketItems();
  assert.ok(Array.isArray(items) && items.length > 0, "reads the local curated catalogues");
  for (const it of items.slice(0, 5)) {
    assert.equal(typeof it.id, "string");
    assert.equal(typeof it.name, "string");
  }
  assert.deepEqual(loadLocalMarketItems({ root: "/nonexistent-xyz" }), [], "missing files degrade to []");
});

test("isoWeekKey is a stable UTC ISO week string", () => {
  // 2026-12-01 is a Tuesday → same ISO week as 2026-11-30 (Monday).
  assert.equal(isoWeekKey(new Date("2026-12-01T12:00:00Z")), isoWeekKey(new Date("2026-11-30T00:00:00Z")));
  assert.match(isoWeekKey(new Date("2026-12-01T00:00:00Z")), /^\d{4}-W\d{2}$/);
});

test("detectTeamGaps flags a consistently failing seat, not noise", () => {
  const members = [
    { id: "m-fail", title: "撰稿" },
    { id: "m-ok", title: "选题" },
    { id: "m-noise", title: "校对" },
  ];
  const rows = [
    { member_id: "m-fail", turns: 10, ok_count: 2, failed_count: 8 },
    { member_id: "m-ok", turns: 10, ok_count: 10, failed_count: 0 },
    { member_id: "m-noise", turns: 10, ok_count: 7, failed_count: 3 }, // 3 < FAIL_FLOOR
  ];
  const gaps = detectTeamGaps(members, rows);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].kind, "failing-seat");
  assert.equal(gaps[0].memberId, "m-fail");
  assert.equal(gaps[0].evidence.failed, 8);
  assert.match(gaps[0].gapKey, /failing-seat:m-fail/);
});

test("detectTeamGaps ignores members with no turns that week", () => {
  const gaps = detectTeamGaps([{ id: "m-idle", title: "空闲" }], [{ member_id: "m-idle", turns: 0, ok_count: 0, failed_count: 0 }]);
  assert.deepEqual(gaps, []);
});

test("matchMarketGaps is coarse, token-based, and filters installed", () => {
  const profile = { roles: ["stock", "legal"], note: "care about exchange rate and compliance" };
  const catalog = [
    { id: "fx", name: "Exchange rate feed", summary: "daily fx", whenToUse: "when you need exchange rate" },
    { id: "law", name: "Legal corpus", summary: "statutes", whenToUse: "when you need compliance" },
    { id: "cook", name: "Recipe box", summary: "cooking", whenToUse: "meal planning" },
    { id: "fx-installed", name: "exchange rate", summary: "fx", whenToUse: "exchange rate" },
  ];
  const out = matchMarketGaps(profile, catalog, { installed: new Set(["fx-installed"]), limit: 2 });
  const ids = out.map((x) => x.entryId);
  assert.ok(ids.includes("fx"), "fx should match 'exchange'/'rate'");
  assert.ok(!ids.includes("cook"), "unrelated entry must not match");
  assert.ok(!ids.includes("fx-installed"), "installed entry filtered out");
  assert.equal(out[0].coarse, true);
  assert.ok(out[0].evidence.matched.length >= 1);
});

test("matchMarketGaps returns nothing without a profile", () => {
  assert.deepEqual(matchMarketGaps({ roles: [], note: "" }, [{ id: "x", name: "x" }]), []);
});

test("planStewardProposals dedups open topics and bounds per fleet", () => {
  const gaps = [
    { gapKey: "failing-seat:a", kind: "failing-seat", memberId: "a", summary: "A" },
    { gapKey: "failing-seat:b", kind: "failing-seat", memberId: "b", summary: "B" },
  ];
  const market = [
    { gapKey: "market:fx", kind: "market", entryId: "fx", summary: "FX" },
    { gapKey: "market:law", kind: "market", entryId: "law", summary: "LAW" },
  ];
  const open = [{ topicKey: "steward:failing-seat:a" }];
  const out = planStewardProposals({ gaps, market, openDecisions: open, caps: { maxPerFleet: 2 } });
  assert.equal(out.length, 2, "budget caps at maxPerFleet");
  assert.ok(!out.some((p) => p.topicKey === "steward:failing-seat:a"), "already-open topic skipped");
  for (const p of out) assert.match(p.topicKey, /^steward:/);
});

function fakeDb({ fleets = [{ id: "f1", name: "F", state: "active" }], members = {} , rows = {}, decisions = [] } = {}) {
  return {
    listFleets: () => fleets,
    listMembers: (fid) => members[fid] ?? [],
    listDecisions: () => decisions,
    db: {
      prepare(sql) {
        return {
          all(fid) {
            assert.match(sql, /member_turn_daily/);
            return rows[fid] ?? [];
          },
        };
      },
    },
  };
}

test("runStewardSweep proposes for a failing fleet via the propose callback", async () => {
  const db = fakeDb({
    members: { f1: [{ id: "m1", title: "撰稿" }] },
    rows: { f1: [{ member_id: "m1", turns: 10, ok_count: 1, failed_count: 9 }] },
  });
  const seen = [];
  const res = await runStewardSweep({
    fleetsDb: db,
    readProfile: () => ({ roles: ["stock"], note: "" }),
    listMarket: () => [{ id: "fx", name: "exchange rate", whenToUse: "exchange rate" }],
    chooseMember: (ms) => ms[0]?.id ?? null,
    propose: async (p) => seen.push(p),
    now: new Date("2026-12-01T00:00:00Z"),
  });
  assert.ok(res.proposed >= 1);
  assert.ok(seen.some((p) => p.proposal.kind === "failing-seat"));
  assert.ok(seen.some((p) => p.fleetId === "f1" && p.memberId === "m1"));
  for (const p of seen) assert.ok(p.proposal.topicKey.startsWith("steward:"));
});

test("runStewardSweep degrades open when the store throws", async () => {
  const db = { listFleets: () => { throw new Error("boom"); } };
  const res = await runStewardSweep({ fleetsDb: db, propose: async () => {}, now: new Date() });
  assert.equal(res.proposed, 0);
});

test("runStewardSweep skips an empty fleet (no member lane)", async () => {
  const db = fakeDb({ members: { f1: [] }, rows: { f1: [{ member_id: "x", turns: 9, ok_count: 0, failed_count: 9 }] } });
  const seen = [];
  await runStewardSweep({ fleetsDb: db, propose: async (p) => seen.push(p), now: new Date() });
  assert.equal(seen.length, 0);
});

test("attachStewardSweep runs once per week per fleet", async () => {
  const db = fakeDb({
    members: { f1: [{ id: "m1", title: "撰稿" }] },
    rows: { f1: [{ member_id: "m1", turns: 10, ok_count: 0, failed_count: 10 }] },
  });
  const seen = [];
  const handle = attachStewardSweep({
    fleetsDb: db,
    propose: async (p) => seen.push(p),
    now: () => new Date("2026-12-01T00:00:00Z"),
    intervalMs: 1e9,
  });
  await handle.first;
  const firstCount = seen.length;
  const second = await handle.sweep(); // same week → nothing due
  clearInterval(handle.timer);
  assert.ok(firstCount >= 1);
  assert.equal(second.proposed, 0);
});

// 5.2 「提议≠生效」的机器可核形态：周扫源码里没有 apply/写结构路径。审批在
// human 侧，sweep 只往 decision 车道追加 pending 项——它若出现任何 .apply/
// approve/.patch/.update 或直接写库，就越过了「人批才生效」这条线。
test("the sweep has no apply path: source carries no structure write", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../server/team-steward-sweep.js", import.meta.url), "utf8");
  // Strip block + line comments so prose like "nothing here writes" doesn't trip.
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  for (const forbidden of [".apply(", "approve", ".patch(", ".update(", "writeFile", "INSERT INTO", "UPDATE ", "DELETE FROM", "setState(", ".publish("]) {
    assert.equal(code.includes(forbidden), false, `sweep must not write/apply: found ${forbidden}`);
  }
});
