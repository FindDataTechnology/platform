#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// team-builder 故事场景判据：us-tb-member-memory-choice（建队时为岗位选择永忆与记忆机制）。
//
// 验收（product-blueprints/team-builder.yaml）：
//   A1 模板两岗分别声明不同记忆范围——甲=专属区（member/own/private），乙=pack 共享只读
//      （fleet/shared/none）；实化团队并各自触发一轮：甲只召回自己专属区与声明范围；
//      乙读 pack 共享成功、读甲的专属区被拒并留下决策记录。
//   A2 某岗声明了未知的 memory store 或越出团队授权的 scope：保存团队模板 / 建队校验
//      拒绝并指名岗位与字段（fail-closed），不静默降级成默认记忆机制。
//
// 用法：node scripts/test-team-member-memory-stories.mjs --story us-tb-member-memory-choice --scenario A1
//      node scripts/test-team-member-memory-stories.mjs --story us-tb-member-memory-choice --scenario A2
//      node scripts/test-team-member-memory-stories.mjs --all

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");

if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-team-member-memory-stories.mjs --story <id> --scenario <id> | --all");
  process.exit(0);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-member-memory-stories-"));
// 独立探针（非 node --test）：显式声明 SQLite 测试夹具模式（platform-pg-url.js 的独立测试通道）。
process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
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
const { runMemberMemoryTurn } = await import("../server/member-memory.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

const OWNER_EMAIL = "owner@example.com";

const TEAM_MEMORY = {
  grants: {
    stores: ["member", "fleet"],
    scopes: ["own", "shared"],
    writeAuthorities: ["private", "none"],
  },
};
const JIA = {
  store: { home: "member" },
  read: { scope: "own" },
  write: { authority: "private" },
  guidance: "甲只记本岗专属区。",
};
const YI = {
  store: { home: "fleet" },
  read: { scope: "shared" },
  write: { authority: "none" },
  guidance: "乙只读 pack 共享。",
};

function manifest({ jia = JIA, yi = YI, team = TEAM_MEMORY } = {}) {
  return {
    fleet: {
      name: "记忆机制团队",
      ...(team ? { memory: team } : {}),
      members: [
        {
          ref: "jia",
          title: "甲岗",
          target: { kind: "existing-persona", id: "p1" },
          ...(jia !== undefined ? { memory: jia } : {}),
        },
        {
          ref: "yi",
          title: "乙岗",
          target: { kind: "existing-persona", id: "p2" },
          ...(yi !== undefined ? { memory: yi } : {}),
        },
      ],
    },
  };
}

const depsFor = (db) => ({
  db,
  resolveExisting: () => true,
  catalogAgentIds: () => new Set(),
  reconcile: async () => {},
  syncMemoryPolicy: async () => ({ ok: true }),
});

async function startHarness(db) {
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { email: OWNER_EMAIL, groups: [] };
    next();
  });
  createFleetRoutes(app, {
    authEnabled: false,
    cellUserEmail: OWNER_EMAIL,
    fleetTargetResolver: () => ({ alive: true, label: "persona" }),
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON body */
    }
    return { status: res.status, text, json };
  };
  return { server, call };
}

