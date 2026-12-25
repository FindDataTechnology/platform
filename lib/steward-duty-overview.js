// ── Steward duty read face (主理人值守台数据聚合) ─────────────────────────────
//
// Read-only projection over what the real duty rounds already leave on disk:
//   · ~/.facet/data/steward-duty/reports/*.json (steward-duty-report/1)
//   · the shared facet work store (the 30-minute tide-watch card)
//   · the platform agent_messages inbox for escalated alerts
//
// Nothing here writes a report, transitions a card, or acks a message. The
// dashboard is a lens on the evidence, never a second source of truth.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STEWARD_DUTIES } from "./steward-team-duty.js";
import {
  createAgentMessageStore,
  openAgentMessageDb,
} from "./agent-message-store.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

export const STEWARD_DUTY_OVERVIEW_SCHEMA = "steward-duty-overview/1";
export const STEWARD_WATCH_CARD_ID = "steward-tide-watch";
export const STEWARD_OVERVIEW_STEWARD_ADDRESS = "agent:facet-steward-team/steward";
export const DEFAULT_RECENT_REPORTS = 12;
const DEFAULT_REPORT_SUBDIR = path.join(".facet", "data", "steward-duty", "reports");

/** Same report directory the duty loop writes into (env override wins). */
export function dutyReportDir({ outDir = null, env = process.env, home = os.homedir() } = {}) {
  const explicit = typeof outDir === "string" && outDir.trim() ? path.resolve(outDir.trim()) : null;
  const fromEnv = typeof env?.STEWARD_DUTY_REPORT_DIR === "string" && env.STEWARD_DUTY_REPORT_DIR.trim()
    ? path.resolve(env.STEWARD_DUTY_REPORT_DIR.trim())
    : null;
  return explicit ?? fromEnv ?? path.join(home || os.homedir(), DEFAULT_REPORT_SUBDIR);
}

