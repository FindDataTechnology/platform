// ── Long-term collaboration metrics core (collab-metric-snapshot/1) ─────────
//
// Pure, dependency-light calculation layer for O7 `us-collab-evolution-metrics`.
// The machine-readable catalog `docs/long-term-collaboration-metrics.yaml` is
// the source of truth for metric ids, families, directions, windows and
// guardrails. This module:
//   - loads/validates that catalog;
//   - normalizes the required cohort dimensions and computes cohortKey;
//   - computes every catalog metric for one window from authorized rows
//     (missing sources stay explicitly null — never fabricated as 0);
//   - validates snapshot completeness (guardrail metric);
//   - compares two snapshots (generation / profile) and applies the
//     documented regression rules.
//
// Rows are loaded by lib/collab-metrics-store.js with tenant scoping; this file
// has no PG/HTTP dependency so it can be unit-tested deterministically.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

export const COLLAB_METRIC_SNAPSHOT_SCHEMA = "collab-metric-snapshot/1";
export const COLLAB_METRIC_COMPARISON_SCHEMA = "collab-metric-comparison/1";
export const COLLAB_METRIC_API_SCHEMA = "collab-metrics-api/1";
export const COLLAB_METRIC_CATALOG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "docs",
  "long-term-collaboration-metrics.yaml",
);

export const DEFAULT_METRIC_WINDOW = "14d";
export const DEFAULT_FRESHNESS_SLO_SECONDS = 300;
export const DEFAULT_MIN_SAMPLES = 30;

const REQUIRED_CATALOG_FIELDS = ["id", "family", "title", "kind", "unit", "direction", "definition", "window"];
const ALLOWED_WINDOWS = ["24h", "7d", "14d", "30d", "rolling_24h", "rolling_7d", "rolling_14d", "rolling_30d", "window_end"];

export class CollabMetricsError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "CollabMetricsError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function nonEmpty(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  const parsed = parseJson(value, null);
  return Array.isArray(parsed) ? parsed : [];
}

function round6(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.round(value * 1_000_000) / 1_000_000;
}

function within(ts, start, end) {
  const n = finiteNumber(ts);
  return n !== null && n >= start && n < end;
}

function atOrBefore(ts, end) {
  const n = finiteNumber(ts);
  return n !== null && n <= end;
}

function percentile(values, p) {
  const list = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  const rank = (p / 100) * (list.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return list[lo];
  return list[lo] + (list[hi] - list[lo]) * (rank - lo);
}

export function parseTimeValue(raw, field = "time") {
  if (raw === null || raw === undefined || raw === "") return null;
  if (raw instanceof Date) return raw.getTime();
  const n = Number(raw);
  if (Number.isFinite(n)) return Math.trunc(n);
  const parsed = Date.parse(String(raw));
  if (Number.isFinite(parsed)) return parsed;
  throw new CollabMetricsError("COLLAB_METRICS_INVALID", `${field} 非法时间：${raw}`);
}

export function normalizeWindowLabel(raw, fallback = DEFAULT_METRIC_WINDOW) {
  const label = nonEmpty(raw) || fallback;
  const bare = label.replace(/^rolling_/, "");
  const m = /^(24h|7d|14d|30d)$/.exec(bare);
  if (!m) {
    throw new CollabMetricsError("COLLAB_METRICS_INVALID", `不支持的指标窗口：${label}（支持 24h|7d|14d|30d）`);
  }
  return { label, bare, ms: windowMs(bare) };
}

export function windowMs(size) {
  const m = /^(\d+)(h|d)$/.exec(nonEmpty(size));
  if (!m) throw new CollabMetricsError("COLLAB_METRICS_INVALID", `非法窗口大小：${size}`);
  const n = Number(m[1]);
  return m[2] === "h" ? n * 3600_000 : n * 86400_000;
}

/** Resolve `window` / `start` / `end` into a concrete [start, end) window. */
export function resolveWindowSpec({ window: win = null, start = null, end = null, now = Date.now(), defaultWindow = DEFAULT_METRIC_WINDOW } = {}) {
  const endMs = end === null || end === undefined || end === "" ? now : parseTimeValue(end, "end");
  let startMs;
  let label;
  if (start !== null && start !== undefined && start !== "") {
    startMs = parseTimeValue(start, "start");
    label = nonEmpty(win) || `${Math.max(1, Math.round((endMs - startMs) / 3600_000))}h`;
  } else {
    const w = normalizeWindowLabel(win, defaultWindow);
    startMs = endMs - w.ms;
    label = w.label;
  }
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    throw new CollabMetricsError("COLLAB_METRICS_INVALID", "窗口 start/end 必须为合法时间");
  }
  if (endMs <= startMs) {
    throw new CollabMetricsError("COLLAB_METRICS_INVALID", `窗口结束必须晚于开始：start=${startMs} end=${endMs}`);
  }
  return { label, start: Math.trunc(startMs), end: Math.trunc(endMs), sizeMs: Math.trunc(endMs - startMs) };
}

export function canonicalizeWindowSize(sizeMs) {
  const n = finiteNumber(sizeMs);
  if (!n || n <= 0) return "custom";
  if (n === 86_400_000) return "24h";
  if (n === 7 * 86_400_000) return "7d";
  if (n === 14 * 86_400_000) return "14d";
  if (n === 30 * 86_400_000) return "30d";
  if (n === 3_600_000) return "1h";
  return `${Math.round(n / 3_600_000)}h`;
}

/** Load & validate the machine-readable metric catalog. */
export function loadMetricsCatalog({ filePath = null, env = process.env, text = null } = {}) {
  const envPath = nonEmpty(env?.FACET_COLLAB_METRICS_CATALOG) || null;
  const resolved = filePath ?? envPath ?? COLLAB_METRIC_CATALOG_PATH;
  let raw = text;
  if (raw === null || raw === undefined) {
    try {
      raw = fs.readFileSync(resolved, "utf8");
    } catch (err) {
      throw new CollabMetricsError("COLLAB_METRICS_CATALOG_UNAVAILABLE", `无法读取指标目录 ${resolved}：${err.message}`);
    }
  }
  let doc;
  try {
    doc = yaml.load(raw);
  } catch (err) {
    throw new CollabMetricsError("COLLAB_METRICS_CATALOG_INVALID", `指标目录 YAML 解析失败：${err.message}`);
  }
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.metrics)) {
    throw new CollabMetricsError("COLLAB_METRICS_CATALOG_INVALID", "指标目录缺少 metrics 数组");
  }
  const schema = nonEmpty(doc.schema);
  if (!schema) throw new CollabMetricsError("COLLAB_METRICS_CATALOG_INVALID", "指标目录缺少 schema");
  const version = finiteNumber(doc.version);
  const metricSchemaVersion = finiteNumber(doc.metric_schema_version);
  if (!version || version <= 0) throw new CollabMetricsError("COLLAB_METRICS_CATALOG_INVALID", "指标目录缺少 version");
  if (!metricSchemaVersion || metricSchemaVersion <= 0) {
    throw new CollabMetricsError("COLLAB_METRICS_CATALOG_INVALID", "指标目录缺少 metric_schema_version");
  }
  const requiredDims = Array.isArray(doc.dimensions?.required) ? doc.dimensions.required.map((x) => nonEmpty(x)).filter(Boolean) : [];
  for (const dim of [
    "metricSchemaVersion",
    "generation",
    "blueprintVersion",
    "gitSha",
    "profileId",
    "profileVersion",
    "tenantId",
    "harness",
    "role",
    "windowStart",
    "windowEnd",
  ]) {
    if (!requiredDims.includes(dim)) {
      throw new CollabMetricsError("COLLAB_METRICS_CATALOG_INVALID", `指标目录 dimensions.required 缺少 ${dim}`);
    }
  }
  const seen = new Set();
  const metrics = [];
  for (const item of doc.metrics) {
    if (!item || typeof item !== "object") throw new CollabMetricsError("COLLAB_METRICS_CATALOG_INVALID", "metrics 中存在非对象项");
    for (const field of REQUIRED_CATALOG_FIELDS) {
      if (!nonEmpty(item[field])) {
        throw new CollabMetricsError("COLLAB_METRICS_CATALOG_INVALID", `指标 ${item.id ?? "(unknown)"} 缺少 ${field}`);
      }
    }
    const id = nonEmpty(item.id);
    if (seen.has(id)) throw new CollabMetricsError("COLLAB_METRICS_CATALOG_INVALID", `指标 id 重复：${id}`);
    seen.add(id);
    if (!ALLOWED_WINDOWS.includes(nonEmpty(item.window)) && !/^rolling_\d+(h|d)$/.test(nonEmpty(item.window))) {
      throw new CollabMetricsError("COLLAB_METRICS_CATALOG_INVALID", `指标 ${id} window 非法：${item.window}`);
    }
    metrics.push({
      id,
      family: nonEmpty(item.family),
      title: nonEmpty(item.title),
      kind: nonEmpty(item.kind),
      unit: nonEmpty(item.unit),
      direction: nonEmpty(item.direction),
      definition: nonEmpty(item.definition),
      numerator: item.numerator ?? null,
      denominator: item.denominator ?? null,
      formula: nonEmpty(item.formula) || null,
      window: nonEmpty(item.window),
      dataSources: Array.isArray(item.data_sources) ? item.data_sources.map((x) => nonEmpty(x)).filter(Boolean) : [],
      status: nonEmpty(item.status) || "planned",
      guardrail: Boolean(item.guardrail),
      threshold: item.threshold ?? null,
      note: nonEmpty(item.note) || null,
    });
  }
  const catalog = {
    schema,
    version,
    metricSchemaVersion,
    updated: doc.updated instanceof Date ? doc.updated.toISOString() : nonEmpty(doc.updated) || null,
    blueprint: nonEmpty(doc.blueprint) || null,
    northStar: nonEmpty(doc.north_star) || null,
    requiredDimensions: requiredDims,
    defaultWindows: doc.default_windows ?? {},
    regressionRules: Array.isArray(doc.regression_rules) ? doc.regression_rules : [],
    metrics,
    metricsById: Object.fromEntries(metrics.map((m) => [m.id, m])),
  };
  return catalog;
}

export function definitionVersionFor(catalog) {
  return `collab-metric-catalog@v${catalog.version}`;
}

/** Build the required dimension object from request/user inputs. */
export function buildMetricDimensions(input = {}, catalog) {
  const metricSchemaVersion = finiteNumber(input.metricSchemaVersion) ?? catalog.metricSchemaVersion;
  if (metricSchemaVersion !== catalog.metricSchemaVersion) {
    throw new CollabMetricsError(
      "COLLAB_METRICS_SCHEMA_MISMATCH",
      `请求 metricSchemaVersion=${metricSchemaVersion} 与目录 metric_schema_version=${catalog.metricSchemaVersion} 不一致`,
    );
  }
  const raw = {
    metricSchemaVersion,
    generation: nonEmpty(input.generation) || "g1",
    blueprintVersion: nonEmpty(input.blueprintVersion) || "unknown",
    gitSha: nonEmpty(input.gitSha) || "unknown",
    profileId: nonEmpty(input.profileId) || "system-default",
    profileVersion: nonEmpty(input.profileVersion) || "v1",
    tenantId: nonEmpty(input.tenantId) || "default",
    harness: nonEmpty(input.harness) || "all",
    role: nonEmpty(input.role) || "all",
    windowStart: finiteNumber(input.windowStart),
    windowEnd: finiteNumber(input.windowEnd),
  };
  if (raw.windowStart === null || raw.windowEnd === null) {
    throw new CollabMetricsError("COLLAB_METRICS_INVALID", "缺少 windowStart / windowEnd");
  }
  if (raw.windowEnd <= raw.windowStart) {
    throw new CollabMetricsError("COLLAB_METRICS_INVALID", "windowEnd 必须晚于 windowStart");
  }
  const dims = {};
  for (const key of catalog.requiredDimensions) {
    const value = raw[key];
    if (value === null || value === undefined || String(value).trim() === "") {
      throw new CollabMetricsError("COLLAB_METRICS_INVALID", `缺少必填维度 ${key}`);
    }
    dims[key] = value;
  }
  return dims;
}

