#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// yizuo-cluster 故事场景判据（openspec: yizuo-cluster-compose-team-evidence）。
//
// 验收（product-blueprints/yizuo-cluster.yaml · us-yzc-compose-team）：
//   A1: Given 若干可用能力域；When 组建一支带角色的团队；Then 每个成员绑定其能力域与角色；
//       团队可启动并进入值守（on_duty）。真跑能力域目录（site-plaza/capability-domains.json）、
//       纯函数 compose/start 与真实 HTTP 路由（express loopback + sqlite 落盘）。
//   A2: Given 某成员引用的能力域不可用；When 启动团队；Then 明确报该成员配置缺失
//       （member_config_missing，点名成员 id/角色/能力域），不启动残缺团队冒充完整
//       （409、保持 stopped、duty=null、不落部分启动状态）。
//
// 用法：node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-compose-team --scenario A1
//      node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-compose-team --scenario A2
//      node scripts/test-yizuo-cluster-stories.mjs --all

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CAPABILITY_DOMAIN_TEAM_SCHEMA,
  MEMBER_CONFIG_MISSING,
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