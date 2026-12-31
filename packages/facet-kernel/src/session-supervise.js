// ── Session supervisor: durable recovery for long agent turns ────────────────
//
// One question, answered here: did this turn SETTLE? Delivery quality belongs
// to convergence (tide-convergence) and the gate — never to this module.
//
// A turn can hang: the promise never settles, the process sits near 0% CPU and
// no delta arrives. That is NORMAL for LLM agents (network stalls, a runaway
// tool, an upstream that never closes the stream). Killing the process on the
// first stall throws away context and partial work, so recovery is TIERED —
// each tier trades context for a fresh chance, in the order that preserves the
// most context first:
//
//   direct → nudge → resume → restart → escalated
//
// Design: openspec/changes/agent-session-supervisor (D1 clocks, D2 critique of
// the prototype, D3 tiers). Two hard rules that shaped this file:
//   1. The tier plan comes from the ADAPTER'S REAL CAPABILITIES
//      (session.capabilities().control) — a tier the adapter cannot honour is
//      skipped and the skip is RECORDED. Pretending to recover is worse than
//      not recovering.
//   2. The kernel is host-agnostic and MUST NOT use child_process / fs. The
//      restart seed is injected by the host (opts.seed); the kernel renders it.
//
// The supervisor always attaches its own onDelta/onPulse/onEvent/onAsk
// observers — the caller's callbacks are forwarded, never required. "No
// consumer" must not mean "no stall detection" (the prototype's bug).

export const RECOVERY_TIERS = Object.freeze(["direct", "nudge", "resume", "restart", "escalated"]);

export const OUTCOMES = Object.freeze([
  "settled",
  "stalled_no_pulse",
  "stalled_tool",
  "hard_cap",
  "runtime_gone",
  "retryable_error",
  "non_retryable_error",
  "external_cancelled",
]);

export const DEFAULT_LIMITS = Object.freeze({
  stallMs: 5 * 60 * 1000, // pulse clock: no text delta and no onPulse for this long
  toolStallMs: 20 * 60 * 1000, // tool clock: an OPEN tool call raises the threshold
  attemptTimeoutMs: 30 * 60 * 1000, // hard ceiling per attempt, pulses or not
  totalBudgetMs: 60 * 60 * 1000, // across all attempts
  cancelGraceMs: 30 * 1000, // wait for the cancelled turn to settle before the next tier
});

// ── D3 retryable families ────────────────────────────────────────────────────
// Retryable: the runtime is (or may be) recoverable — resume or restart can
// help. Non-retryable: repeating can only burn money (auth, provider config,
// cwd mismatch, unsupported capability).
const RETRYABLE_CODES = Object.freeze([-32005, -32003, -32001]);
const RETRYABLE_PATTERNS = [/ACP agent exited/i, /ECONNRESET|EPIPE/i, /timed? ?out/i];
const NON_RETRYABLE_CODES = Object.freeze([-32004, -32006]);
const NON_RETRYABLE_PATTERNS = [
  /NO_PROVIDER/,
  /INCOMPLETE_PROVIDER/,
  /UNKNOWN_PROVIDER_API/,
  /SESSION_CWD_MISMATCH/,
  /unsupportedCapability|unsupported capability/i,
];

/** Classify an error object (or bare message) as retryable. Pure. */
export function isRetryableError(err) {
  if (!err) return true;
  const code = Number(err?.code);
  if (Number.isFinite(code)) {
    if (NON_RETRYABLE_CODES.includes(code)) return false;
    if (RETRYABLE_CODES.includes(code)) return true;
  }
  const msg = String(err?.message ?? err);
  if (NON_RETRYABLE_PATTERNS.some((re) => re.test(msg))) return false;
  if (RETRYABLE_PATTERNS.some((re) => re.test(msg))) return true;
  return true; // unknown errors get ONE chance via restart, bounded by budget
}

// ── Pure planning ────────────────────────────────────────────────────────────

