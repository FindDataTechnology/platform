// ── Multi-harness memory contract, writeback receipts & hygiene ─────────────
//
// The contract is harness-agnostic: a memory address never contains the harness
// name; harness only changes transport (live MCP vs prompt-injected pack) and
// is recorded as provenance on writes. Every harness receives the same bounded
// memory context pack for the same address; CDP has no MCP bridge, so its pack
// must arrive pre-rendered in the prompt and its writeback goes through the
// platform candidate/receipt API.
//
// Pure functions only. PG persistence lives in lib/harness-layer-store.js.

import crypto from "node:crypto";
import {
  annotateMemoryTemporal,
  isMemoryValidAt,
  parseMemoryAsOf,
} from "./memory-bitemporal.js";

export const HARNESS_MEMORY_CONTRACT_SCHEMA = "harness-memory-contract/1";
export const HARNESS_MEMORY_CANDIDATE_SCHEMA = "harness-memory-candidate/1";
export const HARNESS_MEMORY_RECEIPT_SCHEMA = "harness-memory-writeback-receipt/1";
export const HARNESS_MEMORY_HEALTH_SCHEMA = "harness-memory-health/1";
export const HARNESS_MEMORY_EVAL_SCHEMA = "harness-memory-eval/1";

export const MEMORY_KINDS = Object.freeze(["fact", "decision", "experience", "risk", "open_question", "handoff"]);
export const MEMORY_STATUSES = Object.freeze(["active", "superseded", "expired"]);
export const MEMORY_CANDIDATE_STATUSES = Object.freeze(["pending", "accepted", "rejected"]);
export const MEMORY_WRITEBACK_CHECKPOINTS = Object.freeze(["round_end", "gate", "archive"]);

export class HarnessMemoryError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "HarnessMemoryError";
    this.code = code;
    if (details) this.details = details;
  }
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function text(v) {
  return typeof v === "string" ? v.trim() : "";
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

export function stableJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`)
    .join(",")}}`;
}

function sha1(value) {
  return crypto.createHash("sha1").update(stableJson(value)).digest("hex");
}

/** Canonical memory address: harness never appears in the key. */
export function memoryAddress({
  tenantId = "default",
  projectId = "default",
  scope = "project",
} = {}) {
  const tenant = text(tenantId) || "default";
  const project = text(projectId) || "default";
  const sc = text(scope) || "project";
  return {
    tenantId: tenant,
    projectId: project,
    scope: sc,
    key: `hmem:${tenant}:${project}:${sc}`,
  };
}

export function normalizeMemorySource(raw = {}) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    harness: text(src.harness) || "unknown",
    role: text(src.role) || null,
    agentId: text(src.agentId ?? src.agent_id) || null,
    changeId: text(src.changeId ?? src.change_id) || null,
    narrativeId: text(src.narrativeId ?? src.narrative_id) || null,
    roundId: text(src.roundId ?? src.round_id) || null,
    taskId: text(src.taskId ?? src.task_id) || null,
  };
}

/**
 * Harness capability matrix. ACP-style harnesses can mount fd-memory MCP when
 * a role token exists; the CDP bridge drops mcpServers, so its pack must be
 * injected into the prompt and writes go through platform writeback.
 */
export function memoryTransportForHarness(harness = "") {
  const h = text(harness).toLowerCase();
  if (!h || h === "unknown") {
    return { harness: h || "unknown", liveMcp: false, promptInjection: true, platformWriteback: true, requiresRoleToken: false, reason: "prompt-fallback" };
  }
  if (h.includes("cdp")) {
    return { harness: h, liveMcp: false, promptInjection: true, platformWriteback: true, requiresRoleToken: false, reason: "cdp-bridge-no-mcp" };
  }
  if (["doubao-acp", "doubao", "claude", "codex", "acp", "claude-code", "codex-acp"].includes(h)) {
    return { harness: h, liveMcp: true, promptInjection: true, platformWriteback: true, requiresRoleToken: true, reason: "mcp-when-role-token-plus-prompt-pack" };
  }
  return { harness: h, liveMcp: false, promptInjection: true, platformWriteback: true, requiresRoleToken: false, reason: "unknown-harness-prompt-fallback" };
}

