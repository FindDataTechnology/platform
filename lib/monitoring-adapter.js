// Monitoring adapter: consumes AgentEventBus events into a small metric set and
// evaluates the four baseline alert rules. Alerts follow the same notification
// path as everything else: file the alert into the communication ledger
// (agent_messages, form=alert, to=topic:ops.alerts) FIRST, then fan out through
// the built-in notification channels — so monitoring never grows a second
// delivery path and a broken exit never loses the record.

import { deliver } from "./notification-channels/index.js";
import { recordNotifyInLedger } from "./notify-ledger-bridge.js";

// Alert channels are only the built-in native/generic transports registered in
// lib/notification-channels/index.js (websocket/sse/inbox/email/webhook). Every
// rule keeps `inbox` so an alert is always recorded internally even when the
// external transport (email SMTP / webhook URL) is unconfigured and answers
// skipped. A channel id missing from `builtinChannels` surfaces as a structured
// `unknown_channel` skip from `deliver`, never as a throw.
const ALERT_RULES = [
  {name: "agent_stalled", severity: "warning", condition: (m) => m.agentHeartbeatSeconds > 300, channels: ["inbox", "email"]},
  {name: "agent_error_spike", severity: "critical", condition: (m) => m.agentErrorRate5m > 0.1, channels: ["inbox", "email", "webhook"]},
  {name: "memory_quota_exceeded", severity: "warning", condition: (m) => m.memoryUsageRatio > 0.9, channels: ["inbox"]},
  {name: "distillation_backlog", severity: "info", condition: (m) => m.pendingDistillCount > 1000, channels: ["inbox"]},
];

/**
 * @param {{
 *   now?: () => number,
 *   deliver?: (message: object, channels: string[]) => Promise<object>,
 *   ledgerStore?: object,
 *   ledgerGetStore?: Function,
 *   ledgerEnv?: Record<string, string|undefined>,
 *   recordAlert?: (message: object) => Promise<object>,
 * }} [opts]
 */
