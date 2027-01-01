// ── Work Narrative → deterministic agent context pack (work-narrative-context/1)
//
// The context pack is a pure projection of one narrative + its event stream:
// no wall clock, no model calls, no uncited state assertions. Every list item
// carries event ids or source refs, and trimming is a documented priority order
// enforced against a deterministic weighted-character token estimate.

import crypto from "node:crypto";
import { WorkNarrativeError, sortEvents, formatEvidenceItem } from "./work-narrative.js";
import { memoryRetrievalMarkdownLine } from "./collab-memory.js";

export const WORK_NARRATIVE_CONTEXT_SCHEMA = "work-narrative-context/1";
export const WORK_NARRATIVE_CONTEXT_MARKDOWN_SCHEMA = "work-narrative-context-markdown/1";
export const DEFAULT_CONTEXT_TOKEN_BUDGET = 2400;
export const MIN_CONTEXT_TOKEN_BUDGET = 300;
export const MAX_CONTEXT_TOKEN_BUDGET = 12000;

// Highest → lowest value. Trimming removes from the END of this list first.
export const CONTEXT_TRIM_PRIORITY = Object.freeze([
  "narrative",
  "nextActions",
  "blockers",
  "decisions",
  "openQuestions",
  "standards",
  "evidence",
  "memoryKnowledge",
  "evidenceRefs",
]);

const INEFFECTIVE_STANDARD_STATUSES = new Set(["draft", "pending", "proposed", "rejected", "superseded", "archived", "deprecated"]);
const RESOLVED_STATUSES = new Set(["resolved", "closed", "answered", "done", "completed", "dismissed"]);

