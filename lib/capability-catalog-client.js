// capability-catalog-client.js — the read contract to fd-capability-catalog
// (change: wire-capability-catalog-into-pack-assembly, design D3).
//
// The catalog is a SERVICE consumed over MCP, like every other capability in the
// system (fd-open-data-mcp, text-core …). This module is the ONE place that
// knows how to reach it:
//
//   CAPABILITY_CATALOG_MCP_URL   e.g. http://capability-catalog:8320/mcp
//                                (default: {REGISTRY_URL}/capability-catalog/mcp)
//   CAPABILITY_CATALOG_BEARER    optional bearer for the catalog endpoint
//
// Honest degrade: any connect/call failure throws; checkCapabilityRefs turns a
// throw into fail-closed (enforce) or a visible degrade (warn) — never a silent
// empty catalog.
//
// NOTE (2026-11-23): the reference check's authority is the registry server
// index (see check-capability-refs.js). This client remains for the capability
// RANGE (§3 of the change: `resolve_for`), which is the catalog's own question.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const URL_ENV = () => {
  const explicit = (process.env.CAPABILITY_CATALOG_MCP_URL || "").trim();
  if (explicit) return explicit;
  const base = (process.env.REGISTRY_URL || process.env.FACET_BASE_URL || "").replace(/\/+$/, "");
  return base ? `${base}/capability-catalog/mcp` : "";
};
const BEARER = () => (process.env.CAPABILITY_CATALOG_BEARER || "").trim();

// One short-lived MCP connection per call: pack install is not a hot path, and a
// pooled session would need reconnect handling the install path has no room for.
async function _call(toolName, args = {}) {
  const url = URL_ENV();
  if (!url) throw new Error("CAPABILITY_CATALOG_MCP_URL not configured");
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: BEARER() ? { headers: { Authorization: `Bearer ${BEARER()}` } } : {},
  });
  const client = new Client({ name: "paas-pack-install", version: "1" }, { capabilities: {} });
  try {
    await client.connect(transport);
    const res = await client.callTool({ name: toolName, arguments: args }, undefined, { timeout: 30_000 });
    const text = res?.content?.find((c) => c.type === "text")?.text ?? "null";
    return JSON.parse(text);
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * The governor's effective capability set (catalog model C).
 *
 * @param {object} opts
 * @param {string} [opts.governorServerAccess] JSON of the governor's
 *        server_access list; omit for admin/full view (null).
 * @returns {Promise<string[]|null>} capability ids, or null for no restriction.
 */
export async function loadEffectiveCapabilities(opts = {}) {
  const gov = opts.governorServerAccess;
  if (!gov) return null; // admin / no governor -> no restriction
  const res = await _call("resolve_for", { server_access: gov });
  return Array.isArray(res?.effective) ? res.effective : [];
}

/** capability id -> [[server, tool], ...] serving edges (catalog's view). */
export async function loadServingEdges() {
  return _call("serving_edges", {});
}

/**
 * The RESIDENT view (change: deliver-capability-scoped-views): the capabilities
 * a principal keeps loaded for a focused turn. Boundary is the catalog's model-C
 * result narrowed by the current pack's used ids. Returns {ok, rows, degraded?};
 * a catalog failure throws (honest) — the caller degrades to tool-level trim and
 * records `capabilityResident: unavailable`, never silently widens.
 *
 * @param {object} o
 * @param {string} o.serverAccess        governor server_access JSON (required).
 * @param {string} [o.ownerServerAccess] owner's server_access JSON.
 * @param {string[]} [o.needs]           pack.needs ids (absent = no narrowing).
 * @param {string[]} [o.packUsed]        capability ids the current pack uses.
 * @param {string} [o.agentId]
 * @param {string} [o.scopeId]
 */
export async function loadResidentCapabilities(o = {}) {
  const res = await _call("resident_for", {
    server_access: o.serverAccess,
    owner_server_access: o.ownerServerAccess,
    pack_needs: o.needs,
    pack_used: o.packUsed,
    agent_id: o.agentId,
    scope_id: o.scopeId,
  });
  return res ?? { ok: false, rows: [], degraded: { reason: "catalog-empty-response" } };
}

/**
 * The RETRIEVAL view: paginated capabilities WITHIN the principal's effective
 * face only. A capability outside the effective face must not appear (not in
 * rows, count, or ordering). Returns {ok, page, total, degraded?}.
 */
export async function searchCapabilities(o = {}) {
  const res = await _call("retrieval_for", {
    server_access: o.serverAccess,
    owner_server_access: o.ownerServerAccess,
    pack_needs: o.needs,
    query: o.query,
    kind: o.kind,
    offset: o.offset,
    limit: o.limit,
  });
  return res ?? { ok: false, page: [], total: 0, degraded: { reason: "catalog-empty-response" } };
}

/**
 * Does this catalog server expose these tools? Small aggregated answer.
 *
 * `known: false` means the catalog covers nothing for that server — a
 * local/bundled binding, where absence here proves nothing. Callers use a
 * SINGLE-server check rather than fetching the whole serving map: that map is
 * ~13 MB at 30k capabilities (measured 2026-11-23) and does not fit one MCP
 * response over a real network.
 */
export async function hasServingEdge(server, tools) {
  return _call("has_serving_edge", { server, tools });
}
