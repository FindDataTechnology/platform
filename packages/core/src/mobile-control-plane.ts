// The phone's read-only control plane: Tide goals and the ability catalog.
//
// Why in the kernel (openspec: mobile-clients / S-mobile-control-plane): the
// mini program and the Expo app both need to answer the same three questions on
// a 390px screen — which Tide goals are running and how many rounds are left,
// and what abilities this instance actually holds. If each client normalizes
// `/api/goal/loops` and `/api/abilities` on its own, the two ends will disagree
// about "what is running" the first time a field moves.
//
// The rules that matter more than the field mapping:
//   • ABSENCE IS NOT ZERO. A goal whose `stats` block is missing gets
//     `rounds: null`, so the phone says "轮次未知" instead of "0/12". Same for
//     `openRound`. A fabricated `0` on a control surface reads as "nothing is
//     running" — the most expensive lie this screen can tell.
//   • `/api/goal/loops` answers 503 when the instance has no ledger database.
//     That is "unavailable", not "empty": `ControlPlaneUnavailableError`.
//   • A 404 means the face is not mounted on this instance at all.
//   • Phone screens are read-only here. There is no write path in this module
//     and none is wanted (mobile-clients design constraint).

import { http } from "./api/http";
import { readTimestamp } from "./mobile-time";

export const GOAL_LOOPS_ROUTE = "/api/goal/loops";
export const ABILITIES_ROUTE = "/api/abilities";

/** This instance has no ledger DB: the face answers 503, never a zeroed list. */
export class ControlPlaneUnavailableError extends Error {
  constructor(route: string) {
    super(`control-plane: ${route} is unavailable on this instance`);
    this.name = "ControlPlaneUnavailableError";
  }
}

/** This instance does not mount the face at all. */
export class ControlPlaneAbsentError extends Error {
  constructor(route: string) {
    super(`control-plane: ${route} is absent on this instance`);
    this.name = "ControlPlaneAbsentError";
  }
}

export function isControlPlaneUnavailable(err: unknown): boolean {
  return err instanceof ControlPlaneUnavailableError;
}

export function isControlPlaneAbsent(err: unknown): boolean {
  return err instanceof ControlPlaneAbsentError;
}

export interface GoalRounds {
  total: number;
  max: number;
  verified: number;
  open: number;
  remaining: number;
}

export interface GoalSummary {
  id: string;
  space: string | null;
  /** The server's own status word, lowercased; "" when it sent none. */
  status: string;
  title: string;
  objective: string | null;
  pauseReason: string | null;
  /** null when the payload carried no stats block — never zeros. */
  rounds: GoalRounds | null;
  openRound: { number: number; status: string } | null;
  updatedAt: string | null;
}

export interface AbilitySummary {
  id: string;
  name: string;
  description: string | null;
  domain: string | null;
  latestVersion: string | null;
  stableVersion: string | null;
  deprecated: boolean;
  updatedAt: string | null;
}

function readString(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v;
  }
  return null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asArray(data: unknown, key: string): unknown[] {
  if (Array.isArray(data)) return data;
  const inner = (data as Record<string, unknown> | null)?.[key];
  return Array.isArray(inner) ? inner : [];
}

/** `rounds` only from a real stats block; a missing block is null, not `0/0`. */
function roundsOf(raw: unknown): GoalRounds | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const total = readNumber(s.totalRounds);
  const max = readNumber(s.maxRounds);
  if (total === null || max === null) return null;
  return {
    total,
    max,
    verified: readNumber(s.verifiedRounds) ?? 0,
    open: readNumber(s.openRounds) ?? 0,
    remaining: readNumber(s.roundsRemaining) ?? Math.max(0, max - total),
  };
}

/**
 * Normalize `/api/goal/loops` into summaries: goals with an open round first
 * (that is what someone opens the phone to check), then newest first.
 */
