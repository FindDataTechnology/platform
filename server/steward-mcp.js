// ── Steward MCP child (optimize-steward-default-agent 2.2/2.3) ──────────────
//
// A thin stdio client over the loopback bridge (/api/steward, server/routes/
// steward.js). Same credential model as the fleet-architect / actions children:
// loopback is the credential, the bridge resolves the acting OWNER server-side,
// so a caller cannot name one. Business lives in the bridge; this file declares
// the tools and relays.
//
// Scope, deliberately narrow:
//   steward_profile_read     read what the steward remembers (+ 未采集)
//   steward_remember         merge facts the USER stated into business memory
//   steward_market_search     coarse-match the market shelf to that profile
//
// None of these change team structure or install anything. Team and market
// CHANGES still go through fleet_draft / propose_action and the owner's
// approval. The stdio channel IS the protocol: stdout carries JSON-RPC only.

console.log = (...args) => console.error(...args);

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { fetchWithTimeout } from "../lib/fetch-with-timeout.js";

function bridgeOrigin() {
  if (process.env.STEWARD_MCP_URL) return process.env.STEWARD_MCP_URL.replace(/\/$/, "");
  const raw = process.env.HOST || "localhost";
  const host = raw === "0.0.0.0" || raw === "::" ? "127.0.0.1" : raw;
  const bracketed = host.includes(":") ? `[${host}]` : host;
  return `http://${bracketed}:${process.env.PORT || 3000}`;
}

async function call(method, path, body) {
  const res = await fetchWithTimeout(`${bridgeOrigin()}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }, { timeoutMs: 10_000 });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${method} ${path} failed (${res.status})`);
  return data;
}

const textOut = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj) }] });

const REMEMBER_DISCIPLINE =
  "Remember ONLY facts the USER stated about their business (goals, constraints, pains, assets, a current-situation note). " +
  "Never invent or infer a value; if the user did not say it, do not store it. This is the user's own memory, not a team or market change.";

export const STEWARD_TOOLS = [
  {
    name: "steward_profile_read",
    description:
      "Read what the steward remembers about the user's business. Returns goals/constraints/pains/assets and a `missing` list of fields never captured — state those as 未采集 honestly, never fill them in.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "steward_remember",
    description: `Merge business facts the user stated into memory. ${REMEMBER_DISCIPLINE} Lists are deduped and capped.`,
    inputSchema: {
      type: "object",
      properties: {
        goals: { type: "array", items: { type: "string" }, description: "Business goals the user stated" },
        constraints: { type: "array", items: { type: "string" }, description: "Constraints the user stated" },
        pains: { type: "array", items: { type: "string" }, description: "Current pains the user stated" },
        assets: { type: "array", items: { type: "string" }, description: "Assets/already-haves the user stated" },
        note: { type: "string", description: "One-line current situation, if the user gave one" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "steward_market_search",
    description:
      "Coarsely match the market shelf (public, already-installed excluded) against the business profile and optional free query. Results are COARSE (token overlap) — say so. Recommend, never install.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Optional free-text hint about what is missing" },
        limit: { type: "number", description: "Max candidates (1-5, default 3)" },
      },
      additionalProperties: false,
    },
  },
];

export async function createServer() {
  const server = new Server({ name: "steward", version: "0.1.0" }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: STEWARD_TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      switch (name) {
        case "steward_profile_read":
          return textOut(await call("GET", "/api/steward/profile"));
        case "steward_remember":
          return textOut(await call("POST", "/api/steward/remember", args || {}));
        case "steward_market_search":
          return textOut(await call("POST", "/api/steward/market-search", args || {}));
        default:
          return { content: [{ type: "text", text: `unknown tool: ${name}` }], isError: true };
      }
    } catch (err) {
      return { content: [{ type: "text", text: err.message || "steward tool failed" }], isError: true };
    }
  });

  return server;
}

async function main() {
  const server = await createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("[steward-mcp] fatal:", err.message);
    process.exit(1);
  });
}
