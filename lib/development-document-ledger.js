// Runtime ledger of mode document deliverables.
//
// Aggregates actual packet document results (template pin, produced object,
// runner auto-draft, verification receipt and template drift) by mode,
// Workstream, Run and template. Read-only over sprint records and workstream
// definitions; evaluated document statuses are never recomputed here.

import fs from "node:fs";
import path from "node:path";
import { listSprintRecords } from "./facet-sprint.js";
import { listWorkstreams } from "./tide-workstreams.js";
import { resolveDispatchDir } from "./tide-slot-pool.js";

export const DOCUMENT_LEDGER_SCHEMA = "tide-mode-document-ledger/1";

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readRegistryInfo(repoRoot, cache) {
  if (!repoRoot) return null;
  const key = path.resolve(repoRoot);
  if (cache.has(key)) return cache.get(key);
  let map = null;
  try {
    const indexFile = path.join(key, "objects", "registry", "index.json");
    const raw = JSON.parse(fs.readFileSync(indexFile, "utf8"));
    const templates = isPlainObject(raw?.templates) ? raw.templates : {};
    map = new Map();
    for (const [id, versions] of Object.entries(templates)) {
      if (!isPlainObject(versions)) continue;
      for (const [version, entry] of Object.entries(versions)) {
        if (!isPlainObject(entry) || typeof entry.digest !== "string") continue;
        map.set(`${id}@${version}`, {
          digest: entry.digest,
          status: entry.status ?? "active",
          replacedBy: isPlainObject(entry.replacedBy)
            ? { id: entry.replacedBy.id ?? null, version: entry.replacedBy.version ?? null }
            : null,
        });
      }
    }
  } catch {
    map = null;
  }
  cache.set(key, map);
  return map;
}

const PENDING_ACTIVE_PACKET_STATUSES = new Set(["queued", "running"]);
const UNRESOLVED_DOCUMENT_STATUSES = new Set(["pending", "invalid", "missing", "unverified", "unknown"]);
const PENDING_STALLED_PACKET_STATUSES = new Set([
  "failed", "verify_failed", "interrupted", "blocked", "needs_attention",
  "merge_conflict", "canceled", "no_changes", "integrated", "landed", "done",
]);

function summarizeDocuments(documents = []) {
  const docs = Array.isArray(documents) ? documents : [];
  const counts = { present: 0, missing: 0, invalid: 0, pending: 0, unverified: 0, not_applicable: 0, unknown: 0 };
  for (const doc of docs) {
    const status = String(doc?.status ?? "unknown");
    counts[status] = (counts[status] ?? 0) + 1;
  }
  const required = docs.filter((doc) => doc.required && doc.status !== "not_applicable");
  const autoDrafted = docs.filter((doc) => doc.autoDrafted);
  const remediationCounts = {};
  const pendingByPacketStatus = {};
  let pendingActive = 0;
  let pendingStalled = 0;
  const notApplicableByPacketStatus = {};
  let requiredClosedByCanceled = 0;
  for (const doc of docs) {
    const action = doc?.remediation?.action;
    if (typeof action === "string" && action) remediationCounts[action] = (remediationCounts[action] ?? 0) + 1;
    if (String(doc?.status ?? "") === "not_applicable") {
      const packetStatus = String(doc?.packetStatus ?? "unknown");
      notApplicableByPacketStatus[packetStatus] = (notApplicableByPacketStatus[packetStatus] ?? 0) + 1;
      if (doc.required && packetStatus === "canceled") requiredClosedByCanceled += 1;
    }
    if (String(doc?.status ?? "") === "pending") {
      const packetStatus = String(doc?.packetStatus ?? "unknown");
      pendingByPacketStatus[packetStatus] = (pendingByPacketStatus[packetStatus] ?? 0) + 1;
      if (PENDING_ACTIVE_PACKET_STATUSES.has(packetStatus)) pendingActive += 1;
      else if (PENDING_STALLED_PACKET_STATUSES.has(packetStatus)) pendingStalled += 1;
    }
  }
  const actionables = docs.filter((doc) => {
    const action = doc?.remediation?.action;
    return Boolean(action) && action !== "recover_packet";
  });
  return {
    total: docs.length,
    present: counts.present ?? 0,
    missing: counts.missing ?? 0,
    invalid: counts.invalid ?? 0,
    pending: counts.pending ?? 0,
    unverified: counts.unverified ?? 0,
    notApplicable: counts.not_applicable ?? 0,
    unknown: counts.unknown ?? 0,
    required: required.length,
    requiredPresent: required.filter((doc) => doc.status === "present").length,
    requiredMissing: required.filter((doc) => doc.status === "missing" || doc.status === "invalid" || doc.status === "unverified").length,
    requiredClosedByCanceled,
    autoDrafted: autoDrafted.length,
    autoDraftVerifyPassed: docs.filter((doc) => doc.verification?.status === "passed").length,
    autoDraftVerifyFailed: docs.filter((doc) => doc.verification?.status === "failed").length,
    autoDraftVerifyPending: docs.filter((doc) => doc.autoDrafted && (!doc.verification || doc.verification.status === "pending")).length,
    templateDrift: docs.filter((doc) => Boolean(doc.templateDrift)).length,
    templateDeprecated: docs.filter((doc) => Boolean(doc.templateDeprecation)).length,
    actionable: actionables.length,
    pendingActive,
    pendingStalled,
    pendingByPacketStatus,
    notApplicableByPacketStatus,
    remediationCounts,
  };
}

