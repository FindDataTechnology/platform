// ── Memory lineage & cross-harness provenance audit (pure) ──────────────────
//
// A memory entry never changes in place: candidates write new active entries,
// supersede chains replace old ones, cross-harness imports keep transfer
// provenance, and conflict resolutions either patch evidence/tags or supersede
// old active entries with a transfer+conflict annotated new entry.
//
// This module turns those persisted facts into a deterministic lineage graph
// per (addressKey, subject):
//   · nodes are local entries (active / superseded / expired) with harness,
//     counters and transfer provenance;
//   · edges are supersede, transfer and conflict-resolution links;
//   · origin walks back to the first local entry and, when imported, to the
//     external sourceEntryId / harness recorded at export time;
//   · anomalies fail closed: broken supersede refs, cycles, transfer/conflict
//     provenance that no longer resolves, or more than one active head.
//
// Read-only projection only; PG loading lives in lib/harness-layer-store.js.

import crypto from "node:crypto";
import { memoryAddress, stableJson } from "./harness-memory-contract.js";

export const MEMORY_LINEAGE_SCHEMA = "memory-lineage/1";
export const MEMORY_LINEAGE_LIST_SCHEMA = "memory-lineage-list/1";
export const MEMORY_LINEAGE_SUMMARY_SCHEMA = "memory-lineage-summary/1";
export const MEMORY_LINEAGE_ANOMALY_CODES = Object.freeze([
  "supersede_reference_missing",
  "supersede_cycle",
  "multiple_active_nodes",
  "transfer_provenance_invalid",
  "transfer_run_missing",
  "transfer_conflict_missing",
  "transfer_conflict_unresolved",
  "conflict_result_missing",
]);

export class MemoryLineageError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "MemoryLineageError";
    this.code = code;
    if (details) this.details = details;
  }
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function text(v) {
  return typeof v === "string" ? v.trim() : v === null || v === undefined ? "" : String(v).trim();
}

