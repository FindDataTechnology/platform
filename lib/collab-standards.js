// ── Long-term standards registry pure core (collab-standards/1) ─────────────
//
// The catalog is a deterministic scan of the standards that already live in
// the repo: product blueprints, OpenSpec specs, workspace constraints and
// skills/rubrics. A file's version is content-addressed (sha256), so unchanged
// files never create versions and content changes always create a new one
// without overwriting history. Draft revisions are explicit proposals that only
// become effective after an authorized approval; otherwise they never appear in
// the agent context pack's effective standards.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { evaluate as rbacEvaluate } from "./rbac-decision.js";

export const COLLAB_STANDARDS_SCHEMA = "collab-standards/1";
export const COLLAB_STANDARD_VERSION_SCHEMA = "collab-standard-version/1";
export const COLLAB_STANDARD_REVISION_SCHEMA = "collab-standard-revision/1";
export const COLLAB_STANDARD_EVENT_SCHEMA = "collab-standard-event/1";

export const STANDARD_KINDS = Object.freeze(["blueprint", "spec", "constraint", "skill", "rubric"]);
export const STANDARD_STATUSES = Object.freeze([
  "effective",
  "draft",
  "proposed",
  "approved",
  "rejected",
  "superseded",
  "archived",
]);
export const REVISION_STATUSES = Object.freeze(["proposed", "approved", "rejected"]);

export const DEFAULT_STANDARD_OWNERS = Object.freeze({
  blueprint: "blueprint-owner",
  spec: "spec-owner",
  constraint: "workspace-owner",
  skill: "skill-owner",
  rubric: "rubric-owner",
});

export class CollabStandardError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "CollabStandardError";
    this.code = code;
    if (details) this.details = details;
  }
}

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function uniqueStrings(list) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    const s = nonEmptyString(typeof item === "string" ? item : item?.id ?? item?.name ?? item?.value);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

export function sha256Hex(text) {
  return crypto.createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

export function versionFromHash(hash) {
  const h = String(hash ?? "").trim();
  return `sha256:${h.slice(0, 16)}`;
}

function splitFrontmatter(text) {
  const src = String(text ?? "");
  if (!src.startsWith("---\n") && !src.startsWith("---\r\n")) return { data: {}, body: src };
  const lines = src.split(/\r?\n/);
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") {
      end = i;
      break;
    }
  }
  if (end < 0) return { data: {}, body: src };
  const raw = lines.slice(1, end).join("\n");
  let data = {};
  try {
    const parsed = yaml.load(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed;
  } catch {
    data = {};
  }
  return { data, body: lines.slice(end + 1).join("\n") };
}

function firstHeading(text) {
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = line.match(/^#\s+(.+?)\s*$/);
    if (m) return m[1].trim();
  }
  return null;
}

function normalizeAppliesTo(raw) {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) return uniqueStrings(raw);
  if (typeof raw === "string") return uniqueStrings(raw.split(/[,\s]+/));
  return [];
}

function normalizeStatus(raw, fallback = "effective") {
  const s = nonEmptyString(raw);
  return s && STANDARD_STATUSES.includes(s) ? s : fallback;
}

function fileSlug(relPath) {
  return String(relPath ?? "")
    .replace(/\\/g, "/")
    .replace(/\.(ya?ml|md)$/i, "")
    .replace(/\/SKILL$/i, "");
}

