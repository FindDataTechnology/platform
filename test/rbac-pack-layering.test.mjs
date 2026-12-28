// ── us-rbac-pack-layering：packs 与既有授权层取交集 ─────────────────────────
// Run: node --test test/rbac-pack-layering.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  declaredToolFaceInputs,
  effectiveToolFace,
  evaluateToolCall,
  intersectPatternSets,
  normalizeToolPatterns,
  requiredGroupsGate,
} from "../lib/rbac-toolface.js";
import { registerRbacRoutes } from "../facet/rbac-routes.js";

const teamLegal = { kind: "team", id: "legal" };
const agent = { kind: "agent", id: "legal-bot", teamId: "legal", roleId: "clerk", groups: ["staff"] };

const teamPolicies = [
  { id: "team-tools", principal: teamLegal, resource: "tool:legal.*", actions: ["call"], effect: "allow", mode: "enforce" },
  { id: "team-tools-other", principal: teamLegal, resource: "tool:hr.directory", actions: ["call"], effect: "allow", mode: "enforce" },
];

test("A1 岗位声明了 legal 工具面，但安装账号不属于 legal 组 → 装包组门仍拦", () => {
  const rolePolicies = [
    { id: "role-legal-tools", principal: { kind: "role", id: "legal:clerk" }, resource: "tool:legal.*", actions: ["call"], effect: "allow", mode: "enforce" },
  ];
  const policies = [...teamPolicies, ...rolePolicies];
  const pack = { requiredGroups: ["legal"], allowTools: ["legal.search", "legal.draft"] };

  // 账号组只有 staff（不在 legal 组）→ 装包组门拦下，新授权层不替代组门。
  const before = evaluateToolCall({ principal: agent, accountGroups: ["staff"], tool: "legal.search", policies, pack });
  assert.equal(before.allowed, false);
  assert.equal(before.stage, "install-group");
  assert.match(before.reason, /装包组门/);
  assert.deepEqual(before.missingGroups, ["legal"]);

  // 账号加入 legal 组后，同一调用放行（负例对照）。
  const after = evaluateToolCall({ principal: agent, accountGroups: ["staff", "legal"], tool: "legal.search", policies, pack });
  assert.equal(after.allowed, true);
  assert.equal(after.stage, null);
});

test("A2 生效工具面 = 既有声明 ∩ 团队授权 ∩ pack allowTools（只收窄不放大）", () => {
  const personaTools = ["legal.search", "legal.draft", "hr.directory"]; // persona 声明了三样
  const packAllowTools = ["legal.search", "legal.draft", "legal.export"]; // pack 允许三样
  const rolePolicies = [
    // 岗位只声明了 legal.search 与 hr.directory（hr 不在 pack 允许面内）
    { id: "role-tools", principal: { kind: "role", id: "legal:clerk" }, resource: "tool:legal.search", actions: ["call"], effect: "allow", mode: "enforce" },
    { id: "role-tools-hr", principal: { kind: "role", id: "legal:clerk" }, resource: "tool:hr.directory", actions: ["call"], effect: "allow", mode: "enforce" },
  ];
  const policies = [...teamPolicies, ...rolePolicies];

  const face = effectiveToolFace({ packAllowTools, personaTools, policies, principal: agent });
  // 交集只有 legal.search：draft 被岗位声明收窄掉，export 不在 persona，hr 不在 pack。
  assert.deepEqual(face.tools, ["legal.search"]);
  assert.equal(face.restricted, true);
  // 各层原样可见，便于读面解释「为什么只有这个」。
  const layers = Object.fromEntries(face.layers.map((l) => [l.name, l.patterns]));
  assert.deepEqual(layers["pack.allowTools"], packAllowTools);
  assert.deepEqual(layers["persona.tools"], personaTools);
  assert.deepEqual(layers.policies.sort(), ["hr.directory", "legal.search"].sort());

  // 各层交集确实只窄于每一层：逐层喂进去 ∩ 出来的包含于每一层。
  const pair = intersectPatternSets(["legal.*", "hr.directory"], ["legal.search", "legal.draft"]);
  assert.deepEqual(pair.sort(), ["legal.draft", "legal.search"]);

  // 交集为空 → 诚实返回 []（不是「不限制」null）。
  const empty = effectiveToolFace({ packAllowTools: ["finance.*"], personaTools: ["legal.search"], policies, principal: agent });
  assert.deepEqual(empty.tools, []);
  assert.equal(empty.restricted, true);
});

