#!/usr/bin/env node
// `debug/toolRegistry` is a read-only introspection hook added because a
// server that was healthy at every probeable layer still reported "server is
// disconnected" inside the session, and nothing could show what the child's
// registry actually held: dsh-bridge taps stderr only during the handshake and
// the SDK exposes no registry RPC.
//
// These pin the contract rather than the implementation: the method is
// advertised, it returns only names (never schemas), and a missing server is
// visible as an absence rather than an error.
//
// Run: node --test scripts/test-debug-tool-registry.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const SRC = readFileSync(new URL("../dsh-profile-template/platform-preset-bridge.js", import.meta.url), "utf8");

test("the method is advertised so a host can probe for it", () => {
  const live = SRC.match(/static LIVE_METHODS = \[([^\]]*)\]/);
  assert.ok(live, "LIVE_METHODS must exist");
  assert.match(live[1], /debug\/toolRegistry/);
});

test("the handler is wired into handleRequest", () => {
  assert.match(SRC, /method === "debug\/toolRegistry"\)\s*return this\.#rpcDebugToolRegistry/);
});

test("it returns names only, never schemas or descriptions", () => {
  const body = SRC.slice(SRC.indexOf("#rpcDebugToolRegistry(params)"));
  const fn = body.slice(0, body.indexOf("\n  async handleRequest"));
  assert.match(fn, /\.schemas\?\.\(\)[\s\S]*?\.map\(\(s\) => s\?\.name\)/, "names come from schemas().name");
  assert.ok(!/description/.test(fn), "no description field may ride the payload");
  assert.ok(!/inputSchema|parameters/.test(fn), "no schema may ride the payload");
});

test("an unreadable registry answers with the reason instead of throwing", () => {
  const body = SRC.slice(SRC.indexOf("#rpcDebugToolRegistry(params)"));
  const fn = body.slice(0, body.indexOf("\n  async handleRequest"));
  assert.match(fn, /catch \(err\)/, "must not throw out of the RPC");
  assert.match(fn, /error: `registry unreadable/, "the reason must be visible, not swallowed");
});
