// Fleet knowledge-page digest (inject-team-knowledge-into-fleet-context).
//
// Pure: the boundary filter and the render live here so the security-relevant
// half has a unit test without booting the server. A knowledge page is visible
// only when its `project` passes conceptInBoundary — the SAME rule the library
// MCP enforces (scope-team-knowledge-boundary). This module never widens it:
// an unreadable page or a foreign project is dropped, not assumed visible.
import { conceptInBoundary } from "./library-boundary.js";

export const KNOWLEDGE_MAX_HITS = 4;
export const KNOWLEDGE_SNIPPET_CHARS = 120;

// hits come from knowledge.searchConcepts (already audience/groups-scoped for
// shared pages). getConcept(id) reads the page frontmatter — the project is
// the only boundary axis knowledge pages have.
export function selectKnowledgeHits(hits, { boundary, getConcept, limit = KNOWLEDGE_MAX_HITS } = {}) {
  if (!Array.isArray(hits) || typeof getConcept !== "function") return [];
  const kept = [];
  for (const h of hits) {
    const page = getConcept(h.id);
    if (!page) continue;
    if (!conceptInBoundary(page.frontmatter?.project ?? null, boundary)) continue;
    kept.push(h);
    if (kept.length >= limit) break;
  }
  return kept;
}

export function renderKnowledgeDigest(hits) {
  if (!Array.isArray(hits) || !hits.length) return null;
  const lines = hits.map((h) =>
    `- ${h.title || h.id} [id: ${h.id}] trust=${h.trust ?? "?"}${h.stale ? " stale" : ""}：` +
    String(h.snippet ?? "").replace(/\s+/g, " ").slice(0, KNOWLEDGE_SNIPPET_CHARS));
  // source/hits line is the排障 face (D5): "not injected" must be readable as
  // "the provider ran and this is what it found", never as "no knowledge".
  return `（来源：团队知识库 · source=knowledge · 命中 ${hits.length} 条）\n${lines.join("\n")}`;
}

export function buildKnowledgeDigest(hits, opts) {
  return renderKnowledgeDigest(selectKnowledgeHits(hits, opts));
}
