// ── Runner fleet bridge 的 RBAC 远端裁决（统一权限内核 v1.1）────────────────
// Run: node --test test/rbac-runner-bridge.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { authorizeRunnerToolCall } from "../lib/rbac-runner-bridge.js";
import { createRunnerFleetRbacAdapter } from "../agent-runner/fleet-bridge.js";
import { loadConfig } from "../agent-runner/config.js";

const fleet = { id: "fleet_1", ownerEmail: "owner@test" };
const member = {
  id: "m_1",
  fleetId: "fleet_1",
  ref: "worker",
  rbac: {
    permissions: [
      {
        action: "call",
        resource: "tool:fleet.report_status",
        conditions: { field: "args.summary", op: "contains", value: "巡检" },
      },
      { action: "call", resource: "tool:fleet.escalate" },
    ],
  },
};
const getMember = (id) => (id === "m_1" ? member : null);
const getFleet = (id) => (id === "fleet_1" ? fleet : null);
const turnByToken = (token) =>
  token === "tk_ok" ? { turnId: "t_1", fleetId: "fleet_1", memberId: "m_1" } : null;

test("turn_token 解析：条件满足 allow，条件不满足 / 越权工具 / 无效 token / 无身份 全部拒绝", () => {
  const base = { server: "fleet", tool: "report_status", phase: "call" };
  const ok = authorizeRunnerToolCall({
    body: { ...base, turnToken: "tk_ok", args: { summary: "今日巡检正常" } },
    turnByToken,
    getMember,
    getFleet,
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.verdict, "allow");
  assert.equal(ok.policyId, "team-rbac:fleet_1:m_1:0");
  assert.equal(ok.record.channel, "mcp-runner");

  const condMiss = authorizeRunnerToolCall({
    body: { ...base, turnToken: "tk_ok", args: { summary: "无关文本" } },
    turnByToken,
    getMember,
    getFleet,
  });
  assert.equal(condMiss.allowed, false);
  assert.equal(condMiss.verdict, "default-deny");

  const otherTool = authorizeRunnerToolCall({
    body: { server: "fleet", tool: "dispatch_post", phase: "call", turnToken: "tk_ok", args: {} },
    turnByToken,
    getMember,
    getFleet,
  });
  assert.equal(otherTool.allowed, false);
  assert.match(otherTool.reason, /工具面/);

  const badToken = authorizeRunnerToolCall({
    body: { ...base, turnToken: "tk_stale", identity: { fleetId: "fleet_1", memberId: "m_1" }, args: { summary: "巡检" } },
    turnByToken,
    getMember,
    getFleet,
  });
  assert.equal(badToken.allowed, false, "给了无效 turn_token 不得回退到 identity");

  const noIdentity = authorizeRunnerToolCall({
    body: { ...base, args: { summary: "巡检" } },
    turnByToken,
    getMember,
    getFleet,
  });
  assert.equal(noIdentity.allowed, false);
  assert.equal(noIdentity.verdict, "default-deny");
  assert.ok(noIdentity.record);
});

test("identity 头路径与 list 投影：list 不因条件参数未知而隐藏工具，call 仍按条件强制", () => {
  const list = authorizeRunnerToolCall({
    body: { server: "fleet", tool: "report_status", phase: "list", identity: { fleetId: "fleet_1", memberId: "m_1" } },
    turnByToken,
    getMember,
    getFleet,
  });
  assert.equal(list.allowed, true);
  assert.equal(list.projectionOnly, true);
  assert.match(list.reason, /工具面投影/);

  const call = authorizeRunnerToolCall({
    body: {
      server: "fleet",
      tool: "report_status",
      phase: "call",
      identity: { fleetId: "fleet_1", memberId: "m_1" },
      args: { summary: "巡检完成" },
    },
    turnByToken,
    getMember,
    getFleet,
  });
  assert.equal(call.allowed, true);

  const listNoIdentity = authorizeRunnerToolCall({
    body: { server: "fleet", tool: "report_status", phase: "list" },
    turnByToken,
    getMember,
    getFleet,
  });
  assert.equal(listNoIdentity.allowed, true);
  assert.equal(listNoIdentity.projectionOnly, true);

  const listOtherTool = authorizeRunnerToolCall({
    body: { server: "fleet", tool: "dispatch_post", phase: "list", identity: { fleetId: "fleet_1", memberId: "m_1" } },
    turnByToken,
    getMember,
    getFleet,
  });
  assert.equal(listOtherTool.allowed, false, "未获授权的工具不得出现在有身份的 list 投影里");
});

test("Runner adapter：无身份 call 直接 fail-closed；远端裁决带 bearer 与 turn_token；异常 fail-closed", async () => {
  const seen = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      seen.push({ url: req.url, auth: req.headers.authorization, body });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          body.args?.summary === "巡检完成"
            ? { ok: true, allowed: true, verdict: "allow", reason: "ok", policyId: "p1" }
            : { ok: true, allowed: false, verdict: "default-deny", reason: "条件不满足", policyId: null },
        ),
      );
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const adapter = createRunnerFleetRbacAdapter({ url, token: "runner-tok", log: { warn() {} } });
    const list = await adapter.decide({ server: "fleet", tool: "report_status", phase: "list" });
    assert.equal(list.allowed, true);
    assert.equal(seen.length, 0, "list 无身份/回合时不应打网络");

    const anonymous = await adapter.decide({ server: "fleet", tool: "report_status", phase: "call", args: {} });
    assert.equal(anonymous.allowed, false);
    assert.equal(seen.length, 0, "无身份 call 本地即拒");

    const ok = await adapter.decide({
      server: "fleet",
      tool: "report_status",
      phase: "call",
      args: { summary: "巡检完成", turn_token: "tk_ok" },
    });
    assert.equal(ok.allowed, true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, "/api/runner-fleet/rbac/authorize");
    assert.equal(seen[0].auth, "Bearer runner-tok");
    assert.equal(seen[0].body.turnToken, "tk_ok");
    assert.equal(seen[0].body.server, "fleet");

    const denied = await adapter.decide({
      server: "fleet",
      tool: "report_status",
      phase: "call",
      args: { summary: "别的", turn_token: "tk_ok" },
    });
    assert.equal(denied.allowed, false);
    assert.equal(denied.verdict, "default-deny");

    const bad = createRunnerFleetRbacAdapter({ url: "http://127.0.0.1:1", token: "t", log: { warn() {} }, timeoutMs: 500 });
    const remoteErr = await bad.decide({
      server: "fleet",
      tool: "report_status",
      phase: "call",
      args: { turn_token: "tk_ok" },
    });
    assert.equal(remoteErr.allowed, false);
    assert.match(remoteErr.reason, /fail-closed/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("RUNNER_FLEET_RBAC=0 可回滚：默认开，显式 0 关闭 RBAC 适配器注入", () => {
  const baseEnv = {
    AGENT_RUNNER_FLEET_BRIDGE_URL: "http://127.0.0.1:1",
    AGENT_RUNNER_FLEET_BRIDGE_TOKEN: "runner-tok",
  };
  assert.equal(loadConfig(baseEnv).fleetBridgeRbac, true, "默认应注入远端 RBAC adapter");
  assert.equal(loadConfig({ ...baseEnv, RUNNER_FLEET_RBAC: "0" }).fleetBridgeRbac, false, "=0 应回滚");
});