function uniqueStrings(list) {
  const out = [];
  const seen = new Set();
  for (const item of asArray(list)) {
    const s = text(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function sha1(value) {
  return crypto.createHash("sha1").update(stableJson(value)).digest("hex");
}

function numOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

function edgeId(kind, from, to, extra = {}) {
  return `mle:${sha1({ kind, from: text(from) || null, to: text(to) || null, ...extra }).slice(0, 16)}`;
}

function entryAddressKey(entry) {
  return text(entry.addressKey ?? entry.address_key) || memoryAddress({
    tenantId: entry.tenantId ?? entry.tenant_id,
    projectId: entry.projectId ?? entry.project_id,
    scope: entry.scope,
  }).key;
}

function entrySubject(entry) {
  return text(entry.subject ?? entry.title);
}

function canonicalTransfer(entry) {
  const src = entry?.source && typeof entry.source === "object" ? entry.source : {};
  const raw = src.transfer && typeof src.transfer === "object" ? src.transfer : null;
  if (!raw) return null;
  const from = raw.from && typeof raw.from === "object" ? raw.from : {};
  const fromAddr = from.scope || from.projectId || from.tenantId
    ? memoryAddress({
        tenantId: from.tenantId ?? from.tenant_id,
        projectId: from.projectId ?? from.project_id,
        scope: from.scope,
      }).key
    : null;
  return {
    bundleId: text(raw.bundleId ?? raw.bundle_id) || null,
    bundleDigest: text(raw.bundleDigest ?? raw.bundle_digest) || null,
    fromEntryId: text(raw.fromEntryId ?? raw.from_entry_id) || null,
    from: {
      tenantId: text(from.tenantId ?? from.tenant_id) || null,
      projectId: text(from.projectId ?? from.project_id) || null,
      scope: text(from.scope) || null,
      addressKey: fromAddr,
      harness: text(from.harness) || "unknown",
    },
    importedAt: numOrNull(raw.importedAt ?? raw.imported_at),
    conflictId: text(raw.conflictId ?? raw.conflict_id) || null,
    resolvedBy: text(raw.resolvedBy ?? raw.resolved_by) || null,
  };
}

function canonicalNode(entry) {
  const transfer = canonicalTransfer(entry);
  return {
    entryId: text(entry.entryId ?? entry.entry_id),
    status: text(entry.status) || "active",
    kind: text(entry.kind) || "fact",
    subject: entrySubject(entry),
    title: text(entry.title),
    confidence: Number.isFinite(Number(entry.confidence)) ? Number(entry.confidence) : 0.7,
    contentHash: text(entry.contentHash ?? entry.content_hash) || null,
    sourceHarness: text(entry.source?.harness ?? entry.sourceHarness ?? entry.source_harness) || "unknown",
    imported: Boolean(transfer),
    transfer,
    supersedes: uniqueStrings(entry.supersedes),
    createdAt: numOrNull(entry.createdAt ?? entry.created_at),
    updatedAt: numOrNull(entry.updatedAt ?? entry.updated_at),
    lastVerifiedAt: numOrNull(entry.lastVerifiedAt ?? entry.last_verified_at),
    pinned: Boolean(entry.pinned),
    usedCount: Math.max(0, Number(entry.usedCount ?? entry.used_count ?? 0) || 0),
    successCount: Math.max(0, Number(entry.successCount ?? entry.success_count ?? 0) || 0),
    contradictedCount: Math.max(0, Number(entry.contradictedCount ?? entry.contradicted_count ?? 0) || 0),
    resolvedConflicts: [],
  };
}

function sortNodesChronologically(ids, nodeById) {
  return ids.slice().sort((a, b) => {
    const na = nodeById.get(a);
    const nb = nodeById.get(b);
    const ca = na?.createdAt ?? 0;
    const cb = nb?.createdAt ?? 0;
    return ca - cb || a.localeCompare(b);
  });
}

/**
 * Order old → new deterministically. Supersede edges point from newer to older,
 * so precedence is old → newer; local transfer and conflict resolution links
 * also act as precedence when both ends are local nodes. Cycles (already
 * reported as anomalies) append remaining nodes by createdAt/entryId.
 */
function orderChain(nodeById, edges) {
  const ids = sortNodesChronologically([...nodeById.keys()], nodeById);
  const succ = new Map(ids.map((id) => [id, new Set()]));
  const indegree = new Map(ids.map((id) => [id, 0]));
  const add = (from, to) => {
    if (!from || !to || from === to) return;
    if (!nodeById.has(from) || !nodeById.has(to)) return;
    if (succ.get(from).has(to)) return;
    succ.get(from).add(to);
    indegree.set(to, (indegree.get(to) ?? 0) + 1);
  };
  for (const edge of edges) {
    if (edge.kind === "supersede") add(edge.to, edge.from);
    else if ((edge.kind === "transfer" || edge.kind === "conflict_resolution") && !edge.external) add(edge.from, edge.to);
  }
  const ordered = [];
  const ready = ids.filter((id) => (indegree.get(id) ?? 0) === 0);
  while (ready.length > 0) {
    ready.sort((a, b) => {
      const ca = nodeById.get(a)?.createdAt ?? 0;
      const cb = nodeById.get(b)?.createdAt ?? 0;
      return ca - cb || a.localeCompare(b);
    });
    const id = ready.shift();
    ordered.push(id);
    for (const next of succ.get(id) ?? []) {
      indegree.set(next, (indegree.get(next) ?? 1) - 1);
      if (indegree.get(next) === 0) ready.push(next);
    }
  }
  if (ordered.length < ids.length) {
    const seen = new Set(ordered);
    for (const id of ids) if (!seen.has(id)) ordered.push(id);
  }
  return ordered;
}

function detectSupersedeCycles(nodeById, supersedeEdges) {
  const next = new Map();
  for (const edge of supersedeEdges) {
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) continue;
    const list = next.get(edge.from) ?? [];
    list.push(edge.to);
    next.set(edge.from, list);
  }
  const cycles = [];
  const seenCycles = new Set();
  const state = new Map();
  const stack = [];
  const walk = (id) => {
    state.set(id, 1);
    stack.push(id);
    for (const to of next.get(id) ?? []) {
      const st = state.get(to) ?? 0;
      if (st === 0) walk(to);
      else if (st === 1) {
        const idx = stack.indexOf(to);
        const cycle = stack.slice(idx === -1 ? 0 : idx).slice().sort();
        const key = cycle.join("→");
        if (!seenCycles.has(key)) {
          seenCycles.add(key);
          cycles.push(cycle);
        }
      }
    }
    stack.pop();
    state.set(id, 2);
  };
  for (const id of [...nodeById.keys()].sort()) if ((state.get(id) ?? 0) === 0) walk(id);
  return cycles;
}

/**
 * Build the deterministic lineage graph for one (tenant, addressKey, subject).
 * `bundleIds` is the set of transfer run bundle ids known for the tenant;
 * `conflicts` may include all conflicts for the address (non-matching subjects
 * are ignored as chain conflicts but still usable for provenance lookup).
 */
export function buildMemoryLineage({
  tenantId = "default",
  addressKey = null,
  subject = null,
  entries = [],
  conflicts = [],
  bundleIds = [],
  focusEntryId = null,
  now = Date.now(),
} = {}) {
  const ts = Number(now) || Date.now();
  const tenant = text(tenantId) || "default";
  const addrKey = text(addressKey) || null;
  const subj = text(subject) || null;
  const rawEntries = asArray(entries).filter((e) => {
    if (!e || typeof e !== "object") return false;
    if (text(e.tenantId ?? e.tenant_id ?? "default") !== tenant) return false;
    if (addrKey && entryAddressKey(e) !== addrKey) return false;
    if (subj && entrySubject(e) !== subj) return false;
    return true;
  });
  if (rawEntries.length === 0) {
    throw new MemoryLineageError("MEMORY_LINEAGE_INVALID", "buildMemoryLineage 需要至少一条匹配的本地记忆条目");
  }
  const first = rawEntries[0];
  const resolvedAddressKey = addrKey || entryAddressKey(first);
  const resolvedSubject = subj || entrySubject(first);
  const addr = memoryAddress({ tenantId: tenant, projectId: first.projectId ?? first.project_id, scope: first.scope });
  const projectId = text(first.projectId ?? first.project_id) || addr.projectId;
  const scope = text(first.scope) || addr.scope;
  const bundleSet = new Set(asArray(bundleIds).map(text).filter(Boolean));
  const allConflicts = asArray(conflicts).filter((c) => c && typeof c === "object" && text(c.tenantId ?? "default") === tenant && text(c.addressKey) === resolvedAddressKey);
  const conflictById = new Map(allConflicts.map((c) => [text(c.conflictId), c]));
  const anomalies = [];
  const anomalyKeys = new Set();
  const addAnomaly = (code, details = {}) => {
    const key = `${code}:${details.entryId ?? ""}:${details.reference ?? ""}:${details.conflictId ?? ""}:${(details.entryIds ?? []).join(",")}:${details.bundleId ?? ""}`;
    if (anomalyKeys.has(key)) return;
    anomalyKeys.add(key);
    anomalies.push({ code, ...details });
  };

  const nodeById = new Map();
  for (const entry of rawEntries) {
    const node = canonicalNode(entry);
    if (!node.entryId) throw new MemoryLineageError("MEMORY_LINEAGE_INVALID", "记忆条目缺少 entryId");
    if (nodeById.has(node.entryId)) continue;
    nodeById.set(node.entryId, node);
  }
  const nodeIds = sortNodesChronologically([...nodeById.keys()], nodeById);

  const edges = [];
  const edgeSeen = new Set();
  const pushEdge = (edge) => {
    if (edgeSeen.has(edge.edgeId)) return;
    edgeSeen.add(edge.edgeId);
    edges.push(edge);
  };

  for (const nodeIdKey of [...nodeById.keys()].sort()) {
    const node = nodeById.get(nodeIdKey);
    for (const oldId of node.supersedes) {
      pushEdge({
        edgeId: edgeId("supersede", node.entryId, oldId),
        kind: "supersede",
        from: node.entryId,
        to: oldId,
        external: !nodeById.has(oldId),
      });
      if (!nodeById.has(oldId)) {
        addAnomaly("supersede_reference_missing", { entryId: node.entryId, reference: oldId });
      }
    }
    if (node.transfer) {
      const t = node.transfer;
      if (!t.bundleId || !t.fromEntryId) {
        addAnomaly("transfer_provenance_invalid", {
          entryId: node.entryId,
          bundleId: t.bundleId ?? null,
          reference: t.fromEntryId ?? null,
        });
      } else {
        pushEdge({
          edgeId: edgeId("transfer", t.fromEntryId, node.entryId, { bundleId: t.bundleId }),
          kind: "transfer",
          from: t.fromEntryId,
          to: node.entryId,
          external: !nodeById.has(t.fromEntryId),
          bundleId: t.bundleId,
          conflictId: t.conflictId,
          fromHarness: t.from.harness,
          fromAddressKey: t.from.addressKey,
          importedAt: t.importedAt,
        });
        if (bundleSet.size > 0 && !bundleSet.has(t.bundleId)) {
          addAnomaly("transfer_run_missing", { entryId: node.entryId, bundleId: t.bundleId });
        }
        if (t.conflictId) {
          const cf = conflictById.get(t.conflictId);
          if (!cf) addAnomaly("transfer_conflict_missing", { entryId: node.entryId, conflictId: t.conflictId });
          else if (cf.status !== "resolved") addAnomaly("transfer_conflict_unresolved", { entryId: node.entryId, conflictId: t.conflictId });
        }
      }
    }
  }

  const chainConflicts = allConflicts.filter((c) => {
    const s = text(c.sourceItem?.subject);
    const t = text(c.targetSnapshot?.subject);
    return s === resolvedSubject || t === resolvedSubject;
  }).slice().sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) || text(a.conflictId).localeCompare(text(b.conflictId)));

  const conflictRefs = [];
  for (const cf of chainConflicts) {
    const resolution = cf.resolution && typeof cf.resolution === "object" ? cf.resolution : null;
    const conflictId = text(cf.conflictId);
    if (cf.status === "resolved" && resolution) {
      const resultEntryId = text(resolution.resultEntryId) || null;
      if (resultEntryId && nodeById.has(resultEntryId)) {
        const targetNode = nodeById.get(resultEntryId);
        targetNode.resolvedConflicts.push({
          conflictId,
          action: text(resolution.action) || "unknown",
          resolutionId: text(resolution.resolutionId) || null,
          actor: text(resolution.actor) || "unknown",
          note: text(resolution.note),
          at: numOrNull(resolution.at),
        });
      } else if (resultEntryId) {
        addAnomaly("conflict_result_missing", { conflictId, entryId: resultEntryId, reference: text(cf.targetEntryId) || null });
      }
      if (text(resolution.action) === "accept_source" && resultEntryId) {
        pushEdge({
          edgeId: edgeId("conflict_resolution", text(cf.sourceEntryId), resultEntryId, { conflictId }),
          kind: "conflict_resolution",
          action: "accept_source",
          from: text(cf.sourceEntryId),
          to: resultEntryId,
          conflictId,
          external: !nodeById.has(text(cf.sourceEntryId)),
        });
      }
    }
    conflictRefs.push({
      conflictId,
      status: text(cf.status) || "open",
      action: resolution ? text(resolution.action) || null : null,
      bundleId: text(cf.bundleId) || null,
      sourceEntryId: text(cf.sourceEntryId) || null,
      targetEntryId: text(cf.targetEntryId) || null,
      resultEntryId: resolution ? text(resolution.resultEntryId) || null : null,
      at: resolution ? numOrNull(resolution.at) : null,
      createdAt: numOrNull(cf.createdAt),
    });
  }

  const activeNodes = nodeIds.filter((id) => nodeById.get(id).status === "active");
  if (activeNodes.length > 1) addAnomaly("multiple_active_nodes", { entryIds: activeNodes.slice().sort() });

  const supersedeEdges = edges.filter((e) => e.kind === "supersede");
  const cycles = detectSupersedeCycles(nodeById, supersedeEdges);
  for (const cycle of cycles) addAnomaly("supersede_cycle", { entryIds: cycle });

  const chain = orderChain(nodeById, edges);
  const headEntryId = activeNodes.length > 0
    ? sortNodesChronologically(activeNodes, nodeById).slice().reverse()[0]
    : chain[chain.length - 1] ?? null;
  const rootId = chain[0] ?? null;
  const rootNode = rootId ? nodeById.get(rootId) : null;

  let origin;
  if (rootNode?.transfer?.fromEntryId) {
    const t = rootNode.transfer;
    origin = {
      kind: "transfer",
      external: !nodeById.has(t.fromEntryId),
      entryId: t.fromEntryId,
      harness: t.from.harness || "unknown",
      tenantId: t.from.tenantId,
      projectId: t.from.projectId,
      scope: t.from.scope,
      addressKey: t.from.addressKey,
      bundleId: t.bundleId,
      conflictId: t.conflictId,
      firstLocalEntryId: rootNode.entryId,
    };
  } else {
    origin = {
      kind: "local",
      external: false,
      entryId: rootId,
      harness: rootNode?.sourceHarness ?? "unknown",
      tenantId: tenant,
      projectId,
      scope,
      addressKey: resolvedAddressKey,
      bundleId: null,
      conflictId: null,
      firstLocalEntryId: rootId,
    };
  }

  const harnesses = [];
  const addHarness = (h) => {
    const s = text(h) || "unknown";
    if (!harnesses.includes(s)) harnesses.push(s);
  };
  if (origin?.harness) addHarness(origin.harness);
  for (const id of chain) addHarness(nodeById.get(id).sourceHarness);
  const crossHarness = harnesses.length > 1;
  const hops = Math.max(0, chain.length - 1);
  const openConflicts = conflictRefs.filter((c) => c.status !== "resolved").length;
  const resolvedConflicts = conflictRefs.filter((c) => c.status === "resolved").length;
  const transferredEntries = nodeIds.filter((id) => nodeById.get(id).imported).length;

  anomalies.sort((a, b) => text(a.code).localeCompare(text(b.code)) || text(a.entryId).localeCompare(text(b.entryId)) || text(a.conflictId).localeCompare(text(b.conflictId)));
  let updatedAt = 0;
  let createdAt = null;
  for (const id of nodeIds) {
    const n = nodeById.get(id);
    if (n.updatedAt && n.updatedAt > updatedAt) updatedAt = n.updatedAt;
    if (n.createdAt && (createdAt === null || n.createdAt < createdAt)) createdAt = n.createdAt;
  }

  return {
    schema: MEMORY_LINEAGE_SCHEMA,
    lineageId: `mll:${sha1({ tenantId: tenant, addressKey: resolvedAddressKey, subject: resolvedSubject }).slice(0, 16)}`,
    tenantId: tenant,
    projectId,
    scope,
    addressKey: resolvedAddressKey,
    subject: resolvedSubject,
    generatedAt: ts,
    focusEntryId: focusEntryId && nodeById.has(text(focusEntryId)) ? text(focusEntryId) : null,
    headEntryId,
    chain,
    nodes: nodeIds.map((id) => nodeById.get(id)),
    edges,
    origin,
    harnesses,
    crossHarness,
    hops,
    conflicts: conflictRefs,
    stats: {
      nodes: nodeIds.length,
      active: activeNodes.length,
      superseded: nodeIds.filter((id) => nodeById.get(id).status === "superseded").length,
      expired: nodeIds.filter((id) => nodeById.get(id).status === "expired").length,
      transferredEntries,
      supersedeEdges: supersedeEdges.filter((e) => nodeById.has(e.to)).length,
      conflictResolutions: resolvedConflicts,
      openConflicts,
      anomalies: anomalies.length,
    },
    anomalies,
    createdAt,
    updatedAt: updatedAt || null,
  };
}

