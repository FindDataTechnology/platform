import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  MACHINE_ASSERTION_KINDS,
  TRIAL_ASSERTION_KINDS,
  CARD_ASSERTION_KINDS,
  JUDGE_ASSERTION_CAP,
  normalizeAcceptance,
  normalizeCardAcceptance,
  evaluateAcceptance,
} from "./acceptance.js";

// ── constants ───────────────────────────────────────────────────────────────

test("MACHINE_ASSERTION_KINDS has the four machine kinds", () => {
  assert.deepEqual(MACHINE_ASSERTION_KINDS, ["post-materialized", "first-round-fired", "report-landed", "escalate-bounded"]);
});

test("TRIAL_ASSERTION_KINDS = 4 machine + llm-judged", () => {
  assert.deepEqual(TRIAL_ASSERTION_KINDS, [...MACHINE_ASSERTION_KINDS, "llm-judged"]);
});

test("CARD_ASSERTION_KINDS includes the shared kinds plus extension", () => {
  for (const k of TRIAL_ASSERTION_KINDS) {
    assert.ok(CARD_ASSERTION_KINDS.includes(k), `${k} should be in CARD_ASSERTION_KINDS`);
  }
  for (const k of ["artifact-exists", "command-succeeds", "output-contains", "file-contains", "exit-code", "browser-steps"]) {
    assert.ok(CARD_ASSERTION_KINDS.includes(k), `${k} should be in CARD_ASSERTION_KINDS`);
  }
});

test("CARD_ASSERTION_KINDS is frozen", () => {
  assert.ok(Object.isFrozen(CARD_ASSERTION_KINDS));
});

test("JUDGE_ASSERTION_CAP defaults to 8", () => {
  assert.equal(JUDGE_ASSERTION_CAP, 8);
});

// ── normalizeAcceptance (shared/blueprint tier) ─────────────────────────────

test("normalizeAcceptance: empty list → no errors, no assertions", () => {
  const r = normalizeAcceptance([]);
  assert.deepEqual(r.assertions, []);
  assert.deepEqual(r.errors, []);
});

test("normalizeAcceptance: non-array → empty list", () => {
  const r = normalizeAcceptance(undefined);
  assert.deepEqual(r.assertions, []);
});

test("normalizeAcceptance: valid machine assertion", () => {
  const r = normalizeAcceptance([{ id: "m1", kind: "post-materialized" }]);
  assert.equal(r.errors.length, 0);
  assert.equal(r.assertions.length, 1);
  assert.equal(r.assertions[0].id, "m1");
  assert.equal(r.assertions[0].kind, "post-materialized");
  assert.equal(r.assertions[0].target, null);
  assert.equal(r.assertions[0].expect, null);
});

test("normalizeAcceptance: missing id gets a1", () => {
  const r = normalizeAcceptance([{ kind: "report-landed" }]);
  assert.equal(r.assertions[0].id, "a1");
});

test("normalizeAcceptance: unsupported kind → error", () => {
  const r = normalizeAcceptance([{ id: "x", kind: "not-a-kind" }]);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].code, "acceptance_kind_unsupported");
});

test("normalizeAcceptance: non-object entry → error", () => {
  const r = normalizeAcceptance([null]);
  assert.equal(r.errors[0].code, "acceptance_entry_invalid");
});

test("normalizeAcceptance: llm-judged without rubric → error", () => {
  const r = normalizeAcceptance([{ id: "j", kind: "llm-judged" }]);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].code, "acceptance_rubric_required");
});

test("normalizeAcceptance: llm-judged with rubric → rubric trimmed", () => {
  const r = normalizeAcceptance([{ id: "j", kind: "llm-judged", rubric: "  hello world  " }]);
  assert.equal(r.errors.length, 0);
  assert.equal(r.assertions[0].rubric, "hello world");
});

test("normalizeAcceptance: escalate-bounded non-numeric expect → error", () => {
  const r = normalizeAcceptance([{ id: "e", kind: "escalate-bounded", expect: "many" }]);
  assert.equal(r.errors[0].code, "acceptance_expect_invalid");
});

// ── normalizeCardAcceptance (card/run-card tier) ────────────────────────────

test("normalizeCardAcceptance: empty → no errors", () => {
  const r = normalizeCardAcceptance([]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.assertions, []);
});

