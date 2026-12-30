// us-yz-fleet-from-template — 智能体团队按模板实例化并值守。
//
//   A1: Given 某 pack 带 fleet 模板段（server/fleet-template.js 单一解析器校验
//       members/ref 树/cadence/orchestration）；When 实例化该模板；Then 团队按模板
//       成员与编排成立并进入值守（cron 节奏按模板 cadence）。
//   A2: Given 模板的 ref 树存在环或 cron 不可解析；When 预校验该模板；Then 实例化
//       被拒并指出是哪条边/哪个 cron；不成立半支团队。
//
// Real path: real express loopback route + real installed pack + real SQLite
// fleet DB + real cron/task cell (temp store). No hand-shaped member or job rows.

import assert from "node:assert/strict";
import { test, beforeEach, after } from "node:test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";
import Database from "better-sqlite3";
import cronParser from "cron-parser";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-from-template-"));
const ENV_KEYS = [
  "FACET_WORK_STORE_URL",
  "FACET_ROOT",
  "CRON_STORAGE_PATH",
  "FACET_WORK_STORE_BACKEND",
  "FACET_WORK_LOG",
  "FACET_WORK_TICK_MS",
  "DB_PATH",
  "PLATFORM_DATA_DIR",
  "DSH_HOME",
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
delete process.env.FACET_WORK_STORE_URL;
process.env.FACET_ROOT = path.join(tmpRoot, "facet");
process.env.CRON_STORAGE_PATH = path.join(tmpRoot, "cron-store");
process.env.FACET_WORK_STORE_BACKEND = "sqlite";
process.env.FACET_WORK_LOG = "0";
process.env.FACET_WORK_TICK_MS = "60000";
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const dbModule = await import("../db.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");
const { parseFleetTemplate } = await import("../server/fleet-template.js");
const { resetFacetWorkCellForTests } = await import("../server/facet-work-cell.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
await cron.initCron({
  broadcast: () => {},
  runJobTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

const PACK_ID = "pack_fleet_tpl";
const OWNER = { email: "owner-template@test", groups: [] };

let fleetDb;
let fleetFile;
let fleetSeq = 0;
let server;
let base;

function packManifest() {
  return {
    name: "舰队模板样板包",
    description: "fleet template fixture",
    agents: [
      { id: "tpl-ceo", name: "CEO", persona: "主持晨会" },
      { id: "tpl-ops", name: "值守岗", persona: "巡检报数" },
      { id: "tpl-market", name: "市场岗", persona: "市场分析" },
    ],
    fleet: {
      name: "样板值守队",
      members: [
        {
          ref: "ceo",
          title: "CEO",
          parentRef: null,
          target: { kind: "pack-preset", packId: PACK_ID, presetId: "tpl-ceo" },
          kpiSlots: [{ key: "plan", label: "今日计划" }],
          cadence: { cron: "0 9 * * *", tz: "Asia/Shanghai", promptTemplate: "主持晨会并汇总 {{fleetContext}}" },
        },
        {
          ref: "ops",
          title: "值守岗",
          parentRef: "ceo",
          target: { kind: "pack-preset", packId: PACK_ID, presetId: "tpl-ops" },
          cadence: { cron: "30 9 * * *", tz: "Asia/Shanghai", promptTemplate: "巡检并报数" },
        },
        {
          ref: "market",
          title: "市场岗",
          parentRef: "ceo",
          target: { kind: "pack-preset", packId: PACK_ID, presetId: "tpl-market" },
          cadence: null,
        },
      ],
      orchestration: { edges: [{ kind: "dispatch", from: "ceo", to: "ops" }] },
    },
  };
}

function seedPack(manifest) {
  try {
    dbModule.deleteInstalledPack(PACK_ID);
  } catch {
    /* not present */
  }
  dbModule.upsertInstalledPack({
    packId: PACK_ID,
    name: manifest.name,
    version: "1.0.0",
    manifest,
    report: {
      agents: manifest.agents.map((a) => ({ id: a.id, status: "installed" })),
      skills: [],
    },
  });
}

async function call(method, p, { body } = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      "x-test-user": OWNER.email,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, text, json };
}

function memberRowCount() {
  const raw = new Database(fleetFile, { readonly: true });
  try {
    return raw.prepare("SELECT COUNT(*) AS n FROM fleet_members").get().n;
  } finally {
    raw.close();
  }
}

beforeEach(() => {
  fleetSeq += 1;
  fleetFile = path.join(tmpRoot, `fleets-${fleetSeq}.db`);
  fleetDb = createFleetDatabase({ file: fleetFile });
  setFleetDatabase(fleetDb);
  seedPack(packManifest());
});

async function boot() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const email = req.headers["x-test-user"];
    req.user = email ? { email: String(email), groups: [] } : null;
    next();
  });
  createFleetRoutes(app, {
    authEnabled: true,
    cellUserEmail: OWNER.email,
    fleetTargetResolver: (m) => ({
      alive: !!m?.targetId && m.targetId !== "ghost",
      label: m?.targetId ?? null,
      clusterName: null,
    }),
  });
  const s = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  return { server: s, base: `http://127.0.0.1:${s.address().port}` };
}

