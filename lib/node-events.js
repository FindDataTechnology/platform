// ── 节点事件账本（append-only，openspec: establish-tide-ops-capability, D4）─────
//
// 心跳答"在不在"，事件答"经历了什么"。这个账本只追加，每条事件带 prev_hash
// 形成哈希链：任何回改都会让后续 hash 对不上，`verifyChain` 能查出来。
//
// 语义纪律（与 `lib/board-ops.js` 的 read envelope 一致）：
//   · 账本不可读   → 调用方拿 { ok:false, code:"SOURCE_UNAVAILABLE" }，不许画 0
//   · 窗口外/无行  → replay 明确返回 outsideWindow / 空数组 + 说明，"没有事件"≠"没问题"
//
// 存储通过 `query(sql, params)` 注入（PG 或 better-sqlite3 均可），表名默认 node_events，
// 放在 fleet schema 下（生产由 search_path 决定），与 work_nodes 同库。

import { sha256Hex } from "./node-identity.js";

export const NODE_EVENT_SCHEMA = "node-event/1";

/** 首版事件类型：只允许这些 kind，写错即报错（防止账本被自由文本污染）。 */
export const NODE_EVENT_KINDS = Object.freeze([
  "agent.start",
  "agent.stop",
  "heartbeat",
  "heartbeat.gap",
  "service.state",
  "disk.pressure",
  "component.install",
  "component.remove",
  "action.request",
  "action.result",
  "credential.rotate",
  "credential.revoke",
  "identity.enroll",
]);

export const NODE_EVENT_SEVERITIES = Object.freeze(["info", "warn", "error"]);

// 并发写的防分叉闸从这一刻起生效：同一 prev_hash 只允许挂一个后继。
// 此前（2027-01-02 前）可能有并发写留下的历史分叉，无法给旧行补约束（append-only 不改旧行），
// 所以索引只覆盖此后写入；历史分叉由 verifyChain 报 CHAIN_FORK（并发），与 CHAIN_TAMPERED（改写）区分开。
export const CHAIN_GUARD_SINCE_AT = 1_798_857_000_000;

const DDL = [
  `CREATE TABLE IF NOT EXISTS node_events (
     node_id TEXT NOT NULL,
     at BIGINT NOT NULL,
     kind TEXT NOT NULL,
     subject TEXT,
     severity TEXT NOT NULL DEFAULT 'info',
     payload TEXT,
     prev_hash TEXT,
     hash TEXT NOT NULL,
     PRIMARY KEY (node_id, at)
   )`,
  `CREATE INDEX IF NOT EXISTS node_events_kind_at_idx ON node_events (kind, at DESC)`,
  `CREATE INDEX IF NOT EXISTS node_events_at_idx ON node_events (at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS node_events_chain_head_uq
     ON node_events (node_id, COALESCE(prev_hash, '')) WHERE at >= ${CHAIN_GUARD_SINCE_AT}`,
];

/** 唯一约束冲突：PG 23505 / sqlite SQLITE_CONSTRAINT*（说明同一条链上已挂过这个 prev_hash）。 */
function isUniqueViolation(err) {
  const code = err?.code ?? "";
  const msg = String(err?.message ?? "");
  return code === "23505" || code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT_PRIMARYKEY"
    || /UNIQUE constraint failed|duplicate key value/i.test(msg);
}