test("normalizeCardAcceptance: command-succeeds accepted", () => {
  const r = normalizeCardAcceptance([{ id: "c", kind: "command-succeeds", target: "echo hi" }]);
  assert.equal(r.errors.length, 0);
  assert.equal(r.assertions[0].kind, "command-succeeds");
});

test("normalizeCardAcceptance: command-succeeds keeps timeoutMs (evaluator reads it; default is 120s)", () => {
  const r = normalizeCardAcceptance([{ id: "c", kind: "command-succeeds", target: "echo hi", timeoutMs: 1800000 }]);
  assert.equal(r.errors.length, 0);
  assert.equal(r.assertions[0].timeoutMs, 1800000, "timeoutMs 不能在这一层被重建丢掉");
  // 没有 / 非法 → 不凭空写一个字段，evaluator 走 120_000 默认
  const bare = normalizeCardAcceptance([{ id: "c", kind: "command-succeeds", target: "echo hi", timeoutMs: 0 }]);
  assert.equal("timeoutMs" in bare.assertions[0], false);
});

test("normalizeCardAcceptance: output-contains needs expect string", () => {
  const r = normalizeCardAcceptance([{ id: "o", kind: "output-contains" }]);
  assert.ok(r.errors.some((e) => e.error.includes("output-contains")));
});

test("normalizeCardAcceptance: file-contains needs target + expect", () => {
  const r = normalizeCardAcceptance([{ id: "f", kind: "file-contains", expect: "text" }]);
  assert.ok(r.errors.some((e) => e.error.includes("file-contains")));
});

test("normalizeCardAcceptance: artifact-exists needs target path", () => {
  const r = normalizeCardAcceptance([{ id: "a", kind: "artifact-exists" }]);
  assert.ok(r.errors.some((e) => e.error.includes("artifact-exists")));
});

test("normalizeCardAcceptance: exit-code needs numeric expect", () => {
  const r = normalizeCardAcceptance([{ id: "x", kind: "exit-code", expect: "0" }]);
  assert.equal(r.errors.length, 0);
  const r2 = normalizeCardAcceptance([{ id: "x", kind: "exit-code", expect: "abc" }]);
  assert.ok(r2.errors.some((e) => e.error.includes("exit-code")));
});

test("normalizeCardAcceptance: browser-steps needs steps array", () => {
  const r = normalizeCardAcceptance([{ id: "b", kind: "browser-steps" }]);
  assert.ok(r.errors.some((e) => e.error.includes("browser-steps")));
});

test("normalizeCardAcceptance: browser-steps valid", () => {
  const r = normalizeCardAcceptance([{ id: "b", kind: "browser-steps", steps: [{ name: "click" }] }]);
  assert.equal(r.errors.length, 0);
  assert.equal(r.assertions[0].kind, "browser-steps");
  assert.ok(Array.isArray(r.assertions[0].steps));
});

// ── evaluateAcceptance ──────────────────────────────────────────────────────

test("evaluateAcceptance: empty declared → no-criteria", () => {
  const r = evaluateAcceptance([], {});
  assert.equal(r.outcome, "no-criteria");
});

test("evaluateAcceptance: post-materialized pass", () => {
  const r = evaluateAcceptance([{ id: "m", kind: "post-materialized" }], { facts: { postMaterialized: true } });
  assert.equal(r.outcome, "pass");
  assert.equal(r.machine[0].outcome, "pass");
});

test("evaluateAcceptance: post-materialized fail", () => {
  const r = evaluateAcceptance([{ id: "m", kind: "post-materialized" }], { facts: { postMaterialized: false } });
  assert.equal(r.outcome, "fail");
});

test("evaluateAcceptance: post-materialized missing fact is fail, never pass", () => {
  // `=== true` is the load-bearing guard: a missing signal must not be
  // mistaken for a pass. Mutating it to `!== false` turns this red.
  const r = evaluateAcceptance([{ id: "m", kind: "post-materialized" }], { facts: {} });
  assert.equal(r.outcome, "fail");
  assert.equal(r.machine[0].outcome, "fail");
  assert.equal(r.unknown.length, 0);
});

test("evaluateAcceptance: output-contains pass", () => {
  const r = evaluateAcceptance([{ id: "o", kind: "output-contains", expect: "OK" }], { output: "it says OK" });
  assert.equal(r.outcome, "pass");
});

