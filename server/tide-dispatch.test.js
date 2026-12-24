// tide-v2 task card + dispatch tests — ②③
// Run: node --test server/tide-dispatch.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";
import { AcpTaskRunner } from "../agent-runner/acp-task-runner.js";
import { attachWorkerPool } from "./worker-slots.js";
import {
  configureWaveLedgerDb,
  createWave,
  createTask,
  getTask,
  offerTask,
  claimTask,
  startTask,
  settleTask,
  listTaskOffers,
  listTaskEvents,
} from "../lib/wave-ledger.js";
import { buildTideTaskCard, readTideTaskCard, buildTidePrompt } from "./tide-task-card.js";
import { registerTideCard, planOffers, dispatchTask, dispatchOffered, settleCrossRepoPair } from "./tide-dispatch.js";

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-dispatch-"));
  configureWaveLedgerDb(path.join(dir, "fleets.db"));
  return dir;
}

function wave(n = 1) {
  return createWave({ capacity: 3, wipMultiplier: 2, customId: `wave-${n}-${Date.now()}` });
}

function card(w, i = 0, overrides = {}) {
  return buildTideTaskCard({
    taskId: overrides.taskId ?? `task-${i}`,
    title: `切片 ${i}`,
    prompt: `实现切片 ${i}`,
    waveId: w.waveId,
    changeId: "tide-v2-task-lease-acp-workers",
    repo: "/Users/chengsishi/finddata/paas-tide",
    baseSha: "3ea3e6f6e",
    branch: "integrate/tide",
    fileWhitelist: ["lib/wave-ledger.js"],
    acceptance: [{ kind: "command-succeeds", target: "node --test lib/task-ledger.test.js" }],
    deadlineSeconds: 1800,
    ...overrides,
  });
}

function fakeRunner(onRun = null) {
  const calls = [];
  return {
    name: "fake",
    calls,
    async runTask(task, { attempt, cwd, prompt }) {
      calls.push({ taskId: task.taskId, attempt, cwd, prompt });
      if (onRun) return onRun(task, { attempt, cwd, prompt });
      return { text: `done:${task.taskId}#${attempt}`, usage: { totalTokens: 1 } };
    },
  };
}

test("② 卡片完整往返；缺 acceptance / base_sha 拒绝（不填默认值）", () => {
  freshDb();
  const w = wave(1);
  const c = card(w, 1);
  assert.equal(c.schema, "run-card/1");
  assert.equal(c.id, "task-1");
  assert.deepEqual(c.source.tide.fileWhitelist, ["lib/wave-ledger.js"]);
  const back = readTideTaskCard(c);
  assert.equal(back.baseSha, "3ea3e6f6e");
  assert.equal(back.repo, "/Users/chengsishi/finddata/paas-tide");
  assert.equal(back.branch, "integrate/tide");
  const prompt = buildTidePrompt(c);
  assert.match(prompt, /任务说明:\n实现切片 1/);
  assert.match(prompt, /只允许改这些文件/);
  assert.match(prompt, /node --test lib\/task-ledger\.test\.js/);
  assert.match(prompt, /不要提交/);
  // No executor address in the card.
  const wire = JSON.stringify(c);
  assert.equal(/session/i.test(wire), false);
  assert.equal(wire.includes("worktree"), false);

  assert.throws(
    () => buildTideTaskCard({
      taskId: "task-no-acceptance",
      prompt: "p",
      waveId: w.waveId,
      repo: "/Users/chengsishi/finddata/paas-tide",
      baseSha: "3ea3e6f6e",
      branch: "integrate/tide",
      fileWhitelist: ["lib/wave-ledger.js"],
      acceptance: [],
      deadlineSeconds: 60,
    }),
    /TIDE_CARD_ACCEPTANCE_REQUIRED/,
  );
  assert.throws(
    () => card(w, 3, { baseSha: "" }),
    /TIDE_CARD_BASE_SHA_REQUIRED/,
  );
  assert.throws(
    () => card(w, 4, { fileWhitelist: [] }),
    /TIDE_CARD_FILE_WHITELIST_REQUIRED/,
  );
});

test("② WIP 闸：20 个待派 + 容量 3 → 只 offer 6，其余点名 wip_full", () => {
  freshDb();
  const w = wave(2);
  for (let i = 0; i < 20; i += 1) {
    const c = card(w, i, { taskId: `wip-${String(i).padStart(2, "0")}`, priority: i % 5 });
    registerTideCard(c, { priority: i % 5 });
  }
  const plan = planOffers({ waveId: w.waveId, capacity: 3, wipMultiplier: 2 });
  assert.equal(plan.wipLimit, 6);
  assert.equal(plan.offered.length, 6);
  assert.equal(plan.left.length, 14);
  assert.equal(plan.left.every((x) => x.reason === "wip_full"), true);
  assert.equal(listTaskOffers(w.waveId).length, 6);
  // Highest priority is offered first: priorities 4 exist for i%5===4.
  assert.equal(plan.offered.some((x) => x.priority === 4), true);
});

