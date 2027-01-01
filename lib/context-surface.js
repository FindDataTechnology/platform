// ── Context Surface Contract (agent-context-injection 1.1) ────────────────────
//
// Pure-function contract for agent/team runtime context surface:
// - validateContextSurfaceDeclaration: validates declaration structure
// - resolveContextSurface: deterministic resolution to sections + visibleFiles + unmapped
// - issueContextSurfaceReceipt: adds surfaceId + generatedAt
// - contextSurfaceCounts: reuses summarizeInjectionSurface from lib/injection-surface.js
// - writeContextSurfaceReceipt / readContextSurfaceReceipt: file I/O for receipt
//
// No DB, no side effects in the pure functions. File I/O is isolated to the
// write/read receipt functions.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalHarnessId, getHarness, moduleSupport } from "./harness-catalog.js";
import { summarizeInjectionSurface } from "./injection-surface.js";

// ── Constants ──────────────────────────────────────────────────────────────────

/** Valid section kinds for context surface */
export const SURFACE_SECTION_KINDS = Object.freeze(["instructions", "skills", "mcp", "memory", "knowledge"]);

/** Valid access levels for visibleFiles */
export const SURFACE_ACCESS = Object.freeze(["read", "read-write"]);

/** Valid scopes for visibleFiles */
export const SURFACE_SCOPES = Object.freeze(["team", "private", "agent"]);

/** Valid layers for visibleFiles */
export const SURFACE_LAYERS = Object.freeze(["context", "workspace"]);

/** Current context surface schema version */
export const CONTEXT_SURFACE_VERSION = 1;

/** Receipt file name (hidden file in workspace) */
export const RECEIPT_FILE = ".facet-context-surface.json";

// ── Validation ─────────────────────────────────────────────────────────────────

const KNOWN_DECLARATION_FIELDS = new Set(["version", "persona", "skills", "mcpServers", "workspace", "sections", "visibleFiles"]);

const KNOWN_SECTION_FIELDS = new Set(["kind", "source", "status", "target", "reason"]);
const KNOWN_VISIBLE_FILE_FIELDS = new Set(["path", "layer", "access", "scope"]);
const KNOWN_WORKSPACE_FIELDS = new Set(["enabled", "shared", "quotaMb"]);
const KNOWN_SHARED_FIELDS = new Set(["root", "members"]);

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function checkEnum(value, allowed, path, errors, fieldName = "value") {
  if (value !== undefined && value !== null && !allowed.includes(value)) {
    errors.push({ path, code: "INVALID_VALUE", message: `${fieldName} must be one of: ${allowed.join(", ")}` });
    return false;
  }
  return true;
}

