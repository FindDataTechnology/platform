// ── Reusable capability ledger (capability-ledger/1) ─────────────────────────
//
// A capability is a reusable unit an iteration can consume instead of
// re-generating: a script, tool, skill, component, adapter, service contract or
// standard. Records carry a contract, owner/version and test/source evidence.
// AI may propose candidates; promotion to `ready` requires a contract plus real
// test evidence. Reuse events record where a capability was actually consumed
// with evidence, so the next iteration can do reuse-first preflight.

export const CAPABILITY_LEDGER_SCHEMA = "capability-ledger/1";
export const CAPABILITY_REUSE_EVENT_SCHEMA = "capability-reuse-event/1";
export const CAPABILITY_AUDIT_SCHEMA = "capability-ledger-audit/1";
export const CAPABILITY_STATUSES = Object.freeze(["draft", "ready", "deprecated"]);
export const CAPABILITY_KINDS = Object.freeze(["tool", "script", "skill", "component", "adapter", "service", "standard", "mcp", "api", "rbac", "knowledge", "memory"]);
export const CAPABILITY_REUSE_OUTCOMES = Object.freeze(["reused", "blocked", "failed", "replaced"]);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,79}$/;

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

export class CapabilityLedgerError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "CapabilityLedgerError";
    this.code = code;
    if (details) this.details = details;
  }
}

export function normalizeCapability(raw = {}, { now = Date.now() } = {}) {
  const id = text(raw.id ?? raw.capabilityId ?? raw.capability_id);
  const kind = text(raw.kind) || "tool";
  const status = text(raw.status) || "draft";
  const name = text(raw.name) || id;
  const contract = text(raw.contract ?? raw.summary ?? raw.description);
  const owner = text(raw.owner) || "unassigned";
  const version = text(raw.version) || "1";
  const sourceRefs = uniqueStrings(raw.source_refs ?? raw.sourceRefs ?? raw.refs);
  const tests = uniqueStrings(raw.tests ?? raw.test_refs ?? raw.testRefs);
  const tags = uniqueStrings(raw.tags);
  const err = (code, message) => {
    throw new CapabilityLedgerError(code, message, { capabilityId: id });
  };
  if (!ID_RE.test(id)) err("CAPABILITY_ID_INVALID", `能力 id「${id}」不合法（2-80 位字母数字 . _ : -）`);
  if (!CAPABILITY_KINDS.includes(kind)) err("CAPABILITY_KIND_INVALID", `能力 kind「${kind}」不在 ${CAPABILITY_KINDS.join("/")} 内`);
  if (!CAPABILITY_STATUSES.includes(status)) err("CAPABILITY_STATUS_INVALID", `能力 status「${status}」不在 ${CAPABILITY_STATUSES.join("/")} 内`);
  if (status === "ready") {
    if (!contract) err("CAPABILITY_CONTRACT_MISSING", `能力「${id}」晋升 ready 必须给出 contract/summary`);
    if (tests.length === 0) err("CAPABILITY_TESTS_MISSING", `能力「${id}」晋升 ready 必须至少给出一条 tests 证据`);
    if (sourceRefs.length === 0) err("CAPABILITY_SOURCE_MISSING", `能力「${id}」晋升 ready 必须至少给出 source_refs 指向真实产物`);
  }
  return {
    schema: CAPABILITY_LEDGER_SCHEMA,
    id,
    name,
    kind,
    status,
    contract,
    owner,
    version,
    tags,
    sourceRefs,
    tests,
    metadata: raw.metadata && typeof raw.metadata === "object" ? raw.metadata : {},
    createdAt: Number(raw.createdAt ?? raw.created_at ?? now) || now,
    updatedAt: now,
  };
}

