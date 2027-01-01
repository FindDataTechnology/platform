// ── Work Narrative pure core (work-narrative/1) ─────────────────────────────
//
// A narrative is a long-lived, append-only projection of one continuous work
// object. Facts live in the authoritative ledgers (Goal Loop, Tide changes,
// Facet work, fleet duty reports); narratives only reference them with stable
// event ids so syncs are idempotent. Digests are deterministic and every line
// carries an explicit [ev:<eventId>] citation; no LLM call is required.

import crypto from "node:crypto";
import { computeGoalStats, openRoundOf } from "./goal-loop.js";

export const WORK_NARRATIVE_SCHEMA = "work-narrative/1";
export const WORK_NARRATIVE_EVENT_SCHEMA = "work-narrative-event/1";
export const WORK_NARRATIVE_DIGEST_SCHEMA = "work-narrative-digest/1";

export const NARRATIVE_KINDS = Object.freeze(["goal", "change", "work", "fleet_duty", "standard", "profile"]);
export const NARRATIVE_STATUSES = Object.freeze(["active", "paused", "blocked", "completed", "archived", "unknown"]);
export const NARRATIVE_SEVERITIES = Object.freeze(["info", "success", "warn", "error"]);
export const NARRATIVE_DIGEST_KINDS = Object.freeze(["milestone", "weekly", "digest"]);

export const NARRATIVE_KIND_LABELS = Object.freeze({
  goal: "目标",
  change: "变更",
  work: "工作",
  fleet_duty: "值守",
  standard: "标准",
  profile: "交互配置",
});

export const NARRATIVE_STATUS_LABELS = Object.freeze({
  active: "进行中",
  paused: "已暂停",
  blocked: "受阻",
  completed: "已完成",
  archived: "已归档",
  unknown: "未知",
});

const KIND_PREFIX = Object.freeze({
  goal: "goal",
  change: "change",
  work: "work",
  fleet_duty: "fleet",
  standard: "standard",
  profile: "profile",
});

export class WorkNarrativeError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "WorkNarrativeError";
    this.code = code;
    if (details) this.details = details;
  }
}

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function msOf(value, fallback = null) {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : fallback;
  const s = String(value).trim();
  if (/^-?\d+$/.test(s)) return Number(s);
  const d = Date.parse(s);
  return Number.isFinite(d) ? d : fallback;
}

function normalizeEvidenceList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item !== null && item !== undefined)
    .map((item) => {
      if (typeof item === "string") return { kind: "note", label: "证据", value: item };
      if (typeof item !== "object") return { kind: "note", label: "证据", value: String(item) };
      return {
        ...item,
        kind: String(item.kind ?? "evidence"),
        label: String(item.label ?? item.kind ?? "证据"),
        value: item.value !== undefined && item.value !== null ? String(item.value) : "",
      };
    });
}

export function narrativeIdFor(kind, subjectId) {
  if (!NARRATIVE_KINDS.includes(kind)) {
    throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", `未知叙事类型：${kind}`);
  }
  const sid = String(subjectId ?? "").trim();
  if (!sid) throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "subjectId 必填");
  return `${KIND_PREFIX[kind]}:${sid}`;
}

export function normalizeNarrative(input = {}) {
  const kind = String(input.kind ?? "").trim();
  if (!NARRATIVE_KINDS.includes(kind)) {
    throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", `未知叙事类型：${kind}`);
  }
  const subjectId = String(input.subjectId ?? "").trim();
  if (!subjectId) throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "subjectId 必填");
  const narrativeId = String(input.narrativeId ?? narrativeIdFor(kind, subjectId)).trim();
  const status = NARRATIVE_STATUSES.includes(input.status) ? input.status : "unknown";
  const ms = Number.isFinite(Number(input.updatedAt)) ? Number(input.updatedAt) : Date.now();
  const createdAt = Number.isFinite(Number(input.createdAt)) ? Number(input.createdAt) : ms;
  return {
    schema: WORK_NARRATIVE_SCHEMA,
    narrativeId,
    kind,
    subjectId,
    space: nonEmptyString(input.space) ? input.space.trim() : null,
    title: nonEmptyString(input.title) ? input.title.trim() : `${NARRATIVE_KIND_LABELS[kind]} ${subjectId}`,
    objective: String(input.objective ?? "").trim(),
    status,
    phase: nonEmptyString(input.phase) ? input.phase.trim() : status,
    summary: String(input.summary ?? "").trim(),
    nextAction: String(input.nextAction ?? "").trim(),
    evidence: normalizeEvidenceList(input.evidence),
    metadata: input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata) ? input.metadata : {},
    createdAt: Math.max(0, createdAt),
    updatedAt: Math.max(0, ms),
  };
}

