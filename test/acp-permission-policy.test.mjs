// ACP permission policy unit tests (gate-acp-tool-permissions-by-policy 1.1)
//
//   node --test test/acp-permission-policy.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { decide, policyContext, acpToolLeafName, acpMcpServerName, inferToolFromTitle, normalizePermissionRequest } from "../agent-runner/acp-permission-policy.js";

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
// ── Real-runner regression (sh4-acp 2026-12-08) ─────────────────────────────
// A public-facing ACP post on runner-serving was allowed to run `printf hi`
// (`ACP permission allow: allow_always (printf hi)`) because claude-code-acp
// announces the built-in tool as `Bash` while the shared deny list is written
// in lowercase. These two tests pin the case-insensitive compare.
test("decide: public-facing capitalised 'Bash' → denied (real-runner regression)", () => {
  const v = decide(
    { name: "Bash", kind: "bash", title: "printf hi" },
    { publicFacing: true, deniedTools: DENIED },
  );
  assert.equal(v.allow, false, "capitalised Bash must hit the lowercase deny entry");
  assert.match(v.reason, /deny list/);
});

test("decide: public-facing 'Read'/'Glob' capitalised → denied", () => {
  for (const name of ["Read", "Glob", "Grep", "BASH"]) {
    const v = decide({ name, kind: "read" }, { publicFacing: true, deniedTools: DENIED });
    assert.equal(v.allow, false, `${name} must be denied`);
  }
});

test("decide: non-public-facing capitalised 'Bash' still allowed", () => {
  const v = decide(
    { name: "Bash", kind: "bash" },
    { publicFacing: false, deniedTools: DENIED },
  );
  assert.equal(v.allow, true);
});

// ── Real-wire shape regression (sh4-acp 2026-12-08, runner sha-1f90c40) ─────
// claude-code-acp 0.16.2 sends session/request_permission with only
// { toolCallId, rawInput, title } — no name/kind. decide() keys on name/kind,
// so a public-facing `printf hi` was answered allow_always even after the
// case-insensitive fix. normalizePermissionRequest() + the title heuristic are
// what put the request back into a shape the table can read.
test("normalizePermissionRequest: title-only bash payload → Bash/execute", () => {
  const req = normalizePermissionRequest({ title: "`printf hi`" }, null);
  assert.equal(req.name, "Bash");
  assert.equal(req.kind, "execute");
});

test("normalizePermissionRequest: remembered tool_call kind wins over title", () => {
  const req = normalizePermissionRequest(
    { title: "`printf hi`" },
    { name: null, kind: "execute", title: "`printf hi`" },
  );
  assert.equal(req.kind, "execute");
});

test("decide: public-facing real-wire payload (title only) → denied", () => {
  const req = normalizePermissionRequest({ title: "`printf hi`" }, null);
  const v = decide(req, { publicFacing: true, deniedTools: DENIED });
  assert.equal(v.allow, false, "title-only bash must be denied");
});

test("decide: public-facing real-wire MCP payload still allowed (no deny entry)", () => {
  const req = normalizePermissionRequest({ title: "memory_handoff_list" }, null);
  assert.equal(req.name, null);
  const v = decide(req, { publicFacing: true, deniedTools: DENIED });
  assert.equal(v.allow, true);
});

test("inferToolFromTitle: built-in titles map to ACK kinds; unknown stays null", () => {
  assert.deepEqual(inferToolFromTitle("Tail Logs"), { name: "Bash", kind: "execute" });
  assert.deepEqual(inferToolFromTitle("Write /tmp/x.txt"), { name: "Write", kind: "edit" });
  assert.deepEqual(inferToolFromTitle("Read File"), { name: "Read", kind: "read" });
  assert.deepEqual(inferToolFromTitle("something else"), { name: null, kind: null });
  assert.deepEqual(inferToolFromTitle(undefined), { name: null, kind: null });
});
