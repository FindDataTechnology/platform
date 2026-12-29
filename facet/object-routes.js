// Object documents read face (object template / object instance mechanism).
//
// The FACET page is a live projection of the object store, not a rendered
// one-off report: templates are immutable packages addressed by id@version with
// a tree digest, instances pin {id, version, digest} and carry blocks + change
// log, and mode document plans pin the templates they expect. Reading on every
// request means a published template version or upgraded instance is visible
// immediately, with its version history and integrity report.
//
// Store resolution order (first existing registry wins):
//   1. FACET_OBJECTS_ROOT (configured runtime store)
//   2. <DATA_ROOT>/objects (writable runtime overlay, seeded when present)
//   3. bundled <repo>/objects (shipped read-only seed)
//
// Anonymous GET only: no writes, no generation, no model turn. Public read CORS
// mirrors the domains/abilities read model.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Router } from "express";
import {
  ObjectError,
  listTemplates,
  planMode,
  resolveTemplate,
  validateInstanceData,
  loadSkillCatalog,
} from "../lib/object-templates/store.js";
import { readDomainsCatalogText } from "../lib/domains-catalog.js";
import { buildSkillReadiness } from "./skill-readiness.js";
import { buildDocumentLedger, summarizeDocumentLedgerForObjects } from "../lib/development-document-ledger.js";

export const OBJECT_DOCUMENTS_SCHEMA = "facet-object-documents/1";
export const OBJECT_DOCUMENT_SCHEMA = "facet-object-document/1";
export const DEFAULT_OBJECTS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "objects",
);

/** Resolve the active object store root. Keeps the reason visible rather than
 *  silently falling back when an explicitly configured store is missing. */
