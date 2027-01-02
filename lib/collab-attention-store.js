// ── Collab attention queue PostgreSQL store (collab-attention/1) ────────────
//
// PG-only projection/index on the shared 5432 instance (same database as Work
// Narrative / Collab Standards by default). It is NOT a second decision ledger:
// source facts stay in Goal Loop, Tide changes, agent_messages and collab
// standards; this store indexes open attention items, idempotent action
// records and SLA escalation records. Decisions are written back to the source
// ledger (when applicable), the narrative timeline and agent_messages.

import { resolveWorkNarrativePgUrl } from "./work-narrative-store.js";
import {
  ATTENTION_KINDS,
  COLLAB_ATTENTION_ACTION_SCHEMA,
  COLLAB_ATTENTION_ESCALATION_SCHEMA,
  COLLAB_ATTENTION_SCHEMA,
  CollabAttentionError,
  attentionOverdue,
  computeAttentionMetrics,
  normalizeAttentionItem,
} from "./collab-attention.js";

export const COLLAB_ATTENTION_TABLE = "collab_attention_items";
export const COLLAB_ATTENTION_ACTION_TABLE = "collab_attention_actions";
export const COLLAB_ATTENTION_ESCALATION_TABLE = "collab_attention_escalations";

export const COLLAB_ATTENTION_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ${COLLAB_ATTENTION_TABLE} (
    item_id          TEXT PRIMARY KEY,
    schema           TEXT NOT NULL,
    kind             TEXT NOT NULL,
    title            TEXT NOT NULL,
    summary          TEXT NOT NULL DEFAULT '',
    source_ref       TEXT NOT NULL,
    source_link      TEXT,
    narrative_id     TEXT,
    status           TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending','approved','rejected','cancelled')),
    priority         TEXT NOT NULL DEFAULT 'normal',
    owner            TEXT,
    assignee         TEXT,
    created_at       BIGINT NOT NULL,
    updated_at       BIGINT NOT NULL,
    deadline_at      BIGINT,
    sla_ms           BIGINT,
    sla_source       TEXT,
    profile_id       TEXT NOT NULL DEFAULT 'system-default',
    profile_version  TEXT NOT NULL DEFAULT 'v1',
    profile_fallback BOOLEAN NOT NULL DEFAULT true,
    escalated_at     BIGINT,
    escalation_level INTEGER NOT NULL DEFAULT 0,
    escalated_to     TEXT,
    decision_action  TEXT,
    decision_actor   TEXT,
    decision_at      BIGINT,
    decision_reason  TEXT,
    agent_message_id TEXT,
    metadata         JSONB NOT NULL DEFAULT '{}'::jsonb
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_attention_status ON ${COLLAB_ATTENTION_TABLE} (status, deadline_at)`,
  `CREATE INDEX IF NOT EXISTS idx_collab_attention_kind ON ${COLLAB_ATTENTION_TABLE} (kind, status)`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_ATTENTION_ACTION_TABLE} (
    action_id        TEXT PRIMARY KEY,
    schema           TEXT NOT NULL,
    item_id          TEXT NOT NULL,
    action           TEXT NOT NULL CHECK (action IN ('approve','reject','assign')),
    actor            TEXT NOT NULL,
    target           TEXT,
    reason           TEXT,
    agent_message_id TEXT,
    created_at       BIGINT NOT NULL,
    metadata         JSONB NOT NULL DEFAULT '{}'::jsonb
  )`,
  `CREATE INDEX IF NOT EXISTS idx_collab_attention_actions_item ON ${COLLAB_ATTENTION_ACTION_TABLE} (item_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS ${COLLAB_ATTENTION_ESCALATION_TABLE} (
    escalation_id   TEXT PRIMARY KEY,
    schema          TEXT NOT NULL,
    item_id         TEXT NOT NULL,
    level           INTEGER NOT NULL DEFAULT 1,
    profile_id      TEXT NOT NULL,
    profile_version TEXT NOT NULL,
    sla_ms          BIGINT NOT NULL,
    deadline_at     BIGINT,
    overdue_ms      BIGINT NOT NULL,
    escalated_to    TEXT,
    created_at      BIGINT NOT NULL,
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    UNIQUE (item_id, level)
  )`,
]);

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return value;
}

