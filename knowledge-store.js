// ── Knowledge bundle store (openspec: knowledge-wiki-okf) ───────────────────
//
// Markdown files under PLATFORM_DATA_DIR/knowledge/ are the source of truth.
// SQLite is a rebuildable index: every mutation rewrites the file atomically,
// then rebuilds the index from the files. Writes are synchronous, so a single
// process cannot interleave a partial write with a rebuild.
//
// Degrade-open: if the directory is unreadable the read paths return empty and
// the write path throws a specific error the caller can surface — the rest of
// the platform keeps running.
//
// Storage is accessed via a port (knowledge-ports.js). The default is the
// better-sqlite3 implementation; callers can inject a different implementation
// (e.g., Node's built-in node:sqlite) for testing or zero-dep deployments.

import fs from "node:fs";
import path from "node:path";
import { storeDir } from "./paths.js";
import { betterSqlitePort } from "./knowledge-ports.js";
import {
  splitFrontmatter,
  dumpPage,
  conceptIdFromRel,
  relFromConceptId,
  isReservedRel,
  isValidType,
  resolveLink,
  extractLinks,
  conceptMeta,
  trustTier,
  statusOf,
  isStale,
  supersededBy,
  newConceptFrontmatter,
  HOUSE_TYPES,
} from "./knowledge-okf.js";
import { lintConcept } from "./knowledge-lint.js";
import {
  publicProjection,
  writePublicProjection,
  removePublicProjection,
  listPublicProjections,
  getPublicProjection,
  publicationEnabled,
} from "./knowledge-publication.js";

export const KNOWLEDGE_TYPES = [...HOUSE_TYPES];

// Storage port — injected by host (paas uses betterSqlitePort; tests can inject nodeSqlitePort)
let storagePort = betterSqlitePort;

export function setStoragePort(port) {
  storagePort = port;
}

export function getStoragePort() {
  return storagePort;
}

// Starter bodies per house type. Structure only — the author edits or deletes it.
const TEMPLATES = {
  Decision: "## 背景\n\n## 选项\n\n## 结论\n",
  Howto: "## 目标\n\n## 步骤\n\n1. \n",
  Tutorial: "## 你将完成\n\n## 步骤\n\n1. \n",
  Reference: "## 字段/参数\n\n| 名称 | 说明 |\n|---|---|\n",
  Explanation: "## 背景\n\n## 为什么这样设计\n",
  Note: "",
  MOC: "- [ ] \n",
  Runbook: "## 适用场景\n\n## 步骤\n\n1. \n\n## 回滚\n",
  Index: "- [ ] \n",
  "Attested Computation": "## Computation\n\n见上方的运行结果。\n",
  Source: "",
};

const INDEX_FILE_SKIP = new Set([".git", "node_modules"]);

export function knowledgeDir() {
  return storeDir("knowledge", process.env.KNOWLEDGE_DIR);
}

function ensureDir() {
  fs.mkdirSync(knowledgeDir(), { recursive: true });
  return knowledgeDir();
}

// Walk the bundle. Reserved files (index.md/log.md) are not concepts; dot
// paths and node_modules are skipped per the spec's consumer rules.
function walkMarkdown(dir, base = dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || INDEX_FILE_SKIP.has(ent.name)) continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkMarkdown(abs, base, out);
    else if (ent.isFile() && ent.name.endsWith(".md")) {
      const rel = path.relative(base, abs).split(path.sep).join("/");
      if (!isReservedRel(rel)) out.push(rel);
    }
  }
  return out;
}

function readRel(rel) {
  const abs = path.join(knowledgeDir(), rel);
  const raw = fs.readFileSync(abs, "utf8");
  const page = splitFrontmatter(raw);
  return { rel, abs, ...page };
}

export function listConcepts({ includeBody = true } = {}) {
  const rels = walkMarkdown(ensureDir());
  const out = [];
  for (const rel of rels) {
    try {
      const page = readRel(rel);
      if (!isValidType(page.frontmatter)) continue;
      const meta = conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel });
      if (!includeBody) delete meta.body;
      out.push({ ...meta, scope: "own", frontmatter: page.frontmatter });
    } catch {
      // one unreadable page never hides the rest
    }
  }
  return out;
}

export function getConcept(id, opts = {}) {
  if (!id) return null;
  const rel = relFromConceptId(id);
  try {
    const page = readRel(rel);
    if (!isValidType(page.frontmatter)) return null;
    const meta = conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel });
    return {
      ...meta,
      scope: "own",
      frontmatter: page.frontmatter,
      backlinks: storagePort.getKnowledgeBacklinks(meta.id),
    };
  } catch {
    return getSharedConcept(id, opts);
  }
}

// ── Shared bundle (openspec: knowledge-sharing) ─────────────────────────────
//
// Shared concepts are read by walking the configured directory, not indexed:
// the owner index stays authoritative and cannot collide with a team copy.
export function sharedDir() {
  return (process.env.KNOWLEDGE_SHARED_DIR || "").trim() || null;
}