async function memberMemoryAcc1() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "a1-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  let server = null;
  try {
    const out = await provisionFleetFromTemplate({
      packId: "pack-member-memory-story-a1",
      version: 1,
      manifest: manifest(),
      ownerEmail: OWNER_EMAIL,
      deps: depsFor(db),
    });
    assert(out.ok === true, `A1: 实化团队失败 ${JSON.stringify(out)}`);
    const fleet = db.getFleet(out.fleet.id);
    assert(fleet && fleet.memoryGrants, "A1: 团队记忆授权应随舰队落库");
    assert.deepEqual(fleet.memoryGrants, TEAM_MEMORY.grants, "A1: fleet.memoryGrants 与模板授权一致");
    const members = db.listMembers(fleet.id);
    const jia = members.find((m) => m.ref === "jia");
    const yi = members.find((m) => m.ref === "yi");
    assert(jia && yi, "A1: 实化后应有甲/乙两岗");
    assert.deepEqual(jia.memory, JIA, "A1: 甲岗 memory 声明应原样落库");
    assert.deepEqual(yi.memory, YI, "A1: 乙岗 memory 声明应原样落库");

    const nsJia = { own: `d/${fleet.id}/${jia.id}`, shared: `d/${fleet.id}/shared`, person: `u/${fleet.ownerEmail}` };
    const nsYi = { own: `d/${fleet.id}/${yi.id}` };
    const pages = [
      { id: "jia-own", namespace: nsJia.own, text: "甲专属区" },
      { id: "yi-own", namespace: nsYi.own, text: "乙专属区" },
      { id: "shared", namespace: nsJia.shared, text: "pack 共享" },
      { id: "person", namespace: nsJia.person, text: "全库" },
    ];

    // 甲触发一轮：只召回自己专属区（shared / 兄弟专属区 / 全库都不该进来）
    const jiaTurn = await runMemberMemoryTurn({ db, fleet, member: jia, pages });
    assert(jiaTurn.recall.scope === "own", `A1: 甲 recall.scope 应为 own，得 ${jiaTurn.recall.scope}`);
    assert.deepEqual(
      jiaTurn.recall.pages.map((p) => p.id),
      ["jia-own"],
      `A1: 甲只召回自己专属区与声明范围，得 ${JSON.stringify(jiaTurn.recall.pages.map((p) => p.id))}`,
    );
    assert(jiaTurn.recall.dropped === 3, `A1: 甲应过滤掉 3 页范围外记忆，得 ${jiaTurn.recall.dropped}`);

    // 乙触发一轮：召回 pack 共享；读共享成功、读甲专属区被拒、写共享被拒（只读）
    const yiTurn = await runMemberMemoryTurn({
      db,
      fleet,
      member: yi,
      pages,
      requests: [
        { action: "read", targetNamespace: nsJia.shared },
        { action: "read", targetNamespace: nsJia.own },
        { action: "write", targetNamespace: nsJia.shared },
      ],
    });
    assert(yiTurn.recall.scope === "shared", `A1: 乙 recall.scope 应为 shared，得 ${yiTurn.recall.scope}`);
    assert.deepEqual(
      yiTurn.recall.pages.map((p) => p.id),
      ["shared"],
      `A1: 乙只召回 pack 共享，得 ${JSON.stringify(yiTurn.recall.pages.map((p) => p.id))}`,
    );
    assert(yiTurn.accesses[0].allowed === true && yiTurn.accesses[0].layer === "shared", "A1: 乙读 pack 共享应成功");
    assert(
      yiTurn.accesses[1].allowed === false && yiTurn.accesses[1].reason === "sibling_own_memory_forbidden",
      `A1: 乙读甲专属区应被拒，得 ${JSON.stringify(yiTurn.accesses[1])}`,
    );
    assert(
      yiTurn.accesses[2].allowed === false && yiTurn.accesses[2].reason === "member_memory_read_only",
      `A1: 乙只读声明下写 pack 共享应被拒，得 ${JSON.stringify(yiTurn.accesses[2])}`,
    );

    // 真实 HTTP 读面：生效机制 + 决策记录回查
    const started = await startHarness(db);
    server = started.server;
    const { call } = started;
    const jiaView = await call("GET", `/api/fleets/${fleet.id}/members/${jia.id}/memory`);
    assert(jiaView.status === 200, `A1: GET 甲 memory 状态 ${jiaView.status}: ${jiaView.text}`);
    assert(
      jiaView.json.effective.storeHome === "member" &&
        jiaView.json.effective.readScope === "own" &&
        jiaView.json.effective.writeAuthority === "private",
      `A1: 甲生效机制应为 member/own/private，得 ${JSON.stringify(jiaView.json.effective)}`,
    );
    assert(jiaView.json.namespaces.own === nsJia.own, `A1: 甲专属区命名空间 ${jiaView.json.namespaces.own}`);
    const yiView = await call("GET", `/api/fleets/${fleet.id}/members/${yi.id}/memory`);
    assert(yiView.status === 200, `A1: GET 乙 memory 状态 ${yiView.status}: ${yiView.text}`);
    assert(
      yiView.json.effective.storeHome === "fleet" &&
        yiView.json.effective.readScope === "shared" &&
        yiView.json.effective.writeAuthority === "none",
      `A1: 乙生效机制应为 fleet/shared/none，得 ${JSON.stringify(yiView.json.effective)}`,
    );

    const decisions = await call("GET", `/api/fleets/${fleet.id}/members/${yi.id}/memory/decisions`);
    assert(decisions.status === 200, `A1: GET 乙 decisions 状态 ${decisions.status}: ${decisions.text}`);
    const denied = decisions.json.decisions.find((d) => d.action === "read" && d.target === nsJia.own);
    assert(denied, "A1: 乙读甲专属区被拒后应留下决策记录");
    assert(denied.verdict === "deny", `A1: 决策 verdict 应为 deny，得 ${denied.verdict}`);
    assert(denied.reason === "sibling_own_memory_forbidden", `A1: 决策 reason 应为 sibling_own_memory_forbidden，得 ${denied.reason}`);
    assert(denied.layer === "other_member_own", `A1: 决策 layer 应为 other_member_own，得 ${denied.layer}`);

    return `两岗实化（甲 member/own/private、乙 fleet/shared/none）各自触发一轮：甲 4 页只召回 jia-own；乙读 pack 共享成功、读甲专属区被拒（sibling_own_memory_forbidden，layer=other_member_own）并落决策记录，HTTP 生效机制与决策回查一致`;
  } finally {
    if (server) await new Promise((r) => server.close(r));
    try {
      db.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function memberMemoryAcc2() {
  // 模板解析 fail-closed：未知 store 指名岗位与字段
  const badStore = parseFleetTemplate(
    manifest({ jia: { store: { home: "moon-store" }, read: { scope: "own" } }, yi: YI }),
  );
  assert(badStore.ok === false, "A2: 未知 memory store 应被拒");
  assert(badStore.code === "fleet_member_memory_invalid", `A2: 未知 store code 应为 fleet_member_memory_invalid，得 ${badStore.code}`);
  assert(/member 'jia'/.test(badStore.error), `A2: 未知 store 错误应指名岗位 jia，得 ${badStore.error}`);
  assert(/memory\.store\.home/.test(badStore.error), `A2: 未知 store 错误应指名字段 memory.store.home，得 ${badStore.error}`);
  assert(/moon-store/.test(badStore.error), `A2: 未知 store 错误应带出非法值 moon-store，得 ${badStore.error}`);

  // 未知 scope 文本同样拒收
  const badScope = parseFleetTemplate(manifest({ jia: JIA, yi: { ...YI, read: { scope: "chaos" } } }));
  assert(badScope.ok === false && badScope.code === "fleet_member_memory_invalid", `A2: 未知 scope 应被拒，得 ${JSON.stringify(badScope)}`);
  assert(/member 'yi'/.test(badScope.error) && /memory\.read\.scope/.test(badScope.error), `A2: 未知 scope 应指名岗位与字段，得 ${badScope.error}`);

  // 越出团队授权 scope：拒收并指名岗位与字段，不静默降级
  const overScope = parseFleetTemplate(manifest({ jia: { ...JIA, read: { scope: "person" } }, yi: YI }));
  assert(overScope.ok === false, "A2: 越出团队授权的 scope 应被拒");
  assert(
    overScope.code === "team_memory_exceeds_team_grant",
    `A2: 超授权 code 应为 team_memory_exceeds_team_grant，得 ${overScope.code}`,
  );
  assert(/member 'jia'/.test(overScope.error), `A2: 超授权错误应指名岗位 jia，得 ${overScope.error}`);
  assert(/memory\.read\.scope 'person'/.test(overScope.error), `A2: 超授权错误应指名字段与值，得 ${overScope.error}`);
  assert(/不静默降级/.test(overScope.error), `A2: 错误口径应声明不静默降级，得 ${overScope.error}`);
  assert.deepEqual(overScope.exceeding, ["memory.read.scope:person"], `A2: exceeding 应列出越权字段，得 ${JSON.stringify(overScope.exceeding)}`);

  const dir = fs.mkdtempSync(path.join(tmpRoot, "a2-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  let server = null;
  try {
    // 建队校验 fail-closed：被拒模板不产生舰队行
    const rejected = await provisionFleetFromTemplate({
      packId: "pack-member-memory-story-a2-bad",
      version: 1,
      manifest: manifest({ jia: { ...JIA, read: { scope: "person" } }, yi: YI }),
      ownerEmail: OWNER_EMAIL,
      deps: depsFor(db),
    });
    assert(rejected.ok === false && rejected.code === "team_memory_exceeds_team_grant", `A2: 建队校验应拒收，得 ${JSON.stringify(rejected)}`);
    assert(
      /member 'jia'/.test(rejected.error) && /memory\.read\.scope 'person'/.test(rejected.error),
      `A2: 建队拒绝应指名岗位与字段，得 ${rejected.error}`,
    );
    assert(db.listFleets({ ownerEmail: OWNER_EMAIL }).length === 0, "A2: 被拒模板不建队");

    // 合法团队 + 真实 HTTP 写面（保存/修改岗位记忆机制）
    const out = await provisionFleetFromTemplate({
      packId: "pack-member-memory-story-a2-ok",
      version: 1,
      manifest: manifest(),
      ownerEmail: OWNER_EMAIL,
      deps: depsFor(db),
    });
    assert(out.ok === true, `A2: 合法模板实化失败 ${JSON.stringify(out)}`);
    const fleet = db.getFleet(out.fleet.id);
    const jia = db.listMembers(fleet.id).find((m) => m.ref === "jia");
    assert(jia, "A2: 合法团队应有甲岗");

    const started = await startHarness(db);
    server = started.server;
    const { call } = started;

    const badPatch = await call("PATCH", `/api/fleets/${fleet.id}/members/${jia.id}`, {
      memory: { store: { home: "unknown-store" }, read: { scope: "own" } },
    });
    assert(badPatch.status === 400, `A2: 未知 store PATCH 应 400，得 ${badPatch.status}: ${badPatch.text}`);
    assert(badPatch.json.code === "fleet_member_memory_invalid", `A2: 未知 store PATCH code，得 ${badPatch.json.code}`);
    assert(
      /member 'jia'/.test(badPatch.json.error) && /memory\.store\.home/.test(badPatch.json.error),
      `A2: 未知 store PATCH 应指名岗位与字段，得 ${badPatch.json.error}`,
    );

    const overPatch = await call("PATCH", `/api/fleets/${fleet.id}/members/${jia.id}`, {
      memory: { store: { home: "member" }, read: { scope: "person" } },
    });
    assert(overPatch.status === 400, `A2: 超授权 scope PATCH 应 400，得 ${overPatch.status}: ${overPatch.text}`);
    assert(overPatch.json.code === "team_memory_exceeds_team_grant", `A2: 超授权 PATCH code，得 ${overPatch.json.code}`);
    assert(
      /member 'jia'/.test(overPatch.json.error) && /memory\.read\.scope 'person'/.test(overPatch.json.error),
      `A2: 超授权 PATCH 应指名岗位与字段，得 ${overPatch.json.error}`,
    );
    assert.deepEqual(db.getMember(jia.id).memory, JIA, "A2: 被拒 PATCH 不改写既有声明（不静默降级成默认机制）");

    return `未知 store/scope 与越出团队授权的声明在模板解析与建队校验均被拒（fleet_member_memory_invalid / team_memory_exceeds_team_grant，点名 member 'jia' 与 memory.store.home / memory.read.scope 'person'，不静默降级），被拒模板不建队；HTTP PATCH 写面同样 400 且既有声明保持不变`;
  } finally {
    if (server) await new Promise((r) => server.close(r));
    try {
      db.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const CHECKS = {
  "us-tb-member-memory-choice.A1": memberMemoryAcc1,
  "us-tb-member-memory-choice.A2": memberMemoryAcc2,
};

let exitCode = 0;
async function cleanup() {
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

if (all) {
  let failed = false;
  for (const [key, check] of Object.entries(CHECKS)) {
    const [s, sc] = key.split(".");
    try {
      const detail = await check();
      console.log(`pass ${s}.${sc}: ${detail}`);
    } catch (err) {
      failed = true;
      console.error(err?.message || String(err));
    }
  }
  exitCode = failed ? 1 : 0;
} else {
  const check = CHECKS[`${story}.${scenario}`];
  if (!check) {
    console.error(`fail: unknown scenario ${story}.${scenario}`);
    await cleanup();
    process.exit(2);
  }
  try {
    const detail = await check();
    console.log(`pass ${story}.${scenario}: ${detail}`);
  } catch (err) {
    console.error(err?.message || String(err));
    exitCode = 1;
  }
}

await cleanup();
process.exit(exitCode);