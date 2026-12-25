// Tide runner lifecycle (harden-tide-runner-lifecycle 1.x).
//
// THE DEFECT (measured 2026-12-11 while dispatching two c1 changes): a running
// backlog turn was killed from outside (SIGTERM), and the task's `task_claims`
// row stayed `active`. The next dispatch was refused with
//   旧任务 <id> 仍有 active claim (claim_active)，拒绝重派
// and the operator had to `tide cancel <taskId>` by hand to clear it.
//
// ROOT CAUSE: `dispatchTask` settles the claim on every path IT controls
// (gate verdict, incomplete, timeout), but the PROCESS can also leave without
// returning into that code — SIGTERM / SIGINT / an uncaught throw. On those
// paths `process.exit()` skips `finally`, so the claim is never closed.
//
// THE CONTRACT: a runner holds at most a handful of claims (one per admitted
// task). It records them as it claims, and on ANY exit path it releases what it
// still holds through the ledger's own `settleTask(reason:"interrupted")` —
// which is idempotent: if the normal settle already closed the claim,
// `settleTask` answers `claim_not_active` and nothing changes.
//
// This module is deliberately dependency-injected (`settle`, `proc`, `log`) so
// the exit semantics can be red/green tested with node --test without killing
// the test runner itself — plus one test that really does kill a child process.

/**
 * Track the claims this process holds and release them idempotently.
 *
 * @param {{settle:Function, log?:{warn?:Function}}} opts
 *        `settle(taskId, {agent, reason, evidenceRef})` — wave-ledger's settleTask.
 * @returns {{hold,drop,held,release,releaseAll}}
 */
export function createClaimReleaser({ settle, log = console } = {}) {
  if (typeof settle !== "function") throw new Error("TIDE_CLAIM_RELEASER_SETTLE_REQUIRED");
  const held = new Map(); // taskId -> agent that claimed it

  const releaseOne = (taskId, agent) => {
    try {
      const r = settle(taskId, {
        agent,
        reason: "interrupted",
        evidenceRef: { stage: "runner_exit", reason: "process_exit" },
      });
      // claim_not_active == already closed by the normal settle path. That is
      // the IDEMPOTENT case, not a failure.
      if (r?.ok === false && r?.code !== "claim_not_active") {
        return { taskId, ok: false, code: r?.code ?? "release_refused", next: r?.next ?? null };
      }
      return { taskId, ok: true, code: r?.ok === false ? "already_closed" : "released", next: r?.next ?? null };
    } catch (err) {
      // An exit path must never mask the exit with its own throw.
      try {
        log?.warn?.(`[tide-runner-lifecycle] claim release failed for ${taskId}: ${err?.message ?? err}`);
      } catch { /* a broken logger must not break the exit */ }
      return { taskId, ok: false, code: "release_failed", error: String(err?.message ?? err) };
    }
  };

  return {
    /** Record a claim this process is about to take. */
    hold(taskId, agent = null) {
      if (taskId) held.set(taskId, agent);
    },
    /** Forget a task without touching the ledger (the task never claimed). */
    drop(taskId) {
      held.delete(taskId);
    },
    /** Task ids currently held (test/observability). */
    held() {
      return [...held.keys()];
    },
    /** Release one held claim. Unknown task = no-op (idempotent). */
    release(taskId) {
      if (!held.has(taskId)) return { taskId, ok: true, code: "not_held" };
      const agent = held.get(taskId);
      held.delete(taskId);
      return releaseOne(taskId, agent);
    },
    /** Release every held claim. Safe to call repeatedly. */
    releaseAll() {
      const out = [];
      for (const [taskId, agent] of [...held.entries()]) {
        held.delete(taskId);
        out.push(releaseOne(taskId, agent));
      }
      return out;
    },
  };
}

/**
 * Install the exit hooks: SIGTERM / SIGINT / uncaughtException release the held
 * claims (and run `closeSessions` so the budget slot is not leaked either),
 * then exit with the conventional code. `exit` covers the last-resort path.
 *
 * The hooks are SYNC by necessity: node only runs sync work inside `exit`.
 * `settleTask` is a better-sqlite3 write, so it is sync — exactly why the
 * release can happen there.
 *
 * @param {{proc?:object, claims:object, cleanupChildren?:Function|null, closeSessions?:Function|null, log?:object}} opts
 */
export function installExitClaimRelease({ proc = process, claims, cleanupChildren = null, closeSessions = null, log = console } = {}) {
  if (!proc || typeof proc.on !== "function") throw new Error("TIDE_EXIT_HOOK_PROC_REQUIRED");
  if (!claims || typeof claims.releaseAll !== "function") throw new Error("TIDE_EXIT_HOOK_CLAIMS_REQUIRED");

  const teardown = () => {
    // Children first: a signal exit must not leave the active turn subtree
    // behind before claims/sessions/waves are closed (tide-no-orphan-subprocesses 1.4).
    try {
      cleanupChildren?.();
    } catch (err) {
      try { log?.warn?.(`[tide-runner-lifecycle] child cleanup failed: ${err?.message ?? err}`); } catch { /* never mask the exit */ }
    }
    const released = claims.releaseAll();
    if (released.length > 0) {
      try {
        log?.warn?.(
          `[tide-runner-lifecycle] releasing ${released.length} held claim(s) on exit: ${released.map((r) => r.taskId).join(", ")}`,
        );
      } catch { /* never mask the exit */ }
    }
    try {
      closeSessions?.();
    } catch { /* exit path: never mask the exit */ }
    return released;
  };

  const signalHandler = (code) => () => {
    teardown();
    proc.exit(code);
  };
  const onSigterm = signalHandler(143);
  const onSigint = signalHandler(130);
  // SIGHUP: a lane started with `&` from a shell that then exits gets SIGHUP,
  // not SIGTERM — without this hook it died silently with its claims and wave
  // still open (measured 2026-12-11: host lane 21:07 died, next dispatch
  // refused with "Fleet already has an open wave").
  const onSighup = signalHandler(129);
  const onExit = () => { teardown(); };
  const onUncaught = (err) => {
    try { log?.error?.(err?.stack ?? String(err)); } catch { /* ignore */ }
    teardown();
    proc.exit(1);
  };

  proc.on("SIGTERM", onSigterm);
  proc.on("SIGINT", onSigint);
  proc.on("SIGHUP", onSighup);
  proc.on("exit", onExit);
  proc.on("uncaughtException", onUncaught);

  return { teardown, handlers: { onSigterm, onSigint, onSighup, onExit, onUncaught } };
}
