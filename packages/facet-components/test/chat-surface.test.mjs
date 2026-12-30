import test from "node:test";
import assert from "node:assert/strict";

import {
  answerApproval,
  createApproval,
  groupToolCalls,
  isTerminal,
  toolGroupStatus,
} from "../src/chat/contract.mjs";

test("consecutive tool calls collapse into one trace group", () => {
  const items = groupToolCalls([
    { kind: "text", text: "先查一下" },
    { kind: "tool-call", name: "ability.search", status: "done" },
    { kind: "tool-call", name: "ability.run", status: "running" },
    { kind: "text", text: "结果是" },
    { kind: "tool-call", name: "chart.render", status: "done" },
  ]);
  assert.equal(items.length, 4);
  assert.equal(items[1].kind, "tool-group");
  assert.equal(items[1].calls.length, 2);
  assert.equal(items[1].summary, "2 tool calls");
  assert.equal(items[1].collapsedByDefault, true);
  assert.equal(items[2].kind, "text", "a group breaks at the next assistant text");
  assert.equal(items[3].kind, "tool-call");
});

test("a tool call group reports error over running", () => {
  assert.equal(toolGroupStatus({ calls: [{ status: "done" }, { status: "running" }] }), "running");
  assert.equal(toolGroupStatus({ calls: [{ status: "running" }, { status: "error" }] }), "error");
  assert.equal(toolGroupStatus({ calls: [{ status: "done" }, { status: "done" }] }), "done");
  assert.equal(toolGroupStatus({ calls: [] }), "empty");
});

test("approval card: one terminal answer, later clicks rejected", () => {
  const approval = createApproval({ id: "inv-1", title: "执行 bench.run？" });
  assert.equal(approval.state, "pending");
  assert.equal(isTerminal(approval), false);

  const approved = answerApproval(approval, "approved", 1000);
  assert.equal(approved.state, "approved");
  assert.equal(approved.answeredAt, 1000);
  assert.equal(isTerminal(approved), true);

  assert.throws(() => answerApproval(approved, "denied", 2000), (error) => {
    assert.equal(error.code, "APPROVAL_ALREADY_ANSWERED");
    return true;
  });
});

test("approval expires instead of waiting forever", () => {
  const approval = createApproval({ id: "inv-2", title: "继续？", expiresAt: 5000 });
  const late = answerApproval(approval, "approved", 9000);
  assert.equal(late.state, "expired");
  assert.throws(() => answerApproval(approval, "maybe", 1), /unknown answer/);
  assert.throws(() => createApproval({ title: "无 id" }), /APPROVAL_ID_REQUIRED|id/);
});