export function normalizeReuseEvent(raw = {}, { now = Date.now() } = {}) {
  const capabilityId = text(raw.capabilityId ?? raw.capability_id);
  const changeId = text(raw.changeId ?? raw.change_id);
  const outcome = text(raw.outcome) || "reused";
  const evidenceRef = text(raw.evidenceRef ?? raw.evidence_ref);
  const actor = text(raw.actor) || "unknown";
  const eventId = text(raw.eventId ?? raw.event_id) || `reuse:${capabilityId}:${changeId}:${outcome}:${evidenceRef}`;
  if (!ID_RE.test(capabilityId)) throw new CapabilityLedgerError("CAPABILITY_ID_INVALID", `能力 id「${capabilityId}」不合法`);
  if (!changeId) throw new CapabilityLedgerError("CAPABILITY_REUSE_CHANGE_MISSING", "复用事件必须带 changeId");
  if (!CAPABILITY_REUSE_OUTCOMES.includes(outcome)) {
    throw new CapabilityLedgerError("CAPABILITY_REUSE_OUTCOME_INVALID", `outcome 必须是 ${CAPABILITY_REUSE_OUTCOMES.join("/")}`);
  }
  if (!evidenceRef) throw new CapabilityLedgerError("CAPABILITY_REUSE_EVIDENCE_MISSING", "复用事件必须带 evidenceRef");
  return {
    schema: CAPABILITY_REUSE_EVENT_SCHEMA,
    eventId,
    capabilityId,
    changeId,
    outcome,
    evidenceRef,
    actor,
    note: text(raw.note),
    createdAt: Number(raw.createdAt ?? raw.created_at ?? now) || now,
  };
}

/** Rank existing capabilities for reuse-first preflight (deterministic). */
export function rankReuseCandidates(capabilities = [], queryText = "", { limit = 5 } = {}) {
  const tokens = new Set(
    String(queryText ?? "")
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter((t) => t.length >= 2),
  );
  const scored = [];
  for (const cap of asArray(capabilities)) {
    if (!cap || cap.status !== "ready") continue;
    const hay = [cap.id, cap.name, cap.contract, ...(cap.tags ?? []), ...(cap.sourceRefs ?? [])].join(" ").toLowerCase();
    let score = 0;
    for (const t of tokens) if (hay.includes(t)) score += 1;
    if (score > 0 || tokens.size === 0) {
      scored.push({
        id: cap.id,
        name: cap.name,
        kind: cap.kind,
        score,
        reuseCount: Number(cap.reuseCount ?? 0) || 0,
        contract: cap.contract,
      });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || b.reuseCount - a.reuseCount || a.id.localeCompare(b.id))
    .slice(0, Math.max(1, Math.min(50, Number(limit) || 5)));
}

export function buildCapabilityAudit(capabilities = [], reuseEvents = []) {
  const list = asArray(capabilities);
  const byStatus = {};
  const byKind = {};
  for (const s of CAPABILITY_STATUSES) byStatus[s] = 0;
  for (const k of CAPABILITY_KINDS) byKind[k] = 0;
  for (const cap of list) {
    byStatus[cap.status] = (byStatus[cap.status] ?? 0) + 1;
    byKind[cap.kind] = (byKind[cap.kind] ?? 0) + 1;
  }
  const byCap = new Map();
  for (const ev of asArray(reuseEvents)) {
    if (!byCap.has(ev.capabilityId)) byCap.set(ev.capabilityId, { reused: 0, blocked: 0, failed: 0, replaced: 0 });
    byCap.get(ev.capabilityId)[ev.outcome] = (byCap.get(ev.capabilityId)[ev.outcome] ?? 0) + 1;
  }
  const ready = byStatus.ready ?? 0;
  const reusedCapabilities = [...byCap.values()].filter((v) => (v.reused ?? 0) > 0).length;
  return {
    schema: CAPABILITY_AUDIT_SCHEMA,
    total: list.length,
    ready,
    draft: byStatus.draft ?? 0,
    deprecated: byStatus.deprecated ?? 0,
    byStatus,
    byKind,
    reuseEvents: asArray(reuseEvents).length,
    reusedCapabilities,
    reuseRate: ready > 0 ? Math.round((reusedCapabilities / ready) * 1000) / 1000 : null,
    capabilities: list.map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind,
      status: c.status,
      reuseCount: byCap.get(c.id)?.reused ?? 0,
    })),
  };
}