export function canonicalCohortPayload(dims, catalog) {
  const ordered = {};
  for (const key of catalog.requiredDimensions) ordered[key] = dims[key];
  return JSON.stringify(ordered);
}

export function computeCohortKey(dims, catalog) {
  for (const key of catalog.requiredDimensions) {
    if (dims?.[key] === null || dims?.[key] === undefined || String(dims[key]).trim() === "") {
      throw new CollabMetricsError("COLLAB_METRICS_INVALID", `cohort 缺少必填维度 ${key}`);
    }
  }
  const hash = crypto.createHash("sha256").update(canonicalCohortPayload(dims, catalog)).digest("hex");
  return `coh:${hash.slice(0, 24)}`;
}

function metricRow(_catalog, metric, { value = null, numerator = null, denominator = null, sourceCounts = {}, dataQuality = null } = {}) {
  const v = typeof value === "number" && Number.isFinite(value) ? round6(value) : null;
  const n = typeof numerator === "number" && Number.isFinite(numerator) ? round6(numerator) : null;
  const d = typeof denominator === "number" && Number.isFinite(denominator) ? round6(denominator) : null;
  return {
    id: metric.id,
    family: metric.family,
    title: metric.title,
    kind: metric.kind,
    unit: metric.unit,
    direction: metric.direction,
    definition: metric.definition,
    numerator: metric.numerator ?? null,
    denominator: metric.denominator ?? null,
    formula: metric.formula ?? null,
    window: metric.window,
    dataSources: metric.dataSources,
    status: metric.status,
    guardrail: metric.guardrail,
    threshold: metric.threshold ?? null,
    note: metric.note ?? null,
    value: v,
    numeratorValue: n,
    denominatorValue: d,
    sourceCounts: sourceCounts ?? {},
    dataQuality: dataQuality ?? (v === null ? { status: "missing", reason: "no_data" } : { status: "ok" }),
  };
}

function rowValue(metric, opts) {
  return metricRow(null, metric, opts);
}

function ratioMetric(metric, numerator, denominator, { missingReason = "no_samples", sourceCounts = {}, note = null, partial = false } = {}) {
  if (numerator === null || denominator === null || !Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return rowValue(metric, {
      value: null,
      numerator,
      denominator,
      sourceCounts,
      dataQuality: {
        status: "missing",
        reason: missingReason,
        ...(note ? { note } : {}),
      },
    });
  }
  return rowValue(metric, {
    value: numerator / denominator,
    numerator,
    denominator,
    sourceCounts,
    dataQuality: partial
      ? { status: "partial", reason: "proxy_source", ...(note ? { note } : {}) }
      : { status: "ok", ...(note ? { note } : {}) },
  });
}

function percentileMetric(metric, values, { missingReason = "no_samples", sourceCounts = {}, note = null, partial = false } = {}) {
  const list = Array.isArray(values) ? values.filter((v) => Number.isFinite(v)) : [];
  if (!list.length) {
    return rowValue(metric, {
      value: null,
      numerator: null,
      denominator: 0,
      sourceCounts,
      dataQuality: { status: "missing", reason: missingReason, ...(note ? { note } : {}) },
    });
  }
  return rowValue(metric, {
    value: percentile(list, 95),
    numerator: null,
    denominator: list.length,
    sourceCounts: { ...sourceCounts, samples: list.length },
    dataQuality: partial
      ? { status: "partial", reason: "proxy_source", ...(note ? { note } : {}) }
      : { status: "ok", ...(note ? { note } : {}) },
  });
}

function missingMetric(metric, reason, extra = {}) {
  return rowValue(metric, {
    value: null,
    ...extra,
    dataQuality: { status: "missing", reason },
  });
}

function hasRows(rows) {
  return Array.isArray(rows);
}

function findStandardVersion(versionsByStandard, standardId, activeVersion) {
  const active = nonEmpty(activeVersion);
  if (!active) return null;
  const list = versionsByStandard.get(nonEmpty(standardId)) ?? [];
  for (const v of list) {
    const ver = nonEmpty(v.version);
    const hash = nonEmpty(v.contentHash);
    if (ver === active || hash === active || (hash && `sha256:${hash}` === active)) return v;
    if (active.startsWith("sha256:") && hash && hash.startsWith(active.slice("sha256:".length))) return v;
  }
  return null;
}

function normalizeRefs(value) {
  if (Array.isArray(value)) return value.map((x) => nonEmpty(x)).filter(Boolean);
  const parsed = parseJson(value, null);
  if (Array.isArray(parsed)) return parsed.map((x) => nonEmpty(x)).filter(Boolean);
  return [];
}

const PROGRESS_EVENT_KINDS = /^(work_|round_|goal_round_|change_|attention_(approved|rejected|assigned)|standard_revision_approved)|(^|[_-])(progress|handoff|milestone|decision)($|[_-])/i;

function parseStandardRef(raw, { allowBare = false } = {}) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "object") {
    const id = nonEmpty(raw.id) ?? nonEmpty(raw.standardId) ?? nonEmpty(raw.name);
    if (!id) return null;
    const version = raw.effectiveVersion ?? raw.version ?? raw.contentHash ?? raw.hash ?? null;
    return { id, version: nonEmpty(version) || null };
  }
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (!s) return null;
  if (/^standard:/i.test(s)) s = s.slice("standard:".length).trim();
  else if (!allowBare) return null;
  if (!s) return null;
  const at = s.lastIndexOf("@");
  if (at > 0) {
    const id = s.slice(0, at).trim();
    const version = s.slice(at + 1).trim();
    return id ? { id, version: version || null } : null;
  }
  return { id: s, version: null };
}

function collectStandardRefs(sourceKey, candidates) {
  const groups = new Map();
  for (const candidate of candidates) {
    const parsed = parseStandardRef(candidate.raw, { allowBare: Boolean(candidate.allowBare) });
    if (!parsed?.id) continue;
    if (!groups.has(parsed.id)) groups.set(parsed.id, new Set());
    groups.get(parsed.id).add(parsed.version ?? "");
  }
  const out = [];
  for (const [standardId, versions] of groups.entries()) {
    const explicit = [...versions].filter(Boolean);
    const chosen = explicit.length ? explicit : [""];
    for (const version of chosen) out.push({ sourceKey, standardId, version: version || null });
  }
  return out;
}

function normalizeVersionToken(value) {
  const s = nonEmpty(value).toLowerCase();
  return s.startsWith("sha256:") ? s.slice("sha256:".length) : s;
}

