// ── Anonymous solution-ops read faces for platform-hosted domains ────────────
//
// FACET's `/api/solutions/:id/ops` consumes a domain-owned `solution-ops/v1`
// report (evaluation + monitoring + metrics). Four domains live on the platform
// database or on its live in-cluster services:
//   · yizuo-platform      — platform DB (`zhiyu` workspace tables + platform read)
//   · serious-social      — 智语 workspaces: rooms / messages / meetings
//   · marketing           — marketing conversion ledger (`marketing_events`)
//   · wanxing            — real wanxing facade public ops overview
//   · investment-research — real fd-daas-mcp ops endpoint (platform proxies it)
//
// Boundary: anonymous GET, read-only. Every response is aggregate counts,
// statuses and dates only — no emails, room titles, message bodies, order refs,
// upstream URLs or credentials. If a source cannot be read the route answers
// 503 (FACET treats it as upstream unavailable) instead of inventing green.

import pg from "pg";
import { platformPgUrl } from "../../lib/platform-pg-url.js";
import { facetPgUrl } from "../../lib/facet-pg-store.js";
import { zhiyuPgUrl } from "../../lib/zhiyu-pg-store.js";
import { fetchWithTimeout } from "../../lib/fetch-with-timeout.js";

export const DOMAIN_OPS_PATHS = Object.freeze([
  "/api/solution/yizuo-platform/ops",
  "/api/solution/serious-social/ops",
  "/api/solution/marketing/ops",
  "/api/solution/wanxing/ops",
  "/api/solution/investment-research/ops",
]);

const SCHEMA = "solution-ops/v1";
const DAY_MS = 86_400_000;
const nowMs = (now) => (typeof now === "function" ? now() : now ?? Date.now());

function isoNow(now) {
  return new Date(nowMs(now)).toISOString();
}

function toMs(ts) {
  if (ts == null) return null;
  if (typeof ts === "number") return Number.isFinite(ts) ? ts : null;
  const s = String(ts).trim();
  // PostgreSQL bigint 经 pg 驱动返回字符串（如 max(at_ms)::bigint）；纯数字串按
  // epoch 毫秒解析，不能交给 Date.parse（会得到 NaN → 误报「暂无事件」）。
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  const d = Date.parse(s);
  return Number.isFinite(d) ? d : null;
}

function ageDays(ts, now) {
  const ms = toMs(ts);
  if (ms == null) return null;
  return Math.max(0, Math.round(((nowMs(now) - ms) / DAY_MS) * 10) / 10);
}