function nonEmpty(v) {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function uniqueStrings(list) {
  const out = [];
  const seen = new Set();
  for (const item of list ?? []) {
    const s = nonEmpty(typeof item === "string" ? item : item?.ref ?? item?.value);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function normalizeTokenBudget(raw) {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_CONTEXT_TOKEN_BUDGET;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_CONTEXT_TOKEN_BUDGET;
  return Math.min(MAX_CONTEXT_TOKEN_BUDGET, Math.max(MIN_CONTEXT_TOKEN_BUDGET, Math.trunc(n)));
}

/** Deterministic weighted-character token estimate (CJK ≈ 1, Latin ≈ 0.25). */
export function estimateContextTokens(text) {
  let weighted = 0;
  for (const ch of String(text ?? "")) {
    const code = ch.codePointAt(0) ?? 0;
    weighted += code <= 0x7f ? 0.25 : code <= 0x7ff ? 0.5 : 1;
  }
  return Math.ceil(weighted);
}

export function normalizeContextProfile({
  role = null,
  harness = null,
  profileId = null,
  profileVersion = null,
  tenantId = null,
  profileFallback = null,
  language = null,
} = {}) {
  const explicitProfile = nonEmpty(profileId);
  return {
    role: nonEmpty(role) ?? "agent",
    harness: nonEmpty(harness) ?? "unspecified",
    profileId: explicitProfile ?? "system-default",
    profileVersion: nonEmpty(profileVersion) ?? "1",
    tenantId: nonEmpty(tenantId) ?? "default",
    profileFallback: typeof profileFallback === "boolean" ? profileFallback : !explicitProfile,
    ...(nonEmpty(language) ? { language: nonEmpty(language) } : {}),
  };
}

function normalizeEvidence(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (item === null || item === undefined) continue;
    if (typeof item === "string") {
      out.push({ kind: "note", label: "证据", value: item });
      continue;
    }
    if (typeof item !== "object") continue;
    out.push({
      kind: String(item.kind ?? "evidence"),
      label: String(item.label ?? item.kind ?? "证据"),
      value: String(item.value ?? item.command ?? ""),
      ...(item.outputTail ? { outputTail: String(item.outputTail) } : {}),
    });
  }
  return out;
}

function stableValue(v) {
  if (Array.isArray(v)) return v.map(stableValue);
  if (v && typeof v === "object") {
    const out = {};
    for (const key of Object.keys(v).sort()) out[key] = stableValue(v[key]);
    return out;
  }
  return v;
}

function stableStringify(v) {
  return JSON.stringify(stableValue(v));
}

function eventKindOf(ev) {
  return String(ev?.kind ?? "").toLowerCase();
}

function eventMeta(ev) {
  return ev?.meta && typeof ev.meta === "object" && !Array.isArray(ev.meta) ? ev.meta : {};
}

function itemCitations(ev) {
  const refs = uniqueStrings(Array.isArray(ev?.refs) ? ev.refs : []);
  const eventId = nonEmpty(ev?.eventId);
  return {
    eventIds: eventId ? [eventId] : [],
    refs,
    sourceRefs: uniqueStrings([eventId ? `ev:${eventId}` : null, ...refs]),
  };
}

function isResolvedMeta(ev, raw = null) {
  const status = String(raw?.status ?? eventMeta(ev).status ?? "").toLowerCase();
  return RESOLVED_STATUSES.has(status);
}

function extractCitedList({ events, metadataList = [], kindMatcher, metaTypeMatcher = null, labelKey = "text" }) {
  const items = [];
  const seen = new Set();
  const push = (text, citations, extra = {}) => {
    const t = nonEmpty(text);
    if (!t) return;
    if (!citations.eventIds.length && !citations.sourceRefs.length && !citations.refs.length) return;
    const key = `${t}|${citations.eventIds.join(",")}|${citations.sourceRefs.join(",")}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ [labelKey]: t, ...extra, eventIds: citations.eventIds, refs: citations.refs, sourceRefs: citations.sourceRefs });
  };
  for (const ev of events) {
    const kind = eventKindOf(ev);
    const metaType = String(eventMeta(ev).type ?? "").toLowerCase();
    const kindHit = kindMatcher(kind);
    const metaHit = metaTypeMatcher ? metaTypeMatcher(metaType) : false;
    if (!kindHit && !metaHit) continue;
    if (isResolvedMeta(ev)) continue;
    const citations = itemCitations(ev);
    push(eventMeta(ev).text ?? ev.title ?? kind, citations, {
      ...(nonEmpty(ev.actor) ? { actor: ev.actor } : {}),
      ...(Number.isFinite(Number(ev.occurredAt)) ? { occurredAt: Number(ev.occurredAt) } : {}),
    });
  }
  for (const raw of Array.isArray(metadataList) ? metadataList : []) {
    if (raw === null || raw === undefined) continue;
    const obj = typeof raw === "string" ? { text: raw } : typeof raw === "object" ? raw : null;
    if (!obj) continue;
    if (String(obj.status ?? "").toLowerCase() && RESOLVED_STATUSES.has(String(obj.status).toLowerCase())) continue;
    const text = obj.text ?? obj.title ?? obj.question ?? obj.summary ?? (typeof raw === "string" ? raw : null);
    const eventIds = uniqueStrings([obj.eventId, ...(Array.isArray(obj.eventIds) ? obj.eventIds : [])]);
    const refs = uniqueStrings([obj.sourceRef, ...(Array.isArray(obj.refs) ? obj.refs : []), ...(Array.isArray(obj.sourceRefs) ? obj.sourceRefs : [])]);
    const sourceRefs = uniqueStrings([...eventIds.map((id) => `ev:${id}`), ...refs]);
    push(text, { eventIds, refs, sourceRefs }, {
      ...(nonEmpty(obj.actor) ? { actor: obj.actor } : {}),
      ...(Number.isFinite(Number(obj.occurredAt)) ? { occurredAt: Number(obj.occurredAt) } : {}),
    });
  }
  return items;
}

function normalizeStandard(raw, citations) {
  if (raw === null || raw === undefined) return null;
  let id = null;
  let version = null;
  let status = "active";
  let sourceRef = null;
  let appliesTo = null;
  if (typeof raw === "string") {
    const m = raw.trim().match(/^([^@#\s]+)(?:[@#](.+))?$/);
    if (!m) return null;
    id = m[1];
    version = m[2] ?? null;
  } else if (typeof raw === "object") {
    id = nonEmpty(raw.id) ?? nonEmpty(raw.standardId) ?? nonEmpty(raw.name);
    version = raw.effectiveVersion ?? raw.version ?? raw.contentHash ?? raw.hash ?? null;
    status = String(raw.status ?? "active").toLowerCase();
    sourceRef = nonEmpty(raw.sourceRef) ?? nonEmpty(raw.ref) ?? null;
    appliesTo = Array.isArray(raw.appliesTo) ? raw.appliesTo.map(String).filter(Boolean) : nonEmpty(raw.appliesTo) ? [raw.appliesTo] : null;
  }
  if (!id) return null;
  if (INEFFECTIVE_STANDARD_STATUSES.has(status)) return null;
  if (!version) return null;
  const refs = uniqueStrings([...(citations?.refs ?? []), sourceRef, `standard:${id}`]);
  const sourceRefs = uniqueStrings([...(citations?.sourceRefs ?? []), sourceRef, `standard:${id}@${version}`]);
  return {
    id,
    effectiveVersion: String(version),
    status: "effective",
    sourceRef: sourceRef ?? `standard:${id}`,
    ...(appliesTo ? { appliesTo } : { eligibleForContext: true }),
    eventIds: citations?.eventIds ?? [],
    refs,
    sourceRefs,
  };
}

function standardsCatalogIndex(catalog) {
  if (!catalog) return null;
  const map = new Map();
  const add = (item) => {
    if (!item || typeof item !== "object") return;
    const id = nonEmpty(item.id) ?? nonEmpty(item.standardId);
    if (id) map.set(id, item);
  };
  if (Array.isArray(catalog)) {
    for (const item of catalog) add(item);
  } else if (catalog instanceof Map) {
    for (const item of catalog.values()) add(item);
  } else if (typeof catalog === "object") {
    for (const item of Object.values(catalog)) add(item);
  }
  return map;
}

function resolveStandardsFromCatalog(standards, standardsCatalog) {
  const index = standardsCatalogIndex(standardsCatalog);
  if (!index) return standards;
  const resolved = [];
  for (const s of standards) {
    const entry = index.get(s.id);
    if (!entry) {
      resolved.push(s);
      continue;
    }
    const status = String(entry.status ?? "effective").toLowerCase();
    if (INEFFECTIVE_STANDARD_STATUSES.has(status)) continue;
    const activeVersion = nonEmpty(entry.activeVersion) ?? nonEmpty(entry.effectiveVersion) ?? nonEmpty(entry.version);
    if (!activeVersion) {
      resolved.push(s);
      continue;
    }
    const sourceRef = nonEmpty(entry.sourceRef) ?? s.sourceRef;
    resolved.push({
      ...s,
      effectiveVersion: String(activeVersion),
      status: "effective",
      sourceRef,
      versionSource: "registry",
      sourceRefs: uniqueStrings([...s.sourceRefs, `standard:${s.id}@${activeVersion}`, sourceRef]),
    });
  }
  return resolved.sort((a, b) => a.id.localeCompare(b.id));
}

export function extractStandards({ narrative, events, standardsCatalog = null }) {
  const picked = new Map(); // id -> standard (latest effectiveVersion wins deterministically)
  const add = (raw, citations) => {
    const s = normalizeStandard(raw, citations);
    if (!s) return;
    const prev = picked.get(s.id);
    if (!prev || String(s.effectiveVersion).localeCompare(String(prev.effectiveVersion)) >= 0) picked.set(s.id, s);
  };
  const meta = narrative.metadata && typeof narrative.metadata === "object" ? narrative.metadata : {};
  for (const raw of Array.isArray(meta.standards) ? meta.standards : []) {
    add(raw, { eventIds: [], refs: [narrative.narrativeId], sourceRefs: [`narrative:${narrative.narrativeId}`] });
  }
  for (const ev of events) {
    const citations = itemCitations(ev);
    const m = eventMeta(ev);
    for (const raw of Array.isArray(m.standards) ? m.standards : []) add(raw, citations);
    const k = eventKindOf(ev);
    if (k.includes("standard")) {
      add({
        id: m.standardId ?? ev.sourceRef ?? ev.eventId,
        version: m.effectiveVersion ?? m.version ?? m.contentHash,
        status: m.status ?? "active",
        sourceRef: ev.sourceRef ?? null,
      }, citations);
    }
    for (const ref of Array.isArray(ev.refs) ? ev.refs : []) {
      const s = String(ref);
      if (/^standard:/i.test(s)) add(s.replace(/^standard:/i, ""), citations);
      else if (/^(spec|blueprint):/i.test(s)) add(s, citations);
    }
    for (const evd of Array.isArray(ev.evidence) ? ev.evidence : []) {
      if (!evd || typeof evd !== "object") continue;
      const kind = String(evd.kind ?? evd.label ?? "").toLowerCase();
      if (!kind.includes("standard")) continue;
      const explicitId = nonEmpty(evd.standardId) ?? nonEmpty(evd.id);
      const explicitVersion = nonEmpty(evd.effectiveVersion) ?? nonEmpty(evd.version);
      if (!explicitId && !explicitVersion) {
        // Only a bare `value` is acceptable when it is an explicit id@version reference;
        // hashes or version strings alone are not standard identifiers.
        if (typeof evd.value === "string" && evd.value.includes("@")) add(evd.value, citations);
        continue;
      }
      add({
        id: explicitId ?? evd.value,
        version: explicitVersion ?? evd.value,
        sourceRef: evd.sourceRef ?? null,
      }, citations);
    }
  }
  return resolveStandardsFromCatalog([...picked.values()].sort((a, b) => a.id.localeCompare(b.id)), standardsCatalog);
}

function citationFromRaw(raw, defaultKind) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    const ref = raw.trim();
    if (!ref) return null;
    return { kind: defaultKind, ref, title: null, eventIds: [] };
  }
  if (typeof raw !== "object") return null;
  const ref = nonEmpty(raw.ref) ?? nonEmpty(raw.id) ?? nonEmpty(raw.value);
  if (!ref) return null;
  return {
    kind: defaultKind,
    ref,
    title: nonEmpty(raw.title) ?? nonEmpty(raw.label) ?? null,
    eventIds: uniqueStrings([raw.eventId, ...(Array.isArray(raw.eventIds) ? raw.eventIds : [])]),
  };
}

function extractMemoryKnowledge({ narrative, events }) {
  const map = new Map();
  const add = (citation, eventId = null) => {
    if (!citation) return;
    const key = `${citation.kind}:${citation.ref}`;
    const prev = map.get(key) ?? { kind: citation.kind, ref: citation.ref, title: citation.title ?? null, eventIds: [] };
    prev.title = prev.title ?? citation.title ?? null;
    prev.eventIds = uniqueStrings([...prev.eventIds, ...citation.eventIds, ...(eventId ? [eventId] : [])]);
    map.set(key, prev);
  };
  const meta = narrative.metadata && typeof narrative.metadata === "object" ? narrative.metadata : {};
  for (const raw of Array.isArray(meta.memoryCitations) ? meta.memoryCitations : []) add(citationFromRaw(raw, "memory"));
  for (const raw of Array.isArray(meta.knowledgeCitations) ? meta.knowledgeCitations : []) add(citationFromRaw(raw, "knowledge"));
  for (const ev of events) {
    const eventId = nonEmpty(ev.eventId);
    for (const ref of Array.isArray(ev.refs) ? ev.refs : []) {
      const s = String(ref).trim();
      if (/^(memory|mem|fd-memory):/i.test(s)) add({ kind: "memory", ref: s, title: null, eventIds: eventId ? [eventId] : [] }, eventId);
      else if (/^(knowledge|doc|document|library):/i.test(s)) add({ kind: "knowledge", ref: s, title: null, eventIds: eventId ? [eventId] : [] }, eventId);
    }
    for (const evd of Array.isArray(ev.evidence) ? ev.evidence : []) {
      if (!evd) continue;
      const kind = String(evd.kind ?? evd.label ?? "").toLowerCase();
      const value = String(evd.value ?? evd.ref ?? evd.command ?? "").trim();
      if (!value) continue;
      if (kind.includes("memory") || /^(memory|mem|fd-memory):/i.test(value)) {
        add({ kind: "memory", ref: /^(memory|mem|fd-memory):/i.test(value) ? value : `memory:${value}`, title: nonEmpty(evd.label), eventIds: eventId ? [eventId] : [] }, eventId);
      } else if (kind.includes("knowledge") || kind.includes("doc") || /^(knowledge|doc|document|library):/i.test(value)) {
        add({ kind: "knowledge", ref: /^(knowledge|doc|document|library):/i.test(value) ? value : `knowledge:${value}`, title: nonEmpty(evd.label), eventIds: eventId ? [eventId] : [] }, eventId);
      }
    }
  }
  const memory = [];
  const knowledge = [];
  for (const c of [...map.values()].sort((a, b) => `${a.kind}:${a.ref}`.localeCompare(`${b.kind}:${b.ref}`))) {
    const item = { kind: c.kind, ref: c.ref, ...(c.title ? { title: c.title } : {}), eventIds: c.eventIds, sourceRefs: uniqueStrings([...(c.eventIds ?? []).map((id) => `ev:${id}`), c.ref]) };
    if (c.kind === "memory") memory.push(item);
    else knowledge.push(item);
  }
  return { memory, knowledge };
}

function nextActionsFrom(narrative, sourceRefs) {
  const meta = narrative.metadata && typeof narrative.metadata === "object" ? narrative.metadata : {};
  const out = [];
  const seen = new Set();
  const push = (text, refs = sourceRefs) => {
    const t = nonEmpty(text);
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push({ text: t, sourceRefs: refs });
  };
  const raw = String(narrative.nextAction ?? "").trim();
  if (raw) {
    for (const part of raw.split(/\n|[；;]+/)) push(part);
  }
  for (const item of Array.isArray(meta.nextActions) ? meta.nextActions : []) {
    if (typeof item === "string") push(item);
    else if (item && typeof item === "object") {
      const refs = uniqueStrings([
        ...(item.eventId ? [`ev:${item.eventId}`] : []),
        ...(Array.isArray(item.sourceRefs) ? item.sourceRefs : []),
        ...(Array.isArray(item.refs) ? item.refs : []),
        ...(item.sourceRef ? [item.sourceRef] : []),
      ]);
      if (!refs.length) continue;
      push(item.text ?? item.title, refs);
    }
  }
  return out;
}

function mergeExtraCitations(base, extra) {
  const map = new Map();
  const put = (c) => {
    if (!c || typeof c !== "object") return;
    const kind = String(c.kind ?? "memory").trim() || "memory";
    const ref = nonEmpty(c.ref);
    if (!ref) return;
    const key = `${kind}:${ref}`;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...c, kind, ref, eventIds: uniqueStrings(Array.isArray(c.eventIds) ? c.eventIds : []) });
      return;
    }
    map.set(key, {
      ...prev,
      ...c,
      title: prev.title ?? c.title ?? null,
      eventIds: uniqueStrings([...(prev.eventIds ?? []), ...(Array.isArray(c.eventIds) ? c.eventIds : [])]),
      sourceRefs: uniqueStrings([...(prev.sourceRefs ?? []), ...(Array.isArray(c.sourceRefs) ? c.sourceRefs : [])]),
    });
  };
  const baseList = Array.isArray(base) ? base : [...(base?.memory ?? []), ...(base?.knowledge ?? [])];
  for (const c of baseList) put(c);
  for (const c of Array.isArray(extra) ? extra : []) put(c);
  return {
    memory: [...map.values()].filter((c) => c.kind === "memory").sort((a, b) => a.ref.localeCompare(b.ref)),
    knowledge: [...map.values()].filter((c) => c.kind === "knowledge").sort((a, b) => a.ref.localeCompare(b.ref)),
  };
}

function buildCore({ narrative, events, profile, tokenBudget, standardsCatalog = null, extraCitations = [], memoryRetrieval = null }) {
  const meta = narrative.metadata && typeof narrative.metadata === "object" ? narrative.metadata : {};
  const sorted = sortEvents(events);
  const narrativeId = String(narrative.narrativeId ?? "").trim();
  const lastEventSeq = sorted.reduce((m, e) => Math.max(m, Number(e.seq ?? 0) || 0), 0);
  const lastSeq = Number.isFinite(Number(narrative.lastSeq)) ? Math.max(Number(narrative.lastSeq), lastEventSeq) : lastEventSeq;
  const updatedAt = Number(narrative.updatedAt ?? 0) || 0;
  const sourceWatermark = `seq:${lastSeq}:updatedAt:${updatedAt}`;
  const sourceRefs = uniqueStrings([
    narrativeId,
    ...(Array.isArray(meta.refs) ? meta.refs : []),
  ]);
  const provenance = {
    narrativeId,
    kind: narrative.kind ?? null,
    subjectId: narrative.subjectId ?? null,
    sourceRefs,
    sourceUpdatedAt: meta.sourceUpdatedAt ?? updatedAt,
    sourceVersion: meta.sourceVersion ?? null,
    fingerprint: meta.fingerprint ?? null,
  };
  const nextActions = nextActionsFrom(narrative, sourceRefs);
  const blockers = extractCitedList({
    events: sorted,
    metadataList: meta.blockers,
    kindMatcher: (k) => k.includes("block"),
    metaTypeMatcher: (t) => t === "blocker" || t === "blocked",
    labelKey: "text",
  });
  if (String(narrative.status ?? "").toLowerCase() === "blocked") {
    blockers.unshift({
      text: narrative.summary || narrative.title || "叙事处于 blocked 状态",
      eventIds: [],
      refs: sourceRefs,
      sourceRefs,
    });
  }
  const decisions = extractCitedList({
    events: sorted,
    metadataList: meta.decisions,
    kindMatcher: (k) => (k.includes("decision") && !k.includes("request")) || k.includes("approval") || k.includes("approved"),
    metaTypeMatcher: (t) => t === "decision" || t === "approval" || t === "approved",
    labelKey: "text",
  });
  const openQuestions = extractCitedList({
    events: sorted,
    metadataList: meta.openQuestions,
    kindMatcher: (k) => k.includes("question") || k.includes("unresolved") || k.includes("attention") || k.includes("decision_request"),
    metaTypeMatcher: (t) => t === "question" || t === "open_question" || t === "decision_request" || t === "attention",
    labelKey: "question",
  });
  const standards = extractStandards({ narrative, events: sorted, standardsCatalog });
  const citations = mergeExtraCitations(extractMemoryKnowledge({ narrative, events: sorted }), extraCitations);
  const narrativeEvidence = normalizeEvidence(narrative.evidence).map((e) => ({
    ...e,
    sourceRefs: sourceRefs.slice(0, 4),
  }));
  const citedEventIds = uniqueStrings([
    ...(Array.isArray(meta.evidenceEventIds) ? meta.evidenceEventIds : []),
    ...decisions.flatMap((x) => x.eventIds),
    ...blockers.flatMap((x) => x.eventIds),
    ...openQuestions.flatMap((x) => x.eventIds),
    ...standards.flatMap((x) => x.eventIds),
    ...citations.memory.flatMap((x) => x.eventIds),
    ...citations.knowledge.flatMap((x) => x.eventIds),
  ]);
  const title = String(narrative.title ?? "").trim() || `叙事 ${narrativeId}`;
  return {
    schema: WORK_NARRATIVE_CONTEXT_SCHEMA,
    narrativeId,
    narrativeKind: narrative.kind ?? null,
    title,
    objective: String(narrative.objective ?? "").trim(),
    stage: String(narrative.phase ?? narrative.status ?? "unknown").trim() || "unknown",
    status: String(narrative.status ?? "unknown").trim(),
    statusSummary: String(narrative.summary ?? "").trim(),
    sourceWatermark,
    version: "ctxv:0000000000000000",
    ...(profile.language ? { language: profile.language } : {}),
    profile,
    provenance,
    nextActions,
    blockers,
    decisions,
    openQuestions,
    standards,
    evidence: narrativeEvidence,
    evidenceEventIds: citedEventIds,
    citations: {
      memory: citations.memory,
      knowledge: citations.knowledge,
    },
    ...(memoryRetrieval ? { memoryRetrieval } : {}),
    budget: {
      tokenBudget,
      estimatedTokens: 0,
      trimmed: false,
      dropped: {},
      measure: "weighted_chars_v1",
    },
  };
}

function syncMemoryRetrievalCounts(pack) {
  if (!pack?.memoryRetrieval) return;
  const memory = pack.citations?.memory ?? [];
  const knowledge = pack.citations?.knowledge ?? [];
  pack.memoryRetrieval = {
    ...pack.memoryRetrieval,
    counts: { memory: memory.length, knowledge: knowledge.length, total: memory.length + knowledge.length },
    refs: { memory: memory.map((c) => c.ref), knowledge: knowledge.map((c) => c.ref) },
  };
}

function trimOnceInner(pack) {
  const b = pack.budget.dropped;
  const citationList = () => [...pack.citations.memory, ...pack.citations.knowledge];
  if (pack.evidenceEventIds.length) {
    pack.evidenceEventIds.pop();
    b.evidenceRefs = (b.evidenceRefs || 0) + 1;
    return true;
  }
  if (citationList().length) {
    if (pack.citations.memory.length) pack.citations.memory.pop();
    else pack.citations.knowledge.pop();
    b.memoryKnowledge = (b.memoryKnowledge || 0) + 1;
    return true;
  }
  if (pack.evidence.length) {
    pack.evidence.pop();
    b.evidence = (b.evidence || 0) + 1;
    return true;
  }
  if (pack.standards.length) {
    pack.standards.pop();
    b.standards = (b.standards || 0) + 1;
    return true;
  }
  if (pack.openQuestions.length) {
    pack.openQuestions.pop();
    b.openQuestions = (b.openQuestions || 0) + 1;
    return true;
  }
  if (pack.decisions.length) {
    pack.decisions.pop();
    b.decisions = (b.decisions || 0) + 1;
    return true;
  }
  if (pack.blockers.length) {
    pack.blockers.pop();
    b.blockers = (b.blockers || 0) + 1;
    return true;
  }
  if (pack.nextActions.length) {
    pack.nextActions.pop();
    b.nextActions = (b.nextActions || 0) + 1;
    return true;
  }
  return false;
}

function trimOnce(pack) {
  const changed = trimOnceInner(pack);
  if (changed) syncMemoryRetrievalCounts(pack);
  return changed;
}

function computeVersion(pack) {
  const { version: _v, budget, ...rest } = pack;
  const seed = stableStringify({ ...rest, budget: { tokenBudget: budget.tokenBudget, dropped: budget.dropped } });
  return `ctxv:${crypto.createHash("sha256").update(seed).digest("hex").slice(0, 16)}`;
}

/**
 * Build a deterministic context pack for one narrative.
 * Same (narrative, events, profile, tokenBudget) → byte-identical pack + markdown.
 */
export function buildContextPack({
  narrative,
  events = [],
  role = null,
  harness = null,
  tokenBudget = undefined,
  profileId = null,
  profileVersion = null,
  tenantId = null,
  profileFallback = null,
  profileConfig = null,
  language = null,
  standardsCatalog = null,
  extraCitations = [],
  memoryRetrieval = null,
} = {}) {
  if (!narrative || typeof narrative !== "object") {
    throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "buildContextPack requires narrative");
  }
  const explicitLanguage = nonEmpty(language) ?? nonEmpty(profileConfig?.context?.language);
  const rawBudget = tokenBudget === undefined || tokenBudget === null || tokenBudget === ""
    ? (profileConfig?.context?.tokenBudget ?? DEFAULT_CONTEXT_TOKEN_BUDGET)
    : tokenBudget;
  const budget = normalizeTokenBudget(rawBudget);
  const profile = normalizeContextProfile({ role, harness, profileId, profileVersion, tenantId, profileFallback, language: explicitLanguage });
  const pack = buildCore({ narrative, events, profile, tokenBudget: budget, standardsCatalog, extraCitations, memoryRetrieval });
  if (profileConfig) pack.profileSource = profile.profileFallback ? "system-default" : "store";
  const fits = (p) => {
    const placeholderPack = {
      ...p,
      version: "ctxv:0000000000000000",
      budget: { ...p.budget, estimatedTokens: 99999 },
    };
    return Math.max(
      estimateContextTokens(JSON.stringify(placeholderPack)),
      estimateContextTokens(renderContextPackMarkdown(placeholderPack)),
    ) <= budget;
  };
  let guard = 0;
  while (!fits(pack) && guard < 5000) {
    if (!trimOnce(pack)) break;
    guard += 1;
  }
  // Minimal pack still over budget (extreme small budget / huge objective):
  // truncate the long narrative prose deterministically.
  if (!fits(pack)) {
    let guard2 = 0;
    while (!fits(pack) && guard2 < 200) {
      if (pack.objective.length > 40) pack.objective = pack.objective.slice(0, Math.max(40, Math.floor(pack.objective.length * 0.8)));
      else if (pack.statusSummary.length > 40) pack.statusSummary = pack.statusSummary.slice(0, Math.max(40, Math.floor(pack.statusSummary.length * 0.8)));
      else if (pack.title.length > 40) pack.title = pack.title.slice(0, 40);
      else break;
      pack.budget.trimmed = true;
      guard2 += 1;
    }
  }
  pack.budget.trimmed = Object.values(pack.budget.dropped).some((n) => Number(n) > 0) || pack.budget.trimmed;
  const measure = (p) => {
    const placeholderPack = {
      ...p,
      version: "ctxv:0000000000000000",
      budget: { ...p.budget, estimatedTokens: 99999 },
    };
    return Math.max(
      estimateContextTokens(JSON.stringify(placeholderPack)),
      estimateContextTokens(renderContextPackMarkdown(placeholderPack)),
    );
  };
  pack.version = computeVersion(pack);
  let guard3 = 0;
  while (measure(pack) > budget && guard3 < 200) {
    if (!trimOnce(pack)) break;
    pack.budget.trimmed = true;
    pack.version = computeVersion(pack);
    guard3 += 1;
  }
  pack.budget.estimatedTokens = measure(pack);
  return pack;
}

function listBlock(lines, items, render, noneLabel = "- 无") {
  if (!items.length) {
    lines.push(noneLabel);
    return;
  }
  for (const item of items) lines.push(`- ${render(item)}`);
}

export function renderContextPackMarkdown(pack) {
  if (!pack || typeof pack !== "object") throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "renderContextPackMarkdown requires pack");
  const en = (pack.language ?? pack.profile?.language ?? "zh-CN") === "en";
  const T = en
    ? {
        title: "Agent context pack",
        schema: "schema",
        profile: "profile",
        objective: "Objective",
        empty: "(empty)",
        stage: "Stage",
        source: "Source",
        nextActions: "Next actions",
        blockers: "Blockers",
        decisions: "Decisions",
        openQuestions: "Open questions",
        standards: "Effective standards",
        evidence: "Current evidence",
        evidenceRefs: "Evidence event refs",
        memory: "Memory citations",
        knowledge: "Knowledge citations",
        memoryRetrieval: "Long-term memory & knowledge retrieval",
        budget: "Budget & trimming",
        none: "- none",
        priority: "Priority (high→low)",
        dropped: "Trimmed counts",
        noneValue: "none",
      }
    : {
        title: "智能体上下文包",
        schema: "schema",
        profile: "profile",
        objective: "目标",
        empty: "（空）",
        stage: "阶段",
        source: "来源",
        nextActions: "下一步",
        blockers: "阻塞",
        decisions: "决策",
        openQuestions: "未决问题",
        standards: "适用标准（生效版本）",
        evidence: "当前证据",
        evidenceRefs: "证据事件引用",
        memory: "记忆引用",
        knowledge: "知识引用",
        memoryRetrieval: "长期记忆与知识检索",
        budget: "预算与裁剪",
        none: "- 无",
        priority: "优先级（高→低）",
        dropped: "裁剪计数",
        noneValue: "无",
      };
  const lines = [
    en ? `# ${T.title}: ${pack.title}` : `# ${T.title}：${pack.title}`,
    "",
    `> ${T.schema} ${pack.schema} · narrativeId ${pack.narrativeId} · version ${pack.version} · watermark ${pack.sourceWatermark}`,
    `> ${T.profile} ${pack.profile.profileId}@${pack.profile.profileVersion} · role ${pack.profile.role} · harness ${pack.profile.harness} · language ${pack.language ?? "zh-CN"}${pack.profile.profileFallback ? " · profileFallback=true" : ""}`,
    "",
    `## ${T.objective}`,
    pack.objective || T.empty,
    "",
    `## ${T.stage}`,
    `- stage: ${pack.stage} · status: ${pack.status}${pack.statusSummary ? ` · ${pack.statusSummary}` : ""}`,
    `- ${T.source}${en ? ": " : "："}${pack.provenance.sourceRefs.join(" ") || pack.narrativeId}`,
    "",
  ];
  const section = (title, items, render) => {
    if (!items.length) return;
    lines.push(`## ${title}`);
    listBlock(lines, items, render, T.none);
    lines.push("");
  };
  section(T.nextActions, pack.nextActions, (a) => `${a.text} [${en ? "source" : "来源"} ${a.sourceRefs.join(" ")}]`);
  section(T.blockers, pack.blockers, (b) => `${b.text} [${b.sourceRefs.join(" ")}]`);
  section(T.decisions, pack.decisions, (d) => `${d.text} [${d.sourceRefs.join(" ")}]`);
  section(T.openQuestions, pack.openQuestions, (q) => `${q.question} [${q.sourceRefs.join(" ")}]`);
  section(T.standards, pack.standards, (s) => `${s.id}@${s.effectiveVersion} · ${s.sourceRef} [${s.sourceRefs.join(" ")}]`);
  section(T.evidence, pack.evidence, (e) => `${formatEvidenceItem(e)} [${e.sourceRefs.join(" ")}]`);
  if (pack.evidenceEventIds.length) {
    lines.push(`## ${T.evidenceRefs}`, pack.evidenceEventIds.map((id) => `[ev:${id}]`).join(" "), "");
  }
  section(T.memory, pack.citations.memory, (c) => `${c.ref}${c.title ? ` · ${c.title}` : ""}${c.eventIds.length ? ` [${c.eventIds.map((id) => `ev:${id}`).join(" ")}]` : ""}`);
  section(T.knowledge, pack.citations.knowledge, (c) => `${c.ref}${c.title ? ` · ${c.title}` : ""}${c.eventIds.length ? ` [${c.eventIds.map((id) => `ev:${id}`).join(" ")}]` : ""}`);
  if (pack.memoryRetrieval) {
    lines.push(`## ${T.memoryRetrieval}`, memoryRetrievalMarkdownLine(pack), "");
  }
  lines.push(
    `## ${T.budget}`,
    `- tokenBudget ${pack.budget.tokenBudget} · estimatedTokens ${pack.budget.estimatedTokens} · trimmed ${pack.budget.trimmed ? "true" : "false"}`,
    `- ${T.priority}${en ? ": " : "："}${CONTEXT_TRIM_PRIORITY.join(" > ")}`,
    `- ${T.dropped}${en ? ": " : "："}${Object.entries(pack.budget.dropped).filter(([, v]) => Number(v) > 0).map(([k, v]) => `${k}=${v}`).join(" ") || T.noneValue}`,
    "",
  );
  return `${lines.join("\n").trimEnd()}\n`;
}

/** Load a narrative from PG and return its context pack + markdown. */
export async function loadNarrativeContext({
  store,
  narrativeId,
  standardsStore = null,
  memoryStore = null,
  memoryAdapters = null,
  memoryActor = null,
  withMemoryRetrieval = false,
  memoryProfileId = null,
  memoryProfileVersion = null,
  ...opts
} = {}) {
  if (!store) throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "loadNarrativeContext requires store");
  const id = String(narrativeId ?? "").trim();
  if (!id) throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "narrativeId 必填");
  const narrative = await store.getNarrative(id);
  if (!narrative) {
    throw new WorkNarrativeError("WORK_NARRATIVE_NOT_FOUND", `narrative 不存在：${id}`, { narrativeId: id });
  }
  const events = await store.listEvents(id, { limit: 5000 });
  let standardsCatalog = opts.standardsCatalog ?? null;
  if (!standardsCatalog && standardsStore && typeof standardsStore.getEffectiveStandardsByIds === "function") {
    const referenced = extractStandards({ narrative, events }).map((s) => s.id);
    if (referenced.length) {
      standardsCatalog = await standardsStore.getEffectiveStandardsByIds(referenced);
    }
  }
  let extraCitations = [];
  let memoryRetrieval = null;
  let memoryAudit = null;
  if (withMemoryRetrieval) {
    const { retrieveMemoryKnowledge } = await import("./collab-memory-service.js");
    const tenantId = String(
      opts.tenantId ?? opts.profileConfig?.tenantId ?? narrative.metadata?.tenantId ?? "default",
    ).trim() || "default";
    const retrieval = await retrieveMemoryKnowledge({
      store: memoryStore,
      tenantId,
      narrative,
      actor: memoryActor,
      profileId: memoryProfileId ?? opts.profileId ?? null,
      profileVersion: memoryProfileVersion ?? opts.profileVersion ?? null,
      adapters: memoryAdapters ?? {},
      log: Boolean(memoryStore),
    });
    extraCitations = retrieval.citations;
    // Keep the pack deterministic: volatile audit ids live in memoryAudit, not
    // inside the content-addressed context pack.
    const { retrievalId: _rid, audited: _audited, auditError: _auditError, ...stableDescriptor } = retrieval.descriptor;
    memoryRetrieval = stableDescriptor;
    memoryAudit = retrieval.descriptor.audited
      ? { retrievalId: retrieval.descriptor.retrievalId ?? null, audited: true }
      : { retrievalId: null, audited: false, ...(retrieval.descriptor.auditError ? { auditError: retrieval.descriptor.auditError } : {}) };
  }
  const pack = buildContextPack({ narrative, events, ...opts, standardsCatalog, extraCitations, memoryRetrieval });
  return { pack, markdown: renderContextPackMarkdown(pack), ...(withMemoryRetrieval ? { memoryAudit } : {}) };
}

