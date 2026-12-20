// ── Fleet memory coordinate probe (align-fleet-member-memory-coordinate) ────
//
// A fleet member's memory MCP mount writes under `d/<entry.packId>/<agentId>`
// (yongyi-client's memoryNamespaceFor), while the fleet digest reads the
// member's own segment under `d/<fleetId>/<memberId>` (memberTokenFor with
// packId=fleetId). The two roots are only the same coordinate if packId ===
// fleetId and agentId === memberId; otherwise a page written through the mount
// is invisible to the digest.
//
// This module is the machine-checkable invariant. It is deliberately pure over
// injected IO so the four states can be exercised without a live memory
// service; the CLI (scripts/probe-fleet-memory-coordinate.mjs) supplies the
// HTTP implementation and the real coordinates.
//
// States (the change's four-state contract):
//   0 consistent   — mount coordinate === digest coordinate and the write reads back
//   1 inconsistent — coordinates differ, or the write is not visible (both named)
//   2 indeterminate — mount unresolved / token missing / memory unreachable
//   3 not applicable — no fleet member to probe

export const FLEET_MEMORY_PROBE = Object.freeze({
  CONSISTENT: 0,
  INCONSISTENT: 1,
  INDETERMINATE: 2,
  NOT_APPLICABLE: 3,
});

const STATE_NAMES = ["consistent", "inconsistent", "indeterminate", "not-applicable"];

function stateName(state) {
  return STATE_NAMES[state] ?? "unknown";
}

/** `d/<packId>/<project>` → the fd-memory rootKey + project pair it resolves to. */
export function coordinateOf(packId, project) {
  if (!packId || !project) return null;
  return { root: `d-${packId}`, project: String(project) };
}

export function coordinateKey(coord) {
  return coord ? `${coord.root}/${coord.project}` : null;
}

/** The member's memory mount coordinate: d/<entry.packId>/<entry.agentId>. */
export function mountCoordinate(entry) {
  if (!entry?.packId || !entry?.agentId) return null;
  return coordinateOf(entry.packId, entry.agentId);
}

/** The fleet digest's own-segment coordinate: d/<fleetId>/<memberId>. */
export function digestCoordinate(fleetId, memberId) {
  if (!fleetId || !memberId) return null;
  return coordinateOf(fleetId, memberId);
}

/**
 * Resolve a fleet member's memory-mount coordinate from its row plus the
 * catalog. A pack-declared member carries pack_id + target_id directly; an a2a
 * member's target_id is the catalog id, whose `/packs/<packId>/<agentId>` path
 * is the deployment coordinate the runner mounts.
 *
 * @param {{member?: object|null, agents?: object[]}} input
 * @returns {{packId: string, agentId: string}|null}
 */
export function memberMountFrom({ member, agents = [] } = {}) {
  if (!member) return null;
  if (member.packId && member.targetId) return { packId: member.packId, agentId: member.targetId };
  if (member.targetKind === "a2a") {
    const entry = (agents ?? []).find((a) => a?.id === member.targetId);
    const rawPath = typeof entry?.path === "string" && entry.path.trim()
      ? entry.path
      : (String(entry?.url ?? "").match(/\/agent(\/[^?#]*)\/?$/) ?? [])[1];
    const segs = String(rawPath ?? "").split("/").filter(Boolean);
    // `/packs/<packId>/<agentId>` — a deployed instance may append a cell
    // suffix (`/packs/<pack>/<agent>/<suffix>`); the memory project is the
    // registry metadata.agentId, i.e. the first segment after the pack.
    if (segs[0] === "packs" && segs.length >= 3) return { packId: segs[1], agentId: segs[2] };
  }
  return null;
}

/**
 * Run the write→read consistency check.
 *
 * @param {{fleetId?: string, memberId?: string, mount?: {packId: string, agentId: string}|null,
 *          io: {writePage(coord: object, marker: string): Promise<unknown>,
 *               readDigest(coord: object, marker: string): Promise<string>},
 *          marker?: string, now?: () => number}} input
 * @returns {Promise<{state: number, stateName: string, fleetId: string|null,
 *          memberId: string|null, mount: object|null, digest: object|null,
 *          visible?: boolean, marker?: string, reason?: string}>}
 */
export async function probeFleetMemoryCoordinate({ fleetId, memberId, mount, io, marker, now = Date.now } = {}) {
  const digest = digestCoordinate(fleetId, memberId);
  if (!digest) {
    return { state: FLEET_MEMORY_PROBE.NOT_APPLICABLE, stateName: stateName(FLEET_MEMORY_PROBE.NOT_APPLICABLE),
      fleetId: fleetId ?? null, memberId: memberId ?? null, mount: null, digest: null,
      reason: "no fleet member to probe" };
  }
  const mounted = mountCoordinate(mount);
  if (!mounted) {
    return { state: FLEET_MEMORY_PROBE.INDETERMINATE, stateName: stateName(FLEET_MEMORY_PROBE.INDETERMINATE),
      fleetId, memberId, mount: null, digest,
      reason: "member mount coordinate unresolved (no entry packId/agentId or member token)" };
  }
  const markerValue = marker ?? `fleet-memory-coordinate-probe-${now()}-${Math.random().toString(36).slice(2, 10)}`;
  const base = { fleetId, memberId, mount: mounted, digest, marker: markerValue };

  let written;
  try {
    written = await io.writePage(mounted, markerValue);
  } catch (err) {
    return { ...base, state: FLEET_MEMORY_PROBE.INDETERMINATE, stateName: stateName(FLEET_MEMORY_PROBE.INDETERMINATE),
      reason: `write failed: ${err?.message || err}` };
  }

  let block;
  try {
    block = await io.readDigest(digest, markerValue);
  } catch (err) {
    try { await io.cleanup?.(mounted, markerValue, written); } catch { /* cleanup is never load-bearing */ }
    return { ...base, state: FLEET_MEMORY_PROBE.INDETERMINATE, stateName: stateName(FLEET_MEMORY_PROBE.INDETERMINATE),
      reason: `digest read failed: ${err?.message || err}` };
  }
  try { await io.cleanup?.(mounted, markerValue, written); } catch { /* cleanup is never load-bearing */ }

  const visible = String(block ?? "").includes(markerValue);
  const same = coordinateKey(mounted) === coordinateKey(digest);
  if (same && visible) {
    return { ...base, state: FLEET_MEMORY_PROBE.CONSISTENT, stateName: stateName(FLEET_MEMORY_PROBE.CONSISTENT), visible };
  }
  return {
    ...base,
    state: FLEET_MEMORY_PROBE.INCONSISTENT,
    stateName: stateName(FLEET_MEMORY_PROBE.INCONSISTENT),
    visible,
    reason: same
      ? "write is not visible at the same coordinate"
      : `mount project ${coordinateKey(mounted)} != digest project ${coordinateKey(digest)}`,
  };
}

/** Coordinates for the debug/health face: both sides named, no secrets. */
export function describeFleetMemoryCoordinate({ fleetId, memberId, mount }) {
  const mounted = mountCoordinate(mount ?? null);
  const digest = digestCoordinate(fleetId, memberId);
  return {
    fleetId: fleetId ?? null,
    memberId: memberId ?? null,
    entryPackId: mount?.packId ?? null,
    entryAgentId: mount?.agentId ?? null,
    mountProject: mounted ? `d/${mount.packId}/${mount.agentId}` : null,
    digestProject: digest ? `d/${fleetId}/${memberId}` : null,
    consistent: Boolean(mounted && digest && coordinateKey(mounted) === coordinateKey(digest)),
  };
}