test("组门与空声明：未声明 requiredGroups 不拦；声明了空允许面就是全拒", () => {
  assert.equal(requiredGroupsGate(["staff"], []).ok, true);
  assert.equal(requiredGroupsGate([], ["legal"]).ok, false);

  const face = effectiveToolFace({ packAllowTools: [], personaTools: ["legal.search"], principal: agent });
  assert.deepEqual(face.tools, []);
  const call = evaluateToolCall({ principal: agent, accountGroups: ["legal"], tool: "legal.search", policies: [], pack: { allowTools: [] } });
  assert.equal(call.allowed, false);
  assert.equal(call.stage, "tool-face");
});

test("manifest 形状的声明与扁平数组同一把尺：不把对象形状当成未声明而放宽", () => {
  assert.equal(normalizeToolPatterns(null), null);
  assert.equal(normalizeToolPatterns(undefined), null);
  assert.deepEqual(normalizeToolPatterns([" legal.search ", "legal.search"]), ["legal.search"]);
  assert.deepEqual(normalizeToolPatterns({ "legal-mcp": ["search", "draft"] }), ["legal-mcp.search", "legal-mcp.draft"]);
  assert.deepEqual(normalizeToolPatterns({ "legal-mcp": "*", "hr-mcp": true }), ["legal-mcp.*", "hr-mcp.*"]);
  assert.deepEqual(normalizeToolPatterns({ "legal-mcp": [] }), []);
  assert.deepEqual(normalizeToolPatterns([]), []);

  const rolePolicies = [
    { id: "team-legal-mcp", principal: teamLegal, resource: "tool:legal-mcp.*", actions: ["call"], effect: "allow", mode: "enforce" },
    { id: "role-legal", principal: { kind: "role", id: "legal:clerk" }, resource: "tool:legal-mcp.*", actions: ["call"], effect: "allow", mode: "enforce" },
  ];
  const face = effectiveToolFace({
    packAllowTools: ["legal-mcp.search", "legal-mcp.draft"],
    personaTools: { "legal-mcp": ["search"] },
    policies: rolePolicies,
    principal: agent,
  });
  assert.deepEqual(face.tools, ["legal-mcp.search"]);
  const layers = Object.fromEntries(face.layers.map((l) => [l.name, l.patterns]));
  assert.deepEqual(layers["persona.tools"], ["legal-mcp.search"]);

  const denied = evaluateToolCall({
    principal: agent,
    accountGroups: ["staff", "legal"],
    tool: "legal-mcp.draft",
    policies: rolePolicies,
    pack: { allowTools: ["legal-mcp.search", "legal-mcp.draft"] },
    persona: { tools: { "legal-mcp": ["search"] } },
  });
  assert.equal(denied.allowed, false);
  assert.equal(denied.stage, "tool-face");
});

test("declaredToolFaceInputs：已安装 manifest 的 pack/persona 两层由同一把尺推导", () => {
  const manifest = {
    mcpServers: [
      { registryName: "legal-mcp", allowTools: ["search", "draft", "export"] },
      { registryName: "hr-mcp" },
    ],
    toolkits: [{ id: "tk-legal", mcpServers: [{ registryName: "legal-mcp", allowTools: ["search"] }] }],
    agents: [
      {
        id: "clerk",
        resources: { mcpServers: ["legal-mcp"], mcpTools: { "legal-mcp": ["search", "draft"] } },
      },
      { id: "plain", resources: { skills: ["judgment"] } },
      { id: "empty", resources: { mcpServers: [] } },
      { id: "tk", resources: { toolkits: ["tk-legal"] } },
    ],
  };

  assert.deepEqual(declaredToolFaceInputs(manifest, null), {
    packAllowTools: ["legal-mcp.search", "legal-mcp.draft", "legal-mcp.export", "hr-mcp.*"],
    personaTools: null,
  });
  assert.deepEqual(declaredToolFaceInputs(manifest, manifest.agents[0]), {
    packAllowTools: ["legal-mcp.search", "legal-mcp.draft", "legal-mcp.export", "hr-mcp.*"],
    personaTools: ["legal-mcp.search", "legal-mcp.draft"],
  });
  // 只声明 skills（未声明 MCP 维度）→ persona 层未声明（null），不误收窄。
  assert.equal(declaredToolFaceInputs(manifest, manifest.agents[1]).personaTools, null);
  // 声明了空保留集 → 真实收窄 []，不是「未声明」。
  assert.deepEqual(declaredToolFaceInputs(manifest, manifest.agents[2]).personaTools, []);
  // toolkit 绑定也走 effectiveMcpSurface 同一把尺。
  assert.deepEqual(declaredToolFaceInputs(manifest, manifest.agents[3]).personaTools, ["legal-mcp.search"]);

  const noMcp = declaredToolFaceInputs({ agents: [] }, null);
  assert.deepEqual(noMcp, { packAllowTools: null, personaTools: null });
});

