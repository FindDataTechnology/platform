// Bounded self-retry for a parked catalog-preset roster restart
// (openspec/changes/fix-catalog-preset-roster-convergence).
//
// Why this exists: a roster rewrite only reaches the runtime through a child
// restart, and a restart that collides with another deferred restart (measured
// 2026-11-14: the skills-patch restart spawning generation N vs this one) is
// parked as pending and — before this — waited SOLELY for the next ready/idle
// transition. When no such transition follows, the cell believes in an agent the
// runtime never got: getAgentPresets() answers [] and every switch fails with
// "No agent modes are available in this deployment", built-in standard included.
//
// This module is the policy alone — no timers of its own, no imports from the
// session module — so the bound, the reset-on-new-change rule and the "stop, do
// not spin" rule are testable without a runtime (scripts/test-catalog-restart-retry.mjs).

export const CATALOG_RESTART_RETRY_MS = 5_000;
export const CATALOG_RESTART_MAX_ATTEMPTS = 3;

/**
 * @param {object} opts
 * @param {(fn: () => void, ms: number) => any} opts.setTimer   injected so tests are deterministic
 * @param {(handle: any) => void} opts.clearTimer
 * @param {() => void} opts.onRetry        called when the budget allows another attempt
 * @param {(info: {attempts: number, max: number}) => void} [opts.onExhausted]
 * @param {number} [opts.delayMs]
 * @param {number} [opts.maxAttempts]
 */
export function createCatalogRestartRetry({
  setTimer,
  clearTimer,
  onRetry,
  onExhausted,
  delayMs = CATALOG_RESTART_RETRY_MS,
  maxAttempts = CATALOG_RESTART_MAX_ATTEMPTS,
}) {
  let attempts = 0;
  let handle = null;

  const cancel = () => {
    if (handle !== null) {
      clearTimer(handle);
      handle = null;
    }
  };

  return {
    /**
     * The runtime could not take the rewrite yet (busy / bridge not ready). This
     * is NOT a failed restart — nothing was attempted — but it still has to
     * converge: without it a cell that stays busy (or whose bridge takes a while
     * to come back after a collided restart) never looks again, which is exactly
     * the measured 2026-11-14 shape ("flush declined: busy" ×2 and then nothing).
     * Shares the episode budget; a queued retry makes repeated declines no-ops.
     */
    noteDeferred(reason = "deferred") {
      if (handle !== null) return { scheduled: true, attempts, remaining: maxAttempts - attempts, deferred: true };
      if (attempts >= maxAttempts) {
        onExhausted?.({ attempts, max: maxAttempts, reason });
        return { scheduled: false, attempts, remaining: 0, deferred: true };
      }
      attempts += 1;
      handle = setTimer(() => {
        handle = null;
        onRetry();
      }, delayMs);
      return { scheduled: true, attempts, remaining: maxAttempts - attempts, deferred: true };
    },

    /** A restart attempt failed: count it and schedule the next one while the budget lasts. */
    noteFailure() {
      attempts += 1;
      if (handle !== null) return { scheduled: true, attempts, remaining: maxAttempts - attempts };
      if (attempts >= maxAttempts) {
        // Stop here and leave the pending flag for the next runtime transition.
        // A tight loop on a failing restart would spin (see the caller's comment).
        onExhausted?.({ attempts, max: maxAttempts });
        return { scheduled: false, attempts, remaining: 0 };
      }
      handle = setTimer(() => {
        handle = null;
        onRetry();
      }, delayMs);
      return { scheduled: true, attempts, remaining: maxAttempts - attempts };
    },

    /** Delivered: the budget and any queued retry go away. */
    noteSuccess() {
      attempts = 0;
      cancel();
    },

    /** A new catalog change is a new delivery episode — the old budget must not starve it. */
    reset() {
      attempts = 0;
      cancel();
    },

    /** Observable for tests/diagnostics. */
    get state() {
      return { attempts, pending: handle !== null, maxAttempts };
    },
  };
}
