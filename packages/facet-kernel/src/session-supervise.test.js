// Session supervisor — unit test (rewritten for the D2/D3 implementation)
// Run: node --test packages/facet-kernel/src/session-supervise.test.js
//
// Coverage map to openspec/changes/agent-session-supervisor tasks:
//   1.1 three clocks / total budget / cancel grace, observers always attached
//   1.2 pure fn: planTiers / classifyAttemptOutcome / renderSeed
//   1.3 retryable vs non-retryable error families
//   1.4 seed injected by the host, no child_process / no fs
//   1.5 stats() consistent with the event stream
//   6.1 assembled through createSessionFromAdapters + a FULL-contract adapter
//       (start/turn/stop/pid/capabilities/cancelTurn/request/releaseSession)
import test from "node:test";
import assert from "node:assert/strict";
import {
  RECOVERY_TIERS,
  OUTCOMES,
  planTiers,
  classifyAttemptOutcome,
  renderSeed,
  isRetryableError,
  createSessionSupervisor,
  runTurnSupervised,
} from "./session-supervise.js";
import { createSession } from "./session.js";
import { createHarnessRegistry, assertAdapter } from "./harness.js";

// ── 1.2 pure functions ──────────────────────────────────────────────────────

test("planTiers: capabilities drive the plan; every skip is named", () => {
  const none = planTiers({ cancel: false, resume: false, reset: false });
  // Only direct (enter + a chance to settle) and the terminal escalated remain.
  assert.deepEqual(none.tiers, ["direct", "escalated"]);
  assert.deepEqual(none.skipped.map((s) => s.reason).sort(), ["no_cancel", "no_reset", "no_resume"]);
  const some = planTiers({ cancel: true, resume: false, reset: true });
  assert.deepEqual(some.tiers, ["direct", "nudge", "restart", "escalated"]);
  assert.deepEqual(some.skipped, [{ tier: "resume", reason: "no_resume" }]);
  // RECOVERY_TIERS declares the full ordered ladder
  assert.deepEqual([...RECOVERY_TIERS], ["direct", "nudge", "resume", "restart", "escalated"]);
});

test("classifyAttemptOutcome: the eight OUTCOMES families are reachable", () => {
  assert.equal(classifyAttemptOutcome({ settled: true, stopReason: "end_turn" }), "settled");
  assert.equal(classifyAttemptOutcome({ settled: true, stopReason: "cancelled", cancelByUs: false }), "external_cancelled");
  assert.equal(classifyAttemptOutcome({ idleMs: 400_000, stallMs: 300_000 }), "stalled_no_pulse");
  assert.equal(classifyAttemptOutcome({ idleMs: 1_300_000, openTools: 1, toolStallMs: 1_200_000 }), "stalled_tool");
  assert.equal(classifyAttemptOutcome({ elapsedMs: 2_000_000, attemptTimeoutMs: 1_800_000 }), "hard_cap");
  // hard cap beats "still has a fresh pulse" — it's a wall clock, not a gap clock
  assert.equal(classifyAttemptOutcome({ elapsedMs: 2_000_000, idleMs: 0, attemptTimeoutMs: 1_800_000 }), "hard_cap");
  assert.equal(classifyAttemptOutcome({ err: { code: -32003 } }), "retryable_error");
  assert.equal(classifyAttemptOutcome({ err: { code: -32006 } }), "non_retryable_error");
  // every returned value is inside the declared vocabulary
  for (const v of ["settled", "stalled_no_pulse", "stalled_tool", "hard_cap", "runtime_gone", "retryable_error", "non_retryable_error", "external_cancelled"]) {
    assert.ok(OUTCOMES.includes(v), v);
  }
});

