// age-and-batch-inbox-stale-items — the read-face age buckets and the
// "cannot be evaluated" marker. Pure server derivations, no storage touched.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { stalenessOf, unevaluableReasonOf, buildInbox } from "../server/owner-inbox.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-04T00:00:00Z");

describe("stalenessOf boundaries", () => {
  it("6 days is new; 7 days is stale", () => {
    assert.deepEqual(stalenessOf(NOW - 6 * DAY, NOW), { ageDays: 6, staleness: "new" });
    assert.deepEqual(stalenessOf(NOW - 7 * DAY, NOW), { ageDays: 7, staleness: "stale" });
  });
  it("30 days is stale; 31 days is ancient", () => {
    assert.equal(stalenessOf(NOW - 30 * DAY, NOW).staleness, "stale");
    assert.equal(stalenessOf(NOW - 31 * DAY, NOW).staleness, "ancient");
  });
  it("missing timestamp is new with null age — never called ancient", () => {
    assert.deepEqual(stalenessOf(null, NOW), { ageDays: null, staleness: "new" });
  });
  it("an ISO string timestamp parses (notifications store TEXT)", () => {
    const old = new Date(NOW - 10 * DAY).toISOString();
    assert.deepEqual(stalenessOf(old, NOW), { ageDays: 10, staleness: "stale" });
    const fresh = new Date(NOW - 1 * DAY).toISOString();
    assert.deepEqual(stalenessOf(fresh, NOW), { ageDays: 1, staleness: "new" });
  });
  it("an unparseable string is new, not ancient", () => {
    assert.deepEqual(stalenessOf("not-a-date", NOW), { ageDays: null, staleness: "new" });
  });
});

describe("unevaluableReasonOf", () => {
  it("missing scenario prompt is unevaluable", () => {
    const r = unevaluableReasonOf({ error: "evaluation failed", reason: "scenario prompt is required (the evidence scene)" }, true);
    assert.match(String(r), /scenario prompt is required/);
  });
  it("a passed / non-unevaluated report is NOT marked", () => {
    assert.equal(unevaluableReasonOf({ passed: true }, false), null);
  });
  it("unknown reason stays honestly unevaluated, not impossible", () => {
    assert.equal(unevaluableReasonOf({ error: "lane crashed" }, true), null);
  });
});

describe("buildInbox derives age on every item", () => {
  it("a 40-day-old waiting item comes back ancient + ageDays 40", () => {
    const table = {
      "skill-candidate": () => [
        { laneId: "skill-candidate", itemRef: "c1", bucket: "waiting", submittedAt: Date.now() - 40 * DAY },
      ],
    };
    const out = buildInbox({ email: "a@b" }, { lanes: ["skill-candidate"], table });
    const item = out.lanes[0].items[0];
    assert.equal(item.ageDays, 40);
    assert.equal(item.staleness, "ancient");
  });
  it("a string created_at is aged too (notification lane)", () => {
    const table = {
      notification: () => [
        { laneId: "notification", itemRef: "n1", bucket: "waiting", submittedAt: new Date(Date.now() - 9 * DAY).toISOString() },
      ],
    };
    const out = buildInbox({ email: "a@b" }, { lanes: ["notification"], table });
    assert.equal(out.lanes[0].items[0].staleness, "stale");
  });
});
