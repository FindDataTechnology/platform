// ── MCP schema proxy: legal subschemas and pass-through framing ─────────────
//
// JSON Schema allows boolean subschemas (`{"properties":{"x":true}}`). The
// normalizer used to assign `.description` on the boolean (TypeError in ESM
// strict mode), the catch then re-stringified the already-string body, and the
// client received `"{\"jsonrpc\":...}"` — unparseable. These tests pin both.
//
// Run: node --test scripts/test-mcp-schema-proxy.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSchema, serialize } from "../facet/cli/mcp-schema-proxy.mjs";

const parseFramed = (out) => {
  const [, ...rest] = out.split("\r\n\r\n");
  return JSON.parse(rest.join("\r\n\r\n"));
};

test("boolean subschemas are legal and survive normalization", () => {
  const out = normalizeSchema({ type: "object", properties: { verbose: true, quiet: false } });
  assert.equal(out.properties.verbose, true, "a true subschema is passed through, not described");
  assert.equal(out.properties.quiet, false);
  assert.doesNotThrow(() => serialize({ jsonrpc: "2.0", result: { tools: [] } }, true));
});

test("anyOf and array subschemas still normalize", () => {
  const out = normalizeSchema({
    type: "object",
    properties: {
      pick: { anyOf: [{ type: "null" }, { type: "string" }] },
      list: { type: "array", items: { anyOf: [{ type: "integer" }] } },
    },
  });
  assert.equal(out.properties.pick.type, "string");
  assert.equal(out.properties.list.items.type, "integer");
});

test("a raw body is emitted as-is, never double-stringified", () => {
  const body = '{"jsonrpc":"2.0","result":{"tools":[]}}';
  const out = serialize(body, true);
  assert.match(out, new RegExp(`^Content-Length: ${Buffer.byteLength(body)}\\r\\n\\r\\n`));
  assert.deepEqual(parseFramed(out), JSON.parse(body), "client receives JSON, not a quoted string");
});

test("non-JSON bodies pass through byte-for-byte in both framings", () => {
  const raw = "not json at all";
  assert.equal(serialize(raw, true), `Content-Length: ${Buffer.byteLength(raw)}\r\n\r\n${raw}`);
  assert.equal(serialize(raw, false), `${raw}\n`);
});

test("normal tools/list output is unchanged by normalization", () => {
  const msg = {
    jsonrpc: "2.0",
    id: 1,
    result: { tools: [{ name: "t", inputSchema: { type: "object", properties: { a: { type: "string" } } } }] },
  };
  const out = serialize(msg, true);
  assert.deepEqual(parseFramed(out), msg);
});
