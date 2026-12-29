// ── Verify metric evidence (metric-assertion ability) ───────────────────────
//
// The second objective evidence source beside CI artifacts: a story/acceptance
// scenario may be proven by a *metric* collected by FACET's existing metric
// layer (`lib/facet-metrics.js` + `lib/facet-metric-ontology.js`). This module
// is pure-ish (reads/writes only files inside a workspace) and deterministic:
// no LLM calls, no network. The periodic side is just the existing metric
// collector snapshot cadence; a gate run validates the recorded evidence and
// freshness instead of spawning a fresh patrol session.
//
// Contract (schema verify-metric-evidence/1):
//   {
//     "schema": "verify-metric-evidence/1",
//     "assertionId": "us-foo.A1" | null,
//     "metric": "tide.done_cards",
//     "value": 12, "op": "gte", "threshold": 1, "passed": true,
//     "capturedAt": "2026-12-29T...", "source": "facet-metrics",
//     "definition": { "unit": "...", "direction": "up", "collector": "tide", "layer": "tide" },
//     "snapshot": { "file": "<name>.snapshot.json", "sha256": "..." }
//   }
//
// The raw collector snapshot is stored next to the evidence file. Gate checks
// re-hash it, re-read the metric value and re-evaluate the assertion — a
// hand-edited `"passed": true` or `"value": 999` fails closed.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { flattenMetrics } from "./facet-metrics.js";

export const VERIFY_METRIC_EVIDENCE_SCHEMA = "verify-metric-evidence/1";
export const METRIC_ASSERTION_KIND = "metric-assertion";
export const METRIC_ASSERTION_DEFAULT_MAX_AGE_SEC = 7 * 24 * 60 * 60;
export const METRIC_EVIDENCE_SOURCE = "facet-metrics";

export const METRIC_OPS = Object.freeze(["gt", "gte", "lt", "lte", "eq", "neq"]);
const OP_ALIASES = Object.freeze({
  ">": "gt",
  ">=": "gte",
  "≥": "gte",
  "<": "lt",
  "<=": "lte",
  "≤": "lte",
  "≠": "neq",
  "=": "eq",
  "==": "eq",
  "===": "eq",
  "!=": "neq",
  "!==": "neq",
  "ge": "gte",
  "le": "lte",
  "ne": "neq",
  "gt": "gt",
  "gte": "gte",
  "lt": "lt",
  "lte": "lte",
  "eq": "eq",
  "neq": "neq",
});

export function normalizeMetricOp(op) {
  const raw = String(op ?? "").trim().toLowerCase();
  return OP_ALIASES[raw] ?? null;
}

function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

export function evaluateMetricComparison(value, op, threshold) {
  const canonical = normalizeMetricOp(op);
  if (!isFiniteNumber(value) || !canonical || !isFiniteNumber(threshold)) return null;
  switch (canonical) {
    case "gt": return value > threshold;
    case "gte": return value >= threshold;
    case "lt": return value < threshold;
    case "lte": return value <= threshold;
    case "eq": return value === threshold;
    case "neq": return value !== threshold;
    default: return null;
  }
}

function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

function safeMetricName(metric) {
  return String(metric ?? "").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "_") || "metric";
}

function isInside(root, abs) {
  const rootAbs = path.resolve(root);
  const target = path.resolve(abs);
  return target === rootAbs || target.startsWith(rootAbs + path.sep);
}

function safeRelativePath(rel) {
  if (typeof rel !== "string" || !rel.trim()) return false;
  if (path.isAbsolute(rel)) return false;
  const normalized = path.posix.normalize(rel.replace(/\\/g, "/"));
  return normalized !== ".." && !normalized.startsWith("../") && !normalized.includes("/../");
}

