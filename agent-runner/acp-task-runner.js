// ACPTaskRunner (tide-v2-task-lease-acp-workers ⑤): one agent session per
// task attempt, one FIFO ops queue per session, and a hard teardown contract:
// finally drains the queue, then releases the adapter session.
//
// Why a queue: AcpHarnessAdapter.turn() is safe for parallel *different*
// sessions but an AgentSession is inherently sequential on the wire — two
// prompts/ops on one session must not interleave. The queue is per session key,
// so N tasks still run concurrently while each task's own ops stay ordered.
//
// Why finally: a cancelled/failed turn must not leave a session pinned in the
// adapter (or a persisted context id) across the next task of the same worker.
//
// Rounds vs attempts (tide-turn-convergence D3): an ATTEMPT is the ledger unit
// (one claim, one attempt number). A ROUND is the turn unit inside that
// attempt. When a turn ends without delivering (stopReason end_turn + no
// worktree change), the dispatcher continues the SAME attempt with another
// prompt; each round gets its own session key (`task:<id>:<attempt>:r<round>`)
// so the one-session-per-turn teardown above still holds. Round 0 keeps the
// historical key shape, so nothing that predates convergence changes.
import { HEARTBEAT_MS } from "../lib/turn-claim.js";
import { createSessionSupervisor } from "../packages/facet-kernel/src/session-supervise.js";

/**
 * A supervisor over the RAW ACP adapter's turn (5.3). The adapter is not a
 * kernel session, so this facade gives the supervisor the only three methods
 * it uses: turn / cancel / status. control caps come from the adapter itself.
 */
function adapterSupervisor(adapter, { seed = null } = {}) {
  const caps = adapter.capabilities?.() ?? {};
  const facade = {
    // D3: the supervisor below owns this turn's clocks — disable the adapter's
    // so a stall could not be settled twice by two different judges.
    async turn(text, opts = {}) { return adapter.turn(opts.sessionId, text, { cwd: opts.cwd, onDelta: opts.onDelta, onPulse: opts.onPulse, onEvent: opts.onEvent, stallMs: 0, hardCapMs: 0 }); },
    async cancel(id) { return adapter.cancelTurn ? adapter.cancelTurn(id) : adapter.request?.("session/cancel", { sessionId: id }); },
    status: () => ({ started: adapter.ready !== false, ready: adapter.ready !== false, pid: adapter.pid?.() ?? null, activeTurns: 0 }),
    capabilities: () => ({ name: adapter.name, caps, control: { cancel: Boolean(adapter.cancelTurn) || caps.cancel === true, resume: caps.resume === true, reset: caps.reset === true } }),
  };
  return createSessionSupervisor(facade, seed ? { seed } : undefined);
}

const DEFAULT_HEARTBEAT_MS = HEARTBEAT_MS;

export class AcpTaskRunner {
  #adapter;
  #log;
  #queues = new Map(); // sessionKey -> { tail, depth, closing, taskId, attempt, round }
  #closedKeys = new Set(); // sessions torn down by closeTask; never reopened

  constructor({ adapter, log = console } = {}) {
    if (!adapter || typeof adapter.turn !== "function") {
      throw new Error("AcpTaskRunner requires an AcpHarnessAdapter (adapter.turn)");
    }
    if (typeof adapter.releaseSession !== "function") {
      throw new Error("AcpTaskRunner requires adapter.releaseSession (per-task teardown)");
    }
    this.#adapter = adapter;
    this.#log = log;
  }

  static sessionKey(taskId, attempt, round = 0) {
    const base = `task:${taskId}:${attempt}`;
    return Number(round) > 0 ? `${base}:r${Number(round)}` : base;
  }