export function normalizeEvent(input = {}) {
  const narrativeId = String(input.narrativeId ?? "").trim();
  const eventId = String(input.eventId ?? "").trim();
  if (!narrativeId) throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "event.narrativeId 必填");
  if (!eventId) throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "event.eventId 必填");
  const severity = NARRATIVE_SEVERITIES.includes(input.severity) ? input.severity : "info";
  const occurredAt = msOf(input.occurredAt, Date.now());
  return {
    schema: WORK_NARRATIVE_EVENT_SCHEMA,
    eventId,
    narrativeId,
    seq: input.seq !== null && input.seq !== undefined && Number.isFinite(Number(input.seq)) ? Number(input.seq) : null,
    kind: String(input.kind ?? "event").trim() || "event",
    severity,
    title: String(input.title ?? input.kind ?? "事件").trim().slice(0, 300),
    body: String(input.body ?? "").trim(),
    evidence: normalizeEvidenceList(input.evidence),
    refs: Array.isArray(input.refs) ? input.refs.map((r) => String(r)).filter(Boolean) : [],
    actor: nonEmptyString(input.actor) ? input.actor.trim() : null,
    source: nonEmptyString(input.source) ? input.source.trim() : null,
    sourceRef: nonEmptyString(input.sourceRef) ? input.sourceRef.trim() : null,
    occurredAt,
    meta: input.meta && typeof input.meta === "object" && !Array.isArray(input.meta) ? input.meta : {},
  };
}

export function sortEvents(events = []) {
  return [...events].sort((a, b) => {
    const dt = Number(a.occurredAt ?? 0) - Number(b.occurredAt ?? 0);
    if (dt !== 0) return dt;
    const ds = Number(a.seq ?? 0) - Number(b.seq ?? 0);
    if (ds !== 0) return ds;
    return String(a.eventId ?? "").localeCompare(String(b.eventId ?? ""));
  });
}

export function formatEvidenceItem(item) {
  if (!item) return "";
  if (typeof item === "string") return item;
  const label = item.label || item.kind || "证据";
  const value = item.value ?? item.command ?? "";
  return value ? `${label}：${value}` : String(label);
}

export function summarizeEvidence(evidence = [], { max = 3 } = {}) {
  const list = normalizeEvidenceList(evidence);
  if (!list.length) return "无证据";
  const parts = list.slice(0, max).map(formatEvidenceItem).filter(Boolean);
  const more = list.length > max ? ` 等 ${list.length} 条` : "";
  return `${parts.join("；")}${more}`;
}

function isoOf(ms) {
  const n = Number(ms);
  return Number.isFinite(n) ? new Date(n).toISOString() : "—";
}

function shortText(text, max = 160) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/**
 * Deterministic digest for one narrative. Every bullet carries `[ev:<eventId>]`
 * and the citations array lists exactly the events referenced.
 */
