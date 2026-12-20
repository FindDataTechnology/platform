#!/usr/bin/env node
// ── flow-policy: the reference policy kernel for tide-card-flow-pipeline ────────────────
//
// WHY THIS FILE EXISTS
// The change's three diseases (head blockage / inter-segment surging / batch segment
// switching) are claims about a POLICY. To make the claims judgeable — and to prove the
// criteria can go RED on the real ledger, per `criterion-must-fire-on-real-data` — the
// policy is extracted here as pure functions over a snapshot, with the "before" side
// written down next to it (`globalOnlyAdmit`). The integration into
// `scripts/tide-run-backlog.mjs` / `scripts/tide-drive.mjs` is stage 2 of the migration
// (design.md §Migration) and is OUT of this card's file whitelist.
//
// No I/O, no clock, no ledger handle: every function takes facts and returns a decision,
// so a test can drive it against a captured snapshot and a reviewer can re-run it.

import path from "node:path";

export const SEGMENTS = ["implement", "review", "verify", "merge"];

// Sum MUST be <= maxLive (10 by default, scripts/tide-drive.mjs:543). The split follows the
// measured composition (44 / 61 / 31 active) minus what the segments actually consume:
// implement is the widest mouth, merge gets exactly one slot because a merge card's cost is
// the admission matrix, not the diff.
export const DEFAULT_SEGMENT_PERMITS = { implement: 4, review: 3, verify: 2, merge: 1 };

export const DEFAULT_IDLE_TIMEOUT_MS = 300_000;

/** Ledger `kind='review'` also covers merge cards; only the id suffix tells them apart. */
export function segmentOf({ taskId = "", kind = "" } = {}) {
  return typeof taskId === "string" && taskId.endsWith("--merge") ? "merge" : kind;
}

/** The permits must fit inside the global ceiling — fail loud, never truncate silently. */
export function validateSegmentPermits(permits = DEFAULT_SEGMENT_PERMITS, maxLive = 10) {
  // Explicit 0 is allowed: the rollback config disables three segments on purpose.
  const missing = SEGMENTS.filter((s) => !(s in permits));
  if (missing.length) return { ok: false, code: "SEGMENT_PERMITS_MISSING_SEGMENT", missing, maxLive };
  const sum = Object.values(permits).reduce((a, b) => a + (Number(b) || 0), 0);
  if (sum > maxLive) return { ok: false, code: "SEGMENT_PERMITS_OVER_MAX_LIVE", sum, maxLive };
  const negative = Object.entries(permits).filter(([, v]) => !(Number(v) >= 0));
  if (negative.length) return { ok: false, code: "SEGMENT_PERMITS_NEGATIVE", sum, maxLive, negative };
  return { ok: true, sum, maxLive };
}

/** How much each segment is still entitled to: min(demand, permits - in-flight). */
export function entitlements({ permits = {}, used = {}, demand = {} } = {}) {
  const out = {};
  for (const s of SEGMENTS) {
    const free = Math.max(0, (Number(permits[s]) || 0) - (Number(used[s]) || 0));
    out[s] = Math.min(Number(demand[s]) || 0, free);
  }
  return out;
}

/**
 * BEFORE: today's single global gate. It walks the demand in object order and spends the
 * whole round on the first segments it meets — exactly what `--limit` + `maxLive` do today.
 * Kept exported so the test can hold the "before" side of the red/green pair.
 */
export function globalOnlyAdmit({ demand = {}, globalFree = 0 } = {}) {
  const admitted = [];
  const refused = [];
  for (const segment of SEGMENTS) {
    const n = Number(demand[segment]) || 0;
    for (let i = 0; i < n; i += 1) {
      if (admitted.length < globalFree) admitted.push({ segment, taskId: `${segment[0]}${i + 1}` });
      else refused.push({ segment, reason: "global_full", used: admitted.length, permits: globalFree });
    }
  }
  return { admitted, refused };
}

/**
 * AFTER: two gates in series. Round-robin over the segments that still hold an entitlement,
 * one card per segment per pass, until the global free slots run out. A saturated segment
 * cannot spend another segment's entitlement, and no entitled segment is skipped while
 * another segment takes more than one card in the same pass.
 */
export function admitBySegment({ demand = {}, permits = DEFAULT_SEGMENT_PERMITS, used = {}, globalFree = 0 } = {}) {
  const ent = entitlements({ permits, used, demand });
  const admitted = [];
  const refused = [];
  const takenBySegment = Object.fromEntries(SEGMENTS.map((s) => [s, 0]));
  let progress = true;
  while (admitted.length < globalFree && progress) {
    progress = false;
    for (const segment of SEGMENTS) {
      if (admitted.length >= globalFree) break;
      if (takenBySegment[segment] >= ent[segment]) continue;
      takenBySegment[segment] += 1;
      admitted.push({ segment, taskId: `${segment[0]}${takenBySegment[segment]}` });
      progress = true;
    }
  }
  for (const segment of SEGMENTS) {
    const leftover = (Number(demand[segment]) || 0) - takenBySegment[segment];
    if (leftover <= 0) continue;
    const free = Math.max(0,
      (Number(permits[segment]) || 0) - (Number(used[segment]) || 0) - takenBySegment[segment]);
    refused.push({
      segment,
      reason: free === 0 ? "segment_full" : "global_full",
      used: Number(used[segment]) || 0,
      permits: Number(permits[segment]) || 0,
      leftover,
    });
  }
  return { admitted, refused };
}