function validateDeclaration(decl, errors, path = "") {
  if (!isPlainObject(decl)) {
    errors.push({ path: path || "root", code: "NOT_OBJECT", message: "declaration must be an object" });
    return;
  }

  // Check unknown fields
  for (const key of Object.keys(decl)) {
    if (!KNOWN_DECLARATION_FIELDS.has(key)) {
      errors.push({ path: path ? `${path}.${key}` : key, code: "UNKNOWN_FIELD", message: `unknown field: ${key}` });
    }
  }

  // version
  if (decl.version !== undefined && decl.version !== 1) {
    errors.push({ path: path ? `${path}.version` : "version", code: "INVALID_VALUE", message: "version must be 1" });
  }

  // persona
  if (decl.persona !== undefined && typeof decl.persona !== "string") {
    errors.push({ path: path ? `${path}.persona` : "persona", code: "INVALID_TYPE", message: "persona must be a string" });
  }

  // skills
  if (decl.skills !== undefined) {
    if (!Array.isArray(decl.skills)) {
      errors.push({ path: path ? `${path}.skills` : "skills", code: "INVALID_TYPE", message: "skills must be an array" });
    } else {
      for (let i = 0; i < decl.skills.length; i++) {
        const skill = decl.skills[i];
        const skillPath = path ? `${path}.skills[${i}]` : `skills[${i}]`;
        if (!isPlainObject(skill)) {
          errors.push({ path: skillPath, code: "INVALID_TYPE", message: "skill entry must be an object" });
        } else {
          if (typeof skill.name !== "string" || !skill.name) {
            errors.push({ path: `${skillPath}.name`, code: "INVALID_TYPE", message: "skill must have a string name" });
          }
          if (skill.source !== undefined && typeof skill.source !== "string") {
            errors.push({ path: `${skillPath}.source`, code: "INVALID_TYPE", message: "skill.source must be a string" });
          }
          // Check unknown fields in skill
          for (const key of Object.keys(skill)) {
            if (!["name", "source"].includes(key)) {
              errors.push({ path: `${skillPath}.${key}`, code: "UNKNOWN_FIELD", message: `unknown field in skill: ${key}` });
            }
          }
        }
      }
    }
  }

  // mcpServers
  if (decl.mcpServers !== undefined) {
    if (!Array.isArray(decl.mcpServers)) {
      errors.push({ path: path ? `${path}.mcpServers` : "mcpServers", code: "INVALID_TYPE", message: "mcpServers must be an array" });
    } else {
      for (let i = 0; i < decl.mcpServers.length; i++) {
        const server = decl.mcpServers[i];
        const serverPath = path ? `${path}.mcpServers[${i}]` : `mcpServers[${i}]`;
        if (!isPlainObject(server)) {
          errors.push({ path: serverPath, code: "INVALID_TYPE", message: "mcpServer entry must be an object" });
        } else {
          if (typeof server.name !== "string" || !server.name) {
            errors.push({ path: `${serverPath}.name`, code: "INVALID_TYPE", message: "mcpServer must have a string name" });
          }
          // Check unknown fields in mcpServer
          for (const key of Object.keys(server)) {
            if (!["name", "url"].includes(key)) {
              errors.push({ path: `${serverPath}.${key}`, code: "UNKNOWN_FIELD", message: `unknown field in mcpServer: ${key}` });
            }
          }
        }
      }
    }
  }

  // workspace
  if (decl.workspace !== undefined) {
    if (!isPlainObject(decl.workspace)) {
      errors.push({ path: path ? `${path}.workspace` : "workspace", code: "INVALID_TYPE", message: "workspace must be an object" });
    } else {
      const wsPath = path ? `${path}.workspace` : "workspace";
      for (const key of Object.keys(decl.workspace)) {
        if (!KNOWN_WORKSPACE_FIELDS.has(key)) {
          errors.push({ path: `${wsPath}.${key}`, code: "UNKNOWN_FIELD", message: `unknown field in workspace: ${key}` });
        }
      }
      if (decl.workspace.enabled !== undefined && typeof decl.workspace.enabled !== "boolean") {
        errors.push({ path: `${wsPath}.enabled`, code: "INVALID_TYPE", message: "workspace.enabled must be a boolean" });
      }
      if (decl.workspace.shared !== undefined) {
        if (!isPlainObject(decl.workspace.shared)) {
          errors.push({ path: `${wsPath}.shared`, code: "INVALID_TYPE", message: "workspace.shared must be an object" });
        } else {
          const sharedPath = `${wsPath}.shared`;
          for (const key of Object.keys(decl.workspace.shared)) {
            if (!KNOWN_SHARED_FIELDS.has(key)) {
              errors.push({ path: `${sharedPath}.${key}`, code: "UNKNOWN_FIELD", message: `unknown field in workspace.shared: ${key}` });
            }
          }
          if (typeof decl.workspace.shared.root !== "string" || !decl.workspace.shared.root) {
            errors.push({ path: `${sharedPath}.root`, code: "INVALID_TYPE", message: "workspace.shared.root must be a non-empty string" });
          }
          if (decl.workspace.shared.members !== undefined) {
            if (!Array.isArray(decl.workspace.shared.members)) {
              errors.push({ path: `${sharedPath}.members`, code: "INVALID_TYPE", message: "workspace.shared.members must be an array" });
            }
          }
        }
      }
      if (decl.workspace.quotaMb !== undefined && (!Number.isInteger(decl.workspace.quotaMb) || decl.workspace.quotaMb <= 0)) {
        errors.push({ path: `${wsPath}.quotaMb`, code: "INVALID_VALUE", message: "workspace.quotaMb must be a positive integer" });
      }
    }
  }

  // sections (if present in declaration)
  if (decl.sections !== undefined) {
    if (!Array.isArray(decl.sections)) {
      errors.push({ path: path ? `${path}.sections` : "sections", code: "INVALID_TYPE", message: "sections must be an array" });
    } else {
      for (let i = 0; i < decl.sections.length; i++) {
        const section = decl.sections[i];
        const sectionPath = path ? `${path}.sections[${i}]` : `sections[${i}]`;
        if (!isPlainObject(section)) {
          errors.push({ path: sectionPath, code: "INVALID_TYPE", message: "section must be an object" });
        } else {
          // Check unknown fields
          for (const key of Object.keys(section)) {
            if (!KNOWN_SECTION_FIELDS.has(key)) {
              errors.push({ path: `${sectionPath}.${key}`, code: "UNKNOWN_FIELD", message: `unknown field in section: ${key}` });
            }
          }
          // Validate kind
          if (section.kind !== undefined && !SURFACE_SECTION_KINDS.includes(section.kind)) {
            errors.push({ path: `${sectionPath}.kind`, code: "INVALID_VALUE", message: `section.kind must be one of: ${SURFACE_SECTION_KINDS.join(", ")}` });
          }
        }
      }
    }
  }

  // visibleFiles (if present in declaration)
  if (decl.visibleFiles !== undefined) {
    if (!Array.isArray(decl.visibleFiles)) {
      errors.push({ path: path ? `${path}.visibleFiles` : "visibleFiles", code: "INVALID_TYPE", message: "visibleFiles must be an array" });
    } else {
      for (let i = 0; i < decl.visibleFiles.length; i++) {
        const vf = decl.visibleFiles[i];
        const vfPath = path ? `${path}.visibleFiles[${i}]` : `visibleFiles[${i}]`;
        if (!isPlainObject(vf)) {
          errors.push({ path: vfPath, code: "INVALID_TYPE", message: "visibleFiles entry must be an object" });
        } else {
          // Check unknown fields
          for (const key of Object.keys(vf)) {
            if (!KNOWN_VISIBLE_FILE_FIELDS.has(key)) {
              errors.push({ path: `${vfPath}.${key}`, code: "UNKNOWN_FIELD", message: `unknown field in visibleFiles: ${key}` });
            }
          }
          // Validate required fields
          if (typeof vf.path !== "string" || !vf.path) {
            errors.push({ path: `${vfPath}.path`, code: "INVALID_TYPE", message: "visibleFiles entry must have a non-empty path string" });
          }
          for (const field of ["layer", "access", "scope"]) {
            if (vf[field] === undefined || vf[field] === null) {
              errors.push({ path: `${vfPath}.${field}`, code: "INVALID_VALUE", message: `${field} is required` });
            }
          }
          checkEnum(vf.layer, SURFACE_LAYERS, `${vfPath}.layer`, errors, "layer");
          checkEnum(vf.access, SURFACE_ACCESS, `${vfPath}.access`, errors, "access");
          checkEnum(vf.scope, SURFACE_SCOPES, `${vfPath}.scope`, errors, "scope");
        }
      }
    }
  }
}

