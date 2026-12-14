#!/usr/bin/env node
// ── MCP schema normalizer (stdio) ───────────────────────────────────────────
//
// Some harnesses (trae-agent) assume every tool property carries a plain JSON
// `type` and a `description`, and crash on `anyOf` schemas. This proxy sits
// between the harness and a streamable-HTTP MCP server (via supergateway) and
// rewrites tools/list responses: any property without `type` gets the first
// non-null type from its `anyOf`/`oneOf`, and a missing description becomes "".
//
//   node mcp-schema-proxy.mjs --http <mcp-url> [--bearer <key>]
//
// MCP stdio frames are Content-Length framed (LSP-style); a few servers use
// newline JSON. Both are detected and preserved.

import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

export function normalizeSchema(schema) {
  if (!schema || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map(normalizeSchema);
  const out = { ...schema };
  if (Array.isArray(out.anyOf) && !out.type) {
    const t = out.anyOf.map((x) => x && x.type).find((x) => x && x !== "null");
    if (t) out.type = t;
  }
  if (Array.isArray(out.oneOf) && !out.type) {
    const t = out.oneOf.map((x) => x && x.type).find((x) => x && x !== "null");
    if (t) out.type = t;
  }
  if (out.type === "object" && out.properties && typeof out.properties === "object") {
    const props = {};
    for (const [k, v] of Object.entries(out.properties)) {
      const p = normalizeSchema(v);
      // JSON Schema allows boolean subschemas (`{"x": true}`); only objects can
      // carry a description. Assigning to a primitive throws in ESM strict mode.
      if (p && typeof p === "object" && !Array.isArray(p) && typeof p.description !== "string") p.description = "";
      props[k] = p;
    }
    out.properties = props;
  }
  if (out.items) out.items = normalizeSchema(out.items);
  return out;
}

function normalizeMessage(msg) {
  if (msg?.result && Array.isArray(msg.result.tools)) {
    for (const tool of msg.result.tools) {
      if (tool?.inputSchema) tool.inputSchema = normalizeSchema(tool.inputSchema);
    }
  }
  return msg;
}

// `obj` is either a parsed message or, on the pass-through path, the original
// body string. Stringifying a string yields a quoted string, so raw bodies must
// be written as-is — otherwise the client receives unparseable JSON.
export function serialize(obj, framed) {
  const json = typeof obj === "string" ? obj : JSON.stringify(obj);
  return framed === false ? `${json}\n` : `Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : null;
  };
  const url = opt("--http");
  const bearer = opt("--bearer");
  if (!url) {
    process.stderr.write("usage: mcp-schema-proxy.mjs --http <mcp-url> [--bearer <key>]\n");
    process.exit(2);
  }

  const childArgs = ["-y", "supergateway", "--streamableHttp", url];
  if (bearer) childArgs.push("--oauth2Bearer", bearer);
  const child = spawn("npx", childArgs, { stdio: ["pipe", "pipe", "inherit"] });

  process.stdin.pipe(child.stdin);

  let framed = null; // true = Content-Length frames, false = newline JSON
  let buf = Buffer.alloc(0);

  const emit = (obj) => process.stdout.write(serialize(obj, framed));

  function drain() {
  for (;;) {
    if (framed === null && buf.length > 0) {
      framed = /^Content-Length:/i.test(buf.toString("utf8", 0, Math.min(buf.length, 16)));
    }
    if (framed) {
      const headerEnd = buf.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const header = buf.toString("utf8", 0, headerEnd);
      const m = header.match(/Content-Length:\s*(\d+)/i);
      if (!m) { buf = buf.slice(headerEnd + 4); continue; }
      const len = Number(m[1]);
      if (buf.length < headerEnd + 4 + len) return;
      const body = buf.toString("utf8", headerEnd + 4, headerEnd + 4 + len);
      buf = buf.slice(headerEnd + 4 + len);
      try { emit(normalizeMessage(JSON.parse(body))); } catch { emit(body); }
    } else {
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.toString("utf8", 0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try { emit(normalizeMessage(JSON.parse(line))); } catch { process.stdout.write(line + "\n"); }
    }
  }
}

child.stdout.on("data", (chunk) => { buf = Buffer.concat([buf, chunk]); drain(); });
child.on("exit", (code) => process.exit(code ?? 0));
process.on("SIGTERM", () => child.kill("SIGTERM"));
}
