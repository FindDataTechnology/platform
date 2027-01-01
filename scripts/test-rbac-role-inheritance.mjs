#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; needs local PostgreSQL (FACET_PG_URI or TIDE_PG_*)
// us-rbac-role-inheritance 故事场景判据（团队授权由岗位继承，岗位只许收窄）。
//
// 真跑：真 PostgreSQL（独立临时 schema，跑完 DROP）+ 真 Express loopback HTTP
// （createRbacStore + registerRbacRoutes，与线上同一套注册）。
//   A1  团队授权含工具 A / 目录 D（并含岗位甲的 B / E）→ 岗位甲只声明 B / E 保存成功
//       → 调 A / 写 D 被拒（岗位声明收窄继承面），B / E 放行
//       → 删除岗位甲的声明后同一操作放行（继承恢复的负例对照）。
//   A2  岗位乙声明团队授权之外的工具 C 或动作 → 保存 400 点名越界条目且不落库
//       （不静默截断）；裸岗位 id 无团队约束拒收；绕过保存面写入的越界行在运行期仍被拒
//       （团队当前授权未覆盖 → 岗位声明越界，绝不放大团队权限）。
//
// 用法：node scripts/test-rbac-role-inheritance.mjs --story us-rbac-role-inheritance --scenario A1|A2
//       node scripts/test-rbac-role-inheritance.mjs --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import { randomUUID } from "node:crypto";

const STORY = "us-rbac-role-inheritance";
const SCENARIOS = ["A1", "A2"];

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const ALL = process.argv.includes("--all");
const STORY_ARG = argValue("--story");
const SCENARIO_ARG = argValue("--scenario");

if (!ALL) {
  if (STORY_ARG !== STORY || !SCENARIOS.includes(SCENARIO_ARG)) {
    console.error(`usage: node scripts/test-rbac-role-inheritance.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`);
    process.exit(2);
  }
} else if (STORY_ARG && STORY_ARG !== STORY) {
  console.error(`unknown story: ${STORY_ARG}`);
  process.exit(2);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function assertDeep(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label}：期望 ${b}，实得 ${a}`);
}

/** 解析真 PG 连接（与 facet/index.js 的 PG 车道同口径：FACET_PG_URI → TIDE_PG_* 离散变量）。 */
function resolvePgUrl() {
  const env = process.env;
  if (env.FACET_PG_URI) return env.FACET_PG_URI;
  if (env.FACET_PG_URL) return env.FACET_PG_URL;
  if (env.PLATFORM_PG_URI) return env.PLATFORM_PG_URI;
  if (env.RBAC_ROLE_INHERITANCE_PG_URI) return env.RBAC_ROLE_INHERITANCE_PG_URI;
  const host = env.TIDE_PG_HOST || env.FACET_PG_HOST || env.PG_HOST;
  const database = env.TIDE_PG_DATABASE || env.FACET_PG_DATABASE || env.PG_DATABASE;
  if (!host || !database) return null;
  const port = env.TIDE_PG_PORT || env.FACET_PG_PORT || env.PG_PORT || "5432";
  const user = env.TIDE_PG_USER || env.FACET_PG_USER || env.PG_USER || "";
  const pass = env.TIDE_PG_PASSWORD || env.FACET_PG_PASSWORD || env.PG_PASSWORD || "";
  const auth = user ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ""}@` : "";
  return `postgresql://${auth}${host}:${port}/${database}`;
}

const PG_URL = resolvePgUrl();
if (!PG_URL) {
  console.error("BLOCKED(needs-environment): 未配置 FACET_PG_URI / TIDE_PG_*：A1/A2 需要真 PostgreSQL（临时 schema）");
  process.exit(2);
}

const express = (await import("express")).default;
const pg = (await import("pg")).default;
const { createRbacStore, registerRbacRoutes } = await import("../facet/rbac-routes.js");

