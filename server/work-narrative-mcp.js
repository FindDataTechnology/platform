// ── Work Narrative MCP server (work-narrative-context/1) ────────────────────
//
// Thin stdio MCP child exposing the same deterministic context pack as
// `facet narrative context` and GET /api/work-narratives/:id/context. It talks
// to the shared local PG directly (no second HTTP bridge): the narrative store
// is the single source of truth, and a missing narrative is an explicit
// NOT_FOUND error rather than an empty success.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import { createCollabStandardsStore } from "../lib/collab-standards-store.js";
import { loadNarrativeContext } from "../lib/work-narrative-context.js";

export const TOOLS = [
  {
    name: "work_narrative_context",
    description:
      "Get the deterministic, budgeted context pack for one long-running work narrative " +
      "(objective, stage, nextActions, blockers, decisions, openQuestions, effective standards, " +
      "evidence event ids, memory/knowledge citations). Use it before starting or handing off " +
      "work so a new session/harness continues with the same goal, decisions and standard versions. " +
      "Returns JSON (or Markdown when format='md'); missing narratives return WORK_NARRATIVE_NOT_FOUND.",
    inputSchema: {
      type: "object",
      required: ["narrativeId"],
      properties: {
        narrativeId: { type: "string", description: "Narrative id, e.g. goal:long-term-collaboration-v1 or change:<changeId>." },
        role: { type: "string", description: "Caller role (worker/reviewer/operator/agent)." },
        harness: { type: "string", description: "Harness name, e.g. doubao-acp / doubao-cdp." },
        tokenBudget: { type: "number", description: "Token budget for trimming (default 2400, min 300, max 12000)." },
        profileId: { type: "string", description: "Interaction profile id (optional; omitted → system-default with profileFallback=true)." },
        profileVersion: { type: "string", description: "Interaction profile version (optional)." },
        tenantId: { type: "string", description: "Tenant id (optional)." },
        format: { type: "string", enum: ["json", "md"], description: "json (default) or md." },
      },
    },
  },
  {
    name: "work_narrative_list",
    description: "List long-running work narratives (goal/change/work/fleet_duty/standard) with kind, status, phase and summary.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["goal", "change", "work", "fleet_duty", "standard"] },
        status: { type: "string", enum: ["active", "paused", "blocked", "completed", "archived", "unknown"] },
        limit: { type: "number", description: "Maximum rows (default 20, max 100)." },
      },
    },
  },
];

function errorResult(name, err) {
  const payload = {
    ok: false,
    error: err?.code ?? `${name}_failed`,
    message: String(err?.message ?? err),
  };
  return { content: [{ type: "text", text: JSON.stringify(payload) }], isError: true };
}

/**
 * One tool call, separated from the MCP transport so it is directly testable.
 */
export async function runTool({ name, args = {}, env = process.env, storeFactory = null } = {}) {
  let store = null;
  let owns = false;
  try {
    if (storeFactory) {
      store = storeFactory();
    } else {
      store = createWorkNarrativeStore({ env });
      owns = true;
    }
    if (name === "work_narrative_context") {
      const narrativeId = String(args?.narrativeId ?? "").trim();
      if (!narrativeId) {
        return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "WORK_NARRATIVE_INVALID", message: "narrativeId 必填" }) }], isError: true };
      }
      let standardsStore = null;
      try {
        standardsStore = createCollabStandardsStore({ env });
      } catch {
        standardsStore = null;
      }
      let loaded;
      try {
        loaded = await loadNarrativeContext({
          store,
          standardsStore,
          narrativeId,
          role: args?.role ?? null,
          harness: args?.harness ?? null,
          tokenBudget: args?.tokenBudget,
          profileId: args?.profileId ?? null,
          profileVersion: args?.profileVersion ?? null,
          tenantId: args?.tenantId ?? null,
        });
      } finally {
        try { await standardsStore?.close?.(); } catch { /* best-effort */ }
      }
      const format = String(args?.format ?? "json").toLowerCase();
      if (format === "md" || format === "markdown") {
        return { content: [{ type: "text", text: loaded.markdown }] };
      }
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ok: true,
            schema: "work-narrative-context/1",
            context: loaded.pack,
            markdown: loaded.markdown,
          }),
        }],
      };
    }
    if (name === "work_narrative_list") {
      const limit = Math.min(100, Math.max(1, Number(args?.limit) || 20));
      const narratives = await store.listNarratives({
        kind: args?.kind ?? null,
        status: args?.status ?? null,
        limit,
      });
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ok: true,
            count: narratives.length,
            narratives: narratives.map((n) => ({
              narrativeId: n.narrativeId,
              kind: n.kind,
              status: n.status,
              phase: n.phase,
              title: n.title,
              summary: n.summary,
              updatedAt: n.updatedAt,
            })),
          }),
        }],
      };
    }
    return { content: [{ type: "text", text: `unknown tool: ${name}` }], isError: true };
  } catch (err) {
    return errorResult(name, err);
  } finally {
    if (owns && store) {
      try { await store.close?.(); } catch { /* best-effort */ }
    }
  }
}

export function createServer({ env = process.env, storeFactory = null } = {}) {
  const server = new Server(
    { name: "facet-work-narrative", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    return runTool({ name, args: args ?? {}, env, storeFactory });
  });
  return server;
}

async function run() {
  // A stdio child must never let library logs write onto stdout (MCP frame channel).
  console.log = (...args) => console.error(...args);
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

const launchedDirectly = (() => {
  try {
    return process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (launchedDirectly) {
  run().catch((err) => {
    console.error("[work-narrative-mcp] failed to start:", err);
    process.exit(1);
  });
}
