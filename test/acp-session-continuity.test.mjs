// Resumable ACP sessions: session/load first, stable goal session key across
// work tasks/restarts, retry of quota failures without burning the logical
// attempt, and runtime-assembly context mounted into the session prompt.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { openWorkHarnessSession } from "../facet/cli/work-session.mjs";
import { createSessionHarnessExecutor } from "../packages/facet-kernel/src/work.js";
import { resolveCapabilitySet } from "../packages/facet-kernel/src/capability-assembly.js";

// Sandbox the global transcript index: this suite exercises recordTranscript/
// lookupTranscript in-process — without the override it writes into the
// operator's real ~/.facet/acp-transcripts.json.
process.env.FACET_ACP_TRANSCRIPTS_INDEX = path.join(os.tmpdir(), `acp-transcripts-test-${process.pid}.json`);

const CATALOG = [
  { id: "pack:tool-a", kind: "tool", ref: "verify-cli", summary: "goal verify tool", roles: ["worker"], triggers: ["continuity"], permissions: [] },
];

function makeCapabilitySet(goal = "continuity goal") {
  return resolveCapabilitySet({ goal, role: "worker", catalog: CATALOG, permissions: [] });
}

const MEMORY_PACK = {
  schema: "harness-memory-contract/1",
  version: "abcdef0123456789",
  address: { key: "hmem:default:finddata:project", scope: "project" },
  role: "worker",
  harness: { harness: "doubao-acp", liveMcp: true, reason: "test" },
  budget: { tokenBudget: 1200, estimatedTokens: 12, dropped: 0, trimmed: false },
  citations: [{ ref: "mem:entry-9", entryId: "entry-9", kind: "fact", title: "t", confidence: 0.9 }],
  sections: [],
  capabilities: [],
  narratives: [{ narrativeId: "n-continuity" }],
  writebackContract: { checkpoints: ["before-turn"], requiredFields: [], api: "POST /api/harness/memory/candidates", cli: "facet spec memory writeback" },
};

function writeFakeAgent(dir) {
  const file = path.join(dir, "continuity-agent.mjs");
  fs.writeFileSync(file, `#!${process.execPath}
import { readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
const STORE = process.env.FAKE_ACP_STORE;
const LOG = process.env.FAKE_ACP_LOG;
const QUOTA = process.env.FAKE_ACP_QUOTA_ONCE;
const load = () => { try { return existsSync(STORE) ? JSON.parse(readFileSync(STORE, "utf8")) : { sessions: {} }; } catch { return { sessions: {} }; } };
const save = (s) => writeFileSync(STORE, JSON.stringify(s));
const log = (row) => { if (LOG) appendFileSync(LOG, JSON.stringify(row) + "\\n"); };
const out = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
let buf = "";
process.on("uncaughtException", (e) => { try { appendFileSync(LOG + ".err", String(e && e.stack || e) + "\\n"); } catch {} process.exit(1); });
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === undefined || m.id === undefined) continue;
    const { id, method, params } = m;
    if (method === "initialize") {
      out({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: true } } } });
      continue;
    }
    if (method === "session/new") {
      const s = load();
      const sid = "sess-" + randomUUID();
      s.sessions[sid] = { remembered: null, prompts: 0 };
      save(s);
      log({ method, sid, sessionId: params?.sessionId ?? null, hasMetaPrompt: Boolean(params?._meta?.systemPrompt?.append) });
      writeFileSync(process.env.FAKE_ACP_NEW_META || (LOG + ".meta"), String(params?._meta?.systemPrompt?.append || ""));
      out({ jsonrpc: "2.0", id, result: { sessionId: sid } });
      continue;
    }
    if (method === "session/load") {
      const s = load();
      log({ method, sessionId: params?.sessionId ?? null, existed: Boolean(s.sessions[params?.sessionId]) });
      if (!s.sessions[params?.sessionId]) {
        out({ jsonrpc: "2.0", id, error: { code: -32602, message: "unknown session " + params?.sessionId } });
        continue;
      }
      out({ jsonrpc: "2.0", id, result: {} });
      continue;
    }
    if (method === "session/resume") {
      log({ method, sessionId: params?.sessionId ?? null });
      out({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
      continue;
    }
    if (method === "session/prompt") {
      const s = load();
      const sid = params?.sessionId;
      const rec = s.sessions[sid] || (s.sessions[sid] = { remembered: null, prompts: 0 });
      rec.prompts += 1;
      const text = (Array.isArray(params?.prompt) ? params.prompt : []).map((b) => (typeof b?.text === "string" ? b.text : "")).join("");
      if (text.includes("QUOTA_ONCE") && QUOTA && !existsSync(QUOTA)) {
        writeFileSync(QUOTA, "1");
        rec.remembered = rec.remembered || ("海獭-" + String(sid).slice(-4));
        s.sessions[sid] = rec;
        save(s);
        log({ method: "session/prompt", sessionId: sid, quotaFailure: true });
        out({ jsonrpc: "2.0", id, error: { code: -32000, message: "429 Too Many Requests: quota exceeded (710022004)" } });
        continue;
      }
      const remembered = /记住词=([^\\s，。]+)/.exec(text)?.[1];
      if (remembered) rec.remembered = remembered;
      s.sessions[sid] = rec;
      save(s);
      log({ method: "session/prompt", sessionId: sid, quotaFailure: false });
      const answer = text.includes("记住词是什么")
        ? "词=" + (rec.remembered || "（不知道）")
        : text.includes("QUOTA_ONCE")
          ? "resumed:" + (rec.remembered || "（空）")
          : "OK:" + (rec.remembered || "none");
      out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } });
      out({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      continue;
    }
    // set_config_option / set_model / list / anything else
    out({ jsonrpc: "2.0", id, result: {} });
  }
});
`, { mode: 0o755 });
  return file;
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-acp-continuity-"));
  const fake = writeFakeAgent(dir);
  const check = spawnSync(process.execPath, ["--check", fake], { encoding: "utf8" });
  if (check.status !== 0) throw new Error(`fake agent syntax error: ${check.stderr}`);
  const env = { ...process.env };
  for (const key of [
    "FACET_ACP_BIN", "FACET_WORK_ACP_SPEC", "FACET_MCP_OBLIGATIONS", "FACET_MEMORY_TOKEN", "FACET_MEMORY_MCP_URL",
    "FACET_LIBRARY_MCP_SCRIPT", "YONGYI_TOKEN", "YONGYI_URL",
  ]) delete env[key];
  for (const key of Object.keys(env)) if (key.startsWith("YONGYI_TOKEN_")) delete env[key];
  const fakeEnv = {
    FAKE_ACP_STORE: path.join(dir, "acp-store.json"),
    FAKE_ACP_LOG: path.join(dir, "acp-log.jsonl"),
    FAKE_ACP_QUOTA_ONCE: path.join(dir, "quota.flag"),
    FAKE_ACP_NEW_META: path.join(dir, "new-meta.txt"),
  };
  env.FACET_WORK_ACP_SPEC = JSON.stringify({ command: process.execPath, args: [fake], harness: "acp", cwd: dir, env: fakeEnv });
  Object.assign(env, fakeEnv);
  env.FACET_WORK_MEMORY_CONTEXT = "1";
  env.FACET_WORK_CAPSET_CONTEXT = "1";
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  return { dir, env, stamp };
}

