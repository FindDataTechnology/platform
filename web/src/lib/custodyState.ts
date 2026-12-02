// Backup readout state for the Settings → Storage section
// (openspec: customer-data-custody 5.3).
//
// The storage summary exposes a single "usable" boolean, but the copy differs
// for three conditions a user must be able to tell apart: no backup at all, a
// drill that ran and failed, and a target that cannot be reached. This module is
// pure so the mapping is unit-tested without rendering.

export interface BackupRun {
  status: string; // running | ready | failed
  usable: boolean;
  error: string | null;
  startedAt: string;
  lastDrill?: { at: string; ok: boolean; detail: string | null } | null;
}

export interface BackupView {
  configured: boolean;
  enabled: boolean;
  lastRun: BackupRun | null;
}

export type BackupState =
  | "unreachable"
  | "none"
  | "in-progress"
  | "backup-failed"
  | "drill-failed"
  | "unverified"
  | "usable";

// A failed run whose error names the target/socket is "target unreachable",
// not a generic backup failure. "not configured" is the same user action:
// fix the endpoint/bucket/credentials.
const TARGET_ERROR =
  /not configured|upload failed|RustFS|unreachable|ECONN|ETIMEDOUT|ENOTFOUND|socket|timeout/i;

export function targetError(error: string | null | undefined): boolean {
  return typeof error === "string" && TARGET_ERROR.test(error);
}

export interface PolicyDraft {
  windowDays: string;
  keepLast: string;
}

export type PolicyParse =
  | { ok: true; windowDays: number; keepLast: number }
  | { ok: false; error: "windowDays" | "keepLast" };

// 0 = keep forever. Empty keepLast means "no floor". Rejects negative and
// fractional values rather than silently coercing them via Number() — a typo
// in a deletion policy should not become a different policy.
export function parsePolicyInput(draft: PolicyDraft): PolicyParse {
  const days = draft.windowDays.trim();
  const keep = draft.keepLast.trim();
  if (!/^\d+$/.test(days)) return { ok: false, error: "windowDays" };
  if (keep !== "" && !/^\d+$/.test(keep)) return { ok: false, error: "keepLast" };
  return { ok: true, windowDays: Number(days), keepLast: keep === "" ? 0 : Number(keep) };
}

export function deriveBackupState(backup: BackupView): BackupState {
  // No target configured is the blocker even before the first run.
  if (!backup.configured) return "unreachable";
  const run = backup.lastRun;
  if (!run) return "none";
  if (run.status === "running") return "in-progress";
  if (run.status === "failed") return targetError(run.error) ? "unreachable" : "backup-failed";
  if (run.usable) return "usable";
  // ready but not usable: a failed drill is actionable; an absent drill is "待验证".
  if (run.lastDrill && !run.lastDrill.ok) return "drill-failed";
  return "unverified";
}
