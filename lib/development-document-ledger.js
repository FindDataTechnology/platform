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

function readRegistryDigests(repoRoot, cache) {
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
        if (isPlainObject(entry) && typeof entry.digest === "string") map.set(`${id}@${version}`, entry.digest);
      }
    }
  } catch {
    map = null;
  }
  cache.set(key, map);
  return map;
}

function summarizeDocuments(documents = []) {
  const docs = Array.isArray(documents) ? documents : [];
  const counts = { present: 0, missing: 0, invalid: 0, pending: 0, unverified: 0, not_applicable: 0, unknown: 0 };
  for (const doc of docs) {
    const status = String(doc?.status ?? "unknown");
    counts[status] = (counts[status] ?? 0) + 1;
  }
  const required = docs.filter((doc) => doc.required && doc.status !== "not_applicable");
  const autoDrafted = docs.filter((doc) => doc.autoDrafted);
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
    autoDrafted: autoDrafted.length,
    autoDraftVerifyPassed: docs.filter((doc) => doc.verification?.status === "passed").length,
    autoDraftVerifyFailed: docs.filter((doc) => doc.verification?.status === "failed").length,
    autoDraftVerifyPending: docs.filter((doc) => doc.autoDrafted && (!doc.verification || doc.verification.status === "pending")).length,
    templateDrift: docs.filter((doc) => Boolean(doc.templateDrift)).length,
  };
}

function mergeSummary(target, source) {
  for (const key of [
    "total", "present", "missing", "invalid", "pending", "unverified", "notApplicable", "unknown",
    "required", "requiredPresent", "requiredMissing", "autoDrafted",
    "autoDraftVerifyPassed", "autoDraftVerifyFailed", "autoDraftVerifyPending", "templateDrift",
  ]) {
    target[key] = (target[key] ?? 0) + (source[key] ?? 0);
  }
  return target;
}

function emptySummary() {
  return summarizeDocuments([]);
}

function templateDriftOf(doc, registryDigests) {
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
  const registryDigest = registryDigests?.get(`${pin.id}@${pin.version}`) ?? null;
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
} = {}) {
  const wsFilter = typeof workstreamId === "string" && workstreamId.trim() ? workstreamId.trim() : null;
  const modeFilter = typeof mode === "string" && mode.trim() ? mode.trim() : null;
  const templateFilter = typeof template === "string" && template.trim() ? template.trim() : null;
  const workstreams = listWorkstreams({ dispatchDir });
  const wsMap = new Map(workstreams.map((ws) => [ws.id, ws]));
  const registryCache = new Map();
  const records = listSprintRecords({ dir: sprintDir, env })
    .filter((rec) => rec && rec.sprintId)
    .filter((rec) => !wsFilter || rec.workstreamId === wsFilter)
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
    const registryDigests = readRegistryDigests(ws?.repo ?? rec.repoRoot ?? null, registryCache);
    const packets = Array.isArray(rec.packets) ? rec.packets : [];
    const runDocuments = [];
    let runPacketCount = 0;

    for (const packet of packets) {
      runPacketCount += 1;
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
          status: raw.status ?? "unknown",
          detail: raw.detail ?? null,
          autoDrafted,
          ...(autoDrafted && verification ? { verification: { status: verification.status ?? null, command: verification.command ?? null } } : {}),
          ...(raw.object ? {
            object: {
              id: raw.object.id ?? null,
              title: raw.object.title ?? null,
              status: raw.object.status ?? null,
              template: raw.object.template ?? null,
              errors: Array.isArray(raw.object.errors) ? raw.object.errors.map((e) => e?.code ?? e?.message ?? String(e)).slice(0, 5) : [],
            },
          } : {}),
          templateDrift: templateDriftOf(raw, registryDigests),
        };
        runDocuments.push(doc);
      }
    }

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
      if (doc.mode === undefined && runMode && !bucket.modes.includes(runMode)) bucket.modes.push(runMode);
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

export default { DOCUMENT_LEDGER_SCHEMA, buildDocumentLedger };
