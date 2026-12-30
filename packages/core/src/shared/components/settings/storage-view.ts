// Storage section view models (facetize-settings-surface 2.1).
//
// The section used to compute its usage rows, its "is this policy row dirty"
// flags and its backup-state copy key inline in JSX. Those are the only parts
// of the migration whose *answers* (not just appearance) can regress, so they
// live here as pure functions and are pinned by node --test
// (scripts/test-layout-registry-agreement.mjs, "settings view models" block).
//
// Nothing in this file imports React or the kit: the section maps these shapes
// onto KPIRow / DashboardGrid props at the call site.

import type { BackupState } from "../../lib/custodyState";

/* ── usage readout ─────────────────────────────────────────────────────── */

export interface KindUsage {
  sessions: number;
  bytes: number;
}

/** Shape of `GET /api/storage/summary`'s `usage` (the fields this section reads). */
export interface StorageUsage {
  chat: KindUsage;
  cron: KindUsage;
  bot: KindUsage;
  transcripts: { bytes: number; files: number };
  resources: { bytes: number; files: number };
}

export type UsageKey = "chat" | "cron" | "bot" | "transcripts" | "resources";

export interface UsageEntry {
  key: UsageKey;
  /** Sessions for conversation kinds, files for the blob kinds. */
  count: number;
  /** Which noun `count` speaks: the section resolves it to a locale string. */
  unit: "sessions" | "files";
  bytes: number;
}

/** Session kinds first (chat, cron, bot), then the two blob kinds — the order
 *  the v1 list rendered, which is also the order the KPI cards keep. */
const USAGE_ORDER: readonly UsageKey[] = ["chat", "cron", "bot", "transcripts", "resources"];

export function usageEntries(usage: StorageUsage): UsageEntry[] {
  return USAGE_ORDER.map((key) => {
    if (key === "transcripts" || key === "resources") {
      return { key, count: usage[key].files, unit: "files", bytes: usage[key].bytes };
    }
    return { key, count: usage[key].sessions, unit: "sessions", bytes: usage[key].bytes };
  });
}

/* ── retention policy editor ───────────────────────────────────────────── */

export interface RetentionPolicy {
  windowDays: number;
  keepLast: number;
}

export interface PolicyDraftLike {
  windowDays: string;
  keepLast: string;
}

export interface PolicyRow {
  kind: string;
  /** What the inputs show: the local draft, else the stored value. */
  draft: PolicyDraftLike;
  current: RetentionPolicy;
  /** Draft differs from stored — the save button is enabled only when true. */
  dirty: boolean;
}

/** Kinds the editor falls back to before (or without) `GET /api/custody/retention`. */
export const DEFAULT_POLICY_KINDS: readonly string[] = ["cron", "bot", "chat"];

/**
 * One row per kind. A kind the response omits reads as 0/0 — the same default
 * the v1 component used, kept here so the rule is visible and testable rather
 * than buried in a `??` chain.
 */
export function policyRows(
  kinds: readonly string[] | null | undefined,
  policy: Record<string, RetentionPolicy> | null | undefined,
  draft: Record<string, PolicyDraftLike> | null | undefined,
): PolicyRow[] {
  const list = kinds && kinds.length > 0 ? kinds : DEFAULT_POLICY_KINDS;
  return list.map((kind) => {
    const current = policy?.[kind] ?? { windowDays: 0, keepLast: 0 };
    const row = draft?.[kind] ?? {
      windowDays: String(current.windowDays),
      keepLast: String(current.keepLast),
    };
    const dirty =
      row.windowDays !== String(current.windowDays) || row.keepLast !== String(current.keepLast);
    return { kind, draft: row, current, dirty };
  });
}

/** Seeds the editor from the server's answer; a kind absent from `policy`
 *  becomes "0"/"0" so the inputs are never blank. */
export function draftsFromPolicy(
  policy: Record<string, RetentionPolicy> | null | undefined,
): Record<string, PolicyDraftLike> {
  const out: Record<string, PolicyDraftLike> = {};
  for (const [kind, value] of Object.entries(policy ?? {})) {
    out[kind] = { windowDays: String(value.windowDays), keepLast: String(value.keepLast) };
  }
  return out;
}

/* ── backup state copy ─────────────────────────────────────────────────── */

/** BackupState → the key under `settings.storage.backup.states.<key>`. */
export const BACKUP_STATE_KEY: Record<BackupState, string> = {
  none: "none",
  unreachable: "unreachable",
  "drill-failed": "drillFailed",
  unverified: "unverified",
  usable: "usable",
  "backup-failed": "backupFailed",
  "in-progress": "inProgress",
};

export function backupStateKey(state: BackupState): string {
  return BACKUP_STATE_KEY[state];
}

/* ── restore list ──────────────────────────────────────────────────────── */

export interface BackupRowLike {
  id: string;
  status: string;
}

/** Only a `ready` backup can be restored; everything else is still running or failed. */
export function restoreCandidates<T extends BackupRowLike>(backups: readonly T[]): T[] {
  return backups.filter((backup) => backup.status === "ready");
}