function mergeSummary(target, source) {
  for (const key of [
    "total", "present", "missing", "invalid", "pending", "unverified", "notApplicable", "unknown",
    "required", "requiredPresent", "requiredMissing", "requiredClosedByCanceled", "autoDrafted",
    "autoDraftVerifyPassed", "autoDraftVerifyFailed", "autoDraftVerifyPending", "templateDrift",
    "templateDeprecated", "actionable", "pendingActive", "pendingStalled",
  ]) {
    target[key] = (target[key] ?? 0) + (source[key] ?? 0);
  }
  if (!isPlainObject(target.remediationCounts)) target.remediationCounts = {};
  for (const [action, count] of Object.entries(source.remediationCounts ?? {})) {
    target.remediationCounts[action] = (target.remediationCounts[action] ?? 0) + (Number(count) || 0);
  }
  if (!isPlainObject(target.pendingByPacketStatus)) target.pendingByPacketStatus = {};
  for (const [status, count] of Object.entries(source.pendingByPacketStatus ?? {})) {
    target.pendingByPacketStatus[status] = (target.pendingByPacketStatus[status] ?? 0) + (Number(count) || 0);
  }
  if (!isPlainObject(target.notApplicableByPacketStatus)) target.notApplicableByPacketStatus = {};
  for (const [status, count] of Object.entries(source.notApplicableByPacketStatus ?? {})) {
    target.notApplicableByPacketStatus[status] = (target.notApplicableByPacketStatus[status] ?? 0) + (Number(count) || 0);
  }
  return target;
}

function emptySummary() {
  return summarizeDocuments([]);
}

function templateDriftOf(doc, registry) {
  const pin = doc?.template;
  const pinned = pin && typeof pin.digest === "string" ? pin.digest : null;
  if (!pinned) return null;
  const actualObjectDigest = doc?.object?.template?.digest ?? null;
  if (actualObjectDigest && actualObjectDigest !== pinned) {
    return {
      kind: "instance_pin_mismatch",
      template: `${pin.id}@${pin.version}`,
      expected: pinned,
      actual: actualObjectDigest,
    };
  }
  const registryDigest = registry?.get(`${pin.id}@${pin.version}`)?.digest ?? null;
  if (registryDigest && registryDigest !== pinned) {
    return {
      kind: "registry_pin_changed",
      template: `${pin.id}@${pin.version}`,
      expected: pinned,
      actual: registryDigest,
    };
  }
  return null;
}

function templateDeprecationOf(doc, registry) {
  const pin = doc?.template;
  if (!pin?.id || !pin?.version) return null;
  const info = registry?.get(`${pin.id}@${pin.version}`) ?? null;
  if (!info || info.status !== "deprecated") return null;
  const replacedBy = info.replacedBy?.id && info.replacedBy?.version ? { id: info.replacedBy.id, version: info.replacedBy.version } : null;
  return {
    kind: "template_deprecated",
    template: `${pin.id}@${pin.version}`,
    ...(replacedBy ? { replacedBy } : {}),
  };
}

