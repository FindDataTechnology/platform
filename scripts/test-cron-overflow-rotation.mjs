// fix-overflow-rotation-reads-the-verdict —— 「下一轮换会话」不许靠读人话。
//
// 现状：`finishExecution` 末尾
//   if (!ok && isContextOverflowError(t.error)) t.rotateNextSession = true;
// 而 `isContextOverflowError` 是**对 error 文本做正则**：
//   /CONTEXT_WINDOW_EXCEEDED|context overflow|context window exceeded|
//    maximum context length|too large for (?:this|the) model/i
//
// 可执行器那边早就有结构化判定：`collectTurn` 在同一轮给出
//   err.detail = { contextPressure: true, overflow: true, kind: "context_overflow", ... }
// （`contextPressureDetail`，cron-runner.js:675）。于是同一条区分又出现两个来源：
// 结构化的是事实，正则的是猜。今天上游/运行时换个措辞（本地化、被包一层、改名），
// 换会话就静默失效 —— 而失效的后果是下一轮继续用那个已经撑爆的会话，每轮都溢出。
//
// 注意量词：`contextPressure` 对「真溢出」与「压缩次数过多」**都为真**（kind 分别是
// context_overflow / turn_budget_exceeded），所以判据必须取 `detail.overflow === true`；
// 拿 contextPressure 当溢出会多换会话，那是另一种错。
//
// 本文件 ①③ 是回归守卫：撤掉 finishExecution 里的结构化优先，① 转红；
// 撤掉 catch 里的 overflow 转发，①③ 转红。②④ 是对照（正则回退仍在、普通失败不换）。
import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import schedule from "node-schedule";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "overflow-rotation-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");

const engine = await import("../task-engine.js");
const cron = await import("../cron.js");

test.after(async () => {
  await new Promise((resolve) => schedule.gracefulShutdown(resolve));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

async function boot(turnImpl) {
  await cron.initCron({ broadcast: () => {}, runJobTurn: turnImpl, isBusy: () => false });
}

async function runOnce(id) {
  await cron.runJobNow(id);
  for (let i = 0; i < 80; i += 1) {
    const rec = engine.getRecord(id);
    if (rec && rec.state !== "running" && rec.state !== "queued") return rec;
    await new Promise((r) => setTimeout(r, 40));
  }
  return engine.getRecord(id);
}

// 结构化溢出：文本里**没有任何**溢出关键词，判定只能来自 detail。
function structuredOverflow({ message = "turn stopped early — upstream returned 400", overflow = true, kind = "context_overflow" } = {}) {
  const err = new Error(message);
  err.earlyStop = true;
  err.detail = { kind, contextPressure: true, ...(overflow ? { overflow: true } : {}), compactions: 0, reported: false };
  return err;
}

test("① REGRESSION: the executor's structured overflow rotates the session even when the text says nothing", async () => {
  await boot(async () => {
    throw structuredOverflow();
  });
  const job = await cron.addJob({ prompt: "overflow-structured", cron: "0 9 * * *" });
  const rec = await runOnce(job.id);
  assert.equal(rec.rotateNextSession, true, "the structured verdict must drive rotation, not the wording");
  assert.equal(rec.state, "failed", "the round still failed");
});

test("② control: a message-only overflow still rotates (the text fallback stays)", async () => {
  await boot(async () => {
    throw new Error("maximum context length exceeded");
  });
  const job = await cron.addJob({ prompt: "overflow-text", cron: "0 9 * * *" });
  const rec = await runOnce(job.id);
  assert.equal(rec.rotateNextSession, true, "legacy paths without detail must keep working");
});

test("③ REGRESSION: compaction pressure alone does NOT rotate (contextPressure without overflow)", async () => {
  // `turn_budget_exceeded`：压缩次数过多，但没撑爆窗口。换会话不是它该做的事——
  // 拿 contextPressure 当溢出就会在这里多换，那是把一条判据写成两种意思。
  await boot(async () => {
    throw structuredOverflow({ message: "turn stopped early — compacted too often", overflow: false, kind: "turn_budget_exceeded" });
  });
  const job = await cron.addJob({ prompt: "compaction-only", cron: "0 9 * * *" });
  const rec = await runOnce(job.id);
  assert.notEqual(rec.rotateNextSession, true, "compaction pressure must not be read as an overflow");
});

test("④ the row records the pressure verdict, so a reader can explain the stop", async () => {
  await boot(async () => {
    throw structuredOverflow();
  });
  const job = await cron.addJob({ prompt: "overflow-row", cron: "0 9 * * *" });
  const rec = await runOnce(job.id);
  const rows = (rec.history ?? []).filter((h) => h.kind === "execution");
  const row = rows[rows.length - 1];
  assert.equal(row?.contextPressure, true, "an early stop for context pressure must say so on the row");
});

test("⑤ control: an ordinary failure records no pressure and rotates nothing", async () => {
  await boot(async () => {
    throw new Error("Connection error.");
  });
  const job = await cron.addJob({ prompt: "plain", cron: "0 9 * * *" });
  const rec = await runOnce(job.id);
  assert.notEqual(rec.rotateNextSession, true);
  const rows = (rec.history ?? []).filter((h) => h.kind === "execution");
  assert.equal(rows[rows.length - 1]?.contextPressure ?? null, null);
});