export function buildNarrativeDigest({
  narrative,
  events = [],
  kind = "milestone",
  from = null,
  to = null,
  now = Date.now(),
  maxEvents = 40,
  digestId = null,
} = {}) {
  if (!narrative) throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "buildNarrativeDigest requires narrative");
  if (!NARRATIVE_DIGEST_KINDS.includes(kind)) {
    throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", `未知摘要类型：${kind}`);
  }
  const ms = typeof now === "function" ? Number(now()) : Number(now);
  const fromMs = msOf(from, null);
  const explicitTo = to !== null && to !== undefined && to !== "";
  const toMs = explicitTo ? (msOf(to, ms) ?? ms) : ms;
  const allEvents = sortEvents(events).filter((e) => {
    const at = Number(e.occurredAt ?? 0);
    return (fromMs === null || at >= fromMs) && at <= toMs;
  });
  const chosen = maxEvents > 0 ? allEvents.slice(-maxEvents) : allEvents;
  const citations = chosen.map((e) => ({
    eventId: e.eventId,
    seq: e.seq ?? null,
    kind: e.kind,
    title: e.title,
    occurredAt: Number(e.occurredAt ?? 0),
    refs: Array.isArray(e.refs) ? e.refs : [],
  }));
  const kindLabel = NARRATIVE_KIND_LABELS[narrative.kind] ?? narrative.kind;
  const statusLabel = NARRATIVE_STATUS_LABELS[narrative.status] ?? narrative.status;
  const label = kind === "weekly" ? "周报" : kind === "digest" ? "摘要" : "里程碑摘要";
  const seed = JSON.stringify({
    narrativeId: narrative.narrativeId,
    kind,
    from: fromMs,
    to: explicitTo ? toMs : null,
    eventIds: chosen.map((e) => e.eventId),
    status: narrative.status,
    phase: narrative.phase,
    summary: narrative.summary,
    nextAction: narrative.nextAction,
  });
  const id = digestId || `dig:${crypto.createHash("sha1").update(seed).digest("hex").slice(0, 16)}`;
  const lines = [
    `# ${narrative.title} · ${label}`,
    "",
    `> 类型：${kindLabel} · 状态：${statusLabel} · 阶段：${narrative.phase || "—"} · 事件 ${chosen.length}/${allEvents.length} 条 · 窗口：${fromMs === null ? "全部" : isoOf(fromMs)} → ${isoOf(toMs)}`,
    "",
    "## 当前概要",
    narrative.summary || narrative.objective || "（无概要）",
    "",
  ];
  if (narrative.objective && narrative.objective !== narrative.summary) {
    lines.push("## 目标", shortText(narrative.objective, 500), "");
  }
  lines.push("## 关键事件（带证据引用）");
  if (!chosen.length) {
    lines.push("- 窗口内没有事件。");
  } else {
    for (const ev of chosen) {
      const evLine = `- ${isoOf(ev.occurredAt)} · ${ev.title} · 证据：${summarizeEvidence(ev.evidence, { max: 2 })} [ev:${ev.eventId}]`;
      lines.push(evLine);
      if (ev.body) {
        const body = shortText(ev.body, 280);
        if (body) lines.push(`  - ${body} [ev:${ev.eventId}]`);
      }
    }
  }
  lines.push("");
  lines.push("## 下一步", narrative.nextAction || "—", "");
  lines.push("## 证据引用");
  if (!citations.length) lines.push("- 无");
  else for (const c of citations) lines.push(`- [ev:${c.eventId}] ${c.title}${c.refs.length ? ` · ${c.refs.join(" ")}` : ""}`);
  const text = `${lines.join("\n").trimEnd()}\n`;
  const snapshotEvents = chosen;
  return {
    schema: WORK_NARRATIVE_DIGEST_SCHEMA,
    digestId: id,
    narrativeId: narrative.narrativeId,
    kind,
    from: fromMs,
    to: toMs,
    eventCount: chosen.length,
    throughSeq: snapshotEvents.length ? Math.max(...snapshotEvents.map((e) => Number(e.seq ?? 0))) : 0,
    text,
    citations,
    createdAt: ms,
  };
}

