// ── Steward 收件箱消费（facet-agent-comm 值守闭环，2026-12-25）───────────────
//
// 值守读了收件箱还不够：读了不消费，request 会一直 open / overdue，每轮
// tide-watch 都看到同一批积压。本模块把「消费」做成确定性规则 + 真落库：
//
//   tide-blocker:* 且 state=open：
//     · 任一引用 change 在 Tide 台账已 archived          → resolve
//     · 任一引用 task 在 Tide 台账已 done / cancelled     → resolve
//     · 其余（change planned / task ready|queued|…）      → ack（认领，不再逾期）
//   其他消息（非 tide-blocker 或已 acked/answered）       → keep（不替 steward 作主）
//
// 纪律：
//   - 只经 store.transition（lib/agent-message.js 的纯状态机）改状态，不裸 UPDATE。
//   - 事实读不到（无 Tide PG 目标 / 查询失败）→ 整批 {ok:false}，一条都不写。
//   - 结案 note 统一以 `steward-triage:` 开头，resolvedBy/ackedBy = role:tide-steward。
//   - 不在消费里调永忆晋升（129 条批量 resolve 不该顺手灌 129 页永忆；要晋升可
//     逐条 `facet msg promote <id>`）。

import { obligationOf } from "./agent-message.js";
import { openAgentMessageDb, createAgentMessageStore } from "./agent-message-store.js";
import { pgSyncDb } from "./tide-sync-db.js";

export const STEWARD_CONSUME_BY = "role:tide-steward";
export const TRIAGE_PREFIX = "steward-triage:";
export const BLOCKER_DEDUPE_PREFIX = "tide-blocker:";
const NOTES_CAP = 1200;
const TERMINAL = new Set(["resolved", "expired"]);

function refsOf(msg) {
  return Array.isArray(msg?.refs) ? msg.refs.filter((r) => typeof r === "string") : [];
}

/** All change:/task: ids referenced by the messages (deduped, for one facts query). */
export function collectConsumeRefs(messages = []) {
  const changeIds = new Set();
  const taskIds = new Set();
  for (const m of messages ?? []) {
    for (const r of refsOf(m)) {
      if (r.startsWith("change:")) changeIds.add(r.slice(7));
      else if (r.startsWith("task:")) taskIds.add(r.slice(5));
    }
  }
  return { changeIds: [...changeIds].sort(), taskIds: [...taskIds].sort() };
}

/**
 * Read the Tide ledger facts the triage needs: changes.phase + task_ledger.status.
 * `db` may be injected (tests); omit to use the shared tide PG bridge; `null`
 * means "no tide target" (→ ok:false, callers must not write anything).
 */
export function collectTideFacts({ changeIds = [], taskIds = [], db } = {}) {
  const handle = db === undefined ? pgSyncDb() : db;
  if (!handle) return { ok: false, error: "no_tide_pg_target", changes: {}, tasks: {} };
  try {
    const changes = {};
    if (changeIds.length > 0) {
      const marks = changeIds.map(() => "?").join(", ");
      const rows = handle.prepare(`SELECT change_id, phase FROM changes WHERE change_id IN (${marks})`).all(...changeIds);
      for (const r of rows) changes[r.change_id] = r.phase;
    }
    const tasks = {};
    if (taskIds.length > 0) {
      const marks = taskIds.map(() => "?").join(", ");
      const rows = handle.prepare(`SELECT task_id, status FROM task_ledger WHERE task_id IN (${marks})`).all(...taskIds);
      for (const r of rows) tasks[r.task_id] = r.status;
    }
    return { ok: true, changes, tasks };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err).slice(0, 200), changes: {}, tasks: {} };
  }
}

function clipNote(text) {
  const s = String(text ?? "").trim();
  return s.length <= NOTES_CAP ? s : `${s.slice(0, NOTES_CAP - 1)}…`;
}

/**
 * One message → one disposition. Pure; never throws.
 * @returns {{id:string, action:"resolve"|"ack"|"keep", reason:string, evidence?:string[]}}
 */
export function triageMessage(msg, facts = { changes: {}, tasks: {} }) {
  const id = String(msg?.id ?? "");
  const dedupeKey = String(msg?.dedupeKey ?? "");
  if (!dedupeKey.startsWith(BLOCKER_DEDUPE_PREFIX)) {
    return { id, action: "keep", reason: "not a tide-blocker message; left for steward" };
  }
  if (msg?.state !== "open") {
    return { id, action: "keep", reason: `already ${msg?.state ?? "unknown"}` };
  }
  const refs = refsOf(msg);
  const changeIds = refs.filter((r) => r.startsWith("change:")).map((r) => r.slice(7));
  const taskIds = refs.filter((r) => r.startsWith("task:")).map((r) => r.slice(5));
  const changes = facts?.changes ?? {};
  const tasks = facts?.tasks ?? {};

  for (const cid of changeIds) {
    if (changes[cid] === "archived") {
      return {
        id,
        action: "resolve",
        reason: clipNote(`${TRIAGE_PREFIX} change ${cid} archived`),
        evidence: [`change:${cid}=archived`],
      };
    }
  }
  for (const tid of taskIds) {
    const st = tasks[tid];
    if (st === "done" || st === "cancelled") {
      return {
        id,
        action: "resolve",
        reason: clipNote(`${TRIAGE_PREFIX} task ${tid} ${st}`),
        evidence: [`task:${tid}=${st}`],
      };
    }
  }
  const stateBits = [
    ...changeIds.map((c) => `change ${c} ${changes[c] ?? "unknown"}`),
    ...taskIds.map((t) => `task ${t} ${tasks[t] ?? "unknown"}`),
  ];
  return {
    id,
    action: "ack",
    reason: clipNote(`${TRIAGE_PREFIX} claimed; ${stateBits.join("; ") || "no change/task refs"}`),
    evidence: stateBits,
  };
}