export function sharingEnabled() {
  return Boolean(sharedDir());
}

// ── Audience ACL (openspec: knowledge-sharing-acl) ──────────────────────────
//
// `team` is the open audience: every authenticated caller may read/publish it,
// which is exactly v1 behavior for pages that declare no audience. `platform`
// is the platform admin group. Callers that pass no groups array are trusted
// internal callers (CLI, MCP child, tests) and keep v1 access; REST routes
// always pass req.user.groups so the external surface is fail-closed.
export const OPEN_AUDIENCE = "team";
export const ADMIN_GROUP = "platform";

export function defaultAudience() {
  return (process.env.KNOWLEDGE_DEFAULT_AUDIENCE || "").trim() || OPEN_AUDIENCE;
}

export function audienceOf(frontmatter = {}) {
  const a = frontmatter?.audience;
  return typeof a === "string" && a.trim() ? a.trim() : defaultAudience();
}

export function audienceAllows(audience, groups) {
  if (!Array.isArray(groups)) return true;
  if (audience === OPEN_AUDIENCE) return true;
  return groups.includes(audience) || groups.includes(ADMIN_GROUP);
}

function walkShared(dir, base = dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkShared(abs, base, out);
    else if (ent.isFile() && ent.name.endsWith(".md")) {
      const rel = path.relative(base, abs).split(path.sep).join("/");
      if (!isReservedRel(rel)) out.push(rel);
    }
  }
  return out;
}

export function listSharedConcepts({ includeBody = false, groups } = {}) {
  const root = sharedDir();
  if (!root) return [];
  const out = [];
  for (const rel of walkShared(root)) {
    try {
      const page = splitFrontmatter(fs.readFileSync(path.join(root, rel), "utf8"));
      if (!isValidType(page.frontmatter) || page.frontmatter.visibility !== "team") continue;
      if (!audienceAllows(audienceOf(page.frontmatter), groups)) continue;
      const meta = { ...conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel }), scope: "team" };
      if (!includeBody) delete meta.body;
      out.push({ ...meta, frontmatter: page.frontmatter });
    } catch {
      // unreadable shared page never hides the rest
    }
  }
  return out;
}

export function getSharedConcept(id, { groups } = {}) {
  const root = sharedDir();
  if (!root) return null;
  const rel = relFromConceptId(id);
  try {
    const page = splitFrontmatter(fs.readFileSync(path.join(root, rel), "utf8"));
    if (!isValidType(page.frontmatter) || page.frontmatter.visibility !== "team") return null;
    if (!audienceAllows(audienceOf(page.frontmatter), groups)) return null;
    return {
      ...conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel }),
      scope: "team",
      frontmatter: page.frontmatter,
      backlinks: [],
    };
  } catch {
    return null;
  }
}

// Own concepts win on id collision; the own page is authoritative for its owner.
export function listAllConcepts(opts = {}) {
  const own = listConcepts(opts);
  const seen = new Set(own.map((c) => c.id));
  return [...own, ...listSharedConcepts(opts).filter((c) => !seen.has(c.id))];
}

function insideShared(target) {
  const root = path.resolve(sharedDir() || "") + path.sep;
  return path.resolve(target).startsWith(root);
}

export function publishConcept(id, { by = "unknown", groups } = {}) {
  const root = sharedDir();
  if (!root) throw new Error("sharing_disabled");
  const rel = relFromConceptId(id);
  const target = path.join(root, rel);
  if (!insideShared(target)) throw new Error("invalid shared path");
  const own = getConcept(id);
  if (!own || own.scope !== "own") throw new Error("concept does not exist");
  const audience = audienceOf(own.frontmatter);
  if (!audienceAllows(audience, groups)) throw new Error("publish_not_authorized");
  const source = { id: "knowledge", resource: `knowledge:${by}/${id}`, title: own.title };
  const sources = Array.isArray(own.frontmatter.sources) ? own.frontmatter.sources : [];
  const hasSource = sources.some((s) => s?.resource === source.resource);
  const next = {
    ...own.frontmatter,
    visibility: "team",
    audience,
    sources: hasSource ? sources : [...sources, source],
  };
  const text = dumpPage({ frontmatter: next, body: own.body });
  if (fs.existsSync(target) && fs.readFileSync(target, "utf8") === text) {
    return { ...getSharedConcept(id), published: false, unchanged: true };
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, target);
  return { ...getSharedConcept(id), published: true, unchanged: false };
}

export function unpublishConcept(id) {
  const root = sharedDir();
  if (!root) throw new Error("sharing_disabled");
  const target = path.join(root, relFromConceptId(id));
  if (!insideShared(target)) throw new Error("invalid shared path");
  if (!fs.existsSync(target)) return false;
  fs.rmSync(target);
  return true;
}