function numberOrNull(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function decodeItemRow(row) {
  if (!row) return null;
  const owner = row.owner ?? null;
  const assignee = row.assignee ?? null;
  return {
    schema: row.schema ?? COLLAB_ATTENTION_SCHEMA,
    itemId: row.item_id,
    kind: row.kind,
    title: row.title,
    summary: row.summary ?? "",
    sourceRef: row.source_ref,
    sourceLink: row.source_link ?? null,
    narrativeId: row.narrative_id ?? null,
    status: row.status,
    priority: row.priority ?? "normal",
    owner,
    assignee,
    effectiveOwner: assignee || owner || null,
    createdAt: numberOrNull(row.created_at),
    updatedAt: numberOrNull(row.updated_at),
    deadlineAt: numberOrNull(row.deadline_at),
    slaMs: numberOrNull(row.sla_ms),
    slaSource: row.sla_source ?? null,
    profileId: row.profile_id ?? "system-default",
    profileVersion: row.profile_version ?? "v1",
    profileFallback: row.profile_fallback === true,
    escalatedAt: numberOrNull(row.escalated_at),
    escalationLevel: Number(row.escalation_level ?? 0),
    escalatedTo: row.escalated_to ?? null,
    decisionAction: row.decision_action ?? null,
    decisionActor: row.decision_actor ?? null,
    decisionAt: numberOrNull(row.decision_at),
    decisionReason: row.decision_reason ?? null,
    agentMessageId: row.agent_message_id ?? null,
    metadata: parseJson(row.metadata, {}),
  };
}

function decodeActionRow(row) {
  if (!row) return null;
  return {
    schema: row.schema ?? COLLAB_ATTENTION_ACTION_SCHEMA,
    actionId: row.action_id,
    itemId: row.item_id,
    action: row.action,
    actor: row.actor,
    target: row.target ?? null,
    reason: row.reason ?? null,
    agentMessageId: row.agent_message_id ?? null,
    createdAt: numberOrNull(row.created_at),
    metadata: parseJson(row.metadata, {}),
  };
}

function decodeEscalationRow(row) {
  if (!row) return null;
  return {
    schema: row.schema ?? COLLAB_ATTENTION_ESCALATION_SCHEMA,
    escalationId: row.escalation_id,
    itemId: row.item_id,
    level: Number(row.level ?? 1),
    profileId: row.profile_id,
    profileVersion: row.profile_version,
    slaMs: numberOrNull(row.sla_ms),
    deadlineAt: numberOrNull(row.deadline_at),
    overdueMs: numberOrNull(row.overdue_ms),
    escalatedTo: row.escalated_to ?? null,
    createdAt: numberOrNull(row.created_at),
    metadata: parseJson(row.metadata, {}),
  };
}

function stableJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
}

function sameSourceFields(a, b) {
  return a.title === b.title
    && a.summary === b.summary
    && a.sourceRef === b.sourceRef
    && (a.sourceLink ?? null) === (b.sourceLink ?? null)
    && (a.narrativeId ?? null) === (b.narrativeId ?? null)
    && a.priority === b.priority
    && (a.owner ?? null) === (b.owner ?? null)
    && a.deadlineAt === b.deadlineAt
    && a.slaMs === b.slaMs
    && a.profileId === b.profileId
    && a.profileVersion === b.profileVersion
    && a.slaSource === b.slaSource
    && a.profileFallback === b.profileFallback
    && stableJson(a.metadata ?? {}) === stableJson(b.metadata ?? {});
}