test("② 派发按任务：happy path 一次 claim/一次 run/一次 settle，attempt=1", async () => {
  freshDb();
  const w = wave(3);
  registerTideCard(card(w, 0));
  offerTask("task-0");
  const runner = fakeRunner();
  const r = await dispatchTask({ taskId: "task-0", agent: "w1", runner, cwd: "/tmp/wt-task-0" });
  assert.equal(r.ok, true);
  // New contract: worker normal return lands in ready, NOT done
  assert.equal(r.status, "ready");
  assert.equal(r.attempt, 1);
  assert.equal(runner.calls.length, 1);
  assert.equal(runner.calls[0].attempt, 1);
  const t = getTask("task-0");
  assert.equal(t.status, "ready");
  assert.equal(t.attempt, 1);
  assert.deepEqual(t.evidenceRef.text, "done:task-0#1");
  const kinds = listTaskEvents("task-0").map((e) => e.kind);
  assert.ok(kinds.includes("task.claimed"));
  assert.ok(kinds.includes("task.settled"));
});

test("② 重复派发不跑第二次：存储在唯一约束处拒绝", async () => {
  freshDb();
  const w = wave(4);
  registerTideCard(card(w, 0));
  offerTask("task-0");
  const runner = fakeRunner();
  const first = await dispatchTask({ taskId: "task-0", agent: "w1", runner });
  assert.equal(first.ok, true);
  // A settled task is `ready` now (done is gate-only, wire-tide-gate 2.1), so
  // re-offer is possible by design; the duplicate path this pins is a racing
  // second dispatch on a LIVE claim — simulate with a slow runner.
  registerTideCard(card(w, 1, { taskId: "task-dup" }));
  offerTask("task-dup");
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = fakeRunner(async () => { await gate; return { text: "once" }; });
  const a = dispatchTask({ taskId: "task-dup", agent: "w1", runner: slow });
  const b = dispatchTask({ taskId: "task-dup", agent: "w2", runner: slow });
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, false);
  assert.equal(rb.stage, "claim");
  assert.equal(rb.code, "busy");
  assert.equal(slow.calls.length, 1, "the losing dispatch must not run the body");
});

test("② role/post 参数被拒：派发入口只认任务", async () => {
  freshDb();
  const w = wave(5);
  registerTideCard(card(w, 0));
  offerTask("task-0");
  await assert.rejects(
    dispatchTask({ taskId: "task-0", runner: fakeRunner(), role: "implementer" }),
    /TIDE_DISPATCH_TAKES_TASKS_ONLY/,
  );
  await assert.rejects(
    dispatchTask({ taskId: "task-0", runner: fakeRunner(), post: "实施岗" }),
    /TIDE_DISPATCH_TAKES_TASKS_ONLY/,
  );
});

test("② assign 是显式例外：未指派者拿不到，指派者拿到", async () => {
  freshDb();
  const w = wave(6);
  registerTideCard(card(w, 0));
  const { assignWaveTask } = await import("./tide-dispatch.js");
  assignWaveTask("task-0", { agent: "w9", reason: "同一任务改派以避开半成品分支" });
  offerTask("task-0");
  const denied = await dispatchTask({ taskId: "task-0", agent: "w1", runner: fakeRunner() });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "assigned_elsewhere");
  assert.equal(denied.assignTo, "w9");
  const ok = await dispatchTask({ taskId: "task-0", agent: "w9", runner: fakeRunner() });
  assert.equal(ok.ok, true);
});

test("⑤ 中断不进失败分母：interrupted → ready → 重派 attempt+1", async () => {
  freshDb();
  const w = wave(7);
  registerTideCard(card(w, 0));
  offerTask("task-0");
  const interrupted = fakeRunner(async () => {
    throw Object.assign(new Error("signal"), { code: "INTERRUPTED_BY_SIGNAL" });
  });
  const r1 = await dispatchTask({ taskId: "task-0", agent: "w1", runner: interrupted });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, "interrupted");
  let t = getTask("task-0");
  assert.equal(t.status, "ready");
  assert.equal(t.attempt, 1);
  const close = listTaskEvents("task-0").filter((e) => e.kind === "task.settled").at(-1);
  assert.equal(close.detail.reason, "interrupted");
  assert.equal(close.detail.countsAsFailure, false);

  offerTask("task-0");
  const r2 = await dispatchTask({ taskId: "task-0", agent: "w1", runner: fakeRunner() });
  assert.equal(r2.ok, true);
  assert.equal(r2.attempt, 2);
  // New contract: normal return lands in ready, not done
  t = getTask("task-0");
  assert.equal(t.status, "ready");
  assert.equal(t.attempt, 2);
});