function readYamlMeta(text) {
  try {
    const parsed = yaml.load(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function buildDescriptor({ id, kind, sourceRef, content, meta = {} }) {
  const front = splitFrontmatter(content);
  const body = front.body;
  const fm = front.data && typeof front.data === "object" ? front.data : {};
  const merged = { ...meta, ...fm };
  const contentHash = sha256Hex(content);
  const title =
    nonEmptyString(merged.title) ??
    nonEmptyString(merged.name) ??
    firstHeading(body) ??
    id;
  const owner = nonEmptyString(merged.owner) ?? nonEmptyString(merged.maintainer) ?? DEFAULT_STANDARD_OWNERS[kind] ?? `${kind}-owner`;
  const appliesToRaw =
    merged.appliesTo ??
    merged.applies_to ??
    (merged.uses && typeof merged.uses === "object" ? merged.uses.domains : null) ??
    merged.domain ??
    null;
  const appliesTo = normalizeAppliesTo(appliesToRaw);
  const declaredVersion = merged.version === null || merged.version === undefined ? null : String(merged.version);
  return {
    schema: COLLAB_STANDARDS_SCHEMA,
    id,
    kind,
    title: String(title).slice(0, 300),
    owner: String(owner),
    appliesTo: appliesTo.length ? appliesTo : [kind],
    status: normalizeStatus(merged.status, "effective"),
    sourceRef,
    contentHash,
    version: versionFromHash(contentHash),
    declaredVersion,
    content,
    metadata: {
      ...(declaredVersion ? { declaredVersion } : {}),
      ...(merged.description ? { description: String(merged.description).slice(0, 500) } : {}),
    },
  };
}

function readJsonPath(dir, filename) {
  const abs = path.join(dir, filename);
  try {
    if (!fs.statSync(abs).isFile()) return null;
    return fs.readFileSync(abs, "utf8");
  } catch {
    return null;
  }
}

function listDirNames(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

function listFileNames(dir, predicate) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && predicate(d.name))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

function walkFiles(dir, predicate, base = dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(abs, predicate, base));
    else if (entry.isFile() && predicate(abs)) out.push(path.relative(base, abs).replace(/\\/g, "/"));
  }
  return out;
}

export function defaultConstraintsDir(root = process.cwd(), env = process.env) {
  const explicit = nonEmptyString(env.FACET_COLLAB_CONSTRAINTS_DIR);
  if (explicit) return path.resolve(root, explicit);
  return path.resolve(root, "..", "constraints");
}

/**
 * Scan the real standard files on disk into deterministic descriptors.
 * No DB writes and no wall-clock fields: two scans of unchanged files return
 * byte-identical descriptors.
 */
export function scanStandardFiles({ root = process.cwd(), constraintsDir = null, env = process.env } = {}) {
  const absRoot = path.resolve(root);
  const descriptors = [];
  const add = (id, kind, sourceRef, content, meta = null) => {
    if (content === null || content === undefined) return;
    const parsedMeta = meta ?? {};
    descriptors.push(buildDescriptor({ id, kind, sourceRef, content: String(content), meta: parsedMeta }));
  };

  // product blueprints
  for (const name of listFileNames(path.join(absRoot, "product-blueprints"), (n) => /\.ya?ml$/i.test(n))) {
    const rel = `product-blueprints/${name}`;
    const content = readJsonPath(absRoot, rel);
    const meta = content ? readYamlMeta(content) : {};
    add(`blueprint:${fileSlug(name)}`, "blueprint", rel, content, meta);
  }

  // openspec specs
  const specsDir = path.join(absRoot, "openspec", "specs");
  for (const name of listDirNames(specsDir)) {
    const rel = `openspec/specs/${name}/spec.md`;
    const content = readJsonPath(absRoot, rel);
    add(`spec:${name}`, "spec", rel, content);
  }

  // workspace constraints (sibling checkout by default)
  const absConstraints = path.resolve(constraintsDir ?? defaultConstraintsDir(absRoot, env));
  for (const name of listFileNames(absConstraints, (n) => /\.md$/i.test(n))) {
    const abs = path.join(absConstraints, name);
    const rel = path.relative(absRoot, abs).replace(/\\/g, "/");
    const content = readJsonPath(absConstraints, name);
    add(`constraint:${fileSlug(name)}`, "constraint", rel, content);
  }

  // workspace skills
  for (const name of listDirNames(path.join(absRoot, "skills"))) {
    const rel = `skills/${name}/SKILL.md`;
    const content = readJsonPath(absRoot, rel);
    add(`skill:${name}`, "skill", rel, content);
  }

  // pack skills (packs/<pack>/skills/<skill>/SKILL.md)
  for (const pack of listDirNames(path.join(absRoot, "packs"))) {
    const packSkillsDir = path.join(absRoot, "packs", pack, "skills");
    for (const skill of listDirNames(packSkillsDir)) {
      const rel = `packs/${pack}/skills/${skill}/SKILL.md`;
      const content = readJsonPath(absRoot, rel);
      add(`skill:pack:${pack}:${skill}`, "skill", rel, content);
    }
  }

  // rubrics (optional directory; recursive markdown)
  const rubricsDir = path.join(absRoot, "rubrics");
  for (const relRubric of walkFiles(rubricsDir, (abs) => /\.md$/i.test(abs))) {
    const rel = `rubrics/${relRubric}`;
    const content = readJsonPath(absRoot, rel);
    add(`rubric:${fileSlug(relRubric)}`, "rubric", rel, content);
  }

  descriptors.sort((a, b) => a.id.localeCompare(b.id));
  const seen = new Set();
  const duplicates = [];
  for (const d of descriptors) {
    if (seen.has(d.id)) duplicates.push(d.id);
    seen.add(d.id);
  }
  if (duplicates.length) {
    throw new CollabStandardError(
      "COLLAB_STANDARD_DUPLICATE",
      `标准目录出现重复 id：${[...new Set(duplicates)].join(", ")}`,
      { duplicates: [...new Set(duplicates)] },
    );
  }
  return descriptors;
}

export function normalizeApprover(actor) {
  if (actor === null || actor === undefined) return null;
  if (typeof actor === "string") {
    const id = actor.trim();
    return id ? { kind: "user", id } : null;
  }
  if (typeof actor === "object") {
    const id = nonEmptyString(actor.id) ?? nonEmptyString(actor.email) ?? nonEmptyString(actor.name);
    if (!id) return null;
    return {
      ...actor,
      kind: nonEmptyString(actor.kind) ?? "user",
      id,
    };
  }
  return null;
}

/**
 * Approval permission: the standard owner may approve; everyone else must be
 * explicitly allowed by an RBAC policy (action=update, resource=standard:<id>).
 * Missing approver and denied approver fail closed with named errors.
 */
export function authorizeStandardApproval({ standard, actor, policies = [] } = {}) {
  if (!standard || !standard.id) {
    throw new CollabStandardError("COLLAB_STANDARD_INVALID", "authorizeStandardApproval 需要标准对象");
  }
  const approver = normalizeApprover(actor);
  if (!approver) {
    throw new CollabStandardError("COLLAB_STANDARD_APPROVER_REQUIRED", "标准修订批准需要审批人（approver 必填）");
  }
  if (standard.owner && approver.id === standard.owner) {
    return { allowed: true, approver, reason: "owner" };
  }
  const result = rbacEvaluate({
    principal: approver,
    action: "update",
    resource: `standard:${standard.id}`,
    policies: Array.isArray(policies) ? policies : [],
    defaultEffect: "deny",
  });
  if (result.decision) return { allowed: true, approver, reason: result.verdict, policyId: result.policyId ?? null };
  throw new CollabStandardError(
    "COLLAB_STANDARD_APPROVAL_FORBIDDEN",
    `审批人 ${approver.id} 无权批准标准 ${standard.id}（需要标准 owner 或 update 授权策略）`,
    { approver: approver.id, standardId: standard.id, verdict: result.verdict },
  );
}

export function normalizeRevisionDraft({ standard, content, proposedVersion = null, submittedBy = null, title = null, reason = null } = {}) {
  if (!standard || !standard.id) {
    throw new CollabStandardError("COLLAB_STANDARD_INVALID", "提交修订需要已存在的标准");
  }
  const text = typeof content === "string" ? content : "";
  if (!text.trim()) {
    throw new CollabStandardError("COLLAB_STANDARD_INVALID", "修订内容 content 必填且不能为空");
  }
  const by = normalizeApprover(submittedBy);
  if (!by) {
    throw new CollabStandardError("COLLAB_STANDARD_INVALID", "提交修订需要 submittedBy（提交人）");
  }
  const contentHash = sha256Hex(text);
  const version = nonEmptyString(proposedVersion) ?? versionFromHash(contentHash);
  return {
    standardId: standard.id,
    baseVersion: standard.activeVersion ?? null,
    proposedVersion: version,
    contentHash,
    content: text,
    title: nonEmptyString(title) ?? standard.title ?? standard.id,
    submittedBy: by.id,
    reason: nonEmptyString(reason),
    schema: COLLAB_STANDARD_REVISION_SCHEMA,
  };
}

export function normalizeDecisionReason(reason) {
  const text = nonEmptyString(reason);
  if (!text) return null;
  return text.slice(0, 2000);
}

export const COLLAB_STANDARDS_REFRESH_SCHEMA = "collab-standards-refresh/1";

/**
 * Scan the real standard files and upsert them into the registry. Unchanged
 * content is a no-op; changed content creates a new content-hash version and
 * appends a standard narrative event (when a narrativeStore is supplied).
 */
export async function refreshStandardsCatalog({
  store,
  root = process.cwd(),
  constraintsDir = null,
  env = process.env,
  now = Date.now(),
  narrativeStore = null,
  descriptors = null,
} = {}) {
  if (!store || typeof store.recordScannedStandard !== "function") {
    throw new CollabStandardError("COLLAB_STANDARD_INVALID", "refreshStandardsCatalog 需要标准目录 store");
  }
  const startedAt = Date.now();
  const list = Array.isArray(descriptors)
    ? descriptors
    : scanStandardFiles({ root, constraintsDir, env });
  if (typeof store.ensureSchema === "function") await store.ensureSchema();
  const changes = [];
  let created = 0;
  let changed = 0;
  let versionsAdded = 0;
  let unchanged = 0;
  for (const descriptor of list) {
    const result = await store.recordScannedStandard(descriptor, { now, narrativeStore });
    if (result.created) created += 1;
    if (result.changed) {
      changed += 1;
      if (result.versionAdded) versionsAdded += 1;
      changes.push({
        id: descriptor.id,
        kind: descriptor.kind,
        version: descriptor.version,
        previousVersion: result.previousVersion ?? null,
        created: result.created === true,
      });
    } else {
      unchanged += 1;
    }
  }
  return {
    schema: COLLAB_STANDARDS_REFRESH_SCHEMA,
    scanned: list.length,
    created,
    changed,
    unchanged,
    versionsAdded,
    changes,
    durationMs: Math.max(0, Date.now() - startedAt),
    refreshedAt: now,
  };
}

export function standardView(row) {
  if (!row) return null;
  return {
    schema: COLLAB_STANDARDS_SCHEMA,
    id: row.id,
    kind: row.kind,
    title: row.title,
    owner: row.owner ?? null,
    appliesTo: Array.isArray(row.appliesTo) ? row.appliesTo : [],
    status: row.status ?? "effective",
    activeVersion: row.activeVersion ?? null,
    sourceRef: row.sourceRef ?? null,
    contentHash: row.contentHash ?? null,
    metadata: row.metadata && typeof row.metadata === "object" ? row.metadata : {},
    createdAt: row.createdAt ?? null,
    updatedAt: row.updatedAt ?? null,
  };
}