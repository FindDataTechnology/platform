// ── Source anomaly alert routing (gov-politics us-gov-alert-routing) ────────
//
// Consumes fd-info/stream_health shaped source rows and turns watermarks that
// stop advancing or sources that error into severity-routed notifications:
//
//   · an anomaly must persist through one full polling window (default 5 min,
//     the fd-info cron cadence) before it alerts — a single blip does not wake
//     anyone; if the source recovers inside the window nothing was sent
//   · the configured severity picks the channel set: minor goes to the digest
//     (one summary instead of immediate noise), severe goes to the immediate
//     channel set
//   · one anomaly alerts a given channel once — repeated health checks while
//     the same incident is open do not bombard the channel again; when the
//     incident escalates to a severity whose channels were not yet alerted,
//     those channels are notified immediately so severe anomalies are not late
//   · when the source resumes updating, the next health check emits a
//     resolution notice carrying the downtime duration, on the same channel(s)
//     as the initial alert
//
// Delivery reuses the single notification path: ledger record first (via the
// notify ledger bridge, degrade-open), then the built-in notification
// channels. `digest` is a real buffered summary route, not an unknown channel
// id: minor entries accumulate and flush together through digestChannels.

import { deliver as defaultDeliver } from "./notification-channels/index.js";
import { recordNotifyInLedger } from "./notify-ledger-bridge.js";

export const SOURCE_ALERT_SEVERITIES = Object.freeze(["minor", "severe"]);

// Reason priority: used both for the primary `reason` label and for choosing
// the most severe classification when several symptoms coexist on one source.
const REASON_PRIORITY = Object.freeze([
  "source_error",
  "consecutive_failures",
  "last_error",
  "watermark_missing",
  "never_succeeded",
  "stale",
  "lag_exceeded",
]);

export const DEFAULT_SOURCE_ALERT_CONFIG = Object.freeze({
  pollWindowMs: 5 * 60 * 1000,
  // Demo sample (2026-12-06): healthy feeds sit at 3.8e3–3.1e5 s lag, govcn at
  // ~3.1e8 s with a null watermark. A one-week lag budget separates the real
  // outlier from ordinary backlog without relying on a hand-tuned per-source
  // number.
  maxLagSeconds: 7 * 24 * 3600,
  staleAfterMs: 24 * 3600 * 1000,
  channels: Object.freeze({
    minor: Object.freeze(["digest"]),
    severe: Object.freeze(["inbox", "email", "webhook"]),
  }),
  digestChannels: Object.freeze(["inbox"]),
  severity: Object.freeze({
    default: "minor",
    byReason: Object.freeze({
      source_error: "severe",
      consecutive_failures: "severe",
      last_error: "severe",
      watermark_missing: "severe",
      never_succeeded: "severe",
      stale: "minor",
      lag_exceeded: "minor",
    }),
    bySource: Object.freeze({}),
  }),
});

function positiveNumber(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function normalizeChannels(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const ch = String(raw ?? "").trim();
    if (!ch || seen.has(ch)) continue;
    seen.add(ch);
    out.push(ch);
  }
  return out;
}

