#!/usr/bin/env node
// ── MCP ability gateway: one stdio MCP server filtered by a tool allowlist ───
//
// A session's ability plan grants a subset of one MCP server's tools. This
// gateway is the enforcement boundary for servers we do not own (pack HTTP
// endpoints and stdio servers such as library):
//
//   node mcp-ability-gateway.mjs --allow "toolA,toolB" --http-url <url> [--header "Name: Value"]...
//   node mcp-ability-gateway.mjs --allow "toolA,toolB" --stdio-command <abs> --stdio-arg <arg>... [--stdio-env "K=V"]...
//
// `tools/list` only returns allowed tools; `tools/call` for any other name is
// rejected with an MCP InvalidParams error, so an allowlist cannot be bypassed
// by a model guessing an unlisted tool name. stdout is the JSON-RPC channel:
// redirect console.log to stderr before importing anything that logs.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";

console.log = (...args) => console.error(...args);

function splitList(value) {
  return String(value ?? "").split(",").map((v) => v.trim()).filter(Boolean);
}

function parseArgs(argv) {
  const out = { allow: [], httpUrl: "", headers: {}, stdioCommand: "", stdioArgs: [], stdioEnv: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] ?? "");
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${arg} requires a value`);
      return String(argv[i] ?? "");
    };
    if (arg === "--allow") out.allow.push(...splitList(next()));
    else if (arg === "--http-url") out.httpUrl = next();
    else if (arg === "--header") {
      const raw = next();
      const idx = raw.indexOf(":");
      if (idx > 0) out.headers[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim();
    } else if (arg === "--stdio-command") out.stdioCommand = next();
    else if (arg === "--stdio-arg") out.stdioArgs.push(next());
    else if (arg === "--stdio-env") {
      const raw = next();
      const idx = raw.indexOf("=");
      if (idx > 0) out.stdioEnv[raw.slice(0, idx).trim()] = raw.slice(idx + 1);
    } else {
      throw new Error(`unknown argument '${arg}'`);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const allow = [...new Set(args.allow)];
if (allow.length === 0) {
  console.error("mcp-ability-gateway: --allow requires at least one tool name");
  process.exit(2);
}
if (Boolean(args.httpUrl) === Boolean(args.stdioCommand)) {
  console.error("mcp-ability-gateway: provide exactly one of --http-url or --stdio-command");
  process.exit(2);
}

const client = new Client(
  { name: "facet-ability-gateway", version: "1.0.0" },
  { capabilities: {} },
);

const transport = args.httpUrl
  ? new StreamableHTTPClientTransport(new URL(args.httpUrl), { requestInit: { headers: args.headers } })
  : new StdioClientTransport({
    command: args.stdioCommand,
    args: args.stdioArgs,
    env: { ...process.env, ...args.stdioEnv },
  });

// Start the upstream connection in the background. The harness bounds the
// whole MCP stdio handshake (initialize + tools/list) with a startup deadline;
// awaiting upstream connect before answering initialize would make the gateway
// itself look dead while a slow upstream is still booting. Answer initialize
// immediately and await upstream on the first list/call instead.
const upstreamReady = client.connect(transport).then(
  () => null,
  (err) => {
    console.error(`mcp-ability-gateway: upstream connect failed: ${err?.message || err}`);
    return err ?? new Error("upstream connect failed");
  },
);

async function requireUpstream() {
  const err = await upstreamReady;
  if (err) {
    throw new McpError(
      ErrorCode.InternalError,
      `ability gateway upstream unavailable: ${err?.message || err}`,
    );
  }
}

async function listAllTools() {
  const tools = [];
  let cursor;
  for (;;) {
    const page = await client.listTools(cursor ? { cursor } : undefined);
    tools.push(...(Array.isArray(page?.tools) ? page.tools : []));
    cursor = page?.nextCursor;
    if (!cursor) break;
  }
  return tools;
}

const allowSet = new Set(allow);
const server = new Server(
  { name: "facet-ability-gateway", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  await requireUpstream();
  const tools = await listAllTools();
  return { tools: tools.filter((tool) => allowSet.has(String(tool?.name ?? ""))) };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  await requireUpstream();
  const name = String(request.params?.name ?? "");
  if (!allowSet.has(name)) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `tool '${name}' is not allowed by this session's ability allowlist (allowed: ${allow.join(", ")})`,
    );
  }
  return client.callTool({
    name,
    arguments: request.params?.arguments ?? {},
  });
});

process.stdin.on("end", () => {
  client.close().catch(() => {});
  process.exit(0);
});

await server.connect(new StdioServerTransport());