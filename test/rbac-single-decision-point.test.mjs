// ── us-rbac-single-decision-point：工具/目录/业务动作由同一处裁决，同 schema 留痕 ──
// Run: node --test test/rbac-single-decision-point.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { decisionRecord, evaluate } from "../lib/rbac-decision.js";
import { dirPolicy, evaluateDirAccess, fsResource, fsTreePattern } from "../lib/rbac-directory.js";
import { rolePrincipalId } from "../lib/rbac-roles.js";
import { createAcpChatRbac } from "../lib/rbac-acp-gate.js";
import { createMcpRbacAdapter } from "../lib/rbac-mcp-adapter.js";
import { evaluateToolCall } from "../lib/rbac-toolface.js";
import { registerRbacRoutes } from "../facet/rbac-routes.js";

const team = { kind: "team", id: "legal" };
const role = { kind: "role", id: rolePrincipalId("legal", "clerk") };
const clerk = { kind: "agent", id: "legal-bot", teamId: "legal", roleId: "clerk" };
const outsider = { kind: "agent", id: "other-bot", teamId: "other", roleId: "viewer" };
const TOOL = "legal-mcp.search";

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-sdp-"));
  return fs.realpathSync(dir);
}

function storyPolicies(dir) {
  return [
    { id: "team-tool", principal: team, resource: `tool:${TOOL}`, actions: ["call"], effect: "allow", mode: "enforce" },
    { id: "role-tool", principal: role, resource: `tool:${TOOL}`, actions: ["call"], effect: "allow", mode: "enforce" },
    dirPolicy({ id: "team-dir", principal: team, dir, mode: "rw" }),
    dirPolicy({ id: "role-dir", principal: role, dir, mode: "rw" }),
  ];
}

const RECORD_KEYS = Object.keys(
  decisionRecord(
    {
      principal: clerk,
      action: "call",
      resource: `tool:${TOOL}`,
      ...evaluate({ principal: clerk, action: "call", resource: `tool:${TOOL}`, policies: [] }),
    },
    { channel: "test" },
  ),
).sort();