({ server, base } = await boot());

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  cron.shutdown();
  await resetFacetWorkCellForTests();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test("A1: 模板实例化后团队成员/编排成立并进入值守（cron 节奏按模板 cadence）", async () => {
  const created = await call("POST", "/api/fleets/from-template", { body: { packId: PACK_ID } });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.ok, true, created.text);
  const fleetId = created.json.fleet.id;
  assert.equal(created.json.fleet.state, "paused", "安装不自动开跑：出生全暂停，等负责人确认启动");
  assert.equal(created.json.fleet.name, "样板值守队");
  assert.equal(created.json.fleet.sourceTemplate.packId, PACK_ID);
  assert.deepEqual(created.json.missing, [], "模板成员 target 全部解析到已装包 preset");
  assert.deepEqual(created.json.conflicts, []);

  // 成员/角色/ref 树/cadence 按模板成立。
  const members = fleetDb.listMembers(fleetId);
  assert.equal(members.length, 3, "按模板成员数成立三个岗位");
  const ceo = members.find((m) => m.ref === "ceo");
  const ops = members.find((m) => m.ref === "ops");
  const market = members.find((m) => m.ref === "market");
  assert.ok(ceo && ops && market, "模板三个 ref 都落库为岗位");
  assert.equal(created.json.memberIdByRef.ceo, ceo.id);
  assert.equal(created.json.memberIdByRef.ops, ops.id);
  assert.equal(created.json.memberIdByRef.market, market.id);

  assert.equal(ceo.title, "CEO");
  assert.equal(ceo.parentId, null);
  assert.equal(ceo.targetKind, "persona");
  assert.equal(ceo.targetId, "tpl-ceo");
  assert.deepEqual(ceo.kpiSlots, [{ key: "plan", label: "今日计划" }]);
  assert.equal(ceo.cadence.cron, "0 9 * * *");
  assert.equal(ceo.cadence.tz, "Asia/Shanghai");
  assert.equal(ceo.cadence.promptTemplate, "主持晨会并汇总 {{fleetContext}}");
  assert.equal(ceo.cadence.enabled, false, "出生全暂停：岗位节奏随舰队停放");

  assert.equal(ops.title, "值守岗");
  assert.equal(ops.parentId, ceo.id, "ref 树 parentRef 落成 parentId");
  assert.equal(ops.targetId, "tpl-ops");
  assert.equal(ops.cadence.cron, "30 9 * * *");
  assert.equal(ops.cadence.enabled, false);

  assert.equal(market.parentId, ceo.id);
  assert.equal(market.cadence, null, "无 cadence 的岗位如实保持被动岗");

  // 编排 ref→成员 id 重写并落库。
  const fleet = fleetDb.getFleet(fleetId);
  assert.equal(fleet.orchestration?.edges?.length, 1, "模板 orchestration 编排随团队落地");
  const edge = fleet.orchestration.edges[0];
  assert.equal(edge.kind, "dispatch");
  assert.equal(edge.from, ceo.id, "编排 from 已从 ref 重写为成员 id");
  assert.equal(edge.to, ops.id, "编排 to 已从 ref 重写为成员 id");

  // 暂停态：值守任务已存在但停放，未进入值守。
  const jobsBefore = cron.listJobs().filter((j) => j?.sourceTag?.fleetId === fleetId);
  assert.equal(jobsBefore.length, 2, "两个有 cadence 的岗位各一条值守任务，被动岗不物化");
  assert.equal(jobsBefore.every((j) => j.paused === true), true, "出生停放：任务 paused");

  // 负责人确认启动 → 按模板 cadence 物化/恢复值守任务，岗位进入 on_duty。
  const expectedCeoNextBefore = cronParser.parseExpression("0 9 * * *", { tz: "Asia/Shanghai" }).next().toDate().getTime();
  const started = await call("POST", `/api/fleets/${fleetId}/start`);
  assert.equal(started.status, 200, started.text);
  assert.equal(started.json.fleet.state, "active");
  const activeMembers = fleetDb.listMembers(fleetId);
  assert.equal(activeMembers.find((m) => m.id === ceo.id).cadence.enabled, true);
  assert.equal(activeMembers.find((m) => m.id === ops.id).cadence.enabled, true);
  assert.equal(activeMembers.find((m) => m.id === market.id).cadence, null);

  const jobs = cron.listJobs().filter((j) => j?.sourceTag?.fleetId === fleetId && j.trigger === "schedule");
  assert.equal(jobs.length, 2);
  const ceoJob = jobs.find((j) => j.sourceTag.memberId === ceo.id);
  const opsJob = jobs.find((j) => j.sourceTag.memberId === ops.id);
  assert.ok(ceoJob && opsJob, "两个 cadence 岗位各有真实物化任务");

  assert.equal(ceoJob.cron, "0 9 * * *", "任务节奏 = 模板 cadence cron");
  assert.equal(ceoJob.tz, "Asia/Shanghai", "任务时区 = 模板 cadence tz");
  assert.equal(ceoJob.prompt, "主持晨会并汇总 {{fleetContext}}", "任务 prompt = 模板 cadence promptTemplate");
  assert.equal(ceoJob.paused, false, "启动后值守任务处于运行态");
  assert.ok(ceoJob.nextRun, "物化后的值守任务带真实 nextRun");
  const expectedCeoNextAfter = cronParser.parseExpression("0 9 * * *", { tz: "Asia/Shanghai" }).next().toDate().getTime();
  const ceoNextMs = Date.parse(ceoJob.nextRun);
  assert.ok(
    ceoNextMs === expectedCeoNextBefore || ceoNextMs === expectedCeoNextAfter,
    `nextRun ${ceoJob.nextRun} 必须按模板 cadence 计算`,
  );

  assert.equal(opsJob.cron, "30 9 * * *");
  assert.equal(opsJob.tz, "Asia/Shanghai");
  assert.equal(opsJob.prompt, "巡检并报数");
  assert.equal(opsJob.paused, false);
  assert.ok(opsJob.nextRun, "第二个值守岗位同样按自己的 cadence 物化");

  // 读面：岗位状态为 on_duty（值守中），被动岗保持 passive 不冒充值守。
  const detail = await call("GET", `/api/fleets/${fleetId}`);
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.json.statusCounts.on_duty, 2, "两个按 cadence 值守的岗位进入 on_duty");
  assert.equal(detail.json.statusCounts.passive, 1, "无 cadence 岗位为 passive");
  const ceoView = detail.json.members.find((m) => m.id === ceo.id);
  const opsView = detail.json.members.find((m) => m.id === ops.id);
  assert.equal(ceoView.status, "on_duty");
  assert.equal(ceoView.evidence.nextRunAt, ceoJob.nextRun, "岗位下次触发时间 = 物化任务 nextRun");
  assert.equal(ceoView.cadence.enabled, true);
  assert.equal(opsView.status, "on_duty");
  assert.equal(opsView.evidence.nextRunAt, opsJob.nextRun);
});

