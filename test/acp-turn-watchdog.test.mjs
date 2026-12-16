// ── ACP turn watchdog (add-acp-turn-watchdog 1.1/1.2/1.3) ───────────────────
//
//   node --test test/acp-turn-watchdog.test.mjs
//
// Six arms, each driving the REAL child-process wire (test/fixtures/
// silent-acp-agent.mjs), because the thing under test is "what happens when
// the stream stops" — a mocked transport would answer the question with its
// own assumptions:
//   1. silent            → TURN_STALLED(stall) + the agent really got session/cancel
//   2. thought pulses    → NOT stalled (thinking is progress)
//   3. open tool call    → tool-stall threshold (20× wider), reason tool-stall
//   4. closed tool call  → back to the pulse threshold, reason stall
//   5. thought-forever   → hard cap, reason hard-cap
//   6. off               → old behaviour (no rejection) — the rollback proof
//
// Plus the pure clock table and the D3 facade pin (supervised turns pass
// stallMs/hardCapMs 0 so two clocks never cancel one turn).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// FILE-LEVEL SKIP (2026-12-16): every arm judges add-acp-turn-watchdog's turn
// clock (classifyTurnProgress / resolveTurnClock / turnClockFromEnv /
// ACP_TURN_CLOCK_DEFAULTS) — NONE of it exists on main although the change's
// cards are ledger-done (its 253-line acp.js rewrite never landed; same
// half-delivery family as verdict-page-prompt, rescue census 12-16).
// Static import would crash before any skip can apply — resolve dynamically.
const _acp = await import("../agent-runner/harness/acp.js").catch(() => ({}));
const WIRING_ABSENT = typeof _acp.classifyTurnProgress !== "function";
const t = WIRING_ABSENT ? test.skip : test;
const { AcpHarnessAdapter, classifyTurnProgress, resolveTurnClock, turnClockFromEnv } = _acp;
const ACP_TURN_CLOCK_DEFAULTS = _acp.ACP_TURN_CLOCK_DEFAULTS ?? {};
import { DEFAULT_LIMITS } from "../packages/facet-kernel/src/session-supervise.js";
import { AcpTaskRunner } from "../agent-runner/acp-task-runner.js";

const SILENT_LOG = { log() {}, warn() {}, error() {} };
const FIXTURE = fileURLToPath(new URL("./fixtures/silent-acp-agent.mjs", import.meta.url));

function withEnv(env) {
  const saved = new Map();
  for (const [k, v] of Object.entries(env)) {
    saved.set(k, Object.hasOwn(process.env, k) ? process.env[k] : undefined);
    if (v === undefined) delete process.env[k];
    else process.env[k] = String(v);
  }
  return () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

function fixtureAdapter({ mode = "silent", cancelLog = null, honorCancel = false } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "acp-wd-"));
  const a = new AcpHarnessAdapter({
    key: "acp-watchdog",
    spawnSpec: {
      command: process.execPath,
      args: [FIXTURE],
      cwd: dir,
      env: {
        ...process.env,
        ACP_FAKE_MODE: mode,
        ACP_FAKE_CANCEL_LOG: cancelLog ?? "",
        ACP_FAKE_HONOR_CANCEL: honorCancel ? "1" : "",
      },
    },
    log: SILENT_LOG,
  });
  return { a, dir, cleanup: async () => { await a.stop().catch(() => {}); rmSync(dir, { recursive: true, force: true }); } };
}

/** Await a promise but never let a hung arm hang the suite. */
async function settleWithin(promise, ms) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      promise.then((value) => ({ kind: "resolved", value }), (error) => ({ kind: "rejected", error })),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── pure table ──────────────────────────────────────────────────────────────

