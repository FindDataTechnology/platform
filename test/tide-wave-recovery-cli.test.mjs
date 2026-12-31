// ── tide-wave-recovery-cli: 恢复动作只能走 CLI，SQL 不再是一等公民 ─────────────
//
// 2026-12-12 b7 的挂死实录：波次留在 open、卡留在 running，恢复只有
// `sqlite3 UPDATE wave_ledger`。本文件钉住 change 的两条判据：
//   1.1 `tide wave close <waveId> [--force]`：非终态卡在 → 拒绝并点名
//       taskId+status（exit 1）；--force 强关且每张留下的卡有
//       `task.wave_forced_closed`（带操作者）；已 closed 幂等（exit 0）。
//   1.2 cancel 最后一卡自动关波（记 `task.wave_auto_closed`）；中途 cancel
//       波次保持 open 且 `tide status` 标 `[open: N 卡未终态]`。
//
//   node --test test/tide-wave-recovery-cli.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const TIDE = path.join(REPO, "scripts", "tide.mjs");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-wave-recovery-"));
const DB = path.join(dir, "tide.db");
process.env.TIDE_DB = DB;

const m = await import(path.join(REPO, "lib", "wave-ledger.js"));
m.configureWaveLedgerDb(DB);

/** Run the REAL wrapper — exit codes and output bytes are the evidence. */
function runTide(args, dbFile = DB) {
  return spawnSync(process.execPath, [TIDE, ...args, "--db", dbFile], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, TIDE_DB: dbFile },
  });
}

/** One claimable card in the fixture wave. */
function seedCard(taskId, waveId) {
  m.createTask({
    taskId,
    waveId,
    changeId: taskId,
    repo: dir,
    baseSha: "e30f7ca67b3a7b639415fe0ff94f9c6aa05e7189",
    branch: "tide/wrc8",
    fileWhitelist: ["lib/x.js"],
    acceptance: [{ id: "a", text: "done" }],
    card: { title: taskId },
  });
}

/** Walk a card through legal edges (a fixture needs a real `done`/`running`). */
function walk(taskId, ...hops) {
  for (const hop of hops) {
    const r = m.taskTransitionById(taskId, hop);
    assert.equal(r.ok, true, `fixture 步进失败 ${taskId} -> ${hop}: ${JSON.stringify(r)}`);
  }
}

const eventsOf = (taskId, kind) => m.listTaskEvents(taskId).filter((e) => e.kind === kind);

// ── 1.1 wave close：拒绝 → --force → 幂等 ─────────────────────────────────

test("1.1 非终态卡在 → wave close 拒绝并点名 taskId+status（exit 1，波次仍 open）", () => {
  const w = m.createWave({ capacity: 3, customId: "wave-1.1-refuse" });
  seedCard("bl-11-done", w.waveId);
  walk("bl-11-done", "offered", "leased", "running", "done");
  seedCard("bl-11-running", w.waveId);
  walk("bl-11-running", "offered", "leased", "running");

  const refused = runTide(["wave", "close", w.waveId]);
  const out = `${refused.stdout}${refused.stderr}`;
  assert.equal(refused.status, 1, `有非终态卡必须 exit 1，实得 ${refused.status}；out=${out}`);
  assert.match(out, /bl-11-running/, `拒绝必须点名阻塞的卡；out=${out}`);
  assert.match(out, /running/, `拒绝必须带上卡的状态；out=${out}`);
  assert.doesNotMatch(out, /bl-11-done/, `done 是终态，不该被列为阻塞项；out=${out}`);
  assert.equal(m.getWaveLedger(w.waveId).status, "open", "拒绝时不得关闭波次");
});