test("evaluateAcceptance: output-contains fail when not found", () => {
  const r = evaluateAcceptance([{ id: "o", kind: "output-contains", expect: "NOPE" }], { output: "something else" });
  assert.equal(r.outcome, "fail");
});

test("evaluateAcceptance: output-contains unknown when output not a string", () => {
  const r = evaluateAcceptance([{ id: "o", kind: "output-contains", expect: "x" }], {});
  assert.equal(r.outcome, "unknown");
});

test("evaluateAcceptance: exit-code pass", () => {
  const r = evaluateAcceptance([{ id: "x", kind: "exit-code", expect: 0 }], { facts: { exitCode: 0 } });
  assert.equal(r.outcome, "pass");
});

test("evaluateAcceptance: exit-code fail", () => {
  const r = evaluateAcceptance([{ id: "x", kind: "exit-code", expect: 0 }], { facts: { exitCode: 1 } });
  assert.equal(r.outcome, "fail");
});

test("evaluateAcceptance: exit-code unknown when no exitCode", () => {
  const r = evaluateAcceptance([{ id: "x", kind: "exit-code", expect: 0 }], { facts: {} });
  assert.equal(r.outcome, "unknown");
});

test("evaluateAcceptance: escalate-bounded pass", () => {
  const r = evaluateAcceptance([{ id: "e", kind: "escalate-bounded", expect: 3 }], { facts: { escalations: 2 } });
  assert.equal(r.outcome, "pass");
});

test("evaluateAcceptance: escalate-bounded fail", () => {
  const r = evaluateAcceptance([{ id: "e", kind: "escalate-bounded", expect: 1 }], { facts: { escalations: 5 } });
  assert.equal(r.outcome, "fail");
});

test("evaluateAcceptance: artifact-exists pass", () => {
  const r = evaluateAcceptance([{ id: "a", kind: "artifact-exists", target: "out.txt" }], {
    artifacts: [{ path: "out.txt", bytes: 42 }],
  });
  assert.equal(r.outcome, "pass");
});

test("evaluateAcceptance: artifact-exists fail when zero bytes", () => {
  const r = evaluateAcceptance([{ id: "a", kind: "artifact-exists", target: "out.txt" }], {
    artifacts: [{ path: "out.txt", bytes: 0 }],
  });
  assert.equal(r.outcome, "fail");
});

test("evaluateAcceptance: browser-steps pass", () => {
  const r = evaluateAcceptance([{ id: "b", kind: "browser-steps" }], {
    facts: { browserSteps: { b: "pass" } },
  });
  assert.equal(r.outcome, "pass");
});

test("evaluateAcceptance: browser-steps fail", () => {
  const r = evaluateAcceptance([{ id: "b", kind: "browser-steps" }], {
    facts: { browserSteps: { b: "fail" } },
  });
  assert.equal(r.outcome, "fail");
});

test("evaluateAcceptance: browser-steps unknown", () => {
  const r = evaluateAcceptance([{ id: "b", kind: "browser-steps" }], {
    facts: { browserSteps: {} },
  });
  assert.equal(r.outcome, "unknown");
});

test("evaluateAcceptance: llm-judged pass with judge fn", () => {
  const r = evaluateAcceptance(
    [{ id: "j", kind: "llm-judged", rubric: "good text" }],
    {},
    { judge: () => true }
  );
  assert.equal(r.outcome, "pass");
  assert.equal(r.judged[0].outcome, "pass");
});

test("evaluateAcceptance: llm-judged fail with judge fn", () => {
  const r = evaluateAcceptance(
    [{ id: "j", kind: "llm-judged", rubric: "bad text" }],
    {},
    { judge: () => false }
  );
  assert.equal(r.outcome, "fail");
  assert.equal(r.judged[0].outcome, "fail");
});

test("evaluateAcceptance: llm-judged unknown without judge", () => {
  const r = evaluateAcceptance([{ id: "j", kind: "llm-judged", rubric: "text" }], {});
  assert.equal(r.outcome, "unknown");
  assert.equal(r.judged[0].outcome, "unknown");
  assert.equal(r.judged[0].reason, "no judge supplied");
});

test("evaluateAcceptance: mixed pass+fail → fail dominates", () => {
  const r = evaluateAcceptance(
    [
      { id: "m", kind: "post-materialized" },
      { id: "o", kind: "output-contains", expect: "NOPE" },
    ],
    { facts: { postMaterialized: true }, output: "something" }
  );
  assert.equal(r.outcome, "fail");
  assert.equal(r.machine.length, 2);
  assert.equal(r.failed.length, 1);
});

