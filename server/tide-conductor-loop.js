// ── Tide conductor loop (tide-v2 派发自转) ──────────────────────────────────
//
// runConductorRound runs one round; this drives it on a timer so the mechanism
// turns by itself instead of a human calling it. It is deliberately the thin
// driver: the budget (lib/wave-ledger.js admitSession) and the per-task
// dispatch (server/tide-dispatch.js) are unchanged — a test injects fakes for
// the timer, the manager and the workers, and the live path injects the real
// doubao-backed runners.
//
// Back-to-back rounds are guarded by an in-flight flag: a slow round (a real
// ACP turn can take 20s+) must not overlap the next tick and double-dispatch.
// An unparseable manager plan is a round failure that is logged and skipped,
// never a reason to crash the loop.

import { runConductorRound } from "./tide-conductor.js";
import { listWaves, getWaveLedger, sessionBudgetLimits } from "../lib/wave-ledger.js";
import { HEARTBEAT_MS, LEASE_MS } from "../lib/turn-claim.js";
import { assertLeaseInvariant } from "./tide-lease-invariant.js";

/**
 * @param {object} o
 * @param {() => object|Promise<object>} o.runners  supplies {managerRunner, workerRunner}
 *   fresh per round (a released session must be rebuilt).
 * @param {(waveId:string)=>boolean} [o.includeWave]  which waves to drive; default open waves.
 * @param {Function} [o.setIntervalFn] / [o.clearIntervalFn]  injectable timer (tests).
 * @param {number} [o.intervalMs]
 * @param {Function} [o.log]
 * @param {object}   [o.limits]
 * @returns {{ tick: () => Promise<object[]>, start: () => void, stop: () => void, inFlight: () => boolean }}
 */
export function startConductorLoop({
  runners,
  includeWave = null,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  intervalMs = 30_000,
  log = console,
  limits = sessionBudgetLimits(),
  cwd = null,
  heartbeatMs = HEARTBEAT_MS,
  leaseMs = LEASE_MS,
} = {}) {
  if (typeof runners !== "function") throw new Error("TIDE_LOOP_RUNNERS_REQUIRED");
  assertLeaseInvariant({ leaseMs, heartbeatMs });
  let busy = false;
  let timer = null;

  async function tick() {
    if (busy) return [{ skipped: "previous round in flight" }];
    busy = true;
    try {
      const waves = listWaves().filter((wid) => {
        const w = getWaveLedger(wid);
        if (!w || w.status !== "open") return false;
        return includeWave ? includeWave(wid) : true;
      });
      const out = [];
      for (const waveId of waves) {
        // A fresh runner pair per wave: runConductorRound talks to one manager
        // session and dispatches to worker sessions; reusing a released adapter
        // across waves would resume stale context.
        let pair;
        try {
          pair = await runners(waveId);
        } catch (e) {
          out.push({ waveId, error: `runners: ${e?.message || e}` });
          continue;
        }
        try {
          out.push(await runConductorRound({
            waveId,
            managerRunner: pair.managerRunner,
            workerRunner: pair.workerRunner,
            cwd: pair.cwd ?? cwd,
            heartbeatMs,
            limits,
          }));
        } catch (e) {
          out.push({ waveId, error: String(e?.message || e) });
        } finally {
          await pair.dispose?.();
        }
      }
      return out;
    } finally {
      busy = false;
    }
  }

  return {
    tick,
    inFlight: () => busy,
    start() {
      if (timer) return;
      timer = setIntervalFn(() => {
        tick().catch((e) => log.warn?.(`[tide-loop] tick threw: ${e?.message || e}`));
      }, intervalMs);
      timer?.unref?.();
    },
    stop() {
      if (timer) clearIntervalFn(timer);
      timer = null;
    },
  };
}
