// ACP permission policy unit tests (gate-acp-tool-permissions-by-policy 1.1)
//
//   node --test test/acp-permission-policy.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { decide, policyContext, acpToolLeafName, acpMcpServerName } from "../agent-runner/acp-permission-policy.js";

const DENIED = ["glob", "grep", "read", "bash", "terminal_open", "terminal_send", "cua", "session_search"];

test("acpToolLeafName extracts leaf from mcp__server__leaf", () => {
  assert.equal(acpToolLeafName("mcp__eastmoney__get_stock"), "get_stock");
  assert.equal(acpToolLeafName("bash"), "bash");
  assert.equal(acpToolLeafName(null), null);
  assert.equal(acpToolLeafName(undefined), null);
});

test("acpMcpServerName extracts server from mcp__server__leaf", () => {
  assert.equal(acpMcpServerName("mcp__eastmoney__get_stock"), "eastmoney");
  assert.equal(acpMcpServerName("bash"), null);
});

test("decide: public-facing requests bash → denied", () => {
  const v = decide({ name: "bash", kind: "execute" }, { publicFacing: true, deniedTools: DENIED });
  assert.equal(v.allow, false);
  assert.match(v.reason, /deny/);
});

test("decide: public-facing request glob → denied", () => {
  const v = decide({ name: "glob", kind: "read" }, { publicFacing: true, deniedTools: DENIED });
  assert.equal(v.allow, false);
});

test("decide: public-facing request terminal_send → denied", () => {
  const v = decide({ name: "terminal_send", kind: "execute" }, { publicFacing: true, deniedTools: DENIED });
  assert.equal(v.allow, false);
});

test("decide: public-facing execute kind denied even without name match", () => {
  const v = decide({ name: "some_custom_tool", kind: "execute" }, { publicFacing: true, deniedTools: DENIED });
  assert.equal(v.allow, false);
  assert.match(v.reason, /execute kind/);
});

test("decide: non-public-facing bash → allowed", () => {
  const v = decide({ name: "bash", kind: "execute" }, { publicFacing: false, deniedTools: DENIED });
  assert.equal(v.allow, true);
});

test("decide: MCP tool in allowlist → allowed", () => {
  const v = decide(
    { name: "mcp__eastmoney__get_stock", kind: "mcp" },
    { publicFacing: false, mcpTools: { eastmoney: ["get_stock"] }, deniedTools: DENIED },
  );
  assert.equal(v.allow, true);
});

test("decide: MCP tool NOT in allowlist → denied", () => {
  const v = decide(
    { name: "mcp__eastmoney__delete_stock", kind: "mcp" },
    { publicFacing: false, mcpTools: { eastmoney: ["get_stock"] }, deniedTools: DENIED },
  );
  assert.equal(v.allow, false);
  assert.match(v.reason, /not in allowlist/);
});

test("decide: MCP tool server not in mcpTools → allowed (no restriction)", () => {
  const v = decide(
    { name: "mcp__other__tool", kind: "mcp" },
    { publicFacing: false, mcpTools: { eastmoney: ["get_stock"] }, deniedTools: DENIED },
  );
  assert.equal(v.allow, true);
});

test("decide: legacy mode allows everything", () => {
  const v = decide({ name: "bash", kind: "execute" }, { publicFacing: true, deniedTools: DENIED, legacyMode: true });
  assert.equal(v.allow, true);
  assert.match(v.reason, /legacy/);
});

test("decide: no mcpTools → MCP tools allowed", () => {
  const v = decide(
    { name: "mcp__server__wildcard", kind: "mcp" },
    { publicFacing: false, mcpTools: null, deniedTools: null },
  );
  assert.equal(v.allow, true);
});

test("policyContext: builds correct context", () => {
  const ctx = policyContext(
    { public_facing: true, mcpTools: { server1: ["tool1"] } },
    DENIED,
    false,
  );
  assert.equal(ctx.publicFacing, true);
  assert.deepEqual(ctx.mcpTools, { server1: ["tool1"] });
  assert.equal(ctx.legacyMode, false);
  assert.deepEqual(ctx.deniedTools, DENIED);
});

test("policyContext: legacy mode passes deniedTools=null", () => {
  const ctx = policyContext({ public_facing: true }, ["glob", "grep"], true);
  assert.equal(ctx.legacyMode, true);
  assert.equal(ctx.deniedTools, null, "legacy mode: deniedTools is null");
});

test("decide: public-facing MCP tool with denied leaf name → denied even in allowlist", () => {
  // Even if mcpTools allows it, public-facing deny set wins
  const v = decide(
    { name: "mcp__server__bash", kind: "mcp" },
    { publicFacing: true, mcpTools: { server: ["bash"] }, deniedTools: DENIED },
  );
  assert.equal(v.allow, false);
});