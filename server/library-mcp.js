// ── Library MCP server (stdio) ───────────────────────────────────────────────
//
// Exposes the document library to the dsh agent as four MCP tools —
// list_library, search_library, read_document, fetch_document_file — so a
// conversation retrieves library content on demand instead of having it
// injected wholesale (design D3/D4). Declared in mcp.json; dsh-profile.js
// mounts it through dsh-mcp-client as mcp__library__<tool>.
//
// Read-only on the library side by construction: it goes through the shared
// search module (documents-search.js) and never writes the database or the
// uploads root. The one write it performs is fetch_document_file copying a
// retained original INTO the agent workspace (add-doc-studio) — workspace
// writes are the agent's home turf, not library state. It opens the same
// SQLite file the platform server writes — safe under WAL because reads here
// are short statements, and a crashed or killed child costs at most one tool
// call (dsh-mcp-client reconnects; the platform server never depends on it).

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import * as db from "../db.js";
import * as search from "../documents-search.js";
import * as knowledge from "../knowledge-store.js";
import {
  conceptInBoundary as conceptAllowedByBoundary,
  docInBoundary,
  resolveBoundary,
} from "./library-boundary.js";
import { storeDir } from "../paths.js";
import { evaluateMemberKnowledgeAccess, parseMemberKnowledgeEnv } from "../lib/team-knowledge.js";
import {
  OriginalNotRetainedError,
  resolveWorkspaceDir,
  storeOriginalInWorkspace,
} from "./library-fetch.js";

// The stdio channel IS the protocol: stdout must carry JSON-RPC and nothing
// else. db.js logs its open line via console.log — reroute logging to stderr
// before the DB opens (module side effects here run only at initDb below).
console.log = (...args) => console.error(...args);

// list_library keeps its answer bounded even against a large library: beyond
// this many docs the listing truncates with a marker (agents should narrow
// with search_library anyway).
const LIST_CAP = 200;

const TOOLS = [
  {
    name: "list_library",
    description:
      "List the documents in the platform's library, with id, name, type, and status. " +
      "With no arguments, also lists collections with their member document ids. " +
      "Use the ids with read_document/search_library.",
    inputSchema: {
      type: "object",
      properties: {
        collection: {
          type: "string",
          description: "Restrict the listing to one collection's member documents (collection id).",
        },
      },
    },
  },
  {
    name: "search_library",
    description:
      "Full-text search over the library's documents. Returns ranked chunk hits with " +
      "the document name, doc id, a locator (loc), and a snippet. Follow up with " +
      "read_document (optionally starting near a hit's loc) for full context.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Free-text query (terms are OR'd)." },
        collection: {
          type: "string",
          description: "Restrict the search to one collection's documents (collection id).",
        },
        doc: { type: "string", description: "Restrict the search to a single document id." },
        limit: { type: "number", description: "Max hits (1-20, default 10)." },
      },
      required: ["query"],
    },
  },
  {
    name: "read_document",
    description:
      "Read one document's extracted text, one page at a time (~8000 characters). " +
      "Pass the nextCursor from a previous call to continue reading.",
    inputSchema: {
      type: "object",
      properties: {
        doc_id: { type: "string", description: "Document id from list_library or a search hit." },
        cursor: {
          type: "number",
          description: "Start offset from a previous call's nextCursor (default 0).",
        },
      },
      required: ["doc_id"],
    },
  },
  {
    name: "fetch_document_file",
    description:
      "Copy a document's ORIGINAL uploaded file (docx, xlsx, pdf, …) from the library " +
      "into the agent workspace under its filename, and return the workspace-relative " +
      "path. Use it when the task needs the real file — editing an uploaded document, " +
      "reformatting, extracting tables — rather than the extracted text from " +
      "read_document. Fails explicitly when the original was not retained (e.g. a " +
      "URL-ingested source).",
    inputSchema: {
      type: "object",
      properties: {
        doc_id: { type: "string", description: "Document id from list_library or a search hit." },
      },
      required: ["doc_id"],
    },
  },
  {
    name: "read_page",
    description:
      "Read one knowledge concept (a wiki page) by id: frontmatter, trust metadata, " +
      "backlinks, and full Markdown body. Use it after search_library returns a " +
      "concept hit (kind=\"concept\").",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Concept id, e.g. decisions/refund (from a search hit)." },
      },
      required: ["id"],
    },
  },
  {
    name: "write_page",
    description:
      "Create or update a knowledge concept. New pages are written as drafts with " +
      "generated.by set to the agent actor. You cannot record human verification; " +
      "a human must review the page. Include the full Markdown body — this replaces " +
      "the existing body.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Concept id to update. Omit to create a new page." },
        type: { type: "string", description: "House type: Tutorial, Howto, Reference, Explanation, Decision, Note, MOC, Source." },
        title: { type: "string" },
        description: { type: "string", description: "One-line summary." },
        body: { type: "string", description: "Full Markdown body." },
        space: { type: "string", description: "Directory for a new page, e.g. decisions." },
        status: { type: "string", description: "draft | stable | deprecated. New pages default to draft." },
      },
    },
  },
  {
    name: "create_knowledge_page",
    description:
      "Write a turn artifact (daily report, anomaly list, contract draft) into the " +
      "knowledge library as a DRAFT page with provenance. Requires sourceRef; " +
      "calling again with the same sourceRef updates the existing page and returns " +
      "its id instead of creating a duplicate. status is always draft, and the page " +
      "stays out of search results until a human reviews it.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Page title." },
        body: { type: "string", description: "Full Markdown body." },
        sourceRef: { type: "string", description: "Required provenance identifier for this artifact (e.g. fleet-run:turn-123/daily-report)." },
        status: { type: "string", enum: ["draft"], description: "Always draft; agent-written pages need human review before they become searchable." },
        type: { type: "string", description: "House type: Tutorial, Howto, Reference, Explanation, Decision, Note, MOC, Source." },
        description: { type: "string", description: "One-line summary." },
        space: { type: "string", description: "Directory for a new page, e.g. reports." },
      },
      required: ["title", "sourceRef"],
    },
  },
  {
    name: "verify_page",
    description:
      "Record a human review of a knowledge concept. Only callable with a human " +
      "identity supplied by the host; agent and process identities are refused.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Concept id to verify." },
      },
      required: ["id"],
    },
  },
  {
    name: "link_pages",
    description:
      "Add or remove a Markdown link from one knowledge concept to another. " +
      "Backlinks update automatically. Use absolute concept ids.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Source concept id." },
        to: { type: "string", description: "Target concept id." },
        remove: { type: "boolean", description: "Remove the link instead of adding it." },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "search_feed",
    description:
      "Search knowledge concepts through a feed (read-only view with slice enforcement). " +
      "Requires a feedId from a previously created feed. Returns only concepts matching the feed's slice. " +
      "The response includes the feed id and slice hash for verification.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Free-text query (terms are OR'd)." },
        feedId: { type: "string", description: "Feed id from feed creation." },
        limit: { type: "number", description: "Max hits (1-20, default 10)." },
      },
      required: ["query", "feedId"],
    },
  },
  {
    name: "read_feed_page",
    description:
      "Read one knowledge concept through a feed (read-only view with slice enforcement). " +
      "Requires a feedId from a previously created feed. Returns the concept only if it matches the feed's slice. " +
      "Deprecated concepts resolve to their replacement if the replacement is in the slice.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Concept id, e.g. decisions/refund." },
        feedId: { type: "string", description: "Feed id from feed creation." },
      },
      required: ["id", "feedId"],
    },
  },
];

