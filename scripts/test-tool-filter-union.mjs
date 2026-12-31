// The tool-filter doc's TOP-LEVEL `mcpTools` is a process-wide ceiling: the
// register-shadow drops any tool whose server has an own-property entry it
// isn't in. So it must be the union of every preset face, never the focused
// one — writing only the focused face unregisters every other composed
// server's tools for the child's whole lifetime.
//
// Live regression this pins (2026-12-03): a scoped cell composed 39 servers,
// the doc's top level carried {fd-open-data-mcp:10, chatwoot:98}, and a
// data-flow-steward chat reported `data_flow_list` as unknown while the server
// was connected and byPreset[data-flow-steward] granted it.
//
// Run: node --test scripts/test-tool-filter-union.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const REPO_ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const mod = await import(`${pathToFileURL(join(REPO_ROOT, "dsh-profile.js")).href}?u=${Math.random()}`);
const { unionToolFaces } = mod;

test("the top-level face is never narrower than any preset face", () => {
  const focused = { "fd-open-data-mcp": ["data_flow_list"] };
  const byPreset = {
    "data-flow-steward": { mcpTools: { "fd-open-data-mcp": ["data_flow_create", "data_flow_list"] } },
    "crawl-request-assistant": { mcpTools: { "fd-open-data-mcp": ["crawl_request"], "chatwoot": ["agents_list"] } },
  };
  const u = unionToolFaces(focused, byPreset);
  assert.deepEqual(u["fd-open-data-mcp"], ["crawl_request", "data_flow_create", "data_flow_list"].sort());
  assert.deepEqual(u.chatwoot, ["agents_list"]);
  // The exact live shape: a server present in only one face must be present.
  assert.ok(Object.hasOwn(u, "chatwoot"), "a server the focused face omits must still be in the union");
});

test("absent means no filter, and a union never shrinks a member", () => {
  const u = unionToolFaces({ a: ["x"] }, { p: { mcpTools: { b: ["y"] } } });
  assert.deepEqual(u, { a: ["x"], b: ["y"] });
  // Empty on one side is a deny-all only if the other side has no opinion.
  assert.deepEqual(unionToolFaces({ a: [] }, { p: { mcpTools: { a: ["z"] } } }).a, ["z"]);
});

test("no faces at all yields null (the pre-byPreset 'no filter' composition)", () => {
  assert.equal(unionToolFaces(null, null), null);
  assert.equal(unionToolFaces({}, {}), null);
});
