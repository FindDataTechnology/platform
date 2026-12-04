// First-run observation tests (first-agent-steward-default 1.1/1.2). Pure.
// Run: node --test scripts/test-steward-first-run.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { deriveFirstRunObservation } from "../server/steward-first-run.js";

test("failing seat becomes the gap with a checkable member id", () => {
  const out = deriveFirstRunObservation({
    fleets: [{ id: "f1", name: "法规主编舰队" }],
    members: [{ id: "m1", fleetId: "f1", title: "法规巡检员" }, { id: "m2", fleetId: "f1", title: "主编" }],
    runsByMember: { m1: { turns: 10, failed: 8 }, m2: { turns: 10, failed: 0 } },
    profile: { roles: ["legal"] },
  });
  assert.equal(out.empty, false);
  assert.ok(out.observations.some((s) => s.includes("1 支舰队") && s.includes("2 个岗位")));
  assert.equal(out.gap.kind, "failing-seat");
  assert.equal(out.gap.memberId, "m1");
  assert.match(out.gap.text, /连续失败/);
  assert.deepEqual(out.gap.evidence, { memberId: "m1", failed: 8, turns: 10 });
  // The welcome card deep-links to this post's cockpit; the coordinate must
  // ride the gap (make-firstrun-gap-actionable).
  assert.equal(out.gap.fleetId, "f1");
});

test("failing seat without a fleetId stays text-only (no dead button)", () => {
  const out = deriveFirstRunObservation({
    fleets: [{ id: "f1", name: "F" }],
    members: [{ id: "m1", title: "法规巡检员" }], // no fleetId on the member
    runsByMember: { m1: { turns: 10, failed: 8 } },
  });
  assert.equal(out.gap.kind, "failing-seat");
  assert.equal(out.gap.fleetId, null);
  assert.match(out.gap.text, /连续失败/); // the fact is never swallowed
});

test("no signal: explicit '还看不出' + a single real start, no fabricated observation", () => {
  const out = deriveFirstRunObservation({});
  assert.equal(out.empty, true);
  assert.equal(out.error, null);
  assert.equal(out.gap.kind, "start");
  assert.ok(out.observations.join(" ").includes("还看不出"));
});

test("read error is surfaced, not disguised as empty", () => {
  const out = deriveFirstRunObservation({ error: "boom" });
  assert.equal(out.error, "boom");
  assert.equal(out.empty, false);
  assert.equal(out.gap, null);
});

test("fleets but no profile and no failing: profile-missing gap", () => {
  const out = deriveFirstRunObservation({
    fleets: [{ id: "f1", name: "F" }],
    members: [{ id: "m1", fleetId: "f1", title: "岗" }],
    runsByMember: { m1: { turns: 10, failed: 1 } },
  });
  assert.equal(out.empty, false);
  assert.equal(out.gap.kind, "profile-missing");
  assert.ok(out.observations.some((s) => s.includes("画像未采集")));
});

test("isolated failures (below floor) are not flagged; profile present -> no gap", () => {
  const out = deriveFirstRunObservation({
    fleets: [{ id: "f1", name: "F" }],
    members: [{ id: "m1", fleetId: "f1", title: "岗" }],
    runsByMember: { m1: { turns: 10, failed: 3 } },
    profile: { note: "做跨境电商" },
  });
  assert.equal(out.empty, false);
  assert.equal(out.gap, null);
  assert.ok(out.observations.some((s) => s.includes("做跨境电商")));
});
