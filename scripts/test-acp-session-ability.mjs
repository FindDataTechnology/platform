#!/usr/bin/env node
// execution-plane-decoupling P1 / 场景 A1 的判据脚本：
//   同一个 ACP 进程（同 pid）上两个会话，各自物化到自己的 workspace、各自挂不同能力 digest，
//   并且不是因为「一个 agent 一套进程」而成立的 —— 全程只有一个 harness 进程。
//
// 为什么不用真 claude-code-acp：A1 要判的是「runner 这一侧的分层是否成立」（会话目录、
// digest、cwd 传递、同 pid），不是厂商 SDK 的行为。真 agent 已经另有探针
// （scripts/probe-harness-adapter-live.mjs）负责。这里用 stdio ACP 假 agent 把
// runner 侧的契约钉住，跑得快、可离线、结果确定。
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";
import {
  assertSessionAbility,
  abilityDigest,
  disposeSessionWorkspace,
  isSafeSessionId,
  openSessionAbility,
  sessionWorkspaceDir,
  SESSION_ABILITY_FILE,
} from "../agent-runner/session-workspace.js";

const checks = [];
const check = (name, fn) => checks.push({ name, fn });
const log = { log() {}, warn() {}, error: console.error };

// 假 ACP agent：记录 session/new 收到的 cwd，把该 cwd 里的 skills 读一遍回报，
// 这样「能力真的跟着会话落到了 harness 的工作目录」有端到端证据。
const FAKE_AGENT = `import { readdirSync, readFileSync, appendFileSync } from "node:fs";
import path from "node:path";
const TRACE = process.env.FAKE_TRACE;
let buf = "";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const trace = (o) => { if (TRACE) appendFileSync(TRACE, JSON.stringify(o) + "\\n"); };
const skillsIn = (cwd) => {
  const dir = path.join(cwd, ".claude", "skills");
  try {
    return readdirSync(dir).filter((n) => !n.startsWith(".")).sort().map((n) => ({
      name: n,
      body: readFileSync(path.join(dir, n, "SKILL.md"), "utf8").trim(),
    }));
  } catch { return []; }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  for (;;) {
    const i = buf.indexOf("\\n");
    if (i === -1) break;
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    const { id, method, params } = msg;
    if (method === "initialize") {
      out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, serverInfo: { name: "fake-acp" } } });
    } else if (method === "session/new") {
      const sessionId = "acp-" + (params.cwd || "").split(path.sep).pop();
      trace({ event: "new", cwd: params.cwd, sessionId });
      out({ jsonrpc: "2.0", id, result: { sessionId } });
    } else if (method === "session/prompt") {
      const cwd = (params.sessionId || "").replace(/^acp-/, "");
      const skills = skillsIn(params.cwdForSkill || globalThis.__cwd || "");
      trace({ event: "prompt", sessionId: params.sessionId, skills });
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "SKILLS:" + skills.map((s) => s.name).join(",") } } } });
      out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
    } else if (method === "session/load" || method === "session/resume") {
      trace({ event: "load", cwd: params.cwd, sessionId: params.sessionId });
      out({ jsonrpc: "2.0", id, result: {} });
    } else if (id !== undefined && method) {
      out({ jsonrpc: "2.0", id, result: {} });
    }
  }
});
`;

async function withAdapter({ homeRoot, entry, skillContents, harnessName = "claude-code" }, fn) {
  const opened = new Map();
  const adapter = new AcpHarnessAdapter({
    key: "a1",
    log,
    spawnSpec: {
      command: process.execPath,
      args: [FAKE_AGENT_PATH],
      cwd: homeRoot,
      env: { ...process.env, FAKE_TRACE: TRACE },
      // 生产注入点同形：按 sessionId 解析该会话自己的能力树
      sessionCwdProvider: async (sessionId) => {
        const ability = openSessionAbility({ homeRoot, sessionId, entry: entry(sessionId), skillContents: skillContents(sessionId), harnessName, log });
        opened.set(sessionId, ability);
        return ability.workspace;
      },
    },
  });
  try {
    await adapter.start();
    return await fn(adapter, opened);
  } finally {
    try { await adapter.stop?.(); } catch { /* best effort */ }
    try { adapter.kill?.(); } catch { /* best effort */ }
  }
}

const ROOT = mkdtempSync(path.join(tmpdir(), "a1-session-ability-"));
const FAKE_AGENT_PATH = path.join(ROOT, "fake-acp-agent.mjs");
const TRACE = path.join(ROOT, "trace.jsonl");
writeFileSync(FAKE_AGENT_PATH, FAKE_AGENT);

const RUN = Math.random().toString(36).slice(2, 8);
const SID = { a: `tenant-a-${RUN}`, b: `tenant-b-${RUN}`, c: `tenant-c-${RUN}` };
const SESSIONS = {
  [SID.a]: { skill: "alpha-skill", body: "# alpha-skill\n\nalpha body", persona: "agent A persona" },
  [SID.b]: { skill: "beta-skill", body: "# beta-skill\n\nbeta body", persona: "agent B persona" },
};