/** Build one lineage per (addressKey, subject) for entries matching tenant/project/scope. */
export function buildMemoryLineages({
  tenantId = null,
  projectId = null,
  scope = null,
  entries = [],
  conflicts = [],
  bundleIds = [],
  now = Date.now(),
} = {}) {
  const ts = Number(now) || Date.now();
  const wantTenant = tenantId === null || tenantId === undefined || tenantId === "" ? null : text(tenantId);
  const wantProject = projectId === null || projectId === undefined || projectId === "" ? null : text(projectId);
  const wantScope = scope === null || scope === undefined || scope === "" ? null : text(scope);
  const list = asArray(entries).filter((e) => {
    if (!e || typeof e !== "object") return false;
    if (wantTenant && text(e.tenantId ?? e.tenant_id ?? "default") !== wantTenant) return false;
    if (wantProject && text(e.projectId ?? e.project_id ?? "default") !== wantProject) return false;
    if (wantScope && text(e.scope ?? "project") !== wantScope) return false;
    return true;
  });
  const groups = new Map();
  for (const entry of list) {
    const tenant = text(entry.tenantId ?? entry.tenant_id ?? "default");
    const key = `${tenant}\u0000${entryAddressKey(entry)}\u0000${entrySubject(entry)}`;
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }
  const out = [];
  for (const key of [...groups.keys()].sort()) {
    const group = groups.get(key);
    const first = group[0];
    out.push(buildMemoryLineage({
      tenantId: first.tenantId ?? first.tenant_id ?? "default",
      addressKey: entryAddressKey(first),
      subject: entrySubject(first),
      entries: group,
      conflicts,
      bundleIds,
      now: ts,
    }));
  }
  return out;
}

