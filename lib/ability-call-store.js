// ── ability_call_events（widget 取数与动作留痕）──────────────────────────────
// bind-ability-to-dashboard · us-widget-ability-trace
//
// 每次 widget 取数（fetch）或动作（action）落一行：谁（subject）在哪个看板/控件
// （dashboard_id / widget_id）调了哪条能力的哪个操作（ability_id / op），结果如何
// （status / error_code）、花了多久（duration_ms），用一个 trace_id 串起来。
//
// 两个实现共用同一份规范化与聚合逻辑：
//   · createAbilityCallStore({ query }) —— 生产：共享 5432 facet 库（PG）。
//   · createMemoryAbilityCallStore()    —— 测试：不依赖 PG 的等价内存实现。
//
// 落表走 CREATE TABLE IF NOT EXISTS（与 rbac_decisions 同一做法），首次写入建表，
// 不需要单独跑迁移器。

export const ABILITY_CALL_STATUSES = Object.freeze(["ok", "failed", "rejected"]);

export const ABILITY_CALL_SCHEMA_SQL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS ability_call_events (
     id bigserial PRIMARY KEY,
     trace_id text NOT NULL,
     ability_id text NOT NULL,
     op text NOT NULL,
     dashboard_id text,
     widget_id text,
     subject text NOT NULL,
     status text NOT NULL,
     error_code text,
     duration_ms integer,
     at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS ability_call_events_trace_idx ON ability_call_events (trace_id)`,
  `CREATE INDEX IF NOT EXISTS ability_call_events_dashboard_idx
     ON ability_call_events (dashboard_id, at DESC)`,
  `CREATE INDEX IF NOT EXISTS ability_call_events_ability_idx
     ON ability_call_events (ability_id, at DESC)`,
]);

export class AbilityCallStoreError extends Error {
  constructor(code, message, { status = 400, details = null } = {}) {
    super(message);
    this.name = "AbilityCallStoreError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const txt = (value) => (value === undefined || value === null ? "" : String(value).trim());

function pick(input, ...keys) {
  for (const key of keys) {
    const value = txt(input?.[key]);
    if (value) return value;
  }
  return null;
}

/**
 * 规范一条调用事件。返回 { ok, errors, event }；errors 每条都带字段路径字符串。
 * status 归一到 ok / failed / rejected 三态（success/succeeded 视为 ok）。
 */
export function normalizeCallEvent(input = {}) {
  const errors = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["event 必须是对象"], event: null };
  }
  const traceId = pick(input, "traceId", "trace_id");
  const abilityId = pick(input, "abilityId", "ability_id");
  const op = pick(input, "op");
  const subject = pick(input, "subject");
  const dashboardId = pick(input, "dashboardId", "dashboard_id");
  const widgetId = pick(input, "widgetId", "widget_id");
  const errorCode = pick(input, "errorCode", "error_code");
  const rawStatus = (pick(input, "status") || "ok").toLowerCase();
  const status = rawStatus === "success" || rawStatus === "succeeded" ? "ok" : rawStatus;

  if (!traceId) errors.push("traceId 必填（一次取数或动作的 trace_id）");
  if (!abilityId) errors.push("abilityId 必填（绑定的能力）");
  if (!op) errors.push("op 必填（绑定的操作）");
  if (!subject) errors.push("subject 必填（调用主体，必须来自已认证身份）");
  if (!ABILITY_CALL_STATUSES.includes(status)) {
    errors.push(`status 非法：${rawStatus}（可选 ${ABILITY_CALL_STATUSES.join("/")}）`);
  }

  let durationMs = null;
  const rawDuration = input.durationMs ?? input.duration_ms;
  if (rawDuration !== undefined && rawDuration !== null && rawDuration !== "") {
    const n = Number(rawDuration);
    if (!Number.isFinite(n) || n < 0) errors.push(`durationMs 必须是非负数：${String(rawDuration)}`);
    else durationMs = Math.round(n);
  }

  if (errors.length > 0) return { ok: false, errors, event: null };
  return {
    ok: true,
    errors: [],
    event: {
      traceId,
      abilityId,
      op,
      dashboardId,
      widgetId,
      subject,
      status,
      errorCode: errorCode || null,
      durationMs,
    },
  };
}

/**
 * 聚合 stats 行（{ status, ability_id, n, total_ms }）→ 看板可读的统计。
 * PG 与内存实现产出同一形状的行，所以聚合只写一份。
 */
export function aggregateCallStats(rows = []) {
  const byStatus = { ok: 0, failed: 0, rejected: 0 };
  let durationMs = 0;
  const abilities = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const n = Number(row?.n ?? 0);
    const status = String(row?.status ?? "");
    byStatus[status] = (byStatus[status] ?? 0) + n;
    durationMs += Number(row?.total_ms ?? 0);
    const abilityId = String(row?.ability_id ?? "").trim();
    if (!abilityId) continue;
    const entry = abilities.get(abilityId) ?? { abilityId, total: 0, ok: 0, failed: 0, rejected: 0 };
    entry.total += n;
    entry[status] = (entry[status] ?? 0) + n;
    abilities.set(abilityId, entry);
  }
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
  return {
    total,
    ok: byStatus.ok ?? 0,
    failed: byStatus.failed ?? 0,
    rejected: byStatus.rejected ?? 0,
    byStatus,
    durationMs,
    byAbility: [...abilities.values()].sort((a, b) => b.total - a.total || a.abilityId.localeCompare(b.abilityId)),
  };
}

/** 生产实现：共享 PG（query(sql, params) 由调用方注入，带连接池）。 */
export function createAbilityCallStore({ query } = {}) {
  if (typeof query !== "function") throw new TypeError("createAbilityCallStore requires query(sql, params)");
  let schemaReady = null;

  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const sql of ABILITY_CALL_SCHEMA_SQL) await query(sql);
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function record(event) {
    const norm = normalizeCallEvent(event);
    if (!norm.ok) throw new AbilityCallStoreError("ABILITY_CALL_INVALID", norm.errors.join("; "), { details: norm.errors });
    const e = norm.event;
    await ensureSchema();
    const r = await query(
      `INSERT INTO ability_call_events
         (trace_id, ability_id, op, dashboard_id, widget_id, subject, status, error_code, duration_ms)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING id, at`,
      [e.traceId, e.abilityId, e.op, e.dashboardId, e.widgetId, e.subject, e.status, e.errorCode, e.durationMs],
    );
    return { id: r?.rows?.[0]?.id ?? null, traceId: e.traceId, at: r?.rows?.[0]?.at ?? null };
  }

  async function stats({ dashboardId = null, since = null } = {}) {
    await ensureSchema();
    const r = await query(
      `SELECT status, ability_id, count(*)::int AS n, COALESCE(SUM(duration_ms), 0)::bigint AS total_ms
         FROM ability_call_events
        WHERE ($1::text IS NULL OR dashboard_id = $1)
          AND ($2::timestamptz IS NULL OR at >= $2::timestamptz)
        GROUP BY status, ability_id`,
      [dashboardId ? String(dashboardId) : null, since ? String(since) : null],
    );
    return aggregateCallStats(r?.rows ?? []);
  }

  return { ensureSchema, record, stats };
}

/** 内存实现：与 PG 实现同形（测试与本地演示用，不写共享库）。 */
export function createMemoryAbilityCallStore({ now = () => new Date().toISOString() } = {}) {
  const events = [];
  let nextId = 1;

  async function record(event) {
    const norm = normalizeCallEvent(event);
    if (!norm.ok) throw new AbilityCallStoreError("ABILITY_CALL_INVALID", norm.errors.join("; "), { details: norm.errors });
    const row = { id: nextId++, ...norm.event, at: now() };
    events.push(row);
    return { id: row.id, traceId: row.traceId, at: row.at };
  }

  async function stats({ dashboardId = null, since = null } = {}) {
    const grouped = new Map();
    for (const e of events) {
      if (dashboardId && e.dashboardId !== String(dashboardId)) continue;
      if (since && String(e.at) < String(since)) continue;
      const key = `${e.status}::${e.abilityId}`;
      const row = grouped.get(key) ?? { status: e.status, ability_id: e.abilityId, n: 0, total_ms: 0 };
      row.n += 1;
      row.total_ms += Number(e.durationMs ?? 0);
      grouped.set(key, row);
    }
    return aggregateCallStats([...grouped.values()]);
  }

  return { record, stats, events };
}