test("evaluateAcceptance: unknown + no fail → unknown", () => {
  const r = evaluateAcceptance([{ id: "x", kind: "exit-code", expect: 0 }], { facts: {} });
  assert.equal(r.outcome, "unknown");
  assert.equal(r.unknown.length, 1);
  assert.equal(r.failed.length, 0);
});

test("evaluateAcceptance: command-succeeds via facts.runCommand=true, target spelling", () => {
  const r = evaluateAcceptance(
    [{ id: "c", kind: "command-succeeds", target: "true" }],
    { facts: { runCommand: true, workspace: process.cwd() } }
  );
  assert.equal(r.outcome, "pass");
});

test("evaluateAcceptance: command-succeeds via facts.runCommand=true, command spelling", () => {
  const r = evaluateAcceptance(
    [{ id: "c", kind: "command-succeeds", command: "true" }],
    { facts: { runCommand: true, workspace: process.cwd() } }
  );
  assert.equal(r.outcome, "pass");
});

test("evaluateAcceptance: command-succeeds with both spellings → target wins (acceptance.js:189-191)", () => {
  const r = evaluateAcceptance(
    [{ id: "c", kind: "command-succeeds", target: "true", command: "false" }],
    { facts: { runCommand: true, workspace: process.cwd() } }
  );
  assert.equal(r.outcome, "pass");
});

test("evaluateAcceptance: command-succeeds with blank target and command → falls back to ev.success", () => {
  const r = evaluateAcceptance(
    [{ id: "c", kind: "command-succeeds", target: "  ", command: "" }],
    { success: true }
  );
  assert.equal(r.outcome, "pass");
});

test("evaluateAcceptance: command-succeeds honors timeoutMs (timed-out command is fail, not pass)", () => {
  const r = evaluateAcceptance(
    [{ id: "c", kind: "command-succeeds", target: "sleep 0.05", timeoutMs: 1 }],
    { facts: { runCommand: true, workspace: process.cwd() } }
  );
  assert.equal(r.outcome, "fail");
});

test("evaluateAcceptance: command-succeeds via facts.runCommand=true, failing command", () => {
  const r = evaluateAcceptance(
    [{ id: "c", kind: "command-succeeds", command: "false" }],
    { facts: { runCommand: true, workspace: process.cwd() } }
  );
  assert.equal(r.outcome, "fail");
});

test("evaluateAcceptance: command-succeeds without runCommand → uses ev.success", () => {
  const r = evaluateAcceptance([{ id: "c", kind: "command-succeeds" }], { success: true });
  assert.equal(r.outcome, "pass");
});

test("evaluateAcceptance: command-succeeds without runCommand, success=false → fail", () => {
  const r = evaluateAcceptance([{ id: "c", kind: "command-succeeds" }], { success: false });
  assert.equal(r.outcome, "fail");
});

// ── behaviors the migration must preserve but the copied tests never pinned ──

test("evaluateAcceptance: first-round-fired reads facts flag", () => {
  assert.equal(evaluateAcceptance(
    [{ id: "f", kind: "first-round-fired" }], { facts: { firstRoundFired: true } }
  ).outcome, "pass");
  assert.equal(evaluateAcceptance(
    [{ id: "f", kind: "first-round-fired" }], { facts: { firstRoundFired: false } }
  ).outcome, "fail");
});

test("evaluateAcceptance: report-landed reads facts flag", () => {
  assert.equal(evaluateAcceptance(
    [{ id: "r", kind: "report-landed" }], { facts: { reportLanded: true } }
  ).outcome, "pass");
  assert.equal(evaluateAcceptance(
    [{ id: "r", kind: "report-landed" }], { facts: { reportLanded: false } }
  ).outcome, "fail");
});