/** Prompt/system-context block injected into harness sessions + work cards. */
export function buildNarrativeHarnessPromptSection(pack) {
  const p = pack?.pack?.schema === WORK_NARRATIVE_CONTEXT_SCHEMA
    ? pack.pack
    : pack?.schema === WORK_NARRATIVE_CONTEXT_SCHEMA
      ? pack
      : null;
  if (!p) return "";
  const en = (p.language ?? "zh-CN") === "en";
  return [
    en ? "## Long-term collaboration context pack (read before starting)" : "## 智能体长期协作上下文包（开工前必读）",
    "",
    renderContextPackMarkdown(p).trimEnd(),
    "",
    en
      ? `Write-back requirement: append this round's progress, blockers and decisions to the same narrative \`${p.narrativeId}\` (cite evidence and effective standard versions; do not start a parallel narrative). If the workspace conflicts with this pack, trust the authoritative ledger + reproducible evidence and record the conflict.`
      : "写回要求：把本轮进展、阻塞、决策写回同一叙事 `" + p.narrativeId + "`（引用证据与标准版本，不要另起叙事）；如果发现上下文与当前工作区不一致，以权威台账和复现证据为准并记录冲突。",
  ].join("\n");
}

/** Compact reference embedded into run-card/1 for harness/executor evidence. */
export function contextPackRef(pack) {
  if (!pack || pack.schema !== WORK_NARRATIVE_CONTEXT_SCHEMA) return null;
  return {
    schema: WORK_NARRATIVE_CONTEXT_SCHEMA,
    narrativeId: pack.narrativeId,
    contextPackVersion: pack.version,
    sourceWatermark: pack.sourceWatermark,
    tokenBudget: pack.budget.tokenBudget,
    role: pack.profile.role,
    harness: pack.profile.harness,
    profileId: pack.profile.profileId,
    profileVersion: pack.profile.profileVersion,
    objective: pack.objective,
    stage: pack.stage,
    nextActions: pack.nextActions.map((a) => a.text),
    decisions: pack.decisions.map((d) => d.text),
    evidenceEventIds: pack.evidenceEventIds,
  };
}