// ── Tool implementations (plain strings — the model reads text) ─────────────

// Retrieval boundary (add-knowledge-memory-surface, design D2; extended by
// scope-team-knowledge-boundary): the TOOL SERVER enforces the turn's boundary
// — prompt text is not a boundary. The project id / collections arrive as
// server-set env vars (the lane that spawns this child stamps them).
//
// LIBRARY_BOUND marks a FLEET MEMBER's child. For a member, a missing binding
// is an empty view, never the whole account (deny-by-default, D2). Without the
// marker (the shared chat lane), no project/collections still means the
// pre-change whole-account view, byte-for-byte.
const PROJECT_ID = (process.env.LIBRARY_PROJECT_ID || "").trim() || null;
const BOUND = (process.env.LIBRARY_BOUND || "").trim() === "1";

// Collection whitelist (add-knowledge-memory-surface 3.2): a KB-pinned agent
// (blueprint dataSources `library:<id>`, materialized) gets EXACTLY those
// collections ∪ shared — narrower than a project boundary. Takes precedence
// over LIBRARY_PROJECT_ID when both are present.
const COLLECTION_IDS = (process.env.LIBRARY_COLLECTIONS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Caller groups for the shared-bundle audience ACL (fix-knowledge-search-
// audience-acl). Absent env = trusted internal caller (v1 whole-account view);
// present (even empty) = fail-closed for restricted shared pages.
const GROUPS = process.env.LIBRARY_GROUPS === undefined
  ? undefined
  : String(process.env.LIBRARY_GROUPS).split(",").map((s) => s.trim()).filter(Boolean);

// 逐岗知库权限（team-builder us-tb-member-knowledge-role A1）：成员私有 patch
// 写入 LIBRARY_AUDIENCE / LIBRARY_KNOWLEDGE_PERMISSIONS。两者都缺席 = 岗位未
// 声明（旧行为不变）；出现但残缺 = fail-closed（全拒）。声明存在时，read /
// write / review 都必须在「本岗 audience + 本岗 permissions」之内。
const MEMBER_KNOWLEDGE = parseMemberKnowledgeEnv(process.env);

function currentBoundary() {
  const sharedCollections = db.listCollections({ projectId: null }).map((c) => c.id);
  const collectionsInProject = PROJECT_ID ? db.listCollections({ projectId: PROJECT_ID }).map((c) => c.id) : [];
  return resolveBoundary({ projectId: PROJECT_ID, collectionIds: COLLECTION_IDS, bound: BOUND, collectionsInProject, sharedCollections });
}

function isDocInBoundary(docId) {
  const boundary = currentBoundary();
  if (!boundary.active) return true;
  const memberships = db
    .listCollections()
    .filter((c) => db.listCollectionDocuments(c.id).some((d) => d.id === docId))
    .map((c) => c.id);
  return docInBoundary(memberships, boundary);
}

// Knowledge has no collections, so its boundary uses an explicit frontmatter
// `project`. Under a boundary, shared concepts (no project) are visible and
// another project's concepts answer "does not exist".
function conceptInBoundary(concept) {
  const project =
    concept?.frontmatter?.project ??
    (concept?.id ? knowledge.getConcept(concept.id)?.frontmatter?.project : undefined);
  return conceptAllowedByBoundary(project, currentBoundary());
}

// Audience ACL at the merge point (fix-knowledge-search-audience-acl 2.1):
// searchConcepts already scopes shared hits by groups, but the old leak lived
// here — re-assert the rule so a future change to the search implementation
// cannot silently reopen it. Own concepts are never audience-restricted.
function conceptAudienceAllows(hit) {
  if (!Array.isArray(GROUPS)) return true; // trusted internal caller (v1)
  if (hit.scope !== "team") return true;   // own concept: audience N/A
  const concept = knowledge.getConcept(hit.id);
  return Boolean(concept) && knowledge.audienceAllows(knowledge.audienceOf(concept.frontmatter), GROUPS);
}

// 岗位知库声明裁决（us-tb-member-knowledge-role）：无声明返回 allowed（旧行为），
// 有声明时按 concept 的 audience 与动作裁决（fail-closed）。
function memberKnowledgeGate(action, concept) {
  if (!MEMBER_KNOWLEDGE) return { allowed: true, reason: "undeclared" };
  const fm = concept?.frontmatter ?? (concept?.id ? knowledge.getConcept(concept.id)?.frontmatter : undefined) ?? {};
  return evaluateMemberKnowledgeAccess(MEMBER_KNOWLEDGE, {
    audience: knowledge.audienceOf(fm),
    action,
  });
}

function memberKnowledgeDeniedMessage(action, gate) {
  const declared = MEMBER_KNOWLEDGE?.permissions?.length ? MEMBER_KNOWLEDGE.permissions.join("/") : "none";
  if (gate.reason === "audience_out_of_scope" || gate.reason === "unknown_knowledge_audience" || gate.reason === "no_member_knowledge_declaration") {
    return `knowledge ${action} denied: concept audience is outside this member's declared audience '${MEMBER_KNOWLEDGE?.audience ?? ""}'`;
  }
  return `knowledge ${action} denied: this member's audience '${MEMBER_KNOWLEDGE?.audience ?? ""}' has no '${action}' permission (declared: ${declared})`;
}

const AGENT_ACTOR = (process.env.LIBRARY_AGENT_ACTOR || "agent:library-mcp/1.0").trim();
const HUMAN_ACTOR = (process.env.LIBRARY_HUMAN_ACTOR || "").trim();

function conceptLine(h) {
  return `- ${JSON.stringify(h.title)} [id: ${h.id}] type=${h.type} status=${h.status} ` +
    `trust=${h.trust}${h.stale ? " stale" : ""}${h.supersededBy ? ` superseded_by=${h.supersededBy}` : ""}` +
    `${h.expansion ? " (linked context)" : ""}: ${h.snippet}`;
}

function toolReadPage({ id } = {}) {
  const conceptId = String(id || "").trim();
  if (!conceptId) return errOut("id is required");
  const concept = knowledge.getConcept(conceptId);
  if (!concept || !conceptInBoundary(concept)) {
    return errOut(`concept ${JSON.stringify(conceptId)} does not exist`);
  }
  // 岗位知库声明（us-tb-member-knowledge-role A1）：audience 不可见或没有
  // read 权限时按「不存在」拒绝（不泄露别的 audience 里有这篇）。
  if (!memberKnowledgeGate("read", concept).allowed) {
    return errOut(`concept ${JSON.stringify(conceptId)} does not exist`);
  }
  const backlinks = (concept.backlinks || []).map((b) => `${b.title || b.fromId} (${b.fromId})`);
  return textOut(
    [
      `Concept ${concept.id}`,
      `type=${concept.type} status=${concept.status} trust=${concept.trust}` +
        `${concept.stale ? " stale" : ""}` +
        `${concept.generatedBy ? ` generated_by=${concept.generatedBy} at=${concept.generatedAt}` : ""}` +
        `${concept.verifiedBy ? ` verified_by=${concept.verifiedBy} at=${concept.verifiedAt}` : ""}` +
        `${concept.supersededBy ? ` superseded_by=${concept.supersededBy}` : ""}`,
      `backlinks: ${backlinks.length ? backlinks.join(", ") : "none"}`,
      "",
      concept.body,
    ].join("\n"),
  );
}

function toolWritePage(args = {}) {
  if (args.verified !== undefined) {
    return errOut("write_page cannot record verification; a human must review the page");
  }
  const id = typeof args.id === "string" ? args.id.trim() : "";
  const existing = id ? knowledge.getConcept(id) : null;
  if (id && existing && !conceptInBoundary(existing)) {
    return errOut(`concept ${JSON.stringify(id)} does not exist`);
  }
  // 岗位知库声明（us-tb-member-knowledge-role A1）：写既有页要先过该页 audience
  // 的 write 裁决；audience 不匹配按不存在拒绝，权限不足点名缺哪个动作。
  if (existing) {
    const gate = memberKnowledgeGate("write", existing);
    if (!gate.allowed) {
      return errOut(
        gate.reason === "audience_out_of_scope" || gate.reason === "unknown_knowledge_audience" || gate.reason === "no_member_knowledge_declaration"
          ? `concept ${JSON.stringify(id)} does not exist`
          : memberKnowledgeDeniedMessage("write", gate),
      );
    }
  } else if (MEMBER_KNOWLEDGE) {
    // 新页将落在本岗声明的 audience 上：先判岗位是否拥有该 audience 的 write。
    const gate = evaluateMemberKnowledgeAccess(MEMBER_KNOWLEDGE, {
      audience: MEMBER_KNOWLEDGE.audience,
      action: "write",
    });
    if (!gate.allowed) return errOut(memberKnowledgeDeniedMessage("write", gate));
  }
  const at = new Date().toISOString();
  const body = typeof args.body === "string" ? args.body : existing?.body ?? "";
  if (!existing) {
    // A bound member has no space to write into when the profile declared
    // none; creating a page would leave it unowned (= shared) and visible to
    // every team, so refuse instead of leaking (D3).
    if (BOUND && !PROJECT_ID) return errOut("no knowledge space is bound to this member; cannot create a page");
    const created = knowledge.createConcept({
      id: id || undefined,
      type: args.type || "Note",
      title: args.title || id || "Untitled",
      description: args.description,
      body,
      by: AGENT_ACTOR,
      space: args.space,
    });
    // createConcept's `space` only shapes the id; the boundary reads
    // frontmatter.project, and the member's declared audience must ride the
    // page too or the member would not even read its own new page.
    const stamp = {
      ...(PROJECT_ID && created.frontmatter?.project !== PROJECT_ID ? { project: PROJECT_ID } : {}),
      ...(MEMBER_KNOWLEDGE?.audience && created.frontmatter?.audience !== MEMBER_KNOWLEDGE.audience
        ? { audience: MEMBER_KNOWLEDGE.audience }
        : {}),
    };
    const written = Object.keys(stamp).length
      ? knowledge.updateConceptFrontmatter(created.id, stamp)
      : created;
    return textOut(`Wrote ${written.id} (status=${written.status}, trust=${written.trust}).`);
  }
  const frontmatter = {
    ...existing.frontmatter,
    ...(args.type ? { type: args.type } : {}),
    ...(args.title ? { title: args.title } : {}),
    ...(args.description !== undefined ? { description: args.description } : {}),
    ...(args.status ? { status: args.status } : {}),
    ...(PROJECT_ID ? { project: existing.frontmatter.project || PROJECT_ID } : {}),
    generated: { by: AGENT_ACTOR, at },
  };
  const written = knowledge.writeConcept({ id: existing.id, frontmatter, body });
  return textOut(`Wrote ${written.id} (status=${written.status}, trust=${written.trust}).`);
}

function conceptSourceRef(concept) {
  const fm = concept?.frontmatter ?? {};
  for (const key of ["source_ref", "sourceRef"]) {
    const value = fm[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

// us-zk-agent-draft-write: a fleet member's turn artifact lands in the
// knowledge library as a provenance-stamped draft. Idempotent on sourceRef so
// a re-run updates the same page instead of piling up duplicates, and gated by
// human review (promoted_from keeps searchConcepts from returning it until a
// human verifies the page — the same gate the memory-promotion queue uses).
function toolCreateKnowledgePage(args = {}) {
  const rawSourceRef = args.sourceRef ?? args.source_ref;
  const sourceRef = typeof rawSourceRef === "string" ? rawSourceRef.trim() : "";
  if (!sourceRef) {
    return errOut("source_ref is required: create_knowledge_page needs a sourceRef to record where this page came from");
  }
  if (args.verified !== undefined) {
    return errOut("create_knowledge_page cannot record verification; a human must review the page");
  }
  const requestedStatus =
    args.status === undefined || args.status === null || args.status === "" ? "draft" : String(args.status).trim();
  if (requestedStatus !== "draft") {
    return errOut("status must be draft: create_knowledge_page only writes review-pending drafts");
  }
  const title = typeof args.title === "string" ? args.title.trim() : "";
  if (!title) return errOut("title is required");
  const body = typeof args.body === "string" ? args.body : "";
  const type = typeof args.type === "string" && args.type.trim() ? args.type.trim() : null;
  const description = typeof args.description === "string" ? args.description : undefined;

  const existing = knowledge
    .listConcepts({ includeBody: false })
    .find((c) => conceptSourceRef(c) === sourceRef && conceptInBoundary(c));
  const at = new Date().toISOString();
  if (existing) {
    const gate = memberKnowledgeGate("write", existing);
    if (!gate.allowed) {
      return errOut(
        gate.reason === "audience_out_of_scope" || gate.reason === "unknown_knowledge_audience" || gate.reason === "no_member_knowledge_declaration"
          ? `concept ${JSON.stringify(existing.id)} does not exist`
          : memberKnowledgeDeniedMessage("write", gate),
      );
    }
    const prevSources = Array.isArray(existing.frontmatter?.sources)
      ? existing.frontmatter.sources.filter((s) => typeof s === "string" && s.trim())
      : [];
    const frontmatter = {
      ...existing.frontmatter,
      ...(type ? { type } : {}),
      title,
      ...(description !== undefined ? { description } : {}),
      status: "draft",
      source_ref: sourceRef,
      sources: prevSources.includes(sourceRef) ? prevSources : [...prevSources, sourceRef],
      ...(existing.frontmatter?.promoted_from ? {} : { promoted_from: sourceRef }),
      ...(PROJECT_ID ? { project: existing.frontmatter?.project || PROJECT_ID } : {}),
      ...(MEMBER_KNOWLEDGE?.audience ? { audience: MEMBER_KNOWLEDGE.audience } : {}),
      generated: { by: AGENT_ACTOR, at },
    };
    const written = knowledge.writeConcept({ id: existing.id, frontmatter, body });
    try {
      knowledge.declareCitations([written.id], { ref: sourceRef });
    } catch {
      // Citation bookkeeping is best-effort; the draft page itself is already saved.
    }
    return textOut(
      `Wrote ${written.id} [id: ${written.id}] (status=${written.status}, trust=${written.trust}, source_ref=${sourceRef}, duplicate=true).`,
    );
  }

  // 岗位知库声明（us-tb-member-knowledge-role A1）：新页将落在本岗声明
  // audience 上，先判 write 权限；既存页在上一分支按该页 audience 裁决。
  if (MEMBER_KNOWLEDGE) {
    const gate = evaluateMemberKnowledgeAccess(MEMBER_KNOWLEDGE, {
      audience: MEMBER_KNOWLEDGE.audience,
      action: "write",
    });
    if (!gate.allowed) return errOut(memberKnowledgeDeniedMessage("write", gate));
  }

  // A bound member has no space to write into when the profile declared none;
  // creating a page would leave it unowned (= shared) and visible to every
  // team, so refuse instead of leaking (D3).
  if (BOUND && !PROJECT_ID) return errOut("no knowledge space is bound to this member; cannot create a page");

  const created = knowledge.createConcept({
    type: type || "Note",
    title,
    description,
    body,
    by: AGENT_ACTOR,
    space: typeof args.space === "string" && args.space.trim() ? args.space.trim() : undefined,
  });
  const frontmatter = {
    ...created.frontmatter,
    status: "draft",
    source_ref: sourceRef,
    sources: [sourceRef],
    promoted_from: sourceRef,
    ...(PROJECT_ID ? { project: PROJECT_ID } : {}),
    ...(MEMBER_KNOWLEDGE?.audience ? { audience: MEMBER_KNOWLEDGE.audience } : {}),
  };
  const written = knowledge.writeConcept({ id: created.id, frontmatter, body });
  try {
    knowledge.declareCitations([written.id], { ref: sourceRef });
  } catch {
    // Citation bookkeeping is best-effort; the draft page itself is already saved.
  }
  return textOut(
    `Wrote ${written.id} [id: ${written.id}] (status=${written.status}, trust=${written.trust}, source_ref=${sourceRef}, duplicate=false).`,
  );
}

function toolVerifyPage({ id } = {}) {
  if (!HUMAN_ACTOR.startsWith("human:")) {
    return errOut("verify_page requires a human identity; this session has none");
  }
  const conceptId = String(id || "").trim();
  const existing = conceptId ? knowledge.getConcept(conceptId) : null;
  if (!existing || !conceptInBoundary(existing)) {
    return errOut(`concept ${JSON.stringify(conceptId)} does not exist`);
  }
  const reviewGate = memberKnowledgeGate("review", existing);
  if (!reviewGate.allowed) {
    return errOut(
      reviewGate.reason === "audience_out_of_scope" || reviewGate.reason === "unknown_knowledge_audience" || reviewGate.reason === "no_member_knowledge_declaration"
        ? `concept ${JSON.stringify(conceptId)} does not exist`
        : memberKnowledgeDeniedMessage("review", reviewGate),
    );
  }
  const verified = knowledge.verifyConcept(conceptId, HUMAN_ACTOR);
  return textOut(`Verified ${verified.id} as ${HUMAN_ACTOR} (trust=${verified.trust}).`);
}

function toolLinkPages({ from, to, remove } = {}) {
  const fromId = String(from || "").trim();
  const toId = String(to || "").trim();
  if (!fromId || !toId) return errOut("from and to are required");
  const source = knowledge.getConcept(fromId);
  if (!source || !conceptInBoundary(source)) {
    return errOut(`concept ${JSON.stringify(fromId)} does not exist`);
  }
  const linkGate = memberKnowledgeGate("write", source);
  if (!linkGate.allowed) {
    return errOut(
      linkGate.reason === "audience_out_of_scope" || linkGate.reason === "unknown_knowledge_audience" || linkGate.reason === "no_member_knowledge_declaration"
        ? `concept ${JSON.stringify(fromId)} does not exist`
        : memberKnowledgeDeniedMessage("write", linkGate),
    );
  }
  knowledge.addLink(fromId, toId, { remove: Boolean(remove) });
  return textOut(
    `${remove ? "Removed" : "Added"} link ${fromId} -> ${toId}. ` +
      `Target exists: ${knowledge.getConcept(toId) ? "yes" : "no (unresolved)"}.`,
  );
}

function toolSearchFeed({ query, feedId, limit } = {}) {
  const q = String(query || "").trim();
  const fid = String(feedId || "").trim();
  if (!q) return errOut("query is required");
  if (!fid) return errOut("feedId is required");
  try {
    const result = knowledge.searchConceptsWithFeed(q, {
      limit: Math.max(1, Math.min(20, Number(limit) || 10)),
    });
    if (result.rejected && result.rejected.length) {
      return errOut(`Query exceeds feed slice: ${result.rejected.join(", ")}`);
    }
    const visibleResults = result.results.filter((h) => memberKnowledgeGate("read", { id: h.id }).allowed);
    const lines = [
      `Feed: ${result.feed?.id} (slice: ${result.feed?.sliceHash})`,
      `Hits (${visibleResults.length}):`,
      ...visibleResults.map((h) => conceptLine(h)),
    ];
    return textOut(lines.join("\n"));
  } catch (err) {
    if (err.code === "FEED_NOT_FOUND") return errOut("Feed not found");
    if (err.code === "FEED_DISABLED") return errOut("Feed disabled");
    if (err.code === "FEED_EXPIRED") return errOut("Feed expired");
    if (err.code === "SLICE_VIOLATION") return errOut(`Query exceeds feed slice: ${err.rejected?.join(", ")}`);
    if (err.code === "FEED_VIOLATION") return errOut(`Concept not in feed slice: ${err.conceptId}`);
    return errOut(err.message);
  }
}

function toolReadFeedPage({ id, feedId } = {}) {
  const conceptId = String(id || "").trim();
  const fid = String(feedId || "").trim();
  if (!conceptId) return errOut("id is required");
  if (!fid) return errOut("feedId is required");
  try {
    const result = knowledge.getConceptWithFeed(conceptId, { feedId: fid });
    if (!result?.concept) return errOut(`concept ${JSON.stringify(conceptId)} does not exist`);
    const concept = result.concept;
    if (!memberKnowledgeGate("read", concept).allowed) {
      return errOut(`concept ${JSON.stringify(conceptId)} does not exist`);
    }
    const backlinks = (concept.backlinks || []).map((b) => `${b.title || b.fromId} (${b.fromId})`);
    const lines = [
      `Feed: ${result.feed?.id} (slice: ${result.feed?.sliceHash})${result.replaced ? " [replaced deprecated]" : ""}`,
      `Concept ${concept.id}`,
      `type=${concept.type} status=${concept.status} trust=${concept.trust}` +
        `${concept.stale ? " stale" : ""}` +
        `${concept.generatedBy ? ` generated_by=${concept.generatedBy} at=${concept.generatedAt}` : ""}` +
        `${concept.verifiedBy ? ` verified_by=${concept.verifiedBy} at=${concept.verifiedAt}` : ""}` +
        `${concept.supersededBy ? ` superseded_by=${concept.supersededBy}` : ""}`,
      `backlinks: ${backlinks.length ? backlinks.join(", ") : "none"}`,
      "",
      concept.body,
    ];
    return textOut(lines.join("\n"));
  } catch (err) {
    if (err.code === "FEED_NOT_FOUND") return errOut("Feed not found");
    if (err.code === "FEED_DISABLED") return errOut("Feed disabled");
    if (err.code === "FEED_EXPIRED") return errOut("Feed expired");
    if (err.code === "FEED_VIOLATION") return errOut(`Concept not in feed slice: ${err.conceptId}`);
    return errOut(err.message);
  }
}

function toolListLibrary({ collection } = {}) {
  if (!db.isDbReady()) return errOut("library unavailable (database not open)");
  const allowed = currentBoundary().collections;
  if (collection && !db.getCollection(collection)) {
    return errOut(`collection ${collection} does not exist`);
  }
  // Out-of-bound collection reads answer "does not exist" (no existence leak).
  if (collection && allowed && !allowed.has(collection)) {
    return errOut(`collection ${collection} does not exist`);
  }
  let docs;
  let truncated = false;
  if (collection) {
    docs = db.listCollectionDocuments(collection);
  } else {
    let all = db.listDocuments();
    if (allowed) {
      // Whole-library listing under a boundary: only docs reachable through an
      // allowed collection. Loose docs have no space, so they are out too — the
      // same deny-by-default rule isDocInBoundary applies.
      const reachable = new Set();
      for (const id of allowed) {
        for (const d of db.listCollectionDocuments(id)) reachable.add(d.id);
      }
      all = all.filter((d) => reachable.has(d.id));
    }
    // Boundary FIRST, then cap: the 200-doc ceiling and its "truncated" marker
    // describe the VISIBLE set, not the whole account (a visible doc ranked
    // below the account-wide cutoff is not "missing").
    truncated = all.length > LIST_CAP;
    docs = all.slice(0, LIST_CAP);
  }
  const lines = [
    `Documents (${docs.length}${truncated ? ", listing truncated" : ""}):`,
    ...docs.map(
      (d) => `- ${JSON.stringify(d.name)} [id: ${d.id}] type=${d.type} status=${d.status}`,
    ),
  ];
  if (!collection) {
    const cols = db.listCollections().filter((c) => !allowed || allowed.has(c.id));
    lines.push("", `Collections (${cols.length}):`);
    for (const c of cols) {
      const members = db
        .listCollectionDocuments(c.id)
        .map((m) => `${JSON.stringify(m.name)} (${m.id})`)
        .join(", ");
      lines.push(`- ${JSON.stringify(c.name)} [id: ${c.id}] (${c.documentCount} docs): ${members || "(empty)"}`);
    }
  }
  return textOut(lines.join("\n"));
}

async function toolSearchLibrary({ query, collection, doc, limit } = {}) {
  if (!db.isDbReady()) return errOut("library unavailable (database not open)");
  const allowed = currentBoundary().collections;
  if (collection && allowed && !allowed.has(collection)) {
    return errOut(`collection ${collection} does not exist`);
  }
  if (doc && !isDocInBoundary(String(doc))) {
    return errOut(`document ${JSON.stringify(String(doc))} does not exist`);
  }
  const scoped = collection || doc;
  // Push the boundary into the lexical query (unscoped reads only): rank within
  // the visible set, so a visible hit ranked below the account-wide `limit`
  // cutoff still surfaces instead of becoming a false "No matches".
  const boundaryCollectionIds = allowed && !scoped ? [...allowed] : null;
  const lexical = search.searchLibrary(String(query ?? ""), {
    collectionId: collection || null,
    docId: doc || null,
    collectionIds: boundaryCollectionIds,
    limit: Number(limit) || 10,
    groups: GROUPS,
  });
  // Concepts are account-wide; a collection/document filter stays document-only.
  // Both the project boundary and the audience ACL must pass.
  const conceptHits = scoped
    ? []
    : lexical.filter(
        (h) =>
          h.kind === "concept" &&
          conceptInBoundary(h) &&
          conceptAudienceAllows(h) &&
          memberKnowledgeGate("read", { id: h.id }).allowed,
      );
  db.recordKnowledgeSearch({ query: String(query ?? ""), conceptHits: conceptHits.length });
  const docLexical = lexical.filter((h) => h.kind !== "concept");
  // Semantic rung: opt-in, and it can only ever ADD candidates or be absent —
  // never replace the lexical answer. A lane failure downgrades the label, it
  // does not turn a working search into an error.
  const semantic = await search.semanticHits(String(query ?? ""), {
    collectionId: collection || null,
    docId: doc || null,
    limit: Number(limit) || 10,
  });
  const fused = semantic.ok
    ? search.fuseRrf(docLexical, semantic.hits, Number(limit) || 10)
    : docLexical;
  // Post-filter document hits that landed outside the boundary: search spans the
  // whole index, the boundary decides what this caller may see.
  const visibleDocs = allowed ? fused.filter((h) => isDocInBoundary(String(h.docId))) : fused;
  const hits = conceptHits.length
    ? search.mergeConceptHits(visibleDocs, conceptHits, Number(limit) || 10)
    : visibleDocs;
  const visible = hits;
  // Which rung answered, stated rather than implied. This build has no semantic
  // tier, so the rung is always `keyword`; `via` says whether that was the
  // ranked trigram/unicode61 path or the unranked LIKE escape hatch — an
  // unranked answer must not look like a ranked one.
  //
  // The empty case keeps the label too (library-semantic-rung R3): "no matches"
  // and "no matches BECAUSE the lane was down" must not read as the same thing.
  // Dropping the header here made a degraded search indistinguishable from a
  // clean one — the exact conflation the contract forbids.
  const header = search.rungHeader(visible, semantic);
  if (!visible.length) {
    return textOut(`${header}\nNo matches for ${JSON.stringify(String(query))}.`);
  }
  return textOut(
    [header]
      .concat(
        visible.map((h) =>
          h.kind === "concept"
            ? conceptLine(h)
            : `- ${JSON.stringify(h.name)} [doc_id: ${h.docId}, loc: ${h.loc}]: ${h.snippet}`,
        ),
      )
      .join("\n"),
  );
}

function toolReadDocument({ doc_id, cursor } = {}) {
  if (!db.isDbReady()) return errOut("library unavailable (database not open)");
  const id = String(doc_id ?? "");
  // Out-of-bound reads answer exactly like an unknown id (no existence leak).
  if (!isDocInBoundary(id)) return errOut(`document ${JSON.stringify(id)} does not exist`);
  const page = search.readDocumentPage(id, Number(cursor) || 0);
  if (page.error) return errOut(page.error);
  const header = `(${JSON.stringify(page.name)}, ${page.text.length} chars of ${page.total} total)`;
  const next = page.nextCursor != null ? `\n[next_cursor: ${page.nextCursor}]` : "\n[end of document]";
  return textOut(`${header}\n${page.text}${next}`);
}

// Not gated on db.isDbReady the way the readers are: the DB tiers in only as
// the workspace-preference lookup, and an unavailable database degrades to the
// cwd tier rather than disabling the tool.
async function toolFetchDocumentFile({ doc_id } = {}) {
  const id = String(doc_id ?? "").trim();
  if (!id) return errOut("fetch_document_file requires doc_id");
  if (!db.isDbReady()) return errOut("library unavailable (database not open)");
  // Boundary applies here too — otherwise bytes become an existence oracle.
  if (!isDocInBoundary(id)) return errOut(`document ${JSON.stringify(id)} does not exist`);
  const doc = db.getDocument(id);
  if (!doc) return errOut(`document ${JSON.stringify(id)} does not exist`);
  try {
    const ws = await resolveWorkspaceDir({ getPreference: (k) => db.getPreference(k) });
    const rel = await storeOriginalInWorkspace({ doc, uploadsRoot: storeDir("uploads"), workspaceDir: ws.path });
    return textOut(`Saved original (${doc.name}) into the workspace: ${rel} (workspace source=${ws.source})`);
  } catch (err) {
    if (err instanceof OriginalNotRetainedError) return errOut(err.message);
    throw err;
  }
}

function textOut(text) {
  return { content: [{ type: "text", text }] };
}
function errOut(message) {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

// ── Server wiring ────────────────────────────────────────────────────────────

// A fresh Server per transport: stdio uses one for the process lifetime; the
// http mode below connects one per request (the SDK's stateless pattern — a
// Server instance refuses a second connect).
let dbReadyPromise = null;
function ensureDbReady() {
  if (!dbReadyPromise) dbReadyPromise = db.initDb();
  return dbReadyPromise;
}

// Ability allowlist enforced in-process (same contract as facet-core's
// FACET_CORE_ALLOW_TOOLS): empty/unset/"*" = full surface; comma list =
// tools/list shows only those and tools/call rejects anything else BEFORE
// touching the DB. This lets facet mount library directly with this env
// instead of spawning a separate mcp-ability-gateway process per session.
function parseLibraryAllowTools(raw) {
  const text = String(raw ?? "").trim();
  if (!text || text === "*") return null;
  const names = [...new Set(text.split(",").map((s) => s.trim()).filter(Boolean))];
  return names.length > 0 ? new Set(names) : null;
}
const allowedLibraryTools = parseLibraryAllowTools(process.env.FACET_LIBRARY_ALLOW_TOOLS);

function buildServer() {
  const server = new Server(
    { name: "library", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: allowedLibraryTools ? TOOLS.filter((t) => allowedLibraryTools.has(t.name)) : TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args = {} } = req.params ?? {};
    try {
      if (allowedLibraryTools && !allowedLibraryTools.has(name)) {
        return errOut(`tool not allowed: ${name}`);
      }
      await ensureDbReady();
      switch (name) {
        case "list_library":
          return toolListLibrary(args);
        case "search_library":
          return await toolSearchLibrary(args);
        case "read_document":
          return toolReadDocument(args);
        case "fetch_document_file":
          return await toolFetchDocumentFile(args);
        case "read_page":
          return toolReadPage(args);
        case "write_page":
          return toolWritePage(args);
        case "create_knowledge_page":
          return toolCreateKnowledgePage(args);
        case "verify_page":
          return toolVerifyPage(args);
        case "link_pages":
          return toolLinkPages(args);
        case "search_feed":
          return toolSearchFeed(args);
        case "read_feed_page":
          return toolReadFeedPage(args);
        default:
          return errOut(`unknown tool: ${name}`);
      }
    } catch (err) {
      return errOut(err.message || "tool failed");
    }
  });

  return server;
}

// Serve the MCP handshake before opening the database. On PG the idempotent
// baseline DDL takes ~22s over the forwarded local port and blocks the event
// loop; doubao's MCP helper cancels any stdio server that has not finished
// initialize + tools/list within ~15s, so blocking startup on db.initDb()
// turns library into a session-wide failure. Handshake/ListTools need no DB;
// the first CallTool starts and awaits db.initDb() (once, cached promise).

// DB init is lazy (first CallTool); a failure turns each tool call into an
// Error result, never a silently dead stdio channel.

// Stdio is the default (dsh mounts it via mcp.json). With LIBRARY_MCP_HTTP_PORT
// set, the same tools are also served over streamable-http at /mcp — used to
// expose the library to external MCP clients (e.g. behind an
// mcp-gateway-registry). Stateless: POST-only, one transport per request.
const httpPort = Number(process.env.LIBRARY_MCP_HTTP_PORT || 0);
if (httpPort > 0) {
  const { StreamableHTTPServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/streamableHttp.js"
  );
  const http = await import("node:http");

  const readBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString();
        resolve(raw.length ? JSON.parse(raw) : undefined);
      });
      req.on("error", reject);
    });

  const serve = http.createServer(async (req, res) => {
    if (req.url.split("?")[0] !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => transport.close());
    try {
      const body = await readBody(req);
      await buildServer().connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      console.error(`[library-mcp] http request failed: ${err.message}`);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  await new Promise((resolve) => serve.listen(httpPort, "0.0.0.0", resolve));
  console.error(`[library-mcp] streamable-http listening on 0.0.0.0:${httpPort}/mcp`);
} else {
  await buildServer().connect(new StdioServerTransport());
}
