// Surface composition MCP child (flexible-surface-composition 3.3) — the ONE
// tool `surface_compose` lands a CANDIDATE via the loopback bridge. accept /
// lock / fork are owner REST gestures and DO NOT EXIST here: the double key
// (AI evidence, human signature) is structural, not prompted.
//
// stdout must carry JSON-RPC and nothing else when run as a child process.

import { pathToFileURL } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { fetchWithTimeout } from "../lib/fetch-with-timeout.js";

export function bridgeOrigin() {
  if (process.env.SURFACE_COMPOSE_MCP_URL) return process.env.SURFACE_COMPOSE_MCP_URL.replace(/\/$/, "");
  const raw = process.env.HOST || "localhost";
  const host = raw === "0.0.0.0" || raw === "::" ? "127.0.0.1" : raw;
  const bracketed = host.includes(":") ? `[${host}]` : host;
  return `http://${bracketed}:${process.env.PORT || 3000}`;
}

export async function bridgeCall(method, path, body) {
  const res = await fetchWithTimeout(`${bridgeOrigin()}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }, { timeoutMs: 15_000 });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${method} ${path} failed (${res.status})`);
  return data;
}

const DISCIPLINE =
  "Surface composition. Propose a surface view ONLY after a real run exposed a layout gap. The candidate must carry evidence (source, fixed, boundary) and is a CANDIDATE: the owner accepts, locks or forks it through the owner REST face. This tool cannot accept, lock or fork — do not ask for them here.";

export const TOOLS = Object.freeze([
  {
    name: "surface_compose",
    description: `${DISCIPLINE} Lands one versioned candidate. Input: packId, surfaceSpec {id, audience, items[], layout[], mutability, authored_by, version}, evidence {source, fixed, boundary}.`,
    inputSchema: {
      type: "object",
      properties: {
        packId: { type: "string" },
        surfaceSpec: {
          type: "object",
          properties: {
            id: { type: "string" },
            audience: { type: "string", enum: ["human", "ai"] },
            items: { type: "array", items: { type: "string" } },
            layout: { type: "array", items: { type: "object" } },
            mutability: { type: "string", enum: ["locked", "forkable", "editable", "owner-only"] },
            authored_by: { type: "string", enum: ["ai", "human"] },
            version: { type: "integer", minimum: 1 },
          },
          required: ["id", "audience", "items", "layout", "mutability", "authored_by", "version"],
        },
        evidence: {
          type: "object",
          properties: { source: { type: "string" }, fixed: { type: "string" }, boundary: { type: "string" } },
          required: ["source", "fixed", "boundary"],
        },
      },
      required: ["packId", "surfaceSpec", "evidence"],
    },
  },
]);

export const textOut = (text) => ({ content: [{ type: "text", text }] });
export const errOut = (message) => ({ content: [{ type: "text", text: `Error: ${message}` }], isError: true });

/** Exported for the negative test: only surface_compose is dispatchable. */
export async function dispatchTool(name, args = {}, call = bridgeCall) {
  try {
    switch (name) {
      case "surface_compose": {
        const out = await call("POST", "/api/surface-candidates/propose", args);
        return textOut(`Surface candidate landed: ${out.candidate.id} (${out.candidate.pack_id}:${out.candidate.surface_id}). It is a CANDIDATE — the owner accepts, locks or forks it. No live surface changed.`);
      }
      default:
        return errOut(`unknown tool: ${name}`);
    }
  } catch (err) {
    return errOut(err.message || "tool failed");
  }
}

const isMain = () => process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain()) {
  console.log = (...a) => console.error(...a);
  const server = new Server({ name: "surface-composition", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args = {} } = req.params ?? {};
    return dispatchTool(name, args);
  });
  await server.connect(new StdioServerTransport());
}