function versionsEquivalent(a, b) {
  const x = normalizeVersionToken(a);
  const y = normalizeVersionToken(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return x.length >= 8 && y.length >= 8 && (x.startsWith(y) || y.startsWith(x));
}

function versionRowMatchesRef(row, version) {
  return versionsEquivalent(row?.version, version) || versionsEquivalent(row?.contentHash, version);
}

export function scanStandardReferences({ narratives = [], events = [], contextPackAccess = [], start, end } = {}) {
  const refs = [];
  for (const narrative of narratives ?? []) {
    const at = finiteNumber(narrative.updatedAt) ?? finiteNumber(narrative.createdAt) ?? 0;
    if (!within(at, start, end)) continue;
    const meta = narrative.metadata && typeof narrative.metadata === "object" ? narrative.metadata : {};
    const candidates = (Array.isArray(meta.standards) ? meta.standards : []).map((raw) => ({ raw, allowBare: true }));
    if (candidates.length) refs.push(...collectStandardRefs(`narr:${nonEmpty(narrative.narrativeId)}`, candidates));
  }
  for (const event of events ?? []) {
    const at = finiteNumber(event.occurredAt) ?? finiteNumber(event.createdAt) ?? 0;
    if (!within(at, start, end)) continue;
    const meta = event.meta && typeof event.meta === "object" ? event.meta : {};
    const candidates = [];
    if (String(event.kind ?? "").toLowerCase().includes("standard")) {
      const id = nonEmpty(meta.standardId) ?? nonEmpty(meta.id);
      if (id) {
        candidates.push({
          raw: { id, version: meta.effectiveVersion ?? meta.version ?? meta.contentHash ?? null },
          allowBare: true,
        });
      }
    }
    for (const raw of Array.isArray(meta.standards) ? meta.standards : []) candidates.push({ raw, allowBare: true });
    for (const ref of Array.isArray(event.refs) ? event.refs : []) {
      if (typeof ref === "string" && /^standard:/i.test(ref)) candidates.push({ raw: ref, allowBare: false });
    }
    for (const evd of Array.isArray(event.evidence) ? event.evidence : []) {
      if (!evd || typeof evd !== "object") continue;
      const kind = String(evd.kind ?? evd.label ?? "").toLowerCase();
      if (!kind.includes("standard")) continue;
      const explicitId = nonEmpty(evd.standardId) ?? nonEmpty(evd.id);
      const explicitVersion = nonEmpty(evd.effectiveVersion) ?? nonEmpty(evd.version);
      if (explicitId) candidates.push({ raw: { id: explicitId, version: explicitVersion || null }, allowBare: true });
      else if (typeof evd.value === "string" && evd.value.includes("@")) candidates.push({ raw: evd.value, allowBare: false });
    }
    if (candidates.length) {
      const sourceKey = `ev:${nonEmpty(event.eventId) || `${nonEmpty(event.narrativeId)}:${event.seq ?? ""}`}`;
      refs.push(...collectStandardRefs(sourceKey, candidates));
    }
  }
  for (const access of contextPackAccess ?? []) {
    const at = finiteNumber(access.createdAt) ?? 0;
    if (!within(at, start, end)) continue;
    const meta = access.metadata && typeof access.metadata === "object" ? access.metadata : {};
    const candidates = [
      ...(Array.isArray(access.standards) ? access.standards : []).map((raw) => ({ raw, allowBare: true })),
      ...(Array.isArray(meta.standards) ? meta.standards : []).map((raw) => ({ raw, allowBare: true })),
    ];
    if (candidates.length) refs.push(...collectStandardRefs(`access:${nonEmpty(access.accessId)}`, candidates));
  }
  return refs;
}

function resolveStandardReferences(refs, { standards = [], standardVersions = [] } = {}) {
  const standardsById = new Map();
  for (const s of standards ?? []) {
    const id = nonEmpty(s.id);
    if (id) standardsById.set(id, s);
  }
  const versionsByStandard = new Map();
  for (const v of standardVersions ?? []) {
    const id = nonEmpty(v.standardId);
    if (!id) continue;
    if (!versionsByStandard.has(id)) versionsByStandard.set(id, []);
    versionsByStandard.get(id).push(v);
  }
  let resolved = 0;
  let unresolved = 0;
  let drift = 0;
  const driftSamples = [];
  for (const ref of refs) {
    const std = standardsById.get(ref.standardId);
    if (!std) {
      unresolved += 1;
      continue;
    }
    const status = String(std.status ?? "").toLowerCase();
    const activeVersion = nonEmpty(std.activeVersion);
    if (!activeVersion || (status && !["effective", "active", "approved"].includes(status))) {
      unresolved += 1;
      drift += 1;
      if (driftSamples.length < 5) driftSamples.push({ ...ref, reason: "standard_not_effective" });
      continue;
    }
    if (!ref.version) {
      resolved += 1;
      continue;
    }
    if (versionsEquivalent(ref.version, activeVersion)) {
      resolved += 1;
      continue;
    }
    const list = versionsByStandard.get(ref.standardId) ?? [];
    if (list.some((v) => versionRowMatchesRef(v, ref.version))) {
      unresolved += 1;
      drift += 1;
      if (driftSamples.length < 5) driftSamples.push({ ...ref, reason: "non_active_version" });
    } else {
      unresolved += 1;
    }
  }
  return { total: refs.length, resolved, unresolved, drift, driftSamples };
}

function isProgressEvent(event) {
  return PROGRESS_EVENT_KINDS.test(String(event?.kind ?? ""));
}

/**
 * Compute every catalog metric for one window from authorized rows.
 * Missing sources (null/undefined list) return explicit value=null.
 */
export function computeMetricRows({ catalog, dims, data = {}, freshnessSloSeconds = DEFAULT_FRESHNESS_SLO_SECONDS, now: _now = Date.now() }) {
  const start = dims.windowStart;
  const end = dims.windowEnd;
  const rows = [];
  const computed = new Map();
  const set = (id, row) => computed.set(id, row);

  const narratives = hasRows(data.narratives) ? data.narratives : null;
  const events = hasRows(data.events) ? data.events : null;
  const contextPackAccess = hasRows(data.contextPackAccess) ? data.contextPackAccess : null;
  const notificationReceipts = hasRows(data.notificationReceipts) ? data.notificationReceipts : null;
  const reads = hasRows(data.reads) ? data.reads : null;
  const digests = hasRows(data.digests) ? data.digests : null;
  const projectionRuns = hasRows(data.projectionRuns) ? data.projectionRuns : null;
  const attentionItems = hasRows(data.attentionItems) ? data.attentionItems : null;
  const standards = hasRows(data.standards) ? data.standards : null;
  const standardVersions = hasRows(data.standardVersions) ? data.standardVersions : null;
  const standardRevisions = hasRows(data.standardRevisions) ? data.standardRevisions : null;
  const memoryJobs = hasRows(data.memoryJobs) ? data.memoryJobs : null;
  const memoryEntries = hasRows(data.memoryEntries) ? data.memoryEntries : null;
  const memoryRetrievals = hasRows(data.memoryRetrievals) ? data.memoryRetrievals : null;
  const goalRounds = hasRows(data.goalRounds) ? data.goalRounds : null;
  const workTasks = hasRows(data.workTasks) ? data.workTasks : null;
  const tideChanges = hasRows(data.tideChanges) ? data.tideChanges : null;
  const reviewRecords = hasRows(data.reviewRecords) ? data.reviewRecords : null;
  const reworkEvents = hasRows(data.reworkEvents) ? data.reworkEvents : null;
  const tokenLedger = hasRows(data.tokenLedger) ? data.tokenLedger : null;
  const comparisons = hasRows(data.comparisons) ? data.comparisons : null;
  const tenantAudits = hasRows(data.tenantAudits) ? data.tenantAudits : null;

  // 3.1 Continuity & freshness
  {
    const m = catalog.metricsById.north_star_continuation_success_rate;
    if (m) {
      if (!contextPackAccess) set(m.id, missingMetric(m, "context_pack_access_log_unavailable"));
      else if (!events) set(m.id, missingMetric(m, "work_narrative_events_unavailable"));
      else {
        const accesses = contextPackAccess.filter((a) => within(a.createdAt, start, end) && nonEmpty(a.narrativeId));
        const eventsByNarrative = new Map();
        for (const e of events) {
          const nid = nonEmpty(e.narrativeId);
          if (!nid) continue;
          if (!eventsByNarrative.has(nid)) eventsByNarrative.set(nid, []);
          eventsByNarrative.get(nid).push(e);
        }
        const opportunities = new Map();
        for (const a of accesses) {
          const sid = nonEmpty(a.sessionId) || nonEmpty(a.taskId) || nonEmpty(a.accessId);
          const key = `${a.narrativeId}|${sid}`;
          const prev = opportunities.get(key);
          if (!prev || (finiteNumber(a.createdAt) ?? 0) < (finiteNumber(prev.createdAt) ?? 0)) opportunities.set(key, a);
        }
        let successes = 0;
        let traceable = 0;
        const windowLimitMs = 24 * 3_600_000;
        for (const a of opportunities.values()) {
          const at = finiteNumber(a.createdAt) ?? 0;
          const follow = (eventsByNarrative.get(nonEmpty(a.narrativeId)) ?? []).find((e) => {
            const et = finiteNumber(e.createdAt) ?? finiteNumber(e.occurredAt);
            return et !== null && et > at && et <= Math.min(at + windowLimitMs, end) && isProgressEvent(e);
          });
          if (follow && nonEmpty(a.contextPackVersion)) {
            successes += 1;
            const hasEvidence = (Array.isArray(follow.evidence) && follow.evidence.length > 0) || (Array.isArray(follow.refs) && follow.refs.length > 0) || Boolean(nonEmpty(follow.eventId));
            if (hasEvidence) traceable += 1;
          }
        }
        set(
          m.id,
          ratioMetric(m, successes, opportunities.size, {
            missingReason: "no_context_pack_access",
            sourceCounts: {
              accesses: accesses.length,
              handoffOpportunities: opportunities.size,
              successes,
              traceable,
              windowHours: 24,
            },
            partial: true,
            note: "以 context pack 访问后 24h 内同一叙事出现进展事件且 pack 版本可追溯为接力成功代理",
          }),
        );
      }
    }
  }
  {
    const m = catalog.metricsById.narrative_projection_lag_p95_seconds;
    if (m) {
      if (!events) set(m.id, missingMetric(m, "work_narrative_events_unavailable"));
      else {
        const lags = events
          .filter((e) => within(e.occurredAt, start, end) && finiteNumber(e.createdAt) !== null && finiteNumber(e.occurredAt) !== null)
          .map((e) => Math.max(0, (e.createdAt - e.occurredAt) / 1000));
        set(m.id, percentileMetric(m, lags, { missingReason: "no_projection_events", sourceCounts: { events: lags.length, window: "occurredAt in window" } }));
      }
    }
  }
  {
    const m = catalog.metricsById.stale_narrative_ratio;
    if (m) {
      if (!narratives) set(m.id, missingMetric(m, "work_narratives_unavailable"));
      else {
        const active = narratives.filter((n) => n.status === "active" && atOrBefore(n.createdAt ?? 0, end));
        const threshold = end - Math.max(0, Number(freshnessSloSeconds) || DEFAULT_FRESHNESS_SLO_SECONDS) * 1000;
        const stale = active.filter((n) => (finiteNumber(n.updatedAt) ?? 0) < threshold).length;
        set(
          m.id,
          ratioMetric(m, stale, active.length, {
            missingReason: "no_active_narratives",
            sourceCounts: { active: active.length, stale, freshnessSloSeconds: Number(freshnessSloSeconds) || DEFAULT_FRESHNESS_SLO_SECONDS, cutoff: threshold },
          }),
        );
      }
    }
  }
  {
    const m = catalog.metricsById.auto_projection_coverage_rate;
    if (m) {
      if (!projectionRuns) set(m.id, missingMetric(m, "projection_runs_unavailable"));
      else {
        const runs = projectionRuns.filter((r) => within(r.startedAt ?? r.finishedAt, start, end));
        const autoTriggers = new Set(["auto", "periodic"]);
        let autoEvents = 0;
        let allEvents = 0;
        let autoRuns = 0;
        let allRuns = 0;
        for (const r of runs) {
          const count = finiteNumber(r.eventCount) ?? 0;
          allEvents += count;
          allRuns += 1;
          if (autoTriggers.has(nonEmpty(r.trigger))) {
            autoEvents += count;
            autoRuns += 1;
          }
        }
        set(
          m.id,
          ratioMetric(m, autoEvents, allEvents, {
            missingReason: "no_projection_events",
            sourceCounts: { runs: allRuns, autoRuns, autoEvents, allEvents },
            partial: true,
            note: "按 projection_run.event_count 与 trigger=auto|periodic 计算，未区分单事件来源",
          }),
        );
      }
    }
  }
  {
    const m = catalog.metricsById.context_pack_load_rate;
    if (m) {
      if (!contextPackAccess) set(m.id, missingMetric(m, "context_pack_access_log_unavailable"));
      else {
        const accesses = contextPackAccess.filter((a) => within(a.createdAt, start, end));
        const taskIds = new Set();
        for (const task of workTasks ?? []) {
          const id = nonEmpty(task.id);
          if (id && within(task.updatedAt, start, end)) taskIds.add(id);
        }
        for (const e of events ?? []) {
          const at = finiteNumber(e.occurredAt) ?? finiteNumber(e.createdAt);
          const taskId = nonEmpty(e.meta?.taskId);
          if (taskId && within(at, start, end)) taskIds.add(taskId);
        }
        const loadedSessions = new Set();
        for (const a of accesses) {
          const sid = nonEmpty(a.sessionId) || nonEmpty(a.taskId) || nonEmpty(a.accessId);
          if (sid) loadedSessions.add(sid);
        }
        const qualified = new Set([...taskIds, ...loadedSessions]);
        let linkedLoads = 0;
        for (const sid of loadedSessions) if (taskIds.has(sid)) linkedLoads += 1;
        set(
          m.id,
          ratioMetric(m, loadedSessions.size, qualified.size, {
            missingReason: "no_qualified_sessions",
            sourceCounts: {
              accesses: accesses.length,
              taskSessions: taskIds.size,
              loadedSessions: loadedSessions.size,
              linkedLoads,
              unlinkedLoads: loadedSessions.size - linkedLoads,
              qualifiedSessions: qualified.size,
            },
            partial: true,
            note: "以 work_tasks/work_* 事件 taskId 与访问日志 sessionId 合并为合格智能体会话近似口径",
          }),
        );
      }
    }
  }
  {
    const m = catalog.metricsById.context_budget_compliance_rate;
    if (m) {
      if (!contextPackAccess) set(m.id, missingMetric(m, "context_pack_access_log_unavailable"));
      else {
        const accesses = contextPackAccess.filter((a) => within(a.createdAt, start, end));
        const withinBudget = accesses.filter((a) => Boolean(a.withinBudget)).length;
        const trimmed = accesses.filter((a) => Boolean(a.trimmed)).length;
        set(
          m.id,
          ratioMetric(m, withinBudget, accesses.length, {
            missingReason: "no_context_pack_access",
            sourceCounts: { accesses: accesses.length, withinBudget, overBudget: accesses.length - withinBudget, trimmed },
          }),
        );
      }
    }
  }

  // 3.2 Memory & knowledge
  {
    const m = catalog.metricsById.memory_writeback_coverage_rate;
    if (m) {
      if (!digests || !memoryJobs) set(m.id, missingMetric(m, "memory_writeback_ledger_unavailable"));
      else {
        const windowDigests = digests.filter((d) => within(d.createdAt, start, end));
        const covered = new Set(memoryJobs.filter((j) => j.status === "succeeded").map((j) => nonEmpty(j.digestId)).filter(Boolean));
        const numerator = windowDigests.filter((d) => covered.has(nonEmpty(d.digestId))).length;
        set(
          m.id,
          ratioMetric(m, numerator, windowDigests.length, {
            missingReason: "no_window_digests",
            sourceCounts: { digests: windowDigests.length, covered: numerator, succeededJobs: covered.size },
          }),
        );
      }
    }
  }
  {
    const m = catalog.metricsById.memory_reuse_rate;
    if (m) {
      if (!memoryRetrievals) set(m.id, missingMetric(m, "memory_retrieval_log_unavailable"));
      else {
        const list = memoryRetrievals.filter((r) => within(r.createdAt, start, end));
        const reused = list.filter((r) => normalizeRefs(r.memoryRefs).length + normalizeRefs(r.knowledgeRefs).length > 0).length;
        set(
          m.id,
          ratioMetric(m, reused, list.length, {
            missingReason: "no_memory_retrievals",
            sourceCounts: { retrievals: list.length, withRefs: reused },
            partial: true,
            note: "以 collab_memory_retrievals 检索请求为分母（context pack 全量访问日志尚未接入）",
          }),
        );
      }
    }
  }
  {
    const m = catalog.metricsById.knowledge_citation_valid_rate;
    if (m) {
      if (!memoryRetrievals || !memoryEntries) set(m.id, missingMetric(m, "memory_retrieval_or_entries_unavailable"));
      else {
        const list = memoryRetrievals.filter((r) => within(r.createdAt, start, end));
        const refs = [];
        for (const r of list) {
          for (const ref of [...normalizeRefs(r.memoryRefs), ...normalizeRefs(r.knowledgeRefs)]) refs.push(ref);
        }
        const activeKeys = new Set(
          memoryEntries
            .filter((e) => e.status === "active")
            .map((e) => `${nonEmpty(e.tenantId)}|${nonEmpty(e.target)}|${nonEmpty(e.digestId)}`),
        );
        let valid = 0;
        for (const ref of refs) {
          const mm = /^(memory|knowledge):collab:([^:]+):(.+)$/.exec(ref);
          if (!mm) continue;
          if (activeKeys.has(`${mm[2]}|${mm[1]}|${mm[3]}`)) valid += 1;
        }
        set(
          m.id,
          ratioMetric(m, valid, refs.length, {
            missingReason: "no_citation_refs",
            sourceCounts: { refs: refs.length, valid, retrievals: list.length },
          }),
        );
      }
    }
  }
  {
    const m = catalog.metricsById.memory_writeback_failure_rate;
    if (m) {
      if (!memoryJobs) set(m.id, missingMetric(m, "memory_writeback_jobs_unavailable"));
      else {
        const jobs = memoryJobs.filter((j) => within(j.createdAt, start, end));
        const failed = jobs.filter((j) => j.status === "failed").length;
        set(
          m.id,
          ratioMetric(m, failed, jobs.length, {
            missingReason: "no_writeback_jobs",
            sourceCounts: { jobs: jobs.length, failed },
          }),
        );
      }
    }
  }

  // 3.3 Decisions & approval
  {
    const pendingAtEnd = attentionItems
      ? attentionItems.filter((it) => it.status === "pending" && atOrBefore(it.createdAt, end))
      : null;
    const decidedInWindow = attentionItems
      ? attentionItems.filter((it) => (it.status === "approved" || it.status === "rejected") && within(it.decisionAt, start, end))
      : null;

    {
      const m = catalog.metricsById.attention_queue_pending_count;
      if (m) {
        if (!pendingAtEnd) set(m.id, missingMetric(m, "attention_queue_unavailable"));
        else {
          set(
            m.id,
            rowValue(m, {
              value: pendingAtEnd.length,
              numerator: pendingAtEnd.length,
              denominator: null,
              sourceCounts: { pending: pendingAtEnd.length, items: attentionItems.length },
              dataQuality: { status: "ok" },
            }),
          );
        }
      }
    }
    {
      const m = catalog.metricsById.pending_decision_age_p95_hours;
      if (m) {
        if (!pendingAtEnd) set(m.id, missingMetric(m, "attention_queue_unavailable"));
        else {
          const ages = pendingAtEnd
            .map((it) => finiteNumber(it.createdAt))
            .filter((x) => x !== null)
            .map((created) => Math.max(0, (end - created) / 3_600_000));
          set(m.id, percentileMetric(m, ages, { missingReason: "no_pending_items", sourceCounts: { pending: ages.length } }));
        }
      }
    }
    {
      const m = catalog.metricsById.decision_latency_p95_hours;
      if (m) {
        if (!decidedInWindow) set(m.id, missingMetric(m, "attention_queue_unavailable"));
        else {
          const durations = decidedInWindow
            .map((it) => {
              const created = finiteNumber(it.createdAt);
              const decided = finiteNumber(it.decisionAt);
              return created !== null && decided !== null ? Math.max(0, (decided - created) / 3_600_000) : null;
            })
            .filter((x) => x !== null);
          set(m.id, percentileMetric(m, durations, { missingReason: "no_decided_items", sourceCounts: { decided: durations.length } }));
        }
      }
    }
    {
      const m = catalog.metricsById.overdue_decision_rate;
      if (m) {
        if (!pendingAtEnd) set(m.id, missingMetric(m, "attention_queue_unavailable"));
        else {
          const overdue = pendingAtEnd.filter((it) => {
            const deadline = finiteNumber(it.deadlineAt);
            return deadline !== null && deadline < end;
          }).length;
          set(
            m.id,
            ratioMetric(m, overdue, pendingAtEnd.length, {
              missingReason: "no_pending_items",
              sourceCounts: { pending: pendingAtEnd.length, overdue },
            }),
          );
        }
      }
    }
    {
      const m = catalog.metricsById.decision_closeout_rate;
      if (m) {
        if (!decidedInWindow || !events) set(m.id, missingMetric(m, "attention_or_narrative_events_unavailable"));
        else {
          const closedEvents = new Set();
          for (const ev of events) {
            const meta = parseJson(ev.meta, {}) ?? {};
            const action = nonEmpty(meta.action);
            const itemId = nonEmpty(meta.itemId);
            if (itemId && (action === "approve" || action === "reject") && ev.topicSyncedAt !== null && ev.topicSyncedAt !== undefined) {
              closedEvents.add(itemId);
            }
          }
          const closed = decidedInWindow.filter((it) => nonEmpty(it.agentMessageId) && closedEvents.has(nonEmpty(it.itemId))).length;
          set(
            m.id,
            ratioMetric(m, closed, decidedInWindow.length, {
              missingReason: "no_decided_items",
              sourceCounts: { decided: decidedInWindow.length, closed },
              partial: true,
              note: "闭环判定：agent_message_id 非空且存在 approve/reject 叙事事件且已同步智语话题",
            }),
          );
        }
      }
    }
  }

  // 3.4 Standards & governance
  {
    const m = catalog.metricsById.standards_catalog_coverage_rate;
    if (m) {
      if (!standards || !standardVersions) set(m.id, missingMetric(m, "standards_catalog_unavailable"));
      else {
        const versionsByStandard = new Map();
        for (const v of standardVersions) {
          const key = nonEmpty(v.standardId);
          if (!versionsByStandard.has(key)) versionsByStandard.set(key, []);
          versionsByStandard.get(key).push(v);
        }
        const covered = standards.filter((s) => {
          const owner = nonEmpty(s.owner);
          const active = nonEmpty(s.activeVersion);
          const applies = s.appliesTo;
          const hasApplies = Array.isArray(applies) ? applies.length > 0 : applies && typeof applies === "object" ? Object.keys(applies).length > 0 : nonEmpty(applies) !== "";
          return Boolean(owner) && Boolean(active) && hasApplies && findStandardVersion(versionsByStandard, s.id, active);
        }).length;
        set(
          m.id,
          ratioMetric(m, covered, standards.length, {
            missingReason: "no_standards",
            sourceCounts: { standards: standards.length, covered },
          }),
        );
      }
    }
    const scanSourcesAvailable =
      standards !== null && standardVersions !== null && (narratives !== null || events !== null || contextPackAccess !== null);
    const scannedRefs = scanSourcesAvailable
      ? scanStandardReferences({
          narratives: narratives ?? [],
          events: events ?? [],
          contextPackAccess: contextPackAccess ?? [],
          start,
          end,
        })
      : null;
    const scan = scannedRefs ? resolveStandardReferences(scannedRefs, { standards: standards ?? [], standardVersions: standardVersions ?? [] }) : null;
    const scanSourceCounts = scannedRefs
      ? {
          references: scan.total,
          resolved: scan.resolved,
          unresolved: scan.unresolved,
          drift: scan.drift,
          narrativeRefs: scannedRefs.filter((r) => r.sourceKey.startsWith("narr:")).length,
          eventRefs: scannedRefs.filter((r) => r.sourceKey.startsWith("ev:")).length,
          contextPackRefs: scannedRefs.filter((r) => r.sourceKey.startsWith("access:")).length,
        }
      : {};
    {
      const m = catalog.metricsById.standard_reference_resolution_rate;
      if (m) {
        if (!scan) set(m.id, missingMetric(m, "reference_scan_unavailable"));
        else {
          set(
            m.id,
            ratioMetric(m, scan.resolved, scan.total, {
              missingReason: "no_standard_references",
              sourceCounts: scanSourceCounts,
            }),
          );
        }
      }
    }
    {
      const m = catalog.metricsById.standard_drift_count;
      if (m) {
        if (!scan) set(m.id, missingMetric(m, "reference_scan_unavailable"));
        else {
          set(
            m.id,
            rowValue(m, {
              value: scan.drift,
              numerator: scan.drift,
              denominator: null,
              sourceCounts: { ...scanSourceCounts, driftSamples: scan.driftSamples },
              dataQuality: { status: "ok" },
            }),
          );
        }
      }
    }
    {
      const m = catalog.metricsById.standard_revision_lead_time_p95_hours;
      if (m) {
        if (!standardRevisions) set(m.id, missingMetric(m, "standards_revisions_unavailable"));
        else {
          const approved = standardRevisions.filter((r) => r.status === "approved" && within(r.decidedAt, start, end) && finiteNumber(r.submittedAt) !== null);
          const lead = approved
            .map((r) => Math.max(0, (r.decidedAt - r.submittedAt) / 3_600_000))
            .filter((x) => Number.isFinite(x));
          set(m.id, percentileMetric(m, lead, { missingReason: "no_approved_revisions", sourceCounts: { approved: approved.length } }));
        }
      }
    }
  }

  // 3.5 Self-iteration & delivery
  {
    const closedStatuses = new Set(["verified", "abandoned", "cancelled", "paused"]);
    const closedRounds = goalRounds ? goalRounds.filter((r) => closedStatuses.has(nonEmpty(r.status)) && within(r.finishedAt, start, end)) : null;
    {
      const m = catalog.metricsById.goal_round_verified_rate;
      if (m) {
        if (!closedRounds) set(m.id, missingMetric(m, "goal_rounds_unavailable"));
        else {
          const verified = closedRounds.filter((r) => r.status === "verified").length;
          set(
            m.id,
            ratioMetric(m, verified, closedRounds.length, {
              missingReason: "no_closed_goal_rounds",
              sourceCounts: { closedRounds: closedRounds.length, verified },
            }),
          );
        }
      }
    }
    {
      const m = catalog.metricsById.change_verified_rate;
      if (m) {
        if (!tideChanges) set(m.id, missingMetric(m, "tide_changes_unavailable"));
        else {
          const closedChanges = tideChanges.filter((c) => ["archived", "cancelled"].includes(nonEmpty(c.phase)) && within(c.dispositionAt ?? c.updatedAt, start, end));
          const verified = closedChanges.filter(
            (c) => c.phase === "archived" && (nonEmpty(c.disposition) === "archived" || nonEmpty(c.landedSha)) && nonEmpty(c.landedSha),
          ).length;
          set(
            m.id,
            ratioMetric(m, verified, closedChanges.length, {
              missingReason: "no_closed_changes",
              sourceCounts: { closedChanges: closedChanges.length, verified },
              partial: true,
              note: "以 tide.changes phase=archived 且 disposition/landed_sha 完整作为已留证据链的代理口径",
            }),
          );
        }
      }
    }
    {
      const m = catalog.metricsById.iteration_rework_rate;
      if (m) {
        if (!reviewRecords) set(m.id, missingMetric(m, "tide_review_records_unavailable"));
        else {
          const passAt = new Map();
          const blocks = new Map();
          for (const r of reviewRecords) {
            const changeId = nonEmpty(r.changeId);
            const at = finiteNumber(r.at);
            if (!changeId || at === null || !within(at, start, end)) continue;
            const verdict = nonEmpty(r.verdict);
            if (verdict === "pass") {
              const prev = passAt.get(changeId);
              if (prev === undefined || at < prev) passAt.set(changeId, at);
            } else if (verdict === "block") {
              if (!blocks.has(changeId)) blocks.set(changeId, []);
              blocks.get(changeId).push(at);
            }
          }
          const reworkAt = new Map();
          for (const ev of reworkEvents ?? []) {
            const changeId = nonEmpty(ev.changeId);
            const at = finiteNumber(ev.at);
            if (!changeId || at === null || !within(at, start, end)) continue;
            const prev = reworkAt.get(changeId);
            if (prev === undefined || at < prev) reworkAt.set(changeId, at);
          }
          let reworked = 0;
          let blockedAfterPass = 0;
          let reopenedAfterPass = 0;
          for (const [changeId, firstPassAt] of passAt.entries()) {
            const postBlock = (blocks.get(changeId) ?? []).some((at) => at > firstPassAt);
            const postReopen = reworkAt.has(changeId) && reworkAt.get(changeId) > firstPassAt;
            if (postBlock) blockedAfterPass += 1;
            if (postReopen) reopenedAfterPass += 1;
            if (postBlock || postReopen) reworked += 1;
          }
          set(
            m.id,
            ratioMetric(m, reworked, passAt.size, {
              missingReason: "no_verified_iterations",
              sourceCounts: {
                reviewRecords: reviewRecords.filter((r) => within(r.at, start, end)).length,
                passedChanges: passAt.size,
                blockedAfterPass,
                reopenedAfterPass,
                reworkedChanges: reworked,
                reworkEvents: reworkEvents ? reworkEvents.length : null,
              },
              partial: true,
              note: "以 tide.wave_reviews verdict=pass 的首次时间作为验证通过；此后同一 change 再出现 block 或 task.rework/task.wave_reopened/task.forced_redo 事件计入验证后退回/重开",
            }),
          );
        }
      }
    }
    {
      const m = catalog.metricsById.time_to_verified_p95_hours;
      if (m) {
        if (!goalRounds && !tideChanges) set(m.id, missingMetric(m, "verified_records_unavailable"));
        else {
          const durations = [];
          for (const r of goalRounds ?? []) {
            if (r.status === "verified" && within(r.finishedAt, start, end) && finiteNumber(r.createdAt) !== null) {
              durations.push(Math.max(0, (r.finishedAt - r.createdAt) / 3_600_000));
            }
          }
          for (const c of tideChanges ?? []) {
            if (c.phase === "archived" && nonEmpty(c.landedSha) && within(c.dispositionAt ?? c.updatedAt, start, end) && finiteNumber(c.createdAt) !== null) {
              durations.push(Math.max(0, ((c.dispositionAt ?? c.updatedAt) - c.createdAt) / 3_600_000));
            }
          }
          set(
            m.id,
            percentileMetric(m, durations, {
              missingReason: "no_verified_records",
              sourceCounts: { goalRounds: goalRounds?.length ?? 0, tideChanges: tideChanges?.length ?? 0 },
              partial: true,
              note: "优先取 verified goal round 与 archived+landed_sha tide change 的验证耗时",
            }),
          );
        }
      }
    }
    {
      const m = catalog.metricsById.human_intervention_rate;
      if (m) {
        if (!closedRounds) set(m.id, missingMetric(m, "goal_rounds_unavailable"));
        else {
          const taskById = new Map((workTasks ?? []).map((t) => [nonEmpty(t.id ?? t.taskId), t]));
          const human = closedRounds.filter((r) => {
            if (nonEmpty(r.pauseReason)) return true;
            if (r.status === "paused") return true;
            const taskId = nonEmpty(r.execution?.workTaskId);
            const task = taskId ? taskById.get(taskId) : null;
            return task ? ["predicate_failed", "not_executed"].includes(nonEmpty(task.state)) : false;
          }).length;
          set(
            m.id,
            ratioMetric(m, human, closedRounds.length, {
              missingReason: "no_closed_goal_rounds",
              sourceCounts: { closedRounds: closedRounds.length, human, workTasks: workTasks?.length ?? 0 },
              partial: true,
              note: "人工介入=round 有 pauseReason/status=paused 或关联 Facet work task 为 predicate_failed/not_executed",
            }),
          );
        }
      }
    }
    {
      const m = catalog.metricsById.cost_per_verified_change_tokens;
      if (m) {
        if (!tokenLedger) set(m.id, missingMetric(m, "token_ledger_unavailable"));
        else {
          const entries = tokenLedger.filter((e) => within(e.recordedAt, start, end) && finiteNumber(e.tokens) !== null && finiteNumber(e.tokens) >= 0);
          const verifiedIds = new Set();
          for (const c of tideChanges ?? []) {
            const changeId = nonEmpty(c.changeId);
            const landed = nonEmpty(c.landedSha);
            const archivedWithEvidence = nonEmpty(c.phase) === "archived" && (nonEmpty(c.disposition) === "archived" || Boolean(landed)) && Boolean(landed);
            if (changeId && archivedWithEvidence && within(c.dispositionAt ?? c.updatedAt, start, end)) verifiedIds.add(changeId);
          }
          for (const r of reviewRecords ?? []) {
            const changeId = nonEmpty(r.changeId);
            if (changeId && nonEmpty(r.verdict) === "pass" && within(r.at, start, end)) verifiedIds.add(changeId);
          }
          const coveredEntries = entries.filter((e) => verifiedIds.has(nonEmpty(e.changeId)));
          const coveredChanges = new Set(coveredEntries.map((e) => nonEmpty(e.changeId)));
          const uncoveredEntries = entries.length - coveredEntries.length;
          const totalTokens = coveredEntries.reduce((sum, e) => sum + Number(e.tokens), 0);
          if (!entries.length) {
            set(m.id, missingMetric(m, "no_token_ledger_entries", { sourceCounts: { entries: 0, verifiedChanges: verifiedIds.size } }));
          } else if (!verifiedIds.size) {
            set(m.id, missingMetric(m, "no_verified_changes_for_cost", { sourceCounts: { entries: entries.length, verifiedChanges: 0 } }));
          } else if (!coveredEntries.length) {
            set(
              m.id,
              missingMetric(m, "no_token_entries_for_verified_changes", {
                sourceCounts: { entries: entries.length, verifiedChanges: verifiedIds.size, coveredVerifiedChanges: 0 },
              }),
            );
          } else {
            set(
              m.id,
              ratioMetric(m, totalTokens, verifiedIds.size, {
                missingReason: "no_token_entries_for_verified_changes",
                sourceCounts: {
                  entries: entries.length,
                  coveredEntries: coveredEntries.length,
                  uncoveredEntries,
                  verifiedChanges: verifiedIds.size,
                  coveredVerifiedChanges: coveredChanges.size,
                  totalTokens,
                },
                partial: coveredChanges.size < verifiedIds.size,
                note: "分子仅汇总归属到窗口内已验证 change（archived+landed_sha 或 review pass）的 token 账本条目；账本未覆盖全部已验证 change 时暴露 coveredVerifiedChanges 与 uncoveredEntries",
              }),
            );
          }
        }
      }
    }
    {
      const m = catalog.metricsById.iteration_regression_rate;
      if (m) {
        if (!comparisons) set(m.id, missingMetric(m, "metric_comparisons_unavailable"));
        else {
          const list = comparisons.filter((c) => within(c.updatedAt ?? c.createdAt, start, end));
          const regressed = list.filter((c) => Boolean(c.hasRegression)).length;
          set(
            m.id,
            ratioMetric(m, regressed, list.length, {
              missingReason: "no_metric_comparisons",
              sourceCounts: { comparisons: list.length, regressed },
            }),
          );
        }
      }
    }
  }

  // 3.6 Experience & noise
  {
    const m = catalog.metricsById.unread_age_p95_hours;
    if (m) {
      if (!reads || !events) set(m.id, missingMetric(m, "work_narrative_reads_or_events_unavailable"));
      else {
        const byNarrative = new Map();
        for (const ev of events) {
          const id = nonEmpty(ev.narrativeId);
          if (!id) continue;
          if (!byNarrative.has(id)) byNarrative.set(id, []);
          byNarrative.get(id).push(ev);
        }
        const pairs = [];
        const explicitNarratives = new Set();
        for (const rd of reads) {
          const narrativeId = nonEmpty(rd.narrativeId);
          if (!narrativeId) continue;
          explicitNarratives.add(narrativeId);
          pairs.push({
            reader: nonEmpty(rd.reader) || "anonymous",
            narrativeId,
            lastSeq: finiteNumber(rd.lastSeq) ?? 0,
            implicit: false,
          });
        }
        const activeNarratives = (narratives ?? []).filter((n) => ["active", "blocked"].includes(nonEmpty(n.status)) && atOrBefore(n.createdAt, end));
        let implicitReaders = 0;
        for (const n of activeNarratives) {
          const narrativeId = nonEmpty(n.narrativeId);
          if (!narrativeId || explicitNarratives.has(narrativeId)) continue;
          pairs.push({ reader: "owner@local", narrativeId, lastSeq: 0, implicit: true });
          implicitReaders += 1;
        }
        const ages = [];
        for (const rd of pairs) {
          const list = (byNarrative.get(rd.narrativeId) ?? []).filter(
            (ev) => (finiteNumber(ev.seq) ?? 0) > rd.lastSeq && atOrBefore(ev.occurredAt, end),
          );
          if (!list.length) continue;
          const oldest = Math.min(...list.map((ev) => finiteNumber(ev.occurredAt)).filter((x) => x !== null));
          ages.push(Math.max(0, (end - oldest) / 3_600_000));
        }
        const note =
          implicitReaders > 0
            ? "无显式 work_narrative_reads 游标的活跃(active|blocked)叙事按默认读者 owner@local lastSeq=0 作为隐式未读游标，不伪造已读"
            : "按显式 work_narrative_reads 游标计算最旧未读事件年龄";
        set(
          m.id,
          percentileMetric(m, ages, {
            missingReason: "no_unread_events",
            sourceCounts: { reads: reads.length, activeNarratives: activeNarratives.length, implicitReaders, unreadReaders: ages.length },
            partial: implicitReaders > 0,
            note,
          }),
        );
      }
    }
  }
  {
    const deliveredReceipts = (notificationReceipts ?? []).filter(
      (r) => within(r.createdAt, start, end) && finiteNumber(r.deliveredAt) !== null && ["delivered", "acked"].includes(nonEmpty(r.status)),
    );
    const acked = deliveredReceipts.filter((r) => finiteNumber(r.ackedAt) !== null);
    const scheduled = (notificationReceipts ?? []).filter((r) => within(r.createdAt, start, end) && nonEmpty(r.status) === "scheduled");
    const pendingAdapter = (notificationReceipts ?? []).filter((r) => within(r.createdAt, start, end) && nonEmpty(r.status) === "pending_adapter");
    const channelCounts = {};
    for (const r of deliveredReceipts) {
      const ch = nonEmpty(r.channel) || "unknown";
      channelCounts[ch] = (channelCounts[ch] ?? 0) + 1;
    }
    const m = catalog.metricsById.notification_ack_rate;
    if (m) {
      if (!notificationReceipts) set(m.id, missingMetric(m, "notification_receipts_unavailable"));
      else {
        set(
          m.id,
          ratioMetric(m, acked.length, deliveredReceipts.length, {
            missingReason: "no_delivered_notifications",
            sourceCounts: {
              receipts: (notificationReceipts ?? []).filter((r) => within(r.createdAt, start, end)).length,
              delivered: deliveredReceipts.length,
              acked: acked.length,
              scheduled: scheduled.length,
              pendingAdapter: pendingAdapter.length,
              channels: channelCounts,
            },
            partial: true,
            note: "分母为窗口内实际送达(delivered/acked)的通知回执；当前仅 in_app 通道真实送达，zhiyu_topic/agent_message 计入 pending_adapter 不进入分母",
          }),
        );
      }
    }
    const latencyMetric = catalog.metricsById.notification_ack_latency_p50_minutes;
    if (latencyMetric) {
      if (!notificationReceipts) set(latencyMetric.id, missingMetric(latencyMetric, "notification_receipts_unavailable"));
      else {
        const latencies = acked
          .filter((r) => finiteNumber(r.deliveredAt) !== null)
          .map((r) => Math.max(0, (Number(r.ackedAt) - Number(r.deliveredAt)) / 60_000))
          .filter((x) => Number.isFinite(x));
        const note = "仅统计已送达且已确认的 in_app 回执；p50(ackedAt - deliveredAt)";
        const sourceCounts = { delivered: deliveredReceipts.length, acked: acked.length, latencies: latencies.length, ...(latencies.length ? { samples: latencies.length } : {}) };
        set(
          latencyMetric.id,
          latencies.length
            ? rowValue(latencyMetric, {
                value: percentile(latencies, 50),
                numerator: null,
                denominator: latencies.length,
                sourceCounts,
                dataQuality: { status: "partial", reason: "proxy_source", note },
              })
            : rowValue(latencyMetric, {
                value: null,
                numerator: null,
                denominator: 0,
                sourceCounts,
                dataQuality: { status: "missing", reason: "no_acked_notifications", note },
              }),
        );
      }
    }
    const noiseMetric = catalog.metricsById.noise_ratio;
    if (noiseMetric) {
      if (!notificationReceipts) set(noiseMetric.id, missingMetric(noiseMetric, "notification_receipts_unavailable"));
      else {
        const noiseFlagged = deliveredReceipts.filter((r) => Boolean(r.noiseFlag));
        const feedbackNoisy = deliveredReceipts.filter((r) => nonEmpty(r.feedback) === "noisy");
        const feedbackMuted = deliveredReceipts.filter((r) => nonEmpty(r.feedback) === "muted");
        const feedbackUseful = deliveredReceipts.filter((r) => nonEmpty(r.feedback) === "useful");
        const noisy = deliveredReceipts.filter(
          (r) => Boolean(r.noiseFlag) || ["noisy", "muted"].includes(nonEmpty(r.feedback)),
        );
        set(
          noiseMetric.id,
          ratioMetric(noiseMetric, noisy.length, deliveredReceipts.length, {
            missingReason: "no_delivered_notifications",
            sourceCounts: {
              delivered: deliveredReceipts.length,
              noisy: noisy.length,
              noiseFlagged: noiseFlagged.length,
              feedbackNoisy: feedbackNoisy.length,
              feedbackMuted: feedbackMuted.length,
              feedbackUseful: feedbackUseful.length,
            },
            partial: true,
            note: "噪音=已送达推送中被标记 noisy/muted、或强制绕过 profile 节奏/静默时段(noise_flag)的回执",
          }),
        );
      }
    }
  }
  {
    const m = catalog.metricsById.profile_adoption_rate;
    if (m) {
      if (!memoryRetrievals) set(m.id, missingMetric(m, "profile_access_log_unavailable"));
      else {
        const list = memoryRetrievals.filter((r) => within(r.createdAt, start, end));
        const explicit = list.filter((r) => nonEmpty(r.profileId) && nonEmpty(r.profileId) !== "system-default").length;
        set(
          m.id,
          ratioMetric(m, explicit, list.length, {
            missingReason: "no_profile_access_samples",
            sourceCounts: { retrievals: list.length, explicitProfile: explicit },
            partial: true,
            note: "以 collab_memory_retrievals.profile_id 非 system-default 作为活跃视图/会话访问代理",
          }),
        );
      }
    }
  }

  // 3.7 Guardrails
  {
    const m = catalog.metricsById.cross_tenant_leak_incidents;
    if (m) {
      if (!tenantAudits) set(m.id, missingMetric(m, "tenant_isolation_audits_unavailable"));
      else {
        const audits = tenantAudits.filter((a) => within(a.ranAt ?? a.createdAt, start, end) && finiteNumber(a.leaks) !== null);
        if (!audits.length) set(m.id, missingMetric(m, "no_tenant_isolation_audits"));
        else {
          const leaks = audits.reduce((sum, a) => sum + Math.max(0, Number(a.leaks) || 0), 0);
          const probes = audits.reduce((sum, a) => sum + Math.max(0, Number(a.probes) || 0), 0);
          const latestAuditAt = Math.max(...audits.map((a) => finiteNumber(a.ranAt ?? a.createdAt) ?? 0));
          set(
            m.id,
            rowValue(m, {
              value: leaks,
              numerator: leaks,
              denominator: null,
              sourceCounts: { audits: audits.length, probes, leaks, latestAuditAt },
              dataQuality: {
                status: "ok",
                note: "由真实执行的跨租户隔离审计账本 collab_tenant_isolation_audits 汇总；每次审计在事务内写入两租户探针行验证记忆/检索/token 账本租户隔离后回滚",
              },
            }),
          );
        }
      }
    }
  }
  {
    const m = catalog.metricsById.unapproved_standard_effective_count;
    if (m) {
      if (!standards || !standardVersions || standards.length === 0) set(m.id, missingMetric(m, "no_standards"));
      else {
        const versionsByStandard = new Map();
        for (const v of standardVersions) {
          const key = nonEmpty(v.standardId);
          if (!versionsByStandard.has(key)) versionsByStandard.set(key, []);
          versionsByStandard.get(key).push(v);
        }
        let bad = 0;
        for (const s of standards) {
          const active = nonEmpty(s.activeVersion);
          if (!active) continue;
          const v = findStandardVersion(versionsByStandard, s.id, active);
          if (!v || nonEmpty(v.status) !== "effective") bad += 1;
        }
        set(
          m.id,
          rowValue(m, {
            value: bad,
            numerator: bad,
            denominator: null,
            sourceCounts: { standards: standards.length, unapprovedEffective: bad },
            dataQuality: { status: "ok" },
          }),
        );
      }
    }
  }
  {
    const m = catalog.metricsById.projection_error_budget_minutes;
    if (m) {
      if (!projectionRuns) set(m.id, missingMetric(m, "projection_runs_unavailable"));
      else {
        const runs = projectionRuns.filter((r) => within(r.startedAt ?? r.finishedAt, start, end));
        if (!runs.length) set(m.id, missingMetric(m, "no_projection_runs"));
        else {
          const failed = runs.filter((r) => ["partial", "error"].includes(nonEmpty(r.status)));
          const minutes = failed.reduce((sum, r) => {
            const dur = finiteNumber(r.durationMs) ?? (finiteNumber(r.finishedAt) !== null && finiteNumber(r.startedAt) !== null ? r.finishedAt - r.startedAt : 0);
            return sum + Math.max(0, dur) / 60_000;
          }, 0);
          set(
            m.id,
            rowValue(m, {
              value: minutes,
              numerator: minutes,
              denominator: null,
              sourceCounts: { runs: runs.length, failedRuns: failed.length, errorBudgetMinutes: minutes },
              dataQuality: { status: "partial", reason: "run_duration_proxy", note: "按窗口内 partial/error projection_run 的 duration_ms 累计估算" },
            }),
          );
        }
      }
    }
  }

  // Emit in catalog order; preserve future/unknown catalog ids as explicit nulls.
  for (const metric of catalog.metrics) {
    if (metric.id === "metric_snapshot_completeness") continue;
    if (computed.has(metric.id)) rows.push(computed.get(metric.id));
    else {
      rows.push(missingMetric(metric, "unimplemented_metric", { sourceCounts: { catalogStatus: metric.status } }));
    }
  }
  // Completeness guardrail: every required dim present & every catalog metric
  // present (completeness itself included as 1 when all other checks pass).
  {
    const m = catalog.metricsById.metric_snapshot_completeness;
    if (m) {
      const missingIds = catalog.metrics.filter((x) => x.id !== m.id && !computed.has(x.id)).map((x) => x.id);
      const required = catalog.requiredDimensions;
      const missingDims = required.filter((k) => dims?.[k] === null || dims?.[k] === undefined || String(dims[k]).trim() === "");
      const total = catalog.metrics.length;
      const complete = missingIds.length === 0 && missingDims.length === 0;
      const row = rowValue(m, {
        value: complete ? 1 : 0,
        numerator: complete ? 1 : 0,
        denominator: 1,
        sourceCounts: { totalMetrics: total, presentMetrics: total - missingIds.length, missingIds, missingDims },
        dataQuality: { status: "ok" },
      });
      rows.push(row);
    }
  }
  return rows;
}

export function validateSnapshotCompleteness(snapshot, catalog = null) {
  const metrics = Array.isArray(snapshot?.metrics) ? snapshot.metrics : [];
  const ids = new Set(metrics.map((m) => nonEmpty(m.id)));
  const requiredDims = catalog?.requiredDimensions ?? Object.keys(snapshot?.dimensions ?? {});
  const dims = snapshot?.dimensions ?? {};
  const missingDims = requiredDims.filter((k) => dims[k] === null || dims[k] === undefined || String(dims[k]).trim() === "");
  const catalogIds = catalog?.metrics?.map((m) => m.id) ?? [];
  const missingMetricIds = catalogIds.filter((id) => !ids.has(id));
  const invalidMetricIds = metrics
    .filter((m) => m.value !== null && m.value !== undefined && !Number.isFinite(Number(m.value)))
    .map((m) => m.id);
  const complete = missingDims.length === 0 && missingMetricIds.length === 0 && invalidMetricIds.length === 0;
  return { complete, missingDims, missingMetricIds, invalidMetricIds, metricCount: metrics.length };
}

/** Build the full snapshot object (including dimensions, cohortKey, summary). */
export function buildMetricSnapshot({ catalog, dims, data = {}, freshnessSloSeconds = DEFAULT_FRESHNESS_SLO_SECONDS, now = Date.now(), windowLabel = null } = {}) {
  const cohortKey = computeCohortKey(dims, catalog);
  const metrics = computeMetricRows({ catalog, dims, data, freshnessSloSeconds, now });
  const snapshot = {
    schema: COLLAB_METRIC_SNAPSHOT_SCHEMA,
    metricSchemaVersion: catalog.metricSchemaVersion,
    catalogVersion: catalog.version,
    definitionVersion: definitionVersionFor(catalog),
    cohortKey,
    dimensions: dims,
    window: {
      label: windowLabel ?? canonicalizeWindowSize(dims.windowEnd - dims.windowStart),
      start: dims.windowStart,
      end: dims.windowEnd,
      sizeMs: dims.windowEnd - dims.windowStart,
      size: canonicalizeWindowSize(dims.windowEnd - dims.windowStart),
    },
    metrics,
    computedAt: now,
  };
  const check = validateSnapshotCompleteness(snapshot, catalog);
  snapshot.complete = check.complete;
  snapshot.summary = summarizeMetrics(metrics, catalog);
  return snapshot;
}

export function summarizeMetrics(metrics, catalog) {
  const missing = metrics.filter((m) => m.value === null).length;
  const present = metrics.length - missing;
  const guardrailBreaches = [];
  for (const m of metrics) {
    if (!m.guardrail || m.value === null) continue;
    const threshold = m.threshold ?? null;
    if (!threshold || typeof threshold !== "object") continue;
    if (threshold.op === "eq" && Number.isFinite(Number(threshold.value))) {
      const target = Number(threshold.value);
      const breached = m.direction === "higher_is_better" ? m.value < target : m.value !== target;
      if (breached) guardrailBreaches.push({ id: m.id, value: m.value, op: threshold.op, threshold: target, rule: "guardrail_breach" });
    }
  }
  return {
    total: metrics.length,
    present,
    missing,
    guardrailBreaches,
    hasGuardrailBreach: guardrailBreaches.length > 0,
    metricSchemaVersion: catalog.metricSchemaVersion,
    catalogVersion: catalog.version,
  };
}

export function thresholdBreached(metric, value) {
  const threshold = metric?.threshold;
  if (!threshold || typeof threshold !== "object" || value === null || value === undefined) return false;
  if (threshold.op === "configured_by_profile") return false;
  const target = finiteNumber(threshold.value);
  if (target === null) return false;
  if (threshold.op === "eq") {
    return metric.direction === "higher_is_better" ? value < target : value !== target;
  }
  if (threshold.op === "gt") return value > target;
  if (threshold.op === "gte") return value >= target;
  if (threshold.op === "lt") return value < target;
  if (threshold.op === "lte") return value <= target;
  return false;
}

function metricSampleSize(row) {
  const sc = row?.sourceCounts ?? {};
  const candidates = [
    sc.samples,
    sc.events,
    sc.active,
    sc.digests,
    sc.retrievals,
    sc.refs,
    sc.jobs,
    sc.pending,
    sc.decided,
    sc.standards,
    sc.closedRounds,
    sc.closedChanges,
    sc.comparisons,
    sc.reads,
    sc.runs,
    row?.denominatorValue,
    row?.denominator,
    sc.autoRuns,
    sc.covered,
  ];
  for (const c of candidates) {
    const n = finiteNumber(c);
    if (n !== null) return n;
  }
  return null;
}

/**
 * Apply documented regression rules to one metric pair. Small samples (<minSamples
 * or denominator 0) never receive a regression verdict.
 */
export function evaluateMetricRegression(metric, leftRow, rightRow, { minSamples = DEFAULT_MIN_SAMPLES, freshnessSloSeconds = DEFAULT_FRESHNESS_SLO_SECONDS } = {}) {
  const left = finiteNumber(leftRow?.value);
  const right = finiteNumber(rightRow?.value);
  const delta = left !== null && right !== null ? right - left : null;
  const sampleLeft = metricSampleSize(leftRow);
  const sampleRight = metricSampleSize(rightRow);
  const sampleSize = Math.max(sampleLeft ?? 0, sampleRight ?? 0);
  const smallSample = sampleSize < minSamples || (finiteNumber(leftRow?.denominatorValue) === 0 && finiteNumber(rightRow?.denominatorValue) === 0);
  const rules = [];
  // Guardrail thresholds are absolute policy limits (e.g. must-be-zero counts),
  // so a breach blocks release/iteration regardless of sample size.
  if (metric.guardrail && (thresholdBreached(metric, left) || thresholdBreached(metric, right))) {
    rules.push("guardrail_breach");
  }
  if (!smallSample) {
    if (
      metric.id === "north_star_continuation_success_rate" &&
      left !== null &&
      right !== null &&
      right - left <= -0.05 &&
      sampleRight >= minSamples
    ) {
      rules.push("north_star_drop");
    }
    if (
      metric.id === "narrative_projection_lag_p95_seconds" &&
      right !== null &&
      right > Math.max(1, Number(freshnessSloSeconds) || DEFAULT_FRESHNESS_SLO_SECONDS) * 2
    ) {
      rules.push("freshness_or_decision_degradation");
    }
    if (metric.id === "stale_narrative_ratio" && right !== null && right > 0.05) {
      rules.push("freshness_or_decision_degradation");
    }
    if (metric.id === "overdue_decision_rate" && right !== null && right > 0.1) {
      rules.push("freshness_or_decision_degradation");
    }
  }
  const uniqueRules = Array.from(new Set(rules));
  const regressed = uniqueRules.length > 0 && (!smallSample || uniqueRules.includes("guardrail_breach"));
  return {
    delta,
    deltaPct: delta !== null && left !== null && left !== 0 ? delta / Math.abs(left) : null,
    sampleLeft,
    sampleRight,
    sampleSize,
    smallSample,
    regressionRules: uniqueRules,
    regressed,
    verdict: regressed ? "regression" : smallSample ? "no_verdict_small_sample" : "ok",
  };
}

/** Compare two snapshot objects (left baseline vs right candidate). */
export function compareMetricSnapshots({
  left,
  right,
  catalog,
  mode = "generation",
  minSamples = DEFAULT_MIN_SAMPLES,
  freshnessSloSeconds = DEFAULT_FRESHNESS_SLO_SECONDS,
  allowSchemaMismatch = false,
} = {}) {
  if (!left || !right) throw new CollabMetricsError("COLLAB_METRICS_INVALID", "compare 需要 left 与 right 快照");
  if (left.tenantId && right.tenantId && left.tenantId !== right.tenantId) {
    throw new CollabMetricsError("COLLAB_METRICS_CROSS_TENANT", `跨租户快照不可直接对比：left=${left.tenantId} right=${right.tenantId}`);
  }
  const leftSchema = finiteNumber(left.dimensions?.metricSchemaVersion ?? left.metricSchemaVersion);
  const rightSchema = finiteNumber(right.dimensions?.metricSchemaVersion ?? right.metricSchemaVersion);
  const schemaMismatch = leftSchema !== null && rightSchema !== null && leftSchema !== rightSchema;
  if (schemaMismatch && !allowSchemaMismatch) {
    throw new CollabMetricsError(
      "COLLAB_METRICS_SCHEMA_MISMATCH",
      `跨口径对比默认拒绝：left metricSchemaVersion=${leftSchema} right=${rightSchema}（显式 allowSchemaMismatch=true 才返回并标注口径不同）`,
    );
  }
  const leftDims = left.dimensions ?? {};
  const rightDims = right.dimensions ?? {};
  if (mode === "generation") {
    if (leftDims.tenantId !== rightDims.tenantId) {
      throw new CollabMetricsError("COLLAB_METRICS_CROSS_TENANT", "generation 对比必须同租户");
    }
    if (leftDims.profileId !== rightDims.profileId || leftDims.profileVersion !== rightDims.profileVersion) {
      throw new CollabMetricsError("COLLAB_METRICS_INVALID", "generation 对比必须同 profileId/profileVersion");
    }
  } else if (mode === "profile") {
    if (leftDims.tenantId !== rightDims.tenantId) {
      throw new CollabMetricsError("COLLAB_METRICS_CROSS_TENANT", "profile 对比必须同租户");
    }
    if (leftDims.generation !== rightDims.generation) {
      throw new CollabMetricsError("COLLAB_METRICS_INVALID", "profile 对比必须同 generation");
    }
  } else {
    throw new CollabMetricsError("COLLAB_METRICS_INVALID", `不支持的对比模式：${mode}`);
  }
  const leftWindowSize = finiteNumber(leftDims.windowEnd) !== null && finiteNumber(leftDims.windowStart) !== null ? leftDims.windowEnd - leftDims.windowStart : null;
  const rightWindowSize = finiteNumber(rightDims.windowEnd) !== null && finiteNumber(rightDims.windowStart) !== null ? rightDims.windowEnd - rightDims.windowStart : null;
  if (leftWindowSize !== null && rightWindowSize !== null && leftWindowSize !== rightWindowSize) {
    throw new CollabMetricsError("COLLAB_METRICS_INVALID", `对比双方窗口大小必须一致：left=${leftWindowSize}ms right=${rightWindowSize}ms`);
  }
  const leftById = new Map((left.metrics ?? []).map((m) => [m.id, m]));
  const rightById = new Map((right.metrics ?? []).map((m) => [m.id, m]));
  const ids = [];
  for (const metric of catalog.metrics) ids.push(metric.id);
  for (const m of [...(left.metrics ?? []), ...(right.metrics ?? [])]) {
    if (!ids.includes(m.id)) ids.push(m.id);
  }
  const metrics = [];
  let regressedCount = 0;
  let improvedCount = 0;
  let unchangedCount = 0;
  let noVerdictCount = 0;
  const triggeredRules = new Set();
  for (const id of ids) {
    const metric = catalog.metricsById[id] ?? {
      id,
      family: "unknown",
      title: id,
      kind: "unknown",
      unit: "",
      direction: "higher_is_better",
      definition: "",
      window: "",
      dataSources: [],
      guardrail: false,
      threshold: null,
    };
    const l = leftById.get(id) ?? null;
    const r = rightById.get(id) ?? null;
    const lv = finiteNumber(l?.value);
    const rv = finiteNumber(r?.value);
    const evaluation = evaluateMetricRegression(metric, l, r, { minSamples, freshnessSloSeconds });
    let trend = "missing";
    if (lv !== null && rv !== null) {
      if (rv === lv) trend = "flat";
      else if (metric.direction === "lower_is_better") trend = rv < lv ? "improved" : "worsened";
      else trend = rv > lv ? "improved" : "worsened";
    }
    if (evaluation.regressed) {
      regressedCount += 1;
      for (const rule of evaluation.regressionRules) triggeredRules.add(rule);
    } else if (evaluation.verdict === "no_verdict_small_sample") noVerdictCount += 1;
    else if (trend === "improved") improvedCount += 1;
    else if (trend === "flat") unchangedCount += 1;
    metrics.push({
      id: metric.id,
      family: metric.family,
      title: metric.title,
      kind: metric.kind,
      unit: metric.unit,
      direction: metric.direction,
      guardrail: Boolean(metric.guardrail),
      definitionVersion: r?.definitionVersion ?? l?.definitionVersion ?? definitionVersionFor(catalog),
      left: lv,
      right: rv,
      leftRow: l,
      rightRow: r,
      delta: evaluation.delta,
      deltaPct: evaluation.deltaPct,
      trend,
      sampleLeft: evaluation.sampleLeft,
      sampleRight: evaluation.sampleRight,
      sampleSize: evaluation.sampleSize,
      smallSample: evaluation.smallSample,
      regressionRules: evaluation.regressionRules,
      regressed: evaluation.regressed,
      verdict: evaluation.verdict,
    });
  }
  const hasRegression = regressedCount > 0;
  const summary = {
    total: metrics.length,
    regressed: regressedCount,
    improved: improvedCount,
    unchanged: unchangedCount,
    noVerdict: noVerdictCount,
    hasRegression,
    regressionRules: Array.from(triggeredRules),
    verdict: hasRegression ? "regression" : "ok",
  };
  const comparison = {
    schema: COLLAB_METRIC_COMPARISON_SCHEMA,
    mode,
    metricSchemaVersion: catalog.metricSchemaVersion,
    catalogVersion: catalog.version,
    definitionVersion: definitionVersionFor(catalog),
    schemaMismatch,
    schemaMismatchNote: schemaMismatch ? "口径不同：左右快照 metricSchemaVersion 不一致，delta 仅供参考" : null,
    left: {
      cohortKey: left.cohortKey,
      dimensions: leftDims,
      window: left.window,
      computedAt: left.computedAt,
      label: cohortLabel(left),
    },
    right: {
      cohortKey: right.cohortKey,
      dimensions: rightDims,
      window: right.window,
      computedAt: right.computedAt,
      label: cohortLabel(right),
    },
    metrics,
    summary,
    minSamples,
    freshnessSloSeconds,
  };
  return comparison;
}

export function cohortLabel(snapshot) {
  const d = snapshot?.dimensions ?? {};
  return `${d.tenantId ?? "default"} · ${d.generation ?? "g?"} · ${d.profileId ?? "system-default"}@${d.profileVersion ?? "v1"} · ${d.harness ?? "all"}/${d.role ?? "all"} · ${canonicalizeWindowSize((d.windowEnd ?? 0) - (d.windowStart ?? 0))}`;
}

/** Normalize a snapshot object loaded from DB rows. */
export function snapshotFromRows(rows, catalog = null) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return null;
  const first = list[0];
  const dimensions = {
    metricSchemaVersion: finiteNumber(first.metricSchemaVersion),
    generation: first.generation,
    blueprintVersion: first.blueprintVersion,
    gitSha: first.gitSha,
    profileId: first.profileId,
    profileVersion: first.profileVersion,
    tenantId: first.tenantId,
    harness: first.harness,
    role: first.role,
    windowStart: finiteNumber(first.windowStart),
    windowEnd: finiteNumber(first.windowEnd),
  };
  const metrics = list
    .slice()
    .sort((a, b) => String(a.metricId).localeCompare(String(b.metricId)))
    .map((r) => {
      const meta = parseJson(r.metricMeta, {}) ?? {};
      return {
        id: r.metricId,
        family: meta.family ?? r.family ?? "unknown",
        title: meta.title ?? r.title ?? r.metricId,
        kind: meta.kind ?? r.kind ?? "unknown",
        unit: meta.unit ?? r.unit ?? "",
        direction: meta.direction ?? r.direction ?? "higher_is_better",
        definition: meta.definition ?? r.definition ?? "",
        numerator: meta.numerator ?? r.numeratorLabel ?? null,
        denominator: meta.denominator ?? r.denominatorLabel ?? null,
        formula: meta.formula ?? r.formula ?? null,
        window: meta.window ?? r.windowLabel ?? "",
        dataSources: meta.dataSources ?? asArray(r.dataSources),
        status: meta.status ?? r.status ?? "available",
        guardrail: meta.guardrail ?? Boolean(r.guardrail),
        threshold: meta.threshold ?? parseJson(r.threshold, null),
        note: meta.note ?? r.note ?? null,
        value: finiteNumber(r.value),
        numeratorValue: finiteNumber(r.numerator),
        denominatorValue: finiteNumber(r.denominator),
        definitionVersion: r.definitionVersion,
        sourceCounts: parseJson(r.sourceCounts, {}) ?? {},
        dataQuality: parseJson(r.dataQuality, { status: "ok" }) ?? { status: "ok" },
      };
    });
  if (catalog) {
    const order = new Map(catalog.metrics.map((m, i) => [m.id, i]));
    metrics.sort((a, b) => (order.get(a.id) ?? 9999) - (order.get(b.id) ?? 9999));
  }
  const sizeMs = (dimensions.windowEnd ?? 0) - (dimensions.windowStart ?? 0);
  return {
    schema: COLLAB_METRIC_SNAPSHOT_SCHEMA,
    metricSchemaVersion: dimensions.metricSchemaVersion,
    catalogVersion: finiteNumber(first.catalogVersion),
    definitionVersion: first.definitionVersion,
    cohortKey: first.cohortKey,
    dimensions,
    window: {
      label: first.windowSize ?? canonicalizeWindowSize(sizeMs),
      start: dimensions.windowStart,
      end: dimensions.windowEnd,
      sizeMs,
      size: canonicalizeWindowSize(sizeMs),
    },
    metrics,
    computedAt: finiteNumber(first.computedAt),
    summary: catalog ? summarizeMetrics(metrics, catalog) : null,
  };
}
export const COLLAB_METRIC_TREND_SCHEMA = "collab-metric-trend/1";

