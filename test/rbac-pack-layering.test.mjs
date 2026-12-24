// ── us-rbac-pack-layering：packs 与既有授权层取交集 ─────────────────────────
// Run: node --test test/rbac-pack-layering.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { effectiveToolFace, evaluateToolCall, intersectPatternSets, requiredGroupsGate } from "../lib/rbac-toolface.js";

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