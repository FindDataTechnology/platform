// ── Work Narrative auto-projection runner (work-narrative-projection/1) ─────
//
// One tick = one durable projection run. The runner executes the existing
// syncWorkNarratives() projector pipeline against the supplied narrative store,
// records startedAt/finishedAt/lag and per-source errors in PG, and maintains
// the retry state machine (lastError / retryCount / nextRetryAt). A failing
// tick never throws out of the scheduler: the error is persisted and the next
// successful tick clears the failure state.
//
// Projection lag definition: for events inserted during this run,
// max(created_at - occurred_at); 0 when the tick projected no new events.

import crypto from "node:crypto";
import { syncWorkNarratives } from "./work-narrative-projectors.js";

export const WORK_NARRATIVE_PROJECTION_RUN_SCHEMA = "work-narrative-projection-run/1";
export const DEFAULT_PROJECTION_INTERVAL_MS = 30_000;
export const DEFAULT_PROJECTION_RETRY_BASE_MS = 10_000;
export const DEFAULT_PROJECTION_RETRY_MAX_MS = 60_000;

function nowMsOf(now) {
  const v = typeof now === "function" ? now() : now;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : Date.now();
}

function hasMethod(obj, name) {
  return Boolean(obj && typeof obj[name] === "function");
}

function collectErrors(sync) {
  const errors = [];
  if (!sync || typeof sync !== "object") return errors;
  for (const source of ["goals", "changes", "work", "fleet"]) {
    const bucket = sync[source];
    if (!bucket) continue;
    for (const item of Array.isArray(bucket.errors) ? bucket.errors : []) {
      const err = typeof item === "string"
        ? item
        : item?.error ?? item?.message ?? JSON.stringify(item);
      errors.push({ source, error: String(err ?? "unknown error") });
    }
  }
  if (sync.topics?.error) errors.push({ source: "topics", error: String(sync.topics.error) });
  for (const item of Array.isArray(sync.topics?.errors) ? sync.topics.errors : []) {
    errors.push({ source: "topics", error: String(item?.error ?? item ?? "topic sync error") });
  }
  for (const item of Array.isArray(sync.errors) ? sync.errors : []) {
    errors.push({ source: "sync", error: String(item?.error ?? item ?? "sync error") });
  }
  return errors;
}

function countsOf(sync) {
  const s = sync && typeof sync === "object" ? sync : {};
  const narrativeCount =
    Number(s.goals?.count ?? 0) +
    Number(s.changes?.count ?? 0) +
    Number(s.work?.count ?? 0) +
    Number(s.fleet?.count ?? 0);
  let eventCount = 0;
  let topicLinked = Number(s.topics?.linked ?? 0);
  for (const source of ["goals", "changes", "work", "fleet"]) {
    const results = Array.isArray(s[source]?.results) ? s[source].results : [];
    for (const r of results) eventCount += Number(r?.eventsAdded ?? 0);
  }
  return {
    narrativeCount,
    eventCount,
    topicLinked,
    sourceErrors: collectErrors(s),
  };
}

/**
 * Execute one projection tick and persist its run/retry state. Never throws
 * for projector/source failures when the store is a full narrative store; the
 * failure is returned and persisted. (A broken store itself still throws.)
 */
