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
import { HEARTBEAT_MS } from "../lib/turn-claim.js";

const DEFAULT_HEARTBEAT_MS = HEARTBEAT_MS;

export class AcpTaskRunner {
  #adapter;
  #log;
  #queues = new Map(); // sessionKey -> { tail, depth, closing, taskId, attempt }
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

  static sessionKey(taskId, attempt) {
    return `task:${taskId}:${attempt}`;
  }

  #queue(taskId, attempt) {
    const key = AcpTaskRunner.sessionKey(taskId, attempt);
    let q = this.#queues.get(key);
    if (!q) {
      q = { tail: Promise.resolve(), depth: 0, closing: false, taskId, attempt };
      this.#queues.set(key, q);
    }
    return { key, q };
  }

  /** Enqueue one op on a task session; ops run FIFO, failures do not break the chain. */
  enqueue(taskId, attempt, op) {
    const key = AcpTaskRunner.sessionKey(taskId, attempt);
    if (this.#closedKeys.has(key)) {
      return Promise.reject(new Error(`ACPTASK_SESSION_CLOSED: ${key}`));
    }
    const { q } = this.#queue(taskId, attempt);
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
   * Run one task attempt: exactly one session, one turn, and a finally that
   * drains + releases. Returns the adapter turn result.
   */
  async runTask(task, { attempt = task?.attempt, cwd = null, prompt, onDelta = null } = {}) {
    const taskId = typeof task === "string" ? task : task?.taskId;
    if (!taskId) throw new Error("ACPTASK_TASK_ID_REQUIRED");
    if (!Number.isInteger(Number(attempt)) || Number(attempt) <= 0) {
      throw new Error("ACPTASK_ATTEMPT_REQUIRED");
    }
    if (!prompt || typeof prompt !== "string") throw new Error("ACPTASK_PROMPT_REQUIRED");
    const key = AcpTaskRunner.sessionKey(taskId, Number(attempt));
    try {
      return await this.enqueue(taskId, Number(attempt), () =>
        this.#adapter.turn(key, prompt, { cwd, onDelta }));
    } finally {
      await this.closeTask(taskId, Number(attempt)).catch((err) => {
        this.#log.warn?.(`[acp-task-runner] close ${key} failed (non-blocking): ${err?.message || err}`);
      });
    }
  }

  /**
   * Drain the session's op queue, then delete the adapter session. Idempotent:
   * a second close returns already closed. Enqueue is refused once closing.
   */
  async closeTask(taskId, attempt) {
    const key = AcpTaskRunner.sessionKey(taskId, attempt);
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
  queueDepth(taskId, attempt) {
    const key = AcpTaskRunner.sessionKey(taskId, attempt);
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
