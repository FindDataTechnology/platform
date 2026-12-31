// Workbench home pure projections (redesign-tide-workbench D4).
//
// The /workbench page is assembled from existing read surfaces; this module
// owns the small, testable derivations (what counts as waiting / active /
// blocked, what "recent" means) so the page itself stays a rendering layer and
// no source is ever summed into a single fake total.

import type { InboxItem, InboxLane, InboxPayload } from "@platform/core";
import type { CronJob } from "@platform/core";
import type { SessionMeta } from "@platform/core";
import type { Resource } from "@platform/core";
import { columnOf } from "./flow-board";
import type { FlowCard } from "./types";

export type SourceStatus = "loading" | "ready" | "empty" | "error" | "disabled";

export interface SourceState<T> {
  status: SourceStatus;
  data: T | null;
  error: string | null;
  /** When the underlying read was sampled (ms epoch), null when unknown. */
  asOf: number | null;
}

export function idleSource<T>(): SourceState<T> {
  return { status: "loading", data: null, error: null, asOf: null };
}

/** HH:MM in the user's locale for the "截至 HH:MM" stamp. */
export function asOfLabel(ts: number | null | undefined, locale?: string): string | null {
  if (!ts || !Number.isFinite(ts)) return null;
  try {
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date(ts));
  } catch {
    return null;
  }
}

/** "等我处理": the waiting bucket, highest priority first, capped. */
export function topWaiting(payload: InboxPayload | null, limit = 5): InboxItem[] {
  if (!payload) return [];
  return payload.lanes
    .flatMap((lane) => lane.items.filter((item) => item.bucket === "waiting"))
    .slice(0, limit);
}

/** Total waiting across every lane (0 when unloaded). */
export function waitingCount(payload: InboxPayload | null): number {
  if (!payload) return 0;
  return payload.lanes.reduce((n, lane) => n + lane.items.filter((i) => i.bucket === "waiting").length, 0);
}

/** Total inflight across every lane. */
export function inflightCount(payload: InboxPayload | null): number {
  if (!payload) return 0;
  return payload.lanes.reduce((n, lane) => n + lane.items.filter((i) => i.bucket === "inflight").length, 0);
}

/** Failed inbox lanes — a failed read is NEVER shown as "nothing here". */
export function failedInboxLanes(payload: InboxPayload | null): InboxLane[] {
  if (!payload) return [];
  return payload.lanes.filter((lane) => lane.status === "error");
}

export interface FlowSummary {
  active: number;
  blocked: number;
}

/** A card counts as active until it is signed done; blocked = failed column or
 *  an explicit dependency blocker. Counts are per-source, never summed. */
export function summarizeFlows(cards: FlowCard[] | null | undefined): FlowSummary {
  const list = Array.isArray(cards) ? cards : [];
  let active = 0;
  let blocked = 0;
  for (const card of list) {
    const column = columnOf(card);
    if (column === "failed" || (card.blockedBy?.length ?? 0) > 0) blocked += 1;
    if (column !== "done" && column !== "failed") active += 1;
  }
  return { active, blocked };
}

export interface MachineLike {
  deviceId: string;
  label?: string | null;
  health?: { silence?: string | null; alerts?: unknown[] } | null;
  lastSeenAt?: number | null;
}

export interface MachineSummary {
  total: number;
  online: number;
  offline: MachineLike[];
}

export function summarizeMachines(machines: MachineLike[] | null | undefined): MachineSummary {
  const list = Array.isArray(machines) ? machines : [];
  const offline = list.filter((m) => m.health?.silence !== "online");
  return { total: list.length, online: list.length - offline.length, offline };
}

export interface CronSummary {
  total: number;
  running: number;
  failed: CronJob[];
}

/** Automation summary from the WS projection. `loaded=false` means the snapshot
 *  has not arrived — callers render "not loaded", not a fake zero. */
export function summarizeCron(
  jobs: CronJob[] | null | undefined,
  loaded: boolean,
): CronSummary & { loaded: boolean } {
  const list = Array.isArray(jobs) ? jobs : [];
  const running = list.filter((j) => j.state === "running" || j.state === "queued").length;
  const failed = list.filter((j) => j.state === "failed" || j.state === "interrupted");
  return { loaded, total: list.length, running, failed };
}

export interface FleetLike {
  id: string;
  name?: string | null;
  state?: string | null;
}

export function activeFleets(fleets: FleetLike[] | null | undefined): number {
  if (!Array.isArray(fleets)) return 0;
  return fleets.filter((f) => f.state !== "archived" && f.state !== "paused").length;
}

/** Recent sessions: current pinned first, then most recently updated. */
export function recentSessions(sessions: SessionMeta[] | null | undefined, limit = 5): SessionMeta[] {
  if (!Array.isArray(sessions)) return [];
  return [...sessions]
    .sort((a, b) => {
      const ap = (a as SessionMeta & { pinned?: boolean }).pinned ? 1 : 0;
      const bp = (b as SessionMeta & { pinned?: boolean }).pinned ? 1 : 0;
      if (ap !== bp) return bp - ap;
      return String((b as SessionMeta & { updatedAt?: string }).updatedAt ?? "").localeCompare(
        String((a as SessionMeta & { updatedAt?: string }).updatedAt ?? ""),
      );
    })
    .slice(0, limit);
}

export function recentResources(resources: Resource[] | null | undefined, limit = 5): Resource[] {
  if (!Array.isArray(resources)) return [];
  return [...resources]
    .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))
    .slice(0, limit);
}

/** Payload for one project's overview tile. */
export interface ProjectOverviewLike {
  sessions?: { ok?: boolean; value?: number };
  tasks?: { ok?: boolean; value?: number };
  collections?: { ok?: boolean; value?: number };
  cards?: { ok?: boolean; value?: number };
  pendingSignOff?: { ok?: boolean; value?: number };
}

export function projectOverviewCounts(overview: ProjectOverviewLike | null | undefined): {
  sessions: number | null;
  tasks: number | null;
  pending: number | null;
} {
  const pick = (x?: { ok?: boolean; value?: number }) =>
    x && x.ok !== false && typeof x.value === "number" ? x.value : null;
  return {
    sessions: pick(overview?.sessions),
    tasks: pick(overview?.tasks),
    pending: pick(overview?.pendingSignOff),
  };
}
