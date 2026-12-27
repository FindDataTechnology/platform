// team-builder story us-tb-member-knowledge-role tests:
// A1 甲岗只读 audience=A，乙岗读写 audience=B：甲读 B 被拒、甲写 A 被拒、
//    乙写 B 成功（负例对照：甲读 A 成功）— 纯裁决 + 真起 library MCP 子进程。
// A2 岗位声明的知库权限超出团队授权：保存团队模板/建队校验被拒并逐条指名
//    超出条目（不静默截断）— 模板解析 + 建队实化 + 导出 round-trip。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  normalizeMemberKnowledge,
  normalizeTeamKnowledgeGrants,
  evaluateMemberKnowledgeAccess,
  memberKnowledgeEnv,
  parseMemberKnowledgeEnv,
} from "../lib/team-knowledge.js";

// Env must be set BEFORE the modules that bind PLATFORM_DATA_DIR / DB_PATH are
// evaluated (static imports are hoisted). Keep these dynamic and after the
// assignments so the isolated dir is what paths.js/db.js actually bind to.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-role-mcp-"));
process.env.PLATFORM_DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, "app.db");
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");

const { parseFleetTemplate, exportFleetToTemplate } = await import("../server/fleet-template.js");
const { provisionFleetFromTemplate } = await import("../server/fleet-provisioner.js");
const { createFleetDatabase } = await import("../server/routes/fleets-db.js");
const { applyMemberOverrides } = await import("../dsh-profile.js");
const db = await import("../db.js");
const store = await import("../knowledge-store.js");
await db.initDb();

const TEAM_KNOWLEDGE = {
  grants: [
    { audience: "A", permissions: ["read"] },
    { audience: "B", permissions: ["read", "write"] },
  ],
};