test("evaluateAcceptance: file-contains reads file inside workspace", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "acc-ws-"));
  try {
    fs.writeFileSync(path.join(ws, "fixture.txt"), "a line with OK here\n", "utf8");
    const r = evaluateAcceptance(
      [{ id: "fc", kind: "file-contains", target: "fixture.txt", expect: "OK" }],
      { facts: { workspace: ws } }
    );
    assert.equal(r.outcome, "pass");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("evaluateAcceptance: file-contains refuses read outside workspace", () => {
  // The escaped file EXISTS on disk and contains the needle; only the
  // workspace-boundary guard keeps it from being a pass. Mutations that drop
  // the guard turn this red — a real red/green discriminator.
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "acc-parent-"));
  const ws = path.join(parent, "ws");
  fs.mkdirSync(ws);
  try {
    fs.writeFileSync(path.join(parent, "secret.txt"), "OK\n", "utf8");
    const r = evaluateAcceptance(
      [{ id: "fc", kind: "file-contains", target: "../secret.txt", expect: "OK" }],
      { facts: { workspace: ws } }
    );
    assert.equal(r.outcome, "unknown");
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("normalizeAcceptance: non-string target → acceptance_target_invalid", () => {
  const r = normalizeAcceptance([{ id: "t", kind: "post-materialized", target: 42 }]);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].code, "acceptance_target_invalid");
});

test("llm-judged cap fires in the shared tier and again in the card tier", () => {
  const many = Array.from({ length: JUDGE_ASSERTION_CAP + 1 }, (_, i) => ({ id: `j${i}`, kind: "llm-judged", rubric: "r" }));
  assert.equal(normalizeAcceptance(many).errors.filter((e) => e.code === "acceptance_judge_cap").length, 1);
  // the card tier merges the shared-tier errors and adds its own flow-station wording
  assert.equal(normalizeCardAcceptance(many).errors.filter((e) => /over the cap/.test(e.error)).length, 2);
});

test("evaluateAcceptance: unknown kind is unknown, never pass", () => {
  const r = evaluateAcceptance([{ id: "u", kind: "vibes-are-good" }], {});
  assert.equal(r.outcome, "unknown");
  assert.equal(r.machine[0].kind, "vibes-are-good");
});

test("evaluateAcceptance: fail dominates unknown across machine + judged", () => {
  // A failed machine assertion must not be buried under an unresolved judge
  // or an unknown machine fact — `unknown` is not a softer form of `fail`.
  const r = evaluateAcceptance(
    [
      { id: "m", kind: "post-materialized" },
      { id: "x", kind: "exit-code", expect: 0 },
      { id: "j", kind: "llm-judged", rubric: "r" },
    ],
    { facts: { postMaterialized: false } }
  );
  assert.equal(r.outcome, "fail");
  assert.equal(r.failed.length, 1);
  assert.equal(r.unknown.length, 2);
});

test("evaluateAcceptance: command-succeeds wants a workspace when asked to run → unknown", () => {
  const r = evaluateAcceptance([{ id: "c", kind: "command-succeeds", target: "true" }], {
    facts: { runCommand: true },
  });
  assert.equal(r.outcome, "unknown");
});

test("evaluateAcceptance: file-contains missing file → unknown", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "acc-miss-"));
  try {
    const r = evaluateAcceptance(
      [{ id: "fc", kind: "file-contains", target: "nope.txt", expect: "x" }],
      { facts: { workspace: ws } }
    );
    assert.equal(r.outcome, "unknown");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("evaluateAcceptance: file-contains finds an ARCHIVED change under its live path", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "acc-arch-"));
  try {
    const dir = path.join(ws, "openspec/changes/archive/2026-01-01-my-change/specs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "spec.md"), "# archived OK\n", "utf8");
    const r = evaluateAcceptance(
      [{ id: "fc", kind: "file-contains", target: "openspec/changes/my-change/specs/spec.md", expect: "archived OK" }],
      { facts: { workspace: ws } }
    );
    assert.equal(r.outcome, "pass");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

// ── card-tier + evaluator branches the suites above still left unpinned ─────

test("normalizeCardAcceptance: unsupported kind is rejected before delegation", () => {
  const r = normalizeCardAcceptance([{ id: "x", kind: "no-such-kind" }]);
  assert.equal(r.assertions.length, 0);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].error, /unsupported assertion kind 'no-such-kind'/);
});

test("normalizeCardAcceptance: positional ids stay aligned across shared + extension entries", () => {
  const r = normalizeCardAcceptance([{ kind: "post-materialized" }, { kind: "exit-code", expect: 0 }]);
  assert.deepEqual(r.assertions.map((a) => a.id), ["a1", "a2"]);
});