export async function runProjectionTick({
  store,
  trigger = "periodic",
  syncFn = syncWorkNarratives,
  env = process.env,
  now = Date.now,
  retryBaseMs = DEFAULT_PROJECTION_RETRY_BASE_MS,
  retryMaxMs = DEFAULT_PROJECTION_RETRY_MAX_MS,
  syncOptions = {},
  runId = null,
  log = () => {},
} = {}) {
  if (!store) throw new Error("runProjectionTick requires store");
  const startedAt = nowMsOf(now);
  const id = runId || `proj:${startedAt.toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
  const canPersist = hasMethod(store, "recordProjectionRunStart") && hasMethod(store, "finishProjectionRun");
  let prevState = { retryCount: 0, consecutiveFailures: 0, lastRunId: null };
  if (hasMethod(store, "getProjectionState")) {
    try {
      prevState = { ...prevState, ...(await store.getProjectionState()) };
    } catch { /* state unavailable before first DDL; start will ensure schema */ }
  }
  const isRetry = prevState.retryCount > 0;
  if (canPersist) {
    await store.recordProjectionRunStart({
      runId: id,
      trigger,
      startedAt,
      retryOf: isRetry ? prevState.lastRunId : null,
      retryCount: prevState.retryCount,
      summary: { schema: WORK_NARRATIVE_PROJECTION_RUN_SCHEMA },
    });
  }

  let sync = null;
  let thrown = null;
  try {
    sync = await syncFn({ narrativeStore: store, env, now, ...syncOptions });
  } catch (err) {
    thrown = err;
  }

  const finishedAt = nowMsOf(now);
  const durationMs = Math.max(0, finishedAt - startedAt);
  let lagMs = 0;
  if (hasMethod(store, "measureProjectionLag")) {
    try {
      lagMs = await store.measureProjectionLag({ sinceMs: startedAt, untilMs: finishedAt });
    } catch {
      lagMs = 0;
    }
  }

  const counts = countsOf(sync);
  const errors = thrown
    ? [{ source: "sync", error: String(thrown?.message ?? thrown) }]
    : counts.sourceErrors;
  let status = "ok";
  if (thrown) {
    status = "error";
  } else if (errors.length > 0) {
    status = counts.narrativeCount > 0 ? "partial" : "error";
  }
  const lastError = errors.length ? errors.map((e) => `${e.source}: ${e.error}`).join("; ").slice(0, 2000) : null;
  const failed = status !== "ok";
  const retryCount = failed ? Number(prevState.retryCount ?? 0) + 1 : 0;
  const consecutiveFailures = failed ? Number(prevState.consecutiveFailures ?? 0) + 1 : 0;
  const backoff = Math.min(
    Math.max(1000, Number(retryMaxMs) || DEFAULT_PROJECTION_RETRY_MAX_MS),
    Math.max(1000, Number(retryBaseMs) || DEFAULT_PROJECTION_RETRY_BASE_MS) * 2 ** Math.min(10, Math.max(0, retryCount - 1)),
  );
  const nextRetryAt = failed ? finishedAt + backoff : null;
  const summary = {
    schema: WORK_NARRATIVE_PROJECTION_RUN_SCHEMA,
    trigger,
    status,
    sourceCounts: sync
      ? {
          goals: Number(sync.goals?.count ?? 0),
          changes: Number(sync.changes?.count ?? 0),
          work: Number(sync.work?.count ?? 0),
          fleet: Number(sync.fleet?.count ?? 0),
        }
      : null,
    topics: sync?.topics ? { enabled: sync.topics.enabled, linked: sync.topics.linked } : null,
    syncDurationMs: Number(sync?.durationMs ?? 0) || null,
    retryOf: isRetry ? prevState.lastRunId : null,
  };

  let finished = null;
  if (canPersist) {
    finished = await store.finishProjectionRun({
      runId: id,
      status,
      finishedAt,
      durationMs,
      lagMs,
      narrativeCount: counts.narrativeCount,
      eventCount: counts.eventCount,
      topicLinked: counts.topicLinked,
      errorCount: errors.length,
      errors,
      nextRetryAt,
      retryCount,
      consecutiveFailures,
      lastError,
      summary,
    });
  } else if (hasMethod(store, "getProjectionState")) {
    // Partial store (e.g. route tests with stubs): keep the run shape usable.
    finished = { run: null, state: { status, lastError, retryCount, nextRetryAt } };
  }

  if (failed) log(`[work-narrative] projection ${id} ${status}: ${lastError}`);
  else log(`[work-narrative] projection ${id} ok narratives=${counts.narrativeCount} events=${counts.eventCount} lagMs=${lagMs}`);

  return {
    ok: status === "ok",
    status,
    runId: id,
    trigger,
    startedAt,
    finishedAt,
    durationMs,
    lagMs,
    narrativeCount: counts.narrativeCount,
    eventCount: counts.eventCount,
    topicLinked: counts.topicLinked,
    errorCount: errors.length,
    errors,
    lastError,
    retryCount,
    consecutiveFailures,
    nextRetryAt,
    sync,
    run: finished?.run ?? null,
    state: finished?.state ?? null,
  };
}