test("② dispatchOffered 按 limit 逐任务跑，每个任务独立 attempt/session", async () => {
  freshDb();
  const w = wave(8);
  registerTideCard(card(w, 0, { taskId: "seq-0" }));
  registerTideCard(card(w, 1, { taskId: "seq-1" }));
  offerTask("seq-0");
  offerTask("seq-1");
  const runner = fakeRunner();
  const r = await dispatchOffered({ waveId: w.waveId, agent: "w1", runner, limit: 2, cwdForTask: (t) => `/tmp/${t.taskId}` });
  assert.equal(r.dispatched, 2);
  assert.equal(r.results.every((x) => x.ok), true);
  assert.equal(runner.calls.length, 2);
  assert.deepEqual(runner.calls.map((c) => c.taskId).sort(), ["seq-0", "seq-1"]);
});

test("⑤ 真 ACP + 外部槽：两任务并行、各自 session、finally 后 adapter 无 session", async () => {
  freshDb();
  const w = wave(9);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-acp-root-"));
  const w1 = fs.mkdtempSync(path.join(os.tmpdir(), "tide-acp-w1-"));
  const w2 = fs.mkdtempSync(path.join(os.tmpdir(), "tide-acp-w2-"));
  const logFile = path.join(root, "events.jsonl");
  const adapter = new AcpHarnessAdapter({
    key: "tide-test",
    spawnSpec: {
      command: process.execPath,
      args: [fileURLToPath(new URL("../scripts/lib/dsh-contracts/fake-acp-agent.mjs", import.meta.url))],
      cwd: root,
      env: { ...process.env, FAKE_ACP_LOG: logFile, FAKE_ACP_REPLY: "tide-acp-ok" },
    },
    log: { log() {}, warn() {}, error() {} },
  });
  process.env.CELL_TASK_WORKER_MAX = "2";
  const p = attachWorkerPool({ broadcast() {}, workerSpawnParams: {} });
  await adapter.start();
  const runner = new AcpTaskRunner({ adapter, log: { log() {}, warn() {}, error() {} } });
  try {
    // Distinct changes: this case exercises ACP external-slot parallelism, and
    // tide-intra-change-parallel 1.1's same-change claim gate would reject the
    // second card if both shared changeId + whitelist (2026-12-24 CI shard 2).
    registerTideCard(card(w, 0, { taskId: "acp-0", changeId: "tide-acp-parallel-a" }));
    registerTideCard(card(w, 1, { taskId: "acp-1", changeId: "tide-acp-parallel-b" }));
    offerTask("acp-0");
    offerTask("acp-1");
    const slot = (label, fn) => p.runExternalInSlot(label, fn, { timeoutMs: 5000 });
    const [r0, r1] = await Promise.all([
      dispatchTask({ taskId: "acp-0", agent: "w1", runner, cwd: w1, withSlot: slot }),
      dispatchTask({ taskId: "acp-1", agent: "w1", runner, cwd: w2, withSlot: slot }),
    ]);
    assert.equal(r0.ok, true);
    assert.equal(r1.ok, true);
    // New contract: normal return lands in ready, not done
    assert.equal(getTask("acp-0").status, "ready");
    assert.equal(getTask("acp-1").status, "ready");
    assert.deepEqual(adapter.listSessions(), []);
    const events = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(events.filter((e) => e.event === "session/new").length, 2);
    assert.deepEqual(events.filter((e) => e.event === "session/new").map((e) => e.cwd).sort(), [w1, w2].sort());
  } finally {
    await adapter.stop();
    p.shutdown();
    delete process.env.CELL_TASK_WORKER_MAX;
    for (const d of [root, w1, w2]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("turn deadline: a never-resolving turn becomes blocked/turn_timeout, never hangs", async () => {
  freshDb();
  const hangRunner = { name: "hang", async runTask() { return new Promise(() => {}); } };
  const t0 = Date.now();
  const w = wave(1);
  registerTideCard(card(w, 0));
  offerTask("task-0");
  const r = await dispatchTask({
    taskId: "task-0",
    agent: "w1",
    runner: hangRunner,
    turnDeadlineMs: 150, // 150ms deadline, well under the test's own timeout
  });
  const elapsed = Date.now() - t0;
  assert.equal(r.ok, false, "a timed-out turn is not ok");
  assert.equal(r.reason, "incomplete", "settles the ledger's terminal reason (re-runnable)");
  assert.equal(r.turnOutcome, "turn_timeout", "but the turn outcome is specifically turn_timeout");
  assert.equal(r.stage, "turn_timeout");
  assert.ok(elapsed < 5000, `dispatch must return near the deadline, not hang (took ${elapsed}ms)`);
});

// Task 14.6: task.session event records all three session ids
test("task.session event records facetSessionId, flotillaSessionId, acpSessionId", async () => {
  freshDb();
  const w = wave(10);
  registerTideCard(card(w, 0, { taskId: "session-test" }));
  offerTask("session-test");
  const runner = fakeRunner(() => ({
    text: "done",
    usage: { totalTokens: 1 },
    facetSessionId: "facet-abc123",
    flotillaSessionId: "flotilla-def456",
    acpSessionId: "acp-ghi789",
  }));
  await dispatchTask({ taskId: "session-test", agent: "w1", runner });
  const events = listTaskEvents("session-test");
  const sessionEvent = events.find((e) => e.kind === "task.session");
  assert.ok(sessionEvent, "task.session event must be recorded");
  // 52debc44cf（tide-interrupted-task-resume A2）起只写非空 model/cost（且按已有
  // task.session 去重补写）；无 evalCtx / 无 model/cost 时不再塞 null 占位。
  assert.deepEqual(sessionEvent.detail, {
    facetSessionId: "facet-abc123",
    flotillaSessionId: "flotilla-def456",
    acpSessionId: "acp-ghi789",
    usage: { totalTokens: 1 },
  });
});

// Task 14.6 (review r4 should-fix #2): a real flotilla worker does not hoist its
// ids to the result top level — worker-slots.js attaches them under
// `detail.flotilla` (flotillaEvidence shape). The event must be reachable from
// that shape too, or the "three ids in one event" acceptance stays dead.
test("task.session event reads the worker-shaped detail.flotilla evidence", async () => {
  freshDb();
  const w = wave(11);
  registerTideCard(card(w, 0, { taskId: "session-flotilla-detail" }));
  offerTask("session-flotilla-detail");
  const runner = fakeRunner(() => ({
    text: "done",
    usage: { totalTokens: 1 },
    ok: true,
    detail: {
      flotilla: {
        sessionId: "fl-detail-1",
        acpSessionId: "acp-detail-1",
        acpxRecordId: "rec-detail-1",
        status: "active",
      },
      laneId: "lane-x",
    },
  }));
  await dispatchTask({ taskId: "session-flotilla-detail", agent: "w1", runner });
  const sessionEvent = listTaskEvents("session-flotilla-detail").find((e) => e.kind === "task.session");
  assert.ok(sessionEvent, "task.session event must be recorded from detail.flotilla");
  assert.equal(sessionEvent.detail.flotillaSessionId, "fl-detail-1");
  assert.equal(sessionEvent.detail.acpSessionId, "acp-detail-1");
});

// ── 2.4 companion: the cross-repo pairing lane declares its own evidence set ──
// completeTask now refuses a `done` whose gate does not name a complete check
// set. The pairing lane judges ONE thing (did every side land), so it must
// declare exactly that check — otherwise a legitimate paired landing would be
// rejected as "no evidence" and the parent would sit in ready forever.
async function readyParent(taskId) {
  const w = wave(1);
  createTask({
    taskId,
    waveId: w.waveId,
    changeId: "cross-repo-demo",
    repo: "/r/parent",
    baseSha: "a".repeat(40),
    branch: "b",
    fileWhitelist: ["x.js"],
    acceptance: [{ id: "a1", kind: "exit-code", expect: 0 }],
    card: {},
  });
  offerTask(taskId);
  claimTask(taskId, { agent: "w1" });
  startTask(taskId, { agent: "w1" });
  settleTask(taskId, { agent: "w1", reason: "ok" });
  assert.equal(getTask(taskId).status, "ready");
}

test("cross-repo parent: every side landed -> done (pairing check is its evidence)", async () => {
  freshDb();
  await readyParent("pair-ok");
  const r = settleCrossRepoPair({
    parentTaskId: "pair-ok",
    repos: [{ id: "left" }, { id: "right" }],
    landed: { left: true, right: { status: "merged" } },
    pairId: "pair-1",
  });
  assert.equal(r.ok, true, JSON.stringify(r.completed));
  assert.equal(r.verdict, "paired");
  assert.equal(getTask("pair-ok").status, "done");
});

test("cross-repo parent: one side landed -> blocked, never done", async () => {
  freshDb();
  await readyParent("pair-half");
  const r = settleCrossRepoPair({
    parentTaskId: "pair-half",
    repos: [{ id: "left" }, { id: "right" }],
    landed: { left: true },
    pairId: "pair-2",
  });
  assert.equal(r.ok, true);
  assert.equal(r.verdict, "blocked");
  assert.equal(r.reason, "unpaired_cross_repo");
  assert.equal(getTask("pair-half").status, "blocked");
});
