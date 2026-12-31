// Memory -> knowledge promotion (openspec: memory-to-knowledge-promotion).
//
// Reads one memory page through the MCP read face with the caller's person
// token, then writes a draft knowledge concept carrying `memory:<path>` as its
// source. Idempotent by source resource. Degrade-open: failures write nothing.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import * as knowledge from "./knowledge-store.js";

export class PromotionNotFound extends Error {}

function slugify(title) {
  return String(title || "memory")
    .toLowerCase()
    .replace(/[^a-z0-9一-鿿]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "memory-page";
}

function typeFor(memoryType, fallback = "Note") {
  const t = String(memoryType || "").toLowerCase();
  if (t === "note") return "Note";
  if (t === "fact" || t === "experience" || t === "reference") return "Reference";
  return fallback;
}

export async function readMemoryPage({ cfg, token, path }) {
  const transport = new StreamableHTTPClientTransport(new URL(`${cfg.url.replace(/\/$/, "")}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "paas-memory-promotion", version: "1.0.0" }, { capabilities: {} });
  try {
    await client.connect(transport);
    const res = await client.callTool({ name: "memory_read_page", arguments: { path } });
    const text = Array.isArray(res.content) ? res.content.find((c) => c.type === "text")?.text : null;
    if (!text) throw new PromotionNotFound("memory page returned no content");
    let doc;
    try {
      doc = JSON.parse(text);
    } catch {
      // The tool returns plain text on errors.
      if (/forbidden_project|not_found/.test(text)) throw new PromotionNotFound("memory page not found");
      throw new Error(text.slice(0, 200));
    }
    if (doc?.error) throw new PromotionNotFound(String(doc.error));
    if (!doc?.body && !doc?.frontmatter) throw new PromotionNotFound("memory page not found");
    if (doc.truncated) throw new Error("memory page is too large to promote in one piece");
    return doc;
  } finally {
    await client.close().catch(() => {});
  }
}

function existingBySource(resource) {
  return knowledge
    .listConcepts({ includeBody: true })
    .find((c) => (c.frontmatter?.sources || []).some((s) => s?.resource === resource));
}

export async function promoteMemoryPage({
  cfg,
  token,
  path,
  by = "agent:yongyi-promotion/1",
  readPage = readMemoryPage,
  // Team promotion (promote-team-memory-to-team-knowledge): a distinct source
  // (`memory:fleet:<id>:<path>`) keeps a team page's idempotency separate from
  // any personal page of the same path, and `project` lands the draft in the
  // fleet's knowledge space.
  resource: source = null,
  project = null,
}) {
  const doc = await readPage({ cfg, token, path });
  const fm = doc.frontmatter || {};
  const resource = source || `memory:${path}`;
  const title = String(fm.title || fm.name || path.split("/").pop() || "memory page");
  const memoryType = fm.type || fm.kind;
  const type = typeFor(memoryType);
  const body = `${String(doc.body || "").trimEnd()}\n\n来源：${resource}\n`;

  const existing = existingBySource(resource);
  if (existing) {
    const sameBody = existing.body === body && existing.title === title && existing.type === type;
    if (sameBody) return { ...existing, created: false };
    const updated = knowledge.writeConcept({
      id: existing.id,
      frontmatter: {
        ...existing.frontmatter,
        type,
        title,
        status: existing.frontmatter?.status || "draft",
        sources: existing.frontmatter?.sources || [{ id: slugify(title), resource, title }],
        generated: { by, at: new Date().toISOString() },
        ...(project && !existing.frontmatter?.project ? { project } : {}),
      },
      body,
    });
    return { ...updated, created: false, updated: true };
  }

  const baseId = `memory/${slugify(title)}`;
  let id = baseId;
  let n = 2;
  while (knowledge.getConcept(id)) id = `${baseId}-${n++}`;
  const created = knowledge.writeConcept({
    id,
    frontmatter: {
      type,
      title,
      description: `晋升自记忆：${path}`,
      status: "draft",
      generated: { by, at: new Date().toISOString() },
      sources: [{ id: slugify(title), resource, title }],
      ...(project ? { project } : {}),
    },
    body,
  });
  return { ...created, created: true };
}