/**
 * Validates a context surface declaration.
 * @param {object} decl - The declaration to validate
 * @returns {{ ok: boolean, errors: Array<{path: string, code: string, message: string}> }}
 */
export function validateContextSurfaceDeclaration(decl) {
  const errors = [];
  validateDeclaration(decl, errors);
  return { ok: errors.length === 0, errors };
}

// ── Resolution ─────────────────────────────────────────────────────────────────

/**
 * Determines landing status for a section kind given a harness.
 * @param {string} harness - Harness name
 * @param {string} kind - Section kind (instructions, skills, mcp, memory, knowledge)
 * @returns {{ status: 'landed'|'unmapped', target?: string, reason?: string }}
 */
function getLandingStatus(harness, kind) {
  const support = moduleSupport(harness, kind);
  if (kind === "mcp") {
    // MCP is always session-based, so it's "landed" if declared
    return { status: "landed", target: "session:mcpServers", reason: undefined };
  }
  if (kind === "memory" || kind === "knowledge") {
    // These are injected at turn time, not materialized as files
    return { status: "landed", target: `injected:${kind}`, reason: undefined };
  }
  if (kind === "skills") {
    // moduleTarget doesn't handle "skills" kind, check install.skillsDir directly
    const canonicalHarness = canonicalHarnessId(harness);
    const rec = canonicalHarness ? getHarness(canonicalHarness) : null;
    const skillsDir = rec?.install?.skillsDir;
    if (skillsDir) {
      return { status: "landed", target: skillsDir, reason: undefined };
    }
    return { status: "unmapped", target: undefined, reason: support.reason ?? `Harness does not support skills` };
  }
  if (support.level === "landing" && support.path) {
    return { status: "landed", target: support.path, reason: undefined };
  }
  return { status: "unmapped", target: undefined, reason: support.reason ?? `Harness does not support ${kind}` };
}

