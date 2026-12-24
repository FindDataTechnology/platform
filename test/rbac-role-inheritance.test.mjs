// ── us-rbac-role-inheritance：岗位继承只减不增 ───────────────────────────────
// Run: node --test test/rbac-role-inheritance.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate } from "../lib/rbac-decision.js";
import { rolePrincipalId, validateRoleDeclaration, roleScopeReport } from "../lib/rbac-roles.js";

const team = { kind: "team", id: "legal" };
const agent = (roleId) => ({ kind: "agent", id: `bot-${roleId}`, teamId: "legal", roleId });

const teamPolicies = [
  { id: "team-tool-a", principal: team, resource: "tool:team-a", actions: ["call"], effect: "allow", mode: "enforce" },
  { id: "team-dir-d", principal: team, resource: "fs:/team/d/*", actions: ["read", "update"], effect: "allow", mode: "enforce" },
  { id: "team-tool-c", principal: team, resource: "tool:team-c", actions: ["call"], effect: "allow", mode: "enforce" },
];

test("A1 岗位声明收窄继承面；删除声明后恢复团队继承（负例对照）", () => {
  const roleDecl = {
    id: "role-jia-b",
    principal: { kind: "role", id: rolePrincipalId("legal", "jia") },
    resource: "tool:team-b",
    actions: ["call"],
    effect: "allow",
    mode: "enforce",
  };
  const roleDeclDir = {
    id: "role-jia-e",
    principal: { kind: "role", id: rolePrincipalId("legal", "jia") },
    resource: "fs:/team/e/*",
    actions: ["read", "update"],
    effect: "allow",
    mode: "enforce",
  };
  const withDecl = [...teamPolicies, roleDecl, roleDeclDir];

  // 岗位甲只声明了工具 B 与目录 E：团队授权里的 A / D 被收窄掉。
  const callA = evaluate({ principal: agent("jia"), action: "call", resource: "tool:team-a", policies: withDecl });
  assert.equal(callA.decision, false);
  assert.equal(callA.verdict, "deny");
  assert.match(callA.reason, /岗位声明收窄/);

  const writeD = evaluate({ principal: agent("jia"), action: "update", resource: "fs:/team/d/x.txt", policies: withDecl });
  assert.equal(writeD.decision, false);

  // 岗位自己声明的 B / E 仍放行。
  const callB = evaluate({ principal: agent("jia"), action: "call", resource: "tool:team-b", policies: withDecl });
  assert.equal(callB.decision, true);
  const writeE = evaluate({ principal: agent("jia"), action: "update", resource: "fs:/team/e/y.txt", policies: withDecl });
  assert.equal(writeE.decision, true);

  // 删除岗位声明后，同一操作回到团队继承 → 放行。
  const callAAfter = evaluate({ principal: agent("jia"), action: "call", resource: "tool:team-a", policies: teamPolicies });
  assert.equal(callAAfter.decision, true);
  assert.equal(callAAfter.verdict, "allow");
  const writeDAfter = evaluate({ principal: agent("jia"), action: "update", resource: "fs:/team/d/x.txt", policies: teamPolicies });
  assert.equal(writeDAfter.decision, true);
});

test("A2 岗位声明超出团队授权 → 保存被拒并点名超出条目，不静默截断", () => {
  const bad = {
    id: "role-yi-c",
    principal: { kind: "role", id: "yi" },
    resource: "tool:team-z", // 团队没有这个工具面
    actions: ["call"],
    effect: "allow",
    mode: "enforce",
  };
  const res = validateRoleDeclaration({ policies: teamPolicies, teamId: "legal", declaration: bad });
  assert.equal(res.ok, false);
  assert.equal(res.violations.length, 1);
  assert.equal(res.violations[0].action, "call");
  assert.equal(res.violations[0].resource, "tool:team-z");
  assert.match(res.violations[0].reason, /超出团队 legal 的授权范围/);

  // 收窄到团队授权之内的声明通过。
  const good = { ...bad, id: "role-yi-a", resource: "tool:team-a" };
  assert.equal(validateRoleDeclaration({ policies: teamPolicies, teamId: "legal", declaration: good }).ok, true);

  // 动作维度也要落在团队授权里：团队只给了 read，岗位声明 read+update → 点名 update。
  const partial = validateRoleDeclaration({
    policies: teamPolicies,
    teamId: "legal",
    declaration: {
      id: "role-yi-d",
      principal: { kind: "role", id: "yi" },
      resource: "fs:/team/d/*",
      actions: ["read", "delete"],
      effect: "allow",
    },
  });
  assert.equal(partial.ok, false);
  assert.deepEqual(
    partial.violations.map((v) => v.action),
    ["delete"],
  );

  // 读面报告口径一致。
  const report = roleScopeReport({ policies: [...teamPolicies, { ...bad, principal: { kind: "role", id: "legal:yi" } }], teamId: "legal", roleId: "yi" });
  assert.equal(report.outOfScope.length, 1);
  assert.equal(report.outOfScope[0].resource, "tool:team-z");
});

test("岗位策略不会覆盖其他团队的同名岗位", () => {
  const otherTeamAgent = { kind: "agent", id: "bot-jia", teamId: "finance", roleId: "jia" };
  const withDecl = [
    ...teamPolicies,
    { id: "role-jia-b", principal: { kind: "role", id: "legal:jia" }, resource: "tool:team-b", actions: ["call"], effect: "allow", mode: "enforce" },
  ];
  // finance 团队的 jia：不匹配 legal:jia 的岗位声明，走 finance 自己的团队策略（这里没有）。
  const r = evaluate({ principal: otherTeamAgent, action: "call", resource: "tool:team-a", policies: withDecl });
  assert.equal(r.verdict, "default-allow");
});