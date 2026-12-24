// ── Runner 共享 MCP host + 平台远端 RBAC 三跳实测 ───────────────────────────
// Run: node --test scripts/test-runner-fleet-rbac.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMcpSatelliteHost } from "../server/mcp-satellite-host.js";
import { createRunnerFleetRbacAdapter } from "../agent-runner/fleet-bridge.js";
import { authorizeRunnerToolCall } from "../lib/rbac-runner-bridge.js";
import { FLEET_BRIDGE_MOUNT } from "../agent-runner/fleet-bridge.js";

const member = {
  id: "m_runner",
  fleetId: "fleet_runner",
  ref: "worker",
  rbac: {
    permissions: [
      {
        action: "call",
        resource: "tool:fleet.report_status",
        conditions: { field: "args.summary", op: "contains", value: "巡检" },
      },
    ],
  },
};
const turnByToken = (token) =>
  token === "tk_live" ? { turnId: "turn_1", fleetId: "fleet_runner", memberId: "m_runner" } : null;
const getMember = (id) => (id === "m_runner" ? member : null);
const getFleet = () => ({ id: "fleet_runner", ownerEmail: "owner@test" });

test("三跳：MCP client → runner host(adapter) → 平台远端 RBAC → 平台 report 路由", async () => {
  const hits = { rbac: [], report: [] };
  const platform = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      if (req.url === "/api/runner-fleet/rbac/authorize") {
        hits.rbac.push({ auth: req.headers.authorization, body });
        const out = authorizeRunnerToolCall({ body, turnByToken, getMember, getFleet });
        res.writeHead(out.status, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            out.status >= 400
              ? { error: out.error }
              : {
                  ok: true,
                  allowed: out.allowed,
                  verdict: out.verdict,
                  reason: out.reason,
                  policyId: out.policyId ?? null,
                  projectionOnly: out.projectionOnly === true,
                },
          ),
        );
        return;
      }
      if (req.url === "/api/runner-fleet/fleets/report") {
        hits.report.push({ auth: req.headers.authorization, owner: req.headers["x-fleet-owner"], body });
        res.writeHead(201, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            memberTitle: "值班岗",
            fleetName: "测试舰队",
            reportId: "r_rbac",
            declaredSlots: [],
            slotsAccepted: [],
            slotsUnrecognized: [],
            windowResetsAt: 0,
          }),
        );
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });
  });
  await new Promise((r) => platform.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${platform.address().port}`;

  const host = createMcpSatelliteHost({
    satellites: [
      {
        name: "fleet",
        command: process.execPath,
        args: [new URL("../server/fleet-mcp.js", import.meta.url).pathname],
        env: process.env,
      },
    ],
    port: 0,
    authToken: "host-tok",
    logger: { log() {}, warn() {}, error() {} },
    rbac: createRunnerFleetRbacAdapter({
      url: base,
      token: "runner-tok",
      log: { warn() {} },
    }),
  });
  let client = null;
  try {
    await host.start();
    client = new Client({ name: "probe", version: "0" }, { capabilities: {} });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${host.port}/fleet/mcp`), {
        requestInit: {
          headers: {
            "x-fleet-host-token": "host-tok",
            "x-fleet-bridge-base": `${base}${FLEET_BRIDGE_MOUNT}`,
            "x-fleet-bridge-token": "runner-tok",
            "x-fleet-bridge-owner": "owner@test",
          },
        },
      }),
    );

    // list：无逐回合身份 → 只投影，不因 RBAC 隐藏工具
    const listed = await client.listTools();
    assert.ok(listed.tools.some((t) => t.name === "report_status"));
    assert.equal(hits.rbac.length, 0);

    // call：带有效 turn_token 且满足条件 → 放行并真正到平台 report
    const ok = await client.callTool({
      name: "report_status",
      arguments: { summary: "今日巡检正常", turn_token: "tk_live" },
    });
    assert.ok(!ok.isError, JSON.stringify(ok).slice(0, 300));
    assert.equal(hits.rbac.length, 1);
    assert.equal(hits.rbac[0].auth, "Bearer runner-tok");
    assert.equal(hits.rbac[0].body.turnToken, "tk_live");
    assert.equal(hits.report.length, 1);
    assert.equal(hits.report[0].auth, "Bearer runner-tok");
    assert.equal(hits.report[0].owner, "owner@test");
    assert.equal(hits.report[0].body.summary, "今日巡检正常");

    // call：条件不满足 → RBAC_DENIED，且不能到 report
    await assert.rejects(
      () =>
        client.callTool({
          name: "report_status",
          arguments: { summary: "别的汇报", turn_token: "tk_live" },
        }),
      (err) => /RBAC_DENIED/.test(`${err?.message}\n${JSON.stringify(err)}`),
    );
    assert.equal(hits.report.length, 1, "被 RBAC 拒绝的调用不得转发到平台业务路由");
    assert.equal(hits.rbac.length, 2);

    // call：没有 turn_token / 岗位头 → 本地 fail-closed，也不得到 report
    await assert.rejects(
      () => client.callTool({ name: "report_status", arguments: { summary: "巡检但无身份" } }),
      (err) => /RBAC_DENIED/.test(`${err?.message}\n${JSON.stringify(err)}`),
    );
    assert.equal(hits.report.length, 1);
    assert.equal(hits.rbac.length, 2, "无身份 call 在 runner adapter 本地即拒，不打远端");

    const health = await (await fetch(`http://127.0.0.1:${host.port}/healthz`)).json();
    assert.equal(health.rbac.enabled, true);
    assert.ok(health.rbac.denied >= 2);
  } finally {
    await client?.close().catch(() => {});
    await host.stop().catch(() => {});
    await new Promise((r) => platform.close(r));
  }
});
