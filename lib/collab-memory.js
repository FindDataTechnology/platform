// ── Long-term collaboration memory/knowledge writeback & retrieval core ─────
//
// Pure functions for O6 (`us-collab-memory-knowledge`):
//   · Normalize a verified narrative/profile digest into deterministic metadata
//     (digestId/narrativeId/eventIds/standardVersions/tenant/as_of).
//   · Derive stable local references (memory:collab:... / knowledge:collab:...)
//     plus adapter payloads for fd-memory (memory_write_page) and document
//     library adapters.
//   · Score tenant-scoped search candidates and build explicit retrieval
//     descriptors (ok | degraded | unavailable) — no adapter, no fabricated
//     memory: unavailable/degraded is always spelled out.
//
// IO lives in collab-memory-store.js / collab-memory-service.js; this module
// has zero network/PG dependencies and is fully unit-testable.

import crypto from "node:crypto";

export const COLLAB_MEMORY_WRITEBACK_SCHEMA = "collab-memory-writeback/1";
export const COLLAB_MEMORY_WRITEBACK_RESULT_SCHEMA = "collab-memory-writeback-result/1";
export const COLLAB_MEMORY_ENTRY_SCHEMA = "collab-memory-entry/1";
export const COLLAB_MEMORY_RETRIEVAL_SCHEMA = "collab-memory-retrieval/1";
export const COLLAB_MEMORY_DIGEST_SCHEMA = "collab-memory-digest/1";
export const COLLAB_MEMORY_TARGETS = Object.freeze(["memory", "knowledge"]);
export const MEMORY_WRITEBACK_CHANNELS = Object.freeze(["memory", "knowledge"]);
export const MEMORY_QUERY_DEFAULT_LIMIT = 5;
export const MEMORY_QUERY_MAX_LIMIT = 20;

export class CollabMemoryError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "CollabMemoryError";
    this.code = code;
    if (details !== null) this.details = details;
  }
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function uniqueStrings(list) {
  const out = [];
  const seen = new Set();
  for (const item of list ?? []) {
    const s = nonEmpty(typeof item === "string" ? item : item?.value ?? item?.ref);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

export function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = stableValue(value[key]);
    return out;
  }
  return value;
}

export function stableJson(value) {
  return JSON.stringify(stableValue(value));
}

export function sha256Hex(text) {
  return crypto.createHash("sha256").update(String(text ?? "")).digest("hex");
}

export function normalizeTenantId(raw, fallback = "default") {
  const value = nonEmpty(String(raw ?? "")) ?? fallback;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(value)) {
    throw new CollabMemoryError("COLLAB_MEMORY_INVALID", `tenantId 格式非法：${value}`, {
      fieldErrors: [{ path: "tenantId", code: "INVALID_TENANT", message: "tenantId 仅允许字母、数字、._:- 且长度 <= 64" }],
    });
  }
  return value;
}

export function normalizeTargets(raw) {
  const input = raw === undefined || raw === null || raw === ""
    ? COLLAB_MEMORY_TARGETS
    : Array.isArray(raw)
      ? raw
      : String(raw).split(",").map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const item of input) {
    const target = String(item ?? "").trim().toLowerCase();
    if (!COLLAB_MEMORY_TARGETS.includes(target)) {
      throw new CollabMemoryError("COLLAB_MEMORY_INVALID", `未知回写目标：${item}（允许 memory / knowledge）`, {
        fieldErrors: [{ path: "targets", code: "UNKNOWN_TARGET", message: `未知回写目标：${item}` }],
      });
    }
    if (!out.includes(target)) out.push(target);
  }
  if (!out.length) {
    throw new CollabMemoryError("COLLAB_MEMORY_INVALID", "targets 不能为空");
  }
  return COLLAB_MEMORY_TARGETS.filter((t) => out.includes(t));
}

export function memoryRefFor(tenantId, digestId) {
  return `memory:collab:${tenantId}:${digestId}`;
}