function normalizeObjectIssues(errors) {
  return (Array.isArray(errors) ? errors : []).slice(0, 12).map((entry) => {
    if (typeof entry === "string") return { code: entry, message: entry };
    if (!isPlainObject(entry)) return { code: "UNKNOWN", message: String(entry) };
    return {
      code: typeof entry.code === "string" ? entry.code : "UNKNOWN",
      ...(typeof entry.path === "string" && entry.path ? { path: entry.path } : {}),
      ...(typeof entry.message === "string" && entry.message ? { message: entry.message } : {}),
    };
  });
}

function remediationOf(doc, drift, deprecation, issues = []) {
  if (drift?.kind === "instance_pin_mismatch") {
    return {
      action: "migrate_instance",
      reason: "实例模板摘要与模式声明不一致，可用 facet sprint document-migrate 重新固定或手工校正",
    };
  }
  if (drift?.kind === "registry_pin_changed") {
    return {
      action: "inspect_registry_integrity",
      reason: "注册表同版本摘要与声明 pin 不一致；模板版本不可变，应核查后发布新版本并升级声明",
    };
  }
  if (deprecation) {
    const target = deprecation.replacedBy ? `${deprecation.replacedBy.id}@${deprecation.replacedBy.version}` : null;
    return {
      action: "upgrade_template",
      reason: target ? `模板已 deprecated，可用 facet mode upgrade-documents / document-migrate 升级到 ${target}` : "模板已 deprecated 且未声明 replacedBy，请发布替代版本",
      ...(deprecation.replacedBy ? { target: deprecation.replacedBy } : {}),
    };
  }
  if (doc?.status === "missing") {
    return { action: "produce_document", reason: "对象实例缺失，需产出文档或补齐阶段产物" };
  }
  if (doc?.status === "invalid") {
    const codes = [...new Set(issues.map((issue) => issue.code).filter(Boolean))];
    const fields = issues
      .filter((issue) => issue.path || issue.code || issue.message)
      .slice(0, 8);
    return {
      action: "fix_document",
      reason: "对象实例未通过模板校验，需补全 blocks/refs 并把状态设为 review 或 approved",
      ...(codes.length ? { codes } : {}),
      ...(fields.length ? { fields } : {}),
    };
  }
  if (doc?.status === "pending") {
    const packetStatus = String(doc?.packetStatus ?? "unknown");
    if (PENDING_STALLED_PACKET_STATUSES.has(packetStatus)) {
      return {
        action: "recover_packet",
        reason: `所属包已停滞（${packetStatus}），需先恢复/重跑或关闭该包，再处理文档；不计入文档待处理`,
      };
    }
    return { action: "complete_document", reason: "文档尚未产出或等待阶段评估" };
  }
  if (doc?.status === "unverified" || doc?.status === "unknown") {
    return { action: "inspect_document_state", reason: "文档状态无法确认，需重新评估文档门禁" };
  }
  return null;
}

/**
 * Build the runtime mode document ledger.
 * Options: env, sprintDir, dispatchDir, workstreamId, mode, template
 * (template filter accepts `<id>` or `<id>@<version>`).
 */