/**
 * Resolves the context surface for a given declaration, harness, and subject.
 * @param {{ declaration: object, harness: string, subject: { memberId: string|null, homeDir: string|null, dataDir: string|null } }} params
 * @returns {object} Resolved surface with version, harness, sections, visibleFiles, unmapped
 */
export function resolveContextSurface({ declaration, harness, subject }) {
  const canonicalHarness = canonicalHarnessId(harness);
  const harnessRecord = canonicalHarness ? getHarness(canonicalHarness) : null;

  if (!harnessRecord) {
    throw new Error(`Unknown harness: ${harness}`);
  }

  const { memberId, homeDir, dataDir } = subject;
  const persona = declaration.persona;
  const skills = Array.isArray(declaration.skills) ? declaration.skills : [];
  const mcpServers = Array.isArray(declaration.mcpServers) ? declaration.mcpServers : [];
  const workspace = isPlainObject(declaration.workspace) ? declaration.workspace : { enabled: false };

  const sections = [];

  // instructions section
  if (typeof persona === "string" && persona.length > 0) {
    const landing = getLandingStatus(harness, "instructions");
    sections.push({
      kind: "instructions",
      source: "declaration.persona",
      status: landing.status,
      ...(landing.target ? { target: landing.target } : {}),
      ...(landing.reason ? { reason: landing.reason } : {}),
    });
  }

  // skills sections (one per declared skill)
  for (const skill of skills) {
    const landing = getLandingStatus(harness, "skills");
    sections.push({
      kind: "skills",
      source: skill.source ?? `skill:${skill.name}`,
      status: landing.status,
      ...(landing.target ? { target: landing.target } : {}),
      ...(landing.reason ? { reason: landing.reason } : {}),
    });
  }

  // mcp sections (one per declared server)
  for (const server of mcpServers) {
    const landing = getLandingStatus(harness, "mcp");
    sections.push({
      kind: "mcp",
      source: `mcp:${server.name}`,
      status: landing.status,
      target: landing.target,
      ...(landing.reason ? { reason: landing.reason } : {}),
    });
  }

  // memory/knowledge sections are declared by the injecting layer (e.g. the
  // fleet turn context), not synthesized from workspace — only explicit
  // declaration entries land here.
  if (Array.isArray(declaration.sections)) {
    for (const declared of declaration.sections) {
      if (declared.kind === "memory" || declared.kind === "knowledge") {
        sections.push({
          kind: declared.kind,
          source: declared.source ?? `declaration.${declared.kind}`,
          status: "landed",
          target: declared.target ?? `injected:${declared.kind}`,
        });
      }
    }
  }

  // Build visibleFiles - start with declared visibleFiles (validated)
  const visibleFiles = [];
  if (Array.isArray(declaration.visibleFiles)) {
    for (const vf of declaration.visibleFiles) {
      // A path alone is not a visible file; validateContextSurfaceDeclaration
      // names the missing field, the resolver must not echo a malformed entry.
      if (!vf || !vf.path || !vf.layer || !vf.access || !vf.scope) continue;
      visibleFiles.push({
        path: vf.path,
        layer: vf.layer,
        access: vf.access,
        scope: vf.scope,
      });
    }
  }

  // Layer: context - only landed instructions and skills (add if not already present)
  for (const section of sections) {
    if (section.status === "landed" && section.target && (section.kind === "instructions" || section.kind === "skills")) {
      const exists = visibleFiles.some((vf) => vf.path === section.target && vf.layer === "context");
      if (!exists) {
        visibleFiles.push({
          path: section.target,
          layer: "context",
          access: "read",
          scope: "agent",
        });
      }
    }
  }

  // Layer: workspace - private data dir
  if (workspace.enabled === true && homeDir) {
    const privateDataDir = dataDir ?? join(homeDir, "data");
    visibleFiles.push({
      path: privateDataDir,
      layer: "workspace",
      access: "read-write",
      scope: "private",
    });
  }

  // Layer: workspace - shared root (team scope)
  const shared = workspace.shared;
  if (shared && typeof shared.root === "string" && shared.root.length > 0) {
    const members = Array.isArray(shared.members) ? shared.members.map(String) : [];
    if (members.length > 0 && memberId && members.includes(String(memberId))) {
      visibleFiles.push({
        path: shared.root,
        layer: "workspace",
        access: "read-write",
        scope: "team",
      });
    }
  }

  // Build unmapped array
  const unmapped = sections
    .filter((s) => s.status === "unmapped")
    .map((s) => ({ kind: s.kind, reason: s.reason, source: s.source }));

  return {
    version: CONTEXT_SURFACE_VERSION,
    harness: canonicalHarness ?? harness,
    sections,
    visibleFiles,
    unmapped,
  };
}

