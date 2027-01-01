// tide-v2 ACPTaskRunner tests — ⑤
// Run: node --test agent-runner/acp-task-runner.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AcpTaskRunner } from "./acp-task-runner.js";
import { AcpHarnessAdapter } from "./harness/acp.js";

const FAKE_AGENT = fileURLToPath(new URL("../scripts/lib/dsh-contracts/fake-acp-agent.mjs", import.meta.url));
const silent = { log() {}, warn() {}, error() {} };

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("⑤ 每 session 串行 FIFO；closeTask 先排空再 release", async () => {
  const calls = [];
  let releaseAfter = null;
  let active = 0;
  let maxActive = 0;
  const adapter = {
    async turn(_key, prompt) {
      active += 1;
      maxActive = Math.max(maxActive, active);
      calls.push(`start:${prompt}`);
      await new Promise((r) => setTimeout(r, prompt === "slow" ? 40 : 10));
      calls.push(`end:${prompt}`);
      active -= 1;
      return { text: `ok:${prompt}` };
    },
    async releaseSession(key) {
      releaseAfter = [...calls];
      return { ok: true, key };
    },
  };
  const runner = new AcpTaskRunner({ adapter, log: silent });

  const slow = runner.enqueue("t1", 1, () => adapter.turn("k", "slow"));
  const fast = runner.enqueue("t1", 1, () => adapter.turn("k", "fast"));
  const closed = runner.closeTask("t1", 1);
  const [a, b] = await Promise.all([slow, fast]);
  const close = await closed;
  assert.equal(a.text, "ok:slow");
  assert.equal(b.text, "ok:fast");
  assert.deepEqual(calls, ["start:slow", "end:slow", "start:fast", "end:fast"]);
  assert.deepEqual(releaseAfter, calls, "release must run after the queue drained");
  assert.equal(close.drained, true);
  assert.equal(runner.queueDepth("t1", 1), 0);
  await assert.rejects(runner.enqueue("t1", 1, async () => "late"), /ACPTASK_SESSION_CLOSED/);
});

test("⑤ 两个任务并行、各自 session 不串", async () => {
  const running = [];
  const adapter = {
    async turn(key, prompt, { cwd }) {
      running.push({ key, prompt, cwd });
      await new Promise((r) => setTimeout(r, 30));
      return { text: `${prompt}@${cwd}` };
    },
    async releaseSession() { return { ok: true }; },
  };
  const runner = new AcpTaskRunner({ adapter, log: silent });
  const [a, b] = await Promise.all([
    runner.runTask({ taskId: "t1", attempt: 1 }, { attempt: 1, cwd: "/w1", prompt: "p1" }),
    runner.runTask({ taskId: "t2", attempt: 2 }, { attempt: 2, cwd: "/w2", prompt: "p2" }),
  ]);
  assert.equal(a.text, "p1@/w1");
  assert.equal(b.text, "p2@/w2");
  assert.equal(running.length, 2);
  assert.notEqual(running[0].key, running[1].key);
  assert.deepEqual(runner.openSessionKeys(), []);
});

test("⑤ 真 ACP：per-task cwd 各自 session/new，finally 后 adapter 无 session", async () => {
  const root = tmp("acp-runner-root-");
  const w1 = tmp("acp-task-w1-");
  const w2 = tmp("acp-task-w2-");
  const logFile = path.join(root, "events.jsonl");
  const adapter = new AcpHarnessAdapter({
    key: "test",
    spawnSpec: {
      command: process.execPath,
      args: [FAKE_AGENT],
      cwd: root,
      env: { ...process.env, FAKE_ACP_LOG: logFile, FAKE_ACP_REPLY: "tide-ok" },
    },
    log: silent,
  });
  await adapter.start();
  const runner = new AcpTaskRunner({ adapter, log: silent });
  try {
    const [a, b] = await Promise.all([
      runner.runTask({ taskId: "task-a", attempt: 1 }, { attempt: 1, cwd: w1, prompt: "job a" }),
      runner.runTask({ taskId: "task-b", attempt: 2 }, { attempt: 2, cwd: w2, prompt: "job b" }),
    ]);
    assert.match(a.text, /tide-ok/);
    assert.match(b.text, /tide-ok/);
    assert.deepEqual(adapter.listSessions(), [], "finally must release both sessions");
    assert.deepEqual(runner.openSessionKeys(), []);
    const events = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const news = events.filter((e) => e.event === "session/new");
    const prompts = events.filter((e) => e.event === "session/prompt");
    assert.equal(news.length, 2, "one session/new per task");
    assert.deepEqual(news.map((e) => e.cwd).sort(), [w1, w2].sort());
    assert.deepEqual(prompts.map((e) => e.text).sort(), ["job a", "job b"]);
  } finally {
    await adapter.stop();
    for (const d of [root, w1, w2]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("⑤ releaseSession 后同 key 再 turn 走 session/new（不 resume）", async () => {
  const root = tmp("acp-release-root-");
  const logFile = path.join(root, "events.jsonl");
  const prevTranscriptIndex = process.env.FACET_ACP_TRANSCRIPTS_INDEX;
  process.env.FACET_ACP_TRANSCRIPTS_INDEX = path.join(root, "acp-transcripts.json");
  const adapter = new AcpHarnessAdapter({
    key: "test",
    spawnSpec: { command: process.execPath, args: [FAKE_AGENT], cwd: root, env: { ...process.env, FAKE_ACP_LOG: logFile } },
    log: silent,
  });
  await adapter.start();
  try {
    const one = await adapter.turn("ctx-1", "one");
    assert.match(one.text, /fake acp ok/);
    const released = await adapter.releaseSession("ctx-1");
    assert.equal(released.ok, true);
    assert.deepEqual(adapter.listSessions(), []);
    const two = await adapter.turn("ctx-1", "two");
    assert.match(two.text, /fake acp ok/);
    const events = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const news = events.filter((e) => e.event === "session/new");
    assert.equal(news.length, 2);
    assert.equal(events.filter((e) => e.event === "session/prompt").length, 2);
    // Persisted map carries the NEW agent session id, never the released one.
    const storePath = path.join(root, ".facet-acp-sessions.json");
    if (fs.existsSync(storePath)) {
      assert.equal(JSON.parse(fs.readFileSync(storePath, "utf8"))["ctx-1"], news[1].sessionId);
    }
  } finally {
    await adapter.stop();
    if (prevTranscriptIndex === undefined) delete process.env.FACET_ACP_TRANSCRIPTS_INDEX;
    else process.env.FACET_ACP_TRANSCRIPTS_INDEX = prevTranscriptIndex;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
