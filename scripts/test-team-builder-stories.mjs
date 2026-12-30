#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all；无参被单元分片收集不算失败
// team-builder us-tb-rbac-by-preference 故事场景判据（openspec: team-builder-rbac-by-preference-evidence）。
//
// 全部在真实建队实化链路（parseFleetTemplate → provisionFleetFromTemplate → 真实
// SQLite 舰队库 → 真实 express fleet 路由）上执行，不 mock 裁决点/落库/HTTP：
//
//   A1  建队实化按 用户偏好声明 ∩ 团队授权 ∩ 岗位声明 ∩ pack.allowTools 四层交集
//       编译每岗生效权限（只收窄不放宽；每层各有一条只被该层收窄的权限）；
//       越界调用被同一裁决点拒绝并落 principal/action/resource/verdict/reason 决策记录
//   A2  撤销某岗一份权限（会话与令牌不变）后下一次调用即时被拒（不回登录），
//       决策记录可查到 revoke 前后两条相反判定（allow → default-deny）
//   A3  建队校验含 RBAC 声明的团队规格时，未知权限项 fail-closed 拒绝并指明
//       「待 agent-rbac 裁决」，不默认放行；合法声明正例通过
//
// 用法：node scripts/test-team-builder-stories.mjs --story us-tb-rbac-by-preference --scenario A1|A2|A3
//      node scripts/test-team-builder-stories.mjs --all
// 退出码：0=pass（无参按 lane-skip 打印 usage）｜1=fail（具名）｜2=用法/未知场景

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const STORY = "us-tb-rbac-by-preference";
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error(
    `usage: node scripts/test-team-builder-stories.mjs --story ${STORY} --scenario A1|A2|A3 | --all`,
  );
  // 单元分片会按 test-*.mjs 收集并无参运行：那不是失败。
  process.exit(0);
}

