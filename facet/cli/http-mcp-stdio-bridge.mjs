#!/usr/bin/env node
// ── Streamable-HTTP MCP → stdio MCP bridge ──────────────────────────────────
//
// For ACP harnesses that only accept `type:"stdio"` MCP rows (doubao), an http
// MCP endpoint (fd-memory, pack rows) has to be bridged to stdio. This script
// is that bridge, run as `node http-mcp-stdio-bridge.mjs --url <url> [--header
// "Name: Value"]...` (absolute node path + absolute script path in the row).
//
// Why not `npx -y supergateway` (the old shape): doubao 2.39.2's ACP stdio
// helper spawns children with EXACTLY the env listed in the row — we sent
// `env: []`, so `npx`'s `#!/usr/bin/env node` died in ~28ms (PATH missing).
// Adding PATH/HOME got past that but then timed out (`mcp_start_timeout`)
// because npx started cold-downloading supergateway under the helper's env.
// This bridge is already on disk, needs no network bootstrap, and speaks the
// SDK's own StreamableHTTP client — startup is a local node process.
//
// stdout is the JSON-RPC channel: redirect console.log to stderr before the
// SDK loads anything that logs.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

console.log = (...args) => console.error(...args);

function parseArgs(argv) {
  let url = "";
  const headers = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--url") {
      i += 1;
      url = String(argv[i] ?? "");
    } else if (arg === "--header") {
      i += 1;
      const raw = String(argv[i] ?? "");
      const idx = raw.indexOf(":");
      if (idx > 0) headers[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim();
    }
  }
  if (!url) {
    console.error("http-mcp-stdio-bridge: --url is required");
    process.exit(2);
  }
  return { url, headers };
}

const { url, headers } = parseArgs(process.argv.slice(2));

const client = new Client(
  { name: "facet-http-mcp-stdio-bridge", version: "1.0.0" },
  { capabilities: {} },
);
const transport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: { headers },
});
await client.connect(transport);

const server = new Server(
  { name: "facet-http-mcp-stdio-bridge", version: "1.0.0" },
  { capabilities: { tools: {} } },
);
server.setRequestHandler(ListToolsRequestSchema, async () => client.listTools());
server.setRequestHandler(CallToolRequestSchema, async (request) =>
  client.callTool({
    name: request.params.name,
    arguments: request.params.arguments ?? {},
  }),
);

process.stdin.on("end", () => {
  client.close().catch(() => {});
  process.exit(0);
});

await server.connect(new StdioServerTransport());