function triageOrder(msg, now) {
  const overdue = obligationOf(msg, now).overdue ? 0 : 1;
  const due = msg?.dueAt == null ? Number.MAX_SAFE_INTEGER : Number(msg.dueAt);
  return { overdue, due, created: Number(msg?.createdAt ?? 0), id: String(msg?.id ?? "") };
}

/**
 * Plan a bounded consume batch: overdue first, then due, then created.
 * Only non-terminal messages are considered.
 */
export function planInboxConsume(messages = [], facts = { changes: {}, tasks: {} }, { now = Date.now(), limit = 200 } = {}) {
  const live = (messages ?? []).filter((m) => m && !TERMINAL.has(m.state));
  live.sort((a, b) => {
    const ka = triageOrder(a, now);
    const kb = triageOrder(b, now);
    if (ka.overdue !== kb.overdue) return ka.overdue - kb.overdue;
    if (ka.due !== kb.due) return ka.due - kb.due;
    if (ka.created !== kb.created) return ka.created - kb.created;
    return ka.id < kb.id ? -1 : ka.id > kb.id ? 1 : 0;
  });
  const lim = Math.max(1, Math.min(500, Number(limit) || 200));
  const dispositions = live.slice(0, lim).map((m) => triageMessage(m, facts));
  const counts = { resolve: 0, ack: 0, keep: 0 };
  for (const d of dispositions) counts[d.action] += 1;
  return { dispositions, counts, considered: live.length, limit: lim };
}

/** Apply planned dispositions through the store state machine. Never throws on per-row errors. */
export function applyInboxConsume(store, dispositions = [], { by = STEWARD_CONSUME_BY, now = Date.now() } = {}) {
  const applied = { ack: 0, resolve: 0, skipped: 0, failed: 0 };
  const errors = [];
  for (const d of dispositions ?? []) {
    if (d.action !== "ack" && d.action !== "resolve") continue;
    try {
      store.transition(d.id, d.action === "ack" ? "acked" : "resolved", { by, now, note: d.reason });
      applied[d.action] += 1;
    } catch (err) {
      const code = err?.code ?? "error";
      if (code === "illegal_transition" || code === "not_found") {
        applied.skipped += 1;
      } else {
        applied.failed += 1;
        if (errors.length < 10) errors.push({ id: d.id, code, message: String(err?.message ?? err).slice(0, 200) });
      }
    }
  }
  return { applied, errors };
}

function inboxSnapshot(store, role, now) {
  const msgs = store.listInbox({ to: { kind: "role", id: role }, limit: 500 });
  return {
    open: msgs.length,
    overdue: msgs.filter((m) => obligationOf(m, now).overdue).length,
  };
}

/**
 * End-to-end consume (sync): read inbox → facts → plan → optionally apply → re-read.
 * `facts` may be injected (fixture / CLI --facts) — then Tide PG is untouched.
 * `tideDb` may be injected (tests); `null` = no tide target.
 */
export function consumeStewardInbox({
  env = process.env,
  sqlitePath = null,
  role = "tide-steward",
  limit = 200,
  apply = false,
  now = Date.now(),
  by = STEWARD_CONSUME_BY,
  facts: factsOverride = null,
  tideDb,
} = {}) {
  const { db, backend } = openAgentMessageDb({ env, sqlitePath });
  const store = createAgentMessageStore(db);
  store.ensureSchema();
  const before = inboxSnapshot(store, role, now);
  const messages = store.listInbox({ to: { kind: "role", id: role }, limit: 500 });

  let facts = factsOverride;
  if (!facts) {
    const { changeIds, taskIds } = collectConsumeRefs(messages);
    facts = collectTideFacts({ changeIds, taskIds, db: tideDb });
  }
  if (!facts || facts.ok === false) {
    return {
      ok: false,
      error: facts?.error ?? "facts_unavailable",
      backend,
      role,
      apply: Boolean(apply),
      before,
    };
  }

  const plan = planInboxConsume(messages, facts, { now, limit });
  const applied = apply
    ? applyInboxConsume(store, plan.dispositions, { by, now })
    : { applied: { ack: 0, resolve: 0, skipped: 0, failed: 0 }, errors: [] };
  const after = inboxSnapshot(store, role, now);
  return {
    ok: true,
    backend,
    role,
    apply: Boolean(apply),
    limit: plan.limit,
    now,
    before,
    planned: plan.counts,
    considered: plan.considered,
    applied: applied.applied,
    errors: applied.errors,
    after: { ...after, states: store.countByState() },
    sample: plan.dispositions.slice(0, 12),
  };
}