test("evaluateAcceptance: artifact-exists with no artifacts evidence is fail, not unknown", () => {
  const r = evaluateAcceptance([{ id: "a", kind: "artifact-exists", target: "out.txt" }], {});
  assert.equal(r.outcome, "fail");
  assert.equal(r.unknown.length, 0);
});

test("evaluateAcceptance: command-succeeds prefers target over command spelling", () => {
  // `target` wins by contract (12-13: a raw `command` key was read instead);
  // both present, only the target's exit code may decide the verdict.
  const r = evaluateAcceptance(
    [{ id: "c", kind: "command-succeeds", target: "true", command: "false" }],
    { facts: { runCommand: true, workspace: process.cwd() } }
  );
  assert.equal(r.outcome, "pass");
});

test("evaluateAcceptance: file-contains reads the live path before an archived copy", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "acc-live-"));
  try {
    const live = path.join(ws, "openspec/changes/my-change/specs");
    const archived = path.join(ws, "openspec/changes/archive/2026-01-01-my-change/specs");
    fs.mkdirSync(live, { recursive: true });
    fs.mkdirSync(archived, { recursive: true });
    fs.writeFileSync(path.join(live, "spec.md"), "# LIVE\n", "utf8");
    fs.writeFileSync(path.join(archived, "spec.md"), "# ARCHIVED\n", "utf8");
    const r = evaluateAcceptance(
      [{ id: "fc", kind: "file-contains", target: "openspec/changes/my-change/specs/spec.md", expect: "LIVE" }],
      { facts: { workspace: ws } }
    );
    assert.equal(r.outcome, "pass");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("evaluateAcceptance: archive fallback accepts ./ prefix", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "acc-dot-"));
  try {
    const dir = path.join(ws, "openspec/changes/archive/2026-01-01-my-change/specs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "spec.md"), "# archived OK\n", "utf8");
    const r = evaluateAcceptance(
      [{ id: "fc", kind: "file-contains", target: "./openspec/changes/my-change/specs/spec.md", expect: "archived OK" }],
      { facts: { workspace: ws } }
    );
    assert.equal(r.outcome, "pass");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("evaluateAcceptance: archive fallback does not borrow another change's file", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "acc-other-"));
  try {
    const dir = path.join(ws, "openspec/changes/archive/2026-01-01-other-change/specs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "spec.md"), "# archived OK\n", "utf8");
    const r = evaluateAcceptance(
      [{ id: "fc", kind: "file-contains", target: "openspec/changes/my-change/specs/spec.md", expect: "archived OK" }],
      { facts: { workspace: ws } }
    );
    assert.equal(r.outcome, "unknown");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("evaluateAcceptance: missing machine flags fail (first-round-fired, report-landed)", () => {
  for (const kind of ["first-round-fired", "report-landed"]) {
    const r = evaluateAcceptance([{ id: kind, kind }], { facts: {} });
    assert.equal(r.outcome, "fail", kind);
    assert.equal(r.machine[0].outcome, "fail", kind);
  }
});

// ── branches the relocation rounds still left unpinned ──────────────────────

test("normalizeAcceptance: array entry is rejected as a non-object", () => {
  // The guard is `Array.isArray(item)`, not just a null check: an array entry
  // would otherwise slip through and be reported as an unsupported kind.
  const r = normalizeAcceptance([["post-materialized"]]);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].code, "acceptance_entry_invalid");
});

test("normalizeCardAcceptance: file-contains with a target but no expect → error", () => {
  const r = normalizeCardAcceptance([{ id: "f", kind: "file-contains", target: "a.txt" }]);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].error, /\(file-contains\) needs an expect string/);
});

test("normalizeCardAcceptance: non-string target on an extension kind → error", () => {
  const r = normalizeCardAcceptance([{ id: "x", kind: "exit-code", target: 42, expect: 0 }]);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].error, /target must be a string when present/);
});

test("normalizeCardAcceptance: shared kinds precede extension kinds in output order", () => {
  // The tier split is deliberate: shared assertions are normalized first and
  // extension kinds are appended after them, regardless of declaration order.
  const r = normalizeCardAcceptance([{ kind: "exit-code", expect: 0 }, { kind: "post-materialized" }]);
  assert.deepEqual(r.assertions.map((a) => a.kind), ["post-materialized", "exit-code"]);
  assert.deepEqual(r.assertions.map((a) => a.id), ["a1", "a2"]);
});

