// ── FACET Agent/Pack monitoring runtime ─────────────────────────────────────
//
// Local-first observation for agent lifecycle / task execution / pack usage.
// One runtime per FACET process:
//   · AgentEventBus (JSONL append) + MonitoringAdapter (in-memory metrics and
//     the four built-in alert rules) produce the live snapshot.
//   · FACET PostgreSQL (`facet_monitoring` schema) persists events, alerts and
//     snapshots so restarts replay the last 24h and bench_obs can collect the
//     same numbers through `/api/solution/pack-monitoring/ops`.
//   · ACP chat turns instrument `agent.lifecycle.*` / `task.execution.*` and
//     write real `main.pack_usage_events` rows; pack cost/usage reads reuse the
//     existing facet tables (`subagent_usage_events`, `task_costs`,
//     `billing_snapshots`) instead of inventing a second metric layer.
//   · Pack `monitoring` declarations are compiled from the latest published
//     manifest versions (see `facet/pack-monitoring.js`).

import path from "node:path";
import pg from "pg";
import { createAgentEventBus } from "../lib/agent-event-bus/index.js";
import { createMonitoringAdapter } from "../lib/monitoring-adapter.js";
import { facetPgUrl } from "../lib/facet-pg-store.js";
import { evaluatePackMonitoringRules, readPackMonitoringDeclarations } from "./pack-monitoring.js";

export const AGENT_MONITORING_SCHEMA = "agent-monitoring/v1";
export const PACK_MONITORING_OPS_SCHEMA = "solution-ops/v1";
export const PACK_MONITORING_DOMAIN = "pack-monitoring";

const DAY_MS = 86_400_000;
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const asNum = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const asNonNegativeInt = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};
const asNonNegativeNumber = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const nonEmptyString = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const iso = (ms) => new Date(ms).toISOString();

const PACK_USAGE_EXTRA_COLUMNS = [
  ["prompt_tokens", "BIGINT"],
  ["completion_tokens", "BIGINT"],
  ["total_tokens", "BIGINT"],
  ["cache_read_tokens", "BIGINT"],
  ["cache_write_tokens", "BIGINT"],
  ["model", "TEXT"],
  ["cost_usd", "DOUBLE PRECISION"],
  ["cost_basis", "TEXT"],
];