export function resolveObjectsRoot({
  env = process.env,
  dataRoot = null,
  fallbackDir = DEFAULT_OBJECTS_DIR,
} = {}) {
  const explicit = String(env?.FACET_OBJECTS_ROOT ?? "").trim();
  if (explicit) return { dir: path.resolve(explicit), source: "configured" };
  const runtimeDir = dataRoot ? path.join(dataRoot, "objects") : null;
  if (runtimeDir && fs.existsSync(path.join(runtimeDir, "registry", "index.json"))) {
    return { dir: runtimeDir, source: "runtime" };
  }
  return { dir: fallbackDir, source: "builtin" };
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function compactErrors(errors = []) {
  return errors.map((e) => ({
    code: e.code || "ERROR",
    message: e.message || String(e),
    ...(e.path ? { path: e.path } : {}),
  }));
}

function countByStatus(items = [], key = "status") {
  const out = {};
  for (const item of items) {
    const status = typeof item?.[key] === "string" ? item[key] : "unknown";
    out[status] = (out[status] || 0) + 1;
  }
  return out;
}

const TRIAGE_KINDS = new Set(["platform-property", "external-service", "skill-gap", "planned"]);

function loadSkillCoverage(dir) {
  const file = path.join(dir, "skill-coverage.json");
  const empty = { present: false, report: null, triageByKey: new Map(), error: null, file };
  if (!fs.existsSync(file)) return empty;
  try {
    const report = readJsonFile(file);
    const triageByKey = new Map();
    for (const entry of Array.isArray(report?.triageEntries) ? report.triageEntries : []) {
      if (!entry || typeof entry.solutionId !== "string" || typeof entry.capabilityId !== "string") continue;
      triageByKey.set(`${entry.solutionId}:${entry.capabilityId}`, entry);
    }
    return { present: true, report, triageByKey, error: null, file };
  } catch (err) {
    return { ...empty, error: String(err?.message || err) };
  }
}

function summarizeInstanceSkillCoverage(data, coverage) {
  if (!data || data.kind !== "capability-solution") return null;
  const caps = Array.isArray(data.blocks?.capabilities) ? data.blocks.capabilities : [];
  const unboundByKind = {};
  const triageEntries = [];
  let bound = 0;
  let unregistered = 0;
  for (const cap of caps) {
    if (!cap || typeof cap !== "object") continue;
    const skills = Array.isArray(cap.skills) ? cap.skills.filter((x) => typeof x === "string" && x) : [];
    const toolkits = Array.isArray(cap.toolkits) ? cap.toolkits.filter((x) => typeof x === "string" && x) : [];
    if (skills.length || toolkits.length) {
      bound++;
      continue;
    }
    const triage = coverage?.triageByKey?.get(`${data.id}:${cap.id}`);
    const kind = triage && TRIAGE_KINDS.has(triage.kind) ? triage.kind : "unregistered";
    if (kind === "unregistered") unregistered++;
    unboundByKind[kind] = (unboundByKind[kind] || 0) + 1;
    triageEntries.push({
      capabilityId: cap.id,
      capabilitySummary: typeof cap.summary === "string" ? cap.summary : "",
      status: cap.status || null,
      kind,
      reason: kind === "unregistered" ? "" : String(triage.reason || ""),
    });
  }
  return {
    capabilities: caps.length,
    bound,
    unbound: caps.length - bound,
    unboundByKind,
    unregistered,
    triageEntries,
  };
}

function normalizeSkillEntry(entry) {
  if (typeof entry === "string") {
    return { id: entry, name: entry, description: "", sources: [], mcpServers: [], mcpTools: [], mcpToolsByServer: {} };
  }
  const id = entry?.id;
  if (typeof id !== "string" || !id) return null;
  const strings = (value) => (Array.isArray(value) ? value.filter((x) => typeof x === "string" && x) : []);
  const mcpToolsByServer = {};
  if (entry.mcpToolsByServer && typeof entry.mcpToolsByServer === "object" && !Array.isArray(entry.mcpToolsByServer)) {
    for (const [server, tools] of Object.entries(entry.mcpToolsByServer)) {
      if (!server || !Array.isArray(tools)) continue;
      const clean = [...new Set(strings(tools))].sort();
      if (clean.length) mcpToolsByServer[server] = clean;
    }
  }
  const out = {
    id,
    name: typeof entry.name === "string" && entry.name ? entry.name : id,
    description: typeof entry.description === "string" ? entry.description : "",
    sources: strings(entry.sources),
    mcpServers: strings(entry.mcpServers),
    mcpTools: strings(entry.mcpTools),
    mcpToolsByServer,
  };
  if (typeof entry.packId === "string" && entry.packId) out.packId = entry.packId;
  if (typeof entry.packName === "string" && entry.packName) out.packName = entry.packName;
  return out;
}

function summarizeSkillCatalog(raw) {
  const skills = (Array.isArray(raw?.skills) ? raw.skills : []).map(normalizeSkillEntry).filter(Boolean);
  const toolkits = Array.isArray(raw?.toolkits) ? raw.toolkits : [];
  const serverSet = new Set();
  const toolSet = new Set();
  let withMcpServers = 0;
  let withMcpTools = 0;
  let mcpToolRefs = 0;
  for (const s of skills) {
    if (s.mcpServers.length) withMcpServers++;
    if (s.mcpTools.length) withMcpTools++;
    mcpToolRefs += s.mcpTools.length;
    for (const v of s.mcpServers) serverSet.add(v);
    for (const v of s.mcpTools) toolSet.add(v);
  }
  return {
    byId: new Map(skills.map((s) => [s.id, s])),
    skills,
    summary: {
      schema: raw.schema,
      generatedAt: raw.generatedAt || null,
      skills: skills.length,
      toolkits: toolkits.length,
      withMcpServers,
      uniqueMcpServers: serverSet.size,
      withMcpTools,
      uniqueMcpTools: toolSet.size,
      mcpToolRefs,
    },
  };
}

function loadSkillCatalogSummary(dir) {
  try {
    const catalog = loadSkillCatalog(dir);
    return catalog ? summarizeSkillCatalog(catalog.raw) : null;
  } catch {
    return null;
  }
}

function summarizeSkillBindings(capabilities = []) {
  const skills = new Set();
  const toolkits = new Set();
  let capabilitiesWithSkills = 0;
  let skillBindings = 0;
  let toolkitBindings = 0;
  for (const cap of capabilities) {
    if (!cap || typeof cap !== "object") continue;
    const capSkills = Array.isArray(cap.skills) ? cap.skills.filter((x) => typeof x === "string" && x) : [];
    const capToolkits = Array.isArray(cap.toolkits) ? cap.toolkits.filter((x) => typeof x === "string" && x) : [];
    if (capSkills.length) capabilitiesWithSkills++;
    skillBindings += capSkills.length;
    toolkitBindings += capToolkits.length;
    for (const sk of capSkills) skills.add(sk);
    for (const tk of capToolkits) toolkits.add(tk);
  }
  return {
    capabilitiesWithSkills,
    skillBindings,
    toolkitBindings,
    boundSkills: [...skills].sort(),
    boundToolkits: [...toolkits].sort(),
  };
}

function summarizeBlocks(blocks = {}) {
  if (!blocks || typeof blocks !== "object") return {};
  const capabilities = Array.isArray(blocks.capabilities) ? blocks.capabilities : [];
  const profiles = Array.isArray(blocks.profiles) ? blocks.profiles : [];
  const evidence = Array.isArray(blocks.evidence) ? blocks.evidence : [];
  const gaps = Array.isArray(blocks.gaps) ? blocks.gaps : [];
  const nextSteps = Array.isArray(blocks.next_steps) ? blocks.next_steps : [];
  const decisions = Array.isArray(blocks.decisions) ? blocks.decisions : [];
  const skills = summarizeSkillBindings(capabilities);
  return {
    capabilities: capabilities.length,
    capabilityStatuses: countByStatus(capabilities),
    capabilitiesWithSkills: skills.capabilitiesWithSkills,
    capabilitySkillBindings: skills.skillBindings,
    capabilityToolkitBindings: skills.toolkitBindings,
    boundSkills: skills.boundSkills,
    boundToolkits: skills.boundToolkits,
    profiles: profiles.length,
    evidence: evidence.length,
    evidenceStatuses: countByStatus(evidence),
    gaps: gaps.length,
    nextSteps: nextSteps.length,
    decisions: decisions.length,
  };
}

function domainCatalogEntries({ webDist = null, env = process.env } = {}) {
  const fallbackFile = webDist ? path.join(webDist, "domains.json") : null;
  const catalog = readDomainsCatalogText({ env, fallbackFile });
  const map = new Map();
  const list = [];
  for (const d of catalog?.data?.domains ?? []) {
    if (!d?.id) continue;
    const info = {
      id: d.id,
      label: d.label || d.id,
      labelEn: d.label_en || d.label || d.id,
      line: d.line || null,
      lineLabel: d.lineLabel || null,
    };
    map.set(d.id, info);
    list.push(info);
  }
  return { map, list };
}

function domainLabelMap({ webDist = null, env = process.env } = {}) {
  return domainCatalogEntries({ webDist, env }).map;
}

function summarizeTemplateEntry(dir, entry) {
  const base = {
    id: entry.id,
    version: entry.version,
    digest: entry.digest,
    objectType: entry.objectType,
    kind: entry.kind,
    title: entry.title,
    status: entry.status || "active",
    latest: entry.latest === true,
    fileCount: entry.fileCount ?? null,
    replacedBy: entry.replacedBy || null,
  };
  try {
    const t = resolveTemplate(dir, `${entry.id}@${entry.version}`);
    return {
      ...base,
      description: t.manifest.description ?? "",
      checks: t.manifest.checks ?? [],
      views: (t.manifest.views ?? []).map((v) => ({ id: v.id, title: v.title ?? v.id, renderer: v.renderer })),
      integrity: { ok: true, errors: [], warnings: [] },
    };
  } catch (err) {
    return {
      ...base,
      integrity: {
        ok: false,
        errors: [{ code: err instanceof ObjectError ? err.code : "TEMPLATE_UNAVAILABLE", message: String(err?.message || err) }],
        warnings: [],
      },
    };
  }
}

function loadInstanceRecord(root, name, coverage = null) {
  const dir = path.join(root, "instances", name);
  const file = path.join(dir, "instance.json");
  let data;
  try {
    data = readJsonFile(file);
  } catch (err) {
    return {
      id: name,
      title: name,
      error: `instance.json unreadable: ${err?.message || err}`,
      integrity: { ok: false, errors: [{ code: "INSTANCE_FILE_UNREADABLE", message: String(err?.message || err) }], warnings: [] },
    };
  }
  let report = null;
  try {
    report = validateInstanceData(root, data, dir, { checkRefs: false });
  } catch (err) {
    report = {
      ok: false,
      errors: [{ code: err instanceof ObjectError ? err.code : "INSTANCE_VALIDATION_FAILED", message: String(err?.message || err) }],
      warnings: [],
      checks: [],
    };
  }
  const templateState = report?.template
    ? {
        status: report.template.entry?.status || "active",
        latest: report.template.entry?.status !== "deprecated",
        replacedBy: report.template.replacedBy || null,
      }
    : null;
  return {
    id: data.id || name,
    ref: data.version ? `${data.id || name}@${data.version}` : (data.id || name),
    slug: name,
    title: data.title || data.id || name,
    version: data.version || null,
    status: data.status || "unknown",
    owner: data.owner || null,
    objectType: data.objectType || null,
    kind: data.kind || null,
    domain: typeof data.domain === "string" ? data.domain : null,
    pack: typeof data.pack === "string" ? data.pack : null,
    template: data.template || null,
    templateState,
    mode: data.mode || null,
    summary: typeof data.blocks?.summary === "string" ? data.blocks.summary : "",
    stats: summarizeBlocks(data.blocks),
    integrity: {
      ok: report?.ok === true || report?.ok === undefined ? true : false,
      errors: compactErrors(report?.errors),
      warnings: compactErrors(report?.warnings),
      checks: report?.checks || [],
    },
    changelogCount: Array.isArray(data.changelog) ? data.changelog.length : 0,
    skillCoverage: summarizeInstanceSkillCoverage(data, coverage),
    raw: data,
  };
}

function listInstanceNames(root) {
  const dir = path.join(root, "instances");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => fs.existsSync(path.join(dir, name, "instance.json")))
    .sort();
}

