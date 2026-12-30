// Mandate section view models (facetize-settings-surface 4.1).
//
// The authority matrix's editing rules — what an unconfigured domain starts as,
// how a date input maps to the epoch the server stores, when a ledger row is
// still reversible — are the parts a migration can silently change. Pure so
// node --test pins them (scripts/test-layout-registry-agreement.mjs, "settings
// view models").

export type Mode = "advise" | "draft" | "act-notify" | "act-silent";
export type Level = "public" | "internal" | "confidential" | "hr" | "finance";

export interface DomainBlock {
  mode: Mode;
  limits: { amount: number | null; count: number | null };
  expiresAt: number | null;
  revokeWindowMinutes: number | null;
  readScope: Level[];
  discloseScope: Level[];
}

export interface MandateLike {
  version: number;
  domains: Record<string, DomainBlock>;
}

export interface LedgerRowLike {
  proposal_id: string;
  action_id: string;
  mandate_domain: string | null;
  mandate_mode: string | null;
  disclose_level: string | null;
  reversible_until: number | null;
  revoked_at: string | null;
  created_at: string;
}

export const DOMAINS = ["ops", "external-comms", "advancement", "research"] as const;
export const MODES: Mode[] = ["advise", "draft", "act-notify", "act-silent"];
export const LEVELS: Level[] = ["public", "internal", "confidential", "hr", "finance"];

/** An unconfigured domain is advise-only: nothing pre-checked, no quota, no
 *  expiry, no revoke window (add-personal-mandate's non-bypassable rule). */
export const EMPTY_BLOCK: DomainBlock = {
  mode: "advise",
  limits: { amount: null, count: null },
  expiresAt: null,
  revokeWindowMinutes: null,
  readScope: [],
  discloseScope: [],
};

export const MODE_KEY: Record<Mode, string> = {
  advise: "modeAdvise",
  draft: "modeDraft",
  "act-notify": "modeNotify",
  "act-silent": "modeSilent",
};

/** One domain's block, defaults filled in — a stored block may omit `limits`. */
export function domainBlock(
  mandate: { domains: Record<string, Partial<DomainBlock>> } | null | undefined,
  domain: string,
): DomainBlock {
  const stored = mandate?.domains?.[domain];
  return {
    ...EMPTY_BLOCK,
    ...stored,
    limits: { ...EMPTY_BLOCK.limits, ...(stored?.limits ?? {}) },
  };
}

/** The date input speaks local days; the policy stores the day's last instant. */
export function dayToEpoch(value: string): number | null {
  if (!value) return null;
  const ms = Date.parse(`${value}T23:59:59`);
  return Number.isFinite(ms) ? ms : null;
}

export function epochToDay(value: number | null): string {
  if (!value) return "";
  const d = new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Add the level when absent, drop it when present (read and disclose each own
 *  their own list — being able to read is not being able to say). */
export function toggleLevel(levels: readonly Level[], level: Level): Level[] {
  return levels.includes(level) ? levels.filter((entry) => entry !== level) : [...levels, level];
}

export type LedgerWindow = "revoked" | "reversible" | "irreversible";

/** Revoked wins over the window; the window is open only while `now` is before
 *  `reversible_until`. `now` is injectable so the rule is testable. */
export function ledgerWindow(
  row: Pick<LedgerRowLike, "revoked_at" | "reversible_until">,
  now: number = Date.now(),
): LedgerWindow {
  if (row.revoked_at) return "revoked";
  if (row.reversible_until !== null && row.reversible_until > now) return "reversible";
  return "irreversible";
}

/** Number inputs: "" clears to null; anything else coerces to a non-negative int. */
export function parseLimitInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  return Math.max(0, Number(trimmed) || 0);
}