test("A1 岗位声明可调工具 T、可改目录 D：前者两类均放行，未声明岗位调 T 被拒；记录同 schema", () => {
  const dir = makeTempDir();
  try {
    const policies = storyPolicies(dir);
    const callT = evaluate({ principal: clerk, action: "call", resource: `tool:${TOOL}`, policies, defaultEffect: "deny" });
    const writeD = evaluateDirAccess({ principal: clerk, action: "update", path: path.join(dir, "a.txt"), policies });
    const outsiderCall = evaluate({ principal: outsider, action: "call", resource: `tool:${TOOL}`, policies, defaultEffect: "deny" });

    assert.equal(callT.decision, true);
    assert.equal(callT.verdict, "allow");
    assert.equal(writeD.allowed, true);
    assert.equal(writeD.verdict, "allow");
    assert.equal(outsiderCall.decision, false);
    assert.equal(outsiderCall.verdict, "default-deny");

    const records = [
      decisionRecord(callT, { channel: "mcp" }),
      decisionRecord(writeD.decision, { channel: "acp-fs" }),
      decisionRecord(outsiderCall, { channel: "mcp" }),
    ];
    for (const rec of records) {
      assert.deepEqual(Object.keys(rec).sort(), RECORD_KEYS, "工具与目录决策必须同 schema");
      assert.equal(rec.principalKind, "agent");
      assert.ok(rec.principalId);
      assert.ok(rec.action);
      assert.ok(rec.resource);
      assert.ok(rec.verdict);
      assert.equal(typeof rec.reason, "string");
    }
    assert.equal(records[0].resource, `tool:${TOOL}`);
    assert.equal(records[1].resource, fsResource(path.join(dir, "a.txt")));
    assert.equal(records[2].principalId, "other-bot");
    assert.equal(records[2].decision, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A2 移除岗位工具 T 声明：同一岗位再调 T 被拒，目录面行为不变（只翻转被声明的那一类）", () => {
  const dir = makeTempDir();
  try {
    const policies = storyPolicies(dir);
    const withoutRoleTool = policies.filter((p) => p.id !== "role-tool");

    const before = evaluate({ principal: clerk, action: "call", resource: `tool:${TOOL}`, policies, defaultEffect: "deny" });
    const afterCall = evaluate({ principal: clerk, action: "call", resource: `tool:${TOOL}`, policies: withoutRoleTool, defaultEffect: "deny" });
    const afterWrite = evaluateDirAccess({ principal: clerk, action: "update", path: path.join(dir, "b.txt"), policies: withoutRoleTool });

    assert.equal(before.decision, true);
    assert.equal(afterCall.decision, false);
    assert.equal(afterCall.verdict, "deny");
    assert.match(afterCall.reason, /岗位声明收窄/);
    assert.equal(afterWrite.allowed, true, "翻转工具声明不得影响目录面");
    assert.equal(afterWrite.verdict, "allow");

    const denyRec = decisionRecord(afterCall, { channel: "mcp" });
    const dirRec = decisionRecord(afterWrite.decision, { channel: "acp-fs" });
    assert.deepEqual(Object.keys(denyRec).sort(), RECORD_KEYS);
    assert.deepEqual(Object.keys(dirRec).sort(), RECORD_KEYS);
    assert.equal(denyRec.action, "call");
    assert.equal(dirRec.action, "update");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("evaluateToolCall 的装包组门与工具面拒绝也产出同 schema 的 decision（可经 decisionRecord 落账）", () => {
  const dir = makeTempDir();
  try {
    const policies = storyPolicies(dir);
    const gateDenied = evaluateToolCall({
      principal: clerk,
      tool: TOOL,
      policies,
      pack: { requiredGroups: ["legal"] },
      accountGroups: ["staff"],
    });
    assert.equal(gateDenied.allowed, false);
    assert.equal(gateDenied.stage, "install-group");
    assert.ok(gateDenied.decision, "装包组门拒绝必须带统一 decision");
    const gateRec = decisionRecord(gateDenied.decision, { channel: "mcp" });
    assert.deepEqual(Object.keys(gateRec).sort(), RECORD_KEYS);
    assert.equal(gateRec.resource, `tool:${TOOL}`);
    assert.equal(gateRec.verdict, "default-deny");
    assert.equal(gateRec.decision, false);

    const faceDenied = evaluateToolCall({
      principal: clerk,
      tool: TOOL,
      policies,
      pack: { allowTools: ["legal-mcp.draft"] },
      accountGroups: ["legal"],
    });
    assert.equal(faceDenied.allowed, false);
    assert.equal(faceDenied.stage, "tool-face");
    assert.ok(faceDenied.decision, "工具面拒绝必须带统一 decision");
    const faceRec = decisionRecord(faceDenied.decision, { channel: "mcp" });
    assert.deepEqual(Object.keys(faceRec).sort(), RECORD_KEYS);
    assert.equal(faceRec.decision, false);
    assert.match(faceRec.reason, /不在生效工具面内/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("createAcpChatRbac：目录裁决走 evaluateDirAccess 并落同 schema 决策记录，context 条件透传", async () => {
  const dir = makeTempDir();
  try {
    const recorded = [];
    const policies = storyPolicies(dir);
    const store = {
      fallbackDefaultEffect: "deny",
      async livePolicies() {
        return policies;
      },
      async recordDecision(rec) {
        recorded.push(rec);
      },
    };
    const rbac = createAcpChatRbac({ store, principal: () => clerk, channel: "acp-fs" });
    const allow = await rbac.authorize({
      principal: clerk,
      action: "update",
      resource: fsResource(path.join(dir, "ok.txt")),
      channel: "acp-fs",
    });
    assert.equal(allow.decision, true);
    assert.equal(allow.verdict, "allow");
    assert.equal(recorded.length, 1);
    assert.deepEqual(Object.keys(recorded[0]).sort(), RECORD_KEYS);
    assert.equal(recorded[0].channel, "acp-fs");
    assert.equal(recorded[0].action, "update");
    assert.equal(recorded[0].resource, fsResource(path.join(dir, "ok.txt")));

    // 目录策略条件随 context 透传：缺上下文 fail-closed 拒，带上下文放行。
    const condPolicy = {
      id: "cond-dir",
      principal: team,
      resource: fsTreePattern(dir),
      actions: ["update"],
      effect: "allow",
      mode: "enforce",
      conditions: { field: "args.env", op: "eq", value: "prod" },
    };
    const noCtx = evaluateDirAccess({ principal: clerk, action: "update", path: path.join(dir, "c.txt"), policies: [condPolicy] });
    assert.equal(noCtx.allowed, false);
    const withCtx = evaluateDirAccess({
      principal: clerk,
      action: "update",
      path: path.join(dir, "c.txt"),
      policies: [condPolicy],
      context: { args: { env: "prod" } },
    });
    assert.equal(withCtx.allowed, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP 工具调用与目录访问落同一 store，决策记录 schema 完全一致", async () => {
  const dir = makeTempDir();
  try {
    const policies = storyPolicies(dir);
    const recorded = [];
    const store = {
      fallbackDefaultEffect: "deny",
      async livePolicies() {
        return policies;
      },
      async recordDecision(rec) {
        recorded.push(rec);
      },
    };
    const adapter = createMcpRbacAdapter({
      resolvePrincipal: () => null,
      resolvePolicies: async () => ({ policies: await store.livePolicies() }),
      defaultEffect: "deny",
      onDecision: ({ record }) => store.recordDecision(record),
    });
    const toolOut = await adapter.decide({ principal: clerk, server: "legal-mcp", tool: "search" });
    assert.equal(toolOut.allowed, true);

    const rbac = createAcpChatRbac({ store, principal: () => clerk, channel: "acp-fs" });
    const dirOut = await rbac.authorize({ principal: clerk, action: "update", path: path.join(dir, "x.txt") });
    assert.equal(dirOut.decision, true);
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(recorded.length, 2);
    const toolRec = recorded.find((r) => r.resource === `tool:${TOOL}`);
    const dirRec = recorded.find((r) => r.resource === fsResource(path.join(dir, "x.txt")));
    assert.ok(toolRec && dirRec);
    assert.deepEqual(Object.keys(toolRec).sort(), Object.keys(dirRec).sort());
    assert.deepEqual(Object.keys(toolRec).sort(), RECORD_KEYS);
    for (const rec of [toolRec, dirRec]) {
      assert.ok(rec.principalId);
      assert.ok(rec.action);
      assert.ok(rec.resource);
      assert.ok(rec.verdict);
      assert.equal(typeof rec.reason, "string");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("POST /api/rbac/dir-check 与 /api/rbac/toolface 把判定落同一决策记录面（同 schema、同 channel 口径）", async () => {
  const dir = makeTempDir();
  const policies = storyPolicies(dir);
  const recorded = [];
  const store = {
    fallbackDefaultEffect: "deny",
    async livePolicies() {
      return policies;
    },
    async recordDecision(rec) {
      recorded.push(rec);
    },
  };
  const app = express();
  app.use(express.json());
  registerRbacRoutes(app, { resolveUser: () => ({ email: "owner@local" }), store });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (p, body) => {
    const r = await fetch(base + p, {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": "req-sdp-1" },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  try {
    const dirRes = await post("/api/rbac/dir-check", { principal: clerk, action: "update", path: path.join(dir, "route.txt") });
    assert.equal(dirRes.status, 200);
    assert.equal(dirRes.body.allowed, true);

    const toolRes = await post("/api/rbac/toolface", { principal: clerk, tool: TOOL });
    assert.equal(toolRes.status, 200);
    assert.equal(toolRes.body.call.allowed, true);
    assert.equal(toolRes.body.call.verdict, "allow");

    const deniedRes = await post("/api/rbac/toolface", { principal: outsider, tool: TOOL });
    assert.equal(deniedRes.status, 200);
    assert.equal(deniedRes.body.call.allowed, false);
    assert.equal(deniedRes.body.call.verdict, "default-deny");

    assert.equal(recorded.length, 3);
    for (const rec of recorded) {
      assert.deepEqual(Object.keys(rec).sort(), RECORD_KEYS, "dir-check/toolface 记录必须与 decisionRecord 同 schema");
      assert.ok(rec.principalId && rec.action && rec.resource && rec.verdict);
      assert.equal(typeof rec.reason, "string");
      assert.equal(rec.requestId, "req-sdp-1");
    }
    const dirRec = recorded.find((r) => r.channel === "dir-check");
    const toolAllow = recorded.find((r) => r.channel === "toolface" && r.principalId === clerk.id);
    const toolDeny = recorded.find((r) => r.channel === "toolface" && r.principalId === outsider.id);
    assert.ok(dirRec && toolAllow && toolDeny);
    assert.equal(dirRec.action, "update");
    assert.equal(dirRec.resource, fsResource(path.join(dir, "route.txt")));
    assert.equal(dirRec.verdict, "allow");
    assert.equal(toolAllow.resource, `tool:${TOOL}`);
    assert.equal(toolAllow.decision, true);
    assert.equal(toolDeny.decision, false);
    assert.equal(toolDeny.verdict, "default-deny");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});