function listModePlans(root) {
  const dir = path.join(root, "modes");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      const file = path.join(dir, name);
      try {
        const text = readJsonFile(file);
        const plan = planMode(root, file);
        return {
          id: plan.modeId,
          file: path.relative(root, file),
          description: text.description || "",
          documents: plan.documents,
          integrity: { ok: true, errors: [] },
        };
      } catch (err) {
        return {
          id: name.replace(/\.json$/, ""),
          file: path.relative(root, file),
          description: "",
          documents: [],
          integrity: { ok: false, errors: [{ code: err instanceof ObjectError ? err.code : "MODE_PLAN_INVALID", message: String(err?.message || err) }] },
        };
      }
    });
}

function modeDocumentCoverage(mode, instances, domainList) {
  const documents = Array.isArray(mode.documents) ? mode.documents : [];
  const coverageDocs = documents.map((doc) => {
    const scoped = (doc.scope || "packet") === "domain";
    if (!scoped) return { id: doc.id, title: doc.title, kind: doc.kind, scope: doc.scope || "packet", required: doc.required !== false, status: "not_domain_scoped", items: [] };
    const items = [];
    for (const domain of domainList) {
      const candidates = instances.filter((inst) => inst.kind === doc.kind && inst.domain === domain.id);
      if (candidates.length === 0) {
        items.push({ domainId: domain.id, label: domain.label, status: "missing", instanceId: null, version: null });
        continue;
      }
      const scored = candidates.map((inst) => ({
        inst,
        templateMatches: inst.template?.id === doc.template?.id
          && inst.template?.version === doc.template?.version
          && inst.template?.digest === doc.template?.digest,
      }));
      scored.sort((a, b) => Number(Boolean(b.inst.integrity?.ok)) - Number(Boolean(a.inst.integrity?.ok)) || Number(b.templateMatches) - Number(a.templateMatches));
      const best = scored[0];
      let status = "ok";
      if (!best.inst.integrity?.ok) status = "invalid";
      else if (!best.templateMatches) status = "template_mismatch";
      items.push({
        domainId: domain.id,
        label: domain.label,
        status,
        instanceId: best.inst.ref || best.inst.id,
        version: best.inst.version || null,
      });
    }
    const count = (status) => items.filter((i) => i.status === status).length;
    return {
      id: doc.id,
      title: doc.title,
      kind: doc.kind,
      scope: doc.scope || "packet",
      required: doc.required !== false,
      template: doc.template || null,
      summary: {
        domains: items.length,
        ok: count("ok"),
        missing: count("missing"),
        invalid: count("invalid"),
        templateMismatch: count("template_mismatch"),
      },
      missingDomains: items.filter((i) => i.status === "missing").map((i) => i.domainId),
      items,
    };
  });
  const requiredScoped = coverageDocs.filter((d) => d.required && d.status !== "not_domain_scoped");
  const total = (key) => requiredScoped.reduce((n, d) => n + (d.summary?.[key] || 0), 0);
  return {
    summary: {
      domains: domainList.length,
      requiredDocuments: requiredScoped.length,
      ok: total("ok"),
      missing: total("missing"),
      invalid: total("invalid"),
      templateMismatch: total("templateMismatch"),
    },
    documents: coverageDocs,
    ok: requiredScoped.every((d) => d.summary.ok === d.summary.domains),
  };
}