/**
 * Plan tiers from ADAPTER CAPABILITIES. Pure: no clock, no IO.
 *
 *   control = { cancel, resume, reset }   (session.capabilities().control)
 *   → { tiers: [...names], skipped: [{tier, reason}] }
 *
 * direct is always attempted. nudge needs cancel (you must stop the hung turn
 * before asking again — two concurrent prompts corrupt the transcript and the
 * adapter's single-slot collector, D2). resume needs resume; restart needs
 * reset. `reseed` rides along with restart when a seed is injectable.
 */
export function planTiers({ cancel = false, resume = false, reset = false } = {}) {
  const skipped = [];
  const tiers = ["direct"];
  if (cancel) tiers.push("nudge");
  else skipped.push({ tier: "nudge", reason: "no_cancel" });
  if (resume) tiers.push("resume");
  else skipped.push({ tier: "resume", reason: "no_resume" });
  if (reset) tiers.push("restart");
  else skipped.push({ tier: "restart", reason: "no_reset" });
  tiers.push("escalated");
  return { tiers, skipped };
}

/**
 * Classify how an attempt ended, from the signals the supervisor collected.
 * Pure (the caller passes `now`).
 *
 *   → one of OUTCOMES
 */
export function classifyAttemptOutcome({
  settled = false,
  stopReason = null,
  err = null,
  idleMs = 0,
  openTools = 0,
  elapsedMs = 0,
  stallMs = DEFAULT_LIMITS.stallMs,
  toolStallMs = DEFAULT_LIMITS.toolStallMs,
  attemptTimeoutMs = DEFAULT_LIMITS.attemptTimeoutMs,
  cancelByUs = false,
} = {}) {
  if (settled) {
    if (stopReason === "cancelled") return cancelByUs ? "stalled_no_pulse" : "external_cancelled";
    return "settled";
  }
  if (err) return isRetryableError(err) ? "retryable_error" : "non_retryable_error";
  if (elapsedMs >= attemptTimeoutMs) return "hard_cap";
  if (openTools > 0 && idleMs >= toolStallMs) return "stalled_tool";
  if (idleMs >= stallMs) return "stalled_no_pulse";
  return "stalled_no_pulse"; // fell through the watchdog with no signal — still not settled
}

/**
 * Render the restart seed (host-supplied facts → prompt block). Pure. The seed
 * lets a restart tier start from "here is what already happened" instead of
 * from zero. No seed → an honest fallback that still carries the task text.
 */
export function renderSeed({ seed = null, digest = null, partial = null, tiersTried = [] } = {}) {
  const lines = [];
  if (seed && typeof seed === "string" && seed.trim()) {
    lines.push("你已经在这个工作区做过一部分工作（恢复前快照）:", seed.trim());
  } else if (digest && typeof digest === "string" && digest.trim()) {
    lines.push("上次尝试的摘要:", digest.trim());
  } else {
    lines.push("这是一个恢复轮：你之前没有留下进度摘要——请自己先核对工作区（git status / 已改文件），再继续任务。");
  }
  if (partial && typeof partial === "string" && partial.trim()) {
    lines.push("", "上次中断前最后的输出:", partial.trim().slice(-2000));
  }
  if (Array.isArray(tiersTried) && tiersTried.length) {
    lines.push("", `已尝试过的恢复级别: ${tiersTried.join(" → ")}（都未 settle）`);
  }
  return lines.join("\n");
}

// ── The supervisor ───────────────────────────────────────────────────────────

/**
 * Create a supervisor bound to one session (createSession). The defaults can be
 * overridden per-instance and per-turn.
 *
 *   const sup = createSessionSupervisor(session, { seed });
 *   const r = await sup.runTurn("do X", { onDelta });
 *   → { text, stopReason, tier, attempts, outcomes, skipped }
 */
