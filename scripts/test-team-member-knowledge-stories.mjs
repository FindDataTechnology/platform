#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// team-builder 故事场景判据：us-tb-member-knowledge-role（建队时为岗位选择知库权限）。
//
// 验收（product-blueprints/team-builder.yaml）：
//   A1 甲岗只读 audience=A，乙岗读写 audience=B；当甲读 B、甲写 A、乙写 B：
//      甲读 B 被拒、甲写 A 被拒、乙写 B 成功（负例对照）。
//   A2 某岗声明的知库权限超出团队授权；保存团队模板 / 建队校验：
//      被拒并指名超出条目（不静默截断）。
//
// 用法：node scripts/test-team-member-knowledge-stories.mjs --story us-tb-member-knowledge-role --scenario A1
//      node scripts/test-team-member-knowledge-stories.mjs --story us-tb-member-knowledge-role --scenario A2
//      node scripts/test-team-member-knowledge-stories.mjs --all

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");

if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-team-member-knowledge-stories.mjs --story <id> --scenario <id> | --all");
  process.exit(0);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-member-knowledge-stories-"));
// 独立探针（非 node --test）：显式声明 SQLite 测试夹具模式（platform-pg-url.js 的独立测试通道）。
process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.KNOWLEDGE_DIR = path.join(tmpRoot, "knowledge");
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const express = (await import("express")).default;
const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const dbModule = await import("../db.js");
const engine = await import("../task-engine.js");
const knowledge = await import("../knowledge-store.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");
const { parseFleetTemplate } = await import("../server/fleet-template.js");
const { provisionFleetFromTemplate } = await import("../server/fleet-provisioner.js");
const { validateBlueprint } = await import("../server/blueprint-validate.js");
const { applyMemberOverrides } = await import("../dsh-profile.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

const OWNER_EMAIL = "owner@example.com";
const LIBRARY_MCP = fileURLToPath(new URL("../server/library-mcp.js", import.meta.url));

const TEAM_KNOWLEDGE = {
  grants: [
    { audience: "A", permissions: ["read"] },
    { audience: "B", permissions: ["read", "write"] },
  ],
};
const JIA = { audience: "A", permissions: ["read"] };
const YI = { audience: "B", permissions: ["read", "write"] };

function manifest({ jia = JIA, yi = YI, team = TEAM_KNOWLEDGE } = {}) {
  return {
    fleet: {
      name: "知库权限团队",
      ...(team ? { knowledge: team } : {}),
      members: [
        {
          ref: "jia",
          title: "甲岗",
          target: { kind: "existing-persona", id: "p1" },
          ...(jia !== undefined ? { knowledge: jia } : {}),
        },
        {
          ref: "yi",
          title: "乙岗",
          target: { kind: "existing-persona", id: "p2" },
          ...(yi !== undefined ? { knowledge: yi } : {}),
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

const LIBRARY_ROW = () => [
  {
    id: "mcp-library",
    name: "@deepseek-ai/dsh-mcp-client",
    config: {
      serverName: "library",
      transport: "stdio",
      command: "node",
      args: ["server/library-mcp.js"],
    },
  },
];

function libraryEnvFor(memberRow) {
  const insert = applyMemberOverrides(LIBRARY_ROW(), {
    memoryToken: null,
    libraryCollections: [],
    libraryProject: "team-knowledge",
    memberKnowledge: memberRow.knowledge,
  });
  const row = insert.find((e) => e?.config?.serverName === "library");
  assert(row?.config?.env, "岗位 patch 应保留 library 行与其 env");
  return row.config.env;
}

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

class McpChild {
  static async start(extraEnv = {}) {
    const child = spawn(process.execPath, [LIBRARY_MCP], {
      env: { ...process.env, ...extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const mcp = new McpChild(child);
    child.stdout.on("data", mcp.#onData);
    child.stderr.on("data", () => {});
    await mcp.call("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "team-member-knowledge-stories", version: "0" },
    });
    await mcp.notify("notifications/initialized", {});
    return mcp;
  }
  #child;
  #buf = "";
  #pending = new Map();
  #nextId = 1;
  constructor(child) {
    this.#child = child;
  }
  #onData = (chunk) => {
    this.#buf += chunk.toString();
    for (;;) {
      const nl = this.#buf.indexOf("\n");
      if (nl < 0) break;
      const line = this.#buf.slice(0, nl);
      this.#buf = this.#buf.slice(nl + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && this.#pending.has(msg.id)) {
        this.#pending.get(msg.id)(msg);
        this.#pending.delete(msg.id);
      }
    }
  };
  call(method, params) {
    return new Promise((resolve) => {
      const id = this.#nextId++;
      this.#pending.set(id, resolve);
      this.#child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  notify(method, params) {
    this.#child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    return Promise.resolve();
  }
  stop() {
    this.#child.kill();
  }
}

const callTool = (mcp, name, args = {}) =>
  mcp.call("tools/call", { name, arguments: args }).then((r) => r.result);

async function knowledgeAcc1() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "a1-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  try {
    // 1) 模板解析 + 建队实化：团队知库授权与逐岗声明原样落库
    const parsed = parseFleetTemplate(manifest());
    assert.equal(parsed.ok, true, `A1: 模板解析失败 ${parsed.error}`);
    assert.deepEqual(parsed.template.knowledge, { grants: TEAM_KNOWLEDGE.grants });

    const out = await provisionFleetFromTemplate({
      packId: "pack-member-knowledge-story-a1",
      version: 1,
      manifest: manifest(),
      ownerEmail: OWNER_EMAIL,
      deps: depsFor(db),
    });
    assert.equal(out.ok, true, `A1: 实化团队失败 ${JSON.stringify(out)}`);
    const fleet = db.getFleet(out.fleet.id);
    assert.deepEqual(fleet.knowledgeGrants, TEAM_KNOWLEDGE.grants, "A1: 团队知库授权应随舰队行落库");
    const members = db.listMembers(fleet.id);
    const jiaRow = members.find((m) => m.ref === "jia");
    const yiRow = members.find((m) => m.ref === "yi");
    assert(jiaRow && yiRow, "A1: 实化后应有甲/乙两岗");
    assert.deepEqual(jiaRow.knowledge, JIA, "A1: 甲岗知库声明应原样落库");
    assert.deepEqual(yiRow.knowledge, YI, "A1: 乙岗知库声明应原样落库");

    // 2) 落库岗位声明 → 成员私有 library MCP env（真实 applyMemberOverrides 桥接）
    const jiaEnv = libraryEnvFor(jiaRow);
    const yiEnv = libraryEnvFor(yiRow);
    assert.equal(jiaEnv.LIBRARY_AUDIENCE, "A");
    assert.equal(jiaEnv.LIBRARY_KNOWLEDGE_PERMISSIONS, "read");
    assert.equal(jiaEnv.LIBRARY_PROJECT_ID, "team-knowledge");
    assert.equal(yiEnv.LIBRARY_AUDIENCE, "B");
    assert.equal(yiEnv.LIBRARY_KNOWLEDGE_PERMISSIONS, "read,write");

    // 3) 真实知识库种子页：audience A / B 各一页
    knowledge.createConcept({
      type: "Note",
      title: "Audience A page",
      body: "A-only knowledge",
      id: "pages/a",
      by: "agent:seed/1",
    });
    knowledge.updateConceptFrontmatter("pages/a", { audience: "A" });
    knowledge.createConcept({
      type: "Note",
      title: "Audience B page",
      body: "B knowledge",
      id: "pages/b",
      by: "agent:seed/1",
    });
    knowledge.updateConceptFrontmatter("pages/b", { audience: "B" });

    // 4) 甲岗（只读 audience=A）起真实 library MCP 子进程
    const jia = await McpChild.start({ ...jiaEnv, LIBRARY_AGENT_ACTOR: "agent:jia/1" });
    try {
      // 负例对照：甲读自己 audience=A 的页面成功
      const readA = await callTool(jia, "read_page", { id: "pages/a" });
      assert.equal(readA.isError, undefined, JSON.stringify(readA));
      assert.match(readA.content[0].text, /A-only knowledge/);

      // 甲读 B → 被拒（按不存在拒绝，不泄露别 audience 有这篇）
      const readB = await callTool(jia, "read_page", { id: "pages/b" });
      assert.equal(readB.isError, true, "A1: 甲读 B 应被拒");
      assert.match(readB.content[0].text, /does not exist/);

      // 甲写 A → 被拒（只有 read 权限）
      const writeA = await callTool(jia, "write_page", {
        id: "pages/a",
        title: "Hijack",
        body: "nope",
      });
      assert.equal(writeA.isError, true, "A1: 甲写 A 应被拒");
      assert.match(writeA.content[0].text, /write denied|permission/);

      // 甲新建页面 → 同样被拒（没有 write）
      const createNew = await callTool(jia, "write_page", {
        id: "pages/jia-new",
        type: "Note",
        title: "New",
        body: "x",
      });
      assert.equal(createNew.isError, true, "A1: 甲新建页应被拒（无 write）");
    } finally {
      jia.stop();
    }
    assert.match(knowledge.getConcept("pages/a").body, /A-only knowledge/, "A1: 甲写 A 被拒后页面内容不应被改写");

    // 5) 乙岗（读写 audience=B）起真实 library MCP 子进程
    const yi = await McpChild.start({ ...yiEnv, LIBRARY_AGENT_ACTOR: "agent:yi/1" });
    try {
      // 乙写 B → 成功
      const writeB = await callTool(yi, "write_page", {
        id: "pages/b",
        title: "Audience B page",
        body: "B updated by yi",
      });
      assert.equal(writeB.isError, undefined, JSON.stringify(writeB));
      assert.match(writeB.content[0].text, /Wrote pages\/b/);
      const readB = await callTool(yi, "read_page", { id: "pages/b" });
      assert.equal(readB.isError, undefined);
      assert.match(readB.content[0].text, /B updated by yi/);

      // 乙新建页自动落在 audience=B，且自己能读回
      const created = await callTool(yi, "write_page", {
        id: "pages/yi-new",
        type: "Note",
        title: "Yi note",
        body: "fresh",
      });
      assert.equal(created.isError, undefined, JSON.stringify(created));
      assert.equal(knowledge.getConcept("pages/yi-new").frontmatter.audience, "B");
      const readNew = await callTool(yi, "read_page", { id: "pages/yi-new" });
      assert.equal(readNew.isError, undefined);
      assert.match(readNew.content[0].text, /fresh/);

      // 乙读/写 A → 被拒（audience 不在岗位声明内）
      const readA = await callTool(yi, "read_page", { id: "pages/a" });
      assert.equal(readA.isError, true, "A1: 乙读 A 应被拒");
      const writeA = await callTool(yi, "write_page", { id: "pages/a", body: "nope" });
      assert.equal(writeA.isError, true, "A1: 乙写 A 应被拒");
    } finally {
      yi.stop();
    }

    return `甲岗只读 audience=A、乙岗读写 audience=B 经真实模板实化 + 真实 SQLite 落库 + 真实 applyMemberOverrides 下发 library MCP env：甲读 A 成功（负例对照）、甲读 B 被拒（不存在）、甲写 A 与新建页被拒且 A 页未变；乙写 B 成功并可读回、新建页自动落 audience=B，乙读/写 A 均被拒`;
  } finally {
    try {
      db.close();
    } catch {
      /* already closed */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function knowledgeAcc2() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "a2-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  let server = null;
  try {
    // 1) 保存团队模板（模板解析）：动作越权 → 逐条点名 write / review，不静默截断
    const overAction = parseFleetTemplate(
      manifest({
        jia: { audience: "A", permissions: ["read", "write", "review"] },
        yi: YI,
      }),
    );
    assert.equal(overAction.ok, false, "A2: 越权动作声明应被拒");
    assert.equal(overAction.code, "team_knowledge_exceeds_team_grant", `A2: code 不符，得 ${overAction.code}`);
    assert.deepEqual(overAction.exceeding, ["permission:A:write", "permission:A:review"]);
    assert.match(overAction.error, /member 'jia'/);
    assert.match(overAction.error, /permission 'write' is not granted for audience 'A'/);
    assert.match(overAction.error, /permission 'review' is not granted for audience 'A'/);
    assert.match(overAction.error, /超出的条目：permission:A:write, permission:A:review/);
    assert.match(overAction.error, /不静默截断/);

    // audience 越权 → 点名 audience 'C'
    const overAudience = parseFleetTemplate(
      manifest({ jia: JIA, yi: { audience: "C", permissions: ["read"] } }),
    );
    assert.equal(overAudience.ok, false, "A2: 越权 audience 声明应被拒");
    assert.equal(overAudience.code, "team_knowledge_exceeds_team_grant");
    assert.deepEqual(overAudience.exceeding, ["audience:C"]);
    assert.match(overAudience.error, /member 'yi'/);
    assert.match(overAudience.error, /audience 'C' is not granted/);
    assert.match(overAudience.error, /超出的条目：audience:C/);
    assert.match(overAudience.error, /不静默截断/);

    // 团队未声明任何授权 → 岗位声明 fail-closed，条目全部点名
    const noTeam = parseFleetTemplate(manifest({ jia: JIA, yi: YI, team: null }));
    assert.equal(noTeam.ok, false, "A2: 团队未授权时岗位声明应 fail-closed");
    assert.equal(noTeam.code, "team_knowledge_exceeds_team_grant");
    assert.deepEqual(noTeam.exceeding, ["audience:A", "permission:A:read"]);
    assert.match(noTeam.error, /no fleet\.knowledge\.grants authorization/);
    assert.match(noTeam.error, /不静默截断/);

    // 2) 保存团队模板（蓝图校验）同样被拒并指名超出条目
    const blueprint = (memberKnowledge) => ({
      kind: "team",
      boundary: { name: "知库权限团队", oneLine: "测试", outOfScope: "" },
      dataSources: [],
      fleet: {
        name: "知库权限团队",
        knowledge: TEAM_KNOWLEDGE,
        members: [
          {
            ref: "jia",
            title: "甲岗",
            target: { kind: "existing-persona", id: "p1" },
            kpiSlots: [],
            knowledge: memberKnowledge,
          },
        ],
      },
      agents: [],
      mcpServers: [],
      monitoring: {},
      acceptance: [],
      board: {},
    });
    const verdictPerm = validateBlueprint(blueprint({ audience: "A", permissions: ["read", "write", "review"] }));
    assert.equal(verdictPerm.ok, false, "A2: 蓝图校验应拒绝越权知库声明");
    const fleetErrPerm = verdictPerm.errors.find((e) => e.entry === "fleet");
    assert(fleetErrPerm, "A2: 蓝图校验应给出 fleet 段错误");
    assert.equal(fleetErrPerm.code, "team_knowledge_exceeds_team_grant");
    assert.match(fleetErrPerm.error, /member 'jia'/);
    assert.match(fleetErrPerm.error, /超出的条目：permission:A:write, permission:A:review/);
    assert.match(fleetErrPerm.error, /不静默截断/);

    const verdictAudience = validateBlueprint(blueprint({ audience: "C", permissions: ["read"] }));
    assert.equal(verdictAudience.ok, false, "A2: 蓝图校验应拒绝越权 audience 声明");
    const fleetErrAudience = verdictAudience.errors.find((e) => e.entry === "fleet");
    assert(fleetErrAudience, "A2: 蓝图校验应给出 fleet 段错误");
    assert.equal(fleetErrAudience.code, "team_knowledge_exceeds_team_grant");
    assert.match(fleetErrAudience.error, /audience 'C' is not granted/);
    assert.match(fleetErrAudience.error, /超出的条目：audience:C/);
    assert.match(fleetErrAudience.error, /不静默截断/);

    // 3) 建队校验：被拒并逐条点名超出条目，不产生任何舰队/岗位行
    const rejected = await provisionFleetFromTemplate({
      packId: "pack-member-knowledge-story-a2-bad",
      version: 1,
      manifest: manifest({
        jia: { audience: "A", permissions: ["read", "write"] },
        yi: YI,
      }),
      ownerEmail: OWNER_EMAIL,
      deps: depsFor(db),
    });
    assert.equal(rejected.ok, false, "A2: 建队校验应拒收越权知库声明");
    assert.equal(rejected.code, "team_knowledge_exceeds_team_grant");
    assert.deepEqual(rejected.exceeding, ["permission:A:write"]);
    assert.match(rejected.error, /member 'jia'/);
    assert.match(rejected.error, /permission 'write' is not granted for audience 'A'/);
    assert.match(rejected.error, /不静默截断/);
    assert.equal(db.listFleets({ ownerEmail: OWNER_EMAIL }).length, 0, "A2: 被拒模板不建队");

    // 4) 真实 HTTP 面：from-template 400 带 code + exceeding；岗位写面同样 400 且不改写/不建行
    dbModule.upsertInstalledPack({
      packId: "pack-member-knowledge-story-a2-bad",
      name: "知库越权模板",
      version: "1.0.0",
      manifest: manifest({
        jia: { audience: "A", permissions: ["read", "write", "review"] },
        yi: YI,
      }),
      report: { agents: [], skills: [] },
    });
    const started = await startHarness(db);
    server = started.server;
    const { call } = started;

    const badHttp = await call("POST", "/api/fleets/from-template", {
      packId: "pack-member-knowledge-story-a2-bad",
    });
    assert.equal(badHttp.status, 400, `A2: from-template 应 400，得 ${badHttp.status}: ${badHttp.text}`);
    assert.equal(badHttp.json.code, "team_knowledge_exceeds_team_grant");
    assert.deepEqual(badHttp.json.exceeding, ["permission:A:write", "permission:A:review"]);
    assert.match(badHttp.json.error, /member 'jia'/);
    assert.match(badHttp.json.error, /超出的条目：permission:A:write, permission:A:review/);
    assert.match(badHttp.json.error, /不静默截断/);
    assert.equal(db.listFleets({ ownerEmail: OWNER_EMAIL }).length, 0, "A2: HTTP from-template 被拒后不建队");

    // 合法模板经 HTTP from-template 建队（对照）
    dbModule.upsertInstalledPack({
      packId: "pack-member-knowledge-story-a2-ok",
      name: "知库权限模板",
      version: "1.0.0",
      manifest: manifest(),
      report: { agents: [], skills: [] },
    });
    const goodHttp = await call("POST", "/api/fleets/from-template", {
      packId: "pack-member-knowledge-story-a2-ok",
    });
    assert.equal(goodHttp.status, 201, `A2: 合法模板 from-template 应 201，得 ${goodHttp.status}: ${goodHttp.text}`);
    const fleetId = goodHttp.json.fleet.id;
    const fleet = db.getFleet(fleetId);
    assert.deepEqual(fleet.knowledgeGrants, TEAM_KNOWLEDGE.grants);
    const jia = db.listMembers(fleetId).find((m) => m.ref === "jia");
    assert.deepEqual(jia.knowledge, JIA);

    // PATCH 岗位写面：越权动作 400 逐条点名，既有声明保持不变
    const badPatch = await call("PATCH", `/api/fleets/${fleetId}/members/${jia.id}`, {
      knowledge: { audience: "A", permissions: ["read", "write"] },
    });
    assert.equal(badPatch.status, 400, `A2: 越权 PATCH 应 400，得 ${badPatch.status}: ${badPatch.text}`);
    assert.equal(badPatch.json.code, "team_knowledge_exceeds_team_grant");
    assert.deepEqual(badPatch.json.exceeding, ["permission:A:write"]);
    assert.match(badPatch.json.error, /permission 'write' is not granted for audience 'A'/);
    assert.match(badPatch.json.error, /不静默截断/);
    assert.deepEqual(db.getMember(jia.id).knowledge, JIA, "A2: 被拒 PATCH 不改写既有知库声明");

    const badPatchAudience = await call("PATCH", `/api/fleets/${fleetId}/members/${jia.id}`, {
      knowledge: { audience: "C", permissions: ["read"] },
    });
    assert.equal(badPatchAudience.status, 400);
    assert.equal(badPatchAudience.json.code, "team_knowledge_exceeds_team_grant");
    assert.deepEqual(badPatchAudience.json.exceeding, ["audience:C"]);
    assert.match(badPatchAudience.json.error, /audience 'C' is not granted/);
    assert.deepEqual(db.getMember(jia.id).knowledge, JIA);

    // POST 新岗位写面：越权 audience 400 逐条点名，不建新岗位行
    const beforeMembers = db.listMembers(fleetId).length;
    const badCreate = await call("POST", `/api/fleets/${fleetId}/members`, {
      title: "丙岗",
      targetKind: "a2a",
      targetId: "a2a:knowledge-story-c",
      knowledge: { audience: "C", permissions: ["read"] },
    });
    assert.equal(badCreate.status, 400, `A2: 越权 POST 应 400，得 ${badCreate.status}: ${badCreate.text}`);
    assert.equal(badCreate.json.code, "team_knowledge_exceeds_team_grant");
    assert.deepEqual(badCreate.json.exceeding, ["audience:C"]);
    assert.match(badCreate.json.error, /audience 'C' is not granted/);
    assert.match(badCreate.json.error, /不静默截断/);
    assert.equal(db.listMembers(fleetId).length, beforeMembers, "A2: 被拒 POST 不建新岗位行");

    return `越权知库声明在模板解析 / 蓝图校验 / 建队校验均返回 team_knowledge_exceeds_team_grant 并逐条点名超出的 audience/permission（超出的条目：permission:A:write, permission:A:review / audience:C；含「不静默截断」），被拒模板不建队；真实 HTTP from-template 400 带 code+exceeding；岗位 PATCH/POST 同样 400 且不改写既有声明、不建新岗位行`;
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
  "us-tb-member-knowledge-role.A1": knowledgeAcc1,
  "us-tb-member-knowledge-role.A2": knowledgeAcc2,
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