function loopbackRequest(req) {
  const addr = req.socket?.remoteAddress;
  return (addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1") && !req.headers["x-forwarded-email"];
}

function normalizeEvent(input) {
  const category = String(input?.category || "").trim();
  const type = String(input?.type || "").trim();
  if (!category || !type) throw new Error("category and type are required");
  const sourceInput = input?.source;
  const source = isObj(sourceInput)
    ? { ...sourceInput, id: String(sourceInput.id ?? input?.sourceId ?? "unknown") }
    : { kind: "agent", id: String(sourceInput ?? input?.sourceId ?? "unknown") };
  return {
    category,
    type,
    source,
    payload: isObj(input?.payload) ? input.payload : {},
  };
}

function metric(id, label, value, opts = {}) {
  const numeric = asNum(value);
  const status = numeric === null ? opts.nullStatus ?? "unavailable" : opts.status ?? "ok";
  return {
    id,
    label,
    value: numeric,
    status,
    threshold: opts.threshold ?? null,
    source: opts.source ?? "facet:pack-agent-monitoring",
    ...(opts.gapCode ? { gap_code: opts.gapCode } : {}),
    ...(opts.detail ? { detail: opts.detail } : {}),
  };
}

function rollup(items, noun) {
  const counts = { pass: 0, warn: 0, fail: 0, blocked: 0 };
  for (const x of items) counts[x.status] = (counts[x.status] ?? 0) + 1;
  const status = counts.fail > 0 ? "fail" : counts.warn > 0 ? "warn" : "pass";
  return {
    status,
    counts,
    summary: `${items.length} 项${noun}：pass ${counts.pass}、warn ${counts.warn}、fail ${counts.fail}、blocked ${counts.blocked}`,
  };
}

function entry(id, label, status, detail) {
  return { id, label, ok: status !== "fail", status, detail };
}

export function buildPackMonitoringReport({
  declarations,
  agent,
  usage,
  subagent,
  costs,
  billing,
  now = Date.now(),
}) {
  const nowMs = typeof now === "function" ? now() : now;
  const generatedAt = iso(nowMs);
  const declCounts = declarations?.counts ?? {};
  const agentSnap = agent?.snapshot ?? {};
  const events24h = Number(agent?.events_24h ?? 0);
  const alerts24h = Number(agent?.alerts_24h ?? 0);
  const hasAgentEvents = events24h > 0;
  const hasAgentSample = (kind) => Number(agent?.samples?.[kind] ?? 0) > 0;
  const turnsTotal = Number(usage?.turns_total ?? 0);
  const successCount = Number(usage?.success_count ?? 0);
  const errorCount = Number(usage?.error_count ?? 0);
  const subagentTurns = Number(subagent?.turns_total ?? 0);
  const costRows = Number(costs?.row_count ?? 0);
  const billingUsers = Number(billing?.users ?? 0);

  const metricList = [
    // Pack monitoring declarations (compiled from latest published manifests)
    metric("monitoring_declared_packs", "声明监控的 Pack 数", declCounts.declared_packs ?? 0, {
      status: (declCounts.declared_packs ?? 0) > 0 ? "ok" : "warn",
      source: "facet:packs.pack_versions",
    }),
    metric("monitoring_anomaly_criteria_total", "监控异常判据总数", declCounts.anomaly_criteria_total ?? 0, {
      source: "facet:packs.pack_versions",
    }),
    metric("monitoring_invalid_packs", "监控声明校验失败的 Pack 数", declCounts.invalid_packs ?? 0, {
      source: "facet:packs.pack_versions",
    }),
    metric("monitoring_validation_errors_total", "监控声明校验错误数", declCounts.validation_errors_total ?? 0, {
      source: "facet:packs.pack_versions",
    }),
    metric("monitoring_high_severity_packs", "默认高严重级声明的 Pack 数", declCounts.high_severity_packs ?? 0, {
      source: "facet:packs.pack_versions",
    }),
    // Pack usage (ACP turns / delegated subagent usage)
    metric("usage_turns_total", "窗口内 Pack/Agent 回合数", turnsTotal, {
      status: turnsTotal > 0 ? "ok" : "warn",
      detail: turnsTotal > 0 ? undefined : "窗口内没有 pack_usage_events 行",
      source: "facet:main.pack_usage_events",
    }),
    metric("usage_success_rate", "回合成功率", turnsTotal > 0 ? successCount / turnsTotal : null, {
      nullStatus: "no_denominator",
      gapCode: turnsTotal > 0 ? undefined : "no_usage_events",
      threshold: ">= 0.95",
      source: "facet:main.pack_usage_events",
    }),
    metric("usage_error_rate", "回合失败率", turnsTotal > 0 ? errorCount / turnsTotal : null, {
      nullStatus: "no_denominator",
      gapCode: turnsTotal > 0 ? undefined : "no_usage_events",
      threshold: "<= 0.05",
      source: "facet:main.pack_usage_events",
    }),
    metric("usage_avg_duration_ms", "回合平均耗时（ms）", turnsTotal > 0 ? usage.avg_duration_ms : null, {
      nullStatus: "no_denominator",
      gapCode: turnsTotal > 0 ? undefined : "no_usage_events",
      source: "facet:main.pack_usage_events",
    }),
    metric("usage_active_packs", "活跃 Pack 数", usage?.active_packs ?? 0, {
      source: "facet:main.pack_usage_events",
    }),
    metric("usage_active_agents", "活跃 Agent/Harness 数", usage?.active_agents ?? 0, {
      source: "facet:main.pack_usage_events",
    }),
    metric("usage_tokens_total", "回合 token 总量", usage?.tokens_total ?? null, {
      nullStatus: usage?.tokens_total == null ? "unavailable" : "ok",
      gapCode: usage?.tokens_total == null ? "no_usage_token_samples" : undefined,
      detail:
        usage?.tokens_total == null
          ? "窗口内 pack_usage_events 没有带 token 列的样本；不写假 0"
          : `${usage.token_samples ?? 0} 个带 usage 的回合样本`,
      source: "facet:main.pack_usage_events",
    }),
    metric("usage_cost_usd_total", "回合估算成本合计（USD）", usage?.cost_usd_total ?? null, {
      nullStatus: usage?.cost_usd_total == null ? "unavailable" : "ok",
      gapCode: usage?.cost_usd_total == null ? "no_usage_cost_samples" : undefined,
      detail:
        usage?.cost_usd_total == null
          ? "窗口内没有可定价的回合样本（无 usage 或模型无价格）；不写假 0"
          : `${usage.cost_samples ?? 0} 个可定价回合样本（价格表估算）`,
      source: "facet:main.pack_usage_events",
    }),
    metric("subagent_turns_total", "子 Agent 使用事件数", subagentTurns, {
      source: "facet:main.subagent_usage_events",
    }),
    metric("subagent_tokens_total", "子 Agent token 总量", subagentTurns > 0 ? subagent?.tokens_total : null, {
      nullStatus: "no_denominator",
      gapCode: subagentTurns > 0 ? undefined : "no_subagent_usage_events",
      source: "facet:main.subagent_usage_events",
    }),
    // Cost / billing (existing ledger tables)
    metric("task_cost_usd_total", "任务成本合计（USD）", costRows > 0 ? costs?.usd_total : null, {
      nullStatus: "unavailable",
      gapCode: costRows > 0 ? undefined : "no_task_cost_rows",
      detail: costRows > 0 ? undefined : "task_flows.task_costs 尚无行；不写假 0",
      source: "facet:task_flows.task_costs",
    }),
    metric("billing_snapshot_users", "有余额快照的用户数", billingUsers, {
      status: billingUsers > 0 ? "ok" : "warn",
      source: "facet:packs.billing_snapshots",
    }),
    metric("billing_balance_usd_total", "当前余额合计（每用户最新快照，USD）", billingUsers > 0 ? billing?.balance_usd_total : null, {
      nullStatus: "unavailable",
      gapCode: billingUsers > 0 ? undefined : "no_billing_snapshot",
      source: "facet:packs.billing_snapshots",
    }),
    // Agent monitoring adapter (12 baseline metrics)
    metric("agent_heartbeat_seconds", "Agent 心跳距今（秒）", hasAgentEvents && hasAgentSample("lifecycle") ? agentSnap.agentHeartbeatSeconds : null, {
      nullStatus: "unavailable",
      gapCode: hasAgentEvents && hasAgentSample("lifecycle") ? undefined : "no_agent_lifecycle_events",
      threshold: "<= 300",
      source: "facet:agent-monitoring",
    }),
    metric("agent_turn_duration_p50_ms", "回合耗时 P50（ms）", hasAgentSample("duration") ? agentSnap.agentTurnDurationP50 : null, {
      nullStatus: hasAgentSample("duration") ? "unavailable" : "no_denominator",
      gapCode: hasAgentSample("duration") ? undefined : "no_agent_turn_samples",
      source: "facet:agent-monitoring",
    }),
    metric("agent_tokens_per_turn_avg", "每回合平均 token", hasAgentSample("tokens") ? agentSnap.agentTokensPerTurnAvg : null, {
      nullStatus: hasAgentSample("tokens") ? "unavailable" : "no_denominator",
      gapCode: hasAgentSample("tokens") ? undefined : "no_agent_token_samples",
      source: "facet:agent-monitoring",
    }),
    metric("agent_error_rate_5m", "近 5 分钟 Agent 错误率", hasAgentEvents ? agentSnap.agentErrorRate5m : null, {
      gapCode: hasAgentEvents ? undefined : "no_agent_events",
      threshold: "<= 0.1",
      source: "facet:agent-monitoring",
    }),
    metric("agent_memory_write_rate", "记忆写入事件数（24h 重放窗口）", hasAgentEvents ? agentSnap.agentMemoryWriteRate : null, {
      gapCode: hasAgentEvents ? undefined : "no_agent_events",
      source: "facet:agent-monitoring",
    }),
    metric("agent_memory_read_rate", "记忆读取事件数（24h 重放窗口）", hasAgentEvents ? agentSnap.agentMemoryReadRate : null, {
      gapCode: hasAgentEvents ? undefined : "no_agent_events",
      source: "facet:agent-monitoring",
    }),
    metric("agent_handoff_latency_p95_s", "交接延迟 P95（秒）", hasAgentEvents && hasAgentSample("handoff") ? agentSnap.agentHandoffLatencyP95 : null, {
      nullStatus: hasAgentSample("handoff") ? "unavailable" : "no_denominator",
      gapCode: hasAgentSample("handoff") ? undefined : "no_handoff_samples",
      source: "facet:agent-monitoring",
    }),
    metric("agent_task_queue_depth", "任务队列深度", hasAgentEvents ? agentSnap.taskQueueDepth : null, {
      gapCode: hasAgentEvents ? undefined : "no_agent_events",
      source: "facet:agent-monitoring",
    }),
    metric("agent_task_completion_rate_5m", "近 5 分钟任务完成率", hasAgentEvents ? agentSnap.taskCompletionRate5m : null, {
      gapCode: hasAgentEvents ? undefined : "no_agent_events",
      source: "facet:agent-monitoring",
    }),
    metric("agent_task_failure_rate_5m", "近 5 分钟任务失败率", hasAgentEvents ? agentSnap.taskFailureRate5m : null, {
      gapCode: hasAgentEvents ? undefined : "no_agent_events",
      threshold: "<= 0.1",
      source: "facet:agent-monitoring",
    }),
    metric("agent_memory_usage_ratio", "记忆配额使用率", agent?.memory_ratio_available ? agentSnap.memoryUsageRatio : null, {
      nullStatus: "unavailable",
      gapCode: agent?.memory_ratio_available ? undefined : "memory_gauge_not_reported",
      threshold: "<= 0.9",
      source: "facet:agent-monitoring",
    }),
    metric("agent_pending_distill_count", "待蒸馏条目数", agent?.gauges?.pendingDistill === true ? agentSnap.pendingDistillCount : null, {
      nullStatus: "unavailable",
      gapCode: agent?.gauges?.pendingDistill === true ? undefined : "pending_distill_gauge_not_reported",
      threshold: "<= 1000",
      source: "facet:agent-monitoring",
    }),
    metric("agent_alerts_fired_24h", "近 24h 触发告警数", alerts24h, {
      source: "facet:facet_monitoring.agent_alerts",
    }),
    metric("agent_events_24h", "近 24h Agent 事件数", events24h, {
      source: "facet:facet_monitoring.agent_events",
    }),
  ];
  const anomalyRules = evaluatePackMonitoringRules({ declarations, metrics: metricList, now: nowMs });
  metricList.push(
    metric("monitoring_executable_rules_total", "可执行异常规则数", anomalyRules.executable, {
      status: anomalyRules.executable > 0 ? "ok" : "warn",
      gapCode: anomalyRules.executable > 0 ? undefined : "no_executable_rules",
      detail:
        anomalyRules.executable > 0
          ? `${anomalyRules.evaluated} 条已求值 · ${anomalyRules.unavailable} 条不可用`
          : "声明里只有自由文本判据（executable=0）；需 owner 迁移为结构化规则",
      source: "facet:packs.pack_versions+pack-monitoring-rule-engine",
    }),
    metric("monitoring_rules_triggered", "已触发的 Pack 异常规则数", anomalyRules.triggered, {
      status: anomalyRules.triggered > 0 ? "warn" : "ok",
      threshold: "== 0",
      source: "facet:pack-monitoring-rule-engine",
    }),
    metric("monitoring_rules_unavailable", "无法求值的 Pack 异常规则数", anomalyRules.unavailable, {
      status: anomalyRules.unavailable > 0 ? "warn" : "ok",
      threshold: "== 0",
      source: "facet:pack-monitoring-rule-engine",
    }),
  );
  const byId = Object.fromEntries(metricList.map((m) => [m.id, m]));
  const ruleCheckStatus =
    anomalyRules.executable === 0
      ? "blocked"
      : anomalyRules.by_severity.high > 0
        ? "fail"
        : anomalyRules.triggered > 0 || anomalyRules.unavailable > 0
          ? "warn"
          : "pass";
  const ruleCheckDetail =
    anomalyRules.executable === 0
      ? `${declCounts.anomaly_criteria_total ?? 0} 条判据均为自由文本，executable=0（需 owner 迁移为结构化规则）`
      : `可执行 ${anomalyRules.executable} 条 · 已求值 ${anomalyRules.evaluated} · 触发 ${anomalyRules.triggered}（high ${anomalyRules.by_severity.high}）· 不可用 ${anomalyRules.unavailable}`;

  const checks = [
    entry("declarations", "Pack 监控声明编译", (declCounts.declared_packs ?? 0) > 0 ? "pass" : "warn",
      `${declCounts.declared_packs ?? 0} 个 Pack 声明监控 · 判据 ${declCounts.anomaly_criteria_total ?? 0} 条`),
    entry("declaration_validity", "监控声明校验", (declCounts.invalid_packs ?? 0) === 0 ? "pass" : "warn",
      `无效 ${declCounts.invalid_packs ?? 0} 个 · 错误 ${declCounts.validation_errors_total ?? 0} 条`),
    entry("anomaly_rules", "Pack 异常规则执行", ruleCheckStatus, ruleCheckDetail),
    entry("agent_events", "Agent 事件流", hasAgentEvents ? "pass" : "warn",
      hasAgentEvents ? `近 24h ${events24h} 条事件` : "近 24h 无 Agent 事件（等待真实回合或上报）"),
    entry("pack_usage", "Pack 使用记录", turnsTotal > 0 ? "pass" : "warn",
      turnsTotal > 0 ? `窗口内 ${turnsTotal} 个回合（成功 ${successCount} / 失败 ${errorCount}）` : "窗口内无 pack_usage_events 行"),
    entry("cost_ledger", "成本台账", costRows > 0 ? "pass" : "warn",
      costRows > 0 ? `${costRows} 条任务成本，合计 $${Number(costs?.usd_total ?? 0).toFixed(4)}` : "task_costs 尚无行（如实标记不可用）"),
    entry("billing_snapshots", "余额快照", billingUsers > 0 ? "pass" : "warn",
      billingUsers > 0 ? `${billingUsers} 个用户，最新余额合计 $${Number(billing?.balance_usd_total ?? 0).toFixed(4)}` : "无余额快照"),
  ];

  const errorRate = byId.agent_error_rate_5m.value;
  const signals = [
    {
      id: "agent:events",
      label: "Agent 事件流",
      ok: hasAgentEvents,
      status: hasAgentEvents ? "pass" : "warn",
      detail: hasAgentEvents ? `近 24h ${events24h} 条 · 告警 ${alerts24h}` : "近 24h 无事件",
    },
    {
      id: "agent:error_rate",
      label: "Agent 5 分钟错误率",
      ok: errorRate === null ? false : errorRate <= 0.1,
      status: errorRate === null ? "warn" : errorRate <= 0.1 ? "pass" : "fail",
      detail: errorRate === null ? "无 Agent 事件样本" : `${(errorRate * 100).toFixed(1)}% · 阈值 ≤ 10%`,
    },
    {
      id: "agent:alerts",
      label: "Agent 告警触发",
      ok: alerts24h === 0,
      status: alerts24h === 0 ? "pass" : "warn",
      detail: alerts24h === 0 ? "近 24h 无告警" : `近 24h 触发 ${alerts24h} 次`,
    },
    {
      id: "pack:usage",
      label: "Pack 使用成功率",
      ok: byId.usage_success_rate.value === null || byId.usage_success_rate.value >= 0.95,
      status:
        byId.usage_success_rate.value === null
          ? "warn"
          : byId.usage_success_rate.value >= 0.95
            ? "pass"
            : "fail",
      detail:
        byId.usage_success_rate.value === null
          ? "窗口内无使用记录"
          : `${(byId.usage_success_rate.value * 100).toFixed(1)}% · 阈值 ≥ 95%`,
    },
    {
      id: "pack:declarations",
      label: "Pack 监控声明",
      ok: (declCounts.invalid_packs ?? 0) === 0,
      status: (declCounts.invalid_packs ?? 0) === 0 ? "pass" : "warn",
      detail: `${declCounts.declared_packs ?? 0} 个 Pack · 错误 ${declCounts.validation_errors_total ?? 0}`,
    },
    {
      id: "pack:anomaly_rules",
      label: "Pack 异常规则",
      ok: ruleCheckStatus === "pass",
      status: ruleCheckStatus,
      detail: ruleCheckDetail,
    },
  ];
  const ev = rollup(checks, "检查");
  const mon = rollup(signals, "信号");
  return {
    schema: PACK_MONITORING_OPS_SCHEMA,
    domain: PACK_MONITORING_DOMAIN,
    generated_at: generatedAt,
    available: true,
    source: "facet:pack-monitoring+agent-monitoring",
    evaluation: {
      available: true,
      status: ev.status,
      source: "facet:pack-monitoring",
      generated_at: generatedAt,
      summary: ev.summary,
      counts: ev.counts,
      checks,
    },
    monitoring: {
      available: true,
      status: mon.status,
      source: "facet:agent-monitoring",
      generated_at: generatedAt,
      summary: mon.summary,
      counts: mon.counts,
      signals,
    },
    metrics: metricList,
    anomaly_rules: anomalyRules,
    declarations: {
      compiler: declarations?.compiler ?? null,
      counts: declCounts,
      items: (declarations?.declarations ?? []).map((d) => ({
        pack_id: d.pack_id,
        pack_version: d.pack_version,
        name: d.name,
        valid: d.valid,
        criteria_count: d.rules.length,
        executable_rules_count: d.rules.filter((r) => r.executable === true).length,
        validation_error_codes: d.validation_errors.map((e) => e.code ?? e.error),
        severity_default: d.monitoring.escalate.severity_default,
        notify: d.monitoring.notify,
      })),
    },
    agent: {
      events_24h: events24h,
      alerts_24h: alerts24h,
      health: agent?.health ?? null,
      snapshot: agentSnap,
      samples: agent?.samples ?? {},
      gauges: agent?.gauges ?? {},
    },
    usage,
    subagent,
    costs,
    billing,
  };
}

export function createAgentMonitoringRuntime({ dataRoot, pool, env = process.env, now = () => Date.now() } = {}) {
  const ownsPool = !pool;
  if (!pool) {
    const url = facetPgUrl(env);
    pool = url ? new pg.Pool({ connectionString: url, max: 4, connectionTimeoutMillis: 3000 }) : null;
  }
  const eventFile =
    env.FACET_AGENT_EVENT_FILE || (dataRoot ? path.join(dataRoot, "agent-monitoring", "events.jsonl") : null);
  const bus = createAgentEventBus(eventFile ? { file: eventFile } : {});
  const gauges = { usageBytes: false, quotaBytes: false, pendingDistill: false };

  const adapter = createMonitoringAdapter({
    now,
    recordAlert: async (message) => {
      if (!pool) return { ok: false, error: "facet pg not configured" };
      const payload = message?.payload ?? {};
      const id = String(message?.id ?? `alert-${now()}`);
      const rule = String(payload.rule ?? message?.event ?? "unknown");
      const severity = String(payload.severity ?? "warning");
      await pool.query(
        `INSERT INTO facet_monitoring.agent_alerts (id, rule, severity, fired_at_ms, message)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (id) DO NOTHING`,
        [id, rule, severity, now(), JSON.stringify(message ?? {})],
      );
      return { ok: true, alert_id: id };
    },
    // Local runtime records inbox alerts durably in agent_alerts; external
    // transports (email/webhook) stay explicitly suppressed in local mode.
    deliver: async (_message, channels) => ({
      overallSuccess: true,
      local_only: true,
      results: (channels ?? []).map((channel) => ({
        channel,
        status: channel === "inbox" ? "recorded_in_agent_alerts" : "suppressed_local_mode",
      })),
    }),
  });

  let initPromise = null;
  let subscribed = false;

  const query = async (sql, params = []) => {
    if (!pool) throw new Error("facet pg not configured");
    return pool.query(sql, params);
  };

  async function persistEvent(event) {
    const atMs = Date.parse(String(event.timestamp ?? "")) || now();
    await query(
      `INSERT INTO facet_monitoring.agent_events (event_id, at_ms, category, type, source, payload, timestamp)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
       ON CONFLICT (event_id) DO NOTHING`,
      [
        event.eventId,
        atMs,
        event.category,
        event.type,
        JSON.stringify(event.source ?? {}),
        JSON.stringify(event.payload ?? {}),
        String(event.timestamp ?? iso(atMs)),
      ],
    );
  }

  async function persistSnapshot() {
    const metrics = adapter.snapshot();
    const health = await adapter.healthCheck();
    const takenAt = now();
    try {
      await query(
        `INSERT INTO facet_monitoring.agent_snapshots (taken_at_ms, snapshot, health)
         VALUES ($1, $2::jsonb, $3::jsonb)
         ON CONFLICT (taken_at_ms) DO UPDATE SET snapshot = EXCLUDED.snapshot, health = EXCLUDED.health`,
        [takenAt, JSON.stringify(metrics), JSON.stringify(health)],
      );
    } catch {
      /* snapshot audit is best effort; events are the durable source */
    }
  }

  async function ensureSchemaAndReplay() {
    if (!pool) return;
    await query("CREATE SCHEMA IF NOT EXISTS facet_monitoring");
    await query(`
      CREATE TABLE IF NOT EXISTS facet_monitoring.agent_events (
        event_id TEXT PRIMARY KEY,
        at_ms BIGINT NOT NULL,
        category TEXT NOT NULL,
        type TEXT NOT NULL,
        source JSONB NOT NULL DEFAULT '{}'::jsonb,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        timestamp TEXT NOT NULL
      )
    `);
    await query("CREATE INDEX IF NOT EXISTS agent_events_at_ms_idx ON facet_monitoring.agent_events (at_ms)");
    await query(`
      CREATE TABLE IF NOT EXISTS facet_monitoring.agent_alerts (
        id TEXT PRIMARY KEY,
        rule TEXT NOT NULL,
        severity TEXT NOT NULL,
        fired_at_ms BIGINT NOT NULL,
        message JSONB NOT NULL DEFAULT '{}'::jsonb
      )
    `);
    await query("CREATE INDEX IF NOT EXISTS agent_alerts_fired_idx ON facet_monitoring.agent_alerts (fired_at_ms)");
    await query(`
      CREATE TABLE IF NOT EXISTS facet_monitoring.agent_snapshots (
        taken_at_ms BIGINT PRIMARY KEY,
        snapshot JSONB NOT NULL,
        health JSONB NOT NULL
      )
    `);
    // Additive, idempotent token/cost columns on the existing pack usage fact
    // table. Each ALTER is failure-isolated so a database without main schema
    // (pure monitoring tests) still initializes; the report query then reports
    // unavailable instead of fabricating zeros.
    for (const [column, type] of PACK_USAGE_EXTRA_COLUMNS) {
      try {
        await query(`ALTER TABLE main.pack_usage_events ADD COLUMN IF NOT EXISTS ${column} ${type}`);
      } catch (err) {
        console.warn(`[agent-monitoring] pack_usage_events column ${column} unavailable: ${err?.message ?? err}`);
      }
    }
    const { rows } = await query(
      `SELECT category, type, source, payload, timestamp, at_ms
       FROM facet_monitoring.agent_events
       WHERE at_ms >= $1
       ORDER BY at_ms ASC, event_id ASC`,
      [now() - DAY_MS],
    );
    for (const row of rows ?? []) {
      adapter.record({
        category: row.category,
        type: row.type,
        source: row.source ?? {},
        payload: row.payload ?? {},
        timestamp: row.timestamp,
      });
    }
  }

  async function ready() {
    if (!initPromise) {
      initPromise = (async () => {
        await ensureSchemaAndReplay();
        if (!subscribed) {
          subscribed = true;
          bus.subscribe("*", async (event) => {
            adapter.record(event);
            if (pool) {
              try {
                await persistEvent(event);
                await persistSnapshot();
                await adapter.evaluate();
              } catch (err) {
                console.warn(`[agent-monitoring] persist/evaluate failed: ${err?.message ?? err}`);
              }
            }
          });
        }
      })();
    }
    return initPromise;
  }

  async function agentState() {
    await ready();
    const nowMs = now();
    let events24h = 0;
    let alerts24h = 0;
    let samples = { lifecycle: 0, duration: 0, tokens: 0, handoff: 0 };
    let gaugesState = { ...gauges };
    let latestSnapshot = null;
    if (pool) {
      try {
        const { rows } = await query(
          `SELECT
             count(*)::int AS events_24h,
             count(*) FILTER (WHERE category = 'agent.lifecycle')::int AS lifecycle,
             count(*) FILTER (WHERE category = 'task.execution' AND type = 'completed' AND (payload ? 'durationMs'))::int AS duration,
             count(*) FILTER (WHERE category = 'task.execution' AND type = 'completed' AND (payload ? 'tokensUsed'))::int AS tokens,
             count(*) FILTER (WHERE category = 'memory.operation' AND type = 'handoff_claimed')::int AS handoff
           FROM facet_monitoring.agent_events
           WHERE at_ms >= $1`,
          [nowMs - DAY_MS],
        );
        const row = rows?.[0] ?? {};
        events24h = Number(row.events_24h ?? 0);
        samples = {
          lifecycle: Number(row.lifecycle ?? 0),
          duration: Number(row.duration ?? 0),
          tokens: Number(row.tokens ?? 0),
          handoff: Number(row.handoff ?? 0),
        };
        const alertRow = await query(
          `SELECT count(*)::int AS c FROM facet_monitoring.agent_alerts WHERE fired_at_ms >= $1`,
          [nowMs - DAY_MS],
        );
        alerts24h = Number(alertRow.rows?.[0]?.c ?? 0);
        const snapRow = await query(
          `SELECT snapshot, health, taken_at_ms FROM facet_monitoring.agent_snapshots ORDER BY taken_at_ms DESC LIMIT 1`,
        );
        if (snapRow.rows?.[0]) {
          latestSnapshot = snapRow.rows[0];
          gaugesState = { ...gaugesState, ...(snapRow.rows[0].snapshot?._gauges ?? {}) };
        }
      } catch (err) {
        console.warn(`[agent-monitoring] read state failed: ${err?.message ?? err}`);
      }
    }
    const snap = adapter.snapshot();
    const health = await adapter.healthCheck();
    const quota = Number(env.FD_MEMORY_QUOTA_BYTES ?? 0) || 0;
    return {
      snapshot: snap,
      health,
      events_24h: events24h,
      alerts_24h: alerts24h,
      samples: {
        lifecycle: samples.lifecycle,
        duration: samples.duration,
        tokens: samples.tokens,
        handoff: samples.handoff,
      },
      gauges: gaugesState,
      memory_ratio_available: quota > 0 && gauges.usageBytes === true,
      latest_snapshot_at_ms: latestSnapshot?.taken_at_ms ?? null,
    };
  }

  async function publish(input) {
    await ready();
    const event = normalizeEvent(input);
    return bus.publish(event);
  }

  async function recordPackUsage(row = {}) {
    if (!pool) return { ok: false, error: "facet pg not configured" };
    try {
      await ready();
      const promptTokens = asNonNegativeInt(row.prompt_tokens ?? row.promptTokens);
      const completionTokens = asNonNegativeInt(row.completion_tokens ?? row.completionTokens);
      const cacheReadTokens = asNonNegativeInt(row.cache_read_tokens ?? row.cacheReadTokens);
      const cacheWriteTokens = asNonNegativeInt(row.cache_write_tokens ?? row.cacheWriteTokens);
      const explicitTotal = asNonNegativeInt(row.total_tokens ?? row.totalTokens);
      const hasAnyToken =
        promptTokens !== null || completionTokens !== null || cacheReadTokens !== null || cacheWriteTokens !== null;
      const totalTokens =
        explicitTotal ??
        (hasAnyToken
          ? (promptTokens ?? 0) + (completionTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
          : null);
      const costUsd = asNonNegativeNumber(row.cost_usd ?? row.costUsd);
      await query(
        `INSERT INTO main.pack_usage_events
           (ts, user_email, session_id, agent_id, pack_id, outcome, duration_ms, room_id, conversation_id,
            prompt_tokens, completion_tokens, total_tokens, cache_read_tokens, cache_write_tokens,
            model, cost_usd, cost_basis)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [
          Number(row.ts) || now(),
          row.user_email ?? row.userEmail ?? null,
          String(row.session_id ?? row.sessionId ?? "unknown"),
          String(row.agent_id ?? row.agentId ?? "unknown"),
          row.pack_id ?? row.packId ?? null,
          String(row.outcome ?? "unknown"),
          Math.max(0, Math.round(Number(row.duration_ms ?? row.durationMs) || 0)),
          row.room_id ?? row.roomId ?? null,
          row.conversation_id ?? row.conversationId ?? null,
          promptTokens,
          completionTokens,
          totalTokens,
          cacheReadTokens,
          cacheWriteTokens,
          nonEmptyString(row.model),
          costUsd,
          costUsd === null ? null : nonEmptyString(row.cost_basis ?? row.costBasis),
        ],
      );
      return { ok: true, total_tokens: totalTokens, cost_usd: costUsd };
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err).slice(0, 300) };
    }
  }

  async function recordSubagentUsage(row = {}) {
    if (!pool) return { ok: false, error: "facet pg not configured" };
    try {
      await ready();
      const childSessionId = nonEmptyString(row.child_session_id ?? row.childSessionId ?? row.session_id ?? row.sessionId);
      if (!childSessionId) return { ok: false, error: "child_session_id is required" };
      const promptTokens = asNonNegativeInt(row.prompt_tokens ?? row.promptTokens) ?? 0;
      const completionTokens = asNonNegativeInt(row.completion_tokens ?? row.completionTokens) ?? 0;
      const explicitTotal = asNonNegativeInt(row.total_tokens ?? row.totalTokens);
      const totalTokens = explicitTotal ?? promptTokens + completionTokens;
      const rawSource = nonEmptyString(row.attribution_source ?? row.attributionSource ?? row.source) ?? "none";
      const attributionSource = ["upstream", "dispatch", "none"].includes(rawSource) ? rawSource : "none";
      await query(
        `INSERT INTO main.subagent_usage_events
           (ts, parent_session_id, parent_turn_id, child_session_id, agent_id, pack_id,
            outcome, model, attribution_source, prompt_tokens, completion_tokens, total_tokens)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          Number(row.ts) || now(),
          nonEmptyString(row.parent_session_id ?? row.parentSessionId),
          nonEmptyString(row.parent_turn_id ?? row.parentTurnId),
          childSessionId,
          nonEmptyString(row.agent_id ?? row.agentId) ?? "local",
          nonEmptyString(row.pack_id ?? row.packId),
          String(row.outcome ?? "ok") === "error" ? "error" : "ok",
          nonEmptyString(row.model),
          attributionSource,
          promptTokens,
          completionTokens,
          totalTokens,
        ],
      );
      return { ok: true, total_tokens: totalTokens, attribution_source: attributionSource };
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err).slice(0, 300) };
    }
  }

  async function buildReport() {
    await ready();
    const nowMs = now();
    let declarations = { declarations: [], counts: {}, compiler: null };
    let usage = {
      turns_total: 0,
      success_count: 0,
      error_count: 0,
      avg_duration_ms: null,
      active_packs: 0,
      active_agents: 0,
      tokens_total: null,
      token_samples: 0,
      cost_usd_total: null,
      cost_samples: 0,
    };
    let subagent = { turns_total: 0, tokens_total: null };
    let costs = { row_count: 0, usd_total: null };
    let billing = { users: 0, balance_usd_total: null };
    if (pool) {
      try {
        declarations = await readPackMonitoringDeclarations((sql, params) => pool.query(sql, params));
      } catch (err) {
        console.warn(`[agent-monitoring] declarations read failed: ${err?.message ?? err}`);
      }
      try {
        const { rows } = await query(
          `SELECT
             count(*)::int AS turns_total,
             count(*) FILTER (WHERE outcome IN ('done', 'ok', 'success', 'completed'))::int AS success_count,
             count(*) FILTER (WHERE outcome IN ('error', 'failed', 'failure'))::int AS error_count,
             avg(duration_ms)::float AS avg_duration_ms,
             count(DISTINCT pack_id) FILTER (WHERE pack_id IS NOT NULL)::int AS active_packs,
             count(DISTINCT agent_id)::int AS active_agents,
             count(*) FILTER (WHERE total_tokens IS NOT NULL)::int AS token_samples,
             sum(total_tokens) FILTER (WHERE total_tokens IS NOT NULL)::bigint AS tokens_total,
             count(*) FILTER (WHERE cost_usd IS NOT NULL)::int AS cost_samples,
             sum(cost_usd) FILTER (WHERE cost_usd IS NOT NULL)::float AS cost_usd_total
           FROM main.pack_usage_events
           WHERE ts >= $1`,
          [nowMs - DAY_MS],
        );
        const row = rows?.[0] ?? {};
        const tokenSamples = Number(row.token_samples ?? 0);
        const costSamples = Number(row.cost_samples ?? 0);
        usage = {
          ...usage,
          ...row,
          tokens_total: tokenSamples > 0 ? Number(row.tokens_total ?? 0) : null,
          token_samples: tokenSamples,
          cost_usd_total: costSamples > 0 ? Number(row.cost_usd_total ?? 0) : null,
          cost_samples: costSamples,
        };
      } catch (err) {
        console.warn(`[agent-monitoring] pack usage read failed: ${err?.message ?? err}`);
      }
      try {
        const { rows } = await query(
          `SELECT count(*)::int AS turns_total,
                  sum(COALESCE(total_tokens, COALESCE(prompt_tokens, 0) + COALESCE(completion_tokens, 0)))::bigint AS tokens_total
           FROM main.subagent_usage_events WHERE ts >= $1`,
          [nowMs - DAY_MS],
        );
        const row = rows?.[0] ?? {};
        subagent = {
          turns_total: Number(row.turns_total ?? 0),
          tokens_total: row.turns_total ? Number(row.tokens_total ?? 0) : null,
        };
      } catch {
        /* table absent or unreadable → keep 0 / unavailable */
      }
      try {
        const { rows } = await query(
          `SELECT count(*)::int AS row_count,
                  sum(COALESCE(usd, value_usd, 0))::float AS usd_total
           FROM task_flows.task_costs`,
        );
        const row = rows?.[0] ?? {};
        const count = Number(row.row_count ?? 0);
        costs = { row_count: count, usd_total: count > 0 ? Number(row.usd_total ?? 0) : null };
      } catch {
        /* keep unavailable */
      }
      try {
        const { rows } = await query(
          `WITH latest AS (
             SELECT DISTINCT ON (email) email, balance_usd, sampled_at
             FROM packs.billing_snapshots
             ORDER BY email, sampled_at DESC
           )
           SELECT count(*)::int AS users,
                  sum(balance_usd)::float AS balance_usd_total,
                  max(sampled_at)::bigint AS latest_sampled_at
           FROM latest`,
        );
        const row = rows?.[0] ?? {};
        billing = {
          users: Number(row.users ?? 0),
          balance_usd_total: row.users ? Number(row.balance_usd_total ?? 0) : null,
          latest_sampled_at: row.latest_sampled_at ?? null,
        };
      } catch {
        /* keep empty */
      }
    }
    const agent = await agentState();
    const report = buildPackMonitoringReport({ declarations, agent, usage, subagent, costs, billing, now });
    if (pool && report.anomaly_rules?.alerts?.length) {
      const bucket = iso(nowMs).slice(0, 10);
      let recorded = 0;
      for (const alert of report.anomaly_rules.alerts) {
        const id = `pack-rule:${alert.pack_id}:${alert.rule_id}:${bucket}`;
        try {
          const res = await query(
            `INSERT INTO facet_monitoring.agent_alerts (id, rule, severity, fired_at_ms, message)
             VALUES ($1, $2, $3, $4, $5::jsonb)
             ON CONFLICT (id) DO NOTHING`,
            [id, `pack.monitoring.${alert.rule_id}`, alert.severity, nowMs, JSON.stringify({ ...alert, bucket })],
          );
          recorded += Number(res.rowCount ?? 0);
        } catch (err) {
          console.warn(`[agent-monitoring] pack rule alert write failed: ${err?.message ?? err}`);
        }
      }
      report.anomaly_rules.alerts_recorded = recorded;
      report.anomaly_rules.alert_bucket = bucket;
    }
    return report;
  }

  async function close() {
    if (ownsPool && pool) await pool.end().catch(() => {});
  }

  return {
    ready,
    publish,
    snapshot: agentState,
    readyReport: buildReport,
    recordPackUsage,
    recordSubagentUsage,
    close,
    setGauge(name, value) {
      adapter.setGauge(name, value);
      if (name in gauges) gauges[name] = true;
    },
    bus,
    pool,
    eventFile,
  };
}