test("A2: ref 树成环或 cron 不可解析时预校验与实例化均拒收并指出边/cron，不成立半支团队", async () => {
  // ── 情形一：parentRef 树成环（alpha → beta → alpha） ──
  const cyclicManifest = {
    ...packManifest(),
    fleet: {
      name: "成环模板",
      members: [
        {
          ref: "alpha",
          title: "甲",
          parentRef: "beta",
          target: { kind: "existing-persona", id: "p-alpha" },
          cadence: { cron: "0 9 * * *", tz: "Asia/Shanghai", promptTemplate: "甲报数" },
        },
        {
          ref: "beta",
          title: "乙",
          parentRef: "alpha",
          target: { kind: "existing-persona", id: "p-beta" },
          cadence: { cron: "0 10 * * *", tz: "Asia/Shanghai", promptTemplate: "乙报数" },
        },
      ],
    },
  };
  const preCycle = parseFleetTemplate(cyclicManifest);
  assert.equal(preCycle.ok, false, "预校验必须拒收成环模板");
  assert.equal(preCycle.code, "handoff_cycle");
  assert.match(preCycle.error, /member '(alpha|beta)' parentRef '(beta|alpha)' chain forms a cycle/, "预校验错误点名是哪条 parentRef 边");

  seedPack(cyclicManifest);
  const jobsBeforeCycle = cron.listJobs().length;
  const refusedCycle = await call("POST", "/api/fleets/from-template", { body: { packId: PACK_ID } });
  assert.equal(refusedCycle.status, 400, refusedCycle.text);
  assert.match(refusedCycle.json.error, /cycle/, "实例化被拒并给出成环原因");
  assert.match(refusedCycle.json.error, /member '(alpha|beta)' parentRef '(beta|alpha)'/, "错误指出是哪条边");
  assert.equal(fleetDb.listFleets().length, 0, "环模板被拒后无舰队行（不成立半支团队）");
  assert.equal(memberRowCount(), 0, "环模板被拒后无岗位行（不成立半支团队）");
  assert.equal(cron.listJobs().length, jobsBeforeCycle, "环模板被拒后不物化任何值守任务");

  // ── 情形二：第二个岗位的 cron 不可解析 ──
  const badCronExpr = "61 * * * *";
  const badCronManifest = {
    ...packManifest(),
    fleet: {
      name: "坏节奏模板",
      members: [
        {
          ref: "alpha",
          title: "甲",
          parentRef: null,
          target: { kind: "existing-persona", id: "p-alpha" },
          cadence: { cron: "0 9 * * *", tz: "Asia/Shanghai", promptTemplate: "甲报数" },
        },
        {
          ref: "beta",
          title: "乙",
          parentRef: "alpha",
          target: { kind: "existing-persona", id: "p-beta" },
          cadence: { cron: badCronExpr, tz: "Asia/Shanghai", promptTemplate: "乙报数" },
        },
      ],
    },
  };
  const preCron = parseFleetTemplate(badCronManifest);
  assert.equal(preCron.ok, false, "预校验必须拒收坏 cron 模板");
  assert.match(preCron.error, /member 'beta'/, "预校验错误点名是哪个岗位的 cadence");
  assert.ok(preCron.error.includes(badCronExpr), `预校验错误指出是哪个 cron：${preCron.error}`);
  assert.match(preCron.error, /invalid cron expression/);

  seedPack(badCronManifest);
  const jobsBeforeCron = cron.listJobs().length;
  const refusedCron = await call("POST", "/api/fleets/from-template", { body: { packId: PACK_ID } });
  assert.equal(refusedCron.status, 400, refusedCron.text);
  assert.match(refusedCron.json.error, /member 'beta'/, "实例化被拒并点名坏 cron 所在岗位");
  assert.ok(refusedCron.json.error.includes(badCronExpr), "实例化被拒并指出不可解析的 cron");
  assert.equal(fleetDb.listFleets().length, 0, "坏 cron 模板被拒后无舰队行（不成立半支团队）");
  assert.equal(memberRowCount(), 0, "坏 cron 模板被拒后无岗位行（不成立半支团队）");
  assert.equal(cron.listJobs().length, jobsBeforeCron, "坏 cron 模板被拒后不物化任何值守任务");
});