// ── Public read-only publication (openspec: knowledge-publication) ──────────
//
// An explicit, anonymous projection written to its own snapshot directory. It
// never alters the owner's page or the team shared copy, so the public surface
// cannot expose anything that was not explicitly published.
export function publishPublicConcept(id, { groups } = {}) {
  if (!publicationEnabled()) throw new Error("publication_disabled");
  const own = getConcept(id);
  if (!own || own.scope !== "own") throw new Error("concept does not exist");
  if (!audienceAllows(audienceOf(own.frontmatter), groups)) throw new Error("publish_not_authorized");
  const projection = publicProjection(own);
  writePublicProjection(projection);
  return projection;
}

export function unpublishPublicConcept(id) {
  if (!publicationEnabled()) throw new Error("publication_disabled");
  return removePublicProjection(id);
}

export { listPublicProjections, getPublicProjection, publicationEnabled };

function atomicWrite(abs, text) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, abs);
}

// Rebuild the derived index from the bundle. Full replace keeps it idempotent.
export function rebuildIndex() {
  ensureDir();
  const rels = walkMarkdown(knowledgeDir());
  const pages = [];
  const links = [];
  const ids = new Set();
  for (const rel of rels) {
    try {
      const page = readRel(rel);
      if (!isValidType(page.frontmatter)) continue;
      const meta = conceptMeta({ frontmatter: page.frontmatter, body: page.body, rel });
      ids.add(meta.id);
      pages.push(meta);
      for (const l of extractLinks(page.body)) {
        const r = resolveLink(rel, l.target);
        if (r.kind !== "concept" || r.id === meta.id) continue;
        links.push({ fromId: meta.id, toId: r.id, resolved: false });
      }
      for (const id of meta.related || []) {
        if (id && id !== meta.id) links.push({ fromId: meta.id, toId: id, resolved: false });
      }
    } catch {
      // skip unreadable page
    }
  }
  for (const l of links) l.resolved = ids.has(l.toId);
  storagePort.replaceKnowledgeIndex(pages, links);
  return { pages: pages.length, links: links.length };
}

export function writeConcept({ id, frontmatter, body, rel }) {
  const conceptRel = rel || relFromConceptId(id);
  if (!conceptRel || conceptRel.startsWith("..")) throw new Error("invalid concept path");
  if (!isValidType(frontmatter)) throw new Error("concept requires a non-empty type");
  const errors = lintConcept({ rel: conceptRel, frontmatter }).filter((d) => d.severity === "error");
  if (errors.length) throw new Error(errors.map((d) => d.message).join("; "));
  atomicWrite(path.join(ensureDir(), conceptRel), dumpPage({ frontmatter, body: body ?? "" }));
  rebuildIndex();
  return getConcept(conceptIdFromRel(conceptRel));
}

export function createConcept({
  id,
  type = "Note",
  title,
  description,
  body = "",
  by = "human:unknown",
  space,
  audience,
} = {}) {
  const fullId =
    id || path.posix.join(space || "notes", uniqueSlug(title || type || "concept"));
  const frontmatter = newConceptFrontmatter({ type, title, description, by });
  if (typeof audience === "string" && audience.trim()) frontmatter.audience = audience.trim();
  const seededBody = body && body.trim() ? body : (TEMPLATES[type] ?? "");
  return writeConcept({ id: fullId, frontmatter, body: seededBody });
}

