import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DEFAULT_FACET_BROKER_URL, TOOLS, createCiyuanMcpServer, readCiyuanDoctor } from "./ciyuan-mcp.js";

async function connect(fakeAdmin, opts = {}) {
  const server = createCiyuanMcpServer({ admin: fakeAdmin, ...opts });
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

test("ciyuan MCP exposes six read-only tools", async () => {
  const admin = fakeAdmin();
  const { client, close } = await connect(admin);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((t) => t.name).sort(),
      [
        "ciyuan_get_dashboard",
        "ciyuan_get_doctor",
        "ciyuan_get_ops_overview",
        "ciyuan_get_runtime_status",
        "ciyuan_list_accounts",
        "ciyuan_list_groups",
      ],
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
  const { client, close } = await connect(admin, {
    runtimeStatusFn: async () => ({
      checkedAt: "2026-12-29T06:00:00.000Z",
      baseUrl: "http://127.0.0.1:32080",
      health: { ok: true, status: 200, error: null },
      localRecipe: { detected: true, state: "present", secretsRead: false, readonly: true },
      readonly: true,
    }),
    doctorFn: async ({ format }) =>
      format === "markdown"
        ? "# 万星词元 · 统一只读自检\n- 整体：ok"
        : { ok: true, readonly: true, doctor: { status: "ok", summary: { total: 8, pass: 8 } } },
  });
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

    const runtime = await client.callTool({ name: "ciyuan_get_runtime_status", arguments: {} });
    assert.equal(runtime.isError, undefined);
    const runtimeData = JSON.parse(runtime.content[0].text);
    assert.equal(runtimeData.readonly, true);
    assert.equal(runtimeData.health.ok, true);
    assert.equal(runtimeData.localRecipe.state, "present");

    const doctor = await client.callTool({ name: "ciyuan_get_doctor", arguments: {} });
    assert.equal(doctor.isError, undefined);
    const doctorData = JSON.parse(doctor.content[0].text);
    assert.equal(doctorData.ok, true);
    assert.equal(doctorData.doctor.summary.pass, 8);

    const doctorMd = await client.callTool({ name: "ciyuan_get_doctor", arguments: { format: "markdown" } });
    assert.equal(doctorMd.isError, undefined);
    assert.match(doctorMd.content[0].text, /^# 万星词元 · 统一只读自检/);
  } finally {
    await close();
  }
});

test("ciyuan_get_runtime_status and ciyuan_get_doctor still work when admin credentials are degraded", async () => {
  const degraded = fakeAdmin({ degraded: () => true });
  const { client, close } = await connect(degraded, {
    runtimeStatusFn: async () => ({
      checkedAt: "2026-12-29T06:00:00.000Z",
      baseUrl: "http://127.0.0.1:32080",
      health: { ok: true, status: 200, error: null },
      localRecipe: { detected: false, state: "absent", secretsRead: false, readonly: true },
      readonly: true,
    }),
    doctorFn: async () => ({ ok: true, readonly: true, doctor: { status: "ok", summary: { total: 8, pass: 8 } } }),
  });
  try {
    const res = await client.callTool({ name: "ciyuan_get_runtime_status", arguments: {} });
    assert.equal(res.isError, undefined);
    const data = JSON.parse(res.content[0].text);
    assert.equal(data.health.ok, true);
    assert.equal(data.localRecipe.secretsRead, false);

    const doctor = await client.callTool({ name: "ciyuan_get_doctor", arguments: {} });
    assert.equal(doctor.isError, undefined);
    assert.equal(JSON.parse(doctor.content[0].text).doctor.summary.pass, 8);
  } finally {
    await close();
  }
});

test("readCiyuanDoctor reads FACET doctor JSON/Markdown and fails loudly", async () => {
  const seen = [];
  const fetchOk = async (url, opts) => {
    seen.push({ url, accept: opts.headers.accept });
    if (String(url).includes("format=markdown")) return { ok: true, status: 200, text: async () => "# doctor md" };
    return { ok: true, status: 200, json: async () => ({ ok: true, doctor: { status: "ok", summary: { total: 8, pass: 8 } }, readonly: true }) };
  };
  const payload = await readCiyuanDoctor({ env: {}, fetchImpl: fetchOk });
  assert.equal(payload.doctor.summary.pass, 8);
  assert.equal(seen[0].url, `${DEFAULT_FACET_BROKER_URL}/api/infra/ciyuan/doctor`);
  assert.equal(seen[0].accept, "application/json");

  const md = await readCiyuanDoctor({ env: { FACET_BROKER_URL: "http://broker.test/" }, format: "markdown", fetchImpl: fetchOk });
  assert.equal(md, "# doctor md");
  assert.equal(seen[1].url, "http://broker.test/api/infra/ciyuan/doctor?format=markdown");
  assert.equal(seen[1].accept, "text/markdown");

  await assert.rejects(
    () => readCiyuanDoctor({ env: {}, fetchImpl: async () => ({ ok: false, status: 503 }) }),
    /HTTP 503/,
  );
  await assert.rejects(
    () => readCiyuanDoctor({ env: {}, fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }) }),
    /格式异常/,
  );
  await assert.rejects(
    () =>
      readCiyuanDoctor({
        env: {},
        timeoutMs: 15000,
        fetchImpl: async () => {
          throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
        },
      }),
    /读取超时（15000ms/,
  );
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