export function createSessionSupervisor(session, defaults = {}) {
  if (!session || typeof session.turn !== "function") {
    throw new TypeError("createSessionSupervisor requires a session (createSession)");
  }
  const stats = { attempts: 0, byTier: {}, skipped: {} };
  const seedFn = typeof defaults.seed === "function" ? defaults.seed : null;

  async function runTurn(text, opts = {}) {
    const cfg = { ...DEFAULT_LIMITS, ...defaults, ...opts };
    const control = opts.control ?? session.capabilities?.()?.control ?? { cancel: false, resume: false, reset: false };
    const { tiers, skipped } = planTiers(control);
    for (const s of skipped) stats.skipped[s.reason] = (stats.skipped[s.reason] ?? 0) + 1;

    const outcomes = [];
    const tiersTried = [];
    const startedAt = Date.now();
    let lastText = "";
    let lastStopReason = "unknown";
    let lastError = null;

    for (const tier of tiers) {
      if (Date.now() - startedAt >= cfg.totalBudgetMs) {
        outcomes.push({ tier, outcome: "budget_exhausted" });
        break;
      }
      if (tier === "escalated") {
        outcomes.push({ tier, outcome: "escalated" });
        break;
      }
      // nudge needs an explicit cancel of the previous hung attempt first.
      if (tier === "nudge" && lastError === null && outcomes.length > 0) {
        const last = outcomes[outcomes.length - 1];
        if (last.outcome === "settled" || last.outcome === "external_cancelled") break;
        // cancel the hung turn and wait for it to settle as cancelled
        try { await session.cancel?.(opts.sessionId ?? "main"); } catch { /* recorded below */ }
        await waitForIdle(session, opts.sessionId ?? "main", cfg.cancelGraceMs);
      }

      stats.attempts += 1;
      stats.byTier[tier] = (stats.byTier[tier] ?? 0) + 1;
      tiersTried.push(tier);

      const promptText = buildPromptForTier(tier, text, cfg, seedFn, { lastText, tiersTried });
      const attempt = await attemptOnce(session, promptText, cfg, opts);
      outcomes.push({ tier, outcome: attempt.outcome });
      if (attempt.text) lastText = attempt.text;
      if (attempt.stopReason) lastStopReason = attempt.stopReason;
      lastError = attempt.error ?? null;

      if (attempt.outcome === "settled") {
        return { text: attempt.text, stopReason: attempt.stopReason, tier, attempts: stats.attempts, outcomes, skipped };
      }
      if (attempt.outcome === "non_retryable_error" || attempt.outcome === "external_cancelled") {
        return { text: attempt.text ?? lastText, stopReason: lastStopReason, tier, attempts: stats.attempts, outcomes, skipped, error: attempt.error ?? null };
      }
      // escalate-able outcomes fall through to the next tier
    }

    // Out of tiers (or budget): escalate honestly — never a fabricated success.
    return {
      text: lastText,
      stopReason: lastStopReason,
      tier: "escalated",
      attempts: stats.attempts,
      outcomes,
      skipped,
      error: lastError,
    };
  }

  function statsOut() {
    return { attempts: stats.attempts, byTier: { ...stats.byTier }, skipped: { ...stats.skipped } };
  }

  const status = () => (typeof session.status === "function" ? session.status() : null);
  const capabilities = () => (typeof session.capabilities === "function" ? session.capabilities() : null);

  // runTurnSupervised-style entry (matches the change's named export)
  const runTurnSupervisedBound = (text, opts = {}) => runTurn(text, opts);

  return { session, runTurn, runTurnSupervised: runTurnSupervisedBound, stats: statsOut, status, capabilities };
}

/** Standalone entry: build a supervisor for one session and run one turn. */
export async function runTurnSupervised(session, text, opts = {}) {
  const sup = createSessionSupervisor(session, opts);
  return sup.runTurn(text, opts);
}

// ── attemptOnce: the clocks ──────────────────────────────────────────────────

/**
 * Run one attempt under three clocks and return a classified outcome:
 *   · pulse clock  — reset by text deltas AND onPulse(source)
 *   · tool clock   — while a tool call is open, the threshold is toolStallMs
 *   · hard cap     — wall clock regardless of pulses
 * The supervisor ALWAYS attaches onDelta/onPulse/onEvent/onAsk; the caller's
 * are forwarded. Pure observation — never mutates the session's semantics.
 */
