// ── tide role — 岗位对话面（openspec: tide-skill-suite 1.1）─────────────────
//
// 判据：`node --test scripts/tide-role.test.mjs`
//   · list 读 rolePrefs 出岗位表（harness/model/工具面）；
//   · open 经 facet chat --pack --agent 起带 persona 的会话，--change 注入
//     tasks.yaml 计划 + 台账 gate 摘要，并写 role_sessions 行；
//   · 负例：未知 role 拒收并列合法集、参数缺省给用法错误、pack 不在本机
//     拒收、facet 不可用给可行动错误——都不产生会话/台账行。
// facet 用 tmp 里的假二进制，台账用 tmp 的 sqlite：断言打的是真 execFileSync
// 与真 DDL，不是 mock 的心智模型。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

import {
  buildRolePrompt,
  changeGateSummary,
  lastJsonObject,
  readPackAgents,
  recordRoleSession,
  resolveRoleLaunch,
  resolveRoleTarget,
  ROLE_AGENT_IDS,
  ROLE_PACK_REF,
  roleMain,
  roleTableRows,
  tasksPlanSummary,
} from "./tide-role.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(REPO, "scripts", "tide-role.mjs");
const tmpRoot = mkdtempSync(path.join(tmpdir(), "tide-role-"));
after(() => { /* tmpdir is small; the OS reaps it. Keeping it aids post-mortem */ });

const CFG = {
  default: null,
  packs: {},
  agents: {},
  models: {},
  priority: [],
  rolePrefs: {
    proposer: { harness: "claude", model: "smart" },
    implementer: { harness: "doubao", model: "DeepSeek V4.1 Flash" },
    steward: { harness: "claude", model: "fable" },
  },
};

const PACK_AGENTS = [
  { id: "tide-proposer", name: "提案岗", resources: { mcpTools: { "fd-memory": ["memory_query", "memory_write_page"] } } },
  { id: "tide-implementer", name: "实施岗", resources: { mcpTools: {} } },
];

