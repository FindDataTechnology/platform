// ── Candidate evaluation status, ONE derivation ────────────────────────────
//
// The owner inbox (server) and the tuning page (web) must tell the same story
// about the same row. An evaluation that can never run is not "queued": it
// needs the owner to supply evidence. Two surfaces saying different things
// about one candidate is the bug this module prevents.
//
// Pure and dependency-free so both the Node server and the Vite bundle can
// import it without dragging DOM/transport code along.

export interface EvalReportLike {
  passed?: boolean;
  reason?: string;
  error?: string;
}

/**
 * The row's evaluation state as the owner should read it:
 *   unevaluated — never ran, no reason to say it can't
 *   unevaluable — cannot run (missing scenario/evidence); needs the owner
 *   failed      — ran and did not pass
 *   passed/promoted/rejected — decided states
 */
export type EvalDisplayStatus = "unevaluated" | "unevaluable" | "failed" | "passed" | "promoted" | "rejected";

/**
 * An evaluation that cannot run has a reason saying so. Only that shape is
 * marked unevaluable — a candidate never evaluated for an unknown reason stays
 * honestly "unevaluated", not "impossible".
 */
export function unevaluableReasonOf(
  evalReport: EvalReportLike | null | undefined,
  unevaluated: boolean,
): string | null {
  const reason = evalReport?.reason ?? evalReport?.error ?? null;
  return unevaluated && /scenario prompt is required/i.test(String(reason ?? "")) ? reason : null;
}

/** True when the evaluation has not produced a verdict (never ran, or errored). */
export function isUnevaluated(evalReport: EvalReportLike | null | undefined): boolean {
  return !evalReport || evalReport.error != null;
}

export function evalDisplayStatusOf(candidate: {
  status: string;
  evalReport?: EvalReportLike | null;
}): EvalDisplayStatus {
  if (candidate.status === "promoted") return "promoted";
  if (candidate.status === "rejected") return "rejected";
  if (candidate.status === "evaluated") return "passed";
  if (candidate.evalReport?.passed === true) return "passed";
  // status "candidate": the raw never-decided state. Split it honestly.
  const unevaluated = isUnevaluated(candidate.evalReport);
  if (unevaluableReasonOf(candidate.evalReport, unevaluated)) return "unevaluable";
  if (unevaluated) return "unevaluated";
  return "failed";
}