/** Deterministic aggregate summary across lineage chains. */
export function summarizeMemoryLineages(lineages = [], { now = Date.now() } = {}) {
  const ts = Number(now) || Date.now();
  const summary = {
    schema: MEMORY_LINEAGE_SUMMARY_SCHEMA,
    chains: 0,
    entries: 0,
    active: 0,
    superseded: 0,
    expired: 0,
    transferredEntries: 0,
    crossHarnessChains: 0,
    conflictChains: 0,
    resolvedConflicts: 0,
    openConflicts: 0,
    byOriginHarness: {},
    byAnomalyCode: {},
    anomalies: 0,
    maxHops: 0,
    oldestEntryAt: null,
    newestUpdatedAt: null,
    asOf: ts,
  };
  for (const lineage of asArray(lineages)) {
    if (!lineage || typeof lineage !== "object") continue;
    summary.chains += 1;
    const st = lineage.stats ?? {};
    summary.entries += Number(st.nodes ?? 0) || 0;
    summary.active += Number(st.active ?? 0) || 0;
    summary.superseded += Number(st.superseded ?? 0) || 0;
    summary.expired += Number(st.expired ?? 0) || 0;
    summary.transferredEntries += Number(st.transferredEntries ?? 0) || 0;
    if (lineage.crossHarness) summary.crossHarnessChains += 1;
    if ((lineage.conflicts?.length ?? 0) > 0) summary.conflictChains += 1;
    summary.resolvedConflicts += Number(st.conflictResolutions ?? 0) || 0;
    summary.openConflicts += Number(st.openConflicts ?? 0) || 0;
    summary.maxHops = Math.max(summary.maxHops, Number(lineage.hops ?? 0) || 0);
    const originHarness = text(lineage.origin?.harness) || "unknown";
    summary.byOriginHarness[originHarness] = (summary.byOriginHarness[originHarness] ?? 0) + 1;
    if (lineage.createdAt && (summary.oldestEntryAt === null || lineage.createdAt < summary.oldestEntryAt)) {
      summary.oldestEntryAt = lineage.createdAt;
    }
    if (lineage.updatedAt && (summary.newestUpdatedAt === null || lineage.updatedAt > summary.newestUpdatedAt)) {
      summary.newestUpdatedAt = lineage.updatedAt;
    }
    for (const anomaly of asArray(lineage.anomalies)) {
      const code = text(anomaly.code) || "unknown";
      summary.byAnomalyCode[code] = (summary.byAnomalyCode[code] ?? 0) + 1;
      summary.anomalies += 1;
    }
  }
  return summary;
}

