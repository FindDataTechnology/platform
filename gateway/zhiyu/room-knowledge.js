// Room seat → knowledge bridge (openspec: room-knowledge-bridge).
// The gateway has no library-MCP child of its own, so this module reuses the
// SAME searchConcepts face the MCP calls, with the caller's room-derived groups
// and the member-bound library collections. No new index, no vector layer.
import { audienceAllows, audienceOf } from "../../knowledge-store.js";

const REF_LIMIT = 10;

export function roomKnowledgeGroups({ room = {}, sender = null, members = [] } = {}) {
  if (!sender?.ref) return []; // guests never inherit another member's audience
  const active = members.filter((m) => m.state !== "left" && m.state !== "inactive");
  const self = active.find((m) => m.ref === sender.ref && (m.kind === "user" || m.kind === "facade"));
  if (!self) return [];
  const groups = [];
  const add = (g) => { if (g && !groups.includes(g)) groups.push(g); };
  add(room.ownerEmail === sender.ref ? sender.ref : null);
  for (const m of active) {
    if ((m.kind === "user" || m.kind === "facade") && (m.onBehalfOf === sender.ref || m.ref === sender.ref)) {
      add(m.ref?.includes("@") ? m.ref : null);
      add(m.onBehalfOf);
    }
  }
  return groups;
}

export function boundCollections({ knowledge = {} } = {}) {
  const raw = knowledge.collections ?? knowledge.libraryCollections ?? [];
  return Array.isArray(raw) ? raw.filter((c) => typeof c === "string" && c.startsWith("library:")).map((c) => c.slice("library:".length)) : [];
}

// The room-bound team space (scope-team-knowledge-boundary D4): the seat's
// knowledge profile carries the same project id the member patch stamps.
export function boundProject({ knowledge = {} } = {}) {
  const raw = knowledge.project ?? knowledge.space ?? null;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export async function roomKnowledgeHits({
  query = "",
  groups = [],
  collections = [],
  project = null,
  scopeRequired = false,
  searchConcepts,
  getConcept = () => true,
  limit = 5,
} = {}) {
  if (!String(query).trim() || typeof searchConcepts !== "function") return { block: "", refs: [] };
  // Deny-by-default (D2/D4): an enabled room lane with no bound space or
  // collections reads nothing rather than falling back to the whole account.
  if (scopeRequired && !project && !collections.length) return { block: "", refs: [] };
  try {
    const all = await searchConcepts(String(query).trim(), { limit, groups });
    const hits = all
      .filter((h) => {
        // searchConcepts scopes shared pages by groups; own-bundle hits need
        // the same boundary check the REST face applies.
        if (collections.length && !collections.includes(h.id) && !collections.some((c) => h.id.startsWith(`${c}/`))) return false;
        const visible = getConcept(h.id, { groups });
        if (!visible) return false;
        // Cross-space pages are invisible by default; a page with no project
        // is the explicit shared bucket and stays visible.
        const pageProject = visible.frontmatter?.project ?? null;
        if (project && pageProject && pageProject !== project) return false;
        // The gateway reads the owner's bundle as its own; getConcept does not
        // scope own pages, so a guest must not inherit the owner's audience.
        if (!audienceAllows(audienceOf(visible.frontmatter), groups)) return false;
        h.id = visible.id || h.id; // resolution may point at a replacement page
        return true;
      })
      .slice(0, REF_LIMIT);
    if (!hits.length) return { block: "", refs: [] };
    const refs = [...new Set(hits.map((h) => String(h.id)))].slice(0, REF_LIMIT);
    const lines = hits.map((h) => `- [${h.title || h.id}](/knowledge?page=${encodeURIComponent(h.id)})：${String(h.snippet || "").replace(/\s+/g, " ").slice(0, 120)}`);
    return { block: `### 资料库命中 / Library hits\n${lines.join("\n")}`, refs };
  } catch {
    return { block: "", refs: [] }; // knowledge is an aid, never a gate on a turn
  }
}