export function createMonitoringAdapter(opts = {}) {
  const now = opts.now ?? (() => Date.now());
  const deliverFn = opts.deliver ?? ((message, channels) => deliver(message, channels));
  // Ledger first, same contract as handleNotify: recordNotifyInLedger never
  // throws, and a custom seam that does throw still must not block delivery.
  const recordAlertFn =
    opts.recordAlert ??
    ((message) =>
      recordNotifyInLedger(message, {
        store: opts.ledgerStore,
        getStore: opts.ledgerGetStore,
        env: opts.ledgerEnv,
        now: now(),
      }));
  const state = {
    lastHeartbeatAt: new Map(),
    turnDurations: [],
    turnOutcomes: [],
    tokensPerTurn: [],
    memoryWrites: 0,
    memoryReads: 0,
    handoffLatencies: [],
    queued: 0,
    running: 0,
    completed: 0,
    failed: 0,
    quotaBytes: Number(process.env.FD_MEMORY_QUOTA_BYTES ?? 0) || 0,
    usageBytes: 0,
    pendingDistill: 0,
  };
  const firing = new Map();
  const sentAlerts = new Map();

  function record(event) {
    const id = event.source?.id ?? "unknown";
    const topic = `${event.category}.${event.type}`;
    switch (topic) {
      case "agent.lifecycle.started":
        state.lastHeartbeatAt.set(id, now());
        break;
      case "agent.lifecycle.errored":
        state.lastHeartbeatAt.set(id, now());
        break;
      case "task.execution.queued":
        state.queued += 1;
        break;
      case "task.execution.running":
        state.running += 1;
        state.queued = Math.max(0, state.queued - 1);
        break;
      case "task.execution.completed":
        state.running = Math.max(0, state.running - 1);
        state.completed += 1;
        state.turnOutcomes.push({at: now(), ok: true});
        if (event.payload?.durationMs) state.turnDurations.push(Number(event.payload.durationMs));
        if (event.payload?.tokensUsed) state.tokensPerTurn.push(Number(event.payload.tokensUsed));
        break;
      case "task.execution.failed":
        state.running = Math.max(0, state.running - 1);
        state.failed += 1;
        state.turnOutcomes.push({at: now(), ok: false});
        break;
      case "memory.operation.page_written":
        state.memoryWrites += 1;
        break;
      case "memory.operation.page_read":
        state.memoryReads += 1;
        break;
      case "memory.operation.handoff_claimed": {
        const created = Date.parse(event.payload?.createdAt ?? "");
        if (Number.isFinite(created)) state.handoffLatencies.push((now() - created) / 1000);
        break;
      }
    }
  }

  function snapshot() {
    const windowStart = now() - 5 * 60 * 1000;
    state.turnOutcomes = state.turnOutcomes.filter((o) => o.at >= windowStart);
    const total = state.turnOutcomes.length;
    const failed = state.turnOutcomes.filter((o) => !o.ok).length;
    let oldestHeartbeat = null;
    for (const at of state.lastHeartbeatAt.values()) {
      if (oldestHeartbeat === null || at < oldestHeartbeat) oldestHeartbeat = at;
    }
    return {
      agentHeartbeatSeconds: oldestHeartbeat === null ? 0 : Math.round((now() - oldestHeartbeat) / 1000),
      agentTurnDurationP50: percentile(state.turnDurations, 0.5),
      agentTokensPerTurnAvg: average(state.tokensPerTurn),
      agentErrorRate5m: total ? failed / total : 0,
      agentMemoryWriteRate: state.memoryWrites,
      agentMemoryReadRate: state.memoryReads,
      agentHandoffLatencyP95: percentile(state.handoffLatencies, 0.95),
      taskQueueDepth: Math.max(0, state.queued - state.running),
      taskCompletionRate5m: total ? (total - failed) / total : 0,
      taskFailureRate5m: total ? failed / total : 0,
      memoryUsageRatio: state.quotaBytes > 0 ? state.usageBytes / state.quotaBytes : 0,
      pendingDistillCount: state.pendingDistill,
    };
  }

  return {
    record,
    snapshot,
    setGauge(name, value) {
      if (name === "usageBytes") state.usageBytes = Number(value) || 0;
      else if (name === "quotaBytes") state.quotaBytes = Number(value) || 0;
      else if (name === "pendingDistill") state.pendingDistill = Number(value) || 0;
      else throw new Error(`unknown gauge: ${name}`);
    },
    async evaluate() {
      const metrics = snapshot();
      const results = [];
      for (const rule of ALERT_RULES) {
        const shouldFire = rule.condition(metrics);
        const wasFiring = firing.get(rule.name) === true;
        if (shouldFire && !wasFiring) {
          const lastSent = sentAlerts.get(rule.name);
          if (lastSent !== undefined && now() - lastSent < 60 * 60 * 1000) {
            results.push({rule: rule.name, action: "suppressed"});
            continue;
          }
          sentAlerts.set(rule.name, now());
          firing.set(rule.name, true);
          const message = {
            id: `alert-${rule.name}-${now()}`,
            event: `alert.${rule.name}`,
            priority: rule.severity === "critical" ? "critical" : "high",
            payload: {rule: rule.name, severity: rule.severity, summary: rule.name, metrics},
          };
          let ledger;
          try {
            ledger = await recordAlertFn(message);
          } catch (err) {
            ledger = {ok: false, error: String(err?.message ?? err).slice(0, 200)};
          }
          const delivery = await deliverFn(message, rule.channels);
          results.push({rule: rule.name, action: "firing", ledger, delivery});
        } else if (!shouldFire && wasFiring) {
          firing.set(rule.name, false);
          results.push({rule: rule.name, action: "resolved"});
        }
      }
      return {metrics, results};
    },
    async healthCheck() {
      return {healthy: true, trackedAgents: state.lastHeartbeatAt.size, firing: [...firing.entries()].filter(([, v]) => v).map(([k]) => k)};
    },
  };
}

function average(values) {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}