export function normalizeMemoryCandidate(raw = {}, { now = Date.now() } = {}) {
  const addr = memoryAddress({
    tenantId: raw.tenantId ?? raw.tenant_id,
    projectId: raw.projectId ?? raw.project_id,
    scope: raw.scope,
  });
  const kind = text(raw.kind);
  const title = text(raw.title);
  const body = text(raw.body ?? raw.text);
  const subject = text(raw.subject) || title;
  const evidenceRefs = uniqueStrings(raw.evidenceRefs ?? raw.evidence_refs ?? raw.evidence);
  const source = normalizeMemorySource(raw.source ?? raw);
  const tags = uniqueStrings(raw.tags);
  const confidenceRaw = Number(raw.confidence ?? 0.7);
  const confidence = Number.isFinite(confidenceRaw) ? Math.min(1, Math.max(0, confidenceRaw)) : 0.7;
  if (!MEMORY_KINDS.includes(kind)) {
    throw new HarnessMemoryError("MEMORY_KIND_INVALID", `kind 必须是 ${MEMORY_KINDS.join("/")}（实际 ${kind || "空"}）`);
  }
  if (!title || !body) throw new HarnessMemoryError("MEMORY_CONTENT_MISSING", "记忆候选必须包含 title 与 body");
  if (evidenceRefs.length === 0) throw new HarnessMemoryError("MEMORY_EVIDENCE_MISSING", "记忆候选必须带 evidenceRefs（无证据不写共享记忆）");
  const contentHash = sha1({ address: addr.key, kind, subject, title, body, confidence });
  const candidateId = text(raw.candidateId ?? raw.candidate_id) || `mc:${contentHash.slice(0, 16)}`;
  const lastVerifiedAt = Number(raw.lastVerifiedAt ?? raw.last_verified_at ?? now) || now;
  return {
    schema: HARNESS_MEMORY_CANDIDATE_SCHEMA,
    candidateId,
    address: addr,
    kind,
    subject,
    title,
    body,
    confidence,
    evidenceRefs,
    tags,
    source,
    contentHash,
    status: "pending",
    createdAt: Number(raw.createdAt ?? raw.created_at ?? now) || now,
    lastVerifiedAt,
  };
}

export function normalizeMemoryEntry(raw = {}, { now = Date.now() } = {}) {
  const addr = raw.address ?? memoryAddress({
    tenantId: raw.tenantId ?? raw.tenant_id,
    projectId: raw.projectId ?? raw.project_id,
    scope: raw.scope,
  });
  const kind = text(raw.kind) || "fact";
  const title = text(raw.title);
  const body = text(raw.body);
  const subject = text(raw.subject) || title;
  if (!title || !body) throw new HarnessMemoryError("MEMORY_CONTENT_MISSING", "记忆条目必须包含 title 与 body");
  const evidenceRefs = uniqueStrings(raw.evidenceRefs ?? raw.evidence_refs);
  const contentHash = text(raw.contentHash ?? raw.content_hash) || sha1({ address: addr.key, kind, subject, title, body, confidence: Number(raw.confidence ?? 0.7) });
  const entryId = text(raw.entryId ?? raw.entry_id) || `me:${contentHash.slice(0, 16)}`;
  const source = normalizeMemorySource(raw.source ?? raw);
  const createdAt = Number(raw.createdAt ?? raw.created_at ?? now) || now;
  const updatedAt = Number(raw.updatedAt ?? raw.updated_at ?? now) || now;
  const lastVerifiedAt = Number(raw.lastVerifiedAt ?? raw.last_verified_at ?? now) || now;
  const optionalTime = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  };
  const validFrom = optionalTime(raw.validFrom ?? raw.valid_from) ?? createdAt;
  const validTo = optionalTime(raw.validTo ?? raw.valid_to);
  const supersededAt = optionalTime(raw.supersededAt ?? raw.superseded_at);
  return {
    schema: HARNESS_MEMORY_CONTRACT_SCHEMA,
    entryId,
    tenantId: addr.tenantId,
    projectId: addr.projectId,
    scope: addr.scope,
    addressKey: addr.key,
    kind,
    subject,
    title,
    body,
    confidence: Number.isFinite(Number(raw.confidence)) ? Math.min(1, Math.max(0, Number(raw.confidence))) : 0.7,
    evidenceRefs,
    tags: uniqueStrings(raw.tags),
    source,
    contentHash,
    status: text(raw.status) || "active",
    supersedes: uniqueStrings(raw.supersedes),
    createdAt,
    updatedAt,
    lastVerifiedAt,
    // Bitemporal: recordedAt (= createdAt) is when it was written down;
    // [validFrom, validTo) is when the fact was true.
    recordedAt: createdAt,
    validFrom,
    validTo,
    supersededAt,
    usedCount: Number(raw.usedCount ?? raw.used_count ?? 0) || 0,
    successCount: Number(raw.successCount ?? raw.success_count ?? 0) || 0,
    contradictedCount: Number(raw.contradictedCount ?? raw.contradicted_count ?? 0) || 0,
    pinned: Boolean(raw.pinned),
    pinnedAt: raw.pinnedAt ?? raw.pinned_at ?? null,
    pinnedBy: raw.pinnedBy ?? raw.pinned_by ?? null,
    reviewedAt: raw.reviewedAt ?? raw.reviewed_at ?? null,
    reviewedBy: raw.reviewedBy ?? raw.reviewed_by ?? null,
    reviewNote: raw.reviewNote ?? raw.review_note ?? null,
  };
}

