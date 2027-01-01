// Tide workflow governance templates.
//
// Templates declare the configurable shape of a mode's workflow (verification,
// release, worktree lifecycle, recovery, preflight). Core safety invariants are
// enforced by the runtime and cannot be disabled by a template or override.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export const WORKFLOW_TEMPLATE_SCHEMA = "tide-workflow-template/1";
export const GOVERNANCE_SCHEMA = "tide-workflow-governance/1";
export const CORE_INVARIANTS = Object.freeze([
  "runtime-owned-state",
  "evidence-transition",
  "worktree-lease",
  "batch-ci-before-release",
  "explicit-release",
]);
export const GOVERNANCE_TEMPLATE_RE = /^([a-z][a-z0-9-]{1,63})@(\d+)$/;
const DEFAULT_TEMPLATE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "workflow-templates");

const PER_PACKET_VALUES = new Set(["none", "targeted", "full"]);
const BATCH_VERIFY_VALUES = new Set(["optional", "required"]);
const RELEASE_MODES = new Set(["manual", "policy", "none"]);
const RECOVERY_GRANULARITIES = new Set(["stage", "packet"]);
const CI_PROVIDERS = new Set(["github-actions", "local", "mock"]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function deepMergePlain(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) return override === undefined ? base : override;
  const out = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    out[key] = isPlainObject(value) && isPlainObject(base[key]) ? deepMergePlain(base[key], value) : value;
  }
  return out;
}

function templateError(code, message, details = null) {
  const err = new Error(message);
  err.code = code;
  if (details) err.details = details;
  return err;
}

export function resolveWorkflowTemplatesDir({ repoRoot = null, dir = null, env = process.env } = {}) {
  if (dir) return path.resolve(dir);
  const fromEnv = env?.FACET_WORKFLOW_TEMPLATES_DIR || env?.TIDE_WORKFLOW_TEMPLATES_DIR;
  if (fromEnv && String(fromEnv).trim()) return path.resolve(String(fromEnv).trim());
  if (repoRoot) {
    const local = path.resolve(String(repoRoot), "workflow-templates");
    if (fs.existsSync(local)) return local;
  }
  return DEFAULT_TEMPLATE_DIR;
}

export function parseTemplateRef(ref) {
  const raw = text(ref);
  const m = GOVERNANCE_TEMPLATE_RE.exec(raw);
  if (!m) return null;
  return { id: m[1], version: Number(m[2]), ref: `${m[1]}@${m[2]}` };
}

export function defaultTemplateRefForStrategy(strategy) {
  if (strategy === "exploration-round") return "exploration@1";
  if (strategy === "batch") return "batch-ci-release@1";
  return "item-ci-release@1";
}

export function loadWorkflowTemplate(ref, { repoRoot = null, dir = null, env = process.env } = {}) {
  const parsed = typeof ref === "string" ? parseTemplateRef(ref) : ref;
  if (!parsed) throw templateError("WORKFLOW_TEMPLATE_INVALID_REF", `invalid workflow template reference: ${ref}`);
  const templatesDir = resolveWorkflowTemplatesDir({ repoRoot, dir, env });
  const file = path.join(templatesDir, `${parsed.id}@${parsed.version}.json`);
  if (!fs.existsSync(file)) {
    throw templateError("WORKFLOW_TEMPLATE_NOT_FOUND", `workflow template not found: ${parsed.ref} (${file})`, { ref: parsed.ref, file });
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw templateError("WORKFLOW_TEMPLATE_INVALID", `cannot parse workflow template ${parsed.ref}: ${err?.message ?? err}`);
  }
  const errors = [];
  if (!isPlainObject(raw)) errors.push("template must be a JSON object");
  if (raw.schema !== WORKFLOW_TEMPLATE_SCHEMA) errors.push(`schema must be ${WORKFLOW_TEMPLATE_SCHEMA}`);
  if (raw.id !== parsed.id) errors.push(`id must be ${parsed.id}`);
  if (Number(raw.version) !== parsed.version) errors.push(`version must be ${parsed.version}`);
  if (!text(raw.description)) errors.push("description must be a non-empty string");
  if (!Array.isArray(raw.invariants)) errors.push("invariants must be an array");
  else {
    for (const invariant of CORE_INVARIANTS) {
      if (!raw.invariants.includes(invariant)) errors.push(`invariants must include core invariant: ${invariant}`);
    }
  }
  const defaults = normalizeGovernanceBody(raw.defaults ?? {}, errors, { prefix: "defaults" });
  if (errors.length) {
    throw templateError("WORKFLOW_TEMPLATE_INVALID", `invalid workflow template ${parsed.ref}: ${errors.join("; ")}`, { ref: parsed.ref, errors });
  }
  return {
    schema: WORKFLOW_TEMPLATE_SCHEMA,
    id: raw.id,
    version: Number(raw.version),
    ref: parsed.ref,
    description: raw.description,
    invariants: [...raw.invariants],
    defaults,
    file,
  };
}

