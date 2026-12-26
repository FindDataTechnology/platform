// ── Capability precipitation (AI proposes candidates, humans/tests promote) ──
//
// Pure core for turning runtime observations into capability-ledger candidates:
//   · candidate normalization + deterministic identity (tenant/project/kind/name)
//   · reuse-first matching against existing ready capabilities
//   · idempotent evidence merging for repeated observations
//   · fail-closed promotion into a ready capability (contract/tests/sourceRefs)
//
// Promotion NEVER happens automatically: runtime only proposes `proposed`
// candidates. A candidate becomes `ready` only through an explicit promote
// call that passes the same normalization rules as the capability ledger.

import { createHash } from "node:crypto";
import {
  CAPABILITY_KINDS,
  normalizeCapability,
  rankReuseCandidates,
  CapabilityLedgerError,
} from "./capability-ledger.js";

export const CAPABILITY_CANDIDATE_SCHEMA = "capability-candidate/1";
export const CAPABILITY_CANDIDATE_AUDIT_SCHEMA = "capability-candidate-audit/1";
export const CAPABILITY_CANDIDATE_STATUSES = Object.freeze(["proposed", "promoted", "rejected"]);
export const CAPABILITY_CANDIDATE_SOURCES = Object.freeze(["runtime-unbound", "runtime-proposal", "manual"]);
export const CAPABILITY_CANDIDATE_RECOMMENDATIONS = Object.freeze(["adopt", "reuse", "merge"]);