test("1.1 --force 强关：波次 closed，留下的每张卡记 task.wave_forced_closed 且带操作者", () => {
  const w = m.createWave({ capacity: 3, customId: "wave-1.1-force" });
  seedCard("bl-11f-done", w.waveId);
  walk("bl-11f-done", "offered", "leased", "running", "done");
  seedCard("bl-11f-running", w.waveId);
  walk("bl-11f-running", "offered", "leased", "running");
  seedCard("bl-11f-ready", w.waveId);
  m.offerTask("bl-11f-ready");

  const forced = runTide(["wave", "close", w.waveId, "--force", "--operator", "alice"]);
  assert.equal(forced.status, 0, `--force 必须 exit 0，实得 ${forced.status}；err=${forced.stderr}`);
  assert.equal(m.getWaveLedger(w.waveId).status, "closed");
  assert.ok(m.getWaveLedger(w.waveId).closedAt, "closed_at 必须落盘");

  const ev = eventsOf("bl-11f-running", "task.wave_forced_closed");
  assert.equal(ev.length, 1, "强关必须在留下的卡上记一条 task.wave_forced_closed");
  assert.equal(ev[0].detail.operator, "alice", "事件必须带操作者");
  assert.equal(ev[0].detail.waveId, w.waveId);
  assert.equal(ev[0].detail.status, "running", "事件必须记下卡在强关时的状态");
  assert.equal(eventsOf("bl-11f-ready", "task.wave_forced_closed").length, 1, "每张留下的卡各一条");
  assert.equal(eventsOf("bl-11f-done", "task.wave_forced_closed").length, 0, "终态卡不记强关事件");
  assert.match(`${forced.stdout}${forced.stderr}`, /alice/, "人类读面要写清是谁强关的");
});

test("1.1 幂等：已 closed 再 close → exit 0 提示，且不追加第二条事件", () => {
  const w = m.createWave({ capacity: 1, customId: "wave-1.1-idem" });
  seedCard("bl-11i-running", w.waveId);
  walk("bl-11i-running", "offered", "leased", "running");
  assert.equal(runTide(["wave", "close", w.waveId, "--force"]).status, 0);

  const again = runTide(["wave", "close", w.waveId]);
  assert.equal(again.status, 0, `幂等必须 exit 0，实得 ${again.status}；err=${again.stderr}`);
  assert.match(`${again.stdout}${again.stderr}`, /已是 closed/, "必须明确说「已经关过」而不是假装刚关");
  assert.equal(eventsOf("bl-11i-running", "task.wave_forced_closed").length, 1, "幂等不得重复记事件");
});

test("1.1 --json 面与退出码：拒绝给 activeTasks，-force 给 closedTaskIds，未知波次 exit 1，缺参 exit 2", () => {
  const w = m.createWave({ capacity: 1, customId: "wave-1.1-json" });
  seedCard("bl-11j-ready", w.waveId);
  m.offerTask("bl-11j-ready");

  const refused = runTide(["wave", "close", w.waveId, "--json"]);
  assert.equal(refused.status, 1);
  const refusedJson = JSON.parse(refused.stdout);
  assert.equal(refusedJson.ok, false);
  assert.equal(refusedJson.code, "WAVE_CLOSE_REFUSED");
  assert.deepEqual(refusedJson.activeTasks, [{ taskId: "bl-11j-ready", status: "offered", changeId: "bl-11j-ready" }]);

  const forced = runTide(["wave", "close", w.waveId, "--force", "--operator", "bob", "--json"]);
  assert.equal(forced.status, 0);
  const forcedJson = JSON.parse(forced.stdout);
  assert.equal(forcedJson.ok, true);
  assert.equal(forcedJson.status, "closed");
  assert.equal(forcedJson.forced, true);
  assert.equal(forcedJson.operator, "bob");
  assert.deepEqual(forcedJson.closedTaskIds, ["bl-11j-ready"]);

  const unknown = runTide(["wave", "close", "wave-does-not-exist"]);
  assert.equal(unknown.status, 1, "未知波次是操作失败，不是用法错误");

  const usage = runTide(["wave", "close"]);
  assert.equal(usage.status, 2, "缺 waveId 是用法错误");
  assert.match(usage.stderr, /tide wave close <waveId>/);
});

// ── 1.2 cancel 最后一卡自动关波 / status 标非终态数 ─────────────────────────