/** Parse ISO strings, Date objects, epoch ms or epoch seconds → epoch ms. */
export function toEpochMs(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return toEpochMs(Number(raw));
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatDowntime(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h ${min % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

/**
 * Pure: classify one fd-info/stream_health source row.
 * Never treats `watermark_published: null` as zero/healthy — a source that
 * never produced a watermark is an anomaly candidate with its lag/failures
 * exposed.
 *
 * @param {object} row
 * @param {{now?: number, maxLagSeconds?: number, staleAfterMs?: number}} [opts]
 */
export function detectSourceAnomaly(row, opts = {}) {
  const now = opts.now ?? Date.now();
  const maxLagSeconds = positiveNumber(opts.maxLagSeconds, DEFAULT_SOURCE_ALERT_CONFIG.maxLagSeconds);
  const staleAfterMs = positiveNumber(opts.staleAfterMs, DEFAULT_SOURCE_ALERT_CONFIG.staleAfterMs);
  const reasons = [];
  const detail = {};

  if (row && typeof row === "object") {
    const status = typeof row.status === "string" ? row.status.trim().toLowerCase() : "";
    if (status && status !== "ok") {
      reasons.push("source_error");
      detail.status = row.status;
    }
    const failures = Number(row.consecutive_failures ?? 0);
    if (Number.isFinite(failures) && failures > 0) {
      reasons.push("consecutive_failures");
      detail.consecutive_failures = failures;
    }
    if (row.last_error !== null && row.last_error !== undefined && String(row.last_error).trim()) {
      reasons.push("last_error");
      detail.last_error = String(row.last_error).slice(0, 300);
    }
    const watermark = row.watermark_published;
    if (watermark === null || watermark === undefined || String(watermark).trim() === "") {
      reasons.push("watermark_missing");
      detail.watermark_published = null;
    }
    const lastSuccessMs = toEpochMs(row.last_success_at);
    if (lastSuccessMs === null) {
      reasons.push("never_succeeded");
      detail.last_success_at = row.last_success_at ?? null;
    } else if (staleAfterMs > 0 && now - lastSuccessMs > staleAfterMs) {
      reasons.push("stale");
      detail.last_success_age_seconds = Math.round((now - lastSuccessMs) / 1000);
    }
    if (row.lag_p95_seconds !== null && row.lag_p95_seconds !== undefined) {
      const lag = Number(row.lag_p95_seconds);
      if (Number.isFinite(lag) && lag > maxLagSeconds) {
        reasons.push("lag_exceeded");
        detail.lag_p95_seconds = lag;
      }
    }
  }

  const ordered = REASON_PRIORITY.filter((reason) => reasons.includes(reason));
  return {
    anomalous: ordered.length > 0,
    reasons: ordered,
    signature: ordered.join("+"),
    detail,
  };
}

/**
 * Pure: configured severity for an anomaly. Any severe symptom upgrades the
 * whole incident (severe anomalies must not be delayed); per-reason and
 * per-source overrides let operations tune classification without code.
 */
export function resolveSourceAlertSeverity(source, anomaly, severityConfig = {}, severityOf = null) {
  if (typeof severityOf === "function") {
    const custom = severityOf(source, anomaly);
    if (SOURCE_ALERT_SEVERITIES.includes(custom)) return custom;
  }
  const byReason = severityConfig?.byReason ?? {};
  const bySource = severityConfig?.bySource?.[source];
  const fallback = SOURCE_ALERT_SEVERITIES.includes(severityConfig?.default)
    ? severityConfig.default
    : "minor";
  const reasons = Array.isArray(anomaly?.reasons) ? anomaly.reasons : [];
  if (reasons.length === 0) return fallback;

  let selected = fallback;
  for (const reason of reasons) {
    let severity;
    if (typeof bySource === "string" && SOURCE_ALERT_SEVERITIES.includes(bySource)) {
      severity = bySource;
    } else if (bySource && typeof bySource === "object" && SOURCE_ALERT_SEVERITIES.includes(bySource[reason])) {
      severity = bySource[reason];
    } else if (SOURCE_ALERT_SEVERITIES.includes(byReason[reason])) {
      severity = byReason[reason];
    } else {
      severity = fallback;
    }
    if (severity === "severe") return "severe";
    selected = severity;
  }
  return selected;
}

function resolveConfig(input = {}) {
  const source = input && typeof input === "object" ? input : {};
  const severityInput = source.severity && typeof source.severity === "object" ? source.severity : {};
  const channelsInput = source.channels && typeof source.channels === "object" ? source.channels : {};
  const defaultChannels = DEFAULT_SOURCE_ALERT_CONFIG.channels;
  const byReason = {
    ...DEFAULT_SOURCE_ALERT_CONFIG.severity.byReason,
    ...(severityInput.byReason && typeof severityInput.byReason === "object" ? severityInput.byReason : {}),
  };
  const bySource = {};
  if (severityInput.bySource && typeof severityInput.bySource === "object") {
    for (const [key, value] of Object.entries(severityInput.bySource)) {
      bySource[String(key)] = typeof value === "string" ? value : { ...(value ?? {}) };
    }
  }
  return {
    pollWindowMs: positiveNumber(source.pollWindowMs, DEFAULT_SOURCE_ALERT_CONFIG.pollWindowMs),
    maxLagSeconds: positiveNumber(source.maxLagSeconds, DEFAULT_SOURCE_ALERT_CONFIG.maxLagSeconds),
    staleAfterMs: positiveNumber(source.staleAfterMs, DEFAULT_SOURCE_ALERT_CONFIG.staleAfterMs),
    channels: {
      minor: channelsInput.minor !== undefined ? normalizeChannels(channelsInput.minor) : [...defaultChannels.minor],
      severe: channelsInput.severe !== undefined ? normalizeChannels(channelsInput.severe) : [...defaultChannels.severe],
    },
    digestChannels:
      source.digestChannels !== undefined
        ? normalizeChannels(source.digestChannels)
        : [...DEFAULT_SOURCE_ALERT_CONFIG.digestChannels],
    severity: {
      default: SOURCE_ALERT_SEVERITIES.includes(severityInput.default)
        ? severityInput.default
        : DEFAULT_SOURCE_ALERT_CONFIG.severity.default,
      byReason,
      bySource,
    },
  };
}

function sourceStateFields(row) {
  if (!row || typeof row !== "object") return {};
  const keys = [
    "status",
    "watermark_published",
    "watermark_item_id",
    "last_success_at",
    "last_error",
    "consecutive_failures",
    "lag_p95_seconds",
  ];
  const out = {};
  for (const key of keys) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function digestEntryOf(entry) {
  return {
    kind: entry.kind,
    source: entry.source,
    severity: entry.severity,
    reason: entry.reason,
    reasons: entry.reasons,
    summary: entry.summary,
    at: entry.at,
    ...(entry.first_seen_at ? {first_seen_at: entry.first_seen_at} : {}),
    ...(entry.downtime_ms !== undefined
      ? {
          downtime_ms: entry.downtime_ms,
          downtime_seconds: entry.downtime_seconds,
          downtime_human: entry.downtime_human,
        }
      : {}),
  };
}

/**
 * @param {{
 *   config?: object,
 *   pollWindowMs?: number,
 *   maxLagSeconds?: number,
 *   staleAfterMs?: number,
 *   channels?: {minor?: string[], severe?: string[]},
 *   digestChannels?: string[],
 *   severity?: {default?: string, byReason?: Record<string,string>, bySource?: Record<string,string|Record<string,string>>},
 *   severityOf?: (source: string, anomaly: object) => "minor"|"severe"|null|undefined,
 *   now?: () => number,
 *   deliver?: (message: object, channels: string[]) => Promise<object>,
 *   recordAlert?: (message: object) => Promise<object>,
 *   ledgerStore?: object,
 *   ledgerGetStore?: Function,
 *   ledgerEnv?: Record<string, string|undefined>,
 * }} [opts]
 */
export function createSourceAlertRouter(opts = {}) {
  const config = resolveConfig(opts.config ?? opts);
  const severityOf = typeof opts.severityOf === "function" ? opts.severityOf : null;
  const now = typeof opts.now === "function" ? opts.now : () => Date.now();
  const deliverFn =
    typeof opts.deliver === "function"
      ? opts.deliver
      : (message, channels) => defaultDeliver(message, channels);
  const recordAlertFn =
    typeof opts.recordAlert === "function"
      ? opts.recordAlert
      : (message) =>
          recordNotifyInLedger(message, {
            store: opts.ledgerStore,
            getStore: opts.ledgerGetStore,
            env: opts.ledgerEnv,
            now: now(),
          });

  /** @type {Map<string, object>} */
  const incidents = new Map();
  /** @type {object[]} */
  let digestBuffer = [];

  async function recordAndDeliver(message, channels) {
    let ledger;
    try {
      ledger = await recordAlertFn(message);
    } catch (err) {
      ledger = {ok: false, error: String(err?.message ?? err).slice(0, 200)};
    }
    const delivery = await deliverFn(message, channels);
    return {ledger, delivery};
  }

  function buildAlertMessage(source, row, anomaly, incident, at) {
    const primary = anomaly.reasons[0] ?? "anomaly";
    const summary = `${source} ${incident.severity === "severe" ? "来源严重异常" : "来源轻微异常"}: ${anomaly.reasons.join(", ")}`;
    return {
      id: `source-alert-${source}-${at}`,
      event: "source.anomaly",
      priority: incident.severity === "severe" ? "high" : "low",
      dedupKey: `source-anomaly:${source}:${incident.firstSeenAt}`,
      payload: {
        source,
        severity: incident.severity,
        reason: primary,
        reasons: [...anomaly.reasons],
        summary,
        first_seen_at: iso(incident.firstSeenAt),
        detected_at: iso(at),
        source_state: sourceStateFields(row),
        ...anomaly.detail,
      },
    };
  }

  function buildResolutionMessage(source, row, incident, at, downtime) {
    const primary = incident.reasons[0] ?? "anomaly";
    return {
      id: `source-resolved-${source}-${at}`,
      event: "source.anomaly.resolved",
      priority: incident.severity === "severe" ? "high" : "low",
      dedupKey: `source-anomaly-resolved:${source}:${incident.firstSeenAt}`,
      payload: {
        source,
        severity: incident.severity,
        reason: primary,
        reasons: [...incident.reasons],
        summary: `${source} 已恢复更新，停更时长 ${downtime.human}`,
        first_seen_at: iso(incident.firstSeenAt),
        resolved_at: iso(at),
        downtime_ms: downtime.ms,
        downtime_seconds: downtime.seconds,
        downtime_human: downtime.human,
        source_state: sourceStateFields(row),
      },
    };
  }

  async function routeIncident(source, row, anomaly, incident, at) {
    const severity = resolveSourceAlertSeverity(source, anomaly, config.severity, severityOf);
    incident.severity = severity;
    const configured = normalizeChannels(config.channels[severity]);
    if (configured.length === 0) {
      return {
        source,
        action: "no_channels",
        severity,
        reasons: [...anomaly.reasons],
      };
    }
    const toNotify = configured.filter((channel) => !incident.alertedChannels.has(channel));
    if (toNotify.length === 0) {
      return {
        source,
        action: "suppressed",
        severity,
        reasons: [...anomaly.reasons],
        channels: configured,
      };
    }

    const message = buildAlertMessage(source, row, anomaly, incident, at);
    const immediate = toNotify.filter((channel) => channel !== "digest");
    const wantsDigest = toNotify.includes("digest");

    if (wantsDigest) {
      const entry = digestEntryOf({
        kind: "anomaly",
        source,
        severity,
        reason: message.payload.reason,
        reasons: message.payload.reasons,
        summary: message.payload.summary,
        at: iso(at),
        first_seen_at: iso(incident.firstSeenAt),
      });
      digestBuffer.push({...entry, message_id: message.id});
      incident.alertedChannels.add("digest");
    }

    let ledger = null;
    let delivery = null;
    if (immediate.length > 0) {
      const out = await recordAndDeliver(message, immediate);
      ledger = out.ledger;
      delivery = out.delivery;
      for (const channel of immediate) incident.alertedChannels.add(channel);
    }

    incident.lastAlertAt = at;
    incident.alerted = incident.alertedChannels.size > 0;
    return {
      source,
      action: "firing",
      severity,
      reasons: [...anomaly.reasons],
      channels: [...toNotify],
      messageId: message.id,
      digest: wantsDigest,
      ledger,
      delivery,
    };
  }

  async function resolveIncident(source, row, incident, at) {
    const recoveredAtMs = toEpochMs(row?.last_success_at);
    const resolvedAtMs = recoveredAtMs !== null && recoveredAtMs >= incident.downSinceMs ? recoveredAtMs : at;
    const downtimeMs = Math.max(0, resolvedAtMs - incident.downSinceMs);
    const downtime = {
      ms: downtimeMs,
      seconds: Math.round(downtimeMs / 1000),
      human: formatDowntime(downtimeMs),
    };
    const channels = [...incident.alertedChannels];
    const message = buildResolutionMessage(source, row, incident, at, downtime);
    const immediate = channels.filter((channel) => channel !== "digest");
    const wantsDigest = channels.includes("digest");

    if (wantsDigest) {
      const entry = digestEntryOf({
        kind: "resolved",
        source,
        severity: incident.severity,
        reason: message.payload.reason,
        reasons: message.payload.reasons,
        summary: message.payload.summary,
        at: iso(at),
        first_seen_at: iso(incident.firstSeenAt),
        downtime_ms: downtime.ms,
        downtime_seconds: downtime.seconds,
        downtime_human: downtime.human,
      });
      digestBuffer.push({...entry, message_id: message.id});
    }

    let ledger = null;
    let delivery = null;
    if (immediate.length > 0) {
      const out = await recordAndDeliver(message, immediate);
      ledger = out.ledger;
      delivery = out.delivery;
    }

    return {
      source,
      action: "resolved",
      severity: incident.severity,
      reasons: [...incident.reasons],
      channels,
      messageId: message.id,
      digest: wantsDigest,
      downtime_ms: downtime.ms,
      downtime_seconds: downtime.seconds,
      downtime_human: downtime.human,
      ledger,
      delivery,
    };
  }

  return {
    config,
    state() {
      return [...incidents.values()].map((incident) => ({
        source: incident.source,
        first_seen_at: iso(incident.firstSeenAt),
        last_seen_at: iso(incident.lastSeenAt),
        reasons: [...incident.reasons],
        signature: incident.signature,
        severity: incident.severity,
        down_since: iso(incident.downSinceMs),
        alerted: incident.alertedChannels.size > 0,
        alerted_channels: [...incident.alertedChannels],
      }));
    },
    /**
     * Run one health check over a stream_health snapshot (`{sources:[...]}` or
     * an array of source rows or a single row).
     */
    async check(snapshot) {
      const rows = Array.isArray(snapshot)
        ? snapshot
        : Array.isArray(snapshot?.sources)
          ? snapshot.sources
          : snapshot && typeof snapshot === "object"
            ? [snapshot]
            : [];
      const at = now();
      const results = [];

      for (const row of rows) {
        const source = String(row?.source ?? "").trim();
        if (!source) {
          results.push({source: "", action: "skipped", reason: "missing_source"});
          continue;
        }
        const anomaly = detectSourceAnomaly(row, {
          now: at,
          maxLagSeconds: config.maxLagSeconds,
          staleAfterMs: config.staleAfterMs,
        });
        const current = incidents.get(source);

        if (anomaly.anomalous) {
          if (!current) {
            const downSinceMs = toEpochMs(row.last_success_at) ?? at;
            const severity = resolveSourceAlertSeverity(source, anomaly, config.severity, severityOf);
            incidents.set(source, {
              source,
              firstSeenAt: at,
              lastSeenAt: at,
              reasons: anomaly.reasons,
              signature: anomaly.signature,
              detail: anomaly.detail,
              severity,
              downSinceMs,
              lastAlertAt: null,
              alerted: false,
              alertedChannels: new Set(),
            });
            results.push({
              source,
              action: "pending",
              severity,
              reasons: [...anomaly.reasons],
              first_seen_at: iso(at),
              wait_ms: config.pollWindowMs,
            });
            continue;
          }

          current.lastSeenAt = at;
          if (current.signature !== anomaly.signature) {
            current.reasons = anomaly.reasons;
            current.signature = anomaly.signature;
            current.detail = anomaly.detail;
          }
          const severity = resolveSourceAlertSeverity(source, anomaly, config.severity, severityOf);
          current.severity = severity;

          if (at - current.firstSeenAt < config.pollWindowMs) {
            results.push({
              source,
              action: "pending",
              severity,
              reasons: [...anomaly.reasons],
              first_seen_at: iso(current.firstSeenAt),
              wait_ms: config.pollWindowMs - (at - current.firstSeenAt),
            });
            continue;
          }
          results.push(await routeIncident(source, row, anomaly, current, at));
          continue;
        }

        if (!current) {
          results.push({source, action: "healthy"});
          continue;
        }

        incidents.delete(source);
        if (!current.alerted || current.alertedChannels.size === 0) {
          results.push({
            source,
            action: "cleared",
            reasons: [...current.reasons],
            first_seen_at: iso(current.firstSeenAt),
          });
          continue;
        }
        results.push(await resolveIncident(source, row, current, at));
      }

      return {at, results, digest_count: digestBuffer.length};
    },
    digest() {
      return digestBuffer.map((entry) => ({...entry}));
    },
    /** Flush buffered minor alerts/resolutions as ONE summary message. */
    async flushDigest() {
      if (digestBuffer.length === 0) {
        return {empty: true, count: 0, entries: [], message: null, ledger: null, delivery: null};
      }
      const entries = digestBuffer;
      digestBuffer = [];
      const at = now();
      const message = {
        id: `source-digest-${at}`,
        event: "source.anomaly.digest",
        priority: "low",
        payload: {
          summary: `来源异常摘要（${entries.length} 条）`,
          count: entries.length,
          entries: entries.map((entry) => digestEntryOf(entry)),
        },
      };
      let ledger;
      try {
        ledger = await recordAlertFn(message);
      } catch (err) {
        ledger = {ok: false, error: String(err?.message ?? err).slice(0, 200)};
      }
      const delivery =
        config.digestChannels.length > 0
          ? await deliverFn(message, config.digestChannels)
          : null;
      return {empty: false, count: entries.length, entries, message, ledger, delivery};
    },
    reset() {
      incidents.clear();
      digestBuffer = [];
    },
  };
}