export function listWorkflowTemplates({ repoRoot = null, dir = null, env = process.env } = {}) {
  const templatesDir = resolveWorkflowTemplatesDir({ repoRoot, dir, env });
  let entries = [];
  try { entries = fs.readdirSync(templatesDir); } catch { return { dir: templatesDir, templates: [] }; }
  const templates = [];
  for (const name of entries.filter((n) => n.endsWith(".json") && !n.endsWith(".schema.json")).sort()) {
    const ref = name.replace(/\.json$/, "");
    if (!parseTemplateRef(ref)) continue;
    try {
      const loaded = loadWorkflowTemplate(ref, { repoRoot, dir: templatesDir, env });
      templates.push({ ok: true, ref: loaded.ref, id: loaded.id, version: loaded.version, description: loaded.description, invariants: loaded.invariants, defaults: loaded.defaults });
    } catch (err) {
      templates.push({ ok: false, ref, error: { code: err?.code ?? "WORKFLOW_TEMPLATE_INVALID", message: err?.message ?? String(err) } });
    }
  }
  return { dir: templatesDir, templates };
}

function normalizeGovernanceBody(raw, errors, { prefix = "governance", allowInvariants = false } = {}) {
  if (raw !== undefined && !isPlainObject(raw)) {
    errors.push(`${prefix} must be an object`);
    return {};
  }
  const src = isPlainObject(raw) ? raw : {};
  if (!allowInvariants && src.invariants !== undefined) {
    errors.push(`${prefix}.invariants cannot be overridden; core invariants are enforced by the runtime`);
  }
  const out = {};
  if (src.stateMachine !== undefined) {
    const value = text(src.stateMachine);
    if (!value) errors.push(`${prefix}.stateMachine must be a non-empty string`);
    else out.stateMachine = value;
  }
  if (src.verification !== undefined) {
    if (!isPlainObject(src.verification)) errors.push(`${prefix}.verification must be an object`);
    else {
      const v = {};
      if (src.verification.perPacket !== undefined) {
        const val = text(src.verification.perPacket);
        if (!PER_PACKET_VALUES.has(val)) errors.push(`${prefix}.verification.perPacket must be one of ${[...PER_PACKET_VALUES].join(", ")}`);
        else v.perPacket = val;
      }
      if (src.verification.batch !== undefined) {
        const val = text(src.verification.batch);
        if (!BATCH_VERIFY_VALUES.has(val)) errors.push(`${prefix}.verification.batch must be one of ${[...BATCH_VERIFY_VALUES].join(", ")}`);
        else v.batch = val;
      }
      if (src.verification.ciProvider !== undefined) {
        const val = text(src.verification.ciProvider);
        if (!CI_PROVIDERS.has(val)) errors.push(`${prefix}.verification.ciProvider must be one of ${[...CI_PROVIDERS].join(", ")}`);
        else v.ciProvider = val;
      }
      out.verification = v;
    }
  }
  if (src.release !== undefined) {
    if (!isPlainObject(src.release)) errors.push(`${prefix}.release must be an object`);
    else {
      const r = {};
      if (src.release.mode !== undefined) {
        const val = text(src.release.mode);
        if (!RELEASE_MODES.has(val)) errors.push(`${prefix}.release.mode must be one of ${[...RELEASE_MODES].join(", ")}`);
        else r.mode = val;
      }
      for (const key of ["requiresBatchCi", "requiresApproval", "allowPerPacketLand"]) {
        if (src.release[key] !== undefined) {
          if (typeof src.release[key] !== "boolean") errors.push(`${prefix}.release.${key} must be a boolean`);
          else r[key] = src.release[key];
        }
      }
      if (src.release.allowedCiProviders !== undefined) {
        if (!Array.isArray(src.release.allowedCiProviders)) errors.push(`${prefix}.release.allowedCiProviders must be an array`);
        else {
          const providers = [];
          for (const item of src.release.allowedCiProviders) {
            const val = text(item);
            if (!CI_PROVIDERS.has(val)) errors.push(`${prefix}.release.allowedCiProviders contains unsupported provider: ${val || "(empty)"}`);
            else if (!providers.includes(val)) providers.push(val);
          }
          r.allowedCiProviders = providers;
        }
      }
      out.release = r;
    }
  }
  if (src.worktree !== undefined) {
    if (!isPlainObject(src.worktree)) errors.push(`${prefix}.worktree must be an object`);
    else {
      const w = {};
      for (const key of ["leaseRequired", "cleanupOnTerminal", "orphanSweep"]) {
        if (src.worktree[key] !== undefined) {
          if (typeof src.worktree[key] !== "boolean") errors.push(`${prefix}.worktree.${key} must be a boolean`);
          else w[key] = src.worktree[key];
        }
      }
      if (src.worktree.maxPerRun !== undefined && src.worktree.maxPerRun !== null) {
        const n = Number(src.worktree.maxPerRun);
        if (!Number.isInteger(n) || n < 1 || n > 500) errors.push(`${prefix}.worktree.maxPerRun must be an integer in 1..500 or null`);
        else w.maxPerRun = n;
      }
      out.worktree = w;
    }
  }
  if (src.recovery !== undefined) {
    if (!isPlainObject(src.recovery)) errors.push(`${prefix}.recovery must be an object`);
    else {
      const r = {};
      if (src.recovery.granularity !== undefined) {
        const val = text(src.recovery.granularity);
        if (!RECOVERY_GRANULARITIES.has(val)) errors.push(`${prefix}.recovery.granularity must be one of ${[...RECOVERY_GRANULARITIES].join(", ")}`);
        else r.granularity = val;
      }
      for (const key of ["reusePassedStages", "resetPacketOnFailure"]) {
        if (src.recovery[key] !== undefined) {
          if (typeof src.recovery[key] !== "boolean") errors.push(`${prefix}.recovery.${key} must be a boolean`);
          else r[key] = src.recovery[key];
        }
      }
      out.recovery = r;
    }
  }
  if (src.preflight !== undefined) {
    if (!isPlainObject(src.preflight)) errors.push(`${prefix}.preflight must be an object`);
    else {
      const p = {};
      for (const key of ["enabled", "requireBlueprintStory", "requireAcceptance", "requireCleanWorktree"]) {
        if (src.preflight[key] !== undefined) {
          if (typeof src.preflight[key] !== "boolean") errors.push(`${prefix}.preflight.${key} must be a boolean`);
          else p[key] = src.preflight[key];
        }
      }
      if (src.preflight.requiredDocuments !== undefined) {
        if (!Array.isArray(src.preflight.requiredDocuments)) errors.push(`${prefix}.preflight.requiredDocuments must be an array`);
        else {
          const docs = [];
          for (const item of src.preflight.requiredDocuments) {
            const val = text(item);
            if (!val) { errors.push(`${prefix}.preflight.requiredDocuments items must be non-empty strings`); continue; }
            if (val.startsWith("/") || val.includes("..")) { errors.push(`${prefix}.preflight.requiredDocuments paths must be relative without ..`); continue; }
            docs.push(val);
          }
          p.requiredDocuments = docs;
        }
      }
      out.preflight = p;
    }
  }
  return out;
}