function manifest({ jia, yi, team = TEAM_KNOWLEDGE } = {}) {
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

const JIA = { audience: "A", permissions: ["read"] };
const YI = { audience: "B", permissions: ["read", "write"] };

test("A1 pure: 甲只读 A、乙读写 B 的裁决（含负例对照）", () => {
  const jia = normalizeMemberKnowledge(JIA, "jia").knowledge;
  const yi = normalizeMemberKnowledge(YI, "yi").knowledge;

  // 负例对照：甲读 A 成功
  assert.equal(evaluateMemberKnowledgeAccess(jia, { audience: "A", action: "read" }).allowed, true);
  // 甲读 B 被拒（audience 不在岗位声明内）
  const readB = evaluateMemberKnowledgeAccess(jia, { audience: "B", action: "read" });
  assert.equal(readB.allowed, false);
  assert.equal(readB.reason, "audience_out_of_scope");
  // 甲写 A 被拒（动作未授予）
  const writeA = evaluateMemberKnowledgeAccess(jia, { audience: "A", action: "write" });
  assert.equal(writeA.allowed, false);
  assert.equal(writeA.reason, "action_not_granted");
  // 乙写 B 成功
  assert.equal(evaluateMemberKnowledgeAccess(yi, { audience: "B", action: "write" }).allowed, true);
  // 乙也没有 A 或 review 的权限（只收窄）
  assert.equal(evaluateMemberKnowledgeAccess(yi, { audience: "A", action: "read" }).allowed, false);
  assert.equal(evaluateMemberKnowledgeAccess(yi, { audience: "B", action: "review" }).allowed, false);
  // 未知动作 / 无 audience fail-closed
  assert.equal(evaluateMemberKnowledgeAccess(yi, { audience: "B", action: "delete" }).allowed, false);
  assert.equal(evaluateMemberKnowledgeAccess(yi, { audience: null, action: "read" }).allowed, false);
  assert.equal(evaluateMemberKnowledgeAccess(null, { audience: "B", action: "read" }).allowed, false);
});

test("A2 shape gates: 团队授权与岗位声明的非法形状逐条拒收", () => {
  assert.equal(normalizeTeamKnowledgeGrants(undefined).grants, null);
  const badSection = normalizeTeamKnowledgeGrants({ grants: [], extra: true });
  assert.equal(badSection.ok, false);
  assert.match(badSection.error, /unknown field/);
  const dup = normalizeTeamKnowledgeGrants({
    grants: [
      { audience: "A", permissions: ["read"] },
      { audience: "A", permissions: ["write"] },
    ],
  });
  assert.equal(dup.ok, false);
  assert.match(dup.error, /duplicated/);
  const badAction = normalizeMemberKnowledge({ audience: "A", permissions: ["delete"] });
  assert.equal(badAction.ok, false);
  assert.match(badAction.error, /unknown action 'delete'/);
  const empty = normalizeMemberKnowledge({ audience: "A", permissions: [] });
  assert.equal(empty.ok, false);
  const extra = normalizeMemberKnowledge({ audience: "A", permissions: ["read"], scope: "all" });
  assert.equal(extra.ok, false);
  assert.match(extra.error, /unknown field/);
  assert.deepEqual(normalizeMemberKnowledge({ audience: " A ", permissions: ["read", "read"] }).knowledge, {
    audience: "A",
    permissions: ["read"],
  });
});

test("A2 parse: 岗位声明超出团队授权被拒并逐条指名超出条目（不静默截断）", () => {
  // 1) 动作超出：A 只授权 read，甲岗声明 read/write/review → 两个越权条目都点名
  const overAction = parseFleetTemplate(manifest({
    jia: { audience: "A", permissions: ["read", "write", "review"] },
    yi: YI,
  }));
  assert.equal(overAction.ok, false);
  assert.equal(overAction.code, "team_knowledge_exceeds_team_grant");
  assert.match(overAction.error, /member 'jia'/);
  assert.match(overAction.error, /permission 'write' is not granted for audience 'A'/);
  assert.match(overAction.error, /permission 'review' is not granted for audience 'A'/);
  assert.deepEqual(overAction.exceeding, ["permission:A:write", "permission:A:review"]);
  assert.match(overAction.error, /不静默截断/);

  // 2) audience 超出：团队没授权 C → 点名 audience 'C'
  const overAudience = parseFleetTemplate(manifest({
    jia: JIA,
    yi: { audience: "C", permissions: ["read"] },
  }));
  assert.equal(overAudience.ok, false);
  assert.equal(overAudience.code, "team_knowledge_exceeds_team_grant");
  assert.match(overAudience.error, /member 'yi'/);
  assert.match(overAudience.error, /audience 'C' is not granted/);
  assert.deepEqual(overAudience.exceeding, ["audience:C"]);

  // 3) 团队未声明任何授权 → 岗位声明 fail-closed，条目全部点名
  const noTeam = parseFleetTemplate(manifest({ jia: JIA, yi: YI, team: null }));
  assert.equal(noTeam.ok, false);
  assert.equal(noTeam.code, "team_knowledge_exceeds_team_grant");
  assert.match(noTeam.error, /no fleet\.knowledge\.grants authorization/);
  assert.deepEqual(noTeam.exceeding, ["audience:A", "permission:A:read"]);

  // 4) 形状错误与团队授权形状错误分别有独立 code
  const badShape = parseFleetTemplate(manifest({ jia: { audience: "A", permissions: ["delete"] } }));
  assert.equal(badShape.ok, false);
  assert.equal(badShape.code, "fleet_member_knowledge_invalid");
  const badTeam = parseFleetTemplate(manifest({ jia: JIA, team: { grants: "A" } }));
  assert.equal(badTeam.ok, false);
  assert.equal(badTeam.code, "fleet_knowledge_invalid");
});

test("A2 parse/export: 合法声明通过解析，旧模板输出形状不变，导出后能重新解析", () => {
  const ok = parseFleetTemplate(manifest({ jia: JIA, yi: YI }));
  assert.equal(ok.ok, true, ok.error);
  assert.deepEqual(ok.template.knowledge, { grants: TEAM_KNOWLEDGE.grants });
  assert.deepEqual(ok.template.members.find((m) => m.ref === "jia").knowledge, JIA);
  assert.deepEqual(ok.template.members.find((m) => m.ref === "yi").knowledge, YI);

  const old = parseFleetTemplate(manifest({ team: null }));
  assert.equal(old.ok, true, old.error);
  assert.equal("knowledge" in old.template, false, "未声明团队授权时旧模板输出不加键");
  assert.equal(old.template.members.every((m) => !("knowledge" in m)), true, "未声明岗位知库时旧成员形状不变");

  // 导出 round-trip：舰队行带 knowledgeGrants，成员行带 knowledge
  const fleet = { name: ok.template.name, knowledgeGrants: TEAM_KNOWLEDGE.grants };
  const members = ok.template.members.map((m, i) => ({
    id: `m${i}`,
    title: m.title,
    parentId: null,
    targetKind: "persona",
    targetId: m.target.id,
    kpiSlots: m.kpiSlots,
    cadence: m.cadence,
    knowledge: m.knowledge,
  }));
  const exported = exportFleetToTemplate(fleet, members);
  assert.deepEqual(exported.fleet.knowledge, { grants: TEAM_KNOWLEDGE.grants });
  const reparsed = parseFleetTemplate({ fleet: exported.fleet });
  assert.equal(reparsed.ok, true, reparsed.error);
  assert.deepEqual(
    reparsed.template.members.map((m) => [m.ref, m.knowledge]),
    [["m0", JIA], ["m1", YI]],
  );
});

test("A2 provision: 建队实化把岗位知库声明与团队授权落到舰队/岗位行", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleetsdb-knowledge-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  const out = await provisionFleetFromTemplate({
    packId: "pack-knowledge-role",
    version: 1,
    manifest: manifest({ jia: JIA, yi: YI }),
    ownerEmail: "owner@example.com",
    deps: {
      db,
      resolveExisting: () => true,
      catalogAgentIds: () => new Set(),
      reconcile: async () => {},
      syncMemoryPolicy: async () => ({ ok: true }),
    },
  });
  assert.equal(out.ok, true, out.error);
  const fleet = db.getFleet(out.fleet.id);
  assert.deepEqual(fleet.knowledgeGrants, TEAM_KNOWLEDGE.grants, "团队授权随舰队行落库");
  const byTitle = Object.fromEntries(db.listMembers(fleet.id).map((m) => [m.title, m]));
  assert.deepEqual(byTitle["甲岗"].knowledge, JIA);
  assert.deepEqual(byTitle["乙岗"].knowledge, YI);

  // 岗位行更新走同一列（JSON），null 清空
  db.updateMember(byTitle["甲岗"].id, { knowledge: { audience: "A", permissions: ["read", "review"] } });
  assert.deepEqual(db.getMember(byTitle["甲岗"].id).knowledge, { audience: "A", permissions: ["read", "review"] });

  // 越权声明在解析阶段就被挡在建队前，不产生任何行
  const rejected = await provisionFleetFromTemplate({
    packId: "pack-knowledge-role-bad",
    version: 1,
    manifest: manifest({ jia: { audience: "A", permissions: ["read", "write"] }, yi: YI }),
    ownerEmail: "owner@example.com",
    deps: {
      db,
      resolveExisting: () => true,
      catalogAgentIds: () => new Set(),
      reconcile: async () => {},
      syncMemoryPolicy: async () => ({ ok: true }),
    },
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, "team_knowledge_exceeds_team_grant");
  assert.match(rejected.error, /member 'jia'.*permission 'write'/);
  assert.equal(db.listMembers(fleet.id).length, 2, "被拒的模板不建队");
});

test("member patch: 岗位知库声明落到 library 行 env，未声明形状不变", () => {
  const rows = () => [
    { id: "mcp-library", name: "@deepseek-ai/dsh-mcp-client", config: { serverName: "library", transport: "stdio", command: "node", args: ["server/library-mcp.js"] } },
  ];
  const out = applyMemberOverrides(rows(), {
    memoryToken: "t",
    libraryCollections: [],
    memberKnowledge: JIA,
  });
  const env = out.find((e) => e.config.serverName === "library").config.env;
  assert.equal(env.LIBRARY_BOUND, "1");
  assert.equal(env.LIBRARY_AUDIENCE, "A");
  assert.equal(env.LIBRARY_KNOWLEDGE_PERMISSIONS, "read");

  const untouched = applyMemberOverrides(rows(), { memoryToken: "t", libraryCollections: [] });
  assert.deepEqual(untouched.find((e) => e.config.serverName === "library").config.env, { LIBRARY_BOUND: "1" });

  assert.deepEqual(memberKnowledgeEnv(YI), {
    LIBRARY_AUDIENCE: "B",
    LIBRARY_KNOWLEDGE_PERMISSIONS: "read,write",
  });
  assert.deepEqual(parseMemberKnowledgeEnv({}), null);
  assert.equal(parseMemberKnowledgeEnv({ LIBRARY_AUDIENCE: "A" }).invalid, true);
  assert.deepEqual(parseMemberKnowledgeEnv({ LIBRARY_AUDIENCE: "A", LIBRARY_KNOWLEDGE_PERMISSIONS: "read,review" }), {
    audience: "A",
    permissions: ["read", "review"],
  });
});

// ── A1 真跑：起 library MCP 子进程，按岗位 env 裁决 read/write ────────────────

store.createConcept({ type: "Note", title: "Audience A page", body: "A-only knowledge", id: "pages/a", by: "agent:x/1" });
store.updateConceptFrontmatter("pages/a", { audience: "A" });
store.createConcept({ type: "Note", title: "Audience B page", body: "B knowledge", id: "pages/b", by: "agent:x/1" });
store.updateConceptFrontmatter("pages/b", { audience: "B" });

class McpChild {
  static async start(extraEnv = {}) {
    const child = spawn("node", ["server/library-mcp.js"], {
      env: { ...process.env, DB_PATH: path.join(tmp, "app.db"), ...extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const mcp = new McpChild(child);
    child.stdout.on("data", mcp.#onData);
    child.stderr.on("data", () => {});
    await mcp.call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    await mcp.notify("notifications/initialized", {});
    return mcp;
  }
  #child;
  #buf = "";
  #pending = new Map();
  #nextId = 1;
  constructor(child) { this.#child = child; }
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
  stop() { this.#child.kill(); }
}

const call = (mcp, name, args = {}) =>
  mcp.call("tools/call", { name, arguments: args }).then((r) => r.result);

test("A1 real-run: 甲读 B 被拒、甲写 A 被拒、乙写 B 成功（含负例对照）", async () => {
  const jiaEnv = memberKnowledgeEnv(JIA);
  const jia = await McpChild.start({
    ...jiaEnv,
    LIBRARY_AGENT_ACTOR: "agent:jia/1",
  });
  try {
    // 负例对照：甲读自己 audience=A 的页面成功
    const readA = await call(jia, "read_page", { id: "pages/a" });
    assert.equal(readA.isError, undefined, JSON.stringify(readA));
    assert.match(readA.content[0].text, /A-only knowledge/);

    // 甲读 B → 被拒
    const readB = await call(jia, "read_page", { id: "pages/b" });
    assert.equal(readB.isError, true);
    assert.match(readB.content[0].text, /does not exist|denied/);

    // 甲写 A → 被拒（只有 read 权限）
    const writeA = await call(jia, "write_page", { id: "pages/a", title: "Hijack", body: "nope" });
    assert.equal(writeA.isError, true);
    assert.match(writeA.content[0].text, /write denied|permission/);

    // 甲新建页面 → 同样被拒（没有 write）
    const create = await call(jia, "write_page", { id: "pages/jia-new", type: "Note", title: "New", body: "x" });
    assert.equal(create.isError, true);
  } finally {
    jia.stop();
  }

  const yi = await McpChild.start({
    ...memberKnowledgeEnv(YI),
    LIBRARY_AGENT_ACTOR: "agent:yi/1",
  });
  try {
    // 乙写 B → 成功
    const writeB = await call(yi, "write_page", { id: "pages/b", title: "Audience B page", body: "B updated by yi" });
    assert.equal(writeB.isError, undefined, JSON.stringify(writeB));
    assert.match(writeB.content[0].text, /Wrote pages\/b/);
    const readB = await call(yi, "read_page", { id: "pages/b" });
    assert.equal(readB.isError, undefined);
    assert.match(readB.content[0].text, /B updated by yi/);

    // 乙新建页自动落在 audience=B，且自己能读回
    const created = await call(yi, "write_page", { id: "pages/yi-new", type: "Note", title: "Yi note", body: "fresh" });
    assert.equal(created.isError, undefined, JSON.stringify(created));
    assert.equal(store.getConcept("pages/yi-new").frontmatter.audience, "B");
    const readNew = await call(yi, "read_page", { id: "pages/yi-new" });
    assert.equal(readNew.isError, undefined);
    assert.match(readNew.content[0].text, /fresh/);

    // 乙读/写 A → 被拒
    const readA = await call(yi, "read_page", { id: "pages/a" });
    assert.equal(readA.isError, true);
    const writeA = await call(yi, "write_page", { id: "pages/a", body: "nope" });
    assert.equal(writeA.isError, true);
  } finally {
    yi.stop();
  }
});

test.after(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});