function toMs(value) {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function rowHash({ prevHash, nodeId, at, kind, subject, severity, payload }) {
  return sha256Hex([prevHash ?? "", nodeId, at, kind, subject ?? "", severity, payload ?? ""].join("|"));
}

export function createNodeEventStore({ query, exec } = {}) {
  if (typeof query !== "function") throw new Error("createNodeEventStore 需要 query(sql, params)");
  const run = typeof exec === "function" ? exec : query;

  async function ensureSchema() {
    for (const stmt of DDL) await run(stmt, []);
  }

  async function lastRow(nodeId) {
    const res = await query(
      `SELECT at, hash FROM node_events WHERE node_id = $1 ORDER BY at DESC LIMIT 1`,
      [String(nodeId)],
    );
    const row = res?.rows?.[0];
    return row ? { at: toMs(row.at), hash: row.hash } : null;
  }

  /**
   * 追加事件。at 单调：同一节点上永远严格递增（并发写也不会撞主键）。
   * 返回写入后的 {at, hash} 列表，便于调用方回执。
   */
  async function append({ nodeId, events = [], now = Date.now() } = {}) {
    const id = String(nodeId ?? "");
    if (!id) throw new Error("append 需要 nodeId");
    const list = Array.isArray(events) ? events : [events];
    if (!list.length) return [];
    // 两个写者（同一台机上的多份代理、或补传 + 实时上报）可能同时读到同一个链头。
    // 链闸（node_events_chain_guard）会把第二个写者挡成唯一冲突 —— 这时重读链头重写，
    // 而不是让两条事件分叉挂在同一个 prev_hash 上。
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await appendBatch({ id, list, now });
      } catch (err) {
        if (!isUniqueViolation(err) || attempt >= 5) throw err;
        await new Promise((r) => setTimeout(r, 5 * attempt));
      }
    }
  }

  async function appendBatch({ id, list, now }) {
    let prev = await lastRow(id);
    let cursor = prev ? Math.max(Number(now), prev.at + 1) : Number(now);
    const written = [];
    for (const raw of list) {
      const kind = String(raw?.kind ?? "");
      if (!NODE_EVENT_KINDS.includes(kind)) throw new Error(`未知事件类型: ${kind}`);
      const severity = String(raw?.severity ?? "info");
      if (!NODE_EVENT_SEVERITIES.includes(severity)) throw new Error(`未知 severity: ${severity}`);
      const subject = raw?.subject == null ? null : String(raw.subject);
      const payload = raw?.payload == null ? null : JSON.stringify(raw.payload);
      const at = cursor;
      const hash = rowHash({ prevHash: prev?.hash, nodeId: id, at, kind, subject, severity, payload });
      await query(
        `INSERT INTO node_events (node_id, at, kind, subject, severity, payload, prev_hash, hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, at, kind, subject, severity, payload, prev?.hash ?? null, hash],
      );
      written.push({ at, hash, kind, subject, severity });
      prev = { at, hash };
      cursor = at + 1;
    }
    return written;
  }

  /**
   * 回放。`outsideWindow` 表示查询窗口早于保留窗口 —— 这时必须让读者知道
   * "看不见"，而不是把空数组当成"无事发生"。
   */
  async function replay({ nodeId, since = null, until = null, kinds = null, limit = 500, retentionDays = 30, now = Date.now() } = {}) {
    const id = String(nodeId ?? "");
    if (!id) return { ok: false, code: "NODE_ID_REQUIRED", reason: "replay 需要 nodeId" };
    const floor = Number(now) - Number(retentionDays) * 24 * 3600 * 1000;
    const outsideWindow = since !== null && Number(since) < floor;
    const where = [`node_id = $1`];
    const params = [id];
    if (since !== null) {
      params.push(Number(since));
      where.push(`at >= $${params.length}`);
    }
    if (until !== null) {
      params.push(Number(until));
      where.push(`at <= $${params.length}`);
    }
    if (Array.isArray(kinds) && kinds.length) {
      const marks = kinds.map((k) => {
        params.push(String(k));
        return `$${params.length}`;
      });
      where.push(`kind IN (${marks.join(", ")})`);
    }
    params.push(Math.max(1, Math.min(5000, Number(limit) || 500)));
    const res = await query(
      `SELECT node_id, at, kind, subject, severity, payload, prev_hash, hash
         FROM node_events WHERE ${where.join(" AND ")} ORDER BY at ASC LIMIT $${params.length}`,
      params,
    );
    const rows = (res?.rows ?? []).map((r) => ({
      nodeId: r.node_id,
      at: toMs(r.at),
      kind: r.kind,
      subject: r.subject,
      severity: r.severity,
      payload: r.payload ? safeJson(r.payload) : null,
      hash: r.hash,
      prevHash: r.prev_hash,
    }));
    return { ok: true, events: rows, outsideWindow, retentionFloor: floor };
  }

  /** 每节点最近一条事件（用于 ops.nodes 的"最近发生了什么"）。 */
  async function latestByNode() {
    const res = await query(
      `SELECT e.node_id, e.at, e.kind, e.subject, e.severity
         FROM node_events e
         JOIN (SELECT node_id, MAX(at) AS at FROM node_events GROUP BY node_id) m
           ON m.node_id = e.node_id AND m.at = e.at`,
      [],
    );
    const map = new Map();
    for (const r of res?.rows ?? []) {
      map.set(r.node_id, { at: toMs(r.at), kind: r.kind, subject: r.subject, severity: r.severity });
    }
    return map;
  }

  /** 哈希链校验：返回第一个断点，或 ok。`skip` 里列出的已结案分叉点会被跳过继续往后校验。 */
  async function verifyChain({ nodeId, limit = 5000, skip = null } = {}) {
    const skipSet = skip instanceof Set ? skip : new Set(skip ?? []);
    const res = await query(
      `SELECT at, kind, subject, severity, payload, prev_hash, hash FROM node_events
        WHERE node_id = $1 ORDER BY at ASC LIMIT $2`,
      [String(nodeId), Number(limit) || 5000],
    );
    let prevHash = null;
    const seen = new Set();
    for (const r of res?.rows ?? []) {
      const at = toMs(r.at);
      const expected = rowHash({
        prevHash,
        nodeId: String(nodeId),
        at,
        kind: r.kind,
        subject: r.subject,
        severity: r.severity,
        payload: r.payload,
      });
      if ((r.prev_hash ?? null) !== prevHash) {
        // 两类"不连续"性质完全不同，不能都按篡改报警：
        //   · 指向链上早先某条 → 两个写者同时拿同一个链头各写一条（并发分叉，历史遗留）
        //   · 指向链上根本没有的 hash → 中间行被删/被换（改写）
        if (r.prev_hash && seen.has(r.prev_hash)) {
          if (skipSet.has(at)) {
            // 已结案的分叉点：承认它、从这条继续往下校验，好让后面的新断点还能被发现
            seen.add(r.hash);
            prevHash = r.hash;
            continue;
          }
          return {
            ok: false,
            code: "CHAIN_FORK",
            at,
            forkOf: r.prev_hash,
            reason: "并发写分叉：同一个 prev_hash 下挂了两条后继（不是改写）",
          };
        }
        return { ok: false, code: "CHAIN_BROKEN", at, reason: "prev_hash 不连续" };
      }
      if (expected !== r.hash) {
        return { ok: false, code: "CHAIN_TAMPERED", at, reason: "事件内容与 hash 不符（被改写）" };
      }
      seen.add(r.hash);
      prevHash = r.hash;
    }
    return { ok: true, checked: (res?.rows ?? []).length };
  }

  async function stats({ since = null } = {}) {
    const params = [];
    let where = "";
    if (since !== null) {
      params.push(Number(since));
      where = ` WHERE at >= $1`;
    }
    const res = await query(
      `SELECT node_id, COUNT(*) AS n, MAX(at) AS last_at FROM node_events${where} GROUP BY node_id`,
      params,
    );
    return (res?.rows ?? []).map((r) => ({ nodeId: r.node_id, count: Number(r.n), lastAt: toMs(r.last_at) }));
  }

  return { ensureSchema, append, replay, latestByNode, verifyChain, stats, lastRow, rowHash };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