/** Flatten anomalies across chains for overview/CLI attention lists. */
export function collectMemoryLineageAnomalies(lineages = [], { limit = 50 } = {}) {
  const rows = [];
  for (const lineage of asArray(lineages)) {
    for (const anomaly of asArray(lineage?.anomalies)) {
      rows.push({
        lineageId: lineage.lineageId,
        addressKey: lineage.addressKey,
        subject: lineage.subject,
        headEntryId: lineage.headEntryId,
        ...anomaly,
      });
    }
  }
  rows.sort((a, b) => text(a.code).localeCompare(text(b.code)) || text(a.addressKey).localeCompare(text(b.addressKey)) || text(a.entryId).localeCompare(text(b.entryId)));
  return rows.slice(0, Math.max(0, Number(limit) || 0));
}

/** Board/overview-friendly projection (no large edge/conflict arrays). */
export function compactMemoryLineage(lineage) {
  if (!lineage || typeof lineage !== "object") return null;
  const st = lineage.stats ?? {};
  return {
    schema: MEMORY_LINEAGE_SCHEMA,
    lineageId: lineage.lineageId,
    tenantId: lineage.tenantId,
    projectId: lineage.projectId,
    scope: lineage.scope,
    addressKey: lineage.addressKey,
    subject: lineage.subject,
    headEntryId: lineage.headEntryId,
    headTitle: (lineage.nodes ?? []).find((n) => n.entryId === lineage.headEntryId)?.title ?? "",
    headStatus: (lineage.nodes ?? []).find((n) => n.entryId === lineage.headEntryId)?.status ?? null,
    headHarness: (lineage.nodes ?? []).find((n) => n.entryId === lineage.headEntryId)?.sourceHarness ?? "unknown",
    origin: lineage.origin ?? null,
    harnesses: lineage.harnesses ?? [],
    crossHarness: Boolean(lineage.crossHarness),
    hops: Number(lineage.hops ?? 0) || 0,
    chain: (lineage.chain ?? []).map((id) => {
      const n = (lineage.nodes ?? []).find((x) => x.entryId === id);
      return {
        entryId: id,
        status: n?.status ?? null,
        title: n?.title ?? "",
        sourceHarness: n?.sourceHarness ?? "unknown",
        imported: Boolean(n?.imported),
        createdAt: n?.createdAt ?? null,
      };
    }),
    stats: {
      nodes: Number(st.nodes ?? 0) || 0,
      active: Number(st.active ?? 0) || 0,
      superseded: Number(st.superseded ?? 0) || 0,
      expired: Number(st.expired ?? 0) || 0,
      transferredEntries: Number(st.transferredEntries ?? 0) || 0,
      conflictResolutions: Number(st.conflictResolutions ?? 0) || 0,
      openConflicts: Number(st.openConflicts ?? 0) || 0,
      anomalies: Number(st.anomalies ?? 0) || 0,
    },
    conflicts: (lineage.conflicts ?? []).map((c) => ({
      conflictId: c.conflictId,
      status: c.status,
      action: c.action,
      sourceEntryId: c.sourceEntryId,
      targetEntryId: c.targetEntryId,
      resultEntryId: c.resultEntryId,
      at: c.at,
    })),
    anomalies: asArray(lineage.anomalies),
    createdAt: lineage.createdAt ?? null,
    updatedAt: lineage.updatedAt ?? null,
  };
}
// ── Memory lineage diff (memory-lineage-diff/1) ─────────────────────────────
//
// Compare two lineage snapshots deterministically: which chains were added /
// removed / changed (head, crossHarness, origin, chain entries, anomalies,
// stats) and which anomaly identities were opened or resolved. Noise fields
// such as generatedAt/updatedAt/asOf never mark a chain as changed.

