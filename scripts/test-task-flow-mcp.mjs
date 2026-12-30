#!/usr/bin/env node
// ── The flow MCP shell (improve-flow-board-and-projects 6.2) ────────────────
//
// The shell is a thin loopback client: it must declare the six tools with
// schemas, carry the claimed owner, and — critically — NOT implement the
// approval gate itself. These pin the shell's half; the server's half (the
// actual refusal) is pinned in test-task-flow-routes.mjs.
//
//   node --test scripts/test-task-flow-mcp.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const SRC = readFileSync(new URL("../server/flow-mcp.js", import.meta.url), "utf8");

test("declares exactly the six verbs, and none of the two human-only ones", () => {
  const names = [...SRC.matchAll(/name: "([a-z_]+)",\n\s+description/g)].map((m) => m[1]);
  for (const expected of ["flow_list", "card_list", "card_show", "card_create", "card_comment", "card_return"]) {
    assert.ok(names.includes(expected), `missing tool ${expected}`);
  }
  // They must not exist as CALLABLE tools: a tool the shell offers is a tool the
  // model will try, and the failure would arrive as a 403 the model then argues
  // with. The absence is the design.
  assert.ok(!names.includes("dispatch"), "dispatch is not an agent tool");
  assert.ok(!names.includes("accept"), "accept is not an agent tool");
  assert.equal(names.length, 6);
});

test("carries the claimed owner on every bridge call", () => {
  assert.match(SRC, /FLOW_MCP_OWNER_EMAIL/, "the env injection point must be named");
  const call = SRC.slice(SRC.indexOf("async function call("), SRC.indexOf("// The criterion vocabulary"));
  assert.match(call, /ownerEmail: ownerEmail\(\)/, "every request carries the claimed owner");
});

test("does not decide authorization locally", () => {
  // The split lives on the server (design D2). A local check here would be one
  // edit away from being widened, and would also read as authoritative.
  assert.ok(!/cannot dispatch|not allowed to dispatch|refuse.*dispatch/i.test(SRC), "no local approval logic");
  assert.ok(!/if \(verb === "dispatch"\)/.test(SRC), "the shell never branches on the gate");
});

test("the criterion vocabulary comes from the bridge, not a local copy", () => {
  assert.match(SRC, /assertion-kinds/, "the shell asks the server for the vocabulary");
  assert.ok(!/"file-contains",\s*"exit-code"/.test(SRC), "no hardcoded kind list");
});