function uniqueSlug(title) {
  const base =
    String(title || "")
      .toLowerCase()
      .replace(/[^a-z0-9一-鿿]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || `concept-${Date.now()}`;
  let id = base;
  let n = 2;
  while (fs.existsSync(path.join(knowledgeDir(), `${id}.md`))) id = `${base}-${n++}`;
  return id;
}

export function deleteConcept(id) {
  const rel = relFromConceptId(id);
  const abs = path.join(knowledgeDir(), rel);
  if (!fs.existsSync(abs)) return false;
  fs.rmSync(abs);
  rebuildIndex();
  return true;
}

export function updateConceptFrontmatter(id, patch) {
  const concept = getConcept(id);
  if (!concept) throw new Error("concept does not exist");
  const frontmatter = { ...concept.frontmatter, ...patch };
  return writeConcept({ id, frontmatter, body: concept.body });
}

export function verifyConcept(id, humanId) {
  const who = String(humanId || "").trim();
  if (!who.startsWith("human:")) throw new Error("verification requires a human:<id> actor");
  const concept = getConcept(id);
  if (!concept) throw new Error("concept does not exist");
  const prev = Array.isArray(concept.frontmatter.verified)
    ? concept.frontmatter.verified
    : concept.frontmatter.verified
      ? [concept.frontmatter.verified]
      : [];
  const verified = [...prev, { by: who, at: new Date().toISOString() }];
  return writeConcept({ id, frontmatter: { ...concept.frontmatter, verified }, body: concept.body });
}

// ── Bulk authoring operations (openspec: knowledge-authoring-ops) ────────────
//
// Each item is attempted independently: one bad id cannot roll back or abort
// the rest. The caller gets a per-item report and decides what to retry. That
// is deliberate — the bundle is the source of truth and a partial success is
// still real, unlike a transaction spanning files and the shared copy.

export const BULK_ACTIONS = new Set(["publish", "status", "tags", "review"]);
const BULK_STATUSES = new Set(["draft", "stable", "deprecated"]);

export function bulkConcepts({ ids = [], action, status, supersededBy, tags, by = "unknown" } = {}) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map((id) => String(id || "").trim()).filter(Boolean))];
  if (!list.length) throw new Error("ids is required");
  if (!BULK_ACTIONS.has(action)) throw new Error(`unknown bulk action: ${action}`);
  if (action === "status" && !BULK_STATUSES.has(status)) {
    throw new Error(`status must be one of ${[...BULK_STATUSES].join(", ")}`);
  }
  if (action === "tags" && (!Array.isArray(tags) || tags.some((t) => typeof t !== "string"))) {
    throw new Error("tags must be an array of strings");
  }
  if (action === "review" && !String(by || "").startsWith("human:")) {
    throw new Error("verification requires a human:<id> actor");
  }

  const results = list.map((id) => {
    try {
      if (action === "publish") {
        const page = publishConcept(id, { by });
        return { id, ok: true, published: page.published, unchanged: page.unchanged };
      }
      if (action === "status") {
        const patch = { status };
        if (status === "deprecated" && supersededBy) patch.superseded_by = supersededBy;
        const page = updateConceptFrontmatter(id, patch);
        return { id, ok: true, status: page.status, supersededBy: page.supersededBy };
      }
      if (action === "tags") {
        const page = updateConceptFrontmatter(id, { tags: tags.map((t) => t.trim()).filter(Boolean) });
        return { id, ok: true, tags: page.tags };
      }
      const page = verifyConcept(id, by);
      return { id, ok: true, trust: page.trust, verifiedAt: page.verifiedAt };
    } catch (err) {
      return { id, ok: false, error: err.message };
    }
  });
  const succeeded = results.filter((r) => r.ok).length;
  return { action, total: list.length, succeeded, failed: list.length - succeeded, results };
}

export function addLink(fromId, toId, { remove = false } = {}) {
  const concept = getConcept(fromId);
  if (!concept) throw new Error("concept does not exist");
  const target = `/${relFromConceptId(toId)}`;
  const marker = `[${toId}](${target})`;
  if (remove) {
    const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const next = concept.body.replace(new RegExp(`\\s*${escaped}`, "g"), "").trimEnd();
    return writeConcept({ id: fromId, frontmatter: concept.frontmatter, body: next });
  }
  if (concept.body.includes(marker)) return concept;
  const body = `${concept.body.trimEnd()}\n\n${marker}\n`;
  return writeConcept({ id: fromId, frontmatter: concept.frontmatter, body });
}

// ── Rename with full link rewrite ───────────────────────────────────────────
//
// A concept id is its path, so renaming is a move plus a rewrite of every
// Markdown link that resolved to the old id. All writes happen synchronously
// against one bundle, then the index is rebuilt once; readers never see a
// half-renamed state between calls.

function rewriteLinkTargets(body, fromRel, oldId, newRel) {
  return String(body).replace(/\[([^\]]*)\]\(\s*([^)\s]+)([^)]*)\)/g, (whole, text, target) => {
    const resolved = resolveLink(fromRel, target);
    if (resolved.kind !== "concept" || resolved.id !== oldId) return whole;
    const anchor = target.includes("#") ? `#${target.split("#").slice(1).join("#")}` : "";
    return `[${text}](/${newRel}${anchor})`;
  });
}

export function renameConcept(oldId, newId, { keepStub = false, by = "process:rename" } = {}) {
  const oldRel = relFromConceptId(oldId);
  const newRel = relFromConceptId(newId);
  const oldAbs = path.join(ensureDir(), oldRel);
  const newAbs = path.join(knowledgeDir(), newRel);
  if (!fs.existsSync(oldAbs)) throw new Error("concept does not exist");
  if (fs.existsSync(newAbs)) throw new Error("rename target already exists");
  const moved = getConcept(oldId);
  if (!moved) throw new Error("concept is not a valid concept");

  const rewritten = [];
  for (const rel of walkMarkdown(knowledgeDir())) {
    if (rel === oldRel) continue;
    const page = readRel(rel);
    const body = rewriteLinkTargets(page.body, rel, oldId, newRel);
    if (body !== page.body) rewritten.push({ rel, frontmatter: page.frontmatter, body });
  }
  const movedBody = rewriteLinkTargets(moved.body, oldRel, oldId, newRel);
  for (const item of rewritten) {
    atomicWrite(path.join(knowledgeDir(), item.rel), dumpPage({ frontmatter: item.frontmatter, body: item.body }));
  }
  atomicWrite(newAbs, dumpPage({ frontmatter: moved.frontmatter, body: movedBody }));
  fs.rmSync(oldAbs);
  if (keepStub) {
    const stub = {
      type: moved.type || "Note",
      title: moved.title,
      status: "deprecated",
      superseded_by: `/${newRel}`,
      generated: { by, at: new Date().toISOString() },
    };
    atomicWrite(oldAbs, dumpPage({ frontmatter: stub, body: `Moved to [${moved.title}](/${newRel}).\n` }));
  }
  rebuildIndex();
  return getConcept(conceptIdFromRel(newRel));
}

