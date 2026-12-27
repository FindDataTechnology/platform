// Team duty cadence readout shape (us-yz-fleet-cadence-visible).
// Both GET /api/fleets and GET /api/fleets/overview carry one `cadence` fold
// per team (lib/fleet-cadence-view.js): next trigger time, latest round
// outcome, and the consecutive-failure mark with its latest reason.

export interface FleetCadenceRound {
  outcome: "success" | "failed" | "running" | "interrupted" | "skipped" | string | null;
  status: string | null;
  at: number | null;
  startedAt: number | null;
  endedAt: number | null;
  memberId: string | null;
  memberTitle: string | null;
  errorKind: string | null;
  error: string | null;
}

export interface FleetCadenceView {
  nextTriggerAt: string | null;
  nextTriggerAtMs: number | null;
  nextTriggerMemberId?: string | null;
  nextTriggerMemberTitle?: string | null;
  lastRound: FleetCadenceRound | null;
  failureStreak: number;
  failing: boolean;
  failingThreshold?: number;
  failingSince?: number | null;
  failingMemberId?: string | null;
  failingMemberTitle?: string | null;
  lastFailureAt?: number | null;
  lastFailureKind?: string | null;
  lastFailureReason: string | null;
  lastFailureError?: string | null;
}

/** Outcome key for i18n (`fleets.cadenceView.outcome.<key>`); "none" = never ran. */
export function cadenceOutcomeKey(cadence: FleetCadenceView | null | undefined): string {
  const outcome = cadence?.lastRound?.outcome;
  return outcome === "success" ||
    outcome === "failed" ||
    outcome === "running" ||
    outcome === "interrupted" ||
    outcome === "skipped"
    ? outcome
    : "none";
}

/** Latest failure reason to show next to a red team row, or null when none. */
export function cadenceFailReason(cadence: FleetCadenceView | null | undefined): string | null {
  return cadence?.lastFailureReason ?? cadence?.lastFailureError ?? null;
}

/** Formatted next-trigger time, or null when the team has no upcoming trigger. */
export function formatCadenceTrigger(
  cadence: FleetCadenceView | null | undefined,
  locale?: string,
): string | null {
  if (!cadence?.nextTriggerAt) return null;
  const ms =
    typeof cadence.nextTriggerAtMs === "number"
      ? cadence.nextTriggerAtMs
      : Date.parse(cadence.nextTriggerAt);
  if (!Number.isFinite(ms)) return null;
  try {
    return new Date(ms).toLocaleString(locale || undefined, {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return new Date(ms).toLocaleString();
  }
}