function fakeMemoryStore() {
  return {
    async ensureSchema() {},
    async memoryContextPack() { return MEMORY_PACK; },
    async close() {},
  };
}

function logs(dir) {
  const f = path.join(dir, "acp-log.jsonl");
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
}

function makeTask(id, { sessionKey, prompt, cwd = "/tmp" }) {
  const capabilitySet = makeCapabilitySet();
  const task = {
    id,
    card: {
      schema: "run-card/1",
      id,
      title: `continuity ${id}`,
      input: {
        prompt,
        cwd,
        ...(sessionKey ? { sessionKey } : {}),
        harnessRetry: { maxAttempts: 4, baseDelayMs: 1, maxDelayMs: 5 },
        goalLoop: { goalId: "continuity-1", roundNumber: 1, localAttempts: 1, ciRetries: 0 },
      },
      capabilitySet,
      allowed_harnesses: ["acp"],
    },
  };
  return task;
}

test("resumable ACP session: session/load first, stable goal sessionKey keeps raw context across work tasks", async () => {
  const { dir, env, stamp } = setup();
  const sessionKey = `goal:continuity-${stamp}`;
  try {
    const first = makeTask("goal-continuity-1-r1-a1-c0", { sessionKey, prompt: "记住词=蓝鲸7742 请在会话里保留。", cwd: dir });
    const opened1 = await openWorkHarnessSession(first, { env, cwd: dir, harnessLayerStore: fakeMemoryStore() });
    try {
      assert.equal(opened1.sessionId, `facet-goal-${sessionKey}-acp`);
      assert.equal(opened1.sessionKey, sessionKey);
      assert.ok(opened1.runtimeAssembly, "runtime assembly summary is returned");
      assert.equal(opened1.runtimeAssembly.mode, "ephemeral-sandbox");
      assert.equal(opened1.runtimeAssembly.capabilityCount, 1);
      assert.equal(opened1.runtimeAssembly.memoryAddress, "hmem:default:finddata:project");
      assert.equal(opened1.runtimeAssembly.sessionKey, sessionKey);
      assert.equal(opened1.runtimeAssembly.resumable, true);
      assert.deepEqual(opened1.runtimeAssembly.mountedCounts, { skills: 0, mcp: 0, apis: 0, rbac: 0, knowledge: 0, tools: 1 });
      const t1 = await opened1.session.turn("记住词=蓝鲸7742 请在会话里保留。", { taskId: first.id });
      assert.equal(t1.stopReason, "end_turn");
      assert.equal(t1.resumed, "new");
    } finally {
      await opened1.session.stop();
    }
    const meta = fs.readFileSync(env.FAKE_ACP_NEW_META, "utf8");
    assert.match(meta, /运行时装配（runtime-assembly\/1/);
    assert.match(meta, /持久层 capability：1 项/);
    assert.match(meta, /持久层 memory：地址 hmem:default:finddata:project · 1 条记忆/);
    assert.ok(meta.includes(`可恢复会话：key=${sessionKey}`));

    // A later work task (new task id/round) with the same goal session key opens
    // a fresh ACP process and session/loads the SAME agent-side conversation.
    const second = makeTask("goal-continuity-1-r2-a1-c0", { sessionKey, prompt: "记住词是什么？", cwd: dir });
    const opened2 = await openWorkHarnessSession(second, { env, cwd: dir, harnessLayerStore: fakeMemoryStore() });
    try {
      assert.equal(opened2.sessionId, opened1.sessionId);
      const t2 = await opened2.session.turn("记住词是什么？", { taskId: second.id });
      assert.equal(t2.resumed, "resume");
      assert.match(t2.text, /蓝鲸7742/);
    } finally {
      await opened2.session.stop();
    }
    const log = logs(dir);
    assert.equal(log.filter((r) => r.method === "session/new").length, 1, "only one session/new across two work tasks");
    const loads = log.filter((r) => r.method === "session/load");
    assert.equal(loads.length, 1);
    assert.equal(loads[0].existed, true);
    assert.equal(log.filter((r) => r.method === "session/resume").length, 0, "standard session/load is tried before legacy resume");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("session harness executor settles quota failures as quota_exhausted without retrying", async () => {
  const { dir, env, stamp } = setup();
  const sessionKey = `goal:quota-${stamp}`;
  try {
    let openCalls = 0;
    const sleeps = [];
    const executor = createSessionHarnessExecutor({
      name: "harness",
      sleep: async (ms) => { sleeps.push(ms); },
      openSession: async (task) => {
        openCalls += 1;
        return openWorkHarnessSession(task, { env, cwd: dir, harnessLayerStore: fakeMemoryStore() });
      },
    });
    const task = makeTask("goal-continuity-1-r1-a1-c0", {
      sessionKey,
      prompt: "QUOTA_ONCE 继续迭代",
      cwd: dir,
    });
    const draft = await executor.execute(task);
    const errLog = env.FAKE_ACP_LOG + ".err";
    const debug = fs.existsSync(errLog) ? fs.readFileSync(errLog, "utf8") : "";
    // Quota exhaustion is an operator signal, not jitter: it must fail closed
    // with its own failure class instead of retrying inside the same tick.
    assert.equal(draft.success, false, `${draft.error || ""}\nlog=${JSON.stringify(logs(dir))}\nerr=${debug}`);
    assert.equal(draft.failureClass, "quota_exhausted");
    assert.equal(draft.retryable, false);
    assert.equal(draft.evidence.failureClass, "quota_exhausted");
    assert.equal(draft.evidence.retryable, false);
    assert.equal(draft.facts.attempts, undefined, "no second attempt is burned on quota exhaustion");
    assert.equal(draft.evidence.attemptHistory, undefined);
    assert.equal(openCalls, 1);
    assert.deepEqual(sleeps, []);
    const log = logs(dir);
    assert.equal(log.filter((r) => r.method === "session/new").length, 1);
    assert.equal(log.filter((r) => r.method === "session/load").length, 0);
    assert.equal(log.filter((r) => r.quotaFailure === true).length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("session harness executor does not retry non-retryable failures (MCP startup / auth)", async () => {
  const dir = os.tmpdir();
  let calls = 0;
  const executor = createSessionHarnessExecutor({
    name: "harness",
    sleep: async () => { throw new Error("must not sleep"); },
    openSession: async () => {
      calls += 1;
      return {
        async turn() { throw new Error("MCP server startup failed"); },
        async stop() {},
      };
    },
  });
  const task = makeTask("t-nonretry", { sessionKey: "goal:x", prompt: "go", cwd: dir });
  const draft = await executor.execute(task);
  assert.equal(draft.success, false);
  assert.equal(calls, 1);
  assert.ok(!draft.evidence || draft.evidence.attempts === undefined);
});