// ── Search (structure-aware) ────────────────────────────────────────────────
//
// Lexical terms are OR'd like the document index. CJK routing reuses the
// measured rule: trigram only serves >=3-character windows, so shorter CJK
// queries go to unicode61 and then to the LIKE escape hatch.

function matchExprFor(query) {
  const terms = String(query || "")
    .split(/\s+/)
    .map((t) => t.replace(/"/g, ""))
    .filter(Boolean)
    .map((t) => `"${t}"`);
  return terms.length ? terms.join(" OR ") : null;
}

const hasNonAscii = (s) => /\P{ASCII}/u.test(s);

const TRUST_RANK = { "human-reviewed": 3, "machine-confirmed": 2, unverified: 1 };

function lexicalConceptHits(query, { limit = 10 } = {}) {
  const expr = matchExprFor(query);
  if (!expr) return [];
  const q = String(query);
  const viaTrigram = hasNonAscii(q) && q.trim().length >= 3;
  let rows = viaTrigram ? storagePort.searchKnowledgeFtsTrigram(expr, { limit }) : storagePort.searchKnowledgeFts(expr, { limit });
  let via = viaTrigram ? "trigram" : "fts";
  if (!rows.length) {
    rows = storagePort.searchKnowledgeFts(expr, { limit });
    via = "fts";
  }
  if (!rows.length) {
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    rows = storagePort.likeKnowledgePages(like, { limit });
    via = "like";
  }
  return rows.map((r) => ({ id: r.id, title: r.title, snippet: r.snippet || "", via }));
}

function decorate(hit, { expansion = false } = {}) {
  const row = storagePort.getKnowledgePageRow(hit.id);
  if (!row) return null;
  const base = {
    kind: "concept",
    id: row.id,
    scope: "own",
    title: row.title || row.id,
    type: row.type || "",
    status: row.status,
    trust: row.trust,
    stale: Boolean(row.stale),
    supersededBy: row.superseded_by || null,
    snippet: hit.snippet,
    via: hit.via,
    expansion,
  };
  if (row.type === "Attested Computation") {
    const latest = storagePort.latestKnowledgeAttestation(row.id);
    base.attested = latest?.verdict || "unknown";
    base.computedAt = latest?.computedAt || null;
  }
  return base;
}

// Rank: deprecated resolves to its replacement; stale and low trust sort down.
function overlapScore(text, query) {
  const hay = String(text || "").toLowerCase();
  const terms = String(query || "").split(/\s+/).filter(Boolean);
  if (!hay || !terms.length) return 0;
  return terms.filter((t) => hay.includes(t)).length / terms.length;
}

function priorScore(hit) {
  let s = 0;
  s += (TRUST_RANK[hit.trust] || 0) / 10;
  if (hit.stale) s -= 1;
  if (hit.status === "draft") s -= 0.1;
  return s;
}

export function searchConcepts(query, { limit = 10, includeDeprecated = false, groups } = {}) {
  const base = lexicalConceptHits(query, { limit: Math.max(limit * 2, 10) });
  const seen = new Set();
  const hits = [];
  for (const raw of base) {
    if (seen.has(raw.id)) continue;
    seen.add(raw.id);
    const hit = decorate(raw);
    if (!hit) continue;
    if (hit.status === "deprecated") {
      if (hit.supersededBy) {
        const replacement = getConcept(hit.supersededBy.replace(/\.md$/, "").replace(/^\//, ""));
        const replHit = replacement && {
          kind: "concept",
          id: replacement.id,
          title: replacement.title,
          type: replacement.type,
          status: replacement.status,
          trust: replacement.trust,
          stale: replacement.stale,
          supersededBy: null,
          snippet: hit.snippet,
          via: hit.via,
          expansion: false,
          replacementOf: hit.id,
        };
        if (replHit && !seen.has(replHit.id)) {
          seen.add(replHit.id);
          hits.push(replHit);
        }
        continue;
      }
      if (!includeDeprecated) continue;
    }
    hits.push(hit);
  }

  // One-hop expansion over links/backlinks, bounded.
  const EXPAND_LIMIT = 5;
  const q = String(query || "").toLowerCase();
  const slots = Math.max(0, Number(process.env.KNOWLEDGE_EXPANSION_SLOTS) || 0);
  const expansions = [];
  for (const hit of hits.slice(0, 3)) {
    const concept = getConcept(hit.id);
    if (!concept) continue;
    const targets = new Set([
      ...extractLinks(concept.body)
        .map((l) => resolveLink(relFromConceptId(hit.id), l.target))
        .filter((r) => r.kind === "concept" && !seen.has(r.id))
        .map((r) => r.id),
      ...(concept.backlinks || []).map((b) => b.fromId).filter((id) => !seen.has(id)),
      ...(concept.related || []).filter((id) => !seen.has(id)),
    ]);
    for (const id of targets) {
      if (expansions.length >= EXPAND_LIMIT) break;
      seen.add(id);
      const raw = { id, title: "", snippet: "", via: "link" };
      const hit = decorate(raw, { expansion: true });
      if (hit) {
        if (slots > 0) {
          const c = getConcept(id);
          hit.overlap = overlapScore(`${c?.title || ""} ${c?.description || ""} ${c?.body || ""}`, q);
        }
        expansions.push(hit);
      }
    }
    if (expansions.length >= EXPAND_LIMIT) break;
  }

  const sharedHits = listSharedConcepts({ includeBody: true, groups })
    .filter((c) => !seen.has(c.id))
    .filter((c) => {
      const hay = `${c.title}\n${c.description}\n${c.body || ""}`.toLowerCase();
      return q && hay.includes(q);
    })
    .slice(0, limit)
    .map((c) => ({
      kind: "concept",
      id: c.id,
      scope: "team",
      title: c.title,
      type: c.type,
      status: c.status,
      trust: c.trust,
      stale: c.stale,
      supersededBy: c.supersededBy,
      snippet: String(c.body || "").slice(0, 160),
      via: "shared",
      expansion: false,
    }));

  const n = Math.max(1, Math.min(20, limit));
  const scored = [...hits, ...expansions, ...sharedHits]
    .map((h) => {
      const expPenalty = h.expansion ? (slots > 0 ? 0.2 * (h.overlap || 0) - 0.2 : -0.5) : 0;
      return { ...h, score: priorScore(h) + expPenalty - (h.scope === "team" ? 0.2 : 0) };
    })
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  let output = scored;
  if (slots > 0) {
    const direct = scored.filter((h) => !h.expansion);
    const exp = scored.filter((h) => h.expansion && (h.overlap || 0) > 0);
    const take = Math.min(slots, n);
    const head = direct.slice(0, Math.max(0, n - take));
    const chosen = exp.slice(0, take);
    const rest = scored.filter((h) => !head.includes(h) && !chosen.includes(h));
    output = [...head, ...chosen, ...rest];
  }
  const results = output.slice(0, n).map(({ score, ...h }) => h);
  // Record search citations (best-effort, never fails the search)
  try {
    const citations = results.map((h) => ({ concept_id: h.id, via: "search" }));
    storagePort.recordKnowledgeCitations(citations);
  } catch {}
  return results;
}

// ── Source projections ──────────────────────────────────────────────────────

export function sourceConceptId(docId) {
  return `sources/${docId}`;
}

export function projectDocument(doc) {
  if (!doc?.id) return null;
  const id = sourceConceptId(doc.id);
  const existing = getConcept(id);
  const frontmatter = {
    type: "Source",
    title: doc.name || doc.id,
    description: existing?.frontmatter?.description || `入库文档：${doc.name || doc.id}`,
    status: "stable",
    generated: existing?.frontmatter?.generated || {
      by: "process:document-ingest",
      at: doc.addedAt || new Date().toISOString(),
    },
    sources: [{ id: String(doc.id), resource: `doc:${doc.id}`, title: doc.name || doc.id }],
  };
  const body = `原始文件：${doc.name || doc.id}\n\n用 library 工具读取：\`doc_id=${doc.id}\`。\n`;
  if (existing && existing.body === body && JSON.stringify(existing.frontmatter) === JSON.stringify(frontmatter)) {
    return existing;
  }
  return writeConcept({ id, frontmatter, body });
}

export function removeDocumentProjection(docId) {
  return deleteConcept(sourceConceptId(docId));
}

export function reconcileSourceProjections(documents = []) {
  const live = new Set(documents.map((d) => sourceConceptId(d.id)));
  for (const concept of listConcepts({ includeBody: false })) {
    if (!concept.id.startsWith("sources/")) continue;
    if (!live.has(concept.id)) deleteConcept(concept.id);
  }
}

export function isKnowledgeReady() {
  try {
    return fs.existsSync(knowledgeDir());
  } catch {
    return false;
  }
}

// ── Citation declaration (openspec: knowledge-usage-evidence 5.2) ─────────────
// Callers explicitly declare they cited certain concepts. Only 'cite' via is
// recorded; this is separate from automatic search citations.

export function declareCitations(conceptIds, { ref } = {}) {
  if (!Array.isArray(conceptIds) || !conceptIds.length) return 0;
  const now = new Date().toISOString();
  const citations = conceptIds
    .map((id) => String(id).trim())
    .filter(Boolean)
    .map((id) => ({ concept_id: id, at: now, via: "cite", ref: ref ? String(ref).slice(0, 500) : null }));
  return storagePort.recordKnowledgeCitations(citations);
}

// ── Review queue (openspec: knowledge-usage-evidence 5.5) ──────────────────────
// AI proposes concepts for human review based on citation signals. Human accepts
// (writes human: verification event), ignores (enters cooldown), or new evidence
// breaks cooldown.

const REVIEW_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function proposeReviewQueue({ since, limit = 50 } = {}) {
  const agg = storagePort.aggregateKnowledgeCitations({ since });
  const now = Date.now();
  const proposals = [];
  for (const row of agg) {
    const concept = getConcept(row.conceptId);
    if (!concept) continue;
    // Skip if already human-reviewed
    if (concept.trust === "human-reviewed") continue;
    // Check cooldown: last ignore event for this concept
    const lastIgnore = storagePort.listKnowledgeCitations({ conceptId: row.conceptId, via: "ignore" })[0];
    if (lastIgnore && (now - Date.parse(lastIgnore.at)) < REVIEW_COOLDOWN_MS) continue;
    // Build reason
    const reasons = [];
    if (row.citeCount > 0) reasons.push(`cited ${row.citeCount}x`);
    if (row.hitCount > 10) reasons.push(`searched ${row.hitCount}x`);
    if (concept.trust === "unverified") reasons.push("unverified");
    if (concept.supersededBy) reasons.push(`superseded by ${concept.supersededBy}`);
    proposals.push({
      conceptId: row.conceptId,
      title: concept.title,
      trust: concept.trust,
      hitCount: row.hitCount,
      citeCount: row.citeCount,
      lastUsedAt: row.lastUsedAt,
      supersededBy: concept.supersededBy,
      reason: reasons.join("; "),
    });
  }
  // Sort: superseded first, then by citeCount desc, then hitCount desc
  return proposals
    .sort((a, b) => (b.supersededBy ? 1 : 0) - (a.supersededBy ? 1 : 0) || b.citeCount - a.citeCount || b.hitCount - a.hitCount)
    .slice(0, limit);
}

export function acceptReviewProposal(conceptId, humanId) {
  const who = String(humanId || "").trim();
  if (!who.startsWith("human:")) throw new Error("review acceptance requires a human:<id> actor");
  return verifyConcept(conceptId, who);
}

export function ignoreReviewProposal(conceptId, { reason } = {}) {
  // Record an 'ignore' citation to establish cooldown
  const now = new Date().toISOString();
  storagePort.recordKnowledgeCitations([{ concept_id: conceptId, at: now, via: "ignore", ref: reason ? String(reason).slice(0, 500) : null }]);
  return { ok: true, conceptId, ignoredAt: now };
}

// ── Knowledge feed (openspec: knowledge-feed 6.1/6.2/6.3) ─────────────────────

const SLICE_KEYS = new Set(["types", "min_trust", "status", "tags", "spaces", "map", "include_deprecated"]);
const VALID_TRUST = new Set(["unverified", "machine-confirmed", "human-reviewed"]);
const VALID_STATUS = new Set(["draft", "stable", "deprecated"]);

export function normalizeSlice(slice) {
  if (!slice || typeof slice !== "object") throw new Error("slice must be an object");
  const unknown = Object.keys(slice).filter((k) => !SLICE_KEYS.has(k));
  if (unknown.length) throw new Error(`unknown slice keys: ${unknown.join(", ")}`);
  const out = {};
  if (slice.types) {
    if (!Array.isArray(slice.types)) throw new Error("types must be array");
    out.types = slice.types.filter((t) => KNOWLEDGE_TYPES.includes(t));
  }
  if (slice.min_trust) {
    if (!VALID_TRUST.has(slice.min_trust)) throw new Error(`min_trust must be one of ${[...VALID_TRUST].join(", ")}`);
    out.min_trust = slice.min_trust;
  }
  if (slice.status) {
    if (!Array.isArray(slice.status)) throw new Error("status must be array");
    out.status = slice.status.filter((s) => VALID_STATUS.has(s));
  }
  if (slice.tags) {
    if (!Array.isArray(slice.tags)) throw new Error("tags must be array");
    out.tags = slice.tags.map((t) => String(t).trim()).filter(Boolean);
  }
  if (slice.spaces) {
    if (!Array.isArray(slice.spaces)) throw new Error("spaces must be array");
    out.spaces = slice.spaces.map((s) => String(s).trim()).filter(Boolean);
  }
  if (slice.map) {
    if (typeof slice.map !== "string") throw new Error("map must be a string (MOC concept id)");
    out.map = slice.map;
  }
  if (slice.include_deprecated !== undefined) {
    out.include_deprecated = Boolean(slice.include_deprecated);
  }
  // Default min_trust to human-reviewed if not specified
  if (!out.min_trust) out.min_trust = "human-reviewed";
  return out;
}

export function sliceMatches(slice, concept) {
  // types
  if (slice.types && !slice.types.includes(concept.type)) return false;
  // min_trust
  const trustRank = { unverified: 1, "machine-confirmed": 2, "human-reviewed": 3 };
  if (slice.min_trust && trustRank[concept.trust] < trustRank[slice.min_trust]) return false;
  // status
  if (slice.status && !slice.status.includes(concept.status)) return false;
  // tags
  if (slice.tags && slice.tags.length) {
    const conceptTags = Array.isArray(concept.tags) ? concept.tags : [];
    if (!slice.tags.some((t) => conceptTags.includes(t))) return false;
  }
  // spaces (prefix match on concept id)
  if (slice.spaces && slice.spaces.length) {
    if (!slice.spaces.some((sp) => concept.id.startsWith(sp))) return false;
  }
  // map (MOC reachability - simplified: check if concept is in map's subtree via links)
  // For now, skip map filtering as it requires graph traversal
  // include_deprecated
  if (!slice.include_deprecated && concept.status === "deprecated") return false;
  return true;
}

export function filterBySlice(concepts, slice, { relaxRejected = false } = {}) {
  const normalized = normalizeSlice(slice);
  const results = [];
  const rejected = [];
  for (const c of concepts) {
    if (sliceMatches(normalized, c)) {
      results.push(c);
    } else {
      rejected.push({ id: c.id, reason: "slice mismatch" });
    }
  }
  if (!relaxRejected && rejected.length) {
    throw { code: "SLICE_VIOLATION", rejected: rejected.map((r) => r.id) };
  }
  return { results, rejected };
}

// Feed management (CRUD + rotate/disable/enable/delete)
export function createFeed({ id, ownerScope, label, slice, expiresAt } = {}) {
  const normalized = normalizeSlice(slice);
  return storagePort.createKnowledgeFeed({ id, ownerScope, label, slice: normalized, expiresAt });
}

export function getFeed(id) {
  return storagePort.getKnowledgeFeed(id);
}

export function listFeeds({ ownerScope } = {}) {
  return storagePort.listKnowledgeFeeds({ ownerScope });
}

export function updateFeed(id, patch) {
  if (patch.slice) patch.slice = normalizeSlice(patch.slice);
  return storagePort.updateKnowledgeFeed(id, patch);
}

export function rotateFeed(id) {
  return storagePort.rotateKnowledgeFeedKey(id);
}

export function disableFeed(id) {
  return storagePort.updateKnowledgeFeed(id, { disabledAt: new Date().toISOString() });
}

export function enableFeed(id) {
  return storagePort.updateKnowledgeFeed(id, { disabledAt: null });
}

export function deleteFeed(id) {
  return storagePort.deleteKnowledgeFeed(id);
}

// Read path with feed enforcement
export function searchConceptsWithFeed(query, { limit = 10, includeDeprecated = false, groups, feedId } = {}) {
  const results = searchConcepts(query, { limit: limit * 2, includeDeprecated, groups });
  if (!feedId) return { results, feed: null };
  const feed = getFeed(feedId);
  if (!feed) throw { code: "FEED_NOT_FOUND", feedId };
  if (feed.disabledAt) throw { code: "FEED_DISABLED", feedId };
  if (feed.expiresAt && Date.parse(feed.expiresAt) < Date.now()) throw { code: "FEED_EXPIRED", feedId };
  const { results: filtered, rejected } = filterBySlice(results, feed.slice);
  storagePort.recordKnowledgeFeedRead(feedId);
  return {
    results: filtered.slice(0, limit),
    feed: { id: feed.id, sliceHash: feed.sliceHash },
    rejected: rejected.length ? rejected : undefined,
  };
}

export function getConceptWithFeed(id, { feedId } = {}) {
  const concept = getConcept(id);
  if (!concept) return null;
  if (!feedId) return { concept, feed: null };
  const feed = getFeed(feedId);
  if (!feed) throw { code: "FEED_NOT_FOUND", feedId };
  if (feed.disabledAt) throw { code: "FEED_DISABLED", feedId };
  if (feed.expiresAt && Date.parse(feed.expiresAt) < Date.now()) throw { code: "FEED_EXPIRED", feedId };
  // Check if concept matches slice
  if (!sliceMatches(feed.slice, concept)) {
    // If deprecated and has supersededBy, return the replacement
    if (concept.status === "deprecated" && concept.supersededBy) {
      const replacement = getConcept(concept.supersededBy.replace(/\.md$/, "").replace(/^\//, ""));
      if (replacement && sliceMatches(feed.slice, replacement)) {
        return { concept: replacement, feed: { id: feed.id, sliceHash: feed.sliceHash }, replaced: true };
      }
    }
    throw { code: "FEED_VIOLATION", conceptId: id, feedId };
  }
  storagePort.recordKnowledgeFeedRead(feedId);
  return { concept, feed: { id: feed.id, sliceHash: feed.sliceHash } };
}

export { statusOf, isStale, supersededBy, trustTier };
