#!/usr/bin/env node
// The admin route in front of `debug/toolRegistry`. Two properties matter and
// both are negative cases, because a gate that never fires is not a gate:
// non-admins must be refused, and a bridge that has not started must say so
// rather than answer an empty registry (an empty answer would read exactly
// like "no tools registered", the very confusion this feature exists to end).
//
// Run: node --test scripts/test-debug-tool-registry-route.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const SRC = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const BLOCK = SRC.slice(SRC.indexOf('app.get("/api/debug/tool-registry"'));

test("the route is admin-gated before it touches the bridge", () => {
  const head = BLOCK.slice(0, BLOCK.indexOf("dshBridge"));
  assert.match(head, /requireAdmin\(req, res\)/, "requireAdmin must run first");
});

test("an unstarted bridge answers 503 rather than an empty registry", () => {
  assert.match(BLOCK, /503/, "must distinguish 'not started' from 'no tools'");
  assert.match(BLOCK, /dsh runtime not started/);
});

test("a bridge failure is reported as 502 with the reason, not swallowed", () => {
  const tail = BLOCK.slice(0, BLOCK.indexOf("\n});"));
  assert.match(tail, /502/);
  assert.match(tail, /err\?\.message/, "the reason must reach the caller");
});

test("the bridge exposes the wrapper with requireReady", () => {
  const bridge = readFileSync(new URL("../dsh-bridge.js", import.meta.url), "utf8");
  const fn = bridge.slice(bridge.indexOf("async toolRegistry("));
  assert.match(fn.slice(0, 300), /#requireReady\(\)/, "must not answer before the child is ready");
  assert.match(fn.slice(0, 300), /"debug\/toolRegistry"/);
});