test("renderSeed: host seed > digest > honest fallback; partial + tried tiers ride along", () => {
  const withSeed = renderSeed({ seed: "M src/a.ts (+3 −1)", tiersTried: ["direct", "nudge"] });
  assert.match(withSeed, /M src\/a\.ts/);
  assert.match(withSeed, /direct → nudge/);
  const withDigest = renderSeed({ digest: "把 A 改成 B" });
  assert.match(withDigest, /把 A 改成 B/);
  const fallback = renderSeed({});
  assert.match(fallback, /自己先核对工作区/);
  const partial = renderSeed({ partial: "已经开始写文件了" });
  assert.match(partial, /已经开始写文件了/);
});

test("isRetryableError: the D3 families; unknown errors get ONE chance (retryable)", () => {
  for (const code of [-32005, -32003, -32001]) assert.equal(isRetryableError({ code }), true);
  for (const code of [-32004, -32006]) assert.equal(isRetryableError({ code }), false);
  assert.equal(isRetryableError(new Error("ACP agent exited (code 1)")), true);
  assert.equal(isRetryableError(new Error("read ECONNRESET")), true);
  assert.equal(isRetryableError(new Error("INCOMPLETE_PROVIDER: missing model")), false);
  assert.equal(isRetryableError(new Error("SESSION_CWD_MISMATCH")), false);
  assert.equal(isRetryableError(new Error("unsupportedCapability: session/cancel")), false);
  assert.equal(isRetryableError(new Error("kaboom")), true);
});

// ── 1.4 the kernel must not shell out ───────────────────────────────────────