export function buildWritebackReceipt({ candidate, status = "accepted", entryId = null, code = null, reason = "", now = Date.now() } = {}) {
  const candidateId = text(candidate?.candidateId);
  if (!candidateId) throw new HarnessMemoryError("MEMORY_CANDIDATE_INVALID", "receipt 需要 candidate.candidateId");
  const finalStatus = status === "rejected" ? "rejected" : "accepted";
  const receiptId = `mr:${candidateId}:${finalStatus}`;
  return {
    schema: HARNESS_MEMORY_RECEIPT_SCHEMA,
    receiptId,
    candidateId,
    entryId: entryId || null,
    status: finalStatus,
    code: code || (finalStatus === "accepted" ? "MEMORY_WRITEBACK_ACCEPTED" : "MEMORY_WRITEBACK_REJECTED"),
    reason: text(reason) || null,
    createdAt: Number(now) || Date.now(),
  };
}

export function memoryRef(entry) {
  const tenant = text(entry?.tenantId) || "default";
  const id = text(entry?.entryId ?? entry?.id);
  return `memory:harness:${tenant}:${id}`;
}

function staleAnnotation(m) {
  if (!m || !m.stale) return "";
  const details = [];
  if (m.superseded && m.supersededBy) details.push(`被 ${m.supersededBy} 取代`);
  else if (m.superseded) details.push("已被新版取代");
  else if (m.expired) details.push("已过期");
  if (m.supersededAt !== null && m.supersededAt !== undefined) details.push(`于 ${new Date(Number(m.supersededAt)).toISOString()}`);
  else if (m.validTo !== null && m.validTo !== undefined) details.push(`有效期止于 ${new Date(Number(m.validTo)).toISOString()}`);
  return `（已失效${details.length ? `：${details.join("，")}` : ""}）`;
}

function temporalFields(m) {
  return {
    status: m.validity ?? "active",
    validity: m.validity ?? "active",
    recordedAt: m.recordedAt ?? null,
    validFrom: m.validFrom ?? null,
    validTo: m.validTo ?? null,
    superseded: Boolean(m.superseded),
    stale: Boolean(m.stale),
    supersededAt: m.supersededAt ?? null,
    supersededBy: m.supersededBy ?? null,
  };
}

/**
 * Build the deterministic, bounded memory context pack. The same address +
 * inputs produce the same memory/capability selection on every harness; only
 * `harness.transport` differs.
 *
 * Bitemporal recall:
 *   · without asOf, only current (status=active) entries are included — never
 *     superseded history (A2);
 *   · with asOf, entries whose valid-time window covered that instant are
 *     returned, and ones no longer current are annotated `stale: true` /
 *     `validity: superseded|expired` with `已失效` in the rendered line (A1).
 */