const entryFor = (sessionId) => ({
  name: `agent-${sessionId}`,
  metadata: {
    persona: SESSIONS[sessionId].persona,
    skills: [`packs/p1/${SESSIONS[sessionId].skill}`],
    mcpServers: [],
    workspace: { enabled: false },
  },
});
const contentsFor = (sessionId) => ({
  [`packs/p1/${SESSIONS[sessionId].skill}`]: SESSIONS[sessionId].body,
});

check("会话目录落在 <homeRoot>/sessions/<sid>，且拒绝不安全 id", () => {
  const dir = sessionWorkspaceDir({ homeRoot: ROOT, sessionId: SID.a });
  assert.equal(dir, path.join(ROOT, "sessions", SID.a));
  for (const bad of ["../escape", "a/b", "", "a".repeat(200), ".hidden"]) {
    assert.equal(isSafeSessionId(bad), false, `${bad} must be rejected`);
  }
  assert.throws(() => sessionWorkspaceDir({ homeRoot: ROOT, sessionId: "../escape" }), /SESSION_ID_UNSAFE/);
});

check("同 pid 两个会话各挂自己的能力，且 cwd/技能不串台", async () => {
  const homeRoot = path.join(ROOT, "same-pid");
  mkdirSync(homeRoot, { recursive: true });
  await withAdapter({ homeRoot, entry: entryFor, skillContents: contentsFor }, async (adapter, opened) => {
    const pidBefore = adapter.pid();
    assert.ok(pidBefore, "adapter must expose a live pid");
    const a = await adapter.turn(SID.a, "hello A", { onDelta() {}, onEvent() {} });
    const pidMid = adapter.pid();
    const b = await adapter.turn(SID.b, "hello B", { onDelta() {}, onEvent() {} });
    const pidAfter = adapter.pid();
    assert.equal(pidMid, pidBefore, "turn 1 must not replace the harness process");
    assert.equal(pidAfter, pidBefore, "turn 2 must not replace the harness process");
    assert.ok(a || b, "turns must return");

    const dirA = opened.get(SID.a).workspace;
    const dirB = opened.get(SID.b).workspace;
    assert.notEqual(dirA, dirB, "the two sessions must not share a workspace");

    // 各自树里只有自己的能力
    assert.ok(existsSync(path.join(dirA, ".claude", "skills", "alpha-skill", "SKILL.md")), "A lands alpha-skill");
    assert.equal(existsSync(path.join(dirA, ".claude", "skills", "beta-skill")), false, "A must not see beta-skill");
    assert.ok(existsSync(path.join(dirB, ".claude", "skills", "beta-skill", "SKILL.md")), "B lands beta-skill");
    assert.equal(existsSync(path.join(dirB, ".claude", "skills", "alpha-skill")), false, "B must not see alpha-skill");

    // 两份能力 digest 不同，并且都写在各自的树里可核对
    const recA = assertSessionAbility({ workspace: dirA });
    const recB = assertSessionAbility({ workspace: dirB });
    assert.notEqual(recA.digest, recB.digest, "different abilities must have different digests");
    assert.equal(recA.digest, abilityDigest({ skills: ["packs/p1/alpha-skill"], skillContents: contentsFor(SID.a), persona: SESSIONS[SID.a].persona }));
    assert.equal(recB.digest, abilityDigest({ skills: ["packs/p1/beta-skill"], skillContents: contentsFor(SID.b), persona: SESSIONS[SID.b].persona }));
    assert.ok(readFileSync(path.join(dirA, SESSION_ABILITY_FILE), "utf8").includes("alpha-skill"));

    // 规格 A1 的落盘判据：`.facet-skills.json` 必须是 `{name,digest}`，且 receipt 的
    // skills 段 status 必须是 landed（不是「已挂载」这种自说自话）。
    const manifestA = JSON.parse(readFileSync(path.join(dirA, ".claude", "skills", ".facet-skills.json"), "utf8"));
    assert.deepEqual(manifestA.map((e) => e.name), ["alpha-skill"]);
    assert.equal(manifestA[0].digest, recA.skills.find((x) => x.name === "alpha-skill").digest);
    assert.match(manifestA[0].digest, /^[0-9a-f]{64}$/);
    const manifestB = JSON.parse(readFileSync(path.join(dirB, ".claude", "skills", ".facet-skills.json"), "utf8"));
    assert.deepEqual(manifestB.map((e) => e.name), ["beta-skill"]);
    for (const dir of [dirA, dirB]) {
      const receipt = JSON.parse(readFileSync(path.join(dir, ".facet-context-surface.json"), "utf8"));
      const skillsSection = (receipt.sections ?? []).find((sec) => sec.kind === "skills");
      assert.equal(skillsSection?.status, "landed", `skills must land in ${dir}`);
      assert.deepEqual(receipt.unmapped, [], `nothing may be silently unmapped in ${dir}`);
    }

    // digest 不匹配必须显式报错，不许回落成空 skills 的「成功」
    assert.throws(() => assertSessionAbility({ workspace: dirA, expectDigest: recB.digest }), /SESSION_ABILITY_MISMATCH/);

    // 假 agent 自己读到的 skills 也必须与会话一致（cwd 真的传下去了）
    let traceRaw = "";
    try { traceRaw = readFileSync(TRACE, "utf8"); } catch { traceRaw = ""; }
    if (!traceRaw.trim()) throw new Error(`fake agent wrote no trace (env passthrough?): ${JSON.stringify({ TRACE, env: Boolean(process.env.FAKE_TRACE) })}`);
    const trace = traceRaw.trim().split("\n").map((l) => JSON.parse(l));
    // 每个会话至少有一次带 cwd 的建/载回合：cwd 必须正好是那两个会话目录，
    // 既不能是 spawn cwd，也不能互相串。
    const bound = trace.filter((t) => t.event === "new" || t.event === "load");
    assert.ok(bound.length >= 2, `expected ≥2 session round-trips, saw ${bound.length}: ${JSON.stringify(trace)}`);
    const cwds = [...new Set(bound.map((t) => t.cwd))].sort();
    assert.deepEqual(cwds, [dirA, dirB].sort(), "harness received exactly the two session workspaces as cwd");
  });
});

