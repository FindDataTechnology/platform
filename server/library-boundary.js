// Pure retrieval-boundary math for the library MCP server
// (scope-team-knowledge-boundary). No IO: the DB lookups stay in
// library-mcp.js and arrive as plain lists, so the deny-by-default rule below
// is testable without opening a library.
//
// Vocabulary:
//   project      the member's team knowledge space (LIBRARY_PROJECT_ID)
//   collections  the member's pinned document collections (LIBRARY_COLLECTIONS)
//   bound        an explicit member marker (LIBRARY_BOUND) — a fleet member
//                with no binding MUST NOT fall back to the whole account (D2)
//
// A boundary is either inactive (no marker, no project, no collections = the
// pre-change whole-account view used by the shared chat lane) or active. When
// active and nothing is bound, the view is EMPTY — not the whole account.

export function resolveBoundary({
  projectId = null,
  collectionIds = [],
  bound = false,
  collectionsInProject = [],
  sharedCollections = [],
} = {}) {
  const pinned = [...new Set(collectionIds.map((c) => String(c || "").trim()).filter(Boolean))];
  if (pinned.length) {
    return { active: true, projectId, collections: new Set([...pinned, ...sharedCollections]) };
  }
  if (projectId) {
    return { active: true, projectId, collections: new Set([...collectionsInProject, ...sharedCollections]) };
  }
  if (bound) return { active: true, projectId: null, collections: new Set() };
  return { active: false, projectId: null, collections: null };
}

// Pages with no project are the explicit shared bucket: visible under a
// boundary, but never a bridge to another team's project pages. A page that
// names a project is visible only to that project's members.
export function conceptInBoundary(conceptProject, boundary) {
  if (!boundary.active) return true;
  if (!conceptProject) return true;
  return Boolean(boundary.projectId) && conceptProject === boundary.projectId;
}

// Documents are in a space through their collections. A loose document (no
// collection) has no space, so a bound member does not see it — that is the
// deny-by-default half: the absence of a binding can never widen the view.
export function docInBoundary(memberships, boundary) {
  if (!boundary.active) return true;
  if (!memberships.length) return false;
  return memberships.some((id) => boundary.collections.has(id));
}
