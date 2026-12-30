// The phone's read-only fleet status: which machines are online, which went
// silent, and how long since the last heartbeat.
//
// Why in the kernel (openspec: mobile-clients / S-mobile-fleet-status): the
// mini program and the Expo app both show the same roster from
// `GET /api/machines`. If each client normalized it (or computed "silent" on
// its own) the two phones would disagree with each other and with desktop.
//
// Rules that matter:
//   • ABSENCE IS NOT ZERO. A machine that never reported a heartbeat is
//     `never_reported`, not "online 0 minutes ago" and not "offline".
//   • The silence threshold is the gateway's own DEFAULT_SILENCE_MS (30 min).
//     A2 asks that a node turns abnormal after the heartbeat exceeds the
//     threshold on refresh — so the status is RECOMPUTED from lastSeenAt and
//     `now` on the client, not copied from the server's last snapshot. The
//     parity gate compares this constant with the gateway's.
//   • Read-only. No write verb lives in this module.

import { http } from "./api/http";
import { ControlPlaneAbsentError, ControlPlaneUnavailableError } from "./mobile-control-plane";

export const MACHINES_ROUTE = "/api/machines";
/** Must equal gateway/fleet-machines-routes.js DEFAULT_SILENCE_MS. */
export const FLEET_SILENCE_MS = 30 * 60 * 1000;

export type FleetSilence = "online" | "silent" | "never_reported";

export interface FleetAlert {
  kind: string;
  [key: string]: unknown;
}

export interface FleetNode {
  deviceId: string;
  label: string;
  /** Epoch ms of the last heartbeat, or null when the node never reported. */
  lastSeenAt: number | null;
  /** What the server last said; null when it sent nothing recognizable. */
  reportedSilence: FleetSilence | null;
  alerts: FleetAlert[];
  divergenceStreak: number;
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

function asSilence(value: unknown): FleetSilence | null {
  return value === "online" || value === "silent" || value === "never_reported" ? value : null;
}

/** Normalize `GET /api/machines` (`{ machines: [...] }`) into node summaries. */
export function normalizeFleetNodes(data: unknown): FleetNode[] {
  const rows: FleetNode[] = [];
  for (const item of asArray(data, "machines")) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const deviceId = readString(r.deviceId, r.device_id, r.id);
    if (!deviceId) continue;
    const health = r.health && typeof r.health === "object" ? (r.health as Record<string, unknown>) : null;
    const rawAlerts = Array.isArray(health?.alerts) ? health.alerts : [];
    const alerts: FleetAlert[] = [];
    for (const a of rawAlerts) {
      if (!a || typeof a !== "object") continue;
      const kind = readString((a as Record<string, unknown>).kind);
      if (kind) alerts.push({ ...(a as Record<string, unknown>), kind });
    }
    rows.push({
      deviceId,
      label: readString(r.label, r.name) ?? deviceId,
      lastSeenAt: readNumber(r.lastSeenAt ?? r.last_seen_at ?? health?.lastSeenAt),
      reportedSilence: asSilence(health?.silence),
      alerts,
      divergenceStreak: readNumber(health?.divergenceStreak) ?? 0,
    });
  }
  return rows;
}

/**
 * Fresh silence status computed from lastSeenAt against `now`. A long-open
 * screen that refreshes flips a node to `silent` once the threshold passes,
 * even if the server payload still said `online`.
 */
export function fleetNodeStatus(
  node: Pick<FleetNode, "lastSeenAt">,
  { now = Date.now(), silenceMs = FLEET_SILENCE_MS }: { now?: number; silenceMs?: number } = {},
): FleetSilence {
  if (node.lastSeenAt == null) return "never_reported";
  return now - node.lastSeenAt > silenceMs ? "silent" : "online";
}

/** Whole minutes since the last heartbeat; null when never reported. */
export function fleetMinutesSinceHeartbeat(node: Pick<FleetNode, "lastSeenAt">, now: number = Date.now()): number | null {
  if (node.lastSeenAt == null) return null;
  return Math.max(0, Math.floor((now - node.lastSeenAt) / 60000));
}

/** Abnormal = fresh status is not online, or the server reported any alert. */
export function fleetNodeHasAlert(
  node: Pick<FleetNode, "lastSeenAt" | "alerts">,
  options: { now?: number; silenceMs?: number } = {},
): boolean {
  return node.alerts.length > 0 || fleetNodeStatus(node, options) !== "online";
}

/**
 * Display order: abnormal nodes first (alerts or non-online), then newest
 * heartbeat first; never-reported sinks to the end of its group.
 */
export function sortFleetNodes(
  nodes: FleetNode[],
  options: { now?: number; silenceMs?: number } = {},
): FleetNode[] {
  const rank = (n: FleetNode) => (fleetNodeHasAlert(n, options) ? 0 : 1);
  return nodes
    .map((n, i) => ({ n, i }))
    .sort((a, b) => {
      const ra = rank(a.n);
      const rb = rank(b.n);
      if (ra !== rb) return ra - rb;
      const la = a.n.lastSeenAt;
      const lb = b.n.lastSeenAt;
      if (la == null && lb == null) return a.i - b.i;
      if (la == null) return 1;
      if (lb == null) return -1;
      if (la === lb) return a.i - b.i;
      return lb - la;
    })
    .map((x) => x.n);
}

/**
 * Read the fleet roster. 404 ⇒ this instance has no machines surface; 503 ⇒
 * the roster store is unavailable (same vocabulary as the control plane).
 */
export async function fetchFleetNodes(): Promise<FleetNode[]> {
  const r = await http(MACHINES_ROUTE);
  if (r.status === 404) throw new ControlPlaneAbsentError(MACHINES_ROUTE);
  if (r.status === 503) throw new ControlPlaneUnavailableError(MACHINES_ROUTE);
  if (!r.ok) throw new Error(`fleet ${MACHINES_ROUTE} ${r.status}`);
  return normalizeFleetNodes(await r.json());
}