/**
 * Build `buckets` contiguous, fixed-size, epoch-aligned windows ending at the
 * latest full boundary before `now`. Fixed alignment makes repeated trend
 * checks within the same bucket idempotent and comparable across callers.
 */
export function buildTrendWindowSpecs({ window: win = "24h", buckets = 3, now = Date.now() } = {}) {
  const n = Number(buckets);
  if (!Number.isInteger(n) || n < 2 || n > 12) {
    throw new CollabMetricsError("COLLAB_METRICS_INVALID", `trend buckets 必须是 2..12 的整数：${buckets}`);
  }
  const base = resolveWindowSpec({ window: win, now, defaultWindow: "24h" });
  const sizeMs = base.sizeMs;
  const alignedEnd = Math.floor(now / sizeMs) * sizeMs;
  const firstStart = alignedEnd - sizeMs * n;
  return Array.from({ length: n }, (_, index) => ({
    index,
    label: base.label,
    start: firstStart + index * sizeMs,
    end: firstStart + (index + 1) * sizeMs,
    sizeMs,
  }));
}

/**
 * Evaluate a chronological snapshot sequence window-by-window.
 *
 * Guardrail / freshness / other non-north-star regressions take effect
 * immediately. A north-star drop only becomes a regression after it holds in
 * two consecutive window comparisons (`consecutive_north_star_drop`); a single
 * drop is reported as `needs_confirmation` rather than being promoted early.
 */
