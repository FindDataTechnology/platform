// ── ci-rerun: pure decision for snapshot CI flake guard ──────────────────────
//
// Pure function, no side effects, no process.exit, no I/O.
// Importable by tests and by tide-ci-reader without triggering any action.

// The decision rule is the SPEC's exclusion list, not an allowlist of failure
// conclusions: "conclusion 不属于 success/skipped/neutral/cancelled". That is
// exactly how tide-ci-reader computes its `failed` set, so every run the
// reader would call red is also eligible for the one-shot rerun guard — a
// future/unknown failure conclusion (e.g. `startup_failure`) cannot slip past
// the guard and be judged red on its first attempt.
const NON_FAILURE_CONCLUSIONS = new Set(["success", "skipped", "neutral", "cancelled"]);

// Which trigger events judge a SNAPSHOT. A commit carries check-runs from every
// workflow that touched it — including nightly crons (app-build's iOS lane).
// A nightly red says nothing about the snapshot's code and must not freeze the
// ci-wait queue (measured 2026-12-14: 52 cards frozen all evening while the
// push-triggered suite was green). Unknown event => INCLUDE (fail-closed: a
// judge must never silently narrow).
const SNAPSHOT_EVENTS = new Set(["push", "workflow_dispatch"]);

/** Pure: check-runs (+ resolved `event` per run, null = unknown) → the judged subset. */
export function filterSnapshotRuns(runs = []) {
  return runs.filter((r) => r?.event == null || SNAPSHOT_EVENTS.has(r.event));
}

// Aggregate-gate job names (measured 2026-12-16: platform's e2e aggregator is
// `e2e (all shards — flake budget + lane coverage)`). `--failed` on such a job
// re-runs ONLY the aggregator, which reads the same shard artifacts it just
// judged — input unchanged, verdict necessarily identical. The one-shot rerun
// budget is spent for nothing and the flake is judged a regression.
const AGGREGATE_JOB_HINTS = ["all shards", "aggregator", "汇总"];

function isAggregateJob(name) {
  const n = String(name ?? "").toLowerCase();
  return AGGREGATE_JOB_HINTS.some((hint) => n.includes(hint));
}

export function decideRerun({ runs, seen }) {
  /**
   * Decide which workflow runs should be rerun (failed jobs only, once per run).
   *
   * @param {Array<{name: string, status: string, conclusion: string|null, runId: string|null}>} runs
   *   Check-runs from GitHub API, each with an extracted workflow runId.
   * @param {Set<string>|Array<string>} seen
   *   State's `processed` set, containing `rerun:<runId>` markers for already-rerun runs.
   * @returns {{ rerun: string[], reason: string, full?: string[] }}
   *   `rerun` = array of runIds to rerun (max once per runId).
   *   `full` = subset of `rerun` that needs a FULL rerun (no `--failed`):
   *   every failing check-run in that run is an aggregate job while successes
   *   dominate. Present only when non-empty (shape stays {rerun, reason} else).
   *   `reason` = human-readable reason for the decision.
   */
  const seenSet = seen instanceof Set ? seen : new Set(seen ?? []);

  // Filter: completed runs with a failure conclusion, not cancelled/skipped/success/neutral,
  // that have a runId, and that we haven't already rerun.
  const candidates = runs.filter((r) => {
    if (r.status !== "completed") return false;
    if (!r.conclusion) return false;
    if (NON_FAILURE_CONCLUSIONS.has(r.conclusion)) return false;
    if (!r.runId) return false;
    if (seenSet.has(`rerun:${r.runId}`)) return false;
    return true;
  });

  // One workflow run surfaces as several job-level check-runs; rerun per RUN.
  const rerunIds = [...new Set(candidates.map((r) => r.runId))];

  if (rerunIds.length === 0) {
    return { rerun: [], reason: "no-first-attempt-failures" };
  }

  // Per-run aggregate-gate shape (see AGGREGATE_JOB_HINTS). Judged over ALL
  // completed job rows of the run, not just the failures: success rows must
  // dominate the failing surface, else the run is a genuine multi-job failure
  // and `--failed` (generic rerun of just those) is the right economy.
  const full = rerunIds.filter((runId) => {
    const rows = runs.filter((r) => r.runId === runId && r.status === "completed" && r.conclusion);
    const failing = rows.filter((r) => !NON_FAILURE_CONCLUSIONS.has(r.conclusion));
    const succeeding = rows.filter((r) => NON_FAILURE_CONCLUSIONS.has(r.conclusion));
    return failing.length > 0
      && failing.every((r) => isAggregateJob(r.name))
      && succeeding.length >= failing.length;
  });

  if (full.length === rerunIds.length) {
    return { rerun: rerunIds, reason: `rerun_full_aggregator: ${full.join(",")}`, full };
  }
  const reason = full.length > 0
    ? `first-attempt-failure: ${rerunIds.join(",")}; rerun_full_aggregator: ${full.join(",")}`
    : `first-attempt-failure: ${rerunIds.join(",")}`;
  return full.length > 0 ? { rerun: rerunIds, reason, full } : { rerun: rerunIds, reason };
}

/** Pure: decideRerun result + one runId → the exact gh argv for that rerun. */
export function rerunArgsFor(decision, runId, repoSlug) {
  const full = decision?.full?.includes(String(runId));
  return ["run", "rerun", runId, ...(full ? [] : ["--failed"]), "-R", repoSlug];
}

// Re-export for tests if needed
export { NON_FAILURE_CONCLUSIONS };