// ── Receipt ────────────────────────────────────────────────────────────────────

/** Key-order-independent JSON: equal surfaces hash equal, different content hashes apart. */
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Creates a canonical JSON string for the surface (excluding receipt-specific fields).
 * @param {object} surface
 * @returns {string}
 */
function canonicalSurfaceJson(surface) {
  const { version, harness, sections, visibleFiles, unmapped } = surface;
  // shorthand: nested content must reach the hash — JSON.stringify(_, keyArray) would blank it
  return stableJson({ version, harness, sections, visibleFiles, unmapped });
}

/**
 * Issues a context surface receipt with surfaceId and generatedAt.
 * @param {object} surface - The resolved surface
 * @param {{ now?: string, counts?: object }} options - Optional timestamp and counts
 * @returns {object} The receipt
 */
export function issueContextSurfaceReceipt(surface, { now, counts } = {}) {
  const generatedAt = now ?? new Date().toISOString();
  const canonical = canonicalSurfaceJson(surface);
  const surfaceId = createHash("sha256").update(canonical).digest("hex").slice(0, 16);

  // Default counts are null for all faces (caller must explicitly provide via contextSurfaceCounts)
  const defaultCounts = { servers: null, skillRoots: null, skillBytes: null };

  const receipt = {
    ...surface,
    surfaceId,
    generatedAt,
    counts: counts ? { ...defaultCounts, ...counts } : defaultCounts,
  };

  return receipt;
}

/**
 * Computes context surface counts by reusing summarizeInjectionSurface.
 *
 * The surface already names the faces it landed, so the counts are read off it: a caller
 * that has a surface must not have to re-derive the declaration to know how many MCP
 * servers / skill roots this turn actually got. Explicit arguments still win — a caller may
 * know bytes the surface cannot carry.
 *
 * @param {object} surface - The resolved surface
 * @param {{ serverNames?: string[], skillRoots?: number, skillBytes?: number }} input - Count input
 * @returns {{ servers: number|null, skillRoots: number|null, skillBytes: number|null }}
 */
export function contextSurfaceCounts(surface, { serverNames, skillRoots, skillBytes } = {}) {
  const sections = Array.isArray(surface?.sections) ? surface.sections : [];
  const landed = (kind) => sections.filter((s) => s.kind === kind && s.status === "landed");

  const readServerNames = Array.isArray(serverNames)
    ? serverNames
    : landed("mcp").map((s) => String(s.source).replace(/^mcp:/, ""));
  const readSkillRoots = Number.isFinite(skillRoots)
    ? skillRoots
    : new Set(landed("skills").map((s) => s.target)).size;

  const summarized = summarizeInjectionSurface({
    serverNames: readServerNames,
    skillRoots: readSkillRoots,
    skillBytes: Number.isFinite(skillBytes) ? skillBytes : 0,
  });
  // A face nobody could read stays null; 0 would claim "read, and empty".
  return {
    servers: readServerNames.length > 0 ? summarized.servers : null,
    skillRoots: readSkillRoots > 0 ? summarized.skillRoots : null,
    skillBytes: Number.isFinite(skillBytes) && skillBytes > 0 ? summarized.skillBytes : null,
  };
}

// ── File I/O ───────────────────────────────────────────────────────────────────

/**
 * Writes a context surface receipt to the workspace.
 * @param {string} workspace - Workspace directory
 * @param {object} receipt - The receipt to write
 */
export function writeContextSurfaceReceipt(workspace, receipt) {
  const receiptPath = join(workspace, RECEIPT_FILE);
  writeFileSync(receiptPath, JSON.stringify(receipt, null, 2), "utf8");
}

/**
 * Reads a context surface receipt from the workspace.
 * @param {string} workspace - Workspace directory
 * @returns {object|null} The receipt or null if not found
 */
export function readContextSurfaceReceipt(workspace) {
  const receiptPath = join(workspace, RECEIPT_FILE);
  try {
    const content = readFileSync(receiptPath, "utf8");
    return JSON.parse(content);
  } catch (err) {
    if (err.code === "ENOENT") return null; // absent file = no receipt, not an empty shell
    throw err;
  }
}