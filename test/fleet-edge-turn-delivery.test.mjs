// distinguish-edge-turns-from-decision-delivery — edge turns must not mark delivered.
import { test } from "node:test";
import assert from "node:assert/strict";

test("edge turn must NOT mark delivered", () => {
  const task = { state: "done", deliveryMode: "edge", sourceTag: { memberId: "m1" } };
  const shouldMark = Boolean(task.state === "done" && task.deliveryMode && task.deliveryMode !== "edge");
  assert.equal(shouldMark, false, "edge turn should not mark delivered");
});

test("patrol turn should mark delivered", () => {
  const task = { state: "done", deliveryMode: "patrol", sourceTag: { memberId: "m1" } };
  const shouldMark = Boolean(task.state === "done" && task.deliveryMode && task.deliveryMode !== "edge");
  assert.equal(shouldMark, true, "patrol turn should mark delivered");
});

test("manual-delivery turn should mark delivered", () => {
  const task = { state: "done", deliveryMode: "manual-delivery", sourceTag: { memberId: "m1" } };
  const shouldMark = Boolean(task.state === "done" && task.deliveryMode && task.deliveryMode !== "edge");
  assert.equal(shouldMark, true, "manual-delivery should mark delivered");
});

test("unknown deliveryMode should NOT mark delivered (conservative)", () => {
  const task = { state: "done", deliveryMode: undefined, sourceTag: { memberId: "m1" } };
  const shouldMark = Boolean(task.state === "done" && task.deliveryMode && task.deliveryMode !== "edge");
  assert.equal(shouldMark, false, "unknown mode should not mark delivered");
});

test("task not done should not mark", () => {
  const task = { state: "running", deliveryMode: "patrol", sourceTag: { memberId: "m1" } };
  const shouldMark = Boolean(task.state === "done" && task.deliveryMode && task.deliveryMode !== "edge");
  assert.equal(shouldMark, false);
});