  #queue(taskId, attempt, round = 0) {
    const key = AcpTaskRunner.sessionKey(taskId, attempt, round);
    let q = this.#queues.get(key);
    if (!q) {
      q = { tail: Promise.resolve(), depth: 0, closing: false, taskId, attempt, round };
      this.#queues.set(key, q);
    }
    return { key, q };
  }

  /** Enqueue one op on a task session; ops run FIFO, failures do not break the chain. */
  enqueue(taskId, attempt, op, round = 0) {
    const key = AcpTaskRunner.sessionKey(taskId, attempt, round);
    if (this.#closedKeys.has(key)) {
      return Promise.reject(new Error(`ACPTASK_SESSION_CLOSED: ${key}`));
    }
    const { q } = this.#queue(taskId, attempt, round);
    if (q.closing) {
      return Promise.reject(new Error(`ACPTASK_SESSION_CLOSED: ${key}`));
    }
    q.depth += 1;
    const run = q.tail.then(() => op());
    // The chain must survive a failed op so closeTask can still drain it.
    q.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run.finally(() => {
      q.depth -= 1;
    });
  }

  /**
   * Run one task ROUND: exactly one session, one turn, and a finally that
   * drains + releases. Returns the per-turn envelope the dispatcher judges:
   * text, the adapter's stopReason, and `deliverable` left null because only
   * the dispatch side can see the worktree (tide-turn-convergence 1.1).
   */
  async runTask(task, { attempt = task?.attempt, round = 0, cwd = null, prompt, onDelta = null, supervisor = null, seed = null } = {}) {
    const taskId = typeof task === "string" ? task : task?.taskId;
    if (!taskId) throw new Error("ACPTASK_TASK_ID_REQUIRED");
    if (!Number.isInteger(Number(attempt)) || Number(attempt) <= 0) {
      throw new Error("ACPTASK_ATTEMPT_REQUIRED");
    }
    if (!prompt || typeof prompt !== "string") throw new Error("ACPTASK_PROMPT_REQUIRED");
    const key = AcpTaskRunner.sessionKey(taskId, Number(attempt), round);
    try {
      // 5.3 supervision: TIDE_TURN_SUPERVISION=off restores the bare turn (one
      // direct attempt, no ladder). Otherwise the supervisor wraps the adapter's
      // turn behind its own session facade — `supervisor` may be injected (a
      // createSessionSupervisor bound to a kernel session) or defaults to a
      // thin facade over this adapter with host-supplied seed.
      const supervisionOff = String(process.env.TIDE_TURN_SUPERVISION ?? "").toLowerCase() === "off";
      const sup = supervisionOff ? null : (supervisor ?? adapterSupervisor(this.#adapter, { seed }));
      let turn;
      let recovery = null;
      if (sup) {
        const r = await this.enqueue(taskId, Number(attempt), () => sup.runTurn(prompt, { sessionId: key, cwd, onDelta }), round);
        // 5.3: an escalated turn is a structured throw so the dispatcher can
        // settle `blocked` (5.4) instead of mistaking "no answer" for a failed
        // quality gate.
        if (r.tier === "escalated") {
          throw Object.assign(new Error(`turn escalated after ${r.attempts} attempt(s)`), {
            code: "TURN_ESCALATED",
            recovery: { tier: r.tier, attempts: r.attempts, outcomes: r.outcomes, skipped: r.skipped },
          });
        }
        turn = { text: r.text, stopReason: r.stopReason, resumed: r.resumed };
        recovery = { tier: r.tier, attempts: r.attempts, outcomes: r.outcomes, skipped: r.skipped };
      } else {
        turn = await this.enqueue(taskId, Number(attempt), () =>
          this.#adapter.turn(key, prompt, { cwd, onDelta }), round);
      }
      return AcpTaskRunner.turnEnvelope(turn, { round, recovery });
    } finally {
      await this.closeTask(taskId, Number(attempt), round).catch((err) => {
        this.#log.warn?.(`[acp-task-runner] close ${key} failed (non-blocking): ${err?.message || err}`);
      });
    }
  }

  /**
   * The per-turn contract (1.1). Adapters may return more than this (model,
   * toolPolicy, cost); the five fields below are what the dispatcher judges
   * on, and `deliverable` is NEVER set here — a runner that cannot see the
   * worktree must not claim a deliverable.
   */
  static turnEnvelope(turn, { round = 0, recovery = null } = {}) {
    const t = turn && typeof turn === "object" ? turn : {};
    return {
      text: typeof t.text === "string" ? t.text : "",
      stopReason: typeof t.stopReason === "string" ? t.stopReason : null,
      deliverable: null,
      round: Number(round) || 0,
      usage: t.usage ?? null,
      contextWindow: t.contextWindow ?? null,
      cost: t.cost ?? null,
      model: t.model ?? null,
      cancelled: t.cancelled === true,
      toolPolicy: t.toolPolicy ?? null,
      // 5.3: which recovery tier settled the turn (null when supervision is off)
      recovery,
    };
  }

  /**
   * Drain the session's op queue, then delete the adapter session. Idempotent:
   * a second close returns already closed. Enqueue is refused once closing.
   */
  async closeTask(taskId, attempt, round = 0) {
    const key = AcpTaskRunner.sessionKey(taskId, attempt, round);
    const q = this.#queues.get(key);
    if (!q) return { ok: false, reason: "queue_not_found", key };
    q.closing = true;
    // Drain whatever was enqueued before closing (including a failed op).
    await q.tail.catch(() => undefined);
    const released = await this.#adapter.releaseSession(key);
    this.#queues.delete(key);
    this.#closedKeys.add(key);
    return { ...released, key, drained: true };
  }

  /** Observability/tests: pending op count for one session. */
  queueDepth(taskId, attempt, round = 0) {
    const key = AcpTaskRunner.sessionKey(taskId, attempt, round);
    return this.#queues.get(key)?.depth ?? 0;
  }

  openSessionKeys() {
    return [...this.#queues.keys()];
  }

  /** Heartbeat cadence the ledger dispatcher should use (single source). */
  static heartbeatMs() {
    return DEFAULT_HEARTBEAT_MS;
  }
}