test("POST /api/rbac/toolface：带 packId 从已安装 manifest 推导；未装/未知岗位 404，未注入 503", async () => {
  const manifest = {
    mcpServers: [{ registryName: "legal-mcp", allowTools: ["search", "draft", "export"] }],
    agents: [
      {
        id: "clerk",
        resources: { mcpServers: ["legal-mcp"], mcpTools: { "legal-mcp": ["search", "draft"] } },
      },
    ],
  };
  const installed = { packId: "pack-legal", version: 3, manifest };
  const policies = [
    { id: "team-legal", principal: teamLegal, resource: "tool:legal-mcp.*", actions: ["call"], effect: "allow", mode: "enforce" },
    { id: "role-clerk", principal: { kind: "role", id: "legal:clerk" }, resource: "tool:legal-mcp.search", actions: ["call"], effect: "allow", mode: "enforce" },
    { id: "role-clerk-draft", principal: { kind: "role", id: "legal:clerk" }, resource: "tool:legal-mcp.draft", actions: ["call"], effect: "allow", mode: "enforce" },
  ];
  const store = { livePolicies: async () => policies };
  const app = express();
  app.use(express.json());
  registerRbacRoutes(app, {
    resolveUser: () => ({ email: "owner@local" }),
    store,
    getInstalledPack: (packId) => (packId === "pack-legal" ? installed : null),
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/rbac/toolface`;
  const post = async (body) => {
    const r = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  try {
    const principal = { kind: "agent", id: "legal-bot", teamId: "legal", roleId: "clerk" };
    const ok = await post({ principal, packId: "pack-legal", agentId: "clerk", tool: "legal-mcp.search" });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.installed, { packId: "pack-legal", version: 3, agentId: "clerk" });
    assert.deepEqual(ok.body.face.tools, ["legal-mcp.search", "legal-mcp.draft"]);
    assert.equal(ok.body.call.allowed, true);
    const out = await post({ principal, packId: "pack-legal", agentId: "clerk", tool: "legal-mcp.export" });
    assert.equal(out.body.call.allowed, false);
    assert.equal(out.body.call.stage, "tool-face");

    const missingPack = await post({ principal, packId: "nope", tool: "legal-mcp.search" });
    assert.equal(missingPack.status, 404);
    assert.equal(missingPack.body.code, "PACK_NOT_INSTALLED");
    const missingAgent = await post({ principal, packId: "pack-legal", agentId: "nope", tool: "legal-mcp.search" });
    assert.equal(missingAgent.status, 404);
    assert.equal(missingAgent.body.code, "AGENT_NOT_FOUND");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // 部署未注入已安装读面 → 503，不静默当成「未声明」放宽。
  const app503 = express();
  app503.use(express.json());
  registerRbacRoutes(app503, { resolveUser: () => ({ email: "owner@local" }), store });
  const server503 = app503.listen(0, "127.0.0.1");
  await new Promise((resolve) => server503.once("listening", resolve));
  try {
    const r = await fetch(`http://127.0.0.1:${server503.address().port}/api/rbac/toolface`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ packId: "pack-legal", tool: "legal-mcp.search" }),
    });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, "PACK_STORE_UNAVAILABLE");
  } finally {
    await new Promise((resolve) => server503.close(resolve));
  }
});