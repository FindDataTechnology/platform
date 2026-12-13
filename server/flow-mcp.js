// ── Flow MCP server (stdio) — improve-flow-board-and-projects 6.2 ───────────
//
// The agent's front door onto the flow board: six tools over the EXISTING four
// verbs, nothing new. A card is a task, and the engine is its single writer, so
// this is a thin loopback client over `/api/flows/mcp/*` (the delegation-mcp
// pattern) rather than a second importer of task-engine.js — two processes
// holding the tasks Map would race the write chain.
//
// Authorization lives on the SERVER, not here (design D2). This file only
// carries the claimed owner from FLOW_MCP_OWNER_EMAIL; dispatch and accept are
// refused server-side for every agent call, and a shell edit cannot widen that.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { fetchWithTimeout } from "../lib/fetch-with-timeout.js";

// stdout IS the protocol channel.
console.log = (...args) => console.error(...args);

function bridgeOrigin() {
  if (process.env.FLOW_MCP_URL) return process.env.FLOW_MCP_URL.replace(/\/$/, "");
  const raw = process.env.HOST || "localhost";
  const host = raw === "0.0.0.0" || raw === "::" ? "127.0.0.1" : raw;
  const bracketed = host.includes(":") ? `[${host}]` : host;
  return `http://${bracketed}:${process.env.PORT || 3000}`;
}

const ownerEmail = () => (process.env.FLOW_MCP_OWNER_EMAIL || "").trim() || null;

async function call(method, path, body) {
  const payload = body ? { ...body, ownerEmail: ownerEmail() } : undefined;
  const res = await fetchWithTimeout(
    `${bridgeOrigin()}${path}`,
    {
      method,
      headers: payload ? { "content-type": "application/json" } : undefined,
      body: payload ? JSON.stringify(payload) : undefined,
    },
    { timeoutMs: 10_000 },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ? `${data.error}: ${data.message || ""}`.trim() : `${method} ${path} failed (${res.status})`);
  return data;
}

// The criterion vocabulary rides the server's own endpoint (design D11): a copy
// in this description would drift from the evaluator. Unreachable ⇒ omitted.
async function assertionKindsLine() {
  try {
    const { kinds } = await call("GET", "/api/flows/mcp/assertion-kinds");
    if (!Array.isArray(kinds) || !kinds.length) return "";
    return ` Acceptance criteria kinds on a station: ${kinds.map((k) => k.kind).join(", ")}.`;
  } catch {
    return "";
  }
}

function toolsFor(kindLine) {
  return [
    {
      name: "flow_list",
      description: "List the flow declarations (id, name, stations with their acceptance criteria). Read-only.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "card_list",
      description:
        "List cards on the board, optionally filtered by flow, station, state, or only those assigned to you. Read-only.",
      inputSchema: {
        type: "object",
        properties: {
          flowId: { type: "string", description: "Only cards in this flow." },
          stationId: { type: "string", description: "Only cards at this station." },
          state: { type: "string", description: "Only cards in this execution state." },
          mineOnly: { type: "boolean", description: "Only cards assigned to you." },
        },
      },
    },
    {
      name: "card_show",
      description: "One card in full: its record, attempt history, reassignment trail, and comments. Read-only.",
      inputSchema: { type: "object", properties: { id: { type: "string", description: "Card id." } }, required: ["id"] },
    },
    {
      name: "card_create",
      description:
        "Create a card on a flow. It is created NOT started — arranging is not running; a human dispatches it." +
        kindLine,
      inputSchema: {
        type: "object",
        properties: {
          flowId: { type: "string", description: "Flow to create the card in." },
          stationId: { type: "string", description: "Station id; defaults to the flow's first station." },
          prompt: { type: "string", description: "What the card asks for." },
          title: { type: "string", description: "Optional session title." },
          projectId: { type: "string", description: "Optional project; absent means the default bucket." },
          card: {
            type: "object",
            description: "Card attributes: priority, labels[], dueAt, assignee.",
            properties: {
              priority: { type: "string" },
              labels: { type: "array", items: { type: "string" } },
              dueAt: { type: "string" },
              assignee: { type: "string" },
            },
          },
        },
        required: ["flowId", "prompt"],
      },
    },
    {
      name: "card_comment",
      description: "Append a comment to a card. It records; it never moves the card between stations.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string" }, body: { type: "string" } },
        required: ["id", "body"],
      },
    },
    {
      name: "card_return",
      description:
        "Return a card assigned to YOU to its previous station. Requires a reason. Cards that completed their " +
        "station or belong to someone else cannot be returned. Dispatch and accept are human-only and not available here.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string" }, reason: { type: "string" } },
        required: ["id", "reason"],
      },
    },
  ];
}

function textOut(text) {
  return { content: [{ type: "text", text }] };
}
function errOut(message) {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

const server = new Server({ name: "flow", version: "1.0.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolsFor(await assertionKindsLine()) }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params ?? {};
  try {
    switch (name) {
      case "flow_list": {
        const { flows } = await call("GET", "/api/flows/mcp/flow_list");
        if (!flows?.length) return textOut("No flows declared.");
        return textOut(flows.map((f) => `- ${f.flowId}: ${f.name} (${(f.stations ?? []).length} station(s))`).join("\n"));
      }
      case "card_list": {
        const { cards } = await call("POST", "/api/flows/mcp/card_list", args);
        if (!cards?.length) return textOut("No cards match.");
        return textOut(cards.map((c) => `- ${c.id} [${c.state ?? "idle"}] ${c.flow?.flowId}/${c.flow?.stationId}: "${(c.prompt || "").slice(0, 80)}"`).join("\n"));
      }
      case "card_show": {
        const r = await call("POST", "/api/flows/mcp/card_show", args);
        const bits = [`Card ${r.card.id} [${r.card.state ?? "idle"}]`];
        if (r.attempts?.length) bits.push(`Attempts (${r.attempts.length}): ${r.attempts.map((a) => (a.success ? "ok" : a.error || a.state || "?")).join(", ")}`);
        if (r.reassignments?.length) bits.push(`Reassignments: ${r.reassignments.map((x) => `${x.actor ?? "?"}→${x.to?.stationId ?? "未安排"}`).join(", ")}`);
        if (r.comments?.items?.length) {
          bits.push(`Comments (${r.comments.items.length}${r.comments.omitted ? `, ${r.comments.omitted} older omitted` : ""}):`);
          for (const c of r.comments.items) bits.push(`  • ${c.author ?? "?"}: ${c.body}`);
        }
        return textOut(bits.join("\n"));
      }
      case "card_create": {
        const { card } = await call("POST", "/api/flows/mcp/card_create", args);
        return textOut(`Card created (NOT started).\n- id: ${card.id}\n- flow: ${card.flow?.flowId}/${card.flow?.stationId}\nA human dispatches it when ready.`);
      }
      case "card_comment": {
        await call("POST", "/api/flows/mcp/card_comment", args);
        return textOut("Comment recorded.");
      }
      case "card_return": {
        const { card } = await call("POST", "/api/flows/mcp/card_return", args);
        return textOut(`Card returned to ${card.flow?.stationId ?? "未安排"}.`);
      }
      default:
        return errOut(`unknown tool: ${name}`);
    }
  } catch (err) {
    return errOut(err.message || "tool failed");
  }
});

await server.connect(new StdioServerTransport());