export function buildMemoryContextPack({
  tenantId = "default",
  projectId = "default",
  scope = "project",
  harness = "unknown",
  role = null,
  tokenBudget = 1800,
  memories = [],
  capabilities = [],
  narratives = [],
  asOf = null,
} = {}) {
  const addr = memoryAddress({ tenantId, projectId, scope });
  const transport = memoryTransportForHarness(harness);
  const asOfMs = parseMemoryAsOf(asOf);
  const budget = Math.max(300, Math.min(12000, Number(tokenBudget) || 1800));
  const charBudget = budget * 4;
  const scoped = asArray(memories)
    .filter((m) => m && typeof m === "object")
    .filter((m) => !m.tenantId || m.tenantId === addr.tenantId)
    .filter((m) => !m.addressKey || m.addressKey === addr.key || m.projectId === addr.projectId);
  const eligible = asOfMs === null
    ? scoped.filter((m) => (m.status ?? "active") === "active")
    : scoped.filter((m) => isMemoryValidAt(m, asOfMs));
  const active = eligible
    .map((m) => annotateMemoryTemporal(m, { asOf: asOfMs, allEntries: scoped }))
    .slice()
    .sort((a, b) => {
      const pa = a.pinned ? 1 : 0;
      const pb = b.pinned ? 1 : 0;
      if (pa !== pb) return pb - pa;
      const ca = Number(a.confidence ?? 0);
      const cb = Number(b.confidence ?? 0);
      if (ca !== cb) return cb - ca;
      const ta = Number(a.updatedAt ?? a.createdAt ?? 0);
      const tb = Number(b.updatedAt ?? b.createdAt ?? 0);
      if (ta !== tb) return tb - ta;
      return String(a.entryId ?? "").localeCompare(String(b.entryId ?? ""));
    });
  const citations = [];
  const sections = [];
  let usedChars = 0;
  let dropped = 0;
  for (const m of active) {
    const stale = staleAnnotation(m);
    const line = `- [${memoryRef(m)}] (${m.kind}, conf=${Number(m.confidence ?? 0).toFixed(2)}) ${m.title} — ${m.body}${stale}`;
    if (usedChars + line.length > charBudget) {
      dropped += 1;
      continue;
    }
    usedChars += line.length;
    citations.push({
      ref: memoryRef(m),
      entryId: m.entryId,
      kind: m.kind,
      title: m.title,
      confidence: Number(m.confidence ?? 0),
      pinned: Boolean(m.pinned),
      lastVerifiedAt: m.lastVerifiedAt ?? null,
      sourceHarness: m.source?.harness ?? m.sourceHarness ?? null,
      ...temporalFields(m),
    });
    sections.push({
      ref: memoryRef(m),
      kind: m.kind,
      title: m.title,
      body: m.body,
      confidence: Number(m.confidence ?? 0),
      ...temporalFields(m),
      staleNote: stale,
    });
  }
  const caps = asArray(capabilities)
    .filter((c) => c && c.status === "ready")
    .slice()
    .sort((a, b) => Number(b.reuseCount ?? 0) - Number(a.reuseCount ?? 0) || String(a.id).localeCompare(String(b.id)))
    .slice(0, 8)
    .map((c) => ({ id: c.id, name: c.name, kind: c.kind, contract: c.contract, reuseCount: Number(c.reuseCount ?? 0) || 0 }));
  const nars = asArray(narratives)
    .slice(0, 8)
    .map((n) => ({
      narrativeId: n.narrativeId ?? n.id ?? null,
      title: n.title ?? null,
      kind: n.kind ?? null,
      status: n.status ?? null,
      phase: n.phase ?? null,
      summary: n.summary ?? null,
    }));
  const canonical = {
    addressKey: addr.key,
    role: role ?? null,
    memories: citations.map((c) => c.ref),
    capabilities: caps.map((c) => c.id),
    narratives: nars.map((n) => n.narrativeId),
  };
  return {
    schema: HARNESS_MEMORY_CONTRACT_SCHEMA,
    version: sha1(canonical).slice(0, 16),
    address: addr,
    role: role ?? null,
    asOf: asOfMs,
    harness: transport,
    budget: { tokenBudget: budget, estimatedTokens: Math.ceil(usedChars / 4), dropped, trimmed: dropped > 0 },
    sections,
    citations,
    capabilities: caps,
    narratives: nars,
    writebackContract: {
      checkpoints: [...MEMORY_WRITEBACK_CHECKPOINTS],
      requiredFields: ["kind", "title", "body", "evidenceRefs", "source"],
      api: "POST /api/harness/memory/candidates",
      cli: "facet spec memory writeback",
    },
    generatedFrom: { memoryCount: active.length, capabilityCount: caps.length, narrativeCount: nars.length },
  };
}