function fmtDate(ts) {
  const ms = toMs(ts);
  if (ms == null) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

function check(id, label, status, detail) {
  return { id, label, ok: status !== "fail", status, detail };
}

function deriveStatus(items) {
  if (items.some((x) => x.status === "fail")) return "fail";
  if (items.some((x) => x.status === "warn")) return "warn";
  return "pass";
}

function summarize(items, noun) {
  const counts = { pass: 0, warn: 0, fail: 0, blocked: 0 };
  for (const x of items) counts[x.status] = (counts[x.status] ?? 0) + 1;
  return {
    status: deriveStatus(items),
    summary: `${items.length} 项${noun}：pass ${counts.pass}、warn ${counts.warn}、fail ${counts.fail}、blocked ${counts.blocked}`,
    counts,
  };
}

export function buildOpsReport({ domain, source, checks, signals, metrics, now = Date.now }) {
  const ev = summarize(checks, "检查");
  const mon = summarize(signals, "信号");
  return {
    schema: SCHEMA,
    domain,
    generated_at: isoNow(now),
    available: true,
    source,
    evaluation: {
      available: true,
      status: ev.status,
      source,
      generated_at: isoNow(now),
      summary: ev.summary,
      counts: ev.counts,
      checks,
    },
    monitoring: {
      available: true,
      status: mon.status,
      source,
      generated_at: isoNow(now),
      summary: mon.summary,
      counts: mon.counts,
      signals,
    },
    metrics,
  };
}

function metric(id, label, value, status, threshold, source) {
  return { id, label, value, status, threshold, source };
}

// ── Platform DB access (read-only; one short-lived client per request) ──────

async function withDb(fn, resolveUrl) {
  const url = resolveUrl();
  if (!url) throw Object.assign(new Error("platform database not configured"), { code: "PG_UNCONFIGURED" });
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

// 智语 / 营销在部署形态上可以落在同一个 platform 库，也可以按组件逻辑隔离
// 到独立库（本机单 PG 实例上的 zhiyu / facet 库）。解析顺序先看专属库
// URL，再回退 platform 库（hosted 单库形态）。
async function withZhiyuDb(fn) {
  return withDb(fn, () => zhiyuPgUrl() || platformPgUrl());
}

async function withMarketingDb(fn) {
  return withDb(fn, () => platformPgUrl() || facetPgUrl());
}

const ZHIYU_STATS_SQL = `
  SELECT
    (SELECT count(*) FROM zhiyu.zy_rooms)::int AS rooms,
    (SELECT count(*) FROM zhiyu.zy_rooms WHERE status = 'active')::int AS active_rooms,
    (SELECT count(*) FROM zhiyu.zy_room_members)::int AS members,
    (SELECT count(*) FROM zhiyu.zy_room_messages)::int AS messages,
    (SELECT count(*) FROM zhiyu.zy_room_messages
       WHERE created_at >= (extract(epoch FROM now() AT TIME ZONE 'UTC') * 1000 - 7 * 86400 * 1000))::int AS messages_7d,
    (SELECT count(*) FROM zhiyu.zy_room_messages WHERE kind IN ('human', 'agent'))::int AS dialogue_messages,
    (SELECT max(created_at)::bigint FROM zhiyu.zy_room_messages) AS last_message_at,
    (SELECT count(*) FROM zhiyu.zy_meetings)::int AS meetings,
    (SELECT count(*) FROM zhiyu.zy_meetings WHERE status = 'open')::int AS open_meetings,
    (SELECT max(created_at)::bigint FROM zhiyu.zy_meetings) AS last_meeting_at,
    (SELECT count(*) FROM zhiyu.zy_meeting_participants)::int AS participants,
    (SELECT count(*) FROM zhiyu.zy_notifications)::int AS notifications,
    (SELECT count(*) FROM zhiyu.zy_identity_links)::int AS identity_links
`;

export async function readZhiyuStats(query) {
  const { rows } = await query(ZHIYU_STATS_SQL);
  return rows[0];
}

function zhiyuFreshnessSignal(lastMessageAt, now, label = "智语消息新鲜度") {
  const days = ageDays(lastMessageAt, now);
  const ok = days != null && days <= 14;
  return {
    id: "data:message_freshness",
    label,
    ok,
    status: ok ? "pass" : "fail",
    detail: days == null
      ? "无消息记录 · 阈值 ≤ 14 天"
      : `最近消息 ${fmtDate(lastMessageAt)}（${days} 天前） · 阈值 ≤ 14 天`,
  };
}

export function buildSeriousSocialOps({ stats, dbMs, now = Date.now, source = "platform:zhiyu-ops" }) {
  const s = stats || {};
  const lastAge = ageDays(s.last_message_at, now);
  const msgOk = Number(s.messages || 0) > 0;
  const recentOk = s.messages_7d != null && s.messages_7d > 0;
  const roomsOk = Number(s.rooms || 0) > 0 && Number(s.members || 0) > 0;
  const meetingsStale = s.open_meetings > 0 && (ageDays(s.last_meeting_at, now) ?? 0) > 14;
  const checks = [
    check("service_health", "智语服务与数据库探针", dbMs != null && dbMs < 5000 ? "pass" : "warn",
      `平台库可读（${dbMs ?? "?"}ms）`),
    check("workspace_ledger", "智语房间与成员台账", roomsOk ? "pass" : "fail",
      `${s.rooms ?? 0} 个房间（活跃 ${s.active_rooms ?? 0}）、${s.members ?? 0} 名成员`),
    check("dialogue_flow", "对话消息流动", msgOk && recentOk ? "pass" : msgOk ? "warn" : "fail",
      `${s.messages ?? 0} 条消息（对话 ${s.dialogue_messages ?? 0} 条）· 近 7 天 ${s.messages_7d ?? 0} 条` +
        (lastAge == null ? "" : ` · 最近 ${fmtDate(s.last_message_at)}（${lastAge} 天前）`)),
    check("meetings", "会议记录", s.meetings > 0 ? (meetingsStale ? "warn" : "pass") : "fail",
      `${s.meetings ?? 0} 场会议（open ${s.open_meetings ?? 0}）` +
        (s.last_meeting_at ? ` · 最近 ${fmtDate(s.last_meeting_at)}` : "")),
  ];
  const signals = [
    {
      id: "db:zhiyu",
      label: "智语数据库",
      ok: dbMs != null,
      status: dbMs != null && dbMs < 5000 ? "pass" : "fail",
      detail: `可读 · ${dbMs ?? "?"}ms · 房间 ${s.rooms ?? 0} / 成员 ${s.members ?? 0} / 消息 ${s.messages ?? 0}`,
    },
    zhiyuFreshnessSignal(s.last_message_at, now),
    {
      id: "data:meeting_freshness",
      label: "会议数据新鲜度",
      ok: !meetingsStale,
      status: meetingsStale ? "warn" : "pass",
      detail: s.last_meeting_at
        ? `最近会议 ${fmtDate(s.last_meeting_at)}（${ageDays(s.last_meeting_at, now)} 天前） · open ${s.open_meetings ?? 0}`
        : "无会议记录",
    },
    {
      id: "data:topic_subscriptions",
      label: "主题订阅",
      ok: true,
      status: "pass",
      detail: `通知 ${s.notifications ?? 0} 条 · 身份绑定 ${s.identity_links ?? 0} 条`,
    },
  ];
  const metrics = [
    metric("service_db", "智语数据库可读", dbMs != null ? "1/1" : "0/1", dbMs != null ? "pass" : "fail", "数据库可读", source),
    metric("social_rooms", "房间数", s.rooms ?? 0, "pass", "≥ 1", source),
    metric("social_members", "成员数", s.members ?? 0, "pass", "≥ 1", source),
    metric("social_messages", "消息数", s.messages ?? 0, "pass", "≥ 1", source),
    metric("social_messages_7d", "近 7 天消息", s.messages_7d ?? 0, recentOk ? "pass" : "warn", "> 0", source),
    metric("social_meetings", "会议数", s.meetings ?? 0, s.meetings > 0 ? "pass" : "fail", "≥ 1", source),
  ];
  return buildOpsReport({ domain: "serious-social", source, checks, signals, metrics, now });
}

export function buildYizuoPlatformOps({ stats, dbMs, now = Date.now, source = "platform:zhiyu-ops" }) {
  const s = stats || {};
  const lastAge = ageDays(s.last_message_at, now);
  const recentOk = s.messages_7d != null && s.messages_7d > 0;
  const checks = [
    check("service_health", "平台服务探针", dbMs != null && dbMs < 5000 ? "pass" : "warn", `平台库可读（${dbMs ?? "?"}ms）`),
    check("workspace_rooms", "工作区房间台账", s.rooms > 0 ? "pass" : "fail", `${s.rooms ?? 0} 个房间（活跃 ${s.active_rooms ?? 0}）`),
    check("workspace_activity", "平台近期活动", recentOk ? "pass" : s.messages > 0 ? "warn" : "fail",
      `消息 ${s.messages ?? 0} 条 · 近 7 天 ${s.messages_7d ?? 0} 条` + (lastAge == null ? "" : ` · 最近 ${fmtDate(s.last_message_at)}（${lastAge} 天前）`)),
    check("meetings", "会议与参与记录", s.meetings > 0 ? "pass" : "warn", `${s.meetings ?? 0} 场 · 参与记录 ${s.participants ?? 0} 条`),
  ];
  const signals = [
    {
      id: "service:platform",
      label: "平台服务",
      ok: dbMs != null,
      status: dbMs != null && dbMs < 5000 ? "pass" : "fail",
      detail: `平台库可读 · ${dbMs ?? "?"}ms`,
    },
    zhiyuFreshnessSignal(s.last_message_at, now, "平台工作区最新活动"),
    {
      id: "data:meetings_open",
      label: "未收口会议",
      ok: (s.open_meetings ?? 0) === 0,
      status: (s.open_meetings ?? 0) === 0 ? "pass" : "warn",
      detail: `open 会议 ${s.open_meetings ?? 0} / 共 ${s.meetings ?? 0}`,
    },
    {
      id: "data:identity_links",
      label: "跨渠道身份绑定",
      ok: true,
      status: "pass",
      detail: `身份绑定 ${s.identity_links ?? 0} 条 · 通知 ${s.notifications ?? 0} 条`,
    },
  ];
  const metrics = [
    metric("service_probes", "平台库探针", dbMs != null ? "1/1" : "0/1", dbMs != null ? "pass" : "fail", "数据库可读", source),
    metric("platform_rooms", "房间数", s.rooms ?? 0, "pass", "≥ 1", source),
    metric("platform_messages", "消息数", s.messages ?? 0, "pass", "≥ 1", source),
    metric("platform_messages_7d", "近 7 天消息", s.messages_7d ?? 0, recentOk ? "pass" : "warn", "> 0", source),
    metric("platform_meetings", "会议数", s.meetings ?? 0, "pass", "≥ 1", source),
  ];
  return buildOpsReport({ domain: "yizuo-platform", source, checks, signals, metrics, now });
}

function quoteIdent(ident) {
  return `"${String(ident).replace(/"/g, '""')}"`;
}

export async function readMarketingStats(client, now = Date.now) {
  const { rows: schemas } = await client.query(
    `SELECT table_schema,
            bool_or(column_name = 'name') AS has_name,
            bool_or(column_name = 'at_ms') AS has_at_ms,
            bool_or(column_name = 'order_ref') AS has_order_ref
       FROM information_schema.columns
      WHERE table_name = 'marketing_events'
        AND (table_schema LIKE 'cell_%' OR table_schema = 'main')
      GROUP BY table_schema
     HAVING bool_or(column_name = 'name') AND bool_or(column_name = 'at_ms')
      ORDER BY table_schema`,
  );
  if (schemas.length === 0) {
    return { tables: 0, total: 0, last_7d: 0, page_views: 0, cta_clicks: 0, bookings: 0, bookings_with_order_ref: 0, last_at: null };
  }
  // Early cell schemas predate the order_ref column. Select NULL there instead
  // of failing the whole UNION with 42703 (which would turn the domain face
  // into "solution-ops unavailable" while later tables have the column).
  const union = schemas
    .map(({ table_schema: s, has_order_ref: hasOrderRef }) =>
      `SELECT name, at_ms, ${hasOrderRef ? "order_ref" : "NULL::text AS order_ref"} FROM ${quoteIdent(s)}.marketing_events`)
    .join(" UNION ALL ");
  const cutoff = nowMs(now) - 7 * DAY_MS;
  const { rows } = await client.query(
    `SELECT count(*)::int AS total,
            max(at_ms)::bigint AS last_at,
            count(*) FILTER (WHERE at_ms >= $1)::int AS last_7d,
            count(*) FILTER (WHERE name = 'page_view')::int AS page_views,
            count(*) FILTER (WHERE name = 'cta_click')::int AS cta_clicks,
            count(*) FILTER (WHERE name = 'booking_converted')::int AS bookings,
            count(*) FILTER (WHERE name = 'booking_converted' AND order_ref IS NOT NULL AND order_ref <> '')::int AS bookings_with_order_ref
       FROM (${union}) AS events`,
    [cutoff],
  );
  return { tables: schemas.length, ...rows[0] };
}

export function buildMarketingOps({ stats, dbMs, now = Date.now, source = "platform:marketing-events" }) {
  const s = stats || {};
  const lastAge = ageDays(s.last_at, now);
  const freshDays = lastAge != null && lastAge <= 7 ? "pass" : lastAge != null && lastAge <= 30 ? "warn" : "fail";
  const hasBookings = (s.bookings ?? 0) > 0;
  const attributed = (s.bookings_with_order_ref ?? 0) === (s.bookings ?? 0);
  const checks = [
    check("service_health", "平台服务与事件库探针", dbMs != null && dbMs < 5000 ? "pass" : "warn", `平台库可读（${dbMs ?? "?"}ms）`),
    check("event_ledger", "营销事件台账", s.total > 0 ? "pass" : "fail",
      `${s.total ?? 0} 条事件 · ${s.tables ?? 0} 个事件表（page_view ${s.page_views ?? 0} / cta_click ${s.cta_clicks ?? 0} / booking_converted ${s.bookings ?? 0}）`),
    check("recent_collection", "近 7 天事件采集", freshDays,
      `近 7 天 ${s.last_7d ?? 0} 条` + (lastAge == null ? " · 暂无事件" : ` · 最近事件 ${fmtDate(s.last_at)}（${lastAge} 天前）`)),
    check("booking_attribution", "成交转化可归因", hasBookings ? (attributed ? "pass" : "fail") : "warn",
      `booking_converted ${s.bookings ?? 0} 条，其中带 order_ref ${s.bookings_with_order_ref ?? 0} 条`),
  ];
  const signals = [
    {
      id: "db:marketing",
      label: "营销事件库",
      ok: dbMs != null,
      status: dbMs != null && dbMs < 5000 ? "pass" : "fail",
      detail: `可读 · ${dbMs ?? "?"}ms · 事件 ${s.total ?? 0} 条`,
    },
    {
      id: "data:event_freshness",
      label: "事件采集新鲜度",
      ok: freshDays !== "fail",
      status: freshDays,
      detail: lastAge == null ? "暂无事件记录" : `最近事件 ${fmtDate(s.last_at)}（${lastAge} 天前） · 阈值 ≤ 7 天`,
    },
    {
      id: "data:cta_tracking",
      label: "CTA 点击埋点",
      ok: (s.cta_clicks ?? 0) > 0,
      status: (s.cta_clicks ?? 0) > 0 ? "pass" : "warn",
      detail: `cta_click ${s.cta_clicks ?? 0} 条 · page_view ${s.page_views ?? 0} 条`,
    },
    {
      id: "data:booking_attribution",
      label: "成交转化归因",
      ok: !hasBookings || attributed,
      status: !hasBookings ? "warn" : attributed ? "pass" : "fail",
      detail: `booking_converted ${s.bookings ?? 0} 条 · 带 order_ref ${s.bookings_with_order_ref ?? 0} 条`,
    },
  ];
  const metrics = [
    metric("marketing_events_total", "营销事件总数", s.total ?? 0, "pass", "≥ 1", source),
    metric("marketing_events_7d", "近 7 天事件", s.last_7d ?? 0, (s.last_7d ?? 0) > 0 ? "pass" : "warn", "> 0", source),
    metric("marketing_page_views", "page_view", s.page_views ?? 0, "pass", "≥ 0", source),
    metric("marketing_cta_clicks", "cta_click", s.cta_clicks ?? 0, (s.cta_clicks ?? 0) > 0 ? "pass" : "warn", "> 0", source),
    metric("marketing_bookings", "booking_converted", s.bookings ?? 0, hasBookings ? "pass" : "warn", "≥ 1", source),
  ];
  return buildOpsReport({ domain: "marketing", source, checks, signals, metrics, now });
}

export function buildWanxingOps({ overview, fetchMs, now = Date.now, source = "wanxing:ops-overview" }) {
  const o = overview || {};
  const fleet = o.fleet || {};
  const workloads = o.workloads?.summary || {};
  const managed = o.managed_infra?.summary || {};
  const alerts = Array.isArray(o.alerts) ? o.alerts : [];
  const critical = alerts.filter((a) => a.level === "critical").length;
  const turns = Number(fleet.turns_24h || 0);
  const errors = Number(fleet.errors_24h || 0);
  const errorRatio = turns > 0 ? Math.round((errors / turns) * 1000) / 10 : null;
  const onlineOk = Number(workloads.online || 0) > 0 && Number(workloads.live || 0) > 0;
  const unhealthy = Number(workloads.health?.unhealthy || 0) + Number(workloads.health?.unreachable || 0);
  const managedUnhealthy = Number(managed.unhealthy || 0);
  const managedUnreachable = Number(managed.unreachable || 0);
  const managedBad = managedUnhealthy + managedUnreachable;
  const checks = [
    check("service_health", "万星控制台概览可达", fetchMs != null ? "pass" : "fail", `公开 ops overview 可读（${fetchMs ?? "?"}ms）`),
    check("workload_surface", "在役工作负载", onlineOk ? "pass" : "fail",
      `live ${workloads.live ?? 0} / online ${workloads.online ?? 0} / 健康 ${workloads.health?.healthy ?? 0} / 异常 ${unhealthy}`),
    check("managed_infra", "被管基础设施", managedBad === 0 ? "pass" : "fail",
      `共 ${managed.total ?? 0} 个：健康 ${managed.healthy ?? 0} / 未知 ${managed.unknown ?? 0} / 异常 ${managedUnhealthy} / 不可达 ${managedUnreachable}`),
    check("alerts", "运行告警", critical > 0 ? "fail" : alerts.length > 0 ? "warn" : "pass",
      alerts.length === 0 ? "无告警" : `${alerts.length} 条告警（critical ${critical}）`),
  ];
  const signals = [
    {
      id: "service:overview",
      label: "万星公开概览",
      ok: fetchMs != null,
      status: fetchMs != null ? "pass" : "fail",
      detail: `可读 · ${fetchMs ?? "?"}ms · 上游生成时间 ${o.generated_at ? new Date(Number(o.generated_at)).toISOString() : "未知"}`,
    },
    {
      id: "data:workload_health",
      label: "工作负载健康",
      ok: unhealthy === 0 && onlineOk,
      status: unhealthy === 0 && onlineOk ? "pass" : "fail",
      detail: `live ${workloads.live ?? 0} / online ${workloads.online ?? 0} / healthy ${workloads.health?.healthy ?? 0} / unhealthy+unreachable ${unhealthy}`,
    },
    {
      id: "data:fleet_turn_reliability",
      label: "机群 24h 回合可靠性",
      ok: turns === 0 || errors === 0,
      status: turns === 0 ? "pass" : errors === 0 ? "pass" : errorRatio >= 50 ? "fail" : "warn",
      detail: turns === 0
        ? "24h 无回合"
        : `${turns} 回合 · 错误 ${errors}（错误率 ${errorRatio}%） · 消耗 ${fleet.minutes_billed_24h ?? 0} 分钟`,
    },
    {
      id: "data:managed_infra",
      label: "被管对象状态",
      ok: managedBad === 0,
      status: managedBad === 0 ? "pass" : "fail",
      detail: `健康 ${managed.healthy ?? 0} / 未知 ${managed.unknown ?? 0} / 异常 ${managedUnhealthy} / 不可达 ${managedUnreachable}（共 ${managed.total ?? 0}）`,
    },
    {
      id: "data:alerts",
      label: "运行告警",
      ok: critical === 0,
      status: critical > 0 ? "fail" : alerts.length > 0 ? "warn" : "pass",
      detail: alerts.length === 0 ? "无未处理告警" : `${alerts.length} 条（critical ${critical}）`,
    },
  ];
  const metrics = [
    metric("wanxing_workloads_live", "在役工作负载", workloads.live ?? 0, onlineOk ? "pass" : "fail", "≥ 1", source),
    metric("wanxing_workloads_online", "在线工作负载", workloads.online ?? 0, onlineOk ? "pass" : "fail", "≥ 1", source),
    metric("wanxing_calls_total", "累计调用", workloads.calls_total ?? 0, "pass", "≥ 0", source),
    metric("wanxing_turns_24h", "近 24h 回合", turns, turns > 0 ? "pass" : "warn", "> 0", source),
    metric("wanxing_errors_24h", "近 24h 错误", errors, errors === 0 ? "pass" : "fail", "= 0", source),
    metric("wanxing_alerts", "运行告警", alerts.length, critical === 0 ? (alerts.length ? "warn" : "pass") : "fail", "0 条 critical", source),
  ];
  return buildOpsReport({ domain: "wanxing", source, checks, signals, metrics, now });
}

async function timed(fn) {
  const t0 = Date.now();
  const out = await fn();
  return { out, ms: Date.now() - t0 };
}

// ── Routes ──────────────────────────────────────────────────────────────────

function opsError(res, status, extra = {}) {
  return res.status(status).json({
    schema: SCHEMA,
    available: false,
    error: "solution-ops unavailable",
    ...extra,
  });
}

export function registerDomainOpsRoutes(app, ctx = {}) {
  const now = ctx.now ?? Date.now;
  const fetchImpl = ctx.fetchImpl ?? globalThis.fetch;

  const publicHeaders = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.setHeader("X-Content-Type-Options", "nosniff");
  };

  const wrap = (handler) => async (req, res) => {
    publicHeaders(res);
    try {
      return await handler(req, res);
    } catch (err) {
      console.warn(`[domain-ops] ${req.path} failed: ${err?.name || "Error"}`);
      return opsError(res, 503);
    }
  };

  app.get("/api/solution/serious-social/ops", wrap(async (_req, res) => {
    const { out, ms } = await timed(() => withZhiyuDb(async (c) => readZhiyuStats((sql) => c.query(sql))));
    res.json(buildSeriousSocialOps({ stats: out, dbMs: ms, now }));
  }));

  app.get("/api/solution/yizuo-platform/ops", wrap(async (_req, res) => {
    const { out, ms } = await timed(() => withZhiyuDb(async (c) => readZhiyuStats((sql) => c.query(sql))));
    res.json(buildYizuoPlatformOps({ stats: out, dbMs: ms, now }));
  }));

  app.get("/api/solution/marketing/ops", wrap(async (_req, res) => {
    const { out, ms } = await timed(() => withMarketingDb((c) => readMarketingStats(c, now)));
    res.json(buildMarketingOps({ stats: out, dbMs: ms, now }));
  }));

  app.get("/api/solution/wanxing/ops", wrap(async (_req, res) => {
    const base = String(process.env.WANXING_FACADE_URL || "https://wanxing.finddatatech.cloud").replace(/\/+$/, "");
    const { out, ms } = await timed(async () => {
      const r = await fetchWithTimeout(`${base}/api/wanxing/v1/ops/overview`, { method: "GET" }, { timeoutMs: 30_000, env: process.env, fetchImpl });
      if (!r.ok) throw new Error(`wanxing overview ${r.status}`);
      const body = await r.json();
      if (body?.schema !== "wanxing.ops-overview/v1") throw new Error("wanxing overview schema mismatch");
      return body;
    });
    res.json(buildWanxingOps({ overview: out, fetchMs: ms, now }));
  }));

  // The real domain-owned endpoint lives on fd-daas-mcp (pod port 8311). The
  // platform is only the public read transport; the payload is built there
  // from the research PostgreSQL.
  app.get("/api/solution/investment-research/ops", wrap(async (_req, res) => {
    const base = String(process.env.FD_DAAS_MCP_URL || "http://fd-daas-mcp.fd-prod.svc.cluster.local:8311").replace(/\/+$/, "");
    const { out, ms } = await timed(async () => {
      const r = await fetchWithTimeout(`${base}/api/solution/investment-research/ops`, { method: "GET" }, { timeoutMs: 20_000, env: process.env, fetchImpl });
      if (!r.ok) throw new Error(`fd-daas-mcp ops ${r.status}`);
      const body = await r.json();
      if (body?.schema !== SCHEMA || body?.domain !== "investment-research") throw new Error("fd-daas-mcp ops schema mismatch");
      return body;
    });
    // The domain service owns the payload; this route only transports it so
    // FACET reads one public origin. Its schema/domain were validated above.
    res.json({ ...out, transport_ms: ms });
  }));
}