/**
 * The judge over a decision. Two clauses, both readable off the real ledger:
 *   segment_over_permit — a segment took cards past its permit (used + admitted > permits);
 *   segment_starved     — a segment had demand and free no. of permits, and free slots were
 *                         enough to give every entitled segment one, yet it got zero.
 * `ok:false` on the measured 2026-12-13 snapshot under `globalOnlyAdmit` is the proof that
 * this criterion fires on real data (see the test's first case).
 */
export function segmentCriterion({ decision = {}, permits = {}, used = {}, demand = {}, globalFree = 0 } = {}) {
  const violations = [];
  const admittedBySegment = Object.fromEntries(SEGMENTS.map((s) => [s, 0]));
  for (const a of decision.admitted ?? []) {
    admittedBySegment[a.segment] = (admittedBySegment[a.segment] ?? 0) + 1;
  }
  for (const segment of SEGMENTS) {
    const permit = Number(permits[segment]) || 0;
    const inFlight = Number(used[segment]) || 0;
    if (inFlight + admittedBySegment[segment] > permit) {
      violations.push({
        code: "segment_over_permit",
        segment,
        used: inFlight,
        admitted: admittedBySegment[segment],
        permits: permit,
      });
    }
  }
  const ent = entitlements({ permits, used, demand });
  const entitled = SEGMENTS.filter((s) => ent[s] > 0);
  if (entitled.length > 0 && entitled.length <= globalFree) {
    for (const segment of entitled) {
      if (admittedBySegment[segment] === 0) {
        violations.push({ code: "segment_starved", segment, entitlement: ent[segment], globalFree });
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

/**
 * R1 — pair a downstream card with the ARTIFACT it consumes, not with the upstream card's
 * status. The artifact must be declared (upstream whitelist or downstream acceptance) AND
 * present on disk; a path that nobody declared is not evidence even if the file exists.
 */
export function pairNeeds({
  edges = [],
  upstreamStatus = {},
  upstreamWhitelist = [],
  downstreamAcceptance = [],
  artifactExists = () => false,
  changeDir = ".",
} = {}) {
  const declared = new Set([...(upstreamWhitelist ?? []), ...(downstreamAcceptance ?? [])]);
  const root = path.resolve(changeDir);
  const pending = [];
  let allArtifact = edges.length > 0;
  for (const edge of edges) {
    const via = edge.via ?? "card";
    if (via !== "artifact") {
      allArtifact = false;
      if (upstreamStatus[edge.task] !== "done") {
        pending.push({ task: edge.task, via: "card", reason: "upstream_not_done", status: upstreamStatus[edge.task] ?? null });
      }
      continue;
    }
    const p = edge.path;
    if (!p || !declared.has(p)) {
      pending.push({ task: edge.task, via, path: p ?? null, reason: "undeclared_artifact" });
      continue;
    }
    const resolved = path.resolve(root, p);
    if (resolved === root || !resolved.startsWith(root + path.sep)) {
      pending.push({ task: edge.task, via, path: p, reason: "artifact_outside_change" });
      continue;
    }
    if (!artifactExists(p)) {
      pending.push({ task: edge.task, via, path: p, reason: "artifact_missing" });
    }
  }
  return {
    satisfied: pending.length === 0,
    pairedBy: allArtifact ? "artifact" : "card",
    pending,
  };
}

/**
 * R3 — damp the batch segment switching. Per change, at most `perChangeCap` cards may climb
 * one segment per sweep; the rest stay queued and one event per change lists them.
 * Same-segment re-entry (rework) is never capped: it does not switch anything.
 */
export function planSegmentTurns({ promotions = [], perChangeCap = 1 } = {}) {
  const admitted = [];
  const deferred = [];
  const deferredByTarget = new Map();
  const usedByChange = new Map();
  for (const p of promotions) {
    if (p.sameSegment || p.from === p.to) {
      admitted.push(p);
      continue;
    }
    const used = usedByChange.get(p.change) ?? 0;
    if (used < perChangeCap) {
      usedByChange.set(p.change, used + 1);
      admitted.push(p);
    } else {
      deferred.push(p);
      const key = `${p.change}\u0000${p.to}`;
      if (!deferredByTarget.has(key)) deferredByTarget.set(key, { change: p.change, segment: p.to, deferred: [] });
      deferredByTarget.get(key).deferred.push(p.taskId);
    }
  }
  const events = [...deferredByTarget.values()].map((v) => ({
    kind: "tasks.segment_switch_deferred",
    detail: { change: v.change, segment: v.segment, deferred: [...v.deferred].sort() },
  }));
  return { admitted, deferred, events };
}

/**
 * R4 — the resident worker's next move. One worker per segment lives across cards; it only
 * leaves after the queue has been empty for the idle timeout, and that exit is an event.
 */
export function segmentWorkerAction({
  _segment = "implement",
  queueLength = 0,
  idleMs = 0,
  started = false,
  idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
} = {}) {
  if (queueLength > 0) return started ? "card" : "start";
  if (!started) return "wait";
  return idleMs >= idleTimeoutMs ? "idle_exit" : "wait";
}

/** Ledger-shaped roll-up used by the residency criterion (starts/cards per segment). */
export function workerResidencyOk({ starts = 0, cards = 0 } = {}) {
  return starts === 1 && cards >= 1;
}