export function renderMemoryContextMarkdown(pack) {
  if (!pack || pack.schema !== HARNESS_MEMORY_CONTRACT_SCHEMA) return "";
  const lines = [
    "## 跨 Harness 记忆上下文包（harness-memory-contract/1）",
    "",
    `- 地址：${pack.address.key} · version ${pack.version} · role ${pack.role ?? "any"}`,
    `- 当前 harness：${pack.harness.harness} · 实时 MCP=${pack.harness.liveMcp ? "是" : "否"} · 传输=${pack.harness.reason}`,
    ...(pack.asOf !== null && pack.asOf !== undefined
      ? [`- 时间视图：as-of ${new Date(Number(pack.asOf)).toISOString()}（返回当时有效的版本；标注「已失效」的旧版不是现行结论）`]
      : []),
    `- 写回契约：在 ${pack.writebackContract.checkpoints.join(" / ")} 通过 ${pack.writebackContract.api} 或 \`${pack.writebackContract.cli}\` 提交候选，必须带 evidenceRefs。`,
    "",
  ];
  if (pack.sections.length === 0) {
    lines.push("### 相关记忆", "", "（当前地址下没有 active 记忆；不要编造）", "");
  } else {
    lines.push("### 相关记忆", "");
    for (const s of pack.sections) lines.push(`- [${s.ref}] (${s.kind}, conf=${s.confidence.toFixed(2)}) ${s.title} — ${s.body}${s.staleNote ?? ""}`);
    lines.push("");
  }
  if (pack.capabilities.length > 0) {
    lines.push("### 可复用能力（reuse-first）", "");
    for (const c of pack.capabilities) lines.push(`- ${c.id} (${c.kind}) ${c.name} — ${c.contract}`);
    lines.push("");
  }
  if (pack.narratives.length > 0) {
    lines.push("### 关联工作叙事", "");
    for (const n of pack.narratives) lines.push(`- ${n.narrativeId} · ${n.title ?? ""} · ${n.status ?? ""}/${n.phase ?? ""}`);
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** Hygiene / maintenance metrics computed only from real stored rows. */
export function evaluateMemoryHygiene({
  entries = [],
  candidates = [],
  receipts = [],
  now = Date.now(),
  staleDays = 30,
  maxAgeDays = 90,
} = {}) {
  const list = asArray(entries);
  const active = list.filter((e) => (e.status ?? "active") === "active");
  const superseded = list.filter((e) => e.status === "superseded");
  const expired = list.filter((e) => e.status === "expired");
  const staleMs = Math.max(1, Number(staleDays) || 30) * 86400_000;
  const maxAgeMs = Math.max(1, Number(maxAgeDays) || 90) * 86400_000;
  const subjectGroups = new Map();
  for (const e of active) {
    const key = `${e.tenantId ?? ""}|${e.addressKey ?? ""}|${String(e.subject ?? e.title ?? "").toLowerCase()}`;
    subjectGroups.set(key, (subjectGroups.get(key) ?? 0) + 1);
  }
  const duplicateGroups = [...subjectGroups.values()].filter((n) => n > 1).length;
  const duplicateEntries = [...subjectGroups.values()].filter((n) => n > 1).reduce((sum, n) => sum + (n - 1), 0);
  const stale = active.filter((e) => {
    const verified = Number(e.lastVerifiedAt ?? e.updatedAt ?? e.createdAt ?? 0);
    const created = Number(e.createdAt ?? 0);
    return (verified > 0 && now - verified > staleMs) || (created > 0 && now - created > maxAgeMs);
  }).length;
  const uncited = active.filter((e) => asArray(e.evidenceRefs).length === 0).length;
  const used = active.filter((e) => Number(e.usedCount ?? 0) > 0).length;
  const totalUsed = active.reduce((n, e) => n + Number(e.usedCount ?? 0), 0);
  const totalSuccess = active.reduce((n, e) => n + Number(e.successCount ?? 0), 0);
  const totalContradicted = active.reduce((n, e) => n + Number(e.contradictedCount ?? 0), 0);
  const candList = asArray(candidates);
  const receiptList = asArray(receipts);
  const receiptByCandidate = new Map();
  for (const r of receiptList) {
    if (r?.candidateId) receiptByCandidate.set(r.candidateId, r);
  }
  const decidedCandidates = candList.filter((c) => receiptByCandidate.has(c.candidateId));
  const acceptedCandidates = [...receiptByCandidate.values()].filter((r) => r.status === "accepted").length;
  const rejectedCandidates = [...receiptByCandidate.values()].filter((r) => r.status === "rejected").length;
  const pendingCandidates = candList.filter((c) => c.status === "pending" && !receiptByCandidate.has(c.candidateId)).length;
  const activeCount = active.length;
  const hygieneScore = activeCount > 0
    ? Math.max(0, Math.round((1 - (stale + duplicateEntries + uncited) / (activeCount * 3 || 1)) * 1000) / 1000)
    : null;
  return {
    schema: HARNESS_MEMORY_HEALTH_SCHEMA,
    available: true,
    asOf: now,
    totalEntries: list.length,
    active: activeCount,
    superseded: superseded.length,
    expired: expired.length,
    duplicateGroups,
    duplicateEntries,
    duplicateRate: activeCount > 0 ? Math.round((duplicateEntries / activeCount) * 1000) / 1000 : null,
    stale,
    staleRate: activeCount > 0 ? Math.round((stale / activeCount) * 1000) / 1000 : null,
    uncited,
    uncitedRate: activeCount > 0 ? Math.round((uncited / activeCount) * 1000) / 1000 : null,
    hygieneScore,
    reuse: {
      entriesUsed: used,
      reuseRate: activeCount > 0 ? Math.round((used / activeCount) * 1000) / 1000 : null,
      usedCount: totalUsed,
      successCount: totalSuccess,
      successRate: totalUsed > 0 ? Math.round((totalSuccess / totalUsed) * 1000) / 1000 : null,
      contradictedCount: totalContradicted,
      contradictionRate: activeCount > 0 ? Math.round((totalContradicted / activeCount) * 1000) / 1000 : null,
    },
    writeback: {
      candidates: candList.length,
      receipts: receiptList.length,
      accepted: acceptedCandidates,
      rejected: rejectedCandidates,
      pending: pendingCandidates,
      candidateReceiptCoverage: candList.length > 0 ? Math.round((decidedCandidates.length / candList.length) * 1000) / 1000 : null,
      acceptanceRate: acceptedCandidates + rejectedCandidates > 0 ? Math.round((acceptedCandidates / (acceptedCandidates + rejectedCandidates)) * 1000) / 1000 : null,
    },
  };
}

/**
 * Cross-harness recall consistency: the same address/inputs are packed for
 * every harness in `harnesses`; memory ids and canonical selection must match
 * even when transport differs (CDP gets prompt injection vs ACP MCP).
 */
export function evaluateCrossHarnessRecall({
  tenantId = "default",
  projectId = "default",
  scope = "project",
  role = "agent",
  tokenBudget = 1800,
  memories = [],
  capabilities = [],
  narratives = [],
  harnesses = ["doubao-acp", "doubao-cdp"],
} = {}) {
  const packs = asArray(harnesses).map((h) =>
    buildMemoryContextPack({ tenantId, projectId, scope, harness: h, role, tokenBudget, memories, capabilities, narratives }),
  );
  const baseline = packs[0] ?? null;
  const baselineIds = asArray(baseline?.citations).map((c) => c.entryId);
  const perHarness = packs.map((p) => ({
    harness: p.harness.harness,
    liveMcp: p.harness.liveMcp,
    promptInjection: p.harness.promptInjection,
    reason: p.harness.reason,
    memoryIds: p.citations.map((c) => c.entryId),
    capabilityIds: p.capabilities.map((c) => c.id),
    version: p.version,
    matchesBaseline: stableJson(p.citations.map((c) => c.entryId)) === stableJson(baselineIds),
  }));
  const consistent = perHarness.every((p) => p.matchesBaseline);
  return {
    schema: HARNESS_MEMORY_EVAL_SCHEMA,
    available: true,
    tenantId,
    projectId,
    scope,
    role,
    harnesses: perHarness,
    recalledMemoryIds: baselineIds,
    consistent,
    checked: perHarness.length,
    mismatched: perHarness.filter((p) => !p.matchesBaseline).map((p) => p.harness),
  };
}

export function summarizeBoardMemoryHealth(health) {
  if (!health || health.schema !== HARNESS_MEMORY_HEALTH_SCHEMA) return { available: false, reason: "memory_health_unavailable" };
  return {
    available: health.available !== false,
    active: health.active,
    superseded: health.superseded,
    staleRate: health.staleRate,
    duplicateRate: health.duplicateRate,
    uncitedRate: health.uncitedRate,
    hygieneScore: health.hygieneScore,
    reuseRate: health.reuse?.reuseRate ?? null,
    candidateReceiptCoverage: health.writeback?.candidateReceiptCoverage ?? null,
    candidates: health.writeback?.candidates ?? null,
    receipts: health.writeback?.receipts ?? null,
  };
}