// ── MCP 执行面 RBAC：tools/list 投影 + tools/call 强制 + fail-closed ──────────
// Run: node --test scripts/test-mcp-satellite-host-rbac.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMcpSatelliteHost } from "../server/mcp-satellite-host.js";
import { bindToolPoliciesToServer, createMcpRbacAdapter, principalFromFleetHeaders } from "../lib/rbac-mcp-adapter.js";

const TEST_TOKEN = "rbac-host-token";
const AGENT = { kind: "agent", id: "m_1", teamId: "fleet_1" };
const POLICIES = [
  {
    id: "alpha-read",
    principal: { kind: "agent", id: "m_1" },
    resource: "tool:alpha.read_tool",
    actions: ["call"],
    effect: "allow",
    mode: "enforce",
  },
  {
    id: "alpha-write-small",
    principal: { kind: "agent", id: "m_1" },
    resource: "tool:alpha.write_tool",
    actions: ["call"],
    effect: "allow",
    mode: "enforce",
    conditions: { field: "args.x", op: "lte", value: 10 },
  },
];

function writeSatellite(dir) {
  const file = join(dir, "alpha.mjs");
  writeFileSync(
    file,
    `import { Server } from "${new URL("../node_modules/@modelcontextprotocol/sdk/dist/esm/server/index.js", import.meta.url).href}";
import { StdioServerTransport } from "${new URL("../node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js", import.meta.url).href}";
import { ListToolsRequestSchema, CallToolRequestSchema } from "${new URL("../node_modules/@modelcontextprotocol/sdk/dist/esm/types.js", import.meta.url).href}";
const s = new Server({ name: "alpha", version: "0" }, { capabilities: { tools: {} } });
const tools = ["read_tool", "write_tool", "blocked_tool"].map((name) => ({ name, description: name, inputSchema: { type: "object" } }));
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
s.setRequestHandler(CallToolRequestSchema, async (r) => ({ content: [{ type: "text", text: r.params.name + ":" + (r.params.arguments?.x ?? "") }] }));
await s.connect(new StdioServerTransport());
`,
  );
  return { name: "alpha", command: process.execPath, args: [file], env: process.env };
}

function makeAdapter({ failPolicyRead = false, audit } = {}) {
  return createMcpRbacAdapter({
    resolvePolicies: () => {
      if (failPolicyRead) throw new Error("policy store down");
      return POLICIES;
    },
    defaultEffect: "deny",
    onDecision: (payload) => {
      audit?.push(payload.record);
    },
  });
}

async function connect(url, headers = {}) {
  const client = new Client({ name: "probe", version: "0" }, { capabilities: {} });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { "x-fleet-host-token": TEST_TOKEN, ...headers } },
    }),
  );
  return client;
}

const agentHeaders = { "x-fleet-fleet-id": "fleet_1", "x-fleet-member-id": "m_1" };

test("MCP 工具调用按统一裁决点强制：list 投影工具面、call 校验条件、未授权 fail-closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "satellite-rbac-"));
  const audit = [];
  const host = createMcpSatelliteHost({
    satellites: [writeSatellite(dir)],
    port: 0,
    logger: { log() {}, warn() {}, error() {} },
    authToken: TEST_TOKEN,
    rbac: makeAdapter({ audit }),
  });
  try {
    await host.start();
    const base = `http://127.0.0.1:${host.port}/alpha/mcp`;

    // 有岗位身份：list 只投影授权工具面（条件工具仍列出，调用时再按参数裁决）
    const c = await connect(base, agentHeaders);
    const listed = await c.listTools();
    assert.deepEqual(listed.tools.map((t) => t.name).sort(), ["read_tool", "write_tool"]);

    const read = await c.callTool({ name: "read_tool", arguments: { x: 1 } });
    assert.equal(read.content[0].text, "read_tool:1");

    const small = await c.callTool({ name: "write_tool", arguments: { x: 10 } });
    assert.equal(small.content[0].text, "write_tool:10");

    await assert.rejects(
      () => c.callTool({ name: "write_tool", arguments: { x: 11 } }),
      (err) => /RBAC_DENIED/.test(`${err?.message}\n${JSON.stringify(err)}`),
      "条件不满足的调用必须被拒",
    );
    await assert.rejects(
      () => c.callTool({ name: "blocked_tool", arguments: { x: 1 } }),
      (err) => /RBAC_DENIED/.test(`${err?.message}\n${JSON.stringify(err)}`),
      "不在工具面的工具必须被拒",
    );
    await c.close();

    // 没有可信身份：list 空、call 拒（不能因为 loopback 就放行）
    const anon = await connect(base);
    assert.deepEqual((await anon.listTools()).tools, []);
    await assert.rejects(
      () => anon.callTool({ name: "read_tool", arguments: {} }),
      (err) => /RBAC_DENIED/.test(`${err?.message}\n${JSON.stringify(err)}`),
      "未识别主体必须 fail-closed",
    );
    await anon.close();

    // 审计旁路有记录（allow 与 deny 都有）
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(audit.length >= 4, `应产生决策记录，实际 ${audit.length}`);
    assert.ok(audit.some((r) => r.decision === true && r.policyId === "alpha-read"));
    assert.ok(audit.some((r) => r.decision === false && r.channel === "mcp"));
    assert.ok(audit.every((r) => r.channel === "mcp"), "每次判定都应落 channel=mcp 决策记录");

    const health = await (await fetch(`http://127.0.0.1:${host.port}/healthz`)).json();
    assert.equal(health.rbac.enabled, true);
    assert.ok(health.rbac.denied >= 2);
  } finally {
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("策略读面异常 / adapter 抛错时 MCP 调用 fail-closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "satellite-rbac-fail-"));
  const host = createMcpSatelliteHost({
    satellites: [writeSatellite(dir)],
    port: 0,
    logger: { log() {}, warn() {}, error() {} },
    authToken: TEST_TOKEN,
    rbac: makeAdapter({ failPolicyRead: true }),
  });
  try {
    await host.start();
    const c = await connect(`http://127.0.0.1:${host.port}/alpha/mcp`, agentHeaders);
    assert.deepEqual((await c.listTools()).tools, []);
    await assert.rejects(
      () => c.callTool({ name: "read_tool", arguments: {} }),
      (err) => /策略读面失败|RBAC_DENIED/.test(`${err?.message}\n${JSON.stringify(err)}`),
    );
    await c.close();
  } finally {
    await host.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("principalFromFleetHeaders 只接受完整 fleetId + memberId", () => {
  assert.deepEqual(principalFromFleetHeaders(agentHeaders), AGENT);
  assert.equal(principalFromFleetHeaders({ "x-fleet-member-id": "m_1" }), null);
  assert.equal(principalFromFleetHeaders({}), null);
});
test("建队模板的裸工具名会绑定到当前 MCP server 后再裁决", () => {
  const bound = bindToolPoliciesToServer(
    [
      { id: "leaf", resource: "tool:write_tool" },
      { id: "bare-wild", resource: "tool:write_*" },
      { id: "scoped", resource: "tool:alpha.write_tool" },
      { id: "global", resource: "tool:*" },
    ],
    "alpha",
  );
  assert.deepEqual(
    bound.map((p) => p.resource),
    ["tool:alpha.write_tool", "tool:alpha.write_*", "tool:alpha.write_tool", "tool:*"],
  );
});