// 独立探针（非 node --test）：先声明测试夹具 env，再加载会读取它的模块。
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-builder-stories-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
process.env.PLATFORM_DB_BACKEND = "sqlite";
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const express = (await import("express")).default;
const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const dbModule = await import("../db.js");
const engine = await import("../task-engine.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");
const { parseFleetTemplate } = await import("../server/fleet-template.js");
const { provisionFleetFromTemplate } = await import("../server/fleet-provisioner.js");
const { validateBlueprint } = await import("../server/blueprint-validate.js");
const { TEAM_RBAC_PENDING, compileTeamRbac, evaluateTeamMemberCall } = await import("../lib/team-rbac.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

const OWNER_EMAIL = "owner@test";

const fail = (msg) => {
  throw new Error(msg);
};
const assert = (cond, msg) => {
  if (!cond) fail(msg);
};

async function withRoutes(fn) {
  const fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, {
    authEnabled: false,
    cellUserEmail: OWNER_EMAIL,
    fleetTargetResolver: (m) => ({ alive: m?.targetId !== "ghost", label: m?.targetId ?? "?", clusterName: null }),
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body) =>
    fetch(`${base}${p}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  try {
    return await fn({ fleetDb, call });
  } finally {
    await new Promise((r) => server.close(r));
  }
}

// 四层声明：每层各有一条只被该层收窄的权限（详见 checkA1 断言）。
function rbacManifest(packId) {
  return {
    agents: [{ id: "tpl-pub", name: "Publisher" }],
    mcpServers: [{ registryName: "fd-memory", allowTools: ["memory_query"] }],
    fleet: {
      name: "RBAC 路由队",
      members: [
        {
          ref: "publisher",
          title: "Publisher",
          target: { kind: "pack-preset", packId, presetId: "tpl-pub" },
          rbac: [
            { action: "update", resource: "api:packs/publish" },
            { action: "create", resource: "api:packs/publish" },
            { action: "read", resource: "api:packs/status" },
            { action: "call", resource: "tool:memory_query" },
            { action: "call", resource: "tool:secret_tool" },
          ],
        },
      ],
      rbac: {
        userPreferences: [
          { action: "update", resource: "api:packs/*" },
          { action: "create", resource: "api:packs/publish" },
          { action: "delete", resource: "api:packs/*" },
          { action: "call", resource: "tool:memory_query" },
          { action: "call", resource: "tool:secret_tool" },
        ],
        teamGrants: [
          { action: "update", resource: "api:packs/publish" },
          { action: "delete", resource: "api:packs/publish" },
          { action: "read", resource: "api:packs/status" },
          { action: "call", resource: "tool:*" },
        ],
      },
    },
  };
}

function installPack(packId, manifest) {
  dbModule.upsertInstalledPack({
    packId,
    name: manifest.fleet.name,
    version: "1.0.0",
    manifest,
    report: { agents: [{ id: "tpl-pub", status: "installed" }], skills: [] },
  });
}

function assertDecisionRecord(record, { action, resource, verdict, principalId, label }) {
  assert(record, `${label}: 缺少决策记录`);
  assert(record.principalKind === "agent", `${label}: principalKind=${record.principalKind}（应 agent）`);
  assert(record.principalId === principalId, `${label}: principalId=${record.principalId}（应 ${principalId}）`);
  assert(record.action === action, `${label}: action=${record.action}（应 ${action}）`);
  assert(record.resource === resource, `${label}: resource=${record.resource}（应 ${resource}）`);
  assert(record.verdict === verdict, `${label}: verdict=${record.verdict}（应 ${verdict}）`);
  assert(typeof record.reason === "string" && record.reason.length > 0, `${label}: reason 为空`);
}

const depsFor = (db) => ({
  db,
  resolveExisting: () => true,
  catalogAgentIds: () => new Set(),
  reconcile: async () => {},
  syncMemoryPolicy: async () => ({ ok: true }),
});

// ── A1：建队实化四层交集 + 越界调用同一裁决点拒绝并落决策记录 ──────────────

async function checkA1() {
  return withRoutes(async ({ fleetDb, call }) => {
    const packId = "pack_rbac_story_a1";
    const manifest = rbacManifest(packId);
    installPack(packId, manifest);

    const created = await call("POST", "/api/fleets/from-template", { packId });
    assert(created.status === 201 && created.body.ok === true, `from-template 失败：${created.status} ${JSON.stringify(created.body)}`);
    const fleetId = created.body.fleet.id;
    const member = fleetDb.listMembers(fleetId)[0];
    assert(member, "建队实化后没有成员");
    assert(member.rbac, "建队实化后成员没有编译后的 RBAC");

    const rbac = member.rbac;
    assert(rbac.restricted === true, "编译结果应标记 restricted=true");
    assert(
      Array.isArray(rbac.packAllowTools) && rbac.packAllowTools.length === 1 && rbac.packAllowTools[0] === "memory_query",
      `packAllowTools 层未保留：${JSON.stringify(rbac.packAllowTools)}`,
    );
    const got = rbac.permissions.map((p) => `${p.action} ${p.resource}`).sort();
    assert(
      JSON.stringify(got) === JSON.stringify(["call tool:memory_query", "update api:packs/publish"]),
      `四层交集生效权限不符：${got.join(", ")}`,
    );
    // 每层各有一条只被该层收窄的权限（只收窄不放宽）：
    const keys = new Set(got);
    assert(!keys.has("create api:packs/publish"), "未被团队授权收窄：create api:packs/publish 泄漏");
    assert(!keys.has("delete api:packs/publish"), "未被岗位声明收窄：delete api:packs/publish 泄漏");
    assert(!keys.has("read api:packs/status"), "未被用户偏好收窄：read api:packs/status 泄漏");
    assert(!keys.has("call tool:secret_tool"), "未被 pack allowTools 收窄：call tool:secret_tool 泄漏");

    const read = await call("GET", `/api/fleets/${fleetId}/members/${member.id}/rbac`);
    assert(read.status === 200 && read.body.rbac?.permissions?.length === 2, `GET rbac 读面不符：${read.status}`);

    // 同一裁决点：在范围 → allow，落决策记录。
    const allow = await call("POST", `/api/fleets/${fleetId}/members/${member.id}/rbac/authorize`, {
      action: "update",
      resource: "api:packs/publish",
      channel: "story-probe",
    });
    assert(allow.status === 200 && allow.body.allowed === true, `在范围调用应 allow：${allow.status} ${JSON.stringify(allow.body)}`);
    assertDecisionRecord(allow.body.record, {
      action: "update",
      resource: "api:packs/publish",
      verdict: "allow",
      principalId: member.id,
      label: "A1 allow",
    });

    // 越界调用 → 被同一裁决点拒，落含 principal/action/resource/verdict/reason 的记录。
    const denied = await call("POST", `/api/fleets/${fleetId}/members/${member.id}/rbac/authorize`, {
      action: "delete",
      resource: "api:packs/publish",
      channel: "story-probe",
    });
    assert(denied.status === 403 && denied.body.error === "RBAC_DENIED", `越界调用应被拒：${denied.status} ${JSON.stringify(denied.body)}`);
    assert(denied.body.allowed === false, "越界调用 allowed 应为 false");
    assertDecisionRecord(denied.body.record, {
      action: "delete",
      resource: "api:packs/publish",
      verdict: "default-deny",
      principalId: member.id,
      label: "A1 deny",
    });
    assert(denied.body.record.decision === false, "越界调用决策记录 decision 应为 false");

    // 同一裁决点直接调用 evaluateTeamMemberCall 得到同一判定（非第二套裁决逻辑）。
    const direct = evaluateTeamMemberCall({
      principal: {
        kind: "agent",
        id: member.id,
        teamId: fleetId,
        roleId: member.ref ?? member.id,
        ownerId: OWNER_EMAIL,
      },
      memberRbac: rbac,
      action: "delete",
      resource: "api:packs/publish",
      channel: "story-probe-direct",
    });
    assert(direct.allowed === false && direct.verdict === denied.body.record.verdict, "路由裁决与 evaluateTeamMemberCall 判定不一致（同一裁决点被绕过）");
    assert(direct.policyId === denied.body.record.policyId, "路由裁决与直接裁决命中的 policyId 不一致");

    const decisions = await call("GET", `/api/fleets/${fleetId}/members/${member.id}/rbac/decisions?limit=10`);
    assert(decisions.status === 200 && Array.isArray(decisions.body.decisions), "decisions 读面失败");
    assert(decisions.body.decisions.length === 2, `决策记录数=${decisions.body.decisions.length}（应 2）`);
    const stored = decisions.body.decisions;
    assert(
      stored.some(
        (d) =>
          d.action === "update" &&
          d.resource === "api:packs/publish" &&
          d.verdict === "allow" &&
          d.principalId === member.id &&
          d.principalKind === "agent" &&
          d.reason,
      ),
      "落库缺 allow 记录",
    );
    assert(
      stored.some(
        (d) =>
          d.action === "delete" &&
          d.resource === "api:packs/publish" &&
          d.verdict === "default-deny" &&
          d.principalId === member.id &&
          d.principalKind === "agent" &&
          d.reason,
      ),
      "落库缺越界 deny 记录",
    );

    return `四层交集=${got.join(" / ")}；越界 delete 被 403 拒并落 default-deny 决策记录（principal/action/resource/verdict/reason 齐全；与 evaluateTeamMemberCall 同判定）`;
  });
}

// ── A2：撤销某岗一份权限（会话与令牌不变）→ 下一次调用即时被拒，相反判定可查 ─

async function checkA2() {
  return withRoutes(async ({ fleetDb, call }) => {
    const packId = "pack_rbac_story_a2";
    const manifest = rbacManifest(packId);
    installPack(packId, manifest);

    const created = await call("POST", "/api/fleets/from-template", { packId });
    assert(created.status === 201 && created.body.ok === true, `from-template 失败：${created.status}`);
    const fleetId = created.body.fleet.id;
    const member = fleetDb.listMembers(fleetId)[0];
    assert(member?.rbac, "建队实化后成员没有编译后的 RBAC");
    const memberId = member.id;

    const allow = await call("POST", `/api/fleets/${fleetId}/members/${memberId}/rbac/authorize`, {
      action: "update",
      resource: "api:packs/publish",
      channel: "story-probe",
    });
    assert(
      allow.status === 200 && allow.body.allowed === true && allow.body.verdict === "allow",
      `撤销前调用应 allow：${allow.status} ${JSON.stringify(allow.body)}`,
    );
    assertDecisionRecord(allow.body.record, {
      action: "update",
      resource: "api:packs/publish",
      verdict: "allow",
      principalId: memberId,
      label: "A2 allow-before-revoke",
    });

    // 只撤销「update api:packs/publish」这一份权限；不登出、不换令牌（同一路由/同一 memberId 继续调用）。
    const revoke = await call("DELETE", `/api/fleets/${fleetId}/members/${memberId}/rbac`, {
      action: "update",
      resource: "api:packs/publish",
    });
    assert(revoke.status === 200 && revoke.body.ok === true && revoke.body.removed === 1, `撤销失败：${revoke.status} ${JSON.stringify(revoke.body)}`);
    const afterRevoke = fleetDb.getMember(memberId);
    assert(afterRevoke?.id === memberId, "撤销后岗位身份/会话不应变化");
    assert(
      afterRevoke.rbac.permissions.length === 1 && afterRevoke.rbac.permissions[0].resource === "tool:memory_query",
      `撤销后剩余权限不符：${JSON.stringify(afterRevoke.rbac.permissions)}`,
    );

    // 同一会话/令牌下的下一次调用：无需回登录，立即 default-deny。
    const denied = await call("POST", `/api/fleets/${fleetId}/members/${memberId}/rbac/authorize`, {
      action: "update",
      resource: "api:packs/publish",
      channel: "story-probe",
    });
    assert(denied.status === 403 && denied.body.error === "RBAC_DENIED", `撤销后下一次调用应即时被拒：${denied.status} ${JSON.stringify(denied.body)}`);
    assert(denied.body.verdict === "default-deny", `撤销后 verdict=${denied.body.verdict}（应 default-deny）`);
    assertDecisionRecord(denied.body.record, {
      action: "update",
      resource: "api:packs/publish",
      verdict: "default-deny",
      principalId: memberId,
      label: "A2 deny-after-revoke",
    });
    assert(denied.body.record.decision === false, "A2 deny-after-revoke: decision 应为 false");

    // 未撤销的另一份权限仍放行（只撤销一份，不误伤其他权限）。
    const stillAllowed = await call("POST", `/api/fleets/${fleetId}/members/${memberId}/rbac/authorize`, {
      action: "call",
      resource: "tool:memory_query",
      channel: "story-probe",
    });
    assert(
      stillAllowed.status === 200 && stillAllowed.body.allowed === true,
      `未撤销权限应继续放行：${stillAllowed.status} ${JSON.stringify(stillAllowed.body)}`,
    );

    const decisions = await call("GET", `/api/fleets/${fleetId}/members/${memberId}/rbac/decisions?limit=10`);
    assert(decisions.status === 200 && Array.isArray(decisions.body.decisions), "decisions 读面失败");
    const rows = decisions.body.decisions;
    assert(rows.length === 3, `决策记录数=${rows.length}（应 3：allow → default-deny → 未撤销权限 allow）`);
    const allowRow = rows.find((d) => d.action === "update" && d.resource === "api:packs/publish" && d.verdict === "allow" && d.decision === true);
    const denyRow = rows.find(
      (d) => d.action === "update" && d.resource === "api:packs/publish" && d.verdict === "default-deny" && d.decision === false,
    );
    assert(allowRow && denyRow, "决策记录里查不到 revoke 前后两条相反判定");
    assert(allowRow.id !== denyRow.id, "revoke 前后两条判定应为两条独立记录");
    assert(allowRow.principalId === memberId && denyRow.principalId === memberId, "相反判定应归属同一岗位（同一会话/令牌）");
    assert(allowRow.channel === "story-probe" && denyRow.channel === "story-probe", "相反判定应带同一调用通道");

    return `撤销 update api:packs/publish（member=${memberId} 不变、不重新登录）→ 下一调用 403 default-deny，未撤销权限仍 allow；决策记录含 allow→default-deny 两条相反判定`;
  });
}

// ── A3：建队校验含 RBAC 声明的团队规格 → 未知权限项 fail-closed「待 agent-rbac 裁决」 ─

async function checkA3() {
  const pending = TEAM_RBAC_PENDING;
  assert(pending === "待 agent-rbac 裁决", `未落地裁决口径常量不符：${pending}`);

  const cases = [
    { name: "未知 action", mutate: (t) => t.fleet.members[0].rbac.push({ action: "publish", resource: "api:packs/publish" }) },
    { name: "未知权限字段", mutate: (t) => t.fleet.rbac.teamGrants.push({ action: "read", resource: "api:x", scope: "all" }) },
    { name: "未知声明段", mutate: (t) => { t.fleet.rbac.extraGrants = []; } },
    { name: "非法资源模式", mutate: (t) => t.fleet.members[0].rbac.push({ action: "read", resource: "api:packs/*/publish" }) },
    { name: "权限声明非数组", mutate: (t) => { t.fleet.rbac.userPreferences = "read api:*"; } },
    { name: "非 allow effect", mutate: (t) => t.fleet.members[0].rbac.push({ action: "read", resource: "api:x", effect: "deny" }) },
    { name: "非法 conditions", mutate: (t) => t.fleet.members[0].rbac.push({ action: "read", resource: "api:x", conditions: { field: "args.amount", op: "nope", value: 1 } }) },
  ];
  for (const c of cases) {
    const t = rbacManifest("pack_rbac_story_a3");
    c.mutate(t);
    const parsed = parseFleetTemplate(t);
    assert(parsed.ok === false, `A3 ${c.name}: 未知权限项必须 fail-closed，实得 ok=true（默认放行）`);
    assert(parsed.code === "team_rbac_unknown_permission", `A3 ${c.name}: code=${parsed.code}（应 team_rbac_unknown_permission）`);
    assert(String(parsed.error).includes(pending), `A3 ${c.name}: 错误未指明「${pending}」：${parsed.error}`);
  }

  // 负例对照：合法声明必须通过校验并带着 RBAC 声明进入模板。
  const good = parseFleetTemplate(rbacManifest("pack_rbac_story_a3"));
  assert(good.ok === true, `A3 正例对照：合法模板被误拒：${good.error}`);
  assert(good.template.rbac && good.template.members[0].rbac, "A3 正例对照：合法 RBAC 声明未保留");

  // 编译层同样 fail-closed（即使绕过模板校验直接传入未知项）。
  const direct = compileTeamRbac({ roleDeclaration: [{ action: "publish", resource: "api:packs/publish" }] });
  assert(direct.ok === false && String(direct.error).includes(pending), `A3 编译层未 fail-closed：${JSON.stringify(direct)}`);

  // 蓝图校验（保存团队模板同一校验链）：返回 fleet 段错误并指明待 agent-rbac 裁决。
  const badManifest = rbacManifest("pack_rbac_story_a3");
  badManifest.fleet.members[0].rbac.push({ action: "publish", resource: "api:packs/publish" });
  const blueprint = {
    kind: "team",
    boundary: { name: "RBAC 校验团队", oneLine: "team rbac validation", outOfScope: "" },
    fleet: badManifest.fleet,
    agents: [],
    mcpServers: badManifest.mcpServers,
    monitoring: {},
    acceptance: [],
    board: {},
  };
  const verdict = validateBlueprint(blueprint);
  assert(verdict.ok === false, "A3: 蓝图校验应拒绝未知权限项");
  const fleetErr = (verdict.errors ?? []).find((e) => e.entry === "fleet" && e.code === "team_rbac_unknown_permission");
  assert(fleetErr, "A3: 蓝图校验应给出 fleet 段 team_rbac_unknown_permission 错误");
  assert(String(fleetErr.error).includes(pending), `A3: 蓝图校验错误未指明「${pending}」：${fleetErr.error}`);

  // 建队校验：被拒且不产生任何舰队行（直接建队 + 真实 HTTP from-template 两条路）。
  const db = createFleetDatabase({ file: path.join(tmpRoot, `fleets-a3-${Date.now()}.db`) });
  const rejected = await provisionFleetFromTemplate({
    packId: "pack_rbac_story_a3_bad",
    version: 1,
    manifest: badManifest,
    ownerEmail: OWNER_EMAIL,
    deps: depsFor(db),
  });
  assert(rejected.ok === false && rejected.code === "team_rbac_unknown_permission", `A3: provision 应 fail-closed：${JSON.stringify(rejected)}`);
  assert(String(rejected.error).includes(pending), `A3: provision 错误未指明「${pending}」：${rejected.error}`);
  assert(db.listFleets({ ownerEmail: OWNER_EMAIL }).length === 0, "A3: 被拒模板不应建队");

  await withRoutes(async ({ fleetDb, call }) => {
    installPack("pack_rbac_story_a3_http_bad", badManifest);
    const httpRejected = await call("POST", "/api/fleets/from-template", { packId: "pack_rbac_story_a3_http_bad" });
    assert(httpRejected.status === 400, `A3: HTTP from-template 应 400：${httpRejected.status} ${JSON.stringify(httpRejected.body)}`);
    assert(httpRejected.body.code === "team_rbac_unknown_permission", `A3: HTTP code=${httpRejected.body.code}`);
    assert(String(httpRejected.body.error).includes(pending), `A3: HTTP 错误未指明「${pending}」`);
    assert(fleetDb.listFleets({ ownerEmail: OWNER_EMAIL }).length === 0, "A3: HTTP 被拒后不应建队");
  });

  return `${cases.length} 类未知权限项经 parseFleetTemplate / compileTeamRbac / validateBlueprint / provision / HTTP from-template 均 fail-closed（code=team_rbac_unknown_permission，含「${pending}」），零建队残留；合法声明正例通过`;
}

const CHECKS = {
  [`${STORY}.A1`]: checkA1,
  [`${STORY}.A2`]: checkA2,
  [`${STORY}.A3`]: checkA3,
};

function runOne(key) {
  const check = CHECKS[key];
  if (!check) return { key, unknown: true };
  return check().then(
    (detail) => ({ key, detail }),
    (err) => ({ key, error: err?.message ?? String(err) }),
  );
}

let exitCode = 0;
try {
  if (all) {
    let failed = 0;
    for (const key of Object.keys(CHECKS)) {
      const r = await runOne(key);
      if (r.error) {
        console.error(`FAIL ${r.key}: ${r.error}`);
        failed += 1;
      } else {
        console.log(`pass ${r.key}: ${r.detail}`);
      }
    }
    exitCode = failed ? 1 : 0;
  } else {
    const key = `${story}.${scenario}`;
    if (!CHECKS[key]) {
      console.error(`FAIL ${key}: unknown story/scenario pair — 判据未定义（不是 pass）`);
      exitCode = 2;
    } else {
      const result = await runOne(key);
      if (result.error) {
        console.error(`FAIL ${key}: ${result.error}`);
        exitCode = 1;
      } else {
        console.log(`pass ${key}: ${result.detail}`);
      }
    }
  }
} finally {
  try {
    cron.shutdown?.();
    await engine.idle();
    await new Promise((r) => setTimeout(r, 50));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}
process.exit(exitCode);