export function normalizeGoalSummaries(data: unknown): GoalSummary[] {
  const rows: GoalSummary[] = [];
  for (const item of asArray(data, "goals")) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = readString(r.goalId, r.goal_id, r.id);
    if (!id) continue;
    const open = r.openRound ?? r.open_round;
    const openObj = open && typeof open === "object" ? (open as Record<string, unknown>) : null;
    const openNumber = openObj ? readNumber(openObj.roundNumber ?? openObj.round_number) : null;
    rows.push({
      id,
      space: readString(r.space),
      status: (readString(r.status) ?? "").toLowerCase(),
      title: readString(r.title, r.name) ?? id,
      objective: readString(r.objective),
      pauseReason: readString(r.pauseReason, r.pause_reason),
      rounds: roundsOf(r.stats),
      openRound: openNumber === null ? null : { number: openNumber, status: (readString(openObj?.status) ?? "").toLowerCase() },
      // epoch ms on /api/goal/loops, ISO on fixtures — both are the same moment.
      updatedAt: readTimestamp(r.updatedAt, r.updated_at, r.updated),
    });
  }
  const rank = (g: GoalSummary) => (g.openRound ? 0 : g.status === "paused" ? 1 : 2);
  const stamp = (g: GoalSummary) => g.updatedAt ?? "";
  return rows
    .map((g, i) => ({ g, i }))
    .sort((a, b) => {
      const ra = rank(a.g);
      const rb = rank(b.g);
      if (ra !== rb) return ra - rb;
      const sa = stamp(a.g);
      const sb = stamp(b.g);
      if (sa === sb) return a.i - b.i;
      if (!sa) return 1;
      if (!sb) return -1;
      return sb.localeCompare(sa);
    })
    .map((x) => x.g);
}

/** One-line round counter (`3/12`) or "" when the instance sent no stats. */
export function goalRoundsLabel(goal: GoalSummary): string {
  if (!goal.rounds) return "";
  return `${goal.rounds.total}/${goal.rounds.max}`;
}

/** Normalize `/api/abilities` (`ability-catalog/2`) into summaries. */
export function normalizeAbilities(data: unknown): AbilitySummary[] {
  const rows: AbilitySummary[] = [];
  for (const item of asArray(data, "abilities")) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = readString(r.id, r.abilityId, r.slug);
    if (!id) continue;
    rows.push({
      id,
      name: readString(r.name, r.title) ?? id,
      description: readString(r.description, r.summary),
      domain: readString(r.domain),
      latestVersion: readString(r.latestVersion, r.latest_version),
      stableVersion: readString(r.stableVersion, r.stable_version),
      deprecated: r.deprecated === true,
      updatedAt: readTimestamp(r.updatedAt, r.updated_at, r.updated),
    });
  }
  // Alphabetical by id: the catalog order is stable across refreshes, and a
  // phone list that reshuffles on every pull-to-refresh is worse than unsorted.
  return rows.sort((a, b) => a.id.localeCompare(b.id));
}

/** The version a phone should show: the stable channel, else the latest. */
export function abilityVersionLabel(ability: AbilitySummary): string {
  return ability.stableVersion ?? ability.latestVersion ?? "";
}

/** Group for the catalog screen; domains that are absent go under a null key last. */
export function groupAbilitiesByDomain(abilities: AbilitySummary[]): Array<{ domain: string | null; items: AbilitySummary[] }> {
  const map = new Map<string | null, AbilitySummary[]>();
  for (const a of abilities) {
    const key = a.domain ?? null;
    const list = map.get(key);
    if (list) list.push(a);
    else map.set(key, [a]);
  }
  const keys = [...map.keys()].sort((a, b) => {
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return a.localeCompare(b);
  });
  return keys.map((domain) => ({ domain, items: map.get(domain) ?? [] }));
}

async function readJson(route: string, query = ""): Promise<unknown> {
  const r = await http(`${route}${query}`);
  if (r.status === 404) throw new ControlPlaneAbsentError(route);
  if (r.status === 503) throw new ControlPlaneUnavailableError(route);
  if (!r.ok) throw new Error(`control-plane ${route} ${r.status}`);
  return r.json();
}

/** Read Tide goals. Throws `ControlPlaneUnavailableError` when the ledger is absent. */
export async function fetchGoalSummaries(options: { space?: string | null; status?: string | null } = {}): Promise<GoalSummary[]> {
  const params = new URLSearchParams();
  if (options.space) params.set("space", options.space);
  if (options.status) params.set("status", options.status);
  const query = params.toString() ? `?${params.toString()}` : "";
  return normalizeGoalSummaries(await readJson(GOAL_LOOPS_ROUTE, query));
}

/** Read the ability catalog. */
export async function fetchAbilities(): Promise<AbilitySummary[]> {
  return normalizeAbilities(await readJson(ABILITIES_ROUTE));
}