export function evaluateMetricTrend({
  snapshots,
  catalog,
  mode = "generation",
  minSamples = DEFAULT_MIN_SAMPLES,
  freshnessSloSeconds = DEFAULT_FRESHNESS_SLO_SECONDS,
  allowSchemaMismatch = false,
} = {}) {
  if (!catalog) throw new CollabMetricsError("COLLAB_METRICS_INVALID", "evaluateMetricTrend 需要 catalog");
  if (!Array.isArray(snapshots) || snapshots.length < 2) {
    throw new CollabMetricsError("COLLAB_METRICS_INVALID", "trend 至少需要 2 个窗口快照");
  }
  const northStarId = catalog.northStar?.metricId ?? "north_star_continuation_success_rate";
  const pairs = [];
  for (let i = 0; i < snapshots.length - 1; i += 1) {
    const left = snapshots[i];
    const right = snapshots[i + 1];
    let comparison;
    try {
      comparison = compareMetricSnapshots({
        left,
        right,
        catalog,
        mode,
        minSamples,
        freshnessSloSeconds,
        allowSchemaMismatch,
      });
    } catch (err) {
      if (err instanceof CollabMetricsError) {
        throw new CollabMetricsError(err.code, `trend 第 ${i + 1} 对窗口不可对比：${err.message}`, err.details);
      }
      throw err;
    }
    const metricSummary = (m) => ({
      id: m.id,
      title: m.title,
      left: m.left,
      right: m.right,
      delta: m.delta,
      trend: m.trend,
      regressionRules: m.regressionRules,
      smallSample: m.smallSample,
      verdict: m.verdict,
    });
    const regressed = comparison.metrics.filter((m) => m.regressed);
    const northStar = comparison.metrics.find((m) => m.id === northStarId) ?? null;
    const northStarDrop = Boolean(northStar?.regressionRules?.includes("north_star_drop"));
    const immediateRegressions = regressed.filter((m) => m.id !== northStarId || (m.regressionRules ?? []).some((rule) => rule !== "north_star_drop"));
    pairs.push({
      index: i,
      left: { cohortKey: left.cohortKey, start: left.dimensions?.windowStart ?? left.window?.start ?? null, end: left.dimensions?.windowEnd ?? left.window?.end ?? null },
      right: { cohortKey: right.cohortKey, start: right.dimensions?.windowStart ?? right.window?.start ?? null, end: right.dimensions?.windowEnd ?? right.window?.end ?? null },
      summary: comparison.summary,
      hasRegression: comparison.summary.hasRegression,
      regressionRules: comparison.summary.regressionRules,
      northStar: northStar ? metricSummary(northStar) : null,
      northStarDrop,
      immediateRegressionCount: immediateRegressions.length,
      immediateRegressions: immediateRegressions.map(metricSummary),
      regressedMetrics: regressed.map(metricSummary),
    });
  }
  const flags = pairs.map((p) => p.northStarDrop);
  let streak = 0;
  let maxStreak = 0;
  for (const flag of flags) {
    streak = flag ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
  }
  const trailingConsecutive = flags.length >= 2 && flags[flags.length - 1] && flags[flags.length - 2];
  const latest = pairs[pairs.length - 1];
  const hasRegression = latest.immediateRegressionCount > 0 || trailingConsecutive;
  const pendingConfirmation = latest.northStarDrop && !trailingConsecutive;
  let latestVerdict = "ok";
  if (hasRegression) latestVerdict = "regression";
  else if (pendingConfirmation) latestVerdict = "needs_confirmation";
  else if (latest.summary.total > 0 && latest.summary.noVerdict === latest.summary.total) latestVerdict = "no_verdict_small_sample";
  const points = snapshots.map((s) => {
    const row = (s.metrics ?? []).find((m) => m.id === northStarId) ?? null;
    return {
      cohortKey: s.cohortKey ?? null,
      windowStart: s.dimensions?.windowStart ?? s.window?.start ?? null,
      windowEnd: s.dimensions?.windowEnd ?? s.window?.end ?? null,
      value: row?.value ?? null,
      denominatorValue: row?.denominatorValue ?? null,
      dataQuality: row?.dataQuality ?? null,
    };
  });
  return {
    schema: COLLAB_METRIC_TREND_SCHEMA,
    pairCount: pairs.length,
    pairs,
    northStarMetricId: northStarId,
    northStarPoints: points,
    northStarDropStreakMax: maxStreak,
    consecutiveNorthStarDrop: Boolean(trailingConsecutive),
    latestNorthStarDrop: Boolean(latest.northStarDrop),
    latestImmediateRegressionCount: latest.immediateRegressionCount,
    latestVerdict,
    hasRegression,
    pendingConfirmation: Boolean(pendingConfirmation),
    regressionRule: hasRegression
      ? trailingConsecutive
        ? "consecutive_north_star_drop"
        : latest.regressionRules?.[0] ?? "regression"
      : pendingConfirmation
        ? "north_star_drop_pending_confirmation"
        : null,
  };
}