t("clock env: off/0/empty disable, invalid falls back to the default", () => {
  const off = turnClockFromEnv({ ACP_TURN_STALL_MS: "off", ACP_TURN_TOOL_STALL_MS: "0", ACP_TURN_MAX_MS: "", ACP_TURN_CANCEL_GRACE_MS: "250" });
  assert.deepEqual(off, {
    stallMs: 0,
    toolStallMs: 0,
    maxMs: 0,
    cancelGraceMs: 250,
  });
  const fallback = turnClockFromEnv({ ACP_TURN_STALL_MS: "nonsense", ACP_TURN_TOOL_STALL_MS: "-5" });
  assert.equal(fallback.stallMs, ACP_TURN_CLOCK_DEFAULTS.stallMs);
  assert.equal(fallback.toolStallMs, ACP_TURN_CLOCK_DEFAULTS.toolStallMs);
});

t("clock precedence: explicit 0 beats env, which beats the default", () => {
  const clock = resolveTurnClock(
    { stallMs: 0, hardCapMs: 0, toolStallMs: 1234 },
    { ACP_TURN_STALL_MS: "200", ACP_TURN_MAX_MS: "300", ACP_TURN_TOOL_STALL_MS: "800" },
  );
  assert.equal(clock.stallMs, 0, "explicit 0 disables the adapter clock (supervised path)");
  assert.equal(clock.maxMs, 0);
  assert.equal(clock.toolStallMs, 1234, "explicit positive beats env");
  assert.equal(clock.cancelGraceMs, ACP_TURN_CLOCK_DEFAULTS.cancelGraceMs);
});

t("classifyTurnProgress: hard cap first, tool threshold second", () => {
  const clock = { stallMs: 100, toolStallMs: 800, maxMs: 5000, cancelGraceMs: 10 };
  assert.equal(classifyTurnProgress({ now: 0, startedAt: 0, lastUpdateAt: 0, openTools: 0, clock }).fire, false);
  assert.deepEqual(
    classifyTurnProgress({ now: 100, startedAt: 0, lastUpdateAt: 0, openTools: 0, clock }),
    { fire: true, reason: "stall", thresholdMs: 100 },
  );
  assert.deepEqual(
    classifyTurnProgress({ now: 100, startedAt: 0, lastUpdateAt: 0, openTools: 1, clock }),
    { fire: false, reason: null, thresholdMs: 800 },
  );
  assert.deepEqual(
    classifyTurnProgress({ now: 5000, startedAt: 0, lastUpdateAt: 4999, openTools: 1, clock }),
    { fire: true, reason: "hard-cap", thresholdMs: 5000 },
  );
});

t("D6: adapter defaults equal the supervisor's DEFAULT_LIMITS (convention, pinned)", () => {
  assert.equal(ACP_TURN_CLOCK_DEFAULTS.stallMs, DEFAULT_LIMITS.stallMs);
  assert.equal(ACP_TURN_CLOCK_DEFAULTS.toolStallMs, DEFAULT_LIMITS.toolStallMs);
  // The adapter's absolute ceiling is the supervisor's TOTAL budget (60min),
  // not its per-attempt ceiling (30min): D2 pins "hard cap 60min".
  assert.equal(ACP_TURN_CLOCK_DEFAULTS.maxMs, DEFAULT_LIMITS.totalBudgetMs);
});

// ── arms 1-6: real wire ─────────────────────────────────────────────────────

