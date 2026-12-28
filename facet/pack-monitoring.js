// ── Pack monitoring declaration compiler ────────────────────────────────────
//
// Packs may declare `monitoring: { anomaly_criteria, escalate, notify }` in
// their manifest. `lib/monitoring-spec.js` validates the shape; this module
// compiles the latest declaration of every published pack into a stable,
// machine-readable policy object for ops reads and bench_obs ingestion.
//
// `anomaly_criteria` is free-form prose, not an executable threshold DSL. The
// compiler keeps that honesty: every criterion gets a stable rule id and is
// marked `executable: false` / `requires_operator_review: true`, so no
// downstream consumer mistakes prose for an automatic alarm rule.

import { validateMonitoringSection } from "../lib/monitoring-spec.js";

export const DECLARATION_COMPILER = "pack-monitoring-declaration/v1";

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

export function compileMonitoringDeclaration({ packId, version, name, manifest }) {
  const parsed = parseManifest(manifest);
  const monitoring = parsed?.monitoring;
  if (!monitoring || typeof monitoring !== "object" || Array.isArray(monitoring)) return null;
  const validationErrors = validateMonitoringSection(monitoring);
  const criteria = Array.isArray(monitoring.anomaly_criteria)
    ? monitoring.anomaly_criteria.filter((c) => typeof c === "string" && c.trim())
    : [];
  const severityDefault =
    typeof monitoring.escalate?.severity_default === "string" ? monitoring.escalate.severity_default : null;
  const threshold = typeof monitoring.escalate?.threshold === "string" ? monitoring.escalate.threshold.trim() : "";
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
    rules: criteria.map((text, index) => ({
      id: `${packId}:criterion-${index + 1}`,
      kind: "human_declared_criterion",
      text,
      executable: false,
      requires_operator_review: true,
    })),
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
  const counts = {
    declared_packs: declarations.length,
    anomaly_criteria_total: declarations.reduce((sum, d) => sum + d.rules.length, 0),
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

export default { compileMonitoringDeclaration, compilePackMonitoringDeclarations, readPackMonitoringDeclarations };