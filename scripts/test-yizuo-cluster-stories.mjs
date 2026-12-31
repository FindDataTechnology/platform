#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// yizuo-cluster 故事场景判据（openspec: yizuo-cluster-compose-team-evidence +
// us-yzc-iterate-without-rebuild）。
//
// 验收（product-blueprints/yizuo-cluster.yaml · us-yzc-compose-team）：
//   A1: Given 若干可用能力域；When 组建一支带角色的团队；Then 每个成员绑定其能力域与角色；
//       团队可启动并进入值守（on_duty）。真跑能力域目录（site-plaza/capability-domains.json）、
//       纯函数 compose/start 与真实 HTTP 路由（express loopback + sqlite 落盘）。
//   A2: Given 某成员引用的能力域不可用；When 启动团队；Then 明确报该成员配置缺失
//       （member_config_missing，点名成员 id/角色/能力域），不启动残缺团队冒充完整
//       （409、保持 stopped、duty=null、不落部分启动状态）。
//
// 验收（product-blueprints/yizuo-cluster.yaml · us-yzc-iterate-without-rebuild）：
//   A1: Given 一支运行中的团队；When 新增一个成员（换一个能力域）；Then 其余成员运行不中断
//       （dutySince / duty.startedAt 不变），新成员按其角色进入值守（dutySince=变更时刻）；
//       另验证替换能力域 / 移除成员同样不影响其余成员。
//   A2: Given 一次编排变更；When 查看变更记录；Then 变更留有操作者（operator）与理由（reason）、
//       时间与 before/after，可追溯；缺理由被 400 拒绝且不留记录。
//
// 用法：node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-compose-team --scenario A1
//      node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-iterate-without-rebuild --scenario A1
//      node scripts/test-yizuo-cluster-stories.mjs --all

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CAPABILITY_DOMAIN_TEAM_SCHEMA,
  MEMBER_CONFIG_MISSING,
  MISSING_OPERATOR,
  MISSING_REASON,
  applyCapabilityDomainTeamChange,
  composeCapabilityDomainTeam,
  isCapabilityDomainTeamOnDuty,
  normalizeCapabilityDomainCatalog,
  presentCapabilityDomainTeam,
  startCapabilityDomainTeam,
} from "../lib/capability-domain-team.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_FILE = path.join(ROOT, "site-plaza", "capability-domains.json");

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-yizuo-cluster-stories.mjs --story <id> --scenario <id> | --all");
  process.exit(0);
}