function readinessSummary(boundSkills, readinessResult) {
  const out = { bound: 0, ready: 0, partial: 0, missing: 0, none: 0, unverified: 0 };
  for (const skillId of boundSkills || []) {
    out.bound++;
    const status = readinessResult?.bySkill?.get(skillId)?.status;
    if (status && Object.hasOwn(out, status)) out[status]++;
    else out.unverified++;
  }
  return out;
}

function attachModeCoverage(mode, instances, domainList) {
  const hasScopedDocument = (mode.documents || []).some((d) => (d.scope || "packet") === "domain");
  if (!hasScopedDocument) return mode;
  return { ...mode, coverage: modeDocumentCoverage(mode, instances, domainList) };
}

/** Build the list read model from an object store root. */
export function buildObjectLibrary({
  dir = DEFAULT_OBJECTS_DIR,
  source = "builtin",
  env = process.env,
  webDist = null,
  installedPacks = [],
  runtimeDocuments = null,
} = {}) {
  const registryFile = path.join(dir, "registry", "index.json");
  if (!fs.existsSync(registryFile)) {
    const err = new Error("objects store unavailable");
    err.code = "OBJECTS_STORE_UNAVAILABLE";
    err.detail = `missing registry at ${path.relative(path.dirname(dir), registryFile)}`;
    throw err;
  }
  let templatesRaw;
  try {
    templatesRaw = listTemplates(dir);
  } catch (err) {
    const wrapped = new Error(err?.message || String(err));
    wrapped.code = err instanceof ObjectError ? err.code : "OBJECTS_REGISTRY_INVALID";
    throw wrapped;
  }
  const templates = templatesRaw.map((entry) => summarizeTemplateEntry(dir, entry));
  const skillCatalogSnapshot = loadSkillCatalogSummary(dir);
  const skillCatalog = skillCatalogSnapshot?.summary ?? null;
  const readinessResult = skillCatalogSnapshot ? buildSkillReadiness(skillCatalogSnapshot.skills, installedPacks) : null;
  const skillRuntime = readinessResult?.summary ?? null;
  const dependencySummary = (rec) => {
    const servers = new Set();
    const tools = new Set();
    let missingSkills = 0;
    for (const skillId of rec.stats?.boundSkills || []) {
      const entry = skillCatalogSnapshot?.byId.get(skillId);
      if (!entry) { missingSkills++; continue; }
      for (const s of entry.mcpServers) servers.add(s);
      for (const t of entry.mcpTools) tools.add(t);
    }
    return { mcpServers: [...servers].sort(), mcpTools: [...tools].sort(), missingSkills };
  };
  const domainCatalog = domainCatalogEntries({ webDist, env });
  const domains = domainCatalog.map;
  const skillCoverageFile = loadSkillCoverage(dir);
  const instances = listInstanceNames(dir).map((name) => {
    const rec = loadInstanceRecord(dir, name, skillCoverageFile);
    const domainInfo = rec.domain ? domains.get(rec.domain) || null : null;
    const { raw, ...summary } = rec;
    return {
      ...summary,
      skillDependencies: dependencySummary(rec),
      skillReadiness: readinessSummary(rec.stats?.boundSkills, readinessResult),
      domainLabel: domainInfo?.label || rec.domain || null,
      domainLabelEn: domainInfo?.labelEn || rec.domain || null,
      line: domainInfo?.line || null,
      lineLabel: domainInfo?.lineLabel || null,
    };
  });
  // Keep capability solutions first and deterministic, followed by other kinds.
  instances.sort((a, b) => {
    const ak = a.kind === "capability-solution" ? 0 : 1;
    const bk = b.kind === "capability-solution" ? 0 : 1;
    if (ak !== bk) return ak - bk;
    if (ak === 0 && Boolean(a.domain) !== Boolean(b.domain)) return a.domain ? -1 : 1;
    if ((a.domain || "") !== (b.domain || "")) return String(a.domain || "").localeCompare(String(b.domain || ""));
    return String(a.title || a.id).localeCompare(String(b.title || b.id));
  });
  const byKind = {};
  for (const inst of instances) byKind[inst.kind || "unknown"] = (byKind[inst.kind || "unknown"] || 0) + 1;
  const capabilityInstances = instances.filter((i) => i.kind === "capability-solution");
  const domainInstances = capabilityInstances.filter((i) => Boolean(i.domain));
  const rollup = (list) => {
    const statuses = {};
    let atoms = 0;
    let profiles = 0;
    let evidence = 0;
    let gaps = 0;
    for (const inst of list) {
      const st = inst.stats?.capabilityStatuses || {};
      for (const [k, v] of Object.entries(st)) statuses[k] = (statuses[k] || 0) + v;
      atoms += inst.stats?.capabilities || 0;
      profiles += inst.stats?.profiles || 0;
      evidence += inst.stats?.evidence || 0;
      gaps += inst.stats?.gaps || 0;
    }
    return { atoms, statuses, profiles, evidence, gaps };
  };
  const capabilityRollup = rollup(capabilityInstances);
  const domainRollup = rollup(domainInstances);
  const skillRollup = (list) => {
    const boundSkills = new Set();
    const boundToolkits = new Set();
    let capabilitiesWithSkills = 0;
    let skillBindings = 0;
    let toolkitBindings = 0;
    for (const inst of list) {
      for (const sk of inst.stats?.boundSkills || []) boundSkills.add(sk);
      for (const tk of inst.stats?.boundToolkits || []) boundToolkits.add(tk);
      capabilitiesWithSkills += inst.stats?.capabilitiesWithSkills || 0;
      skillBindings += inst.stats?.capabilitySkillBindings || 0;
      toolkitBindings += inst.stats?.capabilityToolkitBindings || 0;
    }
    return { capabilitiesWithSkills, skillBindings, toolkitBindings, uniqueSkills: boundSkills.size, uniqueToolkits: boundToolkits.size };
  };
  const capabilitySkillRollup = skillRollup(capabilityInstances);
  const domainSkillRollup = skillRollup(domainInstances);
  const coverageInstances = domainInstances.filter((inst) => inst.skillCoverage);
  const coverageTriageKinds = {};
  let coverageCapabilities = 0;
  let coverageBound = 0;
  let coverageUnbound = 0;
  let coverageUnregistered = 0;
  for (const inst of coverageInstances) {
    const sc = inst.skillCoverage;
    coverageCapabilities += sc.capabilities;
    coverageBound += sc.bound;
    coverageUnbound += sc.unbound;
    coverageUnregistered += sc.unregistered;
    for (const [kind, count] of Object.entries(sc.unboundByKind || {})) {
      coverageTriageKinds[kind] = (coverageTriageKinds[kind] || 0) + count;
    }
  }
  const coverageSummary = {
    solutions: coverageInstances.length,
    capabilities: coverageCapabilities,
    bound: coverageBound,
    unbound: coverageUnbound,
    unregistered: coverageUnregistered,
    triageKinds: coverageTriageKinds,
  };
  const fileSummary = skillCoverageFile.report?.summary || null;
  const coverageConsistent = Boolean(
    skillCoverageFile.present
    && fileSummary
    && Number(fileSummary.capabilities) === coverageCapabilities
    && Number(fileSummary.bound) === coverageBound
    && Number(fileSummary.unbound) === coverageUnbound
    && coverageUnregistered === 0
  );
  const skillCoverage = {
    present: skillCoverageFile.present,
    schema: skillCoverageFile.report?.schema || null,
    generatedAt: skillCoverageFile.report?.catalog?.generatedAt || null,
    error: skillCoverageFile.error,
    consistent: coverageConsistent,
    summary: coverageSummary,
  };
  const modeRuntime = runtimeDocuments?.byMode ?? {};
  const modes = listModePlans(dir).map((mode) => {
    const withCoverage = attachModeCoverage(mode, instances, domainCatalog.list);
    const runtime = modeRuntime[mode.id] ?? null;
    return runtime ? { ...withCoverage, runtime } : withCoverage;
  });
  const scopedCoverage = modes.map((m) => (m.coverage ? { modeId: m.id, ...m.coverage.summary, allCovered: m.coverage.ok } : null)).filter(Boolean);
  const uncoveredDomainIds = new Set();
  for (const mode of modes) {
    for (const doc of mode.coverage?.documents || []) {
      if (doc.status === "not_domain_scoped" || doc.required === false) continue;
      for (const item of doc.items || []) {
        if (item.status !== "ok") uncoveredDomainIds.add(item.domainId);
      }
    }
  }
  return {
    ok: true,
    schema: OBJECT_DOCUMENTS_SCHEMA,
    generatedAt: new Date().toISOString(),
    store: { source },
    counts: {
      templates: templates.length,
      activeTemplates: templates.filter((t) => t.status !== "deprecated").length,
      instances: instances.length,
      invalidInstances: instances.filter((i) => !i.integrity?.ok).length,
      byKind,
      capabilityDocuments: capabilityInstances.length,
      domainCapabilityDocuments: domainInstances.length,
      pilotCapabilityDocuments: capabilityInstances.length - domainInstances.length,
      capabilityAtoms: capabilityRollup.atoms,
      capabilityAtomStatuses: capabilityRollup.statuses,
      capabilitiesWithSkills: capabilitySkillRollup.capabilitiesWithSkills,
      capabilitySkillBindings: capabilitySkillRollup.skillBindings,
      capabilityToolkitBindings: capabilitySkillRollup.toolkitBindings,
      uniqueBoundSkills: capabilitySkillRollup.uniqueSkills,
      uniqueBoundToolkits: capabilitySkillRollup.uniqueToolkits,
      domainCapabilityAtoms: domainRollup.atoms,
      domainCapabilityAtomStatuses: domainRollup.statuses,
      domainCapabilitiesWithSkills: domainSkillRollup.capabilitiesWithSkills,
      domainCapabilitySkillBindings: domainSkillRollup.skillBindings,
      domainCapabilityToolkitBindings: domainSkillRollup.toolkitBindings,
      domainUniqueBoundSkills: domainSkillRollup.uniqueSkills,
      skillCatalogSkills: skillCatalog?.skills ?? 0,
      skillCatalogToolkits: skillCatalog?.toolkits ?? 0,
      skillCatalogWithMcpServers: skillCatalog?.withMcpServers ?? 0,
      skillCatalogUniqueMcpServers: skillCatalog?.uniqueMcpServers ?? 0,
      skillCatalogWithMcpTools: skillCatalog?.withMcpTools ?? 0,
      skillCatalogUniqueMcpTools: skillCatalog?.uniqueMcpTools ?? 0,
      skillCatalogMcpToolRefs: skillCatalog?.mcpToolRefs ?? 0,
      skillCoverageSolutions: coverageSummary.solutions,
      skillCoverageCapabilities: coverageSummary.capabilities,
      skillCoverageBound: coverageSummary.bound,
      skillCoverageUnbound: coverageSummary.unbound,
      skillCoverageUnregistered: coverageSummary.unregistered,
      skillRuntimeInstalledPacks: skillRuntime?.installedPacks ?? 0,
      skillRuntimeReady: skillRuntime?.ready ?? 0,
      skillRuntimePartial: skillRuntime?.partial ?? 0,
      skillRuntimeMissing: skillRuntime?.missing ?? 0,
      skillRuntimeNone: skillRuntime?.none ?? 0,
      skillRuntimeMissingServers: skillRuntime?.missingServers ?? 0,
      profiles: capabilityRollup.profiles,
      domainProfiles: domainRollup.profiles,
      evidence: capabilityRollup.evidence,
      domainEvidence: domainRollup.evidence,
      gaps: capabilityRollup.gaps,
      domainGaps: domainRollup.gaps,
      documentPlanModes: modes.length,
      uncoveredDomains: uncoveredDomainIds.size,
      runtimeDocumentRuns: runtimeDocuments?.count?.runs ?? 0,
      runtimeDocuments: runtimeDocuments?.summary?.total ?? 0,
      runtimeDocumentPresent: runtimeDocuments?.summary?.present ?? 0,
      runtimeDocumentRequiredMissing: runtimeDocuments?.summary?.requiredMissing ?? 0,
      runtimeDocumentRequiredClosedByCanceled: runtimeDocuments?.summary?.requiredClosedByCanceled ?? 0,
      runtimeDocumentInvalid: runtimeDocuments?.summary?.invalid ?? 0,
      runtimeDocumentDrift: runtimeDocuments?.summary?.templateDrift ?? 0,
      runtimeDocumentDeprecated: runtimeDocuments?.summary?.templateDeprecated ?? 0,
      runtimeDocumentActionable: runtimeDocuments?.summary?.actionable ?? 0,
    },
    documentCoverage: scopedCoverage,
    skillCatalog,
    skillCoverage,
    skillRuntime,
    templates,
    modes,
    instances,
    ...(runtimeDocuments ? { runtimeDocuments } : {}),
  };
}