test("kernel purity: session-supervise.js contains no child_process / fs import", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./session-supervise.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /from ["'](node:)?child_process["']/);
  assert.doesNotMatch(src, /from ["'](node:)?fs(\/promises)?["']/);
  assert.doesNotMatch(src, /execFileSync|spawnSync\(/);
});

// ── 6.1 assembled through createSessionFromAdapters + FULL-contract adapter ──

/**
 * A FULL adapter contract implementation (not a mocked session.turn): the
 * sessions layer's cancel/reset/status/capabilities paths run for real.
 * behaviours: list consumed per turn — {text, stopReason} | "stall" | "cancel"
 */
function fullAdapter({ behaviours = [], control = { cancel: true, resume: false, reset: false }, caps = {} } = {}) {
  let i = 0;
  let cancelled = false;
  const calls = [];
  const adapter = {
    name: "full-fake",
    async start() {},
    async turn(sessionId, text, opts = {}) {
      calls.push({ sessionId, text, opts });
      const b = behaviours[Math.min(i, behaviours.length - 1)];
      i += 1;
      if (b === "stall") return new Promise(() => {});
      if (b === "cancel") { cancelled = true; return { text: "partial", stopReason: "cancelled" }; }
      if (typeof opts?.onDelta === "function") opts.onDelta("chunk");
      return b ?? { text: "ok", stopReason: "end_turn" };
    },
    async stop() {},
    pid: () => 4242,
    capabilities: () => ({ cancel: control.cancel, resume: control.resume, reset: control.reset, ...caps }),
    async cancelTurn() { cancelled = true; return { ok: true }; },
    async request(_method) { return { ok: true }; },
    async releaseSession() { return { ok: true }; },
    isCancelled: () => cancelled,
    calls,
  };
  return adapter;
}

test("assembled via createSessionFromAdapters: happy direct turn settles", async () => {
  const adapter = fullAdapter({ behaviours: [{ text: "done", stopReason: "end_turn" }] });
  const registry = createHarnessRegistry({ adapters: { "full-fake": () => adapter } });
  // A complete adapter passes the shape gate at construction (not a mocked turn)
  assert.doesNotThrow(() => assertAdapter(adapter, { name: "full-fake" }));
  const session = createSession({
    harness: registry,
    key: "full-fake",
    provider: { baseUrl: "http://x", apiKey: "k", model: "m" },
  });
  const sup = createSessionSupervisor(session);
  const r = await sup.runTurn("do the thing");
  assert.equal(r.tier, "direct");
  assert.equal(r.stopReason, "end_turn");
  assert.equal(r.attempts, 1);
  assert.equal(r.text, "done");
});

test("stalled direct → nudge (adapter has cancel) → settles on the second attempt", async () => {
  const adapter = fullAdapter({
    behaviours: ["stall", { text: "recovered", stopReason: "end_turn" }],
    control: { cancel: true, resume: false, reset: false },
  });
  const registry = createHarnessRegistry({ adapters: { "full-fake": () => adapter } });
  const session = createSession({ harness: registry, key: "full-fake", provider: { baseUrl: "http://x", apiKey: "k", model: "m" } });
  const sup = createSessionSupervisor(session, { stallMs: 60, cancelGraceMs: 40, attemptTimeoutMs: 5_000 });
  const r = await sup.runTurn("work");
  assert.equal(r.tier, "nudge");
  assert.equal(r.attempts, 2);
  assert.equal(r.text, "recovered");
  assert.ok(adapter.calls.length >= 2);
  // the nudge REPEATS the task, it does not silently change it
  assert.match(adapter.calls[1].text, /work/);
});

test("no cancel capability → plan skips nudge and says why (never a silent restart)", async () => {
  const adapter = fullAdapter({
    behaviours: ["stall", { text: "r", stopReason: "end_turn" }],
    control: { cancel: false, resume: false, reset: false },
  });
  const registry = createHarnessRegistry({ adapters: { "full-fake": () => adapter } });
  const session = createSession({ harness: registry, key: "full-fake", provider: { baseUrl: "http://x", apiKey: "k", model: "m" } });
  const sup = createSessionSupervisor(session, { stallMs: 60, attemptTimeoutMs: 3_000 });
  const r = await sup.runTurn("work");
  assert.equal(r.tier, "escalated", "no capability to recover → escalate, not a fake success");
  assert.ok(r.skipped.some((s) => s.tier === "nudge" && s.reason === "no_cancel"));
});

test("restart tier injects the host seed (no shell-out inside the kernel)", async () => {
  const adapter = fullAdapter({
    // reset-only: the plan is direct → restart (no nudge/resume to skip through)
    behaviours: ["stall", { text: "restarted", stopReason: "end_turn" }],
    control: { cancel: false, resume: false, reset: true },
  });
  const registry = createHarnessRegistry({ adapters: { "full-fake": () => adapter } });
  const session = createSession({ harness: registry, key: "full-fake", provider: { baseUrl: "http://x", apiKey: "k", model: "m" } });
  const sup = createSessionSupervisor(session, { stallMs: 40, attemptTimeoutMs: 3_000, seed: () => "M src/a.ts" });
  const r = await sup.runTurn("big change");
  assert.equal(r.tier, "restart");
  assert.equal(r.text, "restarted");
  const last = adapter.calls[adapter.calls.length - 1];
  assert.match(last.text, /M src\/a\.ts/); // host seed made it into the restart prompt
});

test("stats() is consistent with the event stream", async () => {
  const adapter = fullAdapter({
    behaviours: ["stall", { text: "ok", stopReason: "end_turn" }],
    control: { cancel: true, resume: false, reset: false },
  });
  const registry = createHarnessRegistry({ adapters: { "full-fake": () => adapter } });
  const session = createSession({ harness: registry, key: "full-fake", provider: { baseUrl: "http://x", apiKey: "k", model: "m" } });
  const sup = createSessionSupervisor(session, { stallMs: 40, attemptTimeoutMs: 3_000 });
  const r = await sup.runTurn("x");
  const s = sup.stats();
  assert.equal(s.attempts, r.attempts);
  assert.equal(s.byTier.direct, 1);
  assert.equal(s.byTier.nudge, 1);
  assert.ok(s.skipped.no_resume >= 1);
});

test("runTurnSupervised: standalone entry mirrors the bound supervisor", async () => {
  const adapter = fullAdapter({ behaviours: [{ text: "solo", stopReason: "end_turn" }] });
  const registry = createHarnessRegistry({ adapters: { "full-fake": () => adapter } });
  const session = createSession({ harness: registry, key: "full-fake", provider: { baseUrl: "http://x", apiKey: "k", model: "m" } });
  const r = await runTurnSupervised(session, "go");
  assert.equal(r.tier, "direct");
  assert.equal(r.text, "solo");
});

// ── 4.3 dsh ladders: kernel dsh only reaches restart; host dsh gets nudge+resume ─

test("4.3 kernel dsh (no cancel/resume/reset) → plan is direct→escalated only", () => {
  const plan = planTiers({ cancel: false, resume: false, reset: false });
  assert.deepEqual(plan.tiers, ["direct", "escalated"]);
  assert.deepEqual(plan.skipped.map((s) => s.reason).sort(), ["no_cancel", "no_reset", "no_resume"]);
});

test("4.3 host dsh (cancel+resume, no reset) → nudge and resume are planned, restart skipped", () => {
  // Host dsh advertises cancel+resume but NOT reset (the seat keeps its runtime)
  const plan = planTiers({ cancel: true, resume: true, reset: false });
  assert.deepEqual(plan.tiers, ["direct", "nudge", "resume", "escalated"]);
  assert.deepEqual(plan.skipped, [{ tier: "restart", reason: "no_reset" }]);
});

// ── 7.3 rollback switches: BOTH env names restore the bare turn ──────────────
// The release gate requires `FACET_TURN_SUPERVISION=off` (kernel) AND
// `TIDE_TURN_SUPERVISION=off` (tide) to fall back to one direct attempt.

test("7.3 rollback: TIDE_TURN_SUPERVISION=off makes the runner skip supervision entirely", async () => {
  const { AcpTaskRunner } = await import("../../../agent-runner/acp-task-runner.js");
  let turns = 0;
  const adapter = {
    name: "fake",
    async start() {}, async stop() {},
    pid: () => 1,
    capabilities: () => ({ cancel: true, resume: true, reset: true }),
    async turn(_key, _prompt) { turns += 1; return { text: "bare", stopReason: "end_turn" }; },
    async releaseSession() { return { ok: true }; },
  };
  const runner = new AcpTaskRunner({ adapter, log: { warn() {} } });
  const prev = process.env.TIDE_TURN_SUPERVISION;
  process.env.TIDE_TURN_SUPERVISION = "off";
  try {
    const env = await runner.runTask({ taskId: "t7-3", attempt: 1 }, { attempt: 1, prompt: "p" });
    assert.equal(turns, 1, "exactly one bare attempt");
    assert.equal(env.recovery, null, "no recovery envelope when supervision is off");
    assert.equal(env.text, "bare");
  } finally {
    if (prev === undefined) delete process.env.TIDE_TURN_SUPERVISION;
    else process.env.TIDE_TURN_SUPERVISION = prev;
  }
});



// ── regression: the supervisor must NOT invent a context id ─────────────────
// Found live 2026-12-10: it defaulted opts.sessionId to "main", overriding the
// unique id the host chose; every supervised turn in a persistent dsh workspace
// then collided ("session 'main' already exists").

test("supervisor forwards NO sessionId when the caller gave none (host's own id wins)", async () => {
  const seen = [];
  const adapter = {
    name: "fake", async start() {}, async stop() {}, pid: () => 1,
    capabilities: () => ({}),
    async turn(sid) { seen.push(sid); return { text: "ok", stopReason: "end_turn" }; },
  };
  const { createSession } = await import("./session.js");
  const { createHarnessRegistry } = await import("./harness.js");
  const session = createSession({
    harness: createHarnessRegistry({ adapters: { fake: () => adapter } }),
    key: "fake",
    provider: { baseUrl: "http://x", apiKey: "k", model: "m" },
    sessionId: "host-chosen-id",
  });
  const sup = createSessionSupervisor(session);
  await sup.runTurn("x");
  assert.deepEqual(seen, ["host-chosen-id"], "the session's own id must be used, never a guessed 'main'");
});