export function buildDocumentLedger({
  env = process.env,
  sprintDir = null,
  dispatchDir = resolveDispatchDir(env),
  workstreamId = null,
  mode = null,
  template = null,
  status = null,
  action = null,
  sprintId = null,
  packetId = null,
} = {}) {
  const normalizeText = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
  const wsFilter = normalizeText(workstreamId);
  const modeFilter = normalizeText(mode);
  const templateFilter = normalizeText(template);
  const statusFilter = normalizeText(status);
  const actionFilter = normalizeText(action);
  const sprintFilter = normalizeText(sprintId);
  const packetFilter = normalizeText(packetId);
  const docFilterActive = Boolean(statusFilter || actionFilter);
  const workstreams = listWorkstreams({ dispatchDir });
  const wsMap = new Map(workstreams.map((ws) => [ws.id, ws]));
  const registryCache = new Map();
  const records = listSprintRecords({ dir: sprintDir, env })
    .filter((rec) => rec && rec.sprintId)
    .filter((rec) => !wsFilter || rec.workstreamId === wsFilter)
    .filter((rec) => !sprintFilter || rec.sprintId === sprintFilter)
    .sort((a, b) => Number(b.createdAt ?? 0) - Number(a.createdAt ?? 0));

  const runs = [];
  const byMode = {};
  const byWorkstream = {};
  const byTemplate = {};
  const totals = emptySummary();
  let packetCount = 0;

  for (const rec of records) {
    const ws = rec.workstreamId ? wsMap.get(rec.workstreamId) ?? null : null;
    if (wsFilter && rec.workstreamId !== wsFilter) continue;
    const runMode = rec.mode ?? rec.modePlugin?.id ?? rec.modeSnapshot?.id ?? ws?.mode ?? null;
    if (modeFilter && runMode !== modeFilter) continue;
    const registry = readRegistryInfo(ws?.repo ?? rec.repoRoot ?? null, registryCache);
    const packets = Array.isArray(rec.packets) ? rec.packets : [];
    let runDocuments = [];
    let scannedPacketCount = 0;

    for (const packet of packets) {
      if (packetFilter && (packet?.id ?? null) !== packetFilter) continue;
      scannedPacketCount += 1;
      const filledIds = new Set((Array.isArray(packet?.documentAutofill?.filled) ? packet.documentAutofill.filled : []).map((f) => f?.id).filter(Boolean));
      const verification = isPlainObject(packet?.documentAutofill?.verification) ? packet.documentAutofill.verification : null;
      const results = Array.isArray(packet?.documentResults) && packet.documentResults.length
        ? packet.documentResults
        : (Array.isArray(packet?.documents) ? packet.documents.map((doc) => ({ ...doc, status: doc.when ? "pending" : "unknown" })) : []);
      for (const raw of results) {
        if (!raw || typeof raw !== "object") continue;
        const pin = raw.template && typeof raw.template === "object" ? raw.template : null;
        const templateId = pin?.id ?? null;
        const templateVersion = pin?.version ?? null;
        const templateRef = templateId && templateVersion ? `${templateId}@${templateVersion}` : null;
        if (templateFilter) {
          if (!templateRef) continue;
          const matches = templateFilter.includes("@") ? templateRef === templateFilter : templateId === templateFilter;
          if (!matches) continue;
        }
        const autoDrafted = filledIds.has(raw.id);
        const templateDrift = templateDriftOf(raw, registry);
        const templateDeprecation = templateDeprecationOf(raw, registry);
        const objectIssues = raw.object ? normalizeObjectIssues(raw.object.errors) : [];
        const rawStatus = raw.status ?? "unknown";
        const packetCanceled = packet.status === "canceled";
        const effectiveStatus = packetCanceled && UNRESOLVED_DOCUMENT_STATUSES.has(rawStatus) ? "not_applicable" : rawStatus;
        const preliminary = {
          status: effectiveStatus,
          object: raw.object ?? null,
        };
        const doc = {
          packetId: packet.id ?? null,
          packetTitle: packet.title ?? null,
          packetStatus: packet.status ?? null,
          documentId: raw.id ?? null,
          title: raw.title ?? raw.id ?? null,
          stage: raw.stage ?? null,
          scope: raw.scope ?? "packet",
          required: Boolean(raw.required),
          ...(raw.when ? { when: raw.when } : {}),
          applicable: raw.applicable !== false,
          format: raw.format ?? "file",
          path: raw.path ?? null,
          template: pin ? {
            id: templateId,
            version: templateVersion,
            ...(pin.digest ? { digest: pin.digest } : {}),
          } : null,
          status: effectiveStatus,
          detail: raw.detail ?? null,
          ...(packetCanceled && UNRESOLVED_DOCUMENT_STATUSES.has(rawStatus) ? { closedFromStatus: rawStatus } : {}),
          autoDrafted,
          ...(autoDrafted && verification ? { verification: { status: verification.status ?? null, command: verification.command ?? null } } : {}),
          ...(raw.object ? {
            object: {
              id: raw.object.id ?? null,
              title: raw.object.title ?? null,
              status: raw.object.status ?? null,
              template: raw.object.template ?? null,
              errors: [...new Set(objectIssues.map((issue) => issue.code).filter(Boolean))],
              ...(objectIssues.length ? { issues: objectIssues } : {}),
            },
          } : {}),
          templateDrift,
          templateDeprecation,
          remediation: remediationOf({
            ...preliminary,
            packetStatus: packet.status ?? null,
          }, templateDrift, templateDeprecation, objectIssues),
        };
        runDocuments.push(doc);
      }
    }

    if (docFilterActive) {
      runDocuments = runDocuments.filter((doc) => (
        (!statusFilter || doc.status === statusFilter)
        && (!actionFilter || doc.remediation?.action === actionFilter)
      ));
      if (runDocuments.length === 0) continue;
    }
    const runPacketCount = docFilterActive
      ? new Set(runDocuments.map((doc) => doc.packetId).filter(Boolean)).size
      : scannedPacketCount;

    const runSummary = summarizeDocuments(runDocuments);
    packetCount += runPacketCount;
    mergeSummary(totals, runSummary);
    const run = {
      runId: rec.sprintId,
      workstreamId: rec.workstreamId ?? null,
      workstreamName: ws?.name ?? null,
      mode: runMode,
      runKind: rec.runKind ?? null,
      label: rec.name ?? rec.label ?? rec.runKind ?? null,
      status: rec.status ?? null,
      createdAt: rec.createdAt ?? null,
      updatedAt: rec.updatedAt ?? null,
      packetCount: runPacketCount,
      documents: runDocuments,
      summary: runSummary,
    };
    runs.push(run);

    if (runMode) {
      if (!byMode[runMode]) {
        byMode[runMode] = { mode: runMode, runs: 0, packets: 0, documents: [], summary: emptySummary() };
      }
      byMode[runMode].runs += 1;
      byMode[runMode].packets += runPacketCount;
      byMode[runMode].documents.push(...runDocuments);
      mergeSummary(byMode[runMode].summary, runSummary);
    }
    const wsKey = rec.workstreamId || "(standalone)";
    if (!byWorkstream[wsKey]) {
      byWorkstream[wsKey] = {
        workstreamId: rec.workstreamId ?? null,
        workstreamName: ws?.name ?? null,
        mode: runMode,
        runs: 0,
        packets: 0,
        documents: [],
        runIds: [],
        summary: emptySummary(),
      };
    }
    byWorkstream[wsKey].runs += 1;
    byWorkstream[wsKey].packets += runPacketCount;
    byWorkstream[wsKey].documents.push(...runDocuments);
    byWorkstream[wsKey].runIds.push(rec.sprintId);
    mergeSummary(byWorkstream[wsKey].summary, runSummary);

    for (const doc of runDocuments) {
      const key = doc.template?.id && doc.template?.version
        ? `${doc.template.id}@${doc.template.version}`
        : "(no-template)";
      if (!byTemplate[key]) {
        byTemplate[key] = {
          ref: key,
          templateId: doc.template?.id ?? null,
          templateVersion: doc.template?.version ?? null,
          templateDigest: doc.template?.digest ?? null,
          modes: [],
          runIds: [],
          documents: [],
          summary: emptySummary(),
        };
      }
      const bucket = byTemplate[key];
      if (runMode && !bucket.modes.includes(runMode)) bucket.modes.push(runMode);
      if (!bucket.runIds.includes(rec.sprintId)) bucket.runIds.push(rec.sprintId);
      bucket.documents.push(doc);
      mergeSummary(bucket.summary, summarizeDocuments([doc]));
    }
  }

  for (const bucket of Object.values(byTemplate)) {
    bucket.documents = bucket.documents.slice(0, 200);
  }

  return {
    schema: DOCUMENT_LEDGER_SCHEMA,
    generatedAt: Date.now(),
    filters: {
      workstreamId: wsFilter,
      mode: modeFilter,
      template: templateFilter,
      status: statusFilter,
      action: actionFilter,
      sprintId: sprintFilter,
      packetId: packetFilter,
    },
    count: {
      workstreams: new Set(runs.map((run) => run.workstreamId).filter(Boolean)).size,
      runs: runs.length,
      packets: packetCount,
      documents: totals.total,
    },
    summary: totals,
    byMode,
    byWorkstream,
    runs,
    byTemplate,
  };
}

