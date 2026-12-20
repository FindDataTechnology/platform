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

// ── Boot wiring (wire-tide-gate-verdict-into-settle 4.3) ────────────────────
//
// The resident path must turn the loop on, but only for waves it was asked to
// drive: boot-time self-drive on "every open wave" would write offers and
// dispatches into other sessions' waves (the proposal's own risk note). Hence
// the whitelist is REQUIRED, not defaulted:
//
//   TIDE_CONDUCTOR_LOOP=1                  enable the loop (anything else = off)
//   TIDE_CONDUCTOR_WAVES=<id,id,...>       explicit whitelist — required
//   TIDE_CONDUCTOR_INTERVAL_MS=60000       tick period
//   TIDE_CONDUCTOR_HARNESS=doubao          ACP harness for the built-in runner
//   TIDE_CONDUCTOR_CWD=<path>              worker cwd (default: process.cwd())
//   TIDE_CONDUCTOR_MODEL=<model>           optional model for the doubao harness
//
// A disabled loop returns `{ loop: null }` — never a silently ticking loop with
// an empty whitelist. A missing whitelist throws and names the variable, so a
// half-configured boot is loud instead of inert.
export function startConductorLoopFromEnv({
  env = process.env,
  runners = null,
  log = console,
  start = true,
  // Resolved lazily: a disabled loop must not touch the wave ledger at boot.
  limits = null,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  const enabled = /^(1|true|yes|on)$/i.test(String(env?.TIDE_CONDUCTOR_LOOP ?? "").trim());
  if (!enabled) return { loop: null, reason: "disabled: TIDE_CONDUCTOR_LOOP is not 1", waves: [] };

  const waves = String(env?.TIDE_CONDUCTOR_WAVES ?? "")
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean);
  if (waves.length === 0) {
    throw new Error("TIDE_CONDUCTOR_WAVES_REQUIRED: the boot loop only drives an explicit wave whitelist");
  }
  const allowed = new Set(waves);
  const rawInterval = Number(env?.TIDE_CONDUCTOR_INTERVAL_MS);
  const intervalMs = Number.isFinite(rawInterval) && rawInterval > 0 ? rawInterval : 60_000;

  const loop = startConductorLoop({
    runners: runners ?? buildAcpLoopRunners({
      harness: String(env?.TIDE_CONDUCTOR_HARNESS ?? "doubao").trim() || "doubao",
      cwd: env?.TIDE_CONDUCTOR_CWD || process.cwd(),
      model: env?.TIDE_CONDUCTOR_MODEL || null,
      log,
    }),
    // Whitelist, not "open waves": a wave outside the list is never read, never
    // offered and never dispatched by this process.
    includeWave: (waveId) => allowed.has(waveId),
    intervalMs,
    limits: limits ?? sessionBudgetLimits(),
    log,
    setIntervalFn,
    clearIntervalFn,
  });
  if (start) loop.start();
  return { loop, reason: `whitelist: ${waves.join(",")}`, waves };
}

/**
 * The built-in runner pair: one ACP harness adapter per wave (a released
 * adapter cannot be reused across waves — same reason the loop builds a fresh
 * pair per wave). `localAcpSpawnSpec` returns null when the harness binary is
 * not installed; that is a named boot error, never a runner that fails on the
 * first turn.
 */
export function buildAcpLoopRunners({ harness = "doubao", cwd = process.cwd(), model = null, log = console } = {}) {
  return async function runnersForWave() {
    const [{ AcpHarnessAdapter }, { AcpTaskRunner }, { localAcpSpawnSpec }] = await Promise.all([
      import("../agent-runner/harness/acp.js"),
      import("../agent-runner/acp-task-runner.js"),
      import("./acp-local-harnesses.js"),
    ]);
    const spec = localAcpSpawnSpec(harness, { cwd, model });
    if (!spec) throw new Error(`TIDE_CONDUCTOR_HARNESS_UNAVAILABLE: '${harness}' is not installed on this host`);
    const adapter = new AcpHarnessAdapter({
      key: `tide-loop-${harness}`,
      spawnSpec: { command: spec.command, args: spec.args, cwd: spec.cwd ?? cwd, env: spec.env },
      log: { warn: (...a) => log.warn?.(...a), info() {}, debug() {} },
    });
    await adapter.start();
    const runner = new AcpTaskRunner({ adapter, log: { warn: (...a) => log.warn?.(...a) } });
    return {
      managerRunner: runner,
      workerRunner: runner,
      cwd,
      dispose: async () => { try { await adapter.stop?.(); } catch { /* best-effort */ } },
    };
  };
}