export const MEMORY_LINEAGE_DIFF_SCHEMA = "memory-lineage-diff/1";

function diffInvalid(message, details = null) {
  throw new MemoryLineageError("MEMORY_LINEAGE_DIFF_INVALID", message, details);
}

function countOf(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

function firstNonEmptyText(...values) {
  for (const value of values) {
    const s = text(value);
    if (s) return s;
  }
  return null;
}

function compareText(a, b) {
  return text(a).localeCompare(text(b));
}

function sortUniqueStrings(list) {
  return uniqueStrings(list).sort(compareText);
}

function anomalyIdentity(anomaly) {
  const entryIds = Array.isArray(anomaly?.entryIds) ? anomaly.entryIds.slice().sort(compareText) : [];
  return [
    text(anomaly?.code) || "unknown",
    text(anomaly?.entryId),
    text(anomaly?.reference),
    text(anomaly?.conflictId),
    text(anomaly?.bundleId),
    entryIds.join(","),
  ].join("|");
}

function normalizeLineageAnomaly(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const out = { code: text(r.code) || "unknown" };
  for (const key of ["entryId", "reference", "conflictId", "bundleId", "message"]) {
    const value = text(r[key]);
    if (value) out[key] = value;
  }
  const entryIds = sortUniqueStrings(r.entryIds);
  if (entryIds.length) out.entryIds = entryIds;
  return out;
}

function compareLineageAnomalies(a, b) {
  const byId = compareText(anomalyIdentity(a), anomalyIdentity(b));
  if (byId !== 0) return byId;
  return compareText(stableJson(a), stableJson(b));
}

function normalizeLineageSnapshot(raw) {
  const nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  const rawChain = Array.isArray(raw.chain) ? raw.chain : [];
  const chain = rawChain
    .map((item) => (typeof item === "string" ? text(item) : text(item?.entryId)))
    .filter(Boolean);
  const headEntryId = firstNonEmptyText(raw.headEntryId);
  const headNode = headEntryId
    ? nodes.find((n) => n && typeof n === "object" && text(n.entryId ?? n.entry_id) === headEntryId) ?? null
    : null;
  const headChainNode = headEntryId
    ? rawChain.find((c) => c && typeof c === "object" && text(c.entryId) === headEntryId) ?? null
    : null;
  const originRaw = raw.origin && typeof raw.origin === "object" ? raw.origin : {};
  const statsRaw = raw.stats && typeof raw.stats === "object" ? raw.stats : {};
  const anomalies = asArray(raw.anomalies).map(normalizeLineageAnomaly).sort(compareLineageAnomalies);
  return {
    lineageId: text(raw.lineageId),
    addressKey: firstNonEmptyText(raw.addressKey),
    subject: firstNonEmptyText(raw.subject),
    headEntryId,
    headStatus: firstNonEmptyText(raw.headStatus, headNode?.status, headChainNode?.status),
    headHarness: firstNonEmptyText(raw.headHarness, headNode?.sourceHarness, headNode?.source_harness, headChainNode?.sourceHarness) || "unknown",
    crossHarness: Boolean(raw.crossHarness),
    harnesses: sortUniqueStrings(raw.harnesses),
    hops: countOf(raw.hops),
    origin: {
      kind: firstNonEmptyText(originRaw.kind),
      entryId: firstNonEmptyText(originRaw.entryId),
      harness: firstNonEmptyText(originRaw.harness) || "unknown",
      external: Boolean(originRaw.external),
    },
    stats: {
      nodes: countOf(statsRaw.nodes),
      active: countOf(statsRaw.active),
      superseded: countOf(statsRaw.superseded),
      expired: countOf(statsRaw.expired),
      transferredEntries: countOf(statsRaw.transferredEntries),
      conflictResolutions: countOf(statsRaw.conflictResolutions),
      openConflicts: countOf(statsRaw.openConflicts),
      anomalies: countOf(statsRaw.anomalies),
    },
    chain,
    anomalies,
  };
}

function extractLineageItems(raw, side) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    if (Array.isArray(raw.lineages)) return raw.lineages;
    if (Array.isArray(raw.chains)) return raw.chains;
    if (raw.lineage && typeof raw.lineage === "object" && !Array.isArray(raw.lineage)) return [raw.lineage];
  }
  diffInvalid(`${side} 必须是 lineage 数组、{lineages}、{chains} 或 {lineage}`);
  return [];
}