/** 假 facet：把 argv 记到 ARGS_FILE，并按 facet chat --json 的形状打一行 JSON。 */
function fakeFacet() {
  const file = path.join(tmpRoot, `facet-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(
    file,
    [
      "#!/usr/bin/env node",
      'import { writeFileSync } from "node:fs";',
      'writeFileSync(process.env.ARGS_FILE, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));',
      'console.log(JSON.stringify({ sessionId: "sess_test", text: "fake-persona-ack", stopReason: "end_turn" }));',
    ].join("\n"),
  );
  return file;
}

/** 一个含 tasks.yaml 的 change 夹具（root/openspec/changes/<id>）。 */
function changeFixture(root, changeId, tasksYaml) {
  const dir = path.join(root, "openspec", "changes", changeId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "tasks.yaml"), tasksYaml);
  return dir;
}

/** 只含 tasks.md 的 change 夹具（旧形态，无 tasks.yaml）。 */
function changeFixtureMd(root, changeId, md) {
  const dir = path.join(root, "openspec", "changes", changeId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "tasks.md"), md);
  return dir;
}

/** 空 change 目录（无 tasks.yaml 也无 tasks.md——legacy 单卡形态）。 */
function changeFixtureEmpty(root, changeId) {
  const dir = path.join(root, "openspec", "changes", changeId);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function roleDb(file, rows = []) {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.exec("CREATE TABLE IF NOT EXISTS task_ledger (task_id TEXT PRIMARY KEY, change_id TEXT, kind TEXT, status TEXT, gate TEXT)");
  for (const r of rows) {
    db.prepare("INSERT INTO task_ledger (task_id, change_id, kind, status, gate) VALUES (?,?,?,?,?)").run(r.task_id, r.change_id, r.kind, r.status, JSON.stringify(r.gate));
  }
  db.close();
  return file;
}

const capture = () => {
  const lines = [];
  return { out: (s) => lines.push(String(s)), err: (s) => lines.push(String(s)), lines };
};

// ── 纯函数 ─────────────────────────────────────────────────────────────────

test("岗位表：rolePrefs 出 harness/model，pack agent 出工具面", () => {
  const rows = roleTableRows({ config: CFG, packAgents: PACK_AGENTS });
  const byRole = Object.fromEntries(rows.map((r) => [r.role, r]));
  assert.equal(rows.length, 7, "七个岗位都要在表里");
  assert.deepEqual(
    { h: byRole.proposer.harness, m: byRole.proposer.model, via: byRole.proposer.via },
    { h: "claude", m: "smart", via: "role" },
  );
  assert.equal(byRole.verifier.harness, null, "无岗位偏好 → null（交给默认），不硬编码映射");
  assert.deepEqual(byRole.proposer.tools, ["fd-memory:memory_query", "fd-memory:memory_write_page"]);
  assert.equal(byRole.proposer.inPack, true);
  assert.equal(byRole.planner.inPack, false, "pack 里没有 tide-planner 就算 false，不冒充");
});

test("岗位表：pack 不在本机时 inPack=null（如实说不可读，不判 false）", () => {
  const rows = roleTableRows({ config: CFG, packAgents: null });
  assert.ok(rows.every((r) => r.inPack === null && r.tools.length === 0));
});

test("role→agent 表与六岗 pack manifest 对拍（pack 不在本机则跳过）", (t) => {
  const packDir = path.resolve(REPO, "..", "fleet-packs", "tide", "tide-coding-roles");
  if (!existsSync(path.join(packDir, "manifest.json"))) {
    t.skip("兄弟目录无 tide-coding-roles pack（CI 常态）");
    return;
  }
  const ids = new Set((readPackAgents(packDir) ?? []).map((a) => a.id));
  for (const [role, agent] of Object.entries(ROLE_AGENT_IDS)) {
    if (role === "planner" && !ids.has(agent)) continue; // 规划岗尚未铸进包，岗位表已标 inPack=false
    assert.ok(ids.has(agent), `pack 缺少 ${role} → ${agent}`);
  }
});

test("未知岗位：拒收并给出合法集合（不猜）", () => {
  const r = resolveRoleTarget("not-a-role");
  assert.equal(r.ok, false);
  assert.equal(r.code, "unknown_role");
  assert.ok(r.legal.includes("proposer") && r.legal.includes("implementer"));
});

test("resolveRoleLaunch：显式 harness 压过岗位偏好时，岗位 model 不跟随", () => {
  const p = resolveRoleLaunch({ role: "proposer", config: CFG, packDir: "/tmp/pack", packAgents: PACK_AGENTS, explicitHarness: "doubao" });
  assert.equal(p.harness, "doubao");
  assert.equal(p.model, null, "claude 家族的 smart 绝不能搭到 doubao 上（12-13 的 1 秒死法）");
});

test("resolveRoleLaunch：岗位偏好原样生效；pack 无该 agent 时拒收", () => {
  const p = resolveRoleLaunch({ role: "proposer", config: CFG, packDir: "/tmp/pack", packAgents: PACK_AGENTS });
  assert.deepEqual({ h: p.harness, m: p.model, a: p.agentId }, { h: "claude", m: "smart", a: "tide-proposer" });
  const bad = resolveRoleLaunch({ role: "planner", config: CFG, packDir: "/tmp/pack", packAgents: PACK_AGENTS });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "agent_not_in_pack");
});

test("tasks.yaml 摘要逐卡一行（id/kind/role/needs/验收）", () => {
  const text = tasksPlanSummary({
    tasks: [
      { id: "1.1", kind: "implement", role: "tide-implementer", needs: [], acceptance: [{ id: "role-cli-tests-green" }] },
      { id: "1.2", kind: "implement", role: "tide-reviewer", needs: ["1.1"], acceptance: [{ id: "strict" }] },
    ],
  });
  assert.match(text, /- 1\.1 implement tide-implementer 验收=role-cli-tests-green/);
  assert.match(text, /- 1\.2 implement tide-reviewer needs=1\.1 验收=strict/);
});

test("gate 摘要读 gate JSON 的 verdict；无行 = 未派发（不是全 pass）", () => {
  assert.equal(changeGateSummary([]), "（台账无该 change 的任务行——尚未派发）");
  const text = changeGateSummary([{ task_id: "bl-demo--1.1", kind: "implement", status: "done", gate: '{"verdict":"pass"}' }]);
  assert.match(text, /bl-demo--1\.1 implement done gate=pass/);
});

test("开场 prompt 携带岗位身份 + change 计划 + gate 状态", () => {
  const p = buildRolePrompt({ role: "proposer", agentId: "tide-proposer", changeId: "demo", planText: "- 1.1 implement 验收=x", gateText: "- bl-demo--1.1 implement done gate=pass" });
  assert.match(p, /proposer 岗（pack agent: tide-proposer）/);
  assert.match(p, /change 上下文：demo/);
  assert.match(p, /- 1\.1 implement 验收=x/);
  assert.match(p, /gate=pass/);
  assert.match(p, /复述/);
});

test("开场 prompt 给验证/审核/主理人注入证据链职责（CI raw → 受管映射 → verify bundle）", () => {
  const verifier = buildRolePrompt({ role: "verifier", agentId: "tide-verifier", changeId: "demo" });
  assert.match(verifier, /证据链职责/);
  assert.match(verifier, /tide-map-evidence --init-map/);
  assert.match(verifier, /verify-evidence-map\.json/);
  const reviewer = buildRolePrompt({ role: "reviewer", agentId: "tide-reviewer", changeId: "demo" });
  assert.match(reviewer, /DRAFT 或 verdict=blocked/);
  assert.match(reviewer, /BLOCK/);
  const steward = buildRolePrompt({ role: "steward", agentId: "tide-steward", changeId: "demo" });
  assert.match(steward, /verify-evidence-bundle/);
  assert.match(steward, /BLOCKED\(no-admit\)/);
  const proposer = buildRolePrompt({ role: "proposer", agentId: "tide-proposer", changeId: "demo" });
  assert.doesNotMatch(proposer, /证据链职责/);
});

test("lastJsonObject 取最后一个 JSON 行，忽略噪声", () => {
  assert.deepEqual(lastJsonObject('log line\n{"sessionId":"s1","text":"hi"}\n'), { sessionId: "s1", text: "hi" });
  assert.equal(lastJsonObject("no json here"), null);
});

// ── CLI：list / 负例 ────────────────────────────────────────────────────────

test("standalone `node scripts/tide-role.mjs list --json` 出七岗表（rolePrefs 来自 FACET_HARNESS_CONFIG）", () => {
  const harness = path.join(tmpRoot, "harness.json");
  writeFileSync(harness, JSON.stringify({ rolePrefs: CFG.rolePrefs }));
  const r = spawnSync(process.execPath, [SCRIPT, "list", "--json"], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, FACET_HARNESS_CONFIG: harness, TIDE_DB: path.join(tmpRoot, "list.db") },
  });
  assert.equal(r.status, 0, `exit=${r.status} stderr=${r.stderr}`);
  const doc = JSON.parse(r.stdout);
  const proposer = doc.roles.find((x) => x.role === "proposer");
  assert.deepEqual({ h: proposer.harness, m: proposer.model }, { h: "claude", m: "smart" });
  assert.equal(doc.roles.length, 7);
});

// spec 的商品名入口是 `tide role …`（经 scripts/tide.mjs 分发）；上面两条只打
// roleMain 与 standalone 脚本，分发断了它们仍全绿——这条钉住用户实际敲的命令。
test("入口接线：`node scripts/tide.mjs role list --json` 出七岗表；未知 role 经同一入口 rc=2 拒收", () => {
  const TIDE = path.join(REPO, "scripts", "tide.mjs");
  const harness = path.join(tmpRoot, "harness-entry.json");
  writeFileSync(harness, JSON.stringify({ rolePrefs: CFG.rolePrefs }));
  const db = path.join(tmpRoot, "entry.db");
  const env = { ...process.env, FACET_HARNESS_CONFIG: harness, TIDE_DB: db };
  const listed = spawnSync(process.execPath, [TIDE, "role", "list", "--json"], { encoding: "utf8", timeout: 60_000, env });
  assert.equal(listed.status, 0, `exit=${listed.status} stderr=${listed.stderr}`);
  const doc = JSON.parse(listed.stdout);
  assert.equal(doc.roles.length, 7);
  const proposer = doc.roles.find((x) => x.role === "proposer");
  assert.deepEqual({ h: proposer.harness, m: proposer.model }, { h: "claude", m: "smart" });
  const bad = spawnSync(process.execPath, [TIDE, "role", "open", "not-a-role"], { encoding: "utf8", timeout: 60_000, env });
  assert.equal(bad.status, 2, `exit=${bad.status} stderr=${bad.stderr}`);
  assert.match(bad.stderr, /未知岗位/);
  assert.ok(!existsSync(db), "未知岗位不得写台账");
});

test("CLI：未知 role 退出非零、列合法集、不产生会话行", () => {
  const db = path.join(tmpRoot, "unknown-role.db");
  const r = spawnSync(process.execPath, [SCRIPT, "open", "not-a-role"], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, TIDE_DB: db },
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /未知岗位/);
  for (const role of ["proposer", "implementer", "verifier"]) assert.match(r.stderr, new RegExp(role));
  if (existsSync(db)) {
    const conn = new Database(db, { fileMustExist: true });
    const n = conn.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='role_sessions'").get().n;
    if (n) assert.equal(conn.prepare("SELECT COUNT(*) AS n FROM role_sessions").get().n, 0);
    conn.close();
  } else {
    assert.ok(true, "库都没建，更不会有会话行");
  }
});

test("参数缺省：open/chat 缺 role、chat 缺消息、未知子命令 → rc=2 给用法/合法集，不起会话", async () => {
  const db = path.join(tmpRoot, "noargs.db");
  const argsFile = path.join(tmpRoot, "noargs-args.json");
  const env = { ...process.env, FACET_BIN: fakeFacet(), ARGS_FILE: argsFile };
  const cases = [
    { argv: ["open"], re: /合法岗位/ },
    { argv: ["chat"], re: /chat: .*合法岗位/ },
    { argv: ["chat", "proposer"], re: /chat <role> "text"/ },
    { argv: ["bogus-verb"], re: /未知子命令.*list \| open/ },
  ];
  for (const { argv, re } of cases) {
    const c = capture();
    const code = await roleMain(argv, { env, dbPath: db, config: CFG, out: c.out, err: c.err });
    const text = c.lines.join("\n");
    assert.equal(code, 2, `${argv.join(" ")} 应 rc=2（用法错误）：${text}`);
    assert.match(text, re, `${argv.join(" ")} 需给可行动的用法/合法集`);
  }
  assert.ok(!existsSync(argsFile), "缺省参数不得起任何会话（无 persona 裸会话）");
  assert.ok(!existsSync(db), "缺省参数不得写台账");
});

// ── roleMain：open / chat（真 execFileSync + 假 facet + tmp 台账）──────────

test("open --change：facet 收到 --pack/--agent 与计划+gate 摘要，role_sessions 落行", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-open-"));
  changeFixture(root, "demo", "tasks:\n  - id: \"1.1\"\n    kind: implement\n    role: tide-implementer\n    acceptance:\n      - id: role-cli-tests-green\n");
  const db = roleDb(path.join(root, "tide.db"), [
    { task_id: "bl-demo--1.1", change_id: "demo", kind: "implement", status: "done", gate: { verdict: "pass" } },
  ]);
  const argsFile = path.join(root, "args.json");
  const packDir = path.join(root, "pack");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({ agents: PACK_AGENTS }));
  const env = { ...process.env, FACET_BIN: fakeFacet(), ARGS_FILE: argsFile };
  const c = capture();
  const code = await roleMain(["open", "proposer", "--change", "demo", "--pack", packDir], { root, env, dbPath: db, config: CFG, out: c.out, err: c.err });
  assert.equal(code, 0, c.lines.join("\n"));
  const call = JSON.parse(readFileSync(argsFile, "utf8"));
  assert.equal(call.argv[0], "chat");
  assert.ok(call.argv.includes("--pack") && call.argv.includes(packDir), "必须绑 pack，否则是无 persona 裸会话");
  assert.ok(call.argv.includes("--agent") && call.argv.includes("tide-proposer"));
  const prompt = call.argv[call.argv.indexOf("--prompt") + 1];
  assert.match(prompt, /proposer 岗（pack agent: tide-proposer）/);
  assert.match(prompt, /- 1\.1 implement tide-implementer 验收=role-cli-tests-green/);
  assert.match(prompt, /bl-demo--1\.1 implement done gate=pass/);
  const conn = new Database(db, { fileMustExist: true });
  const row = conn.prepare("SELECT * FROM role_sessions WHERE session_id='sess_test'").get();
  conn.close();
  assert.ok(row, "role_sessions 必须有这一行");
  assert.equal(row.role, "proposer");
  assert.equal(row.change_id, "demo");
  assert.equal(row.turns, 1);
});

test("chat：resume 最近会话（--resume 同一 sessionId），turns 递增", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-chat-"));
  const db = path.join(root, "tide.db");
  const argsFile = path.join(root, "args.json");
  const packDir = path.join(root, "pack");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({ agents: PACK_AGENTS }));
  const env = { ...process.env, FACET_BIN: fakeFacet(), ARGS_FILE: argsFile };
  const c = capture();
  assert.equal(await roleMain(["open", "proposer", "--pack", packDir], { root, env, dbPath: db, config: CFG, out: c.out, err: c.err }), 0);
  assert.equal(await roleMain(["chat", "proposer", "继续"], { root, env, dbPath: db, config: CFG, out: c.out, err: c.err }), 0);
  const call = JSON.parse(readFileSync(argsFile, "utf8"));
  assert.ok(call.argv.includes("--resume") && call.argv.includes("sess_test"), "chat 必须 resume 同一会话");
  assert.equal(call.argv[call.argv.indexOf("--prompt") + 1], "继续");
  const conn = new Database(db, { fileMustExist: true });
  assert.equal(conn.prepare("SELECT turns FROM role_sessions WHERE session_id='sess_test'").get().turns, 2);
  conn.close();
});

test("负例：没有任何会话时 chat 给可行动错误（先 open）", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-none-"));
  const c = capture();
  const code = await roleMain(["chat", "verifier", "在吗"], { root, env: { ...process.env }, dbPath: path.join(root, "none.db"), config: CFG, out: c.out, err: c.err });
  assert.equal(code, 1);
  assert.match(c.lines.join("\n"), /先 tide role open verifier/);
});

test("负例：facet 不可用 → 可行动错误（点名 FACET_BIN），不落 role_sessions", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-nofacet-"));
  const db = path.join(root, "tide.db");
  const packDir = path.join(root, "pack");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({ agents: PACK_AGENTS }));
  const c = capture();
  const code = await roleMain(["open", "proposer", "--pack", packDir], {
    root,
    env: { ...process.env, FACET_BIN: path.join(root, "does-not-exist-facet") },
    dbPath: db,
    config: CFG,
    out: c.out,
    err: c.err,
  });
  assert.equal(code, 1);
  assert.match(c.lines.join("\n"), /FACET_BIN/);
  if (existsSync(db)) {
    const conn = new Database(db, { fileMustExist: true });
    const has = conn.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='role_sessions'").get().n;
    if (has) assert.equal(conn.prepare("SELECT COUNT(*) AS n FROM role_sessions").get().n, 0);
    conn.close();
  }
});

test("负例：pack 不在本机 → 拒收（绝不起无 persona 裸会话）", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-nopack-"));
  const c = capture();
  const code = await roleMain(["open", "proposer", "--pack", path.join(root, "nope")], { root, env: { ...process.env }, dbPath: path.join(root, "x.db"), config: CFG, out: c.out, err: c.err });
  assert.equal(code, 2);
  assert.match(c.lines.join("\n"), /pack 不在本机/);
});

test("open 不带 --pack：默认绑 facet 市场包 ROLE_PACK_REF（能力属 facet，不是本机目录）", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-marketpack-"));
  const argsFile = path.join(root, "args.json");
  // TIDE_PACK_PROBE=0：测试不打真网络（探活行为本身由 role-pack-source 纯函数单测钉住）。
  const env = { ...process.env, TIDE_PACK_PROBE: "0", FACET_BIN: fakeFacet(), ARGS_FILE: argsFile };
  const c = capture();
  const code = await roleMain(["open", "verifier"], { root, env, dbPath: path.join(root, "t.db"), config: CFG, out: c.out, err: c.err });
  assert.equal(code, 0, c.lines.join("\n"));
  const call = JSON.parse(readFileSync(argsFile, "utf8"));
  const pack = call.argv[call.argv.indexOf("--pack") + 1];
  assert.equal(pack, ROLE_PACK_REF, "默认 pack 必须是市场 id，不能退回本机目录");
  assert.doesNotMatch(pack, /[\\/]/, "市场 id 不是路径");
  assert.ok(call.argv.includes("tide-verifier"));
});

test("pickRolePackSource：facet 可达→市场 id；不可达且有检出→本地+degraded；不可达且无检出→仍市场 id", async () => {
  const { pickRolePackSource } = await import("./lib/role-pack-source.mjs");
  const local = "/x/fleet-packs/tide/tide-coding-roles";
  assert.deepEqual(pickRolePackSource({ remoteRef: "k-1", reachable: true, localDir: local, exists: () => true }), { packRef: "k-1", degraded: false, reason: null });
  const fb = pickRolePackSource({ remoteRef: "k-1", reachable: false, localDir: local, exists: () => true });
  assert.equal(fb.packRef, local);
  assert.equal(fb.degraded, true);
  assert.match(fb.reason, /facet 不可达/);
  assert.equal(pickRolePackSource({ remoteRef: "k-1", reachable: false, localDir: local, exists: () => false }).packRef, "k-1", "无检出时保持市场引用，让回合显式失败而不是换源");
});

test("负例：--change 不存在 → 退出 1 并点名目录", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-nochange-"));
  const packDir = path.join(root, "pack");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({ agents: PACK_AGENTS }));
  const c = capture();
  // --pack 必须显式传：defaultRolePackDir() 解析到仓外同级 fleet-packs，
  // CI 公开快照树里没有它 → pack 探测先于 change 检查返回 2（环境吞判据）。
  const code = await roleMain(["open", "proposer", "--pack", packDir, "--change", "ghost"], { root, env: { ...process.env }, dbPath: path.join(root, "x.db"), config: CFG, out: c.out, err: c.err });
  assert.equal(code, 1);
  assert.match(c.lines.join("\n"), /change「ghost」不存在/);
});

// ── 未钉分支补测（重派第 4 轮：删除以下任何一条的目标分支即红）──────────────

test("tasksPlanSummary：空计划/无 needs/无 acceptance 都给可读摘要（不崩）", () => {
  assert.equal(tasksPlanSummary({}), "（无 tasks 数组 / 空计划）");
  assert.equal(tasksPlanSummary(null), "（无 tasks 数组 / 空计划）");
  const bare = tasksPlanSummary({ tasks: [{ id: "1.1", kind: "implement", role: "tide-implementer" }] });
  assert.match(bare, /^- 1\.1 implement tide-implementer$/m, "无 needs/acceptance 的卡不加空尾巴");
});

test("open：change 无 tasks.yaml 时回退 tasks.md（前 40 行进开场 prompt）", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-md-"));
  changeFixtureMd(root, "demo", "# tasks\n\n- [ ] 1.1 implement 验收=role-cli-tests-green\n");
  const db = path.join(root, "tide.db");
  const argsFile = path.join(root, "args.json");
  const packDir = path.join(root, "pack");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({ agents: PACK_AGENTS }));
  const env = { ...process.env, FACET_BIN: fakeFacet(), ARGS_FILE: argsFile };
  const c = capture();
  const code = await roleMain(["open", "proposer", "--change", "demo", "--pack", packDir], { root, env, dbPath: db, config: CFG, out: c.out, err: c.err });
  assert.equal(code, 0, c.lines.join("\n"));
  const call = JSON.parse(readFileSync(argsFile, "utf8"));
  const prompt = call.argv[call.argv.indexOf("--prompt") + 1];
  assert.match(prompt, /- \[ \] 1\.1 implement/);
});

test("open：change 无 tasks.yaml 也无 tasks.md（legacy 单卡）→ 开场注记占位", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-legacy-"));
  changeFixtureEmpty(root, "demo");
  const db = path.join(root, "tide.db");
  const argsFile = path.join(root, "args.json");
  const packDir = path.join(root, "pack");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({ agents: PACK_AGENTS }));
  const env = { ...process.env, FACET_BIN: fakeFacet(), ARGS_FILE: argsFile };
  const c = capture();
  const code = await roleMain(["open", "proposer", "--change", "demo", "--pack", packDir], { root, env, dbPath: db, config: CFG, out: c.out, err: c.err });
  assert.equal(code, 0, c.lines.join("\n"));
  const call = JSON.parse(readFileSync(argsFile, "utf8"));
  const prompt = call.argv[call.argv.indexOf("--prompt") + 1];
  assert.match(prompt, /legacy 单卡形态/);
});

test("open 不带 --change：开场只讲岗位职责，不注入 change 上下文", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-noplain-"));
  const db = path.join(root, "tide.db");
  const argsFile = path.join(root, "args.json");
  const packDir = path.join(root, "pack");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({ agents: PACK_AGENTS }));
  const env = { ...process.env, FACET_BIN: fakeFacet(), ARGS_FILE: argsFile };
  const c = capture();
  const code = await roleMain(["open", "proposer", "--pack", packDir], { root, env, dbPath: db, config: CFG, out: c.out, err: c.err });
  assert.equal(code, 0, c.lines.join("\n"));
  const call = JSON.parse(readFileSync(argsFile, "utf8"));
  const prompt = call.argv[call.argv.indexOf("--prompt") + 1];
  assert.match(prompt, /复述你的岗位职责与硬约束/);
  assert.ok(!prompt.includes("change 上下文"), "无 change 不得注入 change 上下文");
});

test("负例：open --cwd 目录不存在 → rc=1 点名目录（不起会话）", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-nocwd-"));
  const argsFile = path.join(root, "args.json");
  const packDir = path.join(root, "pack");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({ agents: PACK_AGENTS }));
  const env = { ...process.env, FACET_BIN: fakeFacet(), ARGS_FILE: argsFile };
  const c = capture();
  const code = await roleMain(["open", "proposer", "--pack", packDir, "--cwd", path.join(root, "gone")], { root, env, dbPath: path.join(root, "x.db"), config: CFG, out: c.out, err: c.err });
  assert.equal(code, 1);
  assert.match(c.lines.join("\n"), /会话目录不存在/);
  assert.ok(!existsSync(argsFile), "--cwd 不存在不得起会话");
});

test("负例：chat 会话记录的 cwd 已删（worktree 没了）→ rc=1 可行动错误", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tide-role-delcwd-"));
  const dbPath = path.join(root, "tide.db");
  const db = new Database(dbPath);
  recordRoleSession(db, { sessionId: "s_del", role: "verifier", cwd: path.join(root, "gone") });
  db.close();
  const c = capture();
  const code = await roleMain(["chat", "verifier", "还在吗"], { root, env: { ...process.env }, dbPath: dbPath, config: CFG, out: c.out, err: c.err });
  assert.equal(code, 1);
  assert.match(c.lines.join("\n"), /worktree 可能已删/);
});