test("1.2 最后一卡 cancel → 波次自动 closed + task.wave_auto_closed 事件", async () => {
  const w = m.createWave({ capacity: 2, customId: "wave-1.2-last" });
  seedCard("bl-12-last", w.waveId);
  walk("bl-12-last", "offered", "leased", "running");

  const res = await m.cancelTask("bl-12-last", { executorStop: async () => ({ ok: true }) });
  assert.equal(res.ok, true);
  assert.equal(res.waveAutoClosed, true, "cancel 最后一卡必须顺手关波");
  assert.equal(m.getWaveLedger(w.waveId).status, "closed");
  const ev = eventsOf("bl-12-last", "task.wave_auto_closed");
  assert.equal(ev.length, 1, "自动关波要留事件，不许静默");
  assert.equal(ev[0].detail.waveId, w.waveId);
  assert.equal(ev[0].detail.reason, "last_nonterminal_card_cancelled");

  // 人类读面：closed 不带 open 标注
  const line = runTide(["status", "--all"]).stdout.split("\n").find((l) => l.includes(w.waveId));
  assert.ok(line, `status 必须带出这一波；out=${runTide(["status", "--all"]).stdout}`);
  assert.match(line, /\[closed\]/);
});

test("1.2 中途 cancel → 波次保持 open，status 行标 [open: N 卡未终态] 且 N 只数非终态", async () => {
  const w = m.createWave({ capacity: 3, customId: "wave-1.2-mid" });
  seedCard("bl-12-mid-running", w.waveId);
  walk("bl-12-mid-running", "offered", "leased", "running");
  seedCard("bl-12-mid-queued", w.waveId);

  const res = await m.cancelTask("bl-12-mid-running", { executorStop: async () => ({ ok: true }) });
  assert.equal(res.ok, true);
  assert.equal(res.waveAutoClosed, false, "还有 queued 卡时不得关波");
  assert.equal(m.getWaveLedger(w.waveId).status, "open");
  assert.equal(eventsOf("bl-12-mid-running", "task.wave_auto_closed").length, 0);

  const line = runTide(["status", "--all"]).stdout.split("\n").find((l) => l.includes(w.waveId));
  assert.ok(line, "status 必须带出这一波");
  assert.match(line, /\[open: 1 卡未终态\]/, `open 波次要标出还剩几张非终态卡；line=${line}`);
  assert.match(line, /queued=1/, `计数仍要如实反映卡的状态；line=${line}`);
  // 1 张 queued 非终态 → N=1；已 done/failed/cancelled 的不计入
  const row = JSON.parse(runTide(["status", "--all", "--json"]).stdout).waves.find((x) => x.waveId === w.waveId);
  assert.equal(row.activeCount, 1);
  assert.deepEqual(row.activeTasks, [{ taskId: "bl-12-mid-queued", status: "queued" }]);
});

test("1.2 tide cancel CLI 说清自动关波；requeue 复活该卡时把波次重开（否则 ready 卡是死行）", async () => {
  const w = m.createWave({ capacity: 1, customId: "wave-1.2-reopen" });
  seedCard("bl-12-reopen", w.waveId);
  walk("bl-12-reopen", "offered", "leased", "running");

  const cancelled = runTide(["cancel", "bl-12-reopen"]);
  assert.equal(cancelled.status, 0, `cancel 必须成功；err=${cancelled.stderr}`);
  assert.match(cancelled.stdout, /已自动关闭/, `cancel 输出要交代波次去向；out=${cancelled.stdout}`);
  assert.equal(m.getWaveLedger(w.waveId).status, "closed");

  const requeued = m.requeueTask("bl-12-reopen");
  assert.equal(requeued.ok, true, JSON.stringify(requeued));
  assert.equal(requeued.waveReopened, true);
  assert.equal(m.getWaveLedger(w.waveId).status, "open", "复活卡所在波必须重开，否则没有任何 driver 会 offer 它");
  assert.equal(eventsOf("bl-12-reopen", "task.wave_reopened").length, 1);
});

test("1.2 已 closed 的波再 cancel 一张孤立卡：不重复写 wave 事件（幂等面）", async () => {
  const w = m.createWave({ capacity: 2, customId: "wave-1.2-closed" });
  seedCard("bl-12-closed-a", w.waveId);
  m.closeWave(w.waveId); // 旧数据形态：波次已关，卡还没收
  const res = await m.cancelTask("bl-12-closed-a", { executorStop: async () => ({ ok: true }) });
  assert.equal(res.ok, true);
  assert.equal(res.waveAutoClosed, false, "波次本来就 closed，不得再报 auto-close");
  assert.equal(eventsOf("bl-12-closed-a", "task.wave_auto_closed").length, 0);
});
