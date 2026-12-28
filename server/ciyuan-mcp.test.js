import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { TOOLS, createCiyuanMcpServer } from "./ciyuan-mcp.js";

async function connect(fakeAdmin) {
  const server = createCiyuanMcpServer({ admin: fakeAdmin });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "ciyuan-mcp-test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function fakeAdmin(overrides = {}) {
  const calls = [];
  const record = (name, value) => async (args) => {
    calls.push({ name, args });
    return value;
  };
  return {
    calls,
    degraded: () => false,
    readDashboardStats: record("readDashboardStats", { total_requests: 12 }),
    readOpsOverview: record("readOpsOverview", { health_score: 100 }),
    listGroupsOverview: record("listGroupsOverview", [{ id: 1, name: "default" }]),
    listAccounts: async (args) => {
      calls.push({ name: "listAccounts", args });
      return { items: [], total: 0, page: args.page, pageSize: args.pageSize, pages: 1 };
    },
    ...overrides,
  };
}

test("ciyuan MCP exposes four read-only tools", async () => {
  const admin = fakeAdmin();
  const { client, close } = await connect(admin);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((t) => t.name).sort(),
      ["ciyuan_get_dashboard", "ciyuan_get_ops_overview", "ciyuan_list_accounts", "ciyuan_list_groups"],
    );
    for (const tool of tools) {
      assert.equal(tool.annotations?.readOnlyHint, true);
    }
    assert.deepEqual(TOOLS.map((t) => t.name).sort(), tools.map((t) => t.name).sort());
  } finally {
    await close();
  }
});

test("ciyuan MCP calls read projections and clamps account pagination", async () => {
  const admin = fakeAdmin();
  const { client, close } = await connect(admin);
  try {
    const dash = await client.callTool({ name: "ciyuan_get_dashboard", arguments: {} });
    assert.equal(dash.isError, undefined);
    assert.deepEqual(JSON.parse(dash.content[0].text), { total_requests: 12 });

    const ops = await client.callTool({ name: "ciyuan_get_ops_overview", arguments: {} });
    assert.deepEqual(JSON.parse(ops.content[0].text), { health_score: 100 });

    const groups = await client.callTool({ name: "ciyuan_list_groups", arguments: {} });
    assert.deepEqual(JSON.parse(groups.content[0].text), { items: [{ id: 1, name: "default" }] });

    const accounts = await client.callTool({
      name: "ciyuan_list_accounts",
      arguments: { page: 0, pageSize: 9999, lite: false },
    });
    assert.equal(accounts.isError, undefined);
    assert.deepEqual(admin.calls.find((c) => c.name === "listAccounts").args, {
      page: 1,
      pageSize: 100,
      lite: false,
    });
  } finally {
    await close();
  }
});

test("ciyuan MCP reports degraded admin credentials and unknown tools as errors", async () => {
  const degraded = fakeAdmin({ degraded: () => true });
  const { client, close } = await connect(degraded);
  try {
    const res = await client.callTool({ name: "ciyuan_get_dashboard", arguments: {} });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /SUB2API_ADMIN_KEY/);

    const unknown = await client.callTool({ name: "ciyuan_write_balance", arguments: {} });
    assert.equal(unknown.isError, true);
    assert.match(unknown.content[0].text, /SUB2API_ADMIN_KEY/);
  } finally {
    await close();
  }

  const healthy = await connect(fakeAdmin());
  try {
    const unknown = await healthy.client.callTool({ name: "ciyuan_write_balance", arguments: {} });
    assert.equal(unknown.isError, true);
    assert.match(unknown.content[0].text, /unknown tool/);
  } finally {
    await healthy.close();
  }
});