check("换能力 = 换 digest，旧技能不会残留；同 digest 复用同一棵树", async () => {
  const homeRoot = path.join(ROOT, "rematerialize");
  mkdirSync(homeRoot, { recursive: true });
  const sid = SID.c;
  const first = openSessionAbility({
    homeRoot, sessionId: sid, log,
    entry: { name: "agent-c", metadata: { persona: "p1", skills: ["packs/p1/alpha-skill"], mcpServers: [], workspace: { enabled: false } } },
    skillContents: contentsFor(SID.a),
    harnessName: "claude-code",
  });
  assert.equal(first.reused, false);
  assert.ok(existsSync(path.join(first.workspace, ".claude", "skills", "alpha-skill", "SKILL.md")));

  const again = openSessionAbility({
    homeRoot, sessionId: sid, log,
    entry: { name: "agent-c", metadata: { persona: "p1", skills: ["packs/p1/alpha-skill"], mcpServers: [], workspace: { enabled: false } } },
    skillContents: contentsFor(SID.a),
    harnessName: "claude-code",
  });
  assert.equal(again.reused, true, "same ability must reuse the tree");
  assert.equal(again.digest, first.digest);

  const switched = openSessionAbility({
    homeRoot, sessionId: sid, log,
    entry: { name: "agent-c", metadata: { persona: "p1", skills: ["packs/p1/beta-skill"], mcpServers: [], workspace: { enabled: false } } },
    skillContents: contentsFor(SID.b),
    harnessName: "claude-code",
  });
  assert.notEqual(switched.digest, first.digest);
  assert.equal(existsSync(path.join(switched.workspace, ".claude", "skills", "alpha-skill")), false, "the old skill must not survive a capability switch");
  assert.ok(existsSync(path.join(switched.workspace, ".claude", "skills", "beta-skill", "SKILL.md")));

  // 只回收自己那棵子树
  assert.equal(disposeSessionWorkspace(switched.workspace), true);
  assert.equal(existsSync(switched.workspace), false);
  assert.equal(disposeSessionWorkspace(homeRoot), false, "must refuse to delete a non-session dir");
  assert.equal(disposeSessionWorkspace("/tmp"), false);
});

check("同一会话被要求另一个 cwd 时必须报 SESSION_CWD_MISMATCH（不静默复用）", async () => {
  const homeRoot = path.join(ROOT, "mismatch");
  mkdirSync(homeRoot, { recursive: true });
  await withAdapter({ homeRoot, entry: entryFor, skillContents: contentsFor }, async (adapter) => {
    await adapter.turn(SID.a, "first", { onDelta() {}, onEvent() {} });
    await assert.rejects(
      () => adapter.turn(SID.a, "second", { cwd: path.join(homeRoot, "elsewhere"), onDelta() {}, onEvent() {} }),
      /SESSION_CWD_MISMATCH/,
    );
  });
});

let failed = 0;
for (const { name, fn } of checks) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`not ok - ${name}\n  ${err?.stack || err}`);
  }
}
try { rmSync(ROOT, { recursive: true, force: true }); } catch { /* best effort */ }
if (failed > 0) {
  console.error(`\n${failed}/${checks.length} checks failed`);
  process.exit(1);
}
console.log(`\n${checks.length}/${checks.length} checks passed`);