test("evaluateAcceptance: escalate-bounded with no escalations fact is fail, not unknown", () => {
  // `Number.isFinite(...) && ...` makes a missing fact a FAIL — unknown is NOT
  // the verdict for a machine flag the evidence simply never carried.
  const r = evaluateAcceptance([{ id: "e", kind: "escalate-bounded", expect: 3 }], { facts: {} });
  assert.equal(r.outcome, "fail");
  assert.equal(r.machine[0].outcome, "fail");
  assert.equal(r.unknown.length, 0);
});

test("evaluateAcceptance: judge must return literal true — truthy is fail", () => {
  const r = evaluateAcceptance([{ id: "j", kind: "llm-judged", rubric: "r" }], {}, { judge: () => 1 });
  assert.equal(r.outcome, "fail");
  assert.equal(r.judged[0].outcome, "fail");
});

test("evaluateAcceptance: exit-code coerces a numeric-string fact", () => {
  // Facts can arrive JSON-shaped; `Number(...)` on the fact is load-bearing.
  const r = evaluateAcceptance([{ id: "x", kind: "exit-code", expect: 0 }], { facts: { exitCode: "0" } });
  assert.equal(r.outcome, "pass");
});

test("normalizeCardAcceptance: browser-steps keeps the optional provider", () => {
  const r = normalizeCardAcceptance([
    { id: "b", kind: "browser-steps", steps: [{ name: "click" }], provider: "ego" },
  ]);
  assert.equal(r.errors.length, 0);
  assert.equal(r.assertions[0].provider, "ego");
});

test("evaluateAcceptance: command-succeeds with a nonexistent workspace is unknown, never fail", () => {
  // execFileSync spawning with a missing cwd throws ENOENT without a status —
  // "could not run at all" must stay unknown; a mutation dropping the ENOENT
  // guard turns it into a judged fail against an innocent command.
  const missing = path.join(os.tmpdir(), `acc-no-cwd-${process.pid}-${Date.now()}`);
  const r = evaluateAcceptance([{ id: "c", kind: "command-succeeds", target: "true" }], {
    facts: { runCommand: true, workspace: missing },
  });
  assert.equal(r.machine[0].outcome, "unknown");
  assert.equal(r.outcome, "unknown");
});

test("evaluateAcceptance: a null assertion entry is unknown (unnamed), never pass", () => {
  const r = evaluateAcceptance([null], {});
  assert.equal(r.machine[0].id, "(unnamed)");
  assert.equal(r.machine[0].kind, "unknown");
  assert.equal(r.machine[0].outcome, "unknown");
  assert.equal(r.outcome, "unknown");
});

test("normalizeAcceptance: non-string target on a shared kind → error", () => {
  // The shared tier has its own target guard ("post title"), distinct from the
  // card tier's "must be a string" — both must stay checked.
  const r = normalizeAcceptance([{ id: "p", kind: "post-materialized", target: 42 }]);
  assert.ok(r.errors.some((e) => /target must be a post title/.test(e.error)));
});

test("evaluateAcceptance: file-contains with a non-string target is unknown, not a throw", () => {
  // A truthy non-string reaches path.resolve and throws unless the typeof
  // guard holds; null is caught by the same guard's `!rel` leg.
  for (const target of [42, null]) {
    const r = evaluateAcceptance([{ id: "fc", kind: "file-contains", target, expect: "x" }]);
    assert.equal(r.machine[0].outcome, "unknown");
    assert.equal(r.outcome, "unknown");
  }
});

// ── branch arms lcov still reports untaken (acceptance.js 36/75/81/95/104/125/171/227/273) ──

test("normalizeAcceptance: entry with no kind names '(none)'", () => {
  const r = normalizeAcceptance([{}]);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].code, "acceptance_kind_unsupported");
  assert.match(r.errors[0].error, /'\(none\)'/);
});

test("normalizeCardAcceptance: non-array → empty, and a null entry names '(none)'", () => {
  assert.deepEqual(normalizeCardAcceptance(undefined), { assertions: [], errors: [] });
  const r = normalizeCardAcceptance([null]);
  assert.equal(r.assertions.length, 0);
  assert.match(r.errors[0].error, /'\(none\)'/);
});

test("normalizeCardAcceptance: valid output-contains / artifact-exists raise no error", () => {
  const r = normalizeCardAcceptance([
    { id: "o", kind: "output-contains", expect: "OK" },
    { id: "a", kind: "artifact-exists", target: "out.txt" },
  ]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.assertions.map((x) => x.id), ["o", "a"]);
});

