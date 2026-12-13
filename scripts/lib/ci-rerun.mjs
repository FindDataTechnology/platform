// ── ci-rerun: pure decision for snapshot CI flake guard ──────────────────────
//
// Pure function, no side effects, no process.exit, no I/O.
// Importable by tests and by tide-ci-reader without triggering any action.

const FAILURE_CONCLUSIONS = new Set(["failure", "timed_out", "action_required", "stale"]);

export function decideRerun({ runs, seen }) {
  /**
   * Decide which workflow runs should be rerun (failed jobs only, once per run).
   *
   * @param {Array<{name: string, status: string, conclusion: string|null, runId: string|null}>} runs
   *   Check-runs from GitHub API, each with an extracted workflow runId.
   * @param {Set<string>|Array<string>} seen
   *   State's `processed` set, containing `rerun:<runId>` markers for already-rerun runs.
   * @returns {{ rerun: string[], reason: string }}
   *   `rerun` = array of runIds to rerun (max once per runId).
   *   `reason` = human-readable reason for the decision.
   */
  const seenSet = seen instanceof Set ? seen : new Set(seen ?? []);

  // Filter: completed runs with a failure conclusion, not cancelled/skipped/success/neutral,
  // that have a runId, and that we haven't already rerun.
  const candidates = runs.filter((r) => {
    if (r.status !== "completed") return false;
    if (!r.conclusion) return false;
    if (!FAILURE_CONCLUSIONS.has(r.conclusion)) return false;
    if (!r.runId) return false;
    if (seenSet.has(`rerun:${r.runId}`)) return false;
    return true;
  });

  // One workflow run surfaces as several job-level check-runs; rerun per RUN.
  const rerunIds = [...new Set(candidates.map((r) => r.runId))];

  if (rerunIds.length === 0) {
    return { rerun: [], reason: "no-first-attempt-failures" };
  }

  return { rerun: rerunIds, reason: `first-attempt-failure: ${rerunIds.join(",")}` };
}

// Re-export for tests if needed
export { FAILURE_CONCLUSIONS };