function attemptOnce(session, promptText, cfg, opts) {
  return new Promise((resolve) => {
    let settled = false;
    let stopReason = null;
    let text = "";
    let error = null;
    let lastPulseAt = Date.now();
    const startedAt = Date.now();
    let openTools = 0;
    let cancelByUs = false;

    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearInterval(watchdog);
      resolve({ outcome, text, stopReason, error });
    };

    const watchdog = setInterval(() => {
      const now = Date.now();
      const idleMs = now - lastPulseAt;
      const elapsedMs = now - startedAt;
      if (elapsedMs >= cfg.attemptTimeoutMs) return finish("hard_cap");
      const threshold = openTools > 0 ? cfg.toolStallMs : cfg.stallMs;
      if (idleMs >= threshold) {
        finish(openTools > 0 ? "stalled_tool" : "stalled_no_pulse");
      }
    }, Math.max(50, Math.min(1000, Math.floor(cfg.stallMs / 4))));
    if (typeof watchdog.unref === "function") watchdog.unref();

    const observe = {
      onDelta: (d) => { lastPulseAt = Date.now(); if (typeof d === "string") text += d; try { opts.onDelta?.(d); } catch { /* caller */ } },
      onPulse: (source) => {
        lastPulseAt = Date.now();
        if (source === "tool") openTools += 1;
        try { opts.onPulse?.(source); } catch { /* caller */ }
      },
      onEvent: (e) => {
        lastPulseAt = Date.now();
        if (e?.type === "tool_result" || e?.type === "tool_call_terminal") openTools = Math.max(0, openTools - 1);
        try { opts.onEvent?.(e); } catch { /* caller */ }
      },
      onAsk: (ask) => { lastPulseAt = Date.now(); try { opts.onAsk?.(ask); } catch { /* caller */ } },
    };

    // The adapter contract: turn(sessionId, text, opts). We pass observers under
    // the keys the adapters read; a session that ignores them (kernel dsh) still
    // gets the hard cap, which is its only honest signal.
    Promise.resolve()
      // NEVER default the context id here: the session already knows its own
      // (createSession's sessionId). Guessing "main" here overrode a unique id
      // chosen by the host and made every supervised turn in a persistent
      // workspace collide ("session 'main' already exists", found live
      // 2026-12-10). Forward only what the caller actually passed.
      .then(() => session.turn(promptText, {
        ...(opts.sessionId == null ? {} : { sessionId: opts.sessionId }),
        cwd: opts.cwd,
        ...observe,
      }))
      .then((r) => {
        stopReason = r?.stopReason ?? "unknown";
        if (typeof r?.text === "string" && r.text) text = r.text;
        finish(stopReason === "cancelled" ? (cancelByUs ? "stalled_no_pulse" : "external_cancelled") : "settled");
      })
      .catch((e) => {
        error = e;
        finish(isRetryableError(e) ? "retryable_error" : "non_retryable_error");
      });
  });
}

async function waitForIdle(session, _sessionId, graceMs) {
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    const st = session.status?.();
    if (!st || (st.activeTurns ?? 0) === 0) return true;
    await new Promise((r) => setTimeout(r, Math.min(250, graceMs / 10)));
  }
  return false;
}

function buildPromptForTier(tier, text, _cfg, seedFn, { lastText, tiersTried }) {
  if (tier === "direct" || tier === "nudge") return text;
  // resume: keep it short — the agent keeps its transcript, it just needs a push
  if (tier === "resume") {
    return ["继续完成这个任务（上一轮中断了，你的会话上下文还在）:", text, lastText ? `\n上次已产出（节选）:\n${lastText.slice(-1500)}` : ""].join("\n");
  }
  // restart: inject the host seed (or honest fallback) — context is gone
  let seed = null;
  try { seed = typeof seedFn === "function" ? seedFn() : null; } catch { /* seed is best-effort */ }
  const block = renderSeed({ seed, partial: lastText, tiersTried });
  return [block, "", "任务:", text].join("\n");
}
