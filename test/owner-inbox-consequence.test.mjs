// fix-steward-proposal-consequence-and-action — a type with no approval callback
// must be described as advice, not rendered as a ruling. The consequence now
// carries the flags the envelope turns into `actions`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { consequenceFor, fleetItem } from "../server/owner-inbox.js";

const fleet = { id: "f1", name: "F" };
const baseItem = {
  id: "i1",
  question: "Q?",
  title: "Q?",
  severity: "normal",
  state: "open",
  submittedAt: 1,
};

describe("fleetItem — no button without a landing", () => {
  it("unknown type + non-empty options yields NO actions and NO options (negative case)", () => {
    const out = fleetItem({
      fleet,
      bucket: "waiting",
      member: { targetKind: "persona" },
      item: { ...baseItem, itemType: "mystery-type", options: [{ value: "approve", label: "采纳" }] },
    });
    assert.equal(out.actions.length, 0);
    assert.deepEqual(out.options, []);
  });

  it("steward-proposal is advisory: only a defined 'ignore' action, no approve", () => {
    const out = fleetItem({
      fleet,
      bucket: "waiting",
      member: { targetKind: "persona" },
      item: { ...baseItem, itemType: "steward-proposal", detail: { kind: "market" }, options: [{ value: "approve", label: "采纳" }] },
    });
    assert.equal(out.actions.some((a) => a.op === "approve"), false);
    assert.equal(out.actions.length, 1);
    assert.equal(out.actions[0].op, "reject");
    assert.deepEqual(out.options, []);
  });

  it("a plain decision keeps approve/reject/amend (unchanged behaviour)", () => {
    const out = fleetItem({
      fleet,
      bucket: "waiting",
      member: { targetKind: "persona" },
      item: { ...baseItem, itemType: "decision", options: [{ value: "ok", label: "批准" }] },
    });
    const ops = out.actions.map((a) => a.op);
    assert.deepEqual(ops, ["approve", "reject", "amend"]);
  });
});

describe("consequenceFor — steward-proposal", () => {
  it("market proposal is advisory: approval does not change anything", () => {
    const c = consequenceFor({ itemType: "steward-proposal", detail: { kind: "market", entryId: "lex-platform-v1" } });
    assert.equal(c.advisoryOnly, true);
    assert.equal(c.unknownType, undefined);
    assert.match(c.approvedEffect, /仅供知悉/);
    assert.match(c.approvedEffect, /批准不会自动改变现状/);
  });

  it("failing-seat proposal is advisory too", () => {
    const c = consequenceFor({ itemType: "steward-proposal", detail: { kind: "failing-seat" } });
    assert.equal(c.advisoryOnly, true);
    assert.match(c.approvedEffect, /岗位失败建议/);
  });
});

describe("consequenceFor — unknown type", () => {
  it("unknown itemType is flagged so actions can be suppressed", () => {
    const c = consequenceFor({ itemType: "mystery-type", detail: {} });
    assert.equal(c.unknownType, true);
    assert.match(c.approvedEffect, /未知条目类型/);
  });
});

describe("consequenceFor — config-change copy matches implementation", () => {
  it("no longer claims the live cluster is exported as a template", () => {
    const c = consequenceFor({ itemType: "config-change", detail: { changes: { name: "x" } } });
    assert.doesNotMatch(c.approvedEffect, /现役集群导出为模板/);
    assert.match(c.approvedEffect, /铸成新版本/);
    assert.match(c.approvedEffect, /轴迭代行/);
  });
});

describe("consequenceFor — usage-iteration (team-builder us-tb-self-iteration-usage)", () => {
  it("is a known type: approval applies the proposal then next cycle re-verifies; config unchanged before approval", () => {
    const c = consequenceFor({
      itemType: "usage-iteration",
      detail: { kind: "memory", memberId: "m1", changes: { field: "memory" } },
    });
    assert.equal(c.unknownType, undefined);
    assert.equal(c.advisoryOnly, undefined);
    assert.match(c.approvedEffect, /记忆章程/);
    assert.match(c.approvedEffect, /复验/);
    assert.match(c.approvedEffect, /批准前团队配置不变/);
  });

  it("fleetItem exposes approve/reject/amend actions and keeps the options for a usage-iteration sheet", () => {
    const out = fleetItem({
      fleet,
      bucket: "waiting",
      member: { targetKind: "persona" },
      item: {
        ...baseItem,
        itemType: "usage-iteration",
        detail: { kind: "persona", memberId: "m1" },
        options: [
          { value: "approve", label: "批准落地" },
          { value: "reject", label: "驳回" },
        ],
      },
    });
    assert.deepEqual(out.actions.map((a) => a.op), ["approve", "reject", "amend"]);
    assert.equal(out.options.length, 2);
    assert.equal(out.itemType, "usage-iteration");
    assert.equal(out.consequence, consequenceFor({ itemType: "usage-iteration", detail: { kind: "persona", memberId: "m1" } }).approvedEffect);
  });
});
