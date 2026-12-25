// ── External probe verdict / state machine (ops-external-probe-operator-cards) ─
//
// Pure functions only: no fs, no net, no k8s. The IO shell is
// scripts/tide-ops-probe.mjs (runs OUTSIDE the cluster so a dead control plane
// still gets detected and turned into an operator card).

import { createHash } from "node:crypto";

const addrOf = (n) => String(n?.target ?? n?.addr ?? (n?.host ? `${n.host}:${n?.port ?? 6443}` : n?.name ?? ""));
const nodeOk = (n) => n?.ok === true || n?.reachable === true;
const endpointKeyOf = (e) => String(e?.url ?? e?.domain ?? e?.host ?? "");
const endpointStatus = (e) => {
  const s = e?.status;
  if (s === null || s === undefined || s === 0 || s === "000" || s === "0" || s === "") return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
// 4xx is NOT a fault (a live edge answering 401/404 is healthy); 5xx / 000 are.
const endpointFailed = (e) => {
  const s = endpointStatus(e);
  return s === 0 || (s >= 500 && s < 600);
};

/**
 * One probe round → verdict. `prev` may be a state object (with
 * nodeStreaks/endpointStreaks) or the previous raw round ({nodes,endpoints}).
 */
export function classifyProbeRound({ nodes = [], endpoints = [], prev = null } = {}) {
  const prevNodeStreaks = prev?.nodeStreaks ?? {};
  const prevEndpointStreaks = prev?.endpointStreaks ?? {};
  const prevNodeFails = new Set(
    prev && !prev.nodeStreaks && Array.isArray(prev.nodes) ? prev.nodes.filter((n) => !nodeOk(n)).map(addrOf) : [],
  );
  const prevEndpointFails = new Set(
    prev && !prev.endpointStreaks && Array.isArray(prev.endpoints)
      ? prev.endpoints.filter(endpointFailed).map(endpointKeyOf)
      : [],
  );

  const nodeStreaks = {};
  const nodeReasons = [];
  for (const n of nodes) {
    const addr = addrOf(n);
    if (!addr) continue;
    if (!nodeOk(n)) {
      const prior = prevNodeStreaks[addr] ?? (prevNodeFails.has(addr) ? 1 : 0);
      const streak = prior + 1;
      nodeStreaks[addr] = streak;
      if (streak >= 2) nodeReasons.push(`${addr} 不可达 ×${streak} 轮`);
    } else {
      nodeStreaks[addr] = 0;
    }
  }

  const endpointStreaks = {};
  let failedDomains = 0;
  for (const e of endpoints) {
    const key = endpointKeyOf(e);
    if (!key) continue;
    if (endpointFailed(e)) {
      const prior = prevEndpointStreaks[key] ?? (prevEndpointFails.has(key) ? 1 : 0);
      const streak = prior + 1;
      endpointStreaks[key] = streak;
      if (streak >= 2) failedDomains += 1;
    } else {
      endpointStreaks[key] = 0;
    }
  }
  const reasons = [...nodeReasons];
  if (failedDomains >= 3) reasons.push(`5xx 域数=${failedDomains}`);
  const incident = reasons.length > 0;
  const signatureParts = [];
  for (const addr of Object.keys(nodeStreaks).filter((a) => nodeStreaks[a] >= 2).sort()) signatureParts.push(`node:${addr}`);
  if (failedDomains >= 3) signatureParts.push(`surface:${failedDomains}domains`);
  const key = incident
    ? createHash("sha1").update(signatureParts.join("|")).digest("hex").slice(0, 12)
    : null;
  const slug = incident
    ? nodeReasons.length > 0
      ? `node-${addrOf(nodes.find((n) => !nodeOk(n))).replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "")}`
      : `surface-${failedDomains}-domains`
    : null;
  const severity = !incident ? "ok" : nodeReasons.length > 0 ? "critical" : "high";
  return { incident, key, reasons, severity, slug, failedDomains, nodeStreaks, endpointStreaks };
}

/**
 * State machine: ok → open → (same key continues) → recovered (after 2
 * consecutive clean rounds). Deduplication is by fault `key`: an already-open
 * key never opens a second card (`openedThisRound=false`).
 */
export function nextProbeState(prev = null, round = {}) {
  const now = round.now ?? Date.now();
  const base = prev && typeof prev === "object" ? { ...prev } : {};
  const streaks = {
    nodeStreaks: round.nodeStreaks ?? {},
    endpointStreaks: round.endpointStreaks ?? {},
  };
  if (round.incident) {
    const sameOpen = base.phase === "open" && base.key === round.key;
    if (sameOpen) {
      return {
        ...base,
        ...streaks,
        phase: "open",
        key: round.key,
        reasons: round.reasons ?? [],
        severity: round.severity ?? base.severity ?? "high",
        consecutiveRounds: (Number(base.consecutiveRounds) || 0) + 1,
        lastNotifiedAt: now,
        healthyRounds: 0,
        openedThisRound: false,
        recoveredThisRound: false,
        action: "continue",
      };
    }
    return {
      ...base,
      ...streaks,
      phase: "open",
      key: round.key,
      slug: round.slug ?? base.slug ?? "incident",
      reasons: round.reasons ?? [],
      severity: round.severity ?? "high",
      openedAt: now,
      lastNotifiedAt: now,
      consecutiveRounds: 1,
      healthyRounds: 0,
      recoveredAt: null,
      openedThisRound: true,
      recoveredThisRound: false,
      action: "open",
    };
  }
  if (base.phase === "open") {
    const healthyRounds = (Number(base.healthyRounds) || 0) + 1;
    if (healthyRounds >= 2) {
      return {
        ...base,
        ...streaks,
        phase: "recovered",
        healthyRounds,
        recoveredAt: now,
        openedThisRound: false,
        recoveredThisRound: true,
        action: "recovered",
      };
    }
    return {
      ...base,
      ...streaks,
      phase: "open",
      healthyRounds,
      openedThisRound: false,
      recoveredThisRound: false,
      action: "continue",
    };
  }
  return {
    ...base,
    ...streaks,
    phase: base.phase === "recovered" ? "recovered" : "ok",
    healthyRounds: (Number(base.healthyRounds) || 0) + 1,
    openedThisRound: false,
    recoveredThisRound: false,
    action: "none",
  };
}