function parseTimestamp(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * Normalize a template acceptance entry of kind `metric-assertion`.
 * `changeId` enables the canonical default evidence path under the change notes.
 */
export function metricAssertionOf(assertion, { changeId = null } = {}) {
  const errors = [];
  const metric = typeof assertion?.metric === "string" ? assertion.metric.trim() : "";
  if (!metric) errors.push("metric is required");
  const op = normalizeMetricOp(assertion?.op);
  if (!op) errors.push(`op must be one of ${METRIC_OPS.join("|")} (or > >= < <= = !=)`);
  const threshold = Number(assertion?.threshold);
  if (assertion?.threshold === undefined || assertion?.threshold === null || !Number.isFinite(threshold)) {
    errors.push("threshold must be a finite number");
  }
  let maxAgeSec = METRIC_ASSERTION_DEFAULT_MAX_AGE_SEC;
  if (assertion?.maxAgeSec !== undefined && assertion?.maxAgeSec !== null) {
    const n = Number(assertion.maxAgeSec);
    if (!Number.isFinite(n) || n <= 0) errors.push("maxAgeSec must be a positive number of seconds");
    else maxAgeSec = n;
  }
  if (changeId && !/^[A-Za-z0-9._-]+$/.test(String(changeId))) errors.push("changeId contains unsafe characters");
  let evidence = typeof assertion?.evidence === "string" ? assertion.evidence.trim() : "";
  if (evidence && !safeRelativePath(evidence)) errors.push("evidence must be a workspace-relative path");
  if (!evidence && changeId) {
    evidence = path.posix.join("openspec", "changes", changeId, "notes", "verify-evidence", "metrics", `${safeMetricName(metric)}.json`);
  }
  if (!evidence) errors.push("evidence is required when changeId is not provided");
  const id = typeof assertion?.id === "string" && assertion.id.trim() ? assertion.id.trim() : null;
  return {
    ok: errors.length === 0,
    errors,
    spec: { id, metric, op, threshold, maxAgeSec, evidence },
  };
}

/**
 * Extract a numeric metric reading from a raw facet-metrics snapshot (either a
 * single snapshot with `collectors` or a flat `metrics` map).
 */
export function extractMetricFromSnapshot(snapshot, metricId) {
  if (!snapshot || typeof snapshot !== "object") {
    return { ok: false, code: "SNAPSHOT_INVALID", errors: ["snapshot must be an object"] };
  }
  let metrics = null;
  if (Array.isArray(snapshot.collectors)) metrics = flattenMetrics(snapshot);
  else if (snapshot.metrics && typeof snapshot.metrics === "object") metrics = snapshot.metrics;
  else if (snapshot.metric && typeof snapshot.metric === "object" && snapshot.metric.id === metricId) metrics = { [metricId]: snapshot.metric };
  if (!metrics || typeof metrics !== "object") {
    return { ok: false, code: "SNAPSHOT_INVALID", errors: ["snapshot has neither collectors nor metrics"] };
  }
  const raw = metrics[metricId];
  if (!raw || typeof raw !== "object") {
    return { ok: false, code: "METRIC_MISSING", errors: [`metric not present in snapshot: ${metricId}`] };
  }
  const value = typeof raw.value === "number" ? raw.value : Number(raw.value);
  if (!Number.isFinite(value)) {
    return { ok: false, code: "METRIC_VALUE_UNAVAILABLE", errors: [`metric value is not numeric: ${metricId}`] };
  }
  return {
    ok: true,
    errors: [],
    reading: {
      metric: metricId,
      value,
      unit: typeof raw.unit === "string" ? raw.unit : null,
      direction: typeof raw.direction === "string" ? raw.direction : null,
      collector: typeof raw.collector === "string" ? raw.collector : null,
      layer: typeof raw.layer === "string" ? raw.layer : null,
      takenAt: snapshot.takenAt ?? null,
      bucket: snapshot.bucket ?? null,
    },
  };
}

/**
 * Build the evidence document + raw snapshot bytes (no writes).
 * The snapshot file lives next to the evidence file.
 */
export function buildMetricEvidence({ assertion, snapshot, now = Date.now() } = {}) {
  const parsed = metricAssertionOf(assertion, { changeId: null });
  if (!parsed.ok) return { ok: false, errors: parsed.errors, code: "ASSERTION_INVALID" };
  const { spec } = parsed;
  const extracted = extractMetricFromSnapshot(snapshot, spec.metric);
  if (!extracted.ok) return { ok: false, errors: extracted.errors, code: extracted.code };
  const { reading } = extracted;
  const takenAtMs = parseTimestamp(reading.takenAt);
  const capturedAtMs = takenAtMs ?? now;
  const passed = evaluateMetricComparison(reading.value, spec.op, spec.threshold);
  if (passed === null) return { ok: false, errors: ["unable to evaluate assertion"], code: "ASSERTION_INVALID" };
  const snapshotFileName = `${path.basename(spec.evidence, path.extname(spec.evidence) || ".json")}.snapshot.json`;
  const snapshotText = `${JSON.stringify(snapshot, null, 2)}\n`;
  const evidenceDoc = {
    schema: VERIFY_METRIC_EVIDENCE_SCHEMA,
    ...(spec.id ? { assertionId: spec.id } : {}),
    metric: spec.metric,
    value: reading.value,
    op: spec.op,
    threshold: spec.threshold,
    passed,
    capturedAt: new Date(capturedAtMs).toISOString(),
    source: METRIC_EVIDENCE_SOURCE,
    definition: {
      ...(reading.unit ? { unit: reading.unit } : {}),
      ...(reading.direction ? { direction: reading.direction } : {}),
      ...(reading.collector ? { collector: reading.collector } : {}),
      ...(reading.layer ? { layer: reading.layer } : {}),
    },
    snapshot: { file: snapshotFileName, sha256: sha256Hex(Buffer.from(snapshotText, "utf8")) },
  };
  return {
    ok: true,
    errors: [],
    evidence: evidenceDoc,
    evidenceRel: spec.evidence,
    snapshotText,
    snapshotFile: path.posix.join(path.posix.dirname(spec.evidence), snapshotFileName),
    maxAgeSec: spec.maxAgeSec,
  };
}

/** Structural validation of a verify-metric-evidence/1 document. */
export function validateMetricEvidence(doc) {
  const errors = [];
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    return { ok: false, errors: ["evidence must be an object"] };
  }
  if (doc.schema !== VERIFY_METRIC_EVIDENCE_SCHEMA) errors.push(`schema must be ${VERIFY_METRIC_EVIDENCE_SCHEMA}`);
  if (typeof doc.metric !== "string" || !doc.metric.trim()) errors.push("metric must be a non-empty string");
  const op = normalizeMetricOp(doc.op);
  if (!op || op !== doc.op) errors.push(`op must be canonical one of ${METRIC_OPS.join("|")}`);
  if (!isFiniteNumber(doc.threshold)) errors.push("threshold must be a finite number");
  if (!isFiniteNumber(doc.value)) errors.push("value must be a finite number");
  if (typeof doc.passed !== "boolean") errors.push("passed must be boolean");
  else if (isFiniteNumber(doc.value) && isFiniteNumber(doc.threshold) && op) {
    const expected = evaluateMetricComparison(doc.value, op, doc.threshold);
    if (expected !== doc.passed) errors.push("passed does not agree with value/op/threshold");
  }
  if (!parseTimestamp(doc.capturedAt)) errors.push("capturedAt must be an ISO timestamp");
  if (typeof doc.source !== "string" || !doc.source.trim()) errors.push("source must be a non-empty string");
  if (!doc.snapshot || typeof doc.snapshot !== "object" || Array.isArray(doc.snapshot)) {
    errors.push("snapshot {file, sha256} required");
  } else {
    if (!safeRelativePath(doc.snapshot.file)) errors.push("snapshot.file must be a safe relative path");
    if (typeof doc.snapshot.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(doc.snapshot.sha256)) {
      errors.push("snapshot.sha256 must be 64 lowercase hex characters");
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Re-hash the raw snapshot and verify it actually contains the stated metric
 * reading at the stated capture time. Fails closed on missing/tampered files.
 */
export function verifyMetricEvidenceIntegrity({ workspace, evidenceRel, evidenceDoc }) {
  const errors = [];
  const root = path.resolve(workspace ?? "");
  if (!workspace) return { ok: false, errors: ["workspace is required"] };
  if (!safeRelativePath(evidenceRel)) return { ok: false, errors: ["evidenceRel must be workspace-relative"] };
  const evidenceAbs = path.resolve(root, evidenceRel);
  if (!isInside(root, evidenceAbs)) return { ok: false, errors: ["evidence path escapes workspace"] };
  const evidenceDir = path.dirname(evidenceAbs);
  const snapshotAbs = path.resolve(evidenceDir, evidenceDoc.snapshot.file);
  if (!isInside(root, snapshotAbs) || path.dirname(snapshotAbs) !== evidenceDir) {
    return { ok: false, errors: ["snapshot.file must stay beside the evidence file"] };
  }
  if (!existsSync(snapshotAbs) || !statSync(snapshotAbs).isFile()) {
    return { ok: false, errors: [`raw metric snapshot missing: ${evidenceDoc.snapshot.file}`] };
  }
  let rawBuf;
  try {
    rawBuf = readFileSync(snapshotAbs);
  } catch (err) {
    return { ok: false, errors: [`raw metric snapshot unreadable: ${err?.message ?? err}`] };
  }
  const digest = sha256Hex(rawBuf);
  if (digest !== evidenceDoc.snapshot.sha256) errors.push("raw metric snapshot sha256 mismatch");
  let snapshot;
  try {
    snapshot = JSON.parse(rawBuf.toString("utf8"));
  } catch {
    return { ok: false, errors: [...errors, "raw metric snapshot is not valid JSON"] };
  }
  const extracted = extractMetricFromSnapshot(snapshot, evidenceDoc.metric);
  if (!extracted.ok) return { ok: false, errors: [...errors, ...extracted.errors] };
  const { reading } = extracted;
  if (reading.value !== evidenceDoc.value) errors.push(`raw metric value ${reading.value} differs from evidence value ${evidenceDoc.value}`);
  const rawTs = parseTimestamp(reading.takenAt);
  const evidenceTs = parseTimestamp(evidenceDoc.capturedAt);
  if (rawTs !== null && evidenceTs !== null && Math.abs(rawTs - evidenceTs) > 1000) {
    errors.push("capturedAt differs from raw snapshot takenAt");
  }
  return { ok: errors.length === 0, errors, snapshot, reading };
}

/**
 * Record a metric assertion from a snapshot: writes <evidence>.json and
 * <evidence>.snapshot.json atomically, then verifies its own integrity.
 */
export function recordMetricEvidence({ workspace, changeId = null, assertion, snapshot, now = Date.now() } = {}) {
  const root = path.resolve(workspace ?? "");
  if (!workspace) return { ok: false, errors: ["workspace is required"], code: "WORKSPACE_REQUIRED" };
  const parsed = metricAssertionOf(assertion, { changeId });
  if (!parsed.ok) return { ok: false, errors: parsed.errors, code: "ASSERTION_INVALID" };
  const built = buildMetricEvidence({ assertion: { ...assertion, id: parsed.spec.id, evidence: parsed.spec.evidence }, snapshot, now });
  if (!built.ok) return built;
  const evidenceAbs = path.resolve(root, built.evidenceRel);
  const snapshotAbs = path.resolve(root, built.snapshotFile);
  if (!isInside(root, evidenceAbs) || !isInside(root, snapshotAbs)) {
    return { ok: false, errors: ["evidence path escapes workspace"], code: "EVIDENCE_PATH_UNSAFE" };
  }
  mkdirSync(path.dirname(evidenceAbs), { recursive: true });
  const tmpSnap = `${snapshotAbs}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpSnap, built.snapshotText, "utf8");
  renameSync(tmpSnap, snapshotAbs);
  const evidenceText = `${JSON.stringify(built.evidence, null, 2)}\n`;
  const tmpEv = `${evidenceAbs}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpEv, evidenceText, "utf8");
  renameSync(tmpEv, evidenceAbs);
  const check = evaluateMetricAssertionForGate({
    workspace: root,
    changeId,
    assertion: { id: parsed.spec.id, kind: METRIC_ASSERTION_KIND, metric: parsed.spec.metric, op: parsed.spec.op, threshold: parsed.spec.threshold, maxAgeSec: parsed.spec.maxAgeSec, evidence: parsed.spec.evidence },
    now,
  });
  return {
    ok: check.ok,
    passed: built.evidence.passed,
    evidence: built.evidence,
    evidenceRel: built.evidenceRel,
    snapshotFile: built.snapshotFile,
    absPath: evidenceAbs,
    gate: check,
    errors: check.ok ? [] : [check.detail],
  };
}

/**
 * Gate evaluation for one metric-assertion acceptance entry.
 * Returns { ok, status: pass|fail|unknown, code?, detail, proof? }.
 */
export function evaluateMetricAssertionForGate({ workspace, changeId = null, assertion, now = Date.now() } = {}) {
  const parsed = metricAssertionOf(assertion, { changeId });
  if (!parsed.ok) {
    return { ok: false, status: "unknown", code: "METRIC_ASSERTION_INVALID", detail: `metric-assertion invalid: ${parsed.errors.join("; ")}`, errors: parsed.errors };
  }
  const { spec } = parsed;
  const root = path.resolve(workspace ?? "");
  const evidenceAbs = path.resolve(root, spec.evidence);
  if (!workspace || !isInside(root, evidenceAbs) || !safeRelativePath(spec.evidence)) {
    return { ok: false, status: "unknown", code: "METRIC_EVIDENCE_PATH_UNSAFE", detail: `metric evidence path is not workspace-relative: ${spec.evidence}` };
  }
  if (!existsSync(evidenceAbs) || !statSync(evidenceAbs).isFile()) {
    return {
      ok: false,
      status: "unknown",
      code: "METRIC_EVIDENCE_MISSING",
      detail: `metric evidence missing: ${spec.evidence} (run node scripts/tide-verify-metric.mjs --change ${changeId ?? "<change>"} --metric ${spec.metric} --op ${spec.op} --threshold ${spec.threshold})`,
      evidenceRel: spec.evidence,
    };
  }
  let doc;
  try {
    doc = JSON.parse(readFileSync(evidenceAbs, "utf8"));
  } catch (err) {
    return { ok: false, status: "fail", code: "METRIC_EVIDENCE_UNREADABLE", detail: `metric evidence unreadable: ${spec.evidence} (${err?.message ?? err})`, evidenceRel: spec.evidence };
  }
  const validation = validateMetricEvidence(doc);
  if (!validation.ok) {
    return { ok: false, status: "fail", code: "METRIC_EVIDENCE_INVALID", detail: `metric evidence invalid: ${validation.errors.join("; ")}`, errors: validation.errors, evidenceRel: spec.evidence };
  }
  const integrity = verifyMetricEvidenceIntegrity({ workspace: root, evidenceRel: spec.evidence, evidenceDoc: doc });
  if (!integrity.ok) {
    return { ok: false, status: "fail", code: "METRIC_EVIDENCE_INTEGRITY_FAILED", detail: `metric evidence integrity failed: ${integrity.errors.join("; ")}`, errors: integrity.errors, evidenceRel: spec.evidence };
  }
  if (doc.metric !== spec.metric || doc.op !== spec.op || doc.threshold !== spec.threshold) {
    return {
      ok: false,
      status: "fail",
      code: "METRIC_EVIDENCE_MISMATCH",
      detail: `metric evidence ${doc.metric} ${doc.op} ${doc.threshold} does not match declared ${spec.metric} ${spec.op} ${spec.threshold}`,
      evidenceRel: spec.evidence,
    };
  }
  const capturedAtMs = parseTimestamp(doc.capturedAt);
  if (now - capturedAtMs > spec.maxAgeSec * 1000) {
    return {
      ok: false,
      status: "fail",
      code: "METRIC_EVIDENCE_STALE",
      detail: `metric evidence stale: captured ${doc.capturedAt}, maxAgeSec=${spec.maxAgeSec}`,
      evidenceRel: spec.evidence,
    };
  }
  if (capturedAtMs - now > 5 * 60 * 1000) {
    return {
      ok: false,
      status: "fail",
      code: "METRIC_EVIDENCE_FROM_FUTURE",
      detail: `metric evidence captured in the future: ${doc.capturedAt}`,
      evidenceRel: spec.evidence,
    };
  }
  const comparison = evaluateMetricComparison(doc.value, spec.op, spec.threshold);
  if (doc.passed !== true || comparison !== true) {
    return {
      ok: false,
      status: "fail",
      code: "METRIC_ASSERTION_FAILED",
      detail: `metric assertion failed: ${spec.metric}=${doc.value} is not ${spec.op} ${spec.threshold} (captured ${doc.capturedAt})`,
      evidenceRel: spec.evidence,
      proof: {
        at: doc.capturedAt,
        path: spec.evidence,
        metric: doc.metric,
        value: doc.value,
        op: spec.op,
        threshold: spec.threshold,
        passed: false,
      },
    };
  }
  const summary = `metric ${spec.metric}=${doc.value} ${spec.op} ${spec.threshold} (captured ${doc.capturedAt}${doc.definition?.unit ? `, unit=${doc.definition.unit}` : ""})`;
  return {
    ok: true,
    status: "pass",
    detail: summary,
    evidenceRel: spec.evidence,
    proof: {
      at: doc.capturedAt,
      path: spec.evidence,
      metric: doc.metric,
      value: doc.value,
      op: spec.op,
      threshold: spec.threshold,
      passed: true,
      snapshot: doc.snapshot,
      source: doc.source,
    },
  };
}