function synthGoalEvent(goal, round, ev, idx) {
  const goalId = goal?.goalId ?? "goal";
  const roundNumber = round?.roundNumber ?? 0;
  const type = String(ev?.type ?? ev?.kind ?? "event");
  const occurredAt = Number(ev?.at ?? ev?.ts ?? ev?.occurredAt ?? goal?.updatedAt ?? round?.updatedAt ?? 0) || 0;
  return {
    eventId: `goal:${goalId}:round:${roundNumber}:${type}:${idx}`,
    narrativeId: `goal:${goalId}`,
    kind: type,
    severity: type.includes("red") || type.includes("fail") || type.includes("block") ? "error" : "info",
    title: String(ev?.note ?? ev?.reason ?? ev?.title ?? type).slice(0, 300),
    body: String(ev?.note ?? ev?.reason ?? ""),
    evidence: [],
    refs: [`goal:${goalId}`, `round:${round?.roundId ?? roundNumber}`],
    actor: "goal-loop",
    source: "goal_loop",
    sourceRef: `${goalId}:r${roundNumber}`,
    occurredAt,
    meta: { type, ...(ev && typeof ev === "object" ? ev : {}) },
  };
}

/**
 * Deterministic context pack for the Goal Loop goal narrative (`goal:<goalId>`),
 * built from goal + current round without I/O (for run-card injection).
 */