function formatAddress(value) {
  if (typeof value === "string") return value;
  if (isObj(value) && value.kind && value.id) return `${value.kind}:${value.id}`;
  return null;
}

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function shortText(v, max = 240) {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function parseIsoMs(v) {
  const n = Date.parse(String(v ?? ""));
  return Number.isFinite(n) ? n : null;
}

/** Normalize one persisted report (current and legacy shape) into a compact row. */
export function normalizeDutyReport(raw, { file = null, mtimeMs = null } = {}) {
  if (!isObj(raw)) return null;
  const verdict = isObj(raw.verdict) ? raw.verdict : {};
  const output = isObj(verdict.output)
    ? verdict.output
    : (isObj(raw.output) ? raw.output : null);
  const statusRaw = verdict.status ?? raw.status ?? output?.status;
  const status = ["healthy", "issue", "unknown"].includes(statusRaw) ? statusRaw : "unknown";
  const validated = typeof verdict.validated === "boolean" ? verdict.validated : raw.validated === true;
  const assignee = isObj(raw.planned?.assignee)
    ? { id: raw.planned.assignee.id ?? null, name: raw.planned.assignee.name ?? raw.planned.assignee.id ?? null }
    : null;
  const escalation = output?.escalate && isObj(output.escalate) ? output.escalate : null;
  const delivery = isObj(raw.escalationDelivery) ? raw.escalationDelivery : null;
  const memory = isObj(raw.memory) ? raw.memory : null;
  const runAt = typeof raw.runAt === "string" && raw.runAt ? raw.runAt : (mtimeMs ? new Date(mtimeMs).toISOString() : null);
  const chat = isObj(raw.chat) ? raw.chat : {};
  return {
    file,
    duty: typeof raw.duty === "string" && raw.duty ? raw.duty : null,
    runAt,
    runAtMs: parseIsoMs(runAt) ?? (Number.isFinite(mtimeMs) ? mtimeMs : null),
    status,
    validated,
    assignee,
    harness: typeof raw.harness === "string" ? raw.harness : (typeof chat.harness === "string" ? chat.harness : null),
    summary: shortText(output?.summary, 600),
    changes: Array.isArray(output?.changes) ? output.changes : [],
    evidenceCount: Array.isArray(output?.evidence) ? output.evidence.length : 0,
    escalate: escalation
      ? {
          to: escalation.to ?? null,
          reason: shortText(escalation.reason, 300),
          options: Array.isArray(escalation.options)
            ? escalation.options.map((o) => shortText(typeof o === "string" ? o : (o?.label ?? o?.value ?? JSON.stringify(o)), 160))
            : [],
        }
      : null,
    needsUserDecision: output?.needsUserDecision === true,
    escalationDelivery: delivery
      ? {
          ok: delivery.ok === true,
          queued: delivery.queued === true,
          created: delivery.created === true,
          merged: delivery.merged === true,
          id: delivery.id ?? null,
          occurrences: Number.isFinite(Number(delivery.occurrences)) ? Number(delivery.occurrences) : null,
          state: delivery.state ?? null,
          skipped: delivery.skipped ?? null,
          error: delivery.error ? shortText(delivery.error, 200) : null,
        }
      : null,
    memory: memory
      ? {
          wired: memory.wired === true,
          role: memory.role ?? null,
          reason: memory.reason ?? null,
          recalled: isObj(memory.recalled)
            ? {
                memories: Number(memory.recalled.memories ?? 0),
                knowledge: Number(memory.recalled.knowledge ?? 0),
                skipped: Array.isArray(memory.recalled.skipped) ? memory.recalled.skipped.length : 0,
              }
            : null,
          written: memory.written === true,
        }
      : null,
    chat: {
      ok: chat.ok !== false,
      elapsedMs: Number.isFinite(Number(chat.elapsedMs)) ? Number(chat.elapsedMs) : null,
      error: chat.error ? shortText(chat.error, 200) : null,
    },
  };
}

/** Read and normalize report files, newest first. Never throws on a bad file. */
export function listDutyReports({
  reportDir,
  limit = 50,
  readdirSync = fs.readdirSync,
  readFileSync = fs.readFileSync,
  statSync = fs.statSync,
} = {}) {
  const dir = reportDir ?? dutyReportDir();
  let names;
  try {
    names = readdirSync(dir).filter((n) => typeof n === "string" && n.endsWith(".json"));
  } catch (err) {
    return { ok: false, reportDir: dir, files: 0, reports: [], errors: [{ file: null, error: shortText(err?.message ?? err, 200) }] };
  }
  const parsed = [];
  const errors = [];
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const stat = statSync(file);
      const raw = JSON.parse(readFileSync(file, "utf8"));
      const row = normalizeDutyReport(raw, { file: name, mtimeMs: stat?.mtimeMs ?? null });
      if (row) parsed.push(row);
    } catch (err) {
      errors.push({ file: name, error: shortText(err?.message ?? err, 200) });
    }
  }
  parsed.sort((a, b) => (b.runAtMs ?? 0) - (a.runAtMs ?? 0) || String(b.file ?? "").localeCompare(String(a.file ?? "")));
  return { ok: true, reportDir: dir, files: names.length, reports: parsed.slice(0, Math.max(1, limit)), errors };
}

function compactRow(row) {
  return {
    file: row.file,
    duty: row.duty,
    runAt: row.runAt,
    status: row.status,
    validated: row.validated,
    assignee: row.assignee,
    harness: row.harness,
    summary: row.summary,
    changes: row.changes,
    evidenceCount: row.evidenceCount,
    escalate: row.escalate,
    needsUserDecision: row.needsUserDecision,
    escalationDelivery: row.escalationDelivery,
    memory: row.memory,
    chat: row.chat,
  };
}

/**
 * Aggregate report rows into the dashboard payload. PURE (clock injected).
 * Staleness is explicit: a healthy report older than 2h is not presented as a
 * live healthy signal (the card is every 30 minutes).
 */