const TEAM = { kind: "team", id: "legal" };
const agentJia = { kind: "agent", id: "bot-jia", teamId: "legal", roleId: "jia" };
const agentYi = { kind: "agent", id: "bot-yi", teamId: "legal", roleId: "yi" };

function teamSeeds(suffix) {
  return [
    { id: `team-tool-a-${suffix}`, principal: TEAM, resource: "tool:team-a", actions: ["call"], effect: "allow", mode: "enforce" },
    { id: `team-dir-d-${suffix}`, principal: TEAM, resource: "fs:/team/d/*", actions: ["read", "update"], effect: "allow", mode: "enforce" },
    { id: `team-tool-b-${suffix}`, principal: TEAM, resource: "tool:team-b", actions: ["call"], effect: "allow", mode: "enforce" },
    { id: `team-dir-e-${suffix}`, principal: TEAM, resource: "fs:/team/e/*", actions: ["read", "update"], effect: "allow", mode: "enforce" },
  ];
}

async function withRbacStack(fn) {
  const schema = `rbac_role_inheritance_${process.pid}_${randomUUID().slice(0, 8)}`;
  const client = new pg.Client({ connectionString: PG_URL });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}`);
  await client.query(`SET search_path TO ${schema}`);

  const store = createRbacStore({ query: (sql, params) => client.query(sql, params), defaultEffect: "deny" });
  const human = { email: "owner@local" };
  const app = express();
  app.use(express.json());
  registerRbacRoutes(app, { resolveUser: () => human, store });

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, { headers = {}, body } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h["content-type"] = "application/json";
    const r = await fetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text.slice(0, 300) };
    }
    return { status: r.status, body: json, text };
  };

  try {
    return await fn({ call, store, client, schema });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await client.end().catch(() => {});
  }
}

async function seedTeam(call, suffix) {
  for (const p of teamSeeds(suffix)) {
    const res = await call("POST", "/api/rbac/policies", { body: p });
    assert(res.status === 201, `团队授权写入失败 ${p.id} status=${res.status} ${res.text.slice(0, 200)}`);
  }
}

async function authorize(call, principal, action, resource) {
  const res = await call("POST", "/api/rbac/authorize", { body: { principal, action, resource } });
  assert(res.status === 200, `authorize 失败 status=${res.status} ${res.text.slice(0, 200)}`);
  return res.body;
}

// ── A1：岗位声明收窄继承面；删除声明后恢复团队继承（负例对照）───────────────
async function scenarioA1() {
  return withRbacStack(async ({ call }) => {
    const suffix = randomUUID().slice(0, 6);
    await seedTeam(call, suffix);

    // 0) 缺省继承：岗位甲还没写任何声明 → 团队授权的 A / D 直接放行。
    const inheritedA = await authorize(call, agentJia, "call", "tool:team-a");
    assert(inheritedA.decision === true && inheritedA.verdict === "allow", `缺省继承 A 应放行：${JSON.stringify(inheritedA)}`);
    const inheritedD = await authorize(call, agentJia, "update", "fs:/team/d/x.txt");
    assert(inheritedD.decision === true && inheritedD.verdict === "allow", `缺省继承 D 应放行：${JSON.stringify(inheritedD)}`);

    // 1) 岗位甲只声明工具 B、目录 E（均在团队授权范围内）→ 保存成功。
    const roleB = {
      id: `role-jia-b-${suffix}`,
      principal: { kind: "role", id: "legal:jia" },
      resource: "tool:team-b",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
    };
    const roleE = {
      id: `role-jia-e-${suffix}`,
      principal: { kind: "role", id: "legal:jia" },
      resource: "fs:/team/e/*",
      actions: ["read", "update"],
      effect: "allow",
      mode: "enforce",
    };
    for (const p of [roleB, roleE]) {
      const created = await call("POST", "/api/rbac/policies", { body: p });
      assert(created.status === 201, `岗位甲声明应保存成功 ${p.id} status=${created.status} ${created.text.slice(0, 200)}`);
      assertDeep(created.body.policy.principal, { kind: "role", id: "legal:jia" }, `${p.id} principal`);
    }

    // 2) 收窄生效：调 A / 写 D 被拒（岗位声明未覆盖），B / E 仍放行。
    const deniedA = await authorize(call, agentJia, "call", "tool:team-a");
    assert(deniedA.decision === false, `岗位声明收窄后调 A 应被拒：${JSON.stringify(deniedA)}`);
    assert(deniedA.verdict === "deny", `调 A verdict=${deniedA.verdict}`);
    assert(/岗位声明收窄/.test(deniedA.reason ?? ""), `调 A 拒绝理由应点名岗位声明收窄：${deniedA.reason}`);
    const deniedD = await authorize(call, agentJia, "update", "fs:/team/d/x.txt");
    assert(deniedD.decision === false && deniedD.verdict === "deny", `岗位声明收窄后写 D 应被拒：${JSON.stringify(deniedD)}`);
    assert(/岗位声明收窄/.test(deniedD.reason ?? ""), `写 D 拒绝理由应点名岗位声明收窄：${deniedD.reason}`);

    const allowedB = await authorize(call, agentJia, "call", "tool:team-b");
    assert(allowedB.decision === true && allowedB.verdict === "allow", `岗位声明的 B 应放行：${JSON.stringify(allowedB)}`);
    const allowedE = await authorize(call, agentJia, "update", "fs:/team/e/y.txt");
    assert(allowedE.decision === true && allowedE.verdict === "allow", `岗位声明的 E 应放行：${JSON.stringify(allowedE)}`);

    // 目录面走同一条裁决（/api/rbac/dir-check）：写 D 拒、写 E 放行。
    const dirDenied = await call("POST", "/api/rbac/dir-check", {
      body: { principal: agentJia, action: "update", path: "/team/d/x.txt" },
    });
    assert(dirDenied.status === 200 && dirDenied.body.allowed === false, `目录面写 D 应被拒：${dirDenied.status} ${dirDenied.text.slice(0, 200)}`);
    const dirAllowed = await call("POST", "/api/rbac/dir-check", {
      body: { principal: agentJia, action: "update", path: "/team/e/y.txt" },
    });
    assert(dirAllowed.status === 200 && dirAllowed.body.allowed === true, `目录面写 E 应放行：${dirAllowed.status} ${dirAllowed.text.slice(0, 200)}`);

    // 拒绝 / 放行都进了统一决策记录，且可按主体查到。
    const decisions = await call("GET", `/api/rbac/decisions?principal=${encodeURIComponent("agent:bot-jia")}&limit=50`);
    assert(decisions.status === 200 && decisions.body.ok === true, `决策读面 status=${decisions.status}`);
    assert(decisions.body.count >= 6, `决策记录应有 >=6 条，实得 ${decisions.body.count}`);
    const denyRows = decisions.body.decisions.filter((d) => d.decision === false && d.enforced === true);
    assert(denyRows.length >= 2, `应留 >=2 条 enforced deny 记录，实得 ${denyRows.length}`);
    assert(denyRows.every((d) => d.resource === "tool:team-a" || d.resource === "fs:/team/d/x.txt"), "deny 记录资源串味");

    // 3) 删除岗位甲的声明 → 同一操作回到团队继承，放行（负例对照）。
    for (const id of [roleB.id, roleE.id]) {
      const revoked = await call("DELETE", `/api/rbac/policies/${encodeURIComponent(id)}`);
      assert(revoked.status === 200, `删除岗位声明失败 ${id} status=${revoked.status} ${revoked.text.slice(0, 200)}`);
      assert(typeof revoked.body.policy?.revokedAt === "string" && revoked.body.policy.revokedAt.length > 0, `${id} 缺 revokedAt`);
    }
    const restoredA = await authorize(call, agentJia, "call", "tool:team-a");
    assert(restoredA.decision === true && restoredA.verdict === "allow", `删除声明后调 A 应恢复放行：${JSON.stringify(restoredA)}`);
    const restoredD = await authorize(call, agentJia, "update", "fs:/team/d/x.txt");
    assert(restoredD.decision === true && restoredD.verdict === "allow", `删除声明后写 D 应恢复放行：${JSON.stringify(restoredD)}`);
    const dirRestored = await call("POST", "/api/rbac/dir-check", {
      body: { principal: agentJia, action: "update", path: "/team/d/x.txt" },
    });
    assert(dirRestored.status === 200 && dirRestored.body.allowed === true, `删除声明后目录面写 D 应恢复放行：${dirRestored.status} ${dirRestored.text.slice(0, 200)}`);

    const report = await call("GET", `/api/rbac/role-scope?teamId=legal&roleId=jia`);
    assert(report.status === 200 && report.body.ok === true, `role-scope 失败 status=${report.status}`);
    assertDeep(report.body.declarations, [], "删除后 role-scope declarations 应为空");
    assertDeep(report.body.outOfScope, [], "删除后 role-scope outOfScope 应为空");

    return `团队继承允许 → 岗位声明 B/E 收窄（A/D 拒）→ 删除声明恢复（A/D 放行）`;
  });
}

// ── A2：岗位声明超出团队授权 → 保存被拒并点名条目，不静默截断 ──────────────
async function scenarioA2() {
  return withRbacStack(async ({ call, store }) => {
    const suffix = randomUUID().slice(0, 6);
    await seedTeam(call, suffix);

    // 1) 岗位乙声明团队授权之外的工具 C → 400 点名 call tool:team-z，不落库。
    const badId = `role-yi-z-${suffix}`;
    const bad = await call("POST", "/api/rbac/policies", {
      body: {
        id: badId,
        principal: { kind: "role", id: "legal:yi" },
        resource: "tool:team-z",
        actions: ["call"],
        effect: "allow",
        mode: "enforce",
      },
    });
    assert(bad.status === 400, `越界岗位声明应 400，实得 ${bad.status} ${bad.text.slice(0, 200)}`);
    assert(bad.body.code === "ROLE_OUT_OF_TEAM_SCOPE", `code=${bad.body.code}`);
    assert(/超出团队 legal 的授权范围/.test(bad.body.error ?? ""), `error 未点名团队范围：${bad.body.error}`);
    assert(/call tool:team-z/.test(bad.body.error ?? ""), `error 未点名越界条目：${bad.body.error}`);
    assertDeep(
      bad.body.violations.map((v) => ({ action: v.action, resource: v.resource })),
      [{ action: "call", resource: "tool:team-z" }],
      "violations 越界条目",
    );
    const list1 = await call("GET", "/api/rbac/policies?includeRevoked=1");
    assert(list1.status === 200 && Array.isArray(list1.body.policies), `策略读面失败 status=${list1.status}`);
    assert(list1.body.policies.every((p) => p.id !== badId), "被拒的越界声明不得落库（既不是保存也不是静默截断）");

    // 2) 动作维度越界：资源在界内，团队只给 read/update，岗位声明 read+delete → 点名 delete。
    const partial = await call("POST", "/api/rbac/policies", {
      body: {
        id: `role-yi-d-${suffix}`,
        principal: { kind: "role", id: "legal:yi" },
        resource: "fs:/team/d/*",
        actions: ["read", "delete"],
        effect: "allow",
        mode: "enforce",
      },
    });
    assert(partial.status === 400 && partial.body.code === "ROLE_OUT_OF_TEAM_SCOPE", `动作越界应 400：${partial.status} ${partial.text.slice(0, 200)}`);
    assertDeep(partial.body.violations.map((v) => v.action), ["delete"], "只点名越界的 delete 动作");
    assert(/delete fs:\/team\/d\/\*/.test(partial.body.error ?? ""), `error 未点名 delete 条目：${partial.body.error}`);

    // 3) 通配资源放大：团队只有前缀授权，岗位声明 `*` 不能通过保存面。
    const wildcard = await call("POST", "/api/rbac/policies", {
      body: {
        id: `role-yi-all-${suffix}`,
        principal: { kind: "role", id: "legal:yi" },
        resource: "*",
        actions: ["call"],
        effect: "allow",
        mode: "enforce",
      },
    });
    assert(wildcard.status === 400 && wildcard.body.code === "ROLE_OUT_OF_TEAM_SCOPE", `通配 * 放大应被拒：${wildcard.status} ${wildcard.text.slice(0, 200)}`);

    // 4) 裸岗位 id 且无 teamId：无团队约束会被跨团队匹配，保存面直接拒；给出 teamId 后归一化并校验。
    const bareId = `role-bare-${suffix}`;
    const bare = await call("POST", "/api/rbac/policies", {
      body: { id: bareId, principal: { kind: "role", id: "yi" }, resource: "tool:team-a", actions: ["call"], effect: "allow", mode: "enforce" },
    });
    assert(bare.status === 400 && bare.body.code === "ROLE_TEAM_REQUIRED", `裸岗位 id 应 400 ROLE_TEAM_REQUIRED，实得 ${bare.status} ${bare.text.slice(0, 200)}`);
    const bareList = await call("GET", "/api/rbac/policies?includeRevoked=1");
    assert(bareList.body.policies.every((p) => p.id !== bareId), "裸岗位声明不得落库");

    const scopedId = `role-yi-a-${suffix}`;
    const scoped = await call("POST", "/api/rbac/policies", {
      body: { id: scopedId, teamId: "legal", principal: { kind: "role", id: "yi" }, resource: "tool:team-a", actions: ["call"], effect: "allow", mode: "enforce" },
    });
    assert(scoped.status === 201, `带 teamId 的界内声明应保存成功 status=${scoped.status} ${scoped.text.slice(0, 200)}`);
    assertDeep(scoped.body.policy.principal, { kind: "role", id: "legal:yi" }, "裸 id 归一化团队前缀");

    // 5) 运行期兜底：绕过保存面直接写入越界岗位声明（历史行/团队后续收窄），裁决仍拒、绝不放大。
    const rogue = await store.upsertPolicy({
      id: `rogue-yi-z-${suffix}`,
      principal: { kind: "role", id: "legal:yi" },
      resource: "tool:team-z",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
    });
    assert(rogue && rogue.id, "直写越界行用于运行期兜底验证失败");
    const denied = await authorize(call, agentYi, "call", "tool:team-z");
    assert(denied.decision === false && denied.verdict === "deny", `越界岗位声明在运行期也不得放行：${JSON.stringify(denied)}`);
    assert(/岗位声明越界/.test(denied.reason ?? ""), `运行期拒绝理由应点名岗位声明越界：${denied.reason}`);
    assert(/团队 legal 的授权未覆盖 call tool:team-z/.test(denied.reason ?? ""), `拒绝理由应点名团队未覆盖的条目：${denied.reason}`);

    return `越界条目 400 点名拒收（工具/动作/通配/裸 id）→ 无越界行落库 → 运行期越界声明仍拒`;
  });
}

const failures = [];
const selected = ALL ? SCENARIOS : [SCENARIO_ARG];
for (const scenario of selected) {
  try {
    const detail = scenario === "A1" ? await scenarioA1() : await scenarioA2();
    console.log(`PASS ${STORY} ${scenario} — ${detail}`);
  } catch (e) {
    failures.push({ scenario, message: e?.message ?? String(e) });
    console.error(`FAIL ${STORY} ${scenario} — ${e?.message ?? e}`);
  }
}
if (failures.length) {
  console.error(`RBAC_ROLE_INHERITANCE failed (${failures.length}/${selected.length}): ${failures.map((f) => `${f.scenario}`).join(",")}`);
  process.exit(1);
}
console.log("RBAC_ROLE_INHERITANCE pass");