export function knowledgeRefFor(tenantId, digestId) {
  return `knowledge:collab:${tenantId}:${digestId}`;
}

export function refForTarget(target, tenantId, digestId) {
  return target === "knowledge" ? knowledgeRefFor(tenantId, digestId) : memoryRefFor(tenantId, digestId);
}

function firstHeading(text) {
  const line = String(text ?? "").split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
  return line.replace(/^#+\s*/, "").trim();
}

function extractEventIds(digest) {
  const ids = [];
  for (const raw of asArray(digest.eventIds ?? digest.event_ids)) {
    const id = nonEmpty(typeof raw === "string" ? raw : raw?.eventId ?? raw?.id);
    if (id) ids.push(id);
  }
  for (const raw of asArray(digest.citations)) {
    if (typeof raw === "string") {
      const s = raw.trim().replace(/^ev:/i, "");
      if (/^[A-Za-z0-9._:-]{3,}$/.test(s)) ids.push(s);
      continue;
    }
    const id = nonEmpty(raw?.eventId ?? raw?.event_id ?? raw?.id);
    if (id) ids.push(id);
  }
  return uniqueStrings(ids).sort();
}

function normalizeStandardVersion(raw) {
  if (!raw) return null;
  if (typeof raw === "string") {
    const s = raw.trim();
    return s || null;
  }
  if (typeof raw !== "object") return null;
  const id = nonEmpty(raw.id ?? raw.standardId ?? raw.name);
  const version = nonEmpty(raw.effectiveVersion ?? raw.version ?? raw.contentHash ?? raw.ref);
  if (id && version) return `${id}@${version}`;
  if (id) return id;
  if (version) return version;
  return null;
}

function extractStandardVersions(digest) {
  const raw = [
    ...asArray(digest.standardVersions ?? digest.standard_versions),
    ...asArray(digest.standards),
    ...asArray(digest.metadata?.standardVersions),
  ];
  return uniqueStrings(raw.map(normalizeStandardVersion).filter(Boolean)).sort();
}

function normalizeAsOf(digest, now) {
  const raw = digest.asOf ?? digest.as_of ?? digest.generatedAt ?? digest.createdAt ?? digest.to ?? digest.window?.to ?? null;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return Math.trunc(n > 1e12 ? n : n * 1000);
  const parsed = typeof raw === "string" ? Date.parse(raw) : Number.NaN;
  if (Number.isFinite(parsed)) return parsed;
  return Number(now);
}

/**
 * Normalize a digest (narrative digest / weekly / milestone / profile digest)
 * into a writeback-ready record with deterministic provenance metadata.
 */
export function normalizeDigest(digest, { tenantId = "default", now = Date.now() } = {}) {
  if (!digest || typeof digest !== "object" || Array.isArray(digest)) {
    throw new CollabMemoryError("COLLAB_MEMORY_INVALID", "digest 必须是对象");
  }
  const tenant = normalizeTenantId(tenantId ?? digest.tenantId ?? "default");
  if (nonEmpty(digest.tenantId) && nonEmpty(digest.tenantId) !== tenant) {
    throw new CollabMemoryError("COLLAB_MEMORY_INVALID", `digest.tenantId(${digest.tenantId}) 与请求租户(${tenant}) 不一致`, {
      fieldErrors: [{ path: "tenantId", code: "TENANT_MISMATCH", message: "digest 租户与请求租户不一致" }],
    });
  }
  const digestId = nonEmpty(digest.digestId ?? digest.digest_id);
  if (!digestId) {
    throw new CollabMemoryError("COLLAB_MEMORY_INVALID", "digestId 必填", {
      fieldErrors: [{ path: "digestId", code: "REQUIRED", message: "digestId 必填" }],
    });
  }
  const body = nonEmpty(digest.text ?? digest.body ?? digest.markdown ?? digest.summary);
  if (!body) {
    throw new CollabMemoryError("COLLAB_MEMORY_INVALID", `digest ${digestId} 缺少可回写正文（text/body）`, {
      fieldErrors: [{ path: "text", code: "REQUIRED", message: "text/body 必填" }],
    });
  }
  const profileId = nonEmpty(digest.profileId ?? digest.profile_id);
  const profileVersion = nonEmpty(digest.profileVersion ?? digest.profile_version);
  const narrativeId = nonEmpty(digest.narrativeId ?? digest.narrative_id ?? digest.subjectId)
    ?? (profileId ? `profile:${tenant}:${profileId}` : `digest:${digestId}`);
  const title = nonEmpty(digest.title) ?? firstHeading(body) ?? `持续工作摘要 ${digestId}`;
  const asOf = normalizeAsOf(digest, now);
  const asOfIso = new Date(asOf).toISOString();
  const eventIds = extractEventIds(digest);
  const standardVersions = extractStandardVersions(digest);
  const kind = nonEmpty(digest.kind) ?? nonEmpty(digest.period) ?? "digest";
  const sourceSchema = nonEmpty(digest.schema) ?? null;
  const metadata = {
    source: "work_narrative_digest",
    digestId,
    narrativeId,
    tenant,
    as_of: asOfIso,
    kind,
    eventIds,
    standardVersions,
    ...(profileId ? { profileId } : {}),
    ...(profileVersion ? { profileVersion } : {}),
    ...(sourceSchema ? { sourceSchema } : {}),
  };
  const contentSeed = stableJson({
    title,
    body,
    tenantId: tenant,
    narrativeId,
    digestId,
    eventIds,
    standardVersions,
    asOf,
    kind,
  });
  return {
    schema: COLLAB_MEMORY_DIGEST_SCHEMA,
    digestId,
    narrativeId,
    tenantId: tenant,
    title,
    body,
    kind,
    sourceSchema,
    asOf,
    asOfIso,
    eventIds,
    standardVersions,
    contentHash: sha256Hex(contentSeed),
    metadata,
    ...(profileId ? { profileId } : {}),
    ...(profileVersion ? { profileVersion } : {}),
  };
}

/** Build the adapter call payload for one target. */
export function buildWritePayload({ entry, target, ref, supersedes = [] }) {
  const targetRef = ref ?? refForTarget(target, entry.tenantId, entry.digestId);
  const metadata = {
    ...entry.metadata,
    target,
    localRef: targetRef,
    supersedes: uniqueStrings(supersedes),
  };
  if (target === "memory") {
    return {
      type: "note",
      title: entry.title,
      body: entry.body,
      tags: ["collab-digest", "work-narrative", `tenant:${entry.tenantId}`],
      metadata,
    };
  }
  return {
    title: entry.title,
    body: entry.body,
    tags: ["collab-digest", "work-narrative", `tenant:${entry.tenantId}`],
    metadata,
  };
}

/** Extract a stable external page/document reference from heterogeneous adapter results. */
export function extractExternalRef(result) {
  if (result === null || result === undefined) return null;
  if (typeof result === "string") return nonEmpty(result);
  if (typeof result !== "object") return null;
  const direct = [
    result.externalRef,
    result.external_ref,
    result.ref,
    result.path,
    result.url,
    result.documentId,
    result.docId,
    result.pageId,
    result.page_id,
    result.id,
  ];
  for (const value of direct) {
    const s = nonEmpty(typeof value === "string" ? value : null);
    if (s) return s;
  }
  if (result.page && typeof result.page === "object") return extractExternalRef(result.page);
  if (result.document && typeof result.document === "object") return extractExternalRef(result.document);
  return null;
}

/** Split text into deterministic search terms (lowercase, Latin words + CJK bigrams). */
export function extractQueryTerms(query) {
  const text = String(query ?? "").toLowerCase();
  const terms = new Set();
  for (const token of text.split(/[^a-z0-9\u4e00-\u9fff._:-]+/i)) {
    const t = token.trim();
    if (!t) continue;
    if (/^[a-z0-9._:-]+$/i.test(t)) {
      if (t.length >= 2) terms.add(t);
    } else {
      if (t.length >= 2) terms.add(t);
      const cjk = t.replace(/[^\u4e00-\u9fff]/g, "");
      for (let i = 0; i < cjk.length - 1; i += 1) terms.add(cjk.slice(i, i + 2));
    }
  }
  return [...terms].sort();
}

export function buildNarrativeQuery(narrative) {
  if (!narrative || typeof narrative !== "object") return "";
  return [
    narrative.title,
    narrative.objective,
    narrative.summary,
    narrative.nextAction,
    narrative.phase,
    narrative.status,
  ]
    .filter((v) => typeof v === "string" && v.trim())
    .join(" ")
    .slice(0, 1200);
}

/** Deterministic relevance score for one indexed entry. */
export function scoreEntry(entry, { query = "", terms = null, narrativeId = null } = {}) {
  if (!entry) return 0;
  let relevance = 0;
  if (narrativeId && entry.narrativeId === narrativeId) relevance += 1000;
  const haystack = [entry.title, entry.body, entry.narrativeId, ...(entry.metadata?.standardVersions ?? [])]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const q = String(query ?? "").trim().toLowerCase();
  if (q && haystack.includes(q)) relevance += 120;
  const list = Array.isArray(terms) ? terms : extractQueryTerms(query);
  for (const term of list) {
    if (haystack.includes(term)) relevance += Math.min(20, 2 + term.length);
  }
  // Recency is only a tie-breaker for relevant entries: an unrelated entry must
  // score 0 (not match just because it is recent).
  let score = relevance;
  if (entry.status === "superseded") score -= 500;
  const asOf = Number(entry.asOf ?? entry.createdAt ?? 0);
  if (relevance > 0 && Number.isFinite(asOf) && asOf > 0) score += Math.min(5, asOf / 1e13);
  return score;
}

export function rankEntries(entries, { query = "", narrativeId = null, limit = MEMORY_QUERY_DEFAULT_LIMIT } = {}) {
  const terms = extractQueryTerms(query);
  const scored = (Array.isArray(entries) ? entries : [])
    .map((entry) => ({ entry, score: scoreEntry(entry, { query, terms, narrativeId }) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const bt = Number(b.entry.asOf ?? b.entry.createdAt ?? 0);
      const at = Number(a.entry.asOf ?? a.entry.createdAt ?? 0);
      if (bt !== at) return bt - at;
      return `${a.entry.target}:${a.entry.digestId}`.localeCompare(`${b.entry.target}:${b.entry.digestId}`);
    });
  const n = Math.min(MEMORY_QUERY_MAX_LIMIT, Math.max(1, Number(limit) || MEMORY_QUERY_DEFAULT_LIMIT));
  return scored.slice(0, n).map((item) => ({ ...item.entry, score: item.score }));
}

/** Citation shape understood by work-narrative-context/1 (with extra provenance). */
export function entryToCitation(entry) {
  const source = entry.target === "memory" ? (entry.externalRef ? "fd-memory" : "fd-memory-local") : "document-library";
  return {
    kind: entry.target,
    ref: entry.ref,
    title: entry.title,
    eventIds: [],
    sourceRefs: uniqueStrings([
      entry.ref,
      entry.externalRef,
      ...(Array.isArray(entry.metadata?.eventIds) ? entry.metadata.eventIds.map((id) => `ev:${id}`) : []),
    ]),
    digestId: entry.digestId,
    narrativeId: entry.narrativeId,
    tenantId: entry.tenantId,
    asOf: entry.asOfIso ?? (Number.isFinite(Number(entry.asOf)) ? new Date(Number(entry.asOf)).toISOString() : null),
    standardVersions: Array.isArray(entry.metadata?.standardVersions) ? entry.metadata.standardVersions : [],
    source,
    ...(entry.externalRef ? { externalRef: entry.externalRef } : {}),
  };
}

export function uniqueCitations(citations) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(citations) ? citations : []) {
    if (!raw || typeof raw !== "object") continue;
    const kind = String(raw.kind ?? "").trim() || "memory";
    const ref = nonEmpty(raw.ref);
    if (!ref) continue;
    const key = `${kind}:${ref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...raw, kind, ref });
  }
  return out;
}

/**
 * Describe adapter/retrieval health. `sources` shape:
 *   { memory: {status, reason?}, knowledge: {status, reason?} }
 * status ∈ ok | degraded | unavailable.
 */
export function buildRetrievalDescriptor({
  tenantId,
  narrativeId = null,
  query = "",
  sources = {},
  citations = [],
  reason = null,
  degradedReason = null,
  counts = null,
} = {}) {
  const memory = sources.memory ?? { status: "unavailable", reason: "adapter_unconfigured" };
  const knowledge = sources.knowledge ?? { status: "unavailable", reason: "adapter_unconfigured" };
  const sourceStatuses = [memory.status, knowledge.status].map((s) => String(s ?? "unavailable"));
  const allOk = sourceStatuses.every((s) => s === "ok");
  const allUnavailable = sourceStatuses.every((s) => s === "unavailable");
  const memoryCitations = citations.filter((c) => c.kind === "memory");
  const knowledgeCitations = citations.filter((c) => c.kind === "knowledge");
  let status = allOk ? "ok" : allUnavailable && citations.length === 0 ? "unavailable" : "degraded";
  if (!allUnavailable) status = allOk ? "ok" : "degraded";
  const resolvedReason = reason ?? (status === "ok" ? null : degradedReason ?? (memory.reason && knowledge.reason ? `${memory.reason};${knowledge.reason}` : memory.reason ?? knowledge.reason ?? "degraded"));
  return {
    schema: COLLAB_MEMORY_RETRIEVAL_SCHEMA,
    tenantId,
    narrativeId,
    query: String(query ?? "").slice(0, 500),
    status,
    degraded: status !== "ok",
    available: status !== "unavailable",
    reason: resolvedReason,
    sources: { memory, knowledge },
    counts: counts ?? {
      memory: memoryCitations.length,
      knowledge: knowledgeCitations.length,
      total: citations.length,
    },
    refs: {
      memory: memoryCitations.map((c) => c.ref),
      knowledge: knowledgeCitations.map((c) => c.ref),
    },
  };
}

export function citationToRetrievalLog(descriptor, citations) {
  return {
    tenantId: descriptor.tenantId,
    narrativeId: descriptor.narrativeId,
    status: descriptor.status,
    reason: descriptor.reason,
    sources: descriptor.sources,
    memoryRefs: citations.filter((c) => c.kind === "memory").map((c) => c.ref),
    knowledgeRefs: citations.filter((c) => c.kind === "knowledge").map((c) => c.ref),
    resultCount: citations.length,
  };
}

export function memoryRetrievalMarkdownLine(pack) {
  const r = pack?.memoryRetrieval;
  if (!r) return null;
  const en = (pack.language ?? pack.profile?.language ?? "zh-CN") === "en";
  const src = r.sources ?? {};
  const srcText = Object.entries(src)
    .map(([k, v]) => `${k}=${v?.status ?? "unknown"}${v?.reason ? `(${v.reason})` : ""}`)
    .join(" · ");
  if (en) {
    return `- retrieval ${r.status}${r.degraded ? " · degraded=true" : ""}${r.reason ? ` · reason ${r.reason}` : ""} · ${srcText} · refs memory=${r.refs?.memory?.length ?? 0} knowledge=${r.refs?.knowledge?.length ?? 0}`;
  }
  return `- 检索 ${r.status}${r.degraded ? " · degraded=true" : ""}${r.reason ? ` · 原因 ${r.reason}` : ""} · ${srcText} · 引用 memory=${r.refs?.memory?.length ?? 0} knowledge=${r.refs?.knowledge?.length ?? 0}`;
}