const fail = (msg) => {
  throw new Error(`fail ${story}.${scenario}: ${msg}`);
};
const ok = (cond, msg) => {
  if (!cond) fail(msg);
};
const eq = (actual, expected, msg) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${msg}（实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}）`);
  }
};

function realCatalog() {
  const doc = JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8"));
  const catalog = normalizeCapabilityDomainCatalog(doc);
  ok(catalog, "site-plaza/capability-domains.json 不可归一化");
  return catalog;
}

// express loopback + 真实 sqlite 落盘夹具（测试模式显式允许临时 sqlite 文件）。
async function withTeamHttp(fn) {
  process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
  const express = (await import("express")).default;
  const { createCapabilityDomainTeamDatabase } = await import("../server/routes/capability-domain-teams-db.js");
  const { createCapabilityDomainTeamRoutes } = await import("../server/routes/capability-domain-teams.js");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yizuo-cluster-stories-"));
  const dbFile = path.join(tmp, "teams.db");
  const catalog = realCatalog();
  const store = createCapabilityDomainTeamDatabase({ file: dbFile });
  let idSeq = 0;
  const app = express();
  app.use(express.json());
  let nowMs = Date.parse("2026-12-28T02:00:00Z");
  createCapabilityDomainTeamRoutes(
    app,
    { authEnabled: false, cellUserEmail: "owner@test" },
    {
      store,
      loadCatalog: () => catalog,
      now: () => nowMs,
      idFactory: () => `cdt_probe_${++idSeq}`,
    },
  );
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
    return await fn({ call, dbFile, setNow: (ms) => { nowMs = ms; } });
  } finally {
    await new Promise((r) => server.close(r));
    store.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const CHECKS = {
  "us-yzc-compose-team.A1": async () => {
    const catalog = realCatalog();
    ok(catalog.domains.length >= 3, `能力域目录条目不足：${catalog.domains.length}`);
    for (const slug of ["data-intelligence", "yongyi-memory", "artifact-studio"]) {
      const d = catalog.bySlug.get(slug);
      ok(d && d.available === true, `能力域 ${slug} 应为可用`);
      ok(d.label && d.entry?.kind, `能力域 ${slug} 缺 label/entry`);
    }

    // 纯函数路径：按角色组建 → 成员绑定角色+能力域 → 启动进入值守
    const composed = composeCapabilityDomainTeam(
      {
        id: "cdt_a1_probe",
        name: "运行值守队",
        members: [
          { id: "m-collect", role: "数据采编", domain: "data-intelligence" },
          { id: "m-memory", role: "记忆官", domain: "yongyi-memory" },
          { id: "m-artifact", role: "看板制作", domain: "artifact-studio" },
        ],
      },
      { catalog, now: Date.parse("2026-12-28T02:00:00Z") },
    );
    ok(composed.ok, `compose 失败：${composed.error}`);
    eq(composed.warnings, [], "可用能力域组队不应有 warnings");
    eq(composed.team.schema, CAPABILITY_DOMAIN_TEAM_SCHEMA, "team schema 不符");
    eq(composed.team.status, "stopped", "组队后应为 stopped");
    const roles = composed.team.members.map((m) => m.role);
    eq(new Set(roles).size, roles.length, "角色在团队内必须唯一（分工明确）");
    for (const m of composed.team.members) {
      ok(m.role && m.domain, `成员缺角色/能力域：${JSON.stringify(m)}`);
      ok(m.domainAvailable === true, `成员 ${m.id} 能力域应可用`);
      eq(m.domainLabel, catalog.bySlug.get(m.domain).label, `成员 ${m.id} domainLabel 应来自能力域目录`);
    }
    const presented = presentCapabilityDomainTeam(composed.team, { catalog });
    eq(presented.canStart, true, "可用能力域组成的团队应 canStart");
    eq(presented.missingMembers, [], "可用能力域组成的团队不应有缺失成员");

    const started = startCapabilityDomainTeam(composed.team, { catalog, now: Date.parse("2026-12-28T02:05:00Z") });
    ok(started.ok, `start 失败：${started.error}`);
    eq(started.team.status, "on_duty", "启动后应进入值守 on_duty");
    ok(isCapabilityDomainTeamOnDuty(started.team), "isCapabilityDomainTeamOnDuty 应为 true");
    eq(started.team.duty.startedAt, "2026-12-28T02:05:00.000Z", "duty.startedAt 不符");
    eq(started.team.duty.memberIds, ["m-collect", "m-memory", "m-artifact"], "duty.memberIds 应列出成员");
    eq(
      started.team.duty.domains,
      ["data-intelligence", "yongyi-memory", "artifact-studio"],
      "duty.domains 应列出成员能力域",
    );

    // 真实 HTTP 面 + 落盘：POST 组队 → POST start → GET 读回 on_duty
    let createdId = null;
    await withTeamHttp(async ({ call }) => {
      const domains = await call("GET", "/api/capability-domain-teams/domains");
      eq(domains.status, 200, "GET domains 应 200");
      ok(
        domains.body.domains.some((d) => d.slug === "data-intelligence" && d.available === true),
        "GET domains 应列出真实可用能力域",
      );
      const created = await call("POST", "/api/capability-domain-teams", {
        name: "运行值守队",
        members: [
          { id: "m-collect", role: "数据采编", domain: "data-intelligence" },
          { id: "m-memory", role: "记忆官", domain: "yongyi-memory" },
          { id: "m-artifact", role: "看板制作", domain: "artifact-studio" },
        ],
      });
      eq(created.status, 201, `POST 组队应 201（实际 ${created.status} ${JSON.stringify(created.body)}）`);
      createdId = created.body.team.id;
      eq(created.body.team.status, "stopped", "POST 组队后应为 stopped");
      eq(created.body.warnings, [], "POST 组队不应有 warnings");
      eq(
        created.body.team.members.map((m) => [m.id, m.role, m.domain]),
        [
          ["m-collect", "数据采编", "data-intelligence"],
          ["m-memory", "记忆官", "yongyi-memory"],
          ["m-artifact", "看板制作", "artifact-studio"],
        ],
        "HTTP 组队成员绑定不符",
      );
      const startedHttp = await call("POST", `/api/capability-domain-teams/${createdId}/start`);
      eq(startedHttp.status, 200, `POST start 应 200（实际 ${startedHttp.status}）`);
      eq(startedHttp.body.team.status, "on_duty", "HTTP 启动后应 on_duty");
      ok(startedHttp.body.team.duty?.startedAt, "HTTP 启动后应记录 duty");
      const readBack = await call("GET", `/api/capability-domain-teams/${createdId}`);
      eq(readBack.status, 200, "GET 单队应 200");
      eq(readBack.body.team.status, "on_duty", "GET 读回应为 on_duty");
      ok(isCapabilityDomainTeamOnDuty(readBack.body.team), "HTTP 读回 team 应 on_duty");
    });
    ok(createdId, "HTTP 组队未产出 team id");
    return "真实能力域目录组队：每成员绑定角色+能力域，纯函数与 HTTP 启动均进入值守 on_duty";
  },

  "us-yzc-compose-team.A2": async () => {
    const catalog = realCatalog();
    const draft = {
      id: "cdt_a2_probe",
      name: "残缺队",
      members: [
        { id: "m-collect", role: "数据采编", domain: "data-intelligence" },
        { id: "m-ghost", role: "审校", domain: "ghost-domain" },
      ],
    };
    const composed = composeCapabilityDomainTeam(draft, { catalog, now: Date.parse("2026-12-28T03:00:00Z") });
    ok(composed.ok, `compose 应允许保存草稿（start 时再拦）：${composed.error}`);
    eq(composed.warnings.length, 1, "compose 应标出 1 个不可用成员 warning");
    eq(composed.warnings[0].code, MEMBER_CONFIG_MISSING, "warning code 应为 member_config_missing");
    eq(
      [composed.warnings[0].memberId, composed.warnings[0].role, composed.warnings[0].domain],
      ["m-ghost", "审校", "ghost-domain"],
      "warning 应点名缺失成员/角色/能力域",
    );

    const started = startCapabilityDomainTeam(composed.team, { catalog, now: Date.parse("2026-12-28T03:05:00Z") });
    eq(started.ok, false, "start 必须拒绝残缺团队");
    eq(started.code, MEMBER_CONFIG_MISSING, "start code 应为 member_config_missing");
    eq(started.missingMembers.length, 1, "应只报 1 个缺失成员");
    eq(
      [started.missingMembers[0].id, started.missingMembers[0].role, started.missingMembers[0].domain],
      ["m-ghost", "审校", "ghost-domain"],
      "missingMembers 应点名成员/角色/能力域",
    );
    ok(/m-ghost/.test(started.error) && /审校/.test(started.error) && /ghost-domain/.test(started.error), "error 应点名缺失成员");
    eq(started.team.status, "stopped", "拒绝启动后团队保持 stopped");
    eq(started.team.duty, null, "拒绝启动后不得有 duty");
    ok(!isCapabilityDomainTeamOnDuty(started.team), "拒绝启动后不得冒充 on_duty");

    // 真实 HTTP 面：409 member_config_missing，点名成员，且不落任何部分启动状态
    await withTeamHttp(async ({ call }) => {
      const created = await call("POST", "/api/capability-domain-teams", {
        name: "残缺队",
        members: draft.members,
      });
      eq(created.status, 201, `POST 组队应 201（实际 ${created.status}）`);
      eq(created.body.team.canStart, false, "含不可用能力域的团队 canStart 应为 false");
      eq(created.body.warnings[0].code, MEMBER_CONFIG_MISSING, "HTTP warnings code 不符");
      const id = created.body.team.id;

      const refused = await call("POST", `/api/capability-domain-teams/${id}/start`);
      eq(refused.status, 409, `残缺团队 start 应 409（实际 ${refused.status}）`);
      eq(refused.body.ok, false, "409 body ok 应为 false");
      eq(refused.body.code, MEMBER_CONFIG_MISSING, "409 code 应为 member_config_missing");
      eq(
        refused.body.missingMembers.map((m) => [m.id, m.role, m.domain]),
        [["m-ghost", "审校", "ghost-domain"]],
        "409 missingMembers 应点名成员/角色/能力域",
      );
      ok(
        /配置缺失/.test(refused.body.error) && /m-ghost/.test(refused.body.error),
        `409 error 应明确报成员配置缺失：${refused.body.error}`,
      );
      eq(refused.body.team.status, "stopped", "409 响应团队应保持 stopped");
      eq(refused.body.team.duty, null, "409 响应团队 duty 应为 null");

      const readBack = await call("GET", `/api/capability-domain-teams/${id}`);
      eq(readBack.status, 200, "GET 单队应 200");
      eq(readBack.body.team.status, "stopped", "拒绝启动后落盘状态仍为 stopped");
      eq(readBack.body.team.duty, null, "拒绝启动后落盘 duty 仍为 null");
      eq(readBack.body.team.canStart, false, "拒绝启动后仍 canStart=false");
    });
    return "不可用能力域成员：start 明确报 member_config_missing 并点名成员，团队保持 stopped 无 duty";
  },

  "us-yzc-iterate-without-rebuild.A1": async () => {
    const catalog = realCatalog();
    const T0 = Date.parse("2026-12-28T04:00:00Z");
    const T1 = Date.parse("2026-12-28T04:30:00Z");
    const T2 = Date.parse("2026-12-28T05:00:00Z");
    const T3 = Date.parse("2026-12-28T05:30:00Z");
    const iso = (ms) => new Date(ms).toISOString();
    const baseMembers = [
      { id: "m-collect", role: "数据采编", domain: "data-intelligence" },
      { id: "m-memory", role: "记忆官", domain: "yongyi-memory" },
    ];
    const composed = composeCapabilityDomainTeam(
      { id: "cdt_iter_probe", name: "迭代值守队", members: baseMembers },
      { catalog, now: T0 },
    );
    ok(composed.ok, `compose 失败：${composed.error}`);
    const started = startCapabilityDomainTeam(composed.team, { catalog, now: T0 });
    ok(started.ok, `start 失败：${started.error}`);
    eq(
      started.team.members.map((m) => m.dutySince),
      [iso(T0), iso(T0)],
      "启动后每个成员应有自己的 dutySince",
    );

    // 纯函数：新增成员（换一个能力域）→ 其余成员 dutySince / duty.startedAt 不变，新成员按角色值守
    const added = applyCapabilityDomainTeamChange(
      started.team,
      {
        action: "member_added",
        operator: "owner@test",
        reason: "补采集调度成员",
        member: { id: "m-crawl", role: "采集调度", domain: "crawl-platform" },
      },
      { catalog, now: T1 },
    );
    ok(added.ok, `新增成员失败：${added.error}`);
    eq(added.team.status, "on_duty", "新增成员后团队应保持 on_duty");
    eq(added.team.duty.startedAt, iso(T0), "新增成员不得重置团队 duty.startedAt");
    const byId = Object.fromEntries(added.team.members.map((m) => [m.id, m]));
    eq(byId["m-collect"].dutySince, iso(T0), "原有成员 m-collect 值守起点不应改变（运行不中断）");
    eq(byId["m-memory"].dutySince, iso(T0), "原有成员 m-memory 值守起点不应改变（运行不中断）");
    eq(byId["m-crawl"].dutySince, iso(T1), "新成员应在变更时刻进入值守");
    eq(byId["m-crawl"].role, "采集调度", "新成员角色应生效");
    eq(byId["m-crawl"].domain, "crawl-platform", "新成员能力域应生效");
    eq(byId["m-crawl"].domainLabel, catalog.bySlug.get("crawl-platform").label, "新成员 domainLabel 应来自真实目录");
    ok(added.team.duty.memberIds.includes("m-crawl"), "duty.memberIds 应包含新成员");
    ok(added.team.duty.domains.includes("crawl-platform"), "duty.domains 应包含新成员能力域");
    eq(added.record.action, "member_added", "变更记录动作应为 member_added");
    eq(added.record.operator, "owner@test", "变更记录应留操作者");
    eq(added.record.reason, "补采集调度成员", "变更记录应留理由");

    // 真实 HTTP + sqlite 落盘：新增 → 换域 → 移除，全程其余成员不中断
    await withTeamHttp(async ({ call, setNow }) => {
      setNow(T0);
      const created = await call("POST", "/api/capability-domain-teams", {
        name: "迭代值守队",
        members: baseMembers,
      });
      eq(created.status, 201, `POST 组队应 201（实际 ${created.status}）`);
      const id = created.body.team.id;
      const startedHttp = await call("POST", `/api/capability-domain-teams/${id}/start`);
      eq(startedHttp.status, 200, `POST start 应 200（实际 ${startedHttp.status}）`);
      eq(startedHttp.body.team.status, "on_duty", "HTTP 启动后应 on_duty");

      setNow(T1);
      const addHttp = await call("POST", `/api/capability-domain-teams/${id}/members`, {
        id: "m-crawl",
        role: "采集调度",
        domain: "crawl-platform",
        reason: "补采集调度成员",
      });
      eq(addHttp.status, 200, `POST 新增成员应 200（实际 ${addHttp.status} ${JSON.stringify(addHttp.body)}）`);
      eq(addHttp.body.team.status, "on_duty", "新增成员后 HTTP 团队应保持 on_duty");
      eq(addHttp.body.team.duty.startedAt, iso(T0), "HTTP 新增成员不得重置 duty.startedAt");
      const httpById = Object.fromEntries(addHttp.body.team.members.map((m) => [m.id, m]));
      eq(httpById["m-collect"].dutySince, iso(T0), "HTTP 新增成员后原成员 m-collect dutySince 不变");
      eq(httpById["m-memory"].dutySince, iso(T0), "HTTP 新增成员后原成员 m-memory dutySince 不变");
      eq(httpById["m-crawl"].dutySince, iso(T1), "HTTP 新增成员按其角色在变更时刻值守");
      eq(httpById["m-crawl"].role, "采集调度", "HTTP 新成员角色不符");
      eq(httpById["m-crawl"].domain, "crawl-platform", "HTTP 新成员能力域不符");

      setNow(T2);
      const patched = await call("PATCH", `/api/capability-domain-teams/${id}/members/m-memory`, {
        domain: "artifact-studio",
        reason: "记忆官换成看板域",
      });
      eq(patched.status, 200, `PATCH 换域应 200（实际 ${patched.status} ${JSON.stringify(patched.body)}）`);
      eq(patched.body.team.status, "on_duty", "换域后团队应保持 on_duty");
      const patchedById = Object.fromEntries(patched.body.team.members.map((m) => [m.id, m]));
      eq(patchedById["m-collect"].dutySince, iso(T0), "换域不得影响 m-collect 值守");
      eq(patchedById["m-crawl"].dutySince, iso(T1), "换域不得影响 m-crawl 值守");
      eq(patchedById["m-memory"].dutySince, iso(T2), "被换域成员应重新起算 dutySince");
      eq(patchedById["m-memory"].domain, "artifact-studio", "换域后成员能力域应更新");

      setNow(T3);
      const deleted = await call("DELETE", `/api/capability-domain-teams/${id}/members/m-crawl`, {
        reason: "撤掉采集调度",
      });
      eq(deleted.status, 200, `DELETE 移除成员应 200（实际 ${deleted.status} ${JSON.stringify(deleted.body)}）`);
      eq(deleted.body.team.status, "on_duty", "移除成员后团队应保持 on_duty");
      eq(deleted.body.team.duty.startedAt, iso(T0), "移除成员不得重置 duty.startedAt");
      const deletedById = Object.fromEntries(deleted.body.team.members.map((m) => [m.id, m]));
      ok(!deletedById["m-crawl"], "被移除成员不应仍在名单");
      eq(deletedById["m-collect"].dutySince, iso(T0), "移除成员不得影响 m-collect 值守");
      eq(deletedById["m-memory"].dutySince, iso(T2), "移除成员不得影响 m-memory 值守");

      const readBack = await call("GET", `/api/capability-domain-teams/${id}`);
      eq(readBack.status, 200, "GET 单队应 200");
      eq(readBack.body.team.status, "on_duty", "GET 读回团队应仍 on_duty");
      eq(
        readBack.body.team.members.find((m) => m.id === "m-collect").dutySince,
        iso(T0),
        "GET 读回 m-collect dutySince 应不变",
      );
    });
    return "运行中团队增删成员/换域：其余成员 dutySince 与 duty.startedAt 不变（不中断），新成员按角色进入值守";
  },

  "us-yzc-iterate-without-rebuild.A2": async () => {
    const catalog = realCatalog();
    const T0 = Date.parse("2026-12-28T06:00:00Z");
    const T1 = Date.parse("2026-12-28T06:30:00Z");
    const baseMembers = [
      { id: "m-collect", role: "数据采编", domain: "data-intelligence" },
      { id: "m-memory", role: "记忆官", domain: "yongyi-memory" },
    ];
    const composed = composeCapabilityDomainTeam(
      { id: "cdt_iter_a2_probe", name: "可追溯队", members: baseMembers },
      { catalog, now: T0 },
    );
    ok(composed.ok, `compose 失败：${composed.error}`);
    const started = startCapabilityDomainTeam(composed.team, { catalog, now: T0 });
    ok(started.ok, `start 失败：${started.error}`);

    // 纯函数：一次编排变更必须带操作者与理由，否则拒绝且原队不变
    const snapshot = JSON.stringify(started.team);
    const noOperator = applyCapabilityDomainTeamChange(
      started.team,
      { action: "member_added", reason: "补成员", member: { role: "审校", domain: "legal-text" } },
      { catalog, now: T1 },
    );
    eq(noOperator.ok, false, "缺操作者的变更必须被拒");
    eq(noOperator.code, MISSING_OPERATOR, "缺操作者 code 应为 missing_operator");
    const noReason = applyCapabilityDomainTeamChange(
      started.team,
      { action: "member_added", operator: "owner@test", member: { role: "审校", domain: "legal-text" } },
      { catalog, now: T1 },
    );
    eq(noReason.ok, false, "缺理由的变更必须被拒");
    eq(noReason.code, MISSING_REASON, "缺理由 code 应为 missing_reason");
    eq(JSON.stringify(started.team), snapshot, "被拒的变更不得修改原团队");

    const recorded = applyCapabilityDomainTeamChange(
      started.team,
      {
        action: "member_added",
        operator: "owner@test",
        reason: "补一个法律审校",
        member: { id: "m-legal", role: "审校", domain: "legal-text" },
      },
      { catalog, now: T1 },
    );
    ok(recorded.ok, `带操作者+理由的变更应成功：${recorded.error}`);
    eq(recorded.record.operator, "owner@test", "记录应留操作者");
    eq(recorded.record.reason, "补一个法律审校", "记录应留理由");
    eq(recorded.record.action, "member_added", "记录应留动作");
    eq(recorded.record.at, new Date(T1).toISOString(), "记录应留时间");
    eq(recorded.record.before.member, null, "新增记录 before.member 应为空");
    eq(recorded.record.after.member.id, "m-legal", "新增记录 after.member 应指向新成员");

    // 真实 HTTP：变更记录可经 GET /:id/changes 查看，含操作者与理由；缺理由 400 不留记录
    await withTeamHttp(async ({ call, setNow }) => {
      setNow(T0);
      const created = await call("POST", "/api/capability-domain-teams", {
        name: "可追溯队",
        members: baseMembers,
      });
      eq(created.status, 201, `POST 组队应 201（实际 ${created.status}）`);
      const id = created.body.team.id;
      const startedHttp = await call("POST", `/api/capability-domain-teams/${id}/start`);
      eq(startedHttp.status, 200, `POST start 应 200（实际 ${startedHttp.status}）`);

      setNow(T1);
      const missingReason = await call("POST", `/api/capability-domain-teams/${id}/members`, {
        id: "m-legal",
        role: "审校",
        domain: "legal-text",
      });
      eq(missingReason.status, 400, `缺理由新增应 400（实际 ${missingReason.status}）`);
      eq(missingReason.body.code, MISSING_REASON, "缺理由 code 应为 missing_reason");
      const emptyLog = await call("GET", `/api/capability-domain-teams/${id}/changes`);
      eq(emptyLog.status, 200, "GET changes 应 200");
      eq(emptyLog.body.changes, [], "缺理由的变更不得留下记录");

      const addHttp = await call("POST", `/api/capability-domain-teams/${id}/members`, {
        id: "m-legal",
        role: "审校",
        domain: "legal-text",
        reason: "补一个法律审校",
      });
      eq(addHttp.status, 200, `带理由新增应 200（实际 ${addHttp.status} ${JSON.stringify(addHttp.body)}）`);
      eq(addHttp.body.change.operator, "owner@test", "变更记录操作者应为当前用户");
      eq(addHttp.body.change.reason, "补一个法律审校", "变更记录理由不符");

      // 运行中换入不可用域被 409 拒，不留记录
      const ghost = await call("POST", `/api/capability-domain-teams/${id}/members`, {
        id: "m-ghost",
        role: "缺域成员",
        domain: "ghost-domain",
        reason: "加一个缺域成员",
      });
      eq(ghost.status, 409, `不可用域新增应 409（实际 ${ghost.status}）`);
      eq(ghost.body.code, MEMBER_CONFIG_MISSING, "409 code 应为 member_config_missing");

      const log = await call("GET", `/api/capability-domain-teams/${id}/changes`);
      eq(log.status, 200, "GET changes 应 200");
      eq(log.body.changes.length, 1, "只应留下 1 条成功变更记录");
      const rec = log.body.changes[0];
      eq(rec.seq, 1, "变更记录 seq 应为 1");
      eq(rec.action, "member_added", "变更记录 action 不符");
      eq(rec.operator, "owner@test", "变更记录应留操作者");
      eq(rec.reason, "补一个法律审校", "变更记录应留理由");
      eq(rec.memberId, "m-legal", "变更记录应指向成员");
      eq(rec.at, new Date(T1).toISOString(), "变更记录应留时间");
      ok(rec.before && rec.after, "变更记录应含 before/after 供追溯");
      eq(rec.after.member.id, "m-legal", "变更记录 after.member 应指向新成员");

      const teamRead = await call("GET", `/api/capability-domain-teams/${id}`);
      eq(teamRead.body.team.members.length, 3, "团队应只有成功变更后的 3 个成员");
    });
    return "编排变更记录含操作者与理由（operator/reason/at/before/after）可追溯；缺理由被拒且不留记录";
  },
};

async function main() {
  const pairs = all
    ? Object.keys(CHECKS).map((k) => k.split("."))
    : [[story, scenario]];
  for (const [s, c] of pairs) {
    const key = `${s}.${c}`;
    const check = CHECKS[key];
    if (!check) {
      console.error(`fail: unknown scenario ${key}`);
      process.exit(2);
    }
    const summary = await check();
    console.log(`pass ${key}: ${summary}`);
  }
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});