function normalizeLineageInput(raw, side) {
  const items = extractLineageItems(raw, side);
  const seen = new Set();
  const list = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      diffInvalid(`${side} 第 ${i} 项必须是 lineage 对象`, { side, index: i });
    }
    const lineageId = text(item.lineageId);
    if (!lineageId) diffInvalid(`${side} 第 ${i} 项缺少 lineageId`, { side, index: i });
    if (seen.has(lineageId)) diffInvalid(`${side} 中 lineageId 重复：${lineageId}`, { side, lineageId });
    seen.add(lineageId);
    list.push(normalizeLineageSnapshot(item));
  }
  return list;
}

function flattenLineageAnomaly(snapshot, anomaly) {
  return {
    lineageId: snapshot.lineageId,
    addressKey: snapshot.addressKey,
    subject: snapshot.subject,
    ...anomaly,
  };
}

function compareFlatAnomalies(a, b) {
  return (
    compareText(a.code, b.code) ||
    compareText(a.addressKey, b.addressKey) ||
    compareText(a.entryId, b.entryId) ||
    compareText(a.subject, b.subject) ||
    compareText(a.lineageId, b.lineageId) ||
    compareText(a.reference, b.reference) ||
    compareText(a.conflictId, b.conflictId) ||
    compareText(a.bundleId, b.bundleId) ||
    compareText((a.entryIds ?? []).join(","), (b.entryIds ?? []).join(",")) ||
    compareText(stableJson(a), stableJson(b))
  );
}

function countByAnomalyCode(rows) {
  const out = {};
  for (const code of rows.map((row) => row.code).sort(compareText)) {
    out[code] = (out[code] ?? 0) + 1;
  }
  return out;
}

/**
 * Deterministic diff between two memory lineage snapshots.
 */
