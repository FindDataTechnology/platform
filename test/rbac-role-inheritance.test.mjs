// ── us-rbac-role-inheritance：岗位继承只减不增 ───────────────────────────────
// Run: node --test test/rbac-role-inheritance.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, validatePolicy } from "../lib/rbac-decision.js";
import {
  parseRolePrincipalId,
  resourceCovers,
  rolePrincipalId,
  validateRoleDeclaration,
  roleScopeReport,
} from "../lib/rbac-roles.js";
import { registerRbacRoutes } from "../facet/rbac-routes.js";

const team = { kind: "team", id: "legal" };
const agent = (roleId) => ({ kind: "agent", id: `bot-${roleId}`, teamId: "legal", roleId });

// A1 Given：团队授权含工具 A、目录 D，以及岗位甲声明要收窄到的工具 B、目录 E（均在团队授权内）。
const teamPolicies = [
  { id: "team-tool-a", principal: team, resource: "tool:team-a", actions: ["call"], effect: "allow", mode: "enforce" },
  { id: "team-dir-d", principal: team, resource: "fs:/team/d/*", actions: ["read", "update"], effect: "allow", mode: "enforce" },
  { id: "team-tool-b", principal: team, resource: "tool:team-b", actions: ["call"], effect: "allow", mode: "enforce" },
  { id: "team-dir-e", principal: team, resource: "fs:/team/e/*", actions: ["read", "update"], effect: "allow", mode: "enforce" },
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

  // 未声明时缺省继承团队授权：A / D 直接放行。
  assert.equal(evaluate({ principal: agent("jia"), action: "call", resource: "tool:team-a", policies: teamPolicies }).decision, true);
  assert.equal(evaluate({ principal: agent("jia"), action: "update", resource: "fs:/team/d/x.txt", policies: teamPolicies }).decision, true);

  // 岗位甲只声明了工具 B 与目录 E：团队授权里的 A / D 被收窄掉。
  const callA = evaluate({ principal: agent("jia"), action: "call", resource: "tool:team-a", policies: withDecl });
  assert.equal(callA.decision, false);
  assert.equal(callA.verdict, "deny");
  assert.match(callA.reason, /岗位声明收窄/);

  const writeD = evaluate({ principal: agent("jia"), action: "update", resource: "fs:/team/d/x.txt", policies: withDecl });
  assert.equal(writeD.decision, false);

  // 岗位自己声明的 B / E（在团队范围内）仍放行。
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

test("运行期兜底：岗位声明越出团队授权也拒，绝不放大团队权限", () => {
  const agentYi = agent("yi");
  const teamOnly = [
    ...teamPolicies,
    { id: "team-tool-c", principal: team, resource: "tool:team-c", actions: ["call"], effect: "allow", mode: "enforce" },
  ];
  // 绕过保存面存下的越界岗位声明（历史行 / 团队后续收窄）：团队没有 tool:team-z。
  const rogue = {
    id: "role-yi-z",
    principal: { kind: "role", id: rolePrincipalId("legal", "yi") },
    resource: "tool:team-z",
    actions: ["call"],
    effect: "allow",
    mode: "enforce",
  };
  const r = evaluate({ principal: agentYi, action: "call", resource: "tool:team-z", policies: [...teamOnly, rogue] });
  assert.equal(r.decision, false);
  assert.equal(r.verdict, "deny");
  assert.match(r.reason, /岗位声明越界/);
  assert.match(r.reason, /团队 legal 的授权未覆盖 call tool:team-z/);

  // 即使团队授权了 C，岗位声明只写 Z，也不能靠岗位声明拿到 C。
  const r2 = evaluate({ principal: agentYi, action: "call", resource: "tool:team-c", policies: [...teamOnly, rogue] });
  assert.equal(r2.decision, false);
  assert.match(r2.reason, /岗位声明收窄/);

  // 团队授权被撤销后，岗位声明不能独立放大：团队无授权 → 拒。
  const r3 = evaluate({ principal: agentYi, action: "call", resource: "tool:team-z", policies: [rogue] });
  assert.equal(r3.decision, false);
  assert.match(r3.reason, /岗位声明越界/);

  // 团队条件未满足时，岗位声明也不能越过团队条件放行。
  const conditionalTeam = [
    {
      id: "team-cond",
      principal: team,
      resource: "tool:team-b",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
      conditions: { field: "args.env", op: "eq", value: "prod" },
    },
  ];
  const roleB = {
    id: "role-yi-b",
    principal: { kind: "role", id: rolePrincipalId("legal", "yi") },
    resource: "tool:team-b",
    actions: ["call"],
    effect: "allow",
    mode: "enforce",
  };
  const denied = evaluate({
    principal: agentYi,
    action: "call",
    resource: "tool:team-b",
    policies: [...conditionalTeam, roleB],
    context: { args: { env: "staging" } },
  });
  assert.equal(denied.decision, false);
  assert.match(denied.reason, /岗位声明越界/);
  const allowed = evaluate({
    principal: agentYi,
    action: "call",
    resource: "tool:team-b",
    policies: [...conditionalTeam, roleB],
    context: { args: { env: "prod" } },
  });
  assert.equal(allowed.decision, true);

  // 岗位只写 deny 声明时仍走继承面，deny 仅收窄被点名的那条（不把整面清零）。
  const roleDenyOnly = {
    id: "role-yi-deny-a",
    principal: { kind: "role", id: rolePrincipalId("legal", "yi") },
    resource: "tool:team-a",
    actions: ["call"],
    effect: "deny",
    mode: "enforce",
  };
  assert.equal(evaluate({ principal: agentYi, action: "call", resource: "tool:team-a", policies: [...teamOnly, roleDenyOnly] }).decision, false);
  assert.equal(evaluate({ principal: agentYi, action: "call", resource: "tool:team-b", policies: [...teamOnly, roleDenyOnly] }).decision, true);
});

test("A2 岗位声明超出团队授权 → 保存被拒并点名超出条目，不静默截断", () => {
  const bad = {
    id: "role-yi-c",
    principal: { kind: "role", id: rolePrincipalId("legal", "yi") },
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

  // 动作维度也要落在团队授权里：团队只给了 read/update，岗位声明 read+delete → 点名 delete。
  const partial = validateRoleDeclaration({
    policies: teamPolicies,
    teamId: "legal",
    declaration: {
      id: "role-yi-d",
      principal: { kind: "role", id: "legal:yi" },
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
  const report = roleScopeReport({ policies: [...teamPolicies, bad], teamId: "legal", roleId: "yi" });
  assert.equal(report.outOfScope.length, 1);
  assert.equal(report.outOfScope[0].resource, "tool:team-z");

  // 跨团队前缀声明：校验团队与声明所属团队不一致 → 拒。
  const crossTeam = validateRoleDeclaration({ policies: teamPolicies, teamId: "legal", declaration: { ...good, principal: { kind: "role", id: "finance:yi" } } });
  assert.equal(crossTeam.ok, false);
  assert.match(crossTeam.violations[0].reason, /属于团队 finance/);
});

test("resourceCovers 子集语义：岗位声明不得比团队授权更宽", () => {
  assert.equal(resourceCovers("*", "tool:anything"), true);
  assert.equal(resourceCovers("tool:legal.*", "tool:legal.search"), true);
  assert.equal(resourceCovers("tool:legal.*", "tool:legal.*"), true);
  assert.equal(resourceCovers("fs:/team/*", "fs:/team/d/*"), true);
  assert.equal(resourceCovers("fs:/team/d/*", "fs:/team/d/x.txt"), true);
  assert.equal(resourceCovers("fs:/team/d/x.txt", "fs:/team/d/x.txt"), true);
  // 声明 `*` 不能被任意一条前缀授权误判成「在团队范围内」。
  assert.equal(resourceCovers("fs:/team/d/*", "*"), false);
  assert.equal(resourceCovers("tool:legal.*", "*"), false);
  assert.equal(resourceCovers("*", "*"), true);
  // 精确授权不能覆盖更宽的前缀声明。
  assert.equal(resourceCovers("fs:/team/d/x.txt", "fs:/team/d/x*"), false);
  assert.equal(resourceCovers("fs:/team/d/*", "fs:/team/*"), false);
  assert.equal(resourceCovers("", "fs:/team/d/*"), false);

  // 校验入口同样拒收 `*` 放大：团队只有前缀授权。
  const wildcard = validateRoleDeclaration({
    policies: [{ id: "g", principal: team, resource: "tool:legal.*", actions: ["call"], effect: "allow", mode: "enforce" }],
    teamId: "legal",
    declaration: {
      id: "r-all",
      principal: { kind: "role", id: "legal:yi" },
      resource: "*",
      actions: ["call"],
      effect: "allow",
    },
  });
  assert.equal(wildcard.ok, false);
  assert.equal(wildcard.violations[0].resource, "*");
});

// ── 保存面路由（POST /api/rbac/policies）：真走 registerRbacRoutes ────────────
function fakeRes() {
  return {
    code: 200,
    body: null,
    status(c) {
      this.code = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
}

function captureRoutes(initialPolicies = []) {
  const policies = initialPolicies.map((p) => ({ ...p }));
  const routes = new Map();
  const app = {
    get: (p, h) => routes.set(`GET ${p}`, h),
    post: (p, h) => routes.set(`POST ${p}`, h),
    delete: (p, h) => routes.set(`DELETE ${p}`, h),
  };
  const store = {
    livePolicies: async () => policies.filter((p) => !p.revokedAt),
    listPolicies: async () => policies,
    upsertPolicy: async (policy) => {
      const checked = validatePolicy(policy);
      assert.equal(checked.ok, true, `route 应只把通过 validatePolicy 的策略交给 store：${checked.errors}`);
      const saved = { ...policy, mode: policy.mode ?? "enforce" };
      const i = policies.findIndex((p) => p.id === saved.id);
      if (i >= 0) policies[i] = saved;
      else policies.push(saved);
      return saved;
    },
    revokePolicy: async (id) => {
      const p = policies.find((x) => x.id === id && !x.revokedAt);
      if (!p) return null;
      p.revokedAt = new Date().toISOString();
      return { ...p };
    },
  };
  registerRbacRoutes(app, { resolveUser: () => ({ email: "owner@local" }), store });
  const postPolicy = routes.get("POST /api/rbac/policies");
  const deletePolicy = routes.get("DELETE /api/rbac/policies/:id");
  const req = (body) => ({ body, user: { email: "owner@local" }, get: () => undefined, method: "POST" });
  return { policies, postPolicy, deletePolicy, req };
}

test("保存面 A2：越界岗位声明 400 点名条目且未落库；无团队约束的岗位声明直接拒", async () => {
  const { policies, postPolicy, req } = captureRoutes(teamPolicies);

  // 越界工具 + 越界动作逐条点名，不静默截断，也不落库。
  const bad = fakeRes();
  await postPolicy(
    req({
      id: "role-yi-z",
      principal: { kind: "role", id: "legal:yi" },
      resource: "tool:team-z",
      actions: ["call"],
      effect: "allow",
    }),
    bad,
  );
  assert.equal(bad.code, 400);
  assert.equal(bad.body.code, "ROLE_OUT_OF_TEAM_SCOPE");
  assert.match(bad.body.error, /超出团队 legal 的授权范围/);
  assert.match(bad.body.error, /call tool:team-z/);
  assert.deepEqual(
    bad.body.violations.map((v) => `${v.action} ${v.resource}`),
    ["call tool:team-z"],
  );
  assert.equal(policies.some((p) => p.id === "role-yi-z"), false, "被拒的声明不得写入 store");

  const partial = fakeRes();
  await postPolicy(
    req({
      id: "role-yi-d",
      principal: { kind: "role", id: "legal:yi" },
      resource: "fs:/team/d/*",
      actions: ["read", "delete"],
      effect: "allow",
    }),
    partial,
  );
  assert.equal(partial.code, 400);
  assert.deepEqual(partial.body.violations.map((v) => v.action), ["delete"]);

  // 裸岗位 id 且无 body.teamId：无法对拍团队授权 → 拒（不能借裸 id 跨团队匹配放大）。
  const bare = fakeRes();
  await postPolicy(req({ id: "role-bare", principal: { kind: "role", id: "yi" }, resource: "tool:team-a", actions: ["call"], effect: "allow" }), bare);
  assert.equal(bare.code, 400);
  assert.equal(bare.body.code, "ROLE_TEAM_REQUIRED");
  assert.equal(policies.some((p) => p.id === "role-bare"), false);

  // 前缀团队与 body.teamId 矛盾 → 拒。
  const mismatch = fakeRes();
  await postPolicy(
    req({ id: "role-mm", teamId: "finance", principal: { kind: "role", id: "legal:yi" }, resource: "tool:team-a", actions: ["call"], effect: "allow" }),
    mismatch,
  );
  assert.equal(mismatch.code, 400);
  assert.equal(mismatch.body.code, "ROLE_TEAM_MISMATCH");

  // 裸岗位 id + body.teamId → 归一化成 legal:yi 并校验通过 → 201。
  const normalized = fakeRes();
  await postPolicy(
    req({ id: "role-yi-a", teamId: "legal", principal: { kind: "role", id: "yi" }, resource: "tool:team-a", actions: ["call"], effect: "allow" }),
    normalized,
  );
  assert.equal(normalized.code, 201);
  assert.equal(normalized.body.policy.principal.id, "legal:yi");
  assert.equal(normalized.body.policy.principal.kind, "role");
  assert.equal(policies.some((p) => p.id === "role-yi-a"), true);
});

test("保存面 + 裁决联动 A1：团队授权 → 岗位声明收窄 → 删除声明恢复继承", async () => {
  const { policies, postPolicy, deletePolicy, req } = captureRoutes(teamPolicies);
  const agentJia = agent("jia");

  // 初始继承：团队授权的 A / D 放行。
  assert.equal(evaluate({ principal: agentJia, action: "call", resource: "tool:team-a", policies }).decision, true);

  // 岗位甲声明 B / E（都在团队授权内）→ 保存成功。
  for (const body of [
    { id: "role-jia-b", principal: { kind: "role", id: "legal:jia" }, resource: "tool:team-b", actions: ["call"], effect: "allow" },
    { id: "role-jia-e", principal: { kind: "role", id: "legal:jia" }, resource: "fs:/team/e/*", actions: ["read", "update"], effect: "allow" },
  ]) {
    const res = fakeRes();
    await postPolicy(req(body), res);
    assert.equal(res.code, 201, `${body.id} 应保存成功：${JSON.stringify(res.body)}`);
  }

  // 收窄生效：A / D 拒，B / E 放行。
  const callA = evaluate({ principal: agentJia, action: "call", resource: "tool:team-a", policies });
  assert.equal(callA.decision, false);
  assert.match(callA.reason, /岗位声明收窄/);
  assert.equal(evaluate({ principal: agentJia, action: "update", resource: "fs:/team/d/x.txt", policies }).decision, false);
  assert.equal(evaluate({ principal: agentJia, action: "call", resource: "tool:team-b", policies }).decision, true);
  assert.equal(evaluate({ principal: agentJia, action: "update", resource: "fs:/team/e/y.txt", policies }).decision, true);

  // 删除岗位甲的声明 → 同一操作恢复团队继承放行。
  for (const id of ["role-jia-b", "role-jia-e"]) {
    const res = fakeRes();
    await deletePolicy({ params: { id }, user: { email: "owner@local" } }, res);
    assert.equal(res.code, 200);
  }
  assert.equal(evaluate({ principal: agentJia, action: "call", resource: "tool:team-a", policies }).decision, true);
  assert.equal(evaluate({ principal: agentJia, action: "update", resource: "fs:/team/d/x.txt", policies }).decision, true);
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

test("岗位声明主标识解析：团队前缀 / 裸 id", () => {
  assert.deepEqual(parseRolePrincipalId("legal:jia"), { teamId: "legal", roleId: "jia" });
  assert.deepEqual(parseRolePrincipalId("jia"), { teamId: null, roleId: "jia" });
  assert.deepEqual(parseRolePrincipalId(""), { teamId: null, roleId: null });
});