export class CapabilityCandidateError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "CapabilityCandidateError";
    this.code = code;
    this.details = details;
  }
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,79}$/;
const CANDIDATE_ID_RE = /^cand:[a-f0-9]{16}$/;

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}
function text(v) {
  return typeof v === "string" ? v.trim() : "";
}
function numOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function uniqueStrings(values) {
  const out = [];
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    const s = text(value);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}
function sha256(value) {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}
function slug(value, max = 40) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max) || "item";
}
function nameKey(name) {
  return String(name ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function tokenCount(queryText) {
  return new Set(
    String(queryText ?? "")
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter((t) => t.length >= 2),
  ).size;
}

export function capabilityCandidateId({ tenantId = "default", projectId = "default", kind, name } = {}) {
  const digest = sha256({ tenantId: text(tenantId) || "default", projectId: text(projectId) || "default", kind: text(kind), name: nameKey(name) });
  return `cand:${digest.slice(0, 16)}`;
}

function suggestCapabilityId({ kind, name, suggestedCapabilityId }) {
  const explicit = text(suggestedCapabilityId);
  if (explicit && ID_RE.test(explicit)) return explicit;
  const base = `cap.${slug(kind || "tool", 12)}.${slug(name, 48)}`;
  if (ID_RE.test(base)) return base.slice(0, 80);
  const digest = sha256({ kind, name }).slice(0, 10);
  return `cap.${slug(kind || "tool", 12)}.${digest}`.slice(0, 80);
}

/**
 * Normalize one candidate proposal. `status` defaults to `proposed`; callers
 * that accept external JSON cannot bypass promotion rules because only the
 * store's explicit promote path can set `promoted`.
 */
export function normalizeCapabilityCandidate(raw = {}, { now = Date.now() } = {}) {
  if (!isPlainObject(raw)) {
    throw new CapabilityCandidateError("CANDIDATE_INVALID", "能力候选必须是对象");
  }
  const tenantId = text(raw.tenantId ?? raw.tenant_id) || "default";
  const projectId = text(raw.projectId ?? raw.project_id) || "default";
  const kind = text(raw.kind);
  if (!CAPABILITY_KINDS.includes(kind)) {
    throw new CapabilityCandidateError(
      "CANDIDATE_KIND_INVALID",
      `能力候选 kind '${kind || "(empty)"}' 不在允许范围（${CAPABILITY_KINDS.join(", ")}）`,
      { kind },
    );
  }
  const name = text(raw.name ?? raw.title ?? raw.atomId ?? raw.atom_id);
  if (!name) {
    throw new CapabilityCandidateError("CANDIDATE_NAME_MISSING", "能力候选必须有 name");
  }
  const contract = text(raw.contract ?? raw.summary);
  const sourceKindRaw = text(raw.sourceKind ?? raw.source_kind) || "manual";
  const sourceKind = CAPABILITY_CANDIDATE_SOURCES.includes(sourceKindRaw) ? sourceKindRaw : "manual";
  const sourceRef = text(raw.sourceRef ?? raw.source_ref) || null;
  const evidenceRefs = uniqueStrings([
    ...(Array.isArray(raw.evidenceRefs) ? raw.evidenceRefs : []),
    ...(Array.isArray(raw.evidence_refs) ? raw.evidence_refs : []),
    raw.evidenceRef ?? null,
    raw.evidence_ref ?? null,
  ]);
  if (evidenceRefs.length === 0) {
    throw new CapabilityCandidateError("CANDIDATE_EVIDENCE_MISSING", "能力候选必须带至少一条 evidenceRef");
  }
  const explicitId = text(raw.candidateId ?? raw.candidate_id);
  if (explicitId && !CANDIDATE_ID_RE.test(explicitId)) {
    throw new CapabilityCandidateError("CANDIDATE_ID_INVALID", `能力候选 id 非法：${explicitId}`);
  }
  const candidateId = explicitId || capabilityCandidateId({ tenantId, projectId, kind, name });
  const suggested = suggestCapabilityId({
    kind,
    name,
    suggestedCapabilityId: raw.suggestedCapabilityId ?? raw.suggested_capability_id ?? raw.capabilityId ?? raw.capability_id,
  });
  const statusRaw = text(raw.status) || "proposed";
  const status = CAPABILITY_CANDIDATE_STATUSES.includes(statusRaw) ? statusRaw : "proposed";
  const ts = numOr(now, Date.now());
  const createdAt = numOr(raw.createdAt ?? raw.created_at, ts);
  const updatedAt = Math.max(createdAt, numOr(raw.updatedAt ?? raw.updated_at, ts));
  const matches = Array.isArray(raw.ledgerMatches ?? raw.ledger_matches) ? (raw.ledgerMatches ?? raw.ledger_matches) : [];
  return {
    schema: CAPABILITY_CANDIDATE_SCHEMA,
    candidateId,
    fingerprint: sha256({ tenantId, projectId, kind, name: nameKey(name) }),
    tenantId,
    projectId,
    status,
    kind,
    name,
    suggestedCapabilityId: suggested,
    contract,
    tags: uniqueStrings(raw.tags),
    sourceRefs: uniqueStrings(raw.sourceRefs ?? raw.source_refs),
    tests: uniqueStrings(raw.tests),
    evidenceRefs,
    ledgerMatches: matches
      .filter((m) => isPlainObject(m) && text(m.id ?? m.capabilityId))
      .map((m) => ({
        id: text(m.id ?? m.capabilityId ?? m.capability_id),
        name: text(m.name) || null,
        kind: text(m.kind) || null,
        status: text(m.status) || "ready",
        score: Number(m.score ?? 0) || 0,
        reuseCount: Number(m.reuseCount ?? m.reuse_count ?? 0) || 0,
      })),
    recommendation: CAPABILITY_CANDIDATE_RECOMMENDATIONS.includes(text(raw.recommendation)) ? text(raw.recommendation) : "adopt",
    rationale: text(raw.rationale),
    sourceKind,
    sourceRef,
    changeId: text(raw.changeId ?? raw.change_id) || null,
    taskId: text(raw.taskId ?? raw.task_id) || null,
    sessionId: text(raw.sessionId ?? raw.session_id) || null,
    proposedBy: text(raw.proposedBy ?? raw.proposed_by) || "unknown",
    promotedCapabilityId: text(raw.promotedCapabilityId ?? raw.promoted_capability_id) || null,
    rejectionReason: text(raw.rejectionReason ?? raw.rejection_reason) || null,
    metadata: isPlainObject(raw.metadata) ? raw.metadata : {},
    createdAt,
    updatedAt,
  };
}

function ledgerMatchesFor(incoming, capabilities) {
  const query = [incoming.name, incoming.contract, incoming.suggestedCapabilityId, ...(incoming.tags ?? []), ...(incoming.sourceRefs ?? [])].join(" ");
  const ranked = rankReuseCandidates(capabilities ?? [], query, { limit: 5 });
  const tokens = Math.max(1, tokenCount(query));
  const matches = [];
  const exact = (capabilities ?? []).find((c) => c && (c.id === incoming.suggestedCapabilityId || (text(c.name).toLowerCase() === incoming.name.toLowerCase() && c.kind === incoming.kind)));
  if (exact) {
    matches.push({
      id: exact.id,
      name: exact.name ?? null,
      kind: exact.kind ?? null,
      status: exact.status ?? "draft",
      score: Math.max(tokens, ...ranked.filter((r) => r.id === exact.id).map((r) => r.score)),
      reuseCount: Number(exact.reuseCount ?? 0) || 0,
    });
  }
  for (const item of ranked) {
    if (matches.some((m) => m.id === item.id)) continue;
    matches.push({
      id: item.id,
      name: item.name ?? null,
      kind: item.kind ?? null,
      status: "ready",
      score: Number(item.score ?? 0) || 0,
      reuseCount: Number(item.reuseCount ?? 0) || 0,
    });
  }
  return { matches: matches.slice(0, 5), tokens };
}

function decideRecommendation({ incoming, matches, tokens, existing }) {
  if (existing?.status === "promoted" && existing.promotedCapabilityId) {
    return {
      recommendation: "reuse",
      rationale: `候选已晋升为 ${existing.promotedCapabilityId}，后续观测应直接复用该能力`,
    };
  }
  const exactReady = matches.find((m) => m.id === incoming.suggestedCapabilityId && m.status === "ready");
  if (exactReady) {
    return { recommendation: "reuse", rationale: `账本已存在同名 ready 能力 ${exactReady.id}，应优先复用` };
  }
  const exactExisting = matches.find((m) => m.id === incoming.suggestedCapabilityId && m.status !== "ready");
  if (exactExisting) {
    return { recommendation: "merge", rationale: `账本已存在 ${exactExisting.status} 状态能力 ${exactExisting.id}，应先合并补齐证据再评审` };
  }
  const top = matches.find((m) => m.status === "ready");
  if (top && (top.score >= 2 || top.score / tokens >= 0.5)) {
    return { recommendation: "reuse", rationale: `高度相似既有 ready 能力 ${top.id}（score=${top.score}），优先复用而非新建` };
  }
  return { recommendation: "adopt", rationale: "未找到高相似既有 ready 能力，可作为新能力候选沉淀" };
}

function mergeStrings(a, b) {
  return uniqueStrings([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]);
}

/**
 * Merge a newly observed proposal with an existing candidate row. Never
 * changes a promoted/rejected decision; evidence is accumulated idempotently.
 */
export function planCapabilityCandidateProposal({ existing = null, incoming, capabilities = [], now = Date.now() } = {}) {
  const ts = numOr(now, Date.now());
  const normalizedExisting = existing ? normalizeCapabilityCandidate(existing, { now: ts }) : null;
  const inc = normalizeCapabilityCandidate(incoming, { now: ts });
  const { matches, tokens } = ledgerMatchesFor(inc, capabilities);
  const decision = decideRecommendation({ incoming: inc, matches, tokens, existing: normalizedExisting });
  if (normalizedExisting) {
    const preservedStatus = normalizedExisting.status;
    const isDecided = preservedStatus === "promoted" || preservedStatus === "rejected";
    const merged = normalizeCapabilityCandidate(
      {
        ...normalizedExisting,
        ...(isDecided ? {} : { status: preservedStatus, rejectionReason: normalizedExisting.rejectionReason, promotedCapabilityId: normalizedExisting.promotedCapabilityId }),
        name: normalizedExisting.name,
        kind: normalizedExisting.kind,
        contract: normalizedExisting.contract || inc.contract,
        suggestedCapabilityId: normalizedExisting.suggestedCapabilityId,
        tags: mergeStrings(normalizedExisting.tags, inc.tags),
        sourceRefs: mergeStrings(normalizedExisting.sourceRefs, inc.sourceRefs),
        tests: mergeStrings(normalizedExisting.tests, inc.tests),
        evidenceRefs: mergeStrings(normalizedExisting.evidenceRefs, inc.evidenceRefs),
        ledgerMatches: matches,
        recommendation: isDecided ? (preservedStatus === "promoted" ? "reuse" : normalizedExisting.recommendation) : decision.recommendation,
        rationale: isDecided && preservedStatus === "promoted" ? decision.rationale : decision.rationale,
        sourceKind: normalizedExisting.sourceKind || inc.sourceKind,
        sourceRef: normalizedExisting.sourceRef || inc.sourceRef,
        changeId: normalizedExisting.changeId || inc.changeId,
        taskId: normalizedExisting.taskId || inc.taskId,
        sessionId: normalizedExisting.sessionId || inc.sessionId,
        proposedBy: normalizedExisting.proposedBy || inc.proposedBy,
        metadata: { ...(normalizedExisting.metadata ?? {}), ...(inc.metadata ?? {}) },
        createdAt: normalizedExisting.createdAt,
        updatedAt: ts,
      },
      { now: ts },
    );
    return { candidate: merged, duplicate: true, created: false };
  }
  const created = normalizeCapabilityCandidate(
    {
      ...inc,
      status: "proposed",
      ledgerMatches: matches,
      recommendation: decision.recommendation,
      rationale: decision.rationale,
      createdAt: ts,
      updatedAt: ts,
    },
    { now: ts },
  );
  return { candidate: created, duplicate: false, created: true };
}

function mountedEntryMap(assembly) {
  const map = new Map();
  const mounted = assembly?.runtime?.mounted ?? {};
  for (const items of Object.values(mounted)) {
    for (const entry of Array.isArray(items) ? items : []) {
      if (entry && typeof entry.id === "string") map.set(entry.id, entry);
    }
  }
  return map;
}

/**
 * Derive candidate proposals from the unbound atoms of a runtime assembly.
 * Unbound atoms are exactly the assembled capabilities that could not be
 * backed by a ready ledger capability — natural precipitation candidates.
 */
export function extractUnboundCapabilityProposals(assembly, { changeId = null, taskId = null, sessionId = null, evidenceRefs = [] } = {}) {
  const assemblyId = text(assembly?.assemblyId ?? assembly?.assembly_id) || null;
  const ledger = assembly?.persistentLayers?.capability?.ledger;
  const unbound = Array.isArray(ledger?.unbound) ? ledger.unbound : [];
  if (unbound.length === 0) return [];
  const mounted = mountedEntryMap(assembly);
  const selected = new Map();
  for (const item of Array.isArray(assembly?.capabilitySet?.selected) ? assembly.capabilitySet.selected : []) {
    if (item && typeof item.id === "string") selected.set(item.id, item);
  }
  const baseEvidence = uniqueStrings([...(Array.isArray(evidenceRefs) ? evidenceRefs : []), assemblyId ? `runtime-assembly:${assemblyId}` : null]);
  const proposals = [];
  for (const entry of unbound) {
    const atomId = text(entry?.atomId ?? entry?.atom_id ?? entry?.id);
    if (!atomId) continue;
    const mountedEntry = mounted.get(atomId) ?? {};
    const selectedEntry = selected.get(atomId) ?? {};
    const kindRaw = text(selectedEntry.kind ?? mountedEntry.kind) || "tool";
    const kind = CAPABILITY_KINDS.includes(kindRaw) ? kindRaw : "tool";
    const ref = text(mountedEntry.ref ?? selectedEntry.ref);
    const summary = text(mountedEntry.summary ?? selectedEntry.summary);
    proposals.push({
      kind,
      name: atomId,
      contract: summary || (ref ? `runtime capability ${atomId} from ${ref}` : ""),
      tags: ["runtime-unbound", kind],
      sourceRefs: uniqueStrings([ref, atomId]),
      sourceKind: "runtime-unbound",
      sourceRef: `runtime-assembly:${assemblyId ?? "unknown"}:${atomId}`,
      suggestedCapabilityId: `cap.auto.${atomId}`,
      changeId,
      taskId,
      sessionId,
      proposedBy: "runtime-session",
      evidenceRefs: baseEvidence.length > 0 ? baseEvidence : [atomId],
      metadata: { assemblyId, atomId, origin: "runtime-unbound" },
    });
  }
  return proposals;
}

/**
 * Extract optional structured capability proposals emitted by a harness turn
 * result (`result.capabilityProposals` or `result.capabilityCandidates`).
 * Invalid entries are returned in `errors` rather than throwing so runtime
 * audits never lose a completed turn over a malformed suggestion.
 */
export function extractRuntimeResultProposals(result, { changeId = null, taskId = null, sessionId = null, assemblyId = null, turnKey = null } = {}) {
  const rawList = Array.isArray(result?.capabilityProposals)
    ? result.capabilityProposals
    : Array.isArray(result?.capabilityCandidates)
      ? result.capabilityCandidates
      : [];
  const proposals = [];
  const errors = [];
  const baseEvidence = uniqueStrings([
    turnKey ? `runtime-turn:${turnKey}` : null,
    assemblyId ? `runtime-assembly:${assemblyId}` : null,
  ]);
  for (const [index, raw] of rawList.entries()) {
    if (!isPlainObject(raw)) {
      errors.push({ index, code: "CANDIDATE_INVALID", message: "proposal must be an object" });
      continue;
    }
    const evidenceRefs = uniqueStrings([
      ...(Array.isArray(raw.evidenceRefs) ? raw.evidenceRefs : []),
      ...baseEvidence,
    ]);
    proposals.push({
      ...raw,
      sourceKind: "runtime-proposal",
      sourceRef: text(raw.sourceRef) || (turnKey ? `runtime-turn:${turnKey}` : null),
      changeId: raw.changeId ?? changeId,
      taskId: raw.taskId ?? taskId,
      sessionId: raw.sessionId ?? sessionId,
      proposedBy: text(raw.proposedBy) || "runtime-session",
      evidenceRefs: evidenceRefs.length > 0 ? evidenceRefs : ["runtime-session"],
      metadata: { ...(isPlainObject(raw.metadata) ? raw.metadata : {}), assemblyId, turnKey, origin: "runtime-result" },
    });
  }
  return { proposals, errors };
}

/**
 * Build the ready capability payload from a candidate + promotion patch.
 * Delegates to normalizeCapability so contract/tests/sourceRefs and id/kind
 * validation stay single-sourced with the capability ledger.
 */
export function buildPromotedCapability(candidate, patch = {}, { now = Date.now() } = {}) {
  if (!isPlainObject(candidate) || !isPlainObject(patch)) {
    throw new CapabilityCandidateError("CANDIDATE_PROMOTE_INVALID", "晋升候选需要 candidate 与 patch 对象");
  }
  const status = text(candidate.status) || "proposed";
  if (status === "rejected") {
    throw new CapabilityCandidateError("CAPABILITY_CANDIDATE_REJECTED", `候选 ${candidate.candidateId ?? ""} 已被拒绝，不能晋升`);
  }
  const id = text(patch.capabilityId ?? patch.capability_id ?? patch.id) || text(candidate.suggestedCapabilityId ?? candidate.suggested_capability_id);
  if (!id) {
    throw new CapabilityCandidateError("CANDIDATE_SUGGESTED_ID_MISSING", "候选缺少 suggestedCapabilityId，晋升时需显式提供 capabilityId");
  }
  const raw = {
    id,
    kind: text(patch.kind) || text(candidate.kind),
    name: text(patch.name) || text(candidate.name),
    status: "ready",
    contract: text(patch.contract) || text(candidate.contract),
    owner: text(patch.owner) || "capability-candidate",
    version: text(patch.version) || "1",
    tags: uniqueStrings([...(Array.isArray(candidate.tags) ? candidate.tags : []), ...(Array.isArray(patch.tags) ? patch.tags : []), "promoted-from-candidate"]),
    sourceRefs: uniqueStrings([...(Array.isArray(candidate.sourceRefs) ? candidate.sourceRefs : []), ...(Array.isArray(patch.sourceRefs ?? patch.source_refs) ? (patch.sourceRefs ?? patch.source_refs) : [])]),
    tests: uniqueStrings([...(Array.isArray(candidate.tests) ? candidate.tests : []), ...(Array.isArray(patch.tests) ? patch.tests : [])]),
    metadata: {
      ...(isPlainObject(candidate.metadata) ? candidate.metadata : {}),
      ...(isPlainObject(patch.metadata) ? patch.metadata : {}),
      origin: "capability-candidate",
      candidateId: candidate.candidateId ?? null,
      evidenceRefs: uniqueStrings(candidate.evidenceRefs),
      promotedAt: numOr(now, Date.now()),
    },
  };
  try {
    return normalizeCapability(raw, { now: Math.max(numOr(now, Date.now()), numOr(candidate.createdAt, 0)) });
  } catch (err) {
    if (err instanceof CapabilityLedgerError) throw err;
    throw new CapabilityCandidateError("CAPABILITY_CANDIDATE_PROMOTE_INVALID", String(err?.message ?? err));
  }
}

export function buildCapabilityCandidateAudit(candidates = []) {
  const list = Array.isArray(candidates) ? candidates : [];
  const byStatus = {};
  const byKind = {};
  const byRecommendation = {};
  for (const s of CAPABILITY_CANDIDATE_STATUSES) byStatus[s] = 0;
  for (const k of CAPABILITY_KINDS) byKind[k] = 0;
  for (const r of CAPABILITY_CANDIDATE_RECOMMENDATIONS) byRecommendation[r] = 0;
  let withEvidence = 0;
  let withTests = 0;
  for (const cand of list) {
    if (!cand || typeof cand !== "object") continue;
    byStatus[cand.status] = (byStatus[cand.status] ?? 0) + 1;
    byKind[cand.kind] = (byKind[cand.kind] ?? 0) + 1;
    byRecommendation[cand.recommendation] = (byRecommendation[cand.recommendation] ?? 0) + 1;
    if (Array.isArray(cand.evidenceRefs) && cand.evidenceRefs.length > 0) withEvidence += 1;
    if (Array.isArray(cand.tests) && cand.tests.length > 0) withTests += 1;
  }
  const promoted = byStatus.promoted ?? 0;
  const rejected = byStatus.rejected ?? 0;
  return {
    schema: CAPABILITY_CANDIDATE_AUDIT_SCHEMA,
    total: list.length,
    proposed: byStatus.proposed ?? 0,
    promoted,
    rejected,
    byStatus,
    byKind,
    byRecommendation,
    evidenceCoverage: list.length > 0 ? Math.round((withEvidence / list.length) * 1000) / 1000 : null,
    promotionRate: list.length > 0 ? Math.round((promoted / list.length) * 1000) / 1000 : null,
    withTests,
    candidates: list.map((c) => ({
      candidateId: c.candidateId,
      tenantId: c.tenantId,
      projectId: c.projectId,
      status: c.status,
      kind: c.kind,
      name: c.name,
      suggestedCapabilityId: c.suggestedCapabilityId,
      recommendation: c.recommendation,
      evidenceCount: Array.isArray(c.evidenceRefs) ? c.evidenceRefs.length : 0,
      promotedCapabilityId: c.promotedCapabilityId ?? null,
      updatedAt: c.updatedAt ?? null,
    })),
  };
}

export function candidateStatuses() {
  return [...CAPABILITY_CANDIDATE_STATUSES];
}

export function candidateKinds() {
  return [...CAPABILITY_KINDS];
}