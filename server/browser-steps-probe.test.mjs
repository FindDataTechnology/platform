// Shorthand step normalization + single-execution for browser-steps assertions.
//
// Two defects measured 2026-12-14 while watching tide-board-usable 3.1:
//   ① cards write `- goto: url` / `- screenshot: true`, the provider only
//     consumed `{op:"goto", url}` — every shorthand step fell through → the
//     browser run answered "no recognizable steps" → acceptance stayed unknown
//     and NO screenshot was ever produced (the evidence chain's silent hole);
//   ② resolveBrowserSteps + resolveBrowserEvidence each called the runner, so
//     one declaration ran the browser twice (two sessions, two screenshots).
import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeBrowserSteps, resolveBrowserAssertions } from "./browser-steps-probe.js";

test("shorthand steps become canonical op steps", () => {
  const out = normalizeBrowserSteps([
    { goto: "http://127.0.0.1:3210/#/fleets" },
    { assertText: "我的团队" },
    { screenshot: true },
  ]);
  assert.deepEqual(out, [
    { op: "goto", url: "http://127.0.0.1:3210/#/fleets" },
    { op: "assertText", text: "我的团队" },
    { op: "screenshot" },
  ]);
});

test("canonical steps pass through untouched", () => {
  const steps = [{ op: "goto", url: "x" }, { op: "assertVisible", target: "y", timeout: 5000 }];
  assert.deepEqual(normalizeBrowserSteps(steps), steps);
});

test("unrecognizable steps stay as-is (provider judges them, not us)", () => {
  assert.deepEqual(normalizeBrowserSteps([{ mystery: 1 }]), [{ mystery: 1 }]);
  assert.deepEqual(normalizeBrowserSteps(null), []);
});

test("one declaration runs the runner exactly once and yields both faces", async () => {
  let calls = 0;
  const runner = async (a) => {
    calls += 1;
    return { status: "pass", evidence: { artifacts: [{ kind: "screenshot", step: 1, path: `o/${a.id}/s.png` }] } };
  };
  const declared = [
    { id: "b1", kind: "browser-steps", steps: [{ goto: "x" }] },
    { id: "f1", kind: "file-contains", target: "a", expect: "b" },
  ];
  const { statuses, evidence } = await resolveBrowserAssertions(declared, runner);
  assert.equal(calls, 1, "single execution per assertion");
  assert.deepEqual(statuses, { b1: "pass" });
  assert.equal(evidence.b1.status, "pass");
  assert.equal(evidence.b1.evidence.artifacts[0].path, "o/b1/s.png");
});

test("bare-string runner answers still resolve (back-compat)", async () => {
  const { statuses, evidence } = await resolveBrowserAssertions(
    [{ id: "b1", kind: "browser-steps", steps: [{ goto: "x" }] }],
    async () => "fail",
  );
  assert.deepEqual(statuses, { b1: "fail" });
  assert.deepEqual(evidence, {});
});

test("no runner leaves both maps empty (unknown, never pass)", async () => {
  const out = await resolveBrowserAssertions([{ id: "b1", kind: "browser-steps", steps: [{ goto: "x" }] }], null);
  assert.deepEqual(out, { statuses: {}, evidence: {} });
});
