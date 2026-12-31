// Dispatch, evidence and executor contract (facet-work-route 4.1/4.2/5.1):
// dispatch is replayable and never treats `unknown` as present; executors fail
// at registration; evidence is three-state and `unknown` never becomes pass.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dispatch,
  evaluateEvidence,
  assertExecutor,
  createExecutorRegistry,
  EVIDENCE_KINDS,
} from "../packages/facet-kernel/src/work.js";

const listings = [
  { id: "b", type: "persona", verified: "present", capabilities: ["shell"], score: 0.8, harness: "claude-code" },
  { id: "a", type: "tool", verified: "present", capabilities: ["shell"], score: 0.8, harness: "tool" },
  { id: "c", type: "persona", verified: "unknown", capabilities: ["shell"], score: 0.99, harness: "claude-code" },
  { id: "d", type: "persona", verified: "present", capabilities: [], score: 1, harness: "claude-code" },
  { id: "e", type: "a2a", verified: "present", capabilities: ["shell"], score: 0.5, harness: "qwen" },
];

test("dispatch: deterministic order (score desc, id asc), unknown excluded", () => {
  const first = dispatch({ capabilities: ["shell"] }, listings, []);
  assert.deepEqual(first.map((c) => c.id), ["a", "b", "e"]);
  const second = dispatch(["shell"], listings, []);
  assert.deepEqual(second, first, "no randomness; same input, same candidate list");
});

test("dispatch: allowed_harnesses is a hard filter; no candidate means empty", () => {
  assert.deepEqual(dispatch(["shell"], listings, ["qwen"]).map((c) => c.id), ["e"]);
  assert.deepEqual(dispatch(["shell"], listings, ["missing"]), []);
  assert.deepEqual(dispatch(["gpu"], listings, []), [], "no listing has the capability");
  assert.deepEqual(dispatch(["shell"], [{ id: "u", verified: "unknown", capabilities: ["shell"] }], []), []);
});

test("dispatch: accepts an id→listing map and never invents a fifth type", () => {
  const map = Object.fromEntries(listings.map((l) => [l.id, l]));
  assert.deepEqual(dispatch(["shell"], map, []).map((c) => c.id), ["a", "b", "e"]);
  assert.deepEqual(dispatch(["shell"], [{ id: "x", type: "robot", verified: "present", capabilities: ["shell"] }], []), []);
});

test("executor contract: a missing execute fails at registration, not mid-run", () => {
  assert.throws(() => assertExecutor({ name: "bad", kind: "tool", capabilities: [] }), (err) => err.code === "INVALID_EXECUTOR" && /execute/.test(err.message));
  assert.throws(() => assertExecutor({ name: "bad", kind: "robot", capabilities: [], execute() {} }), /kind must be tool\|harness/);
  const registry = createExecutorRegistry();
  assert.throws(() => registry.register({ name: "bad", kind: "tool", capabilities: [] }), /execute/);
  registry.register({ name: "good", kind: "tool", capabilities: ["shell"], execute() {} });
  assert.deepEqual(registry.names(), ["good"]);
  assert.deepEqual(registry.match({ kinds: ["harness"] }), []);
});

test("evidence: pass / fail / unknown are distinct and third-party replayable", () => {
  const acceptance = [
    { id: "out", kind: "output-contains", expect: "OK" },
    { id: "code", kind: "exit-code", expect: 0 },
  ];
  const pass = evaluateEvidence(acceptance, { output: "OK done", facts: { exitCode: 0 } });
  assert.equal(pass.outcome, "pass");
  const again = evaluateEvidence(acceptance, { output: "OK done", facts: { exitCode: 0 } });
  assert.deepEqual(again, pass, "same evidence, same verdict");

  const fail = evaluateEvidence(acceptance, { output: "nope", facts: { exitCode: 0 } });
  assert.equal(fail.outcome, "fail");
  assert.equal(fail.failed[0].id, "out");

  const unknown = evaluateEvidence(acceptance, { output: "OK", facts: {} });
  assert.equal(unknown.outcome, "unknown");
  assert.equal(unknown.items.find((i) => i.id === "code").outcome, "unknown", "an unrunnable check is not a pass");
});

test("evidence: llm-judged needs an injected judge; a throwing judge is unknown", () => {
  const noJudge = evaluateEvidence([{ id: "j", kind: "llm-judged", rubric: "fine" }], { success: true }, { judge: null });
  assert.equal(noJudge.outcome, "unknown");
  assert.equal(noJudge.items[0].reason, "no judge supplied");

  const yes = evaluateEvidence([{ id: "j", kind: "llm-judged", rubric: "fine" }], { success: true }, { judge: () => true });
  assert.equal(yes.outcome, "pass");
  const thrown = evaluateEvidence([{ id: "j", kind: "llm-judged", rubric: "fine" }], {}, { judge: () => { throw new Error("judge offline"); } });
  assert.equal(thrown.outcome, "unknown");
  assert.match(thrown.items[0].reason, /judge threw/);
});

test("evidence: an unsupported kind is unknown (fail closed), never pass", () => {
  const verdict = evaluateEvidence([{ id: "x", kind: "vibes", rubric: "good" }], { success: true });
  assert.equal(verdict.outcome, "unknown");
  assert.match(verdict.items[0].reason, /unsupported assertion kind/);
  assert.deepEqual([...EVIDENCE_KINDS], ["artifact-exists", "command-succeeds", "output-contains", "file-contains", "exit-code", "llm-judged"]);
});