const SUMMARY_KEYS = [
  "total", "present", "missing", "invalid", "pending", "unverified", "notApplicable", "unknown",
  "required", "requiredPresent", "requiredMissing", "requiredClosedByCanceled", "autoDrafted",
  "autoDraftVerifyPassed", "autoDraftVerifyFailed", "autoDraftVerifyPending",
  "templateDrift", "templateDeprecated", "actionable", "pendingActive", "pendingStalled",
];

const ACTION_PRIORITY = {
  fix_document: 0,
  migrate_instance: 1,
  upgrade_template: 2,
  inspect_registry_integrity: 3,
  produce_document: 4,
  complete_document: 5,
  inspect_document_state: 6,
  recover_packet: 7,
};

function compactSummary(summary = {}) {
  const out = {};
  for (const key of SUMMARY_KEYS) out[key] = Number(summary?.[key] ?? 0);
  out.remediationCounts = isPlainObject(summary?.remediationCounts) ? { ...summary.remediationCounts } : {};
  out.pendingByPacketStatus = isPlainObject(summary?.pendingByPacketStatus) ? { ...summary.pendingByPacketStatus } : {};
  out.notApplicableByPacketStatus = isPlainObject(summary?.notApplicableByPacketStatus) ? { ...summary.notApplicableByPacketStatus } : {};
  return out;
}