test("evaluateAcceptance: non-array declared → no-criteria", () => {
  assert.equal(evaluateAcceptance(null).outcome, "no-criteria");
});

test("evaluateAcceptance: browser-steps with no browserSteps fact is unknown", () => {
  // The `: {}` fallback keeps a missing fact as unknown — never a silent pass.
  const r = evaluateAcceptance([{ id: "b", kind: "browser-steps" }], {});
  assert.equal(r.machine[0].outcome, "unknown");
});

test("evaluateAcceptance: artifact without a bytes field counts as zero bytes → fail", () => {
  const r = evaluateAcceptance([{ id: "a", kind: "artifact-exists", target: "x" }], { artifacts: [{ path: "x" }] });
  assert.equal(r.machine[0].outcome, "fail");
});

test("evaluateAcceptance: file-contains with no archive dir is unknown, not a throw", () => {
  // openspec/changes exists but openspec/changes/archive does not: the
  // readdirSync guard must swallow ENOENT and report an honest miss.
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "acc-noarch-"));
  try {
    fs.mkdirSync(path.join(ws, "openspec/changes"), { recursive: true });
    const r = evaluateAcceptance(
      [{ id: "fc", kind: "file-contains", target: "openspec/changes/ghost/spec.md", expect: "x" }],
      { facts: { workspace: ws } }
    );
    assert.equal(r.outcome, "unknown");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

// ── the relocation contract: the original path must keep judging the same ───

test("facet/acceptance/acceptance.js is a byte copy or a re-export shim of this package", async () => {
  // tasks.yaml 1.1: pure relocation — the original path carries the same module
  // until it becomes a one-version re-export shim. Nothing else in the repo
  // pins the two copies together, and scripts/build-facet-tide.mjs ships the
  // facet-side file to tide installs: drift here = two judges that disagree.
  const repo = path.join(import.meta.dirname, "../../..");
  const mirrorPath = path.join(repo, "facet/acceptance/acceptance.js");
  const mirrorSrc = fs.readFileSync(mirrorPath, "utf8");
  if (mirrorSrc === fs.readFileSync(path.join(import.meta.dirname, "acceptance.js"), "utf8")) return;
  // Not a copy → it MUST be a re-export shim. A shim shares this module's cache
  // entry, so every binding has to be the SAME object as this package's export.
  assert.match(
    mirrorSrc,
    /packages\/facet-acceptance\/src\/acceptance\.js/,
    "facet/acceptance/acceptance.js drifted: neither a copy of nor a re-export shim of this package"
  );
  const shim = await import(pathToFileURL(mirrorPath).href);
  const direct = await import("./acceptance.js");
  assert.deepEqual(Object.keys(shim).sort(), Object.keys(direct).sort());
  for (const k of Object.keys(direct)) assert.strictEqual(shim[k], direct[k], `${k} differs between the two paths`);
});

// ── the publish contract: installable under its own name, platform-free ─────

test("package.json declares @finddatatechnology/facet-acceptance and exports resolve to this module", () => {
  // proposal A: the engine ships as its own workspace package, so the consumer
  // repoint in 1.2 depends on this exact name and export map.
  const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8"));
  assert.equal(pkg.name, "@finddatatechnology/facet-acceptance");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.exports?.["."], "./src/acceptance.js");
  assert.equal(pkg.main, "./src/acceptance.js");
  assert.ok(pkg.files.includes("src"), "the tarball must ship src/");
  assert.equal(path.resolve(import.meta.dirname, "..", pkg.exports["."]), path.join(import.meta.dirname, "acceptance.js"));
});

test("the moved engine imports only node: builtins — no facet/paas module graph", () => {
  // proposal Why: the engine must not drag facet's market surface or paas's
  // task engine along. A relative import appearing here is that coupling back.
  const src = fs.readFileSync(path.join(import.meta.dirname, "acceptance.js"), "utf8");
  const specifiers = [...src.matchAll(/^\s*import\s+(?:[\s\S]*?\sfrom\s+)?["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.ok(specifiers.length > 0, "expected the import scan to find the module's imports");
  for (const spec of specifiers) {
    assert.ok(spec.startsWith("node:"), `non-builtin import '${spec}': the relocated engine must stay platform-free`);
  }
});