export function buildGoalRoundContext({ goal, round = {}, role = "worker", harness = null, tokenBudget = DEFAULT_CONTEXT_TOKEN_BUDGET } = {}) {
  const contract = goal?.contract ?? {};
  const goalId = String(goal?.goalId ?? "goal");
  const narrativeId = `goal:${goalId}`;
  const candidates = Array.isArray(contract.candidates) ? contract.candidates : [];
  const candidate = round?.candidate ?? candidates.find((c) => c.id === round?.candidateId) ?? {};
  const candidateId = candidate.id ?? round?.candidateId ?? null;
  const rounds = Array.isArray(goal?.rounds) ? goal.rounds : [];
  const events = [];
  const history = Array.isArray(round?.events) ? round.events.slice(-12) : [];
  for (let i = 0; i < history.length; i += 1) {
    events.push(synthGoalEvent(goal, round, history[i], i));
  }
  if (candidateId) {
    events.push({
      eventId: `goal:${goalId}:candidate:${candidateId}:selected`,
      narrativeId,
      kind: "candidate_selected",
      severity: "info",
      title: `本轮候选：${candidate.title ?? candidateId}`,
      body: String(candidate.description ?? ""),
      evidence: (Array.isArray(candidate.evidence) ? candidate.evidence : []).slice(0, 6).map((value) => ({ kind: "candidate_evidence", label: "候选证据", value: String(value) })),
      refs: [`goal:${goalId}`, `candidate:${candidateId}`],
      actor: "goal-loop",
      source: "goal_loop",
      sourceRef: `${goalId}:candidate:${candidateId}`,
      occurredAt: Number(goal?.updatedAt ?? round?.updatedAt ?? 0) || 0,
      meta: { candidateId },
    });
  }
  const narrative = {
    schema: "work-narrative/1",
    narrativeId,
    kind: "goal",
    subjectId: goalId,
    title: `目标：${contract.title ?? goalId}`,
    objective: String(contract.objective ?? ""),
    status: goal?.status ?? "active",
    phase: round?.status ?? (round?.roundNumber ? `round_${round.roundNumber}` : "ready_for_round"),
    summary: `目标 ${contract.title ?? goalId}${round?.roundNumber ? ` · 第 ${round.roundNumber} 轮` : ""}${candidate.title ? ` · 候选 ${candidate.title}` : ""}`,
    nextAction: candidate.title
      ? `推进候选：${candidate.title}`
      : Array.isArray(contract.candidates) && contract.candidates.length
        ? "开始下一轮候选"
        : "等待候选",
    evidence: (Array.isArray(contract.definitionOfDone) ? contract.definitionOfDone : []).slice(0, 4).map((v) => ({ kind: "definition_of_done", label: "完成定义", value: String(v) })),
    metadata: {
      refs: [`goal:${goalId}`, `round:${round?.roundId ?? round?.roundNumber ?? 0}`, ...(candidateId ? [`candidate:${candidateId}`] : [])],
      sourceUpdatedAt: goal?.updatedAt ?? round?.updatedAt ?? 0,
      standards: Array.isArray(contract.standards) ? contract.standards : [],
      memoryCitations: Array.isArray(contract.memoryCitations) ? contract.memoryCitations : [],
      knowledgeCitations: Array.isArray(contract.knowledgeCitations) ? contract.knowledgeCitations : [],
    },
    createdAt: Number(goal?.createdAt ?? 0) || 0,
    updatedAt: Number(goal?.updatedAt ?? round?.updatedAt ?? 0) || 0,
    lastSeq: events.length + rounds.length,
  };
  return buildContextPack({ narrative, events, role, harness, tokenBudget });
}
