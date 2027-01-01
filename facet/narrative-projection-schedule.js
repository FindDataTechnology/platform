// ── In-service Work Narrative auto-projection scheduler ─────────────────────
//
// Runs inside the Facet broker: one tick shortly after boot, then every
// `intervalMs` (default 30s, configurable via FACET_NARRATIVE_PROJECTION_INTERVAL_MS).
// Each tick persists startedAt/finishedAt/lag/errors in PG through
// runProjectionTick(); failures never stop the ticker and a later successful
// tick clears the persisted failure state. Set FACET_NARRATIVE_AUTO_PROJECTION=0
// to disable the schedule entirely.

import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import { syncWorkNarratives } from "../lib/work-narrative-projectors.js";
import {
  DEFAULT_PROJECTION_INTERVAL_MS,
  DEFAULT_PROJECTION_RETRY_BASE_MS,
  DEFAULT_PROJECTION_RETRY_MAX_MS,
  runProjectionTick,
} from "../lib/work-narrative-projection-runner.js";

function envInt(value, fallback, { min = 1000, max = 600_000 } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function resolveNarrativeProjectionConfig({ env = process.env } = {}) {
  const enabled = String(env?.FACET_NARRATIVE_AUTO_PROJECTION ?? "1").trim() !== "0";
  const intervalMs = envInt(env?.FACET_NARRATIVE_PROJECTION_INTERVAL_MS, DEFAULT_PROJECTION_INTERVAL_MS);
  const bootDelayMs = envInt(env?.FACET_NARRATIVE_PROJECTION_BOOT_MS, 3000, { min: 0, max: 600_000 });
  const retryBaseMs = envInt(env?.FACET_NARRATIVE_RETRY_BASE_MS, DEFAULT_PROJECTION_RETRY_BASE_MS);
  const retryMaxMs = envInt(env?.FACET_NARRATIVE_RETRY_MAX_MS, DEFAULT_PROJECTION_RETRY_MAX_MS);
  // Optional projection sources. Both default on; a deployment without a
  // provisioned Zhiyu PG database (topics) or Tide changes table (changes) can
  // switch them off without disabling the rest of the narrative projection.
  const topicsEnabled = String(env?.FACET_NARRATIVE_PROJECTION_TOPICS ?? "1").trim() !== "0";
  const changesEnabled = String(env?.FACET_NARRATIVE_PROJECTION_CHANGES ?? "1").trim() !== "0";
  return { enabled, intervalMs, bootDelayMs, retryBaseMs, retryMaxMs, topicsEnabled, changesEnabled };
}

export function startNarrativeProjectionSchedule({
  createStore = () => createWorkNarrativeStore({ env: process.env }),
  syncFn = syncWorkNarratives,
  env = process.env,
  now = () => Date.now(),
  intervalMs = null,
  bootDelayMs = null,
  retryBaseMs = null,
  retryMaxMs = null,
  enabled = null,
  syncOptions = {},
  log = (m) => console.log(m),
} = {}) {
  const cfg = resolveNarrativeProjectionConfig({ env });
  const on = enabled === null ? cfg.enabled : Boolean(enabled);
  const stepMs = intervalMs === null ? cfg.intervalMs : envInt(intervalMs, cfg.intervalMs);
  const bootMs = bootDelayMs === null ? cfg.bootDelayMs : envInt(bootDelayMs, cfg.bootDelayMs, { min: 0, max: 600_000 });
  const baseMs = retryBaseMs === null ? cfg.retryBaseMs : envInt(retryBaseMs, cfg.retryBaseMs);
  const maxMs = retryMaxMs === null ? cfg.retryMaxMs : envInt(retryMaxMs, cfg.retryMaxMs);
  const effectiveSyncOptions = {
    topics: cfg.topicsEnabled,
    changes: cfg.changesEnabled,
    ...(syncOptions && typeof syncOptions === "object" ? syncOptions : {}),
  };

  const state = {
    enabled: on,
    intervalMs: stepMs,
    running: false,
    pending: false,
    pendingTrigger: null,
    startedAt: null,
    lastRunAt: null,
    lastResult: null,
    lastSkippedAt: null,
  };

  if (!on) {
    log("[work-narrative] auto projection disabled (FACET_NARRATIVE_AUTO_PROJECTION=0)");
    return {
      enabled: false,
      intervalMs: stepMs,
      state,
      async runOnce() { return { skipped: "disabled" }; },
      trigger() {},
      stop() {},
    };
  }

  let sharedStore = null;

  async function execute(trigger, { force = false } = {}) {
    let store = null;
    try {
      // Reuse one store/pool across ticks instead of reconnecting every 30s.
      // A failed tick drops the store so the next tick starts from a fresh pool.
      if (!sharedStore) sharedStore = createStore();
      store = sharedStore;
      if (!force && typeof store.getProjectionState === "function") {
        let prev = null;
        try {
          prev = await store.getProjectionState();
        } catch {
          prev = null;
        }
        const retryAt = Number(prev?.nextRetryAt ?? 0);
        if (retryAt && now() < retryAt) {
          state.lastSkippedAt = now();
          return { skipped: "retry_wait", nextRetryAt: retryAt };
        }
      }
      const res = await runProjectionTick({
        store,
        trigger,
        syncFn,
        env,
        now,
        retryBaseMs: baseMs,
        retryMaxMs: maxMs,
        syncOptions: effectiveSyncOptions,
        log,
      });
      state.lastResult = {
        trigger,
        status: res.status,
        ok: res.ok,
        runId: res.runId,
        startedAt: res.startedAt,
        finishedAt: res.finishedAt,
        durationMs: res.durationMs,
        lagMs: res.lagMs,
        narrativeCount: res.narrativeCount,
        eventCount: res.eventCount,
        errorCount: res.errorCount,
        lastError: res.lastError,
        retryCount: res.retryCount,
        nextRetryAt: res.nextRetryAt,
      };
      return res;
    } catch (err) {
      // Store/PG unavailable before run persistence: keep the ticker alive and
      // surface the failure in process state; the next tick retries.
      const message = String(err?.message ?? err);
      state.lastResult = {
        trigger,
        status: "error",
        ok: false,
        startedAt: state.lastAttemptAt ?? now(),
        finishedAt: now(),
        lastError: message,
        errorCount: 1,
      };
      log(`[work-narrative] projection tick threw (${trigger}): ${message}`);
      if (store && sharedStore === store) sharedStore = null;
      try { await store?.close?.(); } catch { /* best-effort */ }
      return state.lastResult;
    }
  }

  async function runOnce(trigger = "manual", opts = {}) {
    if (state.running) {
      state.pending = true;
      state.pendingTrigger = trigger;
      return { queued: true };
    }
    state.running = true;
    state.startedAt = now();
    state.lastAttemptAt = state.startedAt;
    try {
      return await execute(trigger, opts);
    } finally {
      state.running = false;
      state.lastRunAt = now();
      if (state.pending) {
        const nextTrigger = state.pendingTrigger || "queued";
        state.pending = false;
        state.pendingTrigger = null;
        void runOnce(nextTrigger, opts);
      }
    }
  }

  let bootTimer = null;
  let timer = null;
  if (bootMs >= 0) {
    bootTimer = setTimeout(() => void runOnce("boot"), bootMs);
    bootTimer.unref?.();
  }
  if (stepMs > 0) {
    timer = setInterval(() => void runOnce("periodic"), stepMs);
    timer.unref?.();
  }
  log(`[work-narrative] auto projection enabled intervalMs=${stepMs} bootDelayMs=${bootMs} retryBaseMs=${baseMs}`);

  return {
    enabled: true,
    intervalMs: stepMs,
    state,
    runOnce,
    trigger() { return runOnce("manual", { force: true }); },
    stop() {
      if (bootTimer) clearTimeout(bootTimer);
      if (timer) clearInterval(timer);
      bootTimer = null;
      timer = null;
      const store = sharedStore;
      sharedStore = null;
      if (store) void Promise.resolve(store.close?.()).catch(() => {});
    },
  };
}