/** Compact view of the runtime ledger for the object-library read model. */
export function summarizeDocumentLedgerForObjects(ledger, { actionableLimit = 60 } = {}) {
  if (!ledger || typeof ledger !== "object") return null;
  const byMode = {};
  for (const [modeId, bucket] of Object.entries(ledger.byMode ?? {})) {
    byMode[modeId] = {
      mode: modeId,
      runs: Number(bucket?.runs ?? 0),
      packets: Number(bucket?.packets ?? 0),
      ...compactSummary(bucket?.summary),
    };
  }
  const byWorkstream = {};
  for (const [key, bucket] of Object.entries(ledger.byWorkstream ?? {})) {
    byWorkstream[key] = {
      workstreamId: bucket?.workstreamId ?? null,
      workstreamName: bucket?.workstreamName ?? null,
      mode: bucket?.mode ?? null,
      runs: Number(bucket?.runs ?? 0),
      packets: Number(bucket?.packets ?? 0),
      ...compactSummary(bucket?.summary),
    };
  }
  const byTemplate = {};
  for (const [ref, bucket] of Object.entries(ledger.byTemplate ?? {})) {
    byTemplate[ref] = {
      ref,
      templateId: bucket?.templateId ?? null,
      templateVersion: bucket?.templateVersion ?? null,
      templateDigest: bucket?.templateDigest ?? null,
      modes: Array.isArray(bucket?.modes) ? [...bucket.modes] : [],
      runs: Array.isArray(bucket?.runIds) ? bucket.runIds.length : 0,
      ...compactSummary(bucket?.summary),
    };
  }
  const actionables = [];
  for (const run of Array.isArray(ledger.runs) ? ledger.runs : []) {
    for (const doc of Array.isArray(run?.documents) ? run.documents : []) {
      if (!doc?.remediation || doc.remediation.action === "recover_packet") continue;
      actionables.push({
        sprintId: run.runId ?? null,
        workstreamId: run.workstreamId ?? null,
        workstreamName: run.workstreamName ?? null,
        mode: run.mode ?? null,
        packetId: doc.packetId ?? null,
        packetTitle: doc.packetTitle ?? null,
        packetStatus: doc.packetStatus ?? null,
        documentId: doc.documentId ?? null,
        title: doc.title ?? doc.documentId ?? null,
        stage: doc.stage ?? null,
        scope: doc.scope ?? "packet",
        required: Boolean(doc.required),
        status: doc.status ?? "unknown",
        template: doc.template?.id && doc.template?.version ? `${doc.template.id}@${doc.template.version}` : null,
        path: doc.path ?? null,
        remediation: doc.remediation,
        objectIssues: Array.isArray(doc.object?.issues) ? doc.object.issues : [],
        templateDrift: doc.templateDrift ?? null,
        templateDeprecation: doc.templateDeprecation ?? null,
      });
    }
  }
  actionables.sort((a, b) => (
    (ACTION_PRIORITY[a.remediation?.action] ?? 99) - (ACTION_PRIORITY[b.remediation?.action] ?? 99)
    || String(a.sprintId ?? "").localeCompare(String(b.sprintId ?? ""))
    || String(a.packetId ?? "").localeCompare(String(b.packetId ?? ""))
    || String(a.documentId ?? "").localeCompare(String(b.documentId ?? ""))
  ));
  return {
    schema: DOCUMENT_LEDGER_SCHEMA,
    generatedAt: ledger.generatedAt ?? null,
    count: ledger.count ?? null,
    summary: compactSummary(ledger.summary),
    byMode,
    byWorkstream,
    byTemplate,
    actionables: actionables.slice(0, actionableLimit),
    actionableTotal: actionables.length,
  };
}

export default { DOCUMENT_LEDGER_SCHEMA, buildDocumentLedger, summarizeDocumentLedgerForObjects };