/** Build the detail read model for one instance. */
export function buildObjectDocument(id, {
  dir = DEFAULT_OBJECTS_DIR,
  source = "builtin",
  env = process.env,
  webDist = null,
  installedPacks = [],
} = {}) {
  if (!id || typeof id !== "string") return null;
  const safe = path.basename(id);
  if (safe !== id || safe.startsWith(".")) return null;
  const dirs = listInstanceNames(dir);
  let name = null;
  const at = id.lastIndexOf("@");
  const atVersion = at > 0 ? id.slice(at + 1) : null;
  const atId = at > 0 ? id.slice(0, at) : null;
  for (const candidate of dirs) {
    if (candidate === id) { name = candidate; break; }
    try {
      const data = readJsonFile(path.join(dir, "instances", candidate, "instance.json"));
      if (atId && atVersion) {
        if (data?.id === atId && data?.version === atVersion) { name = candidate; break; }
      } else if (data?.id === id) {
        name = candidate;
        break;
      }
    } catch { /* handled as invalid instance in list; keep looking */ }
  }
  if (!name) return null;
  const rec = loadInstanceRecord(dir, name, loadSkillCoverage(dir));
  const data = rec.raw || {};
  let templateDetail = null;
  if (data.template?.id && data.template?.version) {
    try {
      const t = resolveTemplate(dir, `${data.template.id}@${data.template.version}`);
      templateDetail = {
        id: t.id,
        version: t.version,
        digest: t.digest,
        kind: t.manifest.kind,
        title: t.manifest.title,
        description: t.manifest.description || "",
        status: t.entry?.status || "active",
        latest: !t.deprecated,
        replacedBy: t.replacedBy || null,
        checks: t.manifest.checks || [],
        views: (t.manifest.views || []).map((v) => ({ id: v.id, title: v.title ?? v.id, renderer: v.renderer })),
        blocksSchema: t.blocksSchema,
        prompt: fs.existsSync(path.join(t.dir, t.manifest.prompt))
          ? fs.readFileSync(path.join(t.dir, t.manifest.prompt), "utf8")
          : null,
      };
    } catch (err) {
      templateDetail = {
        error: { code: err instanceof ObjectError ? err.code : "TEMPLATE_UNAVAILABLE", message: String(err?.message || err) },
      };
    }
  }
  const domains = domainLabelMap({ webDist, env });
  const domainInfo = rec.domain ? domains.get(rec.domain) || null : null;
  const { raw: _raw, ...summary } = rec;
  const detailSkillCatalog = loadSkillCatalogSummary(dir);
  const detailReadiness = detailSkillCatalog ? buildSkillReadiness(detailSkillCatalog.skills, installedPacks) : null;
  const skillDetails = {};
  const skillReadiness = {};
  for (const skillId of rec.stats?.boundSkills || []) {
    const entry = detailSkillCatalog?.byId.get(skillId);
    skillDetails[skillId] = entry
      ? { ...entry }
      : { id: skillId, name: skillId, description: "", sources: [], mcpServers: [], mcpTools: [], mcpToolsByServer: {}, missing: true };
    if (entry && detailReadiness) {
      const readiness = detailReadiness.bySkill.get(skillId);
      if (readiness) skillReadiness[skillId] = readiness;
    }
  }
  return {
    ok: true,
    schema: OBJECT_DOCUMENT_SCHEMA,
    generatedAt: new Date().toISOString(),
    store: { source },
    skillCatalog: detailSkillCatalog?.summary ?? null,
    skillDetails,
    skillReadiness,
    skillReadinessSummary: readinessSummary(rec.stats?.boundSkills, detailReadiness),
    document: {
      ...summary,
      domainLabel: domainInfo?.label || rec.domain || null,
      domainLabelEn: domainInfo?.labelEn || rec.domain || null,
      line: domainInfo?.line || null,
      lineLabel: domainInfo?.lineLabel || null,
      blocks: data.blocks || {},
      refs: Array.isArray(data.refs) ? data.refs : [],
      changelog: Array.isArray(data.changelog) ? data.changelog : [],
      migrations: Array.isArray(data.migrations) ? data.migrations : [],
      templateDetail,
    },
  };
}