export function summarizeDutyReports(reports, { now = Date.now(), recentLimit = DEFAULT_RECENT_REPORTS, staleAfterMs = 2 * 60 * 60 * 1000 } = {}) {
  const rows = Array.isArray(reports) ? reports.filter(Boolean) : [];
  const counts = { total: rows.length, healthy: 0, issue: 0, unknown: 0, invalid: 0, last24h: 0 };
  const byDuty = new Map();
  const escalationMap = new Map();
  for (const row of rows) {
    if (row.status === "healthy") counts.healthy += 1;
    else if (row.status === "issue") counts.issue += 1;
    else counts.unknown += 1;
    if (row.validated !== true) counts.invalid += 1;
    if (row.runAtMs && now - row.runAtMs <= 24 * 60 * 60 * 1000) counts.last24h += 1;
    const duty = row.duty ?? "unknown";
    if (!byDuty.has(duty)) {
      byDuty.set(duty, {
        id: duty,
        title: STEWARD_DUTIES[duty]?.title ?? duty,
        rounds: 0,
        healthy: 0,
        issue: 0,
        unknown: 0,
        latest: null,
      });
    }
    const d = byDuty.get(duty);
    d.rounds += 1;
    d[row.status] = (d[row.status] ?? 0) + 1;
    if (!d.latest) d.latest = compactRow(row);
    const delivery = row.escalationDelivery;
    if (delivery && delivery.queued === true) {
      const key = delivery.id ?? delivery.dedupeKey ?? `${duty}:${row.escalate?.reason ?? row.summary}`;
      const prev = escalationMap.get(key);
      const occurrence = Math.max(Number(delivery.occurrences ?? 1), prev?.occurrences ?? 1);
      escalationMap.set(key, {
        id: delivery.id ?? key,
        duty,
        reportFile: row.file,
        runAt: row.runAt,
        reason: row.escalate?.reason ?? row.summary ?? "",
        options: row.escalate?.options ?? [],
        needsUserDecision: row.needsUserDecision === true,
        state: delivery.state ?? "open",
        occurrences: occurrence,
        priority: row.needsUserDecision ? "high" : "normal",
        deliveredAt: prev?.deliveredAt ?? row.runAt,
      });
    }
  }
  const latest = rows[0] ? compactRow(rows[0]) : null;
  const latestAgeMs = latest?.runAt && rows[0]?.runAtMs ? Math.max(0, now - rows[0].runAtMs) : null;
  const stale = latestAgeMs === null ? true : latestAgeMs > staleAfterMs;
  const escalations = [...escalationMap.values()].sort((a, b) => String(b.deliveredAt ?? "").localeCompare(String(a.deliveredAt ?? "")));
  return {
    counts,
    latest,
    latestAgeMs,
    stale,
    cadence: {
      label: "每 30 分钟 · Asia/Shanghai :00/:30",
      intervalMinutes: 30,
      timezone: "Asia/Shanghai",
      expectedStaleAfterMs: staleAfterMs,
    },
    duties: [...byDuty.values()].sort((a, b) => String(a.id).localeCompare(String(b.id))),
    recent: rows.slice(0, Math.max(1, recentLimit)).map(compactRow),
    escalations: {
      deliveredCount: escalations.length,
      recent: escalations.slice(0, 12),
    },
  };
}

/** Live open escalations in the steward's platform inbox (read-only). */
export function readOpenStewardEscalations({ env = process.env, limit = 20, now = Date.now() } = {}) {
  try {
    const opened = openAgentMessageDb({ env });
    const store = createAgentMessageStore(opened.db);
    store.ensureSchema();
    const messages = store.listInbox({
      to: STEWARD_OVERVIEW_STEWARD_ADDRESS,
      states: ["open", "acked", "answered"],
      limit,
    }).map((m) => ({
      id: m.id,
      title: m.title,
      priority: m.priority ?? "normal",
      state: m.state ?? "open",
      occurrences: Number(m.occurrences ?? 1),
      from: formatAddress(m.from),
      createdAt: m.createdAt ?? null,
      lastSeenAt: m.lastSeenAt ?? null,
      dueAt: m.dueAt ?? null,
      refs: Array.isArray(m.refs) ? m.refs.slice(0, 8) : [],
    }));
    return { ok: true, backend: opened.backend, count: messages.length, messages };
  } catch (err) {
    return { ok: false, count: 0, messages: [], error: shortText(err?.message ?? err, 200) };
  }
}

