// ── Facet Core stdio MCP server ──────────────────────────────────────────────
//
// Exposes the same CORE_TOOLS registry as `facet core call` over MCP stdio.
// No dashboard/broker dependency: every tool either runs in-process (status,
// steward overview) or invokes the current bundled facet CLI entry directly.
// stdout is reserved for MCP frames; all human/log output goes to stderr.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { executeCoreTool, listCoreTools } from "./core-tools.mjs";

export const CORE_MCP_SERVER_NAME = "facet-core";
export const CORE_ALLOW_TOOLS_ENV = "FACET_CORE_ALLOW_TOOLS";

/** Parse a comma/whitespace separated tool allowlist. Empty or `*` = null (all). */
export function parseCoreAllowTools(raw) {
  if (Array.isArray(raw)) {
    const list = [...new Set(raw.map((v) => String(v ?? "").trim()).filter(Boolean))];
    return list.length === 0 || list.includes("*") ? null : list;
  }
  const text = String(raw ?? "").trim();
  if (!text || text === "*") return null;
  const list = [...new Set(text.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean))];
  return list.length === 0 || list.includes("*") ? null : list;
}

/**
 * Execute one MCP tool call through the shared registry. Exported separately
 * from the transport so unit tests can exercise the exact MCP payload shape.
 */
export async function runCoreMcpTool({ name, args = {}, ctx = {}, allowTools = null } = {}) {
  const allow = Array.isArray(allowTools) ? new Set(allowTools) : null;
  if (allow && !allow.has(String(name ?? ""))) {
    const denied = {
      schema: "facet-core-tool-result/1",
      ok: false,
      tool: String(name ?? ""),
      error: {
        code: "TOOL_NOT_ALLOWED",
        message: `tool '${name}' is not in this session's ability allowlist`,
        details: { allowed: [...allow] },
      },
    };
    return {
      content: [{ type: "text", text: JSON.stringify(denied) }],
      isError: true,
    };
  }
  const result = await executeCoreTool(name, args ?? {}, allow ? { ...ctx, allowTools: [...allow] } : ctx);
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    isError: result.ok !== true,
  };
}

export function createCoreServer({ ctx = {}, version = null, allowTools = null } = {}) {
  const allow = parseCoreAllowTools(allowTools ?? ctx.allowTools ?? (ctx.env ?? process.env)[CORE_ALLOW_TOOLS_ENV]);
  const allowSet = allow ? new Set(allow) : null;
  const server = new Server(
    { name: CORE_MCP_SERVER_NAME, version: String(version || "0.0.0") },
    {
      capabilities: { tools: {} },
      instructions: [
        "Facet Core is the harness-agnostic control face for Facet (work cards, agent messages, goals, steward duty, narratives, attention, memory, packs, Tide status).",
        "Start with facet_core_status. Use facet_core_steward_overview for duty/escalation questions without opening the dashboard.",
        "All tools return JSON: {schema:'facet-core-tool-result/1', ok, tool, data|error}. On transport failure you can fall back to Bash: facet core call <tool> --args '<json>'.",
      ].join(" "),
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: allowSet ? listCoreTools().filter((tool) => allowSet.has(tool.name)) : listCoreTools(),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params || {};
    return runCoreMcpTool({ name, args: rawArgs ?? {}, ctx, allowTools: allowSet ? [...allowSet] : null });
  });
  return server;
}

/**
 * Connect a stdio MCP server to the current process. Resolves once connected;
 * the process stays alive on the stdio transport until the client closes it.
 */
export async function startCoreMcpServer(ctx = {}) {
  // A stdio child must never let library logs write onto stdout (MCP frame channel).
  console.log = (...args) => console.error(...args);
  const allowTools = parseCoreAllowTools((ctx.env ?? process.env)[CORE_ALLOW_TOOLS_ENV]);
  const server = createCoreServer({ ctx, version: ctx.version ?? null, allowTools });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return { server, transport };
}