export function createCollabAttentionStore({ url = null, env = process.env, query = null, pool = null } = {}) {
  let ownPool = null;
  let runQuery = query;
  if (!runQuery) {
    const resolved = resolveWorkNarrativePgUrl({ url, env });
    if (!resolved) {
      throw new CollabAttentionError(
        "COLLAB_ATTENTION_PG_REQUIRED",
        "Attention queue 需要 PostgreSQL（共享 5432 实例）：请设置 FACET_NARRATIVE_DATABASE_URL，或配置 TIDE_PG_* / ~/.facet/tide-pg.env",
      );
    }
    runQuery = async (sql, params) => {
      if (!ownPool) {
        const { default: pg } = await import("pg");
        ownPool = pool ?? new pg.Pool({
          connectionString: resolved,
          max: 4,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5_000,
        });
      }
      return ownPool.query(sql, params);
    };
  }

  let schemaReady = null;
  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const ddl of COLLAB_ATTENTION_DDL) await runQuery(ddl, []);
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function getItem(itemId) {
    await ensureSchema();
    const res = await runQuery(`SELECT * FROM ${COLLAB_ATTENTION_TABLE} WHERE item_id = $1`, [String(itemId)]);
    return decodeItemRow(res.rows?.[0] ?? null);
  }

  async function listAllItems() {
    await ensureSchema();
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_ATTENTION_TABLE} ORDER BY created_at ASC, item_id ASC`,
      [],
    );
    return (res.rows ?? []).map(decodeItemRow);
  }

  async function listItems({ status = null, kind = null, q = null, limit = 100 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    if (status) {
      params.push(String(status));
      where.push(`status = $${params.length}`);
    }
    if (kind) {
      params.push(String(kind));
      where.push(`kind = $${params.length}`);
    }
    const needle = typeof q === "string" ? q.trim() : "";
    if (needle) {
      params.push(`%${needle.replace(/[%_]/g, (ch) => `\\${ch}`)}%`);
      const p = `$${params.length}`;
      where.push(`(item_id ILIKE ${p} ESCAPE '\\' OR title ILIKE ${p} ESCAPE '\\' OR summary ILIKE ${p} ESCAPE '\\' OR source_ref ILIKE ${p} ESCAPE '\\' OR narrative_id ILIKE ${p} ESCAPE '\\')`);
    }
    params.push(500);
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_ATTENTION_TABLE}
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY created_at ASC, item_id ASC
        LIMIT $${params.length}`,
      params,
    );
    const lim = Math.min(500, Math.max(1, Number(limit) || 100));
    return (res.rows ?? []).map(decodeItemRow).slice(0, lim);
  }

  async function listActions({ itemId = null, limit = 200 } = {}) {
    await ensureSchema();
    const params = [];
    let where = "";
    if (itemId) {
      params.push(String(itemId));
      where = "WHERE item_id = $1";
    }
    params.push(Math.min(1000, Math.max(1, Number(limit) || 200)));
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_ATTENTION_ACTION_TABLE} ${where}
        ORDER BY created_at ASC, action_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res.rows ?? []).map(decodeActionRow);
  }

  async function getAction(actionId) {
    await ensureSchema();
    const res = await runQuery(`SELECT * FROM ${COLLAB_ATTENTION_ACTION_TABLE} WHERE action_id = $1`, [String(actionId)]);
    return decodeActionRow(res.rows?.[0] ?? null);
  }

  async function deleteAction(actionId) {
    await ensureSchema();
    await runQuery(`DELETE FROM ${COLLAB_ATTENTION_ACTION_TABLE} WHERE action_id = $1`, [String(actionId)]);
  }

  async function listEscalations({ itemId = null, limit = 500 } = {}) {
    await ensureSchema();
    const params = [];
    let where = "";
    if (itemId) {
      params.push(String(itemId));
      where = "WHERE item_id = $1";
    }
    params.push(Math.min(1000, Math.max(1, Number(limit) || 500)));
    const res = await runQuery(
      `SELECT * FROM ${COLLAB_ATTENTION_ESCALATION_TABLE} ${where}
        ORDER BY created_at ASC, escalation_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res.rows ?? []).map(decodeEscalationRow);
  }

  async function insertItem(item) {
    await runQuery(
      `INSERT INTO ${COLLAB_ATTENTION_TABLE}
        (item_id, schema, kind, title, summary, source_ref, source_link, narrative_id, status, priority,
         owner, assignee, created_at, updated_at, deadline_at, sla_ms, sla_source, profile_id, profile_version,
         profile_fallback, escalated_at, escalation_level, escalated_to, decision_action, decision_actor,
         decision_at, decision_reason, agent_message_id, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29::jsonb)
       RETURNING *`,
      [
        item.itemId, item.schema ?? COLLAB_ATTENTION_SCHEMA, item.kind, item.title, item.summary ?? "", item.sourceRef,
        item.sourceLink ?? null, item.narrativeId ?? null, item.status ?? "pending", item.priority ?? "normal",
        item.owner ?? null, item.assignee ?? null, item.createdAt, item.updatedAt ?? item.createdAt,
        item.deadlineAt ?? null, item.slaMs ?? null, item.slaSource ?? null, item.profileId, item.profileVersion,
        Boolean(item.profileFallback), item.escalatedAt ?? null, Number(item.escalationLevel ?? 0), item.escalatedTo ?? null,
        item.decisionAction ?? null, item.decisionActor ?? null, item.decisionAt ?? null, item.decisionReason ?? null,
        item.agentMessageId ?? null, JSON.stringify(item.metadata ?? {}),
      ],
    );
  }

  /**
   * Sync collected derived-source items into the index. Pending rows update in
   * place; terminal rows are never reopened; pending derived rows whose source
   * disappeared are marked cancelled. Manual requests are owned by the store
   * and never touched here.
   */
  async function syncDerivedItems({ items = [], profile, now = Date.now(), sourceKinds = null } = {}) {
    await ensureSchema();
    const ts = Number(now);
    const byId = new Map();
    for (const raw of items) {
      if (!raw) continue;
      const normalized = normalizeAttentionItem(raw, { profile, now: ts });
      byId.set(normalized.itemId, normalized);
    }
    const existingRows = await listAllItems();
    const existingById = new Map(existingRows.map((it) => [it.itemId, it]));
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    let skippedTerminal = 0;
    let cancelled = 0;
    const derivedKinds = new Set(sourceKinds ?? ATTENTION_KINDS.filter((k) => k !== "manual_request"));

    for (const item of byId.values()) {
      const current = existingById.get(item.itemId);
      if (!current) {
        await insertItem(item);
        created += 1;
        continue;
      }
      if (current.status !== "pending") {
        skippedTerminal += 1;
        continue;
      }
      const next = {
        ...item,
        assignee: current.assignee ?? null,
        escalatedAt: current.escalatedAt ?? null,
        escalationLevel: current.escalationLevel ?? 0,
        escalatedTo: current.escalatedTo ?? null,
        updatedAt: item.updatedAt ?? ts,
      };
      if (sameSourceFields(current, next)) {
        unchanged += 1;
        continue;
      }
      await runQuery(
        `UPDATE ${COLLAB_ATTENTION_TABLE}
            SET title=$2, summary=$3, source_ref=$4, source_link=$5, narrative_id=$6, priority=$7, owner=$8,
                updated_at=$9, deadline_at=$10, sla_ms=$11, sla_source=$12, profile_id=$13, profile_version=$14,
                profile_fallback=$15, metadata=$16::jsonb
          WHERE item_id=$1 AND status='pending'`,
        [
          item.itemId, next.title, next.summary, next.sourceRef, next.sourceLink, next.narrativeId, next.priority,
          next.owner, next.updatedAt, next.deadlineAt, next.slaMs, next.slaSource, next.profileId, next.profileVersion,
          Boolean(next.profileFallback), JSON.stringify(next.metadata ?? {}),
        ],
      );
      updated += 1;
    }

    const presentDerived = new Set([...byId.keys()]);
    for (const current of existingRows) {
      if (current.status !== "pending") continue;
      if (!derivedKinds.has(current.kind)) continue;
      if (presentDerived.has(current.itemId)) continue;
      await runQuery(
        `UPDATE ${COLLAB_ATTENTION_TABLE}
            SET status='cancelled', decision_action='source_resolved', decision_at=$2,
                decision_reason='source no longer pending', updated_at=$2
          WHERE item_id=$1 AND status='pending'`,
        [current.itemId, ts],
      );
      cancelled += 1;
    }

    return {
      scanned: byId.size,
      created,
      updated,
      unchanged,
      skippedTerminal,
      cancelled,
    };
  }

  async function upsertManualItem({ item, profile, now = Date.now() } = {}) {
    await ensureSchema();
    const normalized = normalizeAttentionItem(item, { profile, now: Number(now) });
    const existing = await getItem(normalized.itemId);
    if (existing) return { item: existing, created: false };
    await insertItem(normalized);
    return { item: await getItem(normalized.itemId), created: true };
  }

  /** Shallow-merge metadata JSONB (e.g. action approval consumption receipt). */
  async function patchItemMetadata({ itemId, patch = {}, now = Date.now() } = {}) {
    await ensureSchema();
    const res = await runQuery(
      `UPDATE ${COLLAB_ATTENTION_TABLE}
          SET metadata = metadata || $2::jsonb, updated_at=$3
        WHERE item_id=$1
        RETURNING *`,
      [String(itemId), JSON.stringify(patch ?? {}), Number(now)],
    );
    if (!res.rows?.[0]) {
      throw new CollabAttentionError("COLLAB_ATTENTION_NOT_FOUND", `attention item 不存在：${itemId}`, { itemId });
    }
    return decodeItemRow(res.rows[0]);
  }

  async function recordAction({
    actionId,
    itemId,
    action,
    actor,
    target = null,
    reason = null,
    agentMessageId = null,
    metadata = {},
    now = Date.now(),
  }) {
    await ensureSchema();
    const res = await runQuery(
      `INSERT INTO ${COLLAB_ATTENTION_ACTION_TABLE}
        (action_id, schema, item_id, action, actor, target, reason, agent_message_id, created_at, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
       ON CONFLICT (action_id) DO NOTHING
       RETURNING *`,
      [
        actionId, COLLAB_ATTENTION_ACTION_SCHEMA, itemId, action, actor, target, reason, agentMessageId,
        Number(now), JSON.stringify(metadata ?? {}),
      ],
    );
    if (res.rows?.[0]) return { created: true, action: decodeActionRow(res.rows[0]) };
    return { created: false, action: await getAction(actionId) };
  }

  async function applyItemAction({ itemId, action, actor, reason = null, assignee = null, agentMessageId = null, now = Date.now() } = {}) {
    await ensureSchema();
    const ts = Number(now);
    if (action === "assign") {
      const res = await runQuery(
        `UPDATE ${COLLAB_ATTENTION_TABLE}
            SET assignee=$2, updated_at=$3,
                metadata = metadata || $4::jsonb
          WHERE item_id=$1 AND status='pending'
          RETURNING *`,
        [String(itemId), assignee, ts, JSON.stringify({ assignedBy: actor, assignedAt: ts })],
      );
      if (!res.rows?.[0]) {
        const existing = await getItem(itemId);
        if (!existing) throw new CollabAttentionError("COLLAB_ATTENTION_NOT_FOUND", `attention item 不存在：${itemId}`);
        throw new CollabAttentionError("COLLAB_ATTENTION_ALREADY_DECIDED", `attention item ${itemId} 已处于 ${existing.status}`, { itemId, status: existing.status });
      }
      return decodeItemRow(res.rows[0]);
    }
    if (action !== "approve" && action !== "reject") {
      throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", `未知 action：${action}`);
    }
    const status = action === "approve" ? "approved" : "rejected";
    const res = await runQuery(
      `UPDATE ${COLLAB_ATTENTION_TABLE}
          SET status=$2, decision_action=$3, decision_actor=$4, decision_at=$5, decision_reason=$6,
              agent_message_id=COALESCE($7, agent_message_id), updated_at=$5
        WHERE item_id=$1 AND status='pending'
        RETURNING *`,
      [String(itemId), status, action, actor, ts, reason, agentMessageId],
    );
    if (!res.rows?.[0]) {
      const existing = await getItem(itemId);
      if (!existing) throw new CollabAttentionError("COLLAB_ATTENTION_NOT_FOUND", `attention item 不存在：${itemId}`);
      throw new CollabAttentionError("COLLAB_ATTENTION_ALREADY_DECIDED", `attention item ${itemId} 已处于 ${existing.status}`, { itemId, status: existing.status });
    }
    return decodeItemRow(res.rows[0]);
  }

  async function setItemAgentMessage({ itemId, agentMessageId, now = Date.now() } = {}) {
    await ensureSchema();
    await runQuery(
      `UPDATE ${COLLAB_ATTENTION_TABLE} SET agent_message_id = COALESCE(agent_message_id, $2), updated_at = $3 WHERE item_id = $1`,
      [String(itemId), agentMessageId, Number(now)],
    );
    return getItem(itemId);
  }

  async function recordEscalation({ item, profile, level = 1, now = Date.now(), escalatedTo = null } = {}) {
    await ensureSchema();
    if (!item) throw new CollabAttentionError("COLLAB_ATTENTION_NOT_FOUND", "recordEscalation 需要 item");
    const ts = Number(now);
    const { overdue, overdueMs } = attentionOverdue(item, ts);
    if (!overdue) return { created: false, escalation: null, overdue: false };
    const escalationId = `esc:${item.itemId}:${level}`;
    const target = escalatedTo || item.assignee || item.owner || "collab-owner";
    const res = await runQuery(
      `INSERT INTO ${COLLAB_ATTENTION_ESCALATION_TABLE}
        (escalation_id, schema, item_id, level, profile_id, profile_version, sla_ms, deadline_at, overdue_ms,
         escalated_to, created_at, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)
       ON CONFLICT (item_id, level) DO NOTHING
       RETURNING *`,
      [
        escalationId, COLLAB_ATTENTION_ESCALATION_SCHEMA, item.itemId, level, profile.profileId, profile.profileVersion,
        item.slaMs ?? 0, item.deadlineAt ?? null, overdueMs, target, ts,
        JSON.stringify({ kind: item.kind, profileFallback: Boolean(profile.profileFallback), sourceRef: item.sourceRef }),
      ],
    );
    if (!res.rows?.[0]) {
      const existing = await listEscalations({ itemId: item.itemId });
      return { created: false, escalation: existing.find((e) => e.level === level) ?? null, overdue: true };
    }
    await runQuery(
      `UPDATE ${COLLAB_ATTENTION_TABLE}
          SET escalated_at=$2, escalation_level=GREATEST(escalation_level,$3), escalated_to=$4, updated_at=$2
        WHERE item_id=$1 AND status='pending'`,
      [item.itemId, ts, level, target],
    );
    return { created: true, escalation: decodeEscalationRow(res.rows[0]), overdue: true };
  }

  async function metricData() {
    await ensureSchema();
    const [items, actions, escalations] = await Promise.all([
      listAllItems(),
      listActions({ limit: 1000 }),
      listEscalations({ limit: 1000 }),
    ]);
    return { items, actions, escalations };
  }

  async function getMetrics({ now = Date.now(), profile = null } = {}) {
    const { items, actions, escalations } = await metricData();
    return computeAttentionMetrics({ items, actions, escalations, now: Number(now), profile });
  }

  async function close() {
    if (ownPool) {
      await ownPool.end();
      ownPool = null;
    }
  }

  return {
    ensureSchema,
    getItem,
    listAllItems,
    listItems,
    listActions,
    getAction,
    deleteAction,
    listEscalations,
    syncDerivedItems,
    upsertManualItem,
    patchItemMetadata,
    recordAction,
    applyItemAction,
    setItemAgentMessage,
    recordEscalation,
    getMetrics,
    close,
  };
}
