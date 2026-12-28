// ── Pack monitoring declaration compiler + executable rule engine ───────────
//
// Packs may declare `monitoring: { anomaly_criteria, rules?, escalate, notify }`
// in their manifest. `lib/monitoring-spec.js` validates the shape; this module
// compiles the latest declaration of every published pack into a stable,
// machine-readable policy object for ops reads and bench_obs ingestion.
//
// `anomaly_criteria` accepts either free-form prose strings (legacy/owner
// notes) or structured rule objects `{metric, op, threshold, severity?}`;
// `monitoring.rules` is the explicit structured-rule list. Prose entries stay
// `executable: false` / `requires_operator_review: true` — never mistaken for
// automatic alarm rules. Structured entries compile to `executable: true` and
// are evaluated by `evaluatePackMonitoringRules` against the report's own
// metric list (missing/null metric → `unavailable` + gap, never 0/false).

import { normalizeRuleOp, validateMonitoringSection } from "../lib/monitoring-spec.js";

export const DECLARATION_COMPILER = "pack-monitoring-declaration/v1";
export const RULE_ENGINE = "pack-monitoring-rule-engine/v1";
const RULE_SEVERITIES = new Set(["low", "normal", "high"]);

function parseManifest(manifest) {
  if (manifest && typeof manifest === "object" && !Array.isArray(manifest)) return manifest;
  if (typeof manifest === "string") {
    try {
      const parsed = JSON.parse(manifest);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function normalizeRuleMetric(metric) {
  return String(metric ?? "").trim().replace(/^pack\./, "");
}

function structuredRuleEntry(rule, { packId, id, severityDefault }) {
  const metric = normalizeRuleMetric(rule.metric);
  const op = normalizeRuleOp(rule.op) ?? String(rule.op ?? "");
  const threshold = Number(rule.threshold);
  const severity = RULE_SEVERITIES.has(rule.severity) ? rule.severity : severityDefault ?? "normal";
  return {
    id,
    kind: "structured_rule",
    metric,
    op,
    threshold,
    severity,
    description: typeof rule.description === "string" && rule.description.trim() ? rule.description.trim() : null,
    text:
      typeof rule.description === "string" && rule.description.trim()
        ? rule.description.trim()
        : `${metric} ${op} ${threshold}`,
    executable: true,
    requires_operator_review: false,
    pack_id: packId,
  };
}

export function compileMonitoringDeclaration({ packId, version, name, manifest }) {
  const parsed = parseManifest(manifest);
  const monitoring = parsed?.monitoring;
  if (!monitoring || typeof monitoring !== "object" || Array.isArray(monitoring)) return null;
  const validationErrors = validateMonitoringSection(monitoring);
  const criteria = Array.isArray(monitoring.anomaly_criteria)
    ? monitoring.anomaly_criteria.filter((c) => (typeof c === "string" && c.trim()) || (c && typeof c === "object" && !Array.isArray(c)))
    : [];
  const explicitRules = Array.isArray(monitoring.rules)
    ? monitoring.rules.filter((r) => r && typeof r === "object" && !Array.isArray(r))
    : [];
  const severityDefault =
    typeof monitoring.escalate?.severity_default === "string" ? monitoring.escalate.severity_default : null;
  const threshold = typeof monitoring.escalate?.threshold === "string" ? monitoring.escalate.threshold.trim() : "";

  const usedIds = new Set();
  const uniqueId = (wanted) => {
    let candidate = wanted;
    let n = 2;
    while (usedIds.has(candidate)) candidate = `${wanted}-${n++}`;
    usedIds.add(candidate);
    return candidate;
  };
  const rules = [];
  criteria.forEach((criterion, index) => {
    const fallbackId = `${packId}:criterion-${index + 1}`;
    if (typeof criterion === "string") {
      rules.push({
        id: uniqueId(fallbackId),
        kind: "human_declared_criterion",
        text: criterion.trim(),
        executable: false,
        requires_operator_review: true,
      });
    } else {
      const wanted = typeof criterion.id === "string" && criterion.id.trim() ? criterion.id.trim() : fallbackId;
      rules.push(
        structuredRuleEntry(criterion, {
          packId,
          id: uniqueId(wanted),
          severityDefault,
        }),
      );
    }
  });
  explicitRules.forEach((rule, index) => {
    const fallbackId = `${packId}:rule-${index + 1}`;
    const wanted = typeof rule.id === "string" && rule.id.trim() ? rule.id.trim() : fallbackId;
    rules.push(
      structuredRuleEntry(rule, {
        packId,
        id: uniqueId(wanted),
        severityDefault,
      }),
    );
  });

  return {
    pack_id: String(packId ?? ""),
    pack_version: Number(version) || null,
    name: String(name ?? parsed?.name ?? packId ?? ""),
    declared: true,
    monitoring: {
      anomaly_criteria: criteria,
      escalate: {
        threshold: threshold || null,
        severity_default: severityDefault,
      },
      notify: typeof monitoring.notify === "string" ? monitoring.notify : null,
    },
    rules,
    valid: validationErrors.length === 0,
    validation_errors: validationErrors,
    compiler: DECLARATION_COMPILER,
  };
}

export function compilePackMonitoringDeclarations(rows = []) {
  const declarations = [];
  for (const row of rows) {
    const compiled = compileMonitoringDeclaration({
      packId: row.pack_id ?? row.packId,
      version: row.version,
      name: row.name,
      manifest: row.manifest,
    });
    if (compiled) declarations.push(compiled);
  }
  declarations.sort((a, b) => a.name.localeCompare(b.name) || a.pack_id.localeCompare(b.pack_id));
  const allRules = declarations.flatMap((d) => d.rules);
  const executableRules = allRules.filter((r) => r.executable === true);
  const counts = {
    declared_packs: declarations.length,
    anomaly_criteria_total: allRules.length,
    executable_rules_total: executableRules.length,
    prose_only_packs: declarations.filter((d) => !d.rules.some((r) => r.executable === true)).length,
    invalid_packs: declarations.filter((d) => !d.valid).length,
    validation_errors_total: declarations.reduce((sum, d) => sum + d.validation_errors.length, 0),
    high_severity_packs: declarations.filter((d) => d.monitoring.escalate.severity_default === "high").length,
  };
  return { declarations, counts, compiler: DECLARATION_COMPILER };
}

export async function readPackMonitoringDeclarations(query) {
  const { rows } = await query(`
    SELECT DISTINCT ON (pack_id) pack_id, version, name, manifest
    FROM packs.pack_versions
    ORDER BY pack_id, version DESC
  `);
  const withMonitoring = (rows ?? []).filter((row) => {
    const manifest = parseManifest(row.manifest);
    const mon = manifest?.monitoring;
    return mon && typeof mon === "object" && !Array.isArray(mon);
  });
  return compilePackMonitoringDeclarations(withMonitoring);
}

// ── Executable rule engine ──────────────────────────────────────────────────

export function compareRuleValue(value, op, threshold) {
  switch (op) {
    case "gt":
      return value > threshold;
    case "gte":
      return value >= threshold;
    case "lt":
      return value < threshold;
    case "lte":
      return value <= threshold;
    case "eq":
      return value === threshold;
    case "neq":
      return value !== threshold;
    default:
      return null;
  }
}

/**
 * Evaluate every executable rule in the compiled declarations against the
 * report's own metric list. Pure and fail-closed:
 *   - rule metric missing or non-numeric/quality-unavailable → status
 *     `unavailable` + named gap (never treated as "ok" or "triggered");
 *   - unsupported operator → `unavailable` + `rule_op_unsupported`.
 */
export function evaluatePackMonitoringRules({ declarations, metrics = [], now } = {}) {
  const metricMap = new Map();
  for (const m of Array.isArray(metrics) ? metrics : []) {
    if (!m || typeof m.id !== "string") continue;
    metricMap.set(m.id, m);
    metricMap.set(`pack.${m.id}`, m);
    const stripped = m.id.startsWith("pack.") ? m.id.slice("pack.".length) : null;
    if (stripped) metricMap.set(stripped, m);
  }
  const results = [];
  for (const decl of declarations?.declarations ?? []) {
    for (const rule of decl.rules ?? []) {
      if (rule?.executable !== true) continue;
      const metricId = normalizeRuleMetric(rule.metric);
      const metric = metricMap.get(metricId) ?? metricMap.get(`pack.${metricId}`);
      const base = {
        pack_id: decl.pack_id,
        pack_version: decl.pack_version,
        rule_id: rule.id,
        metric: metricId,
        op: rule.op,
        threshold: rule.threshold,
        severity: RULE_SEVERITIES.has(rule.severity) ? rule.severity : "normal",
        description: rule.description ?? null,
      };
      if (!metric) {
        results.push({
          ...base,
          status: "unavailable",
          matched: null,
          value: null,
          gap_code: "rule_metric_missing",
          detail: `report metric '${metricId}' is not present in the pack-monitoring report`,
        });
        continue;
      }
      const raw = metric.value;
      const value = typeof raw === "number" && Number.isFinite(raw) ? raw : null;
      if (value === null) {
        results.push({
          ...base,
          status: "unavailable",
          matched: null,
          value: null,
          metric_status: metric.status ?? null,
          gap_code: metric.gap_code ?? "rule_metric_unavailable",
          detail: `report metric '${metricId}' value is unavailable (${metric.status ?? "unavailable"})`,
        });
        continue;
      }
      const matched = compareRuleValue(value, rule.op, Number(rule.threshold));
      if (matched === null) {
        results.push({
          ...base,
          status: "unavailable",
          matched: null,
          value,
          metric_status: metric.status ?? null,
          gap_code: "rule_op_unsupported",
          detail: `unsupported operator '${rule.op}'`,
        });
        continue;
      }
      results.push({
        ...base,
        status: matched ? "triggered" : "ok",
        matched,
        value,
        metric_status: metric.status ?? null,
      });
    }
  }
  const triggered = results.filter((r) => r.status === "triggered");
  const unavailable = results.filter((r) => r.status === "unavailable");
  const bySeverity = { low: 0, normal: 0, high: 0 };
  for (const r of triggered) bySeverity[r.severity] = (bySeverity[r.severity] ?? 0) + 1;
  return {
    engine: RULE_ENGINE,
    evaluated_at: typeof now === "number" ? new Date(now).toISOString() : typeof now === "function" ? new Date(now()).toISOString() : null,
    executable: results.length,
    evaluated: results.length - unavailable.length,
    triggered: triggered.length,
    unavailable: unavailable.length,
    by_severity: bySeverity,
    results,
    alerts: triggered.map((r) => ({
      pack_id: r.pack_id,
      pack_version: r.pack_version,
      rule_id: r.rule_id,
      metric: r.metric,
      op: r.op,
      threshold: r.threshold,
      value: r.value,
      severity: r.severity,
      description: r.description,
    })),
  };
}

export default {
  compileMonitoringDeclaration,
  compilePackMonitoringDeclarations,
  readPackMonitoringDeclarations,
  normalizeRuleMetric,
  compareRuleValue,
  evaluatePackMonitoringRules,
};