export function diffMemoryLineages(before, after, { now = Date.now() } = {}) {
  const ts = Number(now) || Date.now();
  const beforeList = normalizeLineageInput(before, "before").sort((a, b) => compareText(a.lineageId, b.lineageId));
  const afterList = normalizeLineageInput(after, "after").sort((a, b) => compareText(a.lineageId, b.lineageId));
  const beforeMap = new Map(beforeList.map((item) => [item.lineageId, item]));
  const afterMap = new Map(afterList.map((item) => [item.lineageId, item]));

  const added = [];
  const removed = [];
  const changed = [];
  const unchanged = [];
  const allIds = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort(compareText);

  for (const lineageId of allIds) {
    const b = beforeMap.get(lineageId) ?? null;
    const a = afterMap.get(lineageId) ?? null;
    if (!b) {
      added.push(a);
      continue;
    }
    if (!a) {
      removed.push(b);
      continue;
    }
    const changedFields = [];
    const headChanged =
      b.headEntryId !== a.headEntryId ||
      b.headStatus !== a.headStatus ||
      b.headHarness !== a.headHarness;
    if (headChanged) changedFields.push("head");
    const crossHarnessChanged =
      b.crossHarness !== a.crossHarness ||
      stableJson(b.harnesses) !== stableJson(a.harnesses);
    if (crossHarnessChanged) changedFields.push("crossHarness");
    if (stableJson(b.origin) !== stableJson(a.origin)) changedFields.push("origin");
    const entriesChanged = stableJson(b.chain) !== stableJson(a.chain);
    if (entriesChanged) changedFields.push("entries");
    const beforeAnomalyIds = new Set(b.anomalies.map(anomalyIdentity));
    const afterAnomalyIds = new Set(a.anomalies.map(anomalyIdentity));
    const anomaliesOpened = a.anomalies.filter((anomaly) => !beforeAnomalyIds.has(anomalyIdentity(anomaly)));
    const anomaliesResolved = b.anomalies.filter((anomaly) => !afterAnomalyIds.has(anomalyIdentity(anomaly)));
    if (anomaliesOpened.length > 0 || anomaliesResolved.length > 0) changedFields.push("anomalies");
    if (stableJson(b.stats) !== stableJson(a.stats)) changedFields.push("stats");
    if (changedFields.length === 0) {
      unchanged.push(lineageId);
      continue;
    }
    const beforeSet = new Set(b.chain);
    const afterSet = new Set(a.chain);
    changed.push({
      lineageId,
      addressKey: a.addressKey ?? b.addressKey,
      subject: a.subject ?? b.subject,
      changedFields,
      headChanged,
      fromHeadEntryId: b.headEntryId,
      toHeadEntryId: a.headEntryId,
      crossHarnessChanged,
      entriesAdded: a.chain.filter((id) => !beforeSet.has(id)),
      entriesRemoved: b.chain.filter((id) => !afterSet.has(id)),
      anomaliesOpened,
      anomaliesResolved,
      before: b,
      after: a,
    });
  }

  // Global anomaly flow includes chains that appeared or disappeared entirely.
  const opened = [];
  const resolved = [];
  for (const snapshot of afterList) {
    const beforeSnapshot = beforeMap.get(snapshot.lineageId) ?? null;
    const beforeIds = new Set((beforeSnapshot?.anomalies ?? []).map(anomalyIdentity));
    for (const anomaly of snapshot.anomalies) {
      if (!beforeIds.has(anomalyIdentity(anomaly))) opened.push(flattenLineageAnomaly(snapshot, anomaly));
    }
  }
  for (const snapshot of beforeList) {
    const afterSnapshot = afterMap.get(snapshot.lineageId) ?? null;
    const afterIds = new Set((afterSnapshot?.anomalies ?? []).map(anomalyIdentity));
    for (const anomaly of snapshot.anomalies) {
      if (!afterIds.has(anomalyIdentity(anomaly))) resolved.push(flattenLineageAnomaly(snapshot, anomaly));
    }
  }
  opened.sort(compareFlatAnomalies);
  resolved.sort(compareFlatAnomalies);

  const overview = (list) => ({
    chains: list.length,
    anomalies: list.reduce((sum, item) => sum + item.anomalies.length, 0),
    crossHarnessChains: list.filter((item) => item.crossHarness).length,
  });

  return {
    schema: MEMORY_LINEAGE_DIFF_SCHEMA,
    asOf: ts,
    before: overview(beforeList),
    after: overview(afterList),
    summary: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      unchanged: unchanged.length,
      anomaliesOpened: opened.length,
      anomaliesResolved: resolved.length,
      headChanges: changed.filter((item) => item.headChanged).length,
      crossHarnessChanges: changed.filter((item) => item.crossHarnessChanged).length,
      byAnomalyOpened: countByAnomalyCode(opened),
      byAnomalyResolved: countByAnomalyCode(resolved),
    },
    added,
    removed,
    changed,
    unchanged,
    anomalies: { opened, resolved },
  };
}