export function renderNarrativeMarkdown({ narrative, events = [], digests = [], readInfo = null, now = Date.now } = {}) {
  if (!narrative) throw new WorkNarrativeError("WORK_NARRATIVE_INVALID", "renderNarrativeMarkdown requires narrative");
  const ms = typeof now === "function" ? Number(now()) : Number(now);
  const kindLabel = NARRATIVE_KIND_LABELS[narrative.kind] ?? narrative.kind;
  const statusLabel = NARRATIVE_STATUS_LABELS[narrative.status] ?? narrative.status;
  const lines = [
    `# ${narrative.title}`,
    "",
    `> 叙事 ${narrative.narrativeId} · 类型 ${kindLabel} · 状态 ${statusLabel} · 阶段 ${narrative.phase || "—"} · 导出 ${isoOf(ms)}`,
    "",
  ];
  if (narrative.objective) lines.push("## 目标", narrative.objective, "");
  lines.push("## 当前概要", narrative.summary || "—", "");
  lines.push("## 下一步", narrative.nextAction || "—", "");
  const evidence = normalizeEvidenceList(narrative.evidence);
  if (evidence.length) {
    lines.push("## 当前证据");
    for (const item of evidence) lines.push(`- ${formatEvidenceItem(item)}`);
    lines.push("");
  }
  if (narrative.topicRoomId) {
    lines.push("## 智语话题", `- roomId：${narrative.topicRoomId}`, "");
  }
  const sorted = sortEvents(events);
  const cited = new Set();
  lines.push(`## 时间线（${sorted.length} 个事件）`);
  if (!sorted.length) lines.push("- 暂无事件");
  for (const ev of sorted) {
    cited.add(ev.eventId);
    lines.push(
      `- ${isoOf(ev.occurredAt)} · #${ev.seq ?? "?"} · [${ev.severity || "info"}] ${ev.title} [ev:${ev.eventId}]`,
    );
    if (ev.body) lines.push(`  - ${ev.body.replace(/\n/g, "\n    ")}`);
    const evd = normalizeEvidenceList(ev.evidence);
    if (evd.length) lines.push(`  - 证据：${evd.map(formatEvidenceItem).join("；")}`);
    if (Array.isArray(ev.refs) && ev.refs.length) lines.push(`  - 引用：${ev.refs.join(" ")}`);
  }
  lines.push("");
  if (Array.isArray(digests) && digests.length) {
    lines.push("## 摘要与周报");
    for (const d of digests) {
      lines.push("", `### ${d.kind} · ${isoOf(d.createdAt)} · ${d.digestId}`, "", String(d.text || "").trim());
    }
    lines.push("");
  }
  if (readInfo) {
    lines.push("## 阅读状态", `- lastSeq=${readInfo.lastSeq ?? "—"} · lastReadSeq=${readInfo.lastReadSeq ?? "—"} · unread=${readInfo.unreadCount ?? "—"}`, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function narrativeReadInfo({ lastSeq = 0, lastReadSeq = 0 } = {}) {
  const total = Math.max(0, Number(lastSeq) || 0);
  const read = Math.min(total, Math.max(0, Number(lastReadSeq) || 0));
  return { lastSeq: total, lastReadSeq: read, unreadCount: Math.max(0, total - read) };
}

export function normalizeNarrativeReadSeq(raw, lastSeq = 0) {
  const total = Math.max(0, Number(lastSeq) || 0);
  if (raw === null || raw === undefined || raw === "") return total;
  const n = Number(raw);
  if (!Number.isFinite(n)) return total;
  return Math.min(total, Math.max(0, Math.trunc(n)));
}

/**
 * Deterministic Goal Loop → narrative context projection. No I/O.
 */
export function narrativeContextFromGoal({ goal, rounds = [], now = Date.now } = {}) {
  const contract = goal?.contract ?? {};
  const candidates = Array.isArray(contract.candidates) ? contract.candidates : [];
  const stats = computeGoalStats({ goal, rounds });
  const openRound = openRoundOf(rounds);
  const sortedRounds = [...rounds].sort((a, b) => Number(a.roundNumber ?? 0) - Number(b.roundNumber ?? 0));
  const latestRound = sortedRounds.length ? sortedRounds[sortedRounds.length - 1] : null;
  const round = openRound ?? latestRound;
  let status = "unknown";
  let phase = "unknown";
  if (goal?.status === "paused") {
    status = "paused";
    phase = "paused";
  } else if (goal?.status === "completed") {
    status = "completed";
    phase = "completed";
  } else if (goal?.status === "active") {
    status = "active";
    if (openRound) phase = openRound.status;
    else if (latestRound && latestRound.status === "verified") phase = "verified_awaiting_next";
    else if (candidates.length === 0) phase = "awaiting_candidates";
    else phase = "ready_for_round";
  }
  const done = Number(stats?.verified ?? stats?.verifiedCandidates ?? 0) || 0;
  const parts = [NARRATIVE_STATUS_LABELS[status] ?? status];
  if (goal?.goalId) parts.push(`目标 ${goal.goalId}`);
  if (goal?.pauseReason) parts.push(`原因 ${goal.pauseReason}`);
  if (round) parts.push(`第 ${round.roundNumber} 轮 · ${round.candidate?.title || round.candidateId}`);
  parts.push(`候选 ${candidates.length} 个`);
  if (typeof stats?.verified === "number") parts.push(`已验证 ${stats.verified}`);
  else if (done) parts.push(`已验证 ${done}`);
  if (stats?.totalRounds !== undefined) parts.push(`轮次 ${stats.totalRounds}`);
  return {
    status,
    phase,
    summary: parts.join(" · "),
    currentRound: round ? Number(round.roundNumber) : null,
    currentCandidateId: round?.candidateId ?? null,
    openRound: openRound ?? null,
    latestRound: latestRound ?? null,
    totalRounds: sortedRounds.length,
    stats,
    now: typeof now === "function" ? now() : now,
  };
}