export function registerObjectRoutes(app, {
  dataRoot = null,
  webDist = null,
  env = process.env,
  fallbackDir = DEFAULT_OBJECTS_DIR,
  installedPacksFn = () => [],
} = {}) {
  const router = Router();
  const installedPacksForRequest = () => {
    try {
      const rows = installedPacksFn();
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  };
  const cors = (res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
  };
  const storeForRequest = () => resolveObjectsRoot({ env, dataRoot, fallbackDir });
  const runtimeDocumentsForRequest = () => {
    try {
      return summarizeDocumentLedgerForObjects(buildDocumentLedger({ env }));
    } catch (err) {
      return {
        schema: null,
        error: String(err?.message || err).slice(0, 240),
        summary: null,
        byMode: {},
        byTemplate: {},
        actionables: [],
        actionableTotal: 0,
      };
    }
  };

  router.get("/", (_req, res) => {
    cors(res);
    const { dir, source } = storeForRequest();
    try {
      res.json(buildObjectLibrary({
        dir,
        source,
        env,
        webDist,
        installedPacks: installedPacksForRequest(),
        runtimeDocuments: runtimeDocumentsForRequest(),
      }));
    } catch (err) {
      res.status(503).json({
        ok: false,
        schema: OBJECT_DOCUMENTS_SCHEMA,
        error: err?.code || "OBJECTS_STORE_UNAVAILABLE",
        detail: String(err?.message || err).slice(0, 300),
      });
    }
  });

  router.get("/:id", (req, res) => {
    cors(res);
    const { dir, source } = storeForRequest();
    try {
      const payload = buildObjectDocument(req.params.id, { dir, source, env, webDist, installedPacks: installedPacksForRequest() });
      if (!payload) {
        res.status(404).json({ ok: false, schema: OBJECT_DOCUMENT_SCHEMA, error: "object_document_not_found" });
        return;
      }
      res.json(payload);
    } catch (err) {
      res.status(503).json({
        ok: false,
        schema: OBJECT_DOCUMENT_SCHEMA,
        error: err?.code || "OBJECTS_STORE_UNAVAILABLE",
        detail: String(err?.message || err).slice(0, 300),
      });
    }
  });

  app.use("/api/object-documents", router);
  return { router };
}

export default { registerObjectRoutes, buildObjectLibrary, buildObjectDocument, resolveObjectsRoot };