/** Resolve a mode's effective governance from a template + safe parameter overrides. */
export function resolveGovernance({ governance = null, strategy = null, repoRoot = null, dir = null, env = process.env, modeId = null } = {}) {
  const errors = [];
  if (governance !== undefined && governance !== null && !isPlainObject(governance)) {
    return { ok: false, errors: [`governance must be an object when provided`], governance: null };
  }
  const src = isPlainObject(governance) ? governance : {};
  const refRaw = text(src.template) || defaultTemplateRefForStrategy(strategy);
  const ref = parseTemplateRef(refRaw);
  if (!ref) return { ok: false, errors: [`governance.template is invalid: ${refRaw || "(empty)"}`], governance: null };
  let template;
  try {
    template = loadWorkflowTemplate(ref, { repoRoot, dir, env });
  } catch (err) {
    return { ok: false, errors: [err?.message ?? String(err)], governance: null };
  }
  if (src.version !== undefined && Number(src.version) !== template.version) {
    errors.push(`governance.version (${src.version}) does not match template version (${template.version})`);
  }
  const overrides = normalizeGovernanceBody(src.params ?? {}, errors, { prefix: "governance.params" });
  if (errors.length) return { ok: false, errors, governance: null };
  const merged = deepMergePlain(template.defaults, overrides);
  // Enforce hard invariants regardless of template or params.
  if (merged.release?.allowPerPacketLand === true) {
    errors.push("governance.release.allowPerPacketLand cannot be true: per-packet land bypasses batch CI and release approval");
  }
  if (merged.verification?.batch === "optional" && merged.release?.mode !== "none") {
    errors.push("governance.verification.batch cannot be optional when release.mode is not none");
  }
  if (merged.release?.mode !== "none" && merged.release?.requiresBatchCi === false) {
    errors.push("governance.release.requiresBatchCi cannot be false for releasable workflows");
  }
  if (merged.release?.mode !== "none" && merged.release?.requiresApproval === false && merged.release?.mode === "manual") {
    errors.push("governance.release.requiresApproval cannot be false for manual release mode");
  }
  if (merged.worktree?.leaseRequired === false) {
    errors.push("governance.worktree.leaseRequired cannot be false: worktree leases are a core invariant");
  }
  if (merged.recovery?.granularity === "packet") {
    errors.push("governance.recovery.granularity=packet is not allowed; recovery must be stage-level");
  }
  if (errors.length) return { ok: false, errors, governance: null };
  return {
    ok: true,
    errors: [],
    governance: {
      schema: GOVERNANCE_SCHEMA,
      template: template.ref,
      templateId: template.id,
      templateVersion: template.version,
      templateDigest: `sha256:${hashTemplate(template)}`,
      ...(modeId ? { modeId } : {}),
      invariants: [...CORE_INVARIANTS],
      ...merged,
    },
  };
}

function hashTemplate(template) {
  const textValue = JSON.stringify({ id: template.id, version: template.version, defaults: template.defaults, invariants: template.invariants });
  return createHash("sha256").update(textValue, "utf8").digest("hex");
}

export default {
  WORKFLOW_TEMPLATE_SCHEMA,
  GOVERNANCE_SCHEMA,
  CORE_INVARIANTS,
  resolveWorkflowTemplatesDir,
  loadWorkflowTemplate,
  listWorkflowTemplates,
  resolveGovernance,
  parseTemplateRef,
  defaultTemplateRefForStrategy,
};