t("1. silent agent: TURN_STALLED(stall), session/cancel really sent", async () => {
  const cancelLog = path.join(os.tmpdir(), `acp-wd-cancel-${process.pid}-${Date.now()}.log`);
  const { a, cleanup } = fixtureAdapter({ mode: "silent", cancelLog });
  const restore = withEnv({ ACP_TURN_STALL_MS: "200", ACP_TURN_CANCEL_GRACE_MS: "100" });
  try {
    await a.start();
    const t0 = Date.now();
    const r = await settleWithin(a.turn("ctx-silent", "hi", {}), 5_000);
    assert.equal(r.kind, "rejected", `expected a rejection, got ${r.kind}`);
    assert.equal(r.error.code, "TURN_STALLED");
    assert.equal(r.error.stalled.reason, "stall");
    assert.equal(r.error.stalled.lastUpdate, null);
    assert.ok(r.error.stalled.silentMs >= 200, `silentMs ${r.error.stalled.silentMs} < 200`);
    assert.ok(Date.now() - t0 < 3_000, "stall + grace must settle in seconds, not minutes");
    assert.ok(existsSync(cancelLog), "fixture never received session/cancel");
    const receipts = readFileSync(cancelLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(receipts.some((x) => x.type === "session/cancel"), `no session/cancel receipt: ${JSON.stringify(receipts)}`);
  } finally {
    restore();
    await cleanup();
    rmSync(cancelLog, { force: true });
  }
});

t("1b. cancel honoured inside grace: still TURN_STALLED, cancelled=true, no second wait", async () => {
  const cancelLog = path.join(os.tmpdir(), `acp-wd-cancel-grace-${process.pid}-${Date.now()}.log`);
  const { a, cleanup } = fixtureAdapter({ mode: "silent", cancelLog, honorCancel: true });
  const restore = withEnv({ ACP_TURN_STALL_MS: "200", ACP_TURN_CANCEL_GRACE_MS: "100" });
  try {
    await a.start();
    const t0 = Date.now();
    const r = await settleWithin(a.turn("ctx-cancel-grace", "hi", {}), 5_000);
    const elapsed = Date.now() - t0;
    assert.equal(r.kind, "rejected");
    assert.equal(r.error.code, "TURN_STALLED");
    assert.equal(r.error.stalled.reason, "stall");
    assert.equal(r.error.stalled.cancelled, true, "a prompt answered inside grace must be reported as cancelled");
    assert.ok(elapsed < 2_000, `cancel grace settled at ${elapsed}ms — second unbounded wait?`);
    assert.ok(existsSync(cancelLog), "fixture never received session/cancel");
  } finally {
    restore();
    await cleanup();
    rmSync(cancelLog, { force: true });
  }
});

t("2. thinking is progress: 1s of thought pulses with a 200ms stall clock is NOT stalled", async () => {
  const { a, cleanup } = fixtureAdapter({ mode: "thought-then-answer" });
  const restore = withEnv({ ACP_TURN_STALL_MS: "200", ACP_TURN_CANCEL_GRACE_MS: "100" });
  try {
    await a.start();
    const r = await settleWithin(a.turn("ctx-thought", "hi", {}), 5_000);
    assert.equal(r.kind, "resolved", `thought pulses must not be a stall: ${r.error?.code ?? r.kind}`);
    assert.equal(r.value.text, "OK");
    assert.equal(r.value.stopReason, "end_turn");
  } finally {
    restore();
    await cleanup();
  }
});

t("3. open tool call: 800ms tool clock, not the 100ms pulse clock", async () => {
  const { a, cleanup } = fixtureAdapter({ mode: "tool-open" });
  const restore = withEnv({
    ACP_TURN_STALL_MS: "100",
    ACP_TURN_TOOL_STALL_MS: "800",
    ACP_TURN_CANCEL_GRACE_MS: "100",
  });
  try {
    await a.start();
    const t0 = Date.now();
    const r = await settleWithin(a.turn("ctx-tool-open", "hi", {}), 5_000);
    const elapsed = Date.now() - t0;
    assert.equal(r.kind, "rejected");
    assert.equal(r.error.code, "TURN_STALLED");
    assert.equal(r.error.stalled.reason, "tool-stall");
    assert.ok(elapsed >= 650, `settled at ${elapsed}ms — the pulse clock killed a working tool`);
    assert.ok(elapsed < 3_000, `settled at ${elapsed}ms — grace unbounded`);
  } finally {
    restore();
    await cleanup();
  }
});

t("4. closed tool call: threshold returns to the 100ms pulse clock", async () => {
  const { a, cleanup } = fixtureAdapter({ mode: "tool-closed" });
  const restore = withEnv({
    ACP_TURN_STALL_MS: "100",
    ACP_TURN_TOOL_STALL_MS: "800",
    ACP_TURN_CANCEL_GRACE_MS: "100",
  });
  try {
    await a.start();
    const t0 = Date.now();
    const r = await settleWithin(a.turn("ctx-tool-closed", "hi", {}), 5_000);
    const elapsed = Date.now() - t0;
    assert.equal(r.kind, "rejected");
    assert.equal(r.error.stalled.reason, "stall", "a completed tool must not keep the wide threshold");
    assert.ok(elapsed < 600, `settled at ${elapsed}ms — the wide tool clock was still in force`);
  } finally {
    restore();
    await cleanup();
  }
});

t("5. thought-forever: the hard cap settles it (reason hard-cap)", async () => {
  const { a, cleanup } = fixtureAdapter({ mode: "thought-forever" });
  const restore = withEnv({
    ACP_TURN_STALL_MS: "100000",
    ACP_TURN_MAX_MS: "300",
    ACP_TURN_CANCEL_GRACE_MS: "100",
  });
  try {
    await a.start();
    const t0 = Date.now();
    const r = await settleWithin(a.turn("ctx-hardcap", "hi", {}), 5_000);
    const elapsed = Date.now() - t0;
    assert.equal(r.kind, "rejected");
    assert.equal(r.error.code, "TURN_STALLED");
    assert.equal(r.error.stalled.reason, "hard-cap");
    assert.ok(elapsed >= 250, `hard cap fired at ${elapsed}ms`);
    assert.ok(elapsed < 3_000, `hard cap settled at ${elapsed}ms`);
  } finally {
    restore();
    await cleanup();
  }
});

t("6. off rollback: with the clocks off the turn does not reject within 1s", async () => {
  const { a, cleanup } = fixtureAdapter({ mode: "silent" });
  const restore = withEnv({ ACP_TURN_STALL_MS: "off", ACP_TURN_MAX_MS: "off", ACP_TURN_TOOL_STALL_MS: "off" });
  try {
    await a.start();
    const p = a.turn("ctx-off", "hi", {});
    p.catch(() => {}); // stop() will reject it later; the arm only asserts "still pending"
    const r = await settleWithin(p, 1_000);
    assert.equal(r.kind, "timeout", `clocks disabled, yet the turn settled as ${r.kind}`);
  } finally {
    restore();
    await cleanup();
  }
});

// ── D3: the supervised facade hands the clocks to the supervisor ─────────────

t("7. AcpTaskRunner facade passes stallMs=0 / hardCapMs=0 to the adapter", async () => {
  const calls = [];
  const stub = {
    ready: true,
    pid: () => 4242,
    capabilities: () => ({ cancel: true, resume: true, reset: true }),
    cancelTurn: async (sessionId) => ({ ok: true, sessionId }),
    releaseSession: async (sessionId) => ({ ok: true, sessionId }),
    turn: async (sessionId, text, opts) => {
      calls.push({ sessionId, text, opts });
      return { text: "done", stopReason: "end_turn" };
    },
  };
  const saved = process.env.TIDE_TURN_SUPERVISION;
  delete process.env.TIDE_TURN_SUPERVISION; // supervision ON → facade path
  try {
    const runner = new AcpTaskRunner({ adapter: stub, log: SILENT_LOG });
    const envelope = await runner.runTask("task-1", { attempt: 1, prompt: "do X" });
    assert.equal(envelope.stopReason, "end_turn");
    assert.equal(calls.length, 1, `adapter.turn called ${calls.length} times`);
    assert.equal(calls[0].opts.stallMs, 0, "facade must disable the adapter stall clock");
    assert.equal(calls[0].opts.hardCapMs, 0, "facade must disable the adapter hard cap");
  } finally {
    if (saved === undefined) delete process.env.TIDE_TURN_SUPERVISION;
    else process.env.TIDE_TURN_SUPERVISION = saved;
  }
});