export function registerAgentMonitoringRoutes(app, { dataRoot, env = process.env, now = () => Date.now(), resolveUser } = {}) {
  const runtime = createAgentMonitoringRuntime({ dataRoot, env, now });

  app.get("/api/agent/monitoring", async (_req, res) => {
    try {
      const state = await runtime.snapshot();
      res.set("Cache-Control", "no-store");
      res.json({ schema: AGENT_MONITORING_SCHEMA, generated_at: iso(now()), ...state });
    } catch (err) {
      res.status(503).json({ error: `agent monitoring unavailable: ${err?.message ?? err}` });
    }
  });

  app.get(`/api/solution/${PACK_MONITORING_DOMAIN}/ops`, async (_req, res) => {
    try {
      const report = await runtime.readyReport();
      res.set("Cache-Control", "no-store");
      res.json(report);
    } catch (err) {
      res.status(503).json({ available: false, error: `pack monitoring unavailable: ${err?.message ?? err}` });
    }
  });

  app.post("/api/agent/monitoring/events", async (req, res) => {
    const token = String(env.FACET_AGENT_EVENT_TOKEN ?? "").trim();
    const supplied = String(req.headers["x-agent-event-token"] ?? "");
    if (!(token && supplied === token) && !loopbackRequest(req)) {
      return res.status(403).json({ error: "agent event ingestion is loopback-only unless FACET_AGENT_EVENT_TOKEN is set" });
    }
    const body = req.body ?? {};
    const inputs = Array.isArray(body.events) ? body.events : [body];
    if (inputs.length === 0 || inputs.length > 100) return res.status(400).json({ error: "events must contain 1–100 items" });
    try {
      const results = [];
      for (const input of inputs) {
        results.push(await runtime.publish(input));
      }
      const state = await runtime.snapshot();
      return res.json({ accepted: results.length, results, snapshot: state });
    } catch (err) {
      return res.status(400).json({ error: String(err?.message ?? err) });
    }
  });

  app.post("/api/agent/monitoring/subagent-usage", async (req, res) => {
    const token = String(env.FACET_AGENT_EVENT_TOKEN ?? "").trim();
    const supplied = String(req.headers["x-agent-event-token"] ?? "");
    if (!(token && supplied === token) && !loopbackRequest(req)) {
      return res.status(403).json({ error: "agent event ingestion is loopback-only unless FACET_AGENT_EVENT_TOKEN is set" });
    }
    const body = req.body ?? {};
    const inputs = Array.isArray(body.events) ? body.events : [body];
    if (inputs.length === 0 || inputs.length > 100) return res.status(400).json({ error: "events must contain 1–100 items" });
    try {
      const results = [];
      for (const input of inputs) {
        results.push(await runtime.recordSubagentUsage(input));
      }
      return res.json({ accepted: results.filter((r) => r.ok).length, results });
    } catch (err) {
      return res.status(400).json({ error: String(err?.message ?? err) });
    }
  });

  app.get("/api/agent/monitoring/usage", async (_req, res) => {
    try {
      const report = await runtime.readyReport();
      res.set("Cache-Control", "no-store");
      res.json({ schema: AGENT_MONITORING_SCHEMA, generated_at: iso(now()), usage: report.usage, subagent: report.subagent, costs: report.costs, billing: report.billing, anomaly_rules: report.anomaly_rules });
    } catch (err) {
      res.status(503).json({ error: String(err?.message ?? err) });
    }
  });

  // resolveUser is accepted for future owner-scoped event writes; routes above
  // are aggregate-only and safe for anonymous reads on the ops face.
  void resolveUser;
  return runtime;
}

export default { createAgentMonitoringRuntime, registerAgentMonitoringRoutes, buildPackMonitoringReport };