function workCardView(task) {
  const card = isObj(task?.card) ? task.card : {};
  const input = isObj(card.input) ? card.input : {};
  const cadence = isObj(task?.cadence) ? task.cadence : (isObj(card.cadence) ? card.cadence : null);
  return {
    id: task?.id ?? null,
    title: card.title ?? null,
    state: task?.state ?? null,
    paused: task?.paused === true || cadence?.paused === true,
    duty: typeof input.duty === "string" ? input.duty : (isObj(input.duty) ? input.duty.duty ?? null : null),
    harness: input.harness ?? null,
    cadence: cadence
      ? {
          kind: cadence.kind ?? null,
          every: cadence.every ?? null,
          anchor: cadence.anchor ?? null,
          stepMs: cadence.stepMs ?? null,
        }
      : null,
    nextAt: task?.nextAt ?? task?.nextRun ?? null,
    lastRunAt: task?.lastRunAt ?? null,
    lastRunState: task?.lastRunState ?? null,
    runs: Number.isFinite(Number(task?.runs)) ? Number(task.runs) : null,
    stateReason: task?.stateReason ?? null,
    updatedAt: task?.updatedAt ?? null,
  };
}

/** Real 30-minute card state from the shared work ledger (read-only). */
export function readStewardWorkCard({ env = process.env, cardId = STEWARD_WATCH_CARD_ID } = {}) {
  const url = typeof env?.FACET_WORK_STORE_URL === "string" ? env.FACET_WORK_STORE_URL.trim() : "";
  if (!url) return { ok: false, skipped: "no-work-store", card: null };
  const space = typeof env?.FACET_WORK_SPACE === "string" && env.FACET_WORK_SPACE.trim() ? env.FACET_WORK_SPACE.trim() : "tide";
  let store = null;
  try {
    store = createWorkStore({ backend: "postgres", url });
    const tasks = store.listTasks(space);
    const match = tasks.find((t) => t?.id === cardId)
      ?? tasks.find((t) => (typeof t?.card?.input?.duty === "string" ? t.card.input.duty : t?.card?.input?.duty?.duty) === "tide-watch")
      ?? null;
    return {
      ok: true,
      space,
      backend: "postgres",
      found: Boolean(match),
      card: match ? workCardView(match) : null,
    };
  } catch (err) {
    return { ok: false, space, card: null, error: shortText(err?.message ?? err, 200) };
  } finally {
    try { store?.close?.(); } catch { /* best-effort close */ }
  }
}

/** Full overview behind GET /api/steward-duty/overview. */
export function buildStewardDutyOverview({
  reportDir = null,
  env = process.env,
  home = os.homedir(),
  now = Date.now(),
  recentLimit = DEFAULT_RECENT_REPORTS,
  listReports = listDutyReports,
  openEscalations = readOpenStewardEscalations,
  readWorkCard = readStewardWorkCard,
} = {}) {
  const dir = reportDir ?? dutyReportDir({ env, home });
  const listed = listReports({ reportDir: dir, limit: 200 });
  const summary = summarizeDutyReports(listed.reports ?? [], { now, recentLimit });
  const live = openEscalations({ env, now });
  const workCard = readWorkCard({ env });
  return {
    ok: true,
    schema: STEWARD_DUTY_OVERVIEW_SCHEMA,
    generatedAt: new Date(now).toISOString(),
    readOnly: true,
    reportDir: dir,
    reports: {
      files: listed.files ?? 0,
      parsed: (listed.reports ?? []).length,
      errors: listed.errors ?? [],
    },
    ...summary,
    escalations: {
      ...summary.escalations,
      open: live.count ?? 0,
      live,
    },
    workCard,
  };
}