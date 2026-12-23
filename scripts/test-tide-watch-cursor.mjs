// ── tide watch cursor semantics regression tests ────────────────────────────
//
// Story: us-tide-subscribe-not-poll (acceptance.yaml scenario A1 binds
// `node --test scripts/test-tide-watch-cursor.mjs`).
//
// The cursor contract lives in lib/wave-ledger.js::listTaskEventsSince
// (`SELECT ... WHERE at > ? ORDER BY at, id`) and is consumed by
// scripts/tide.mjs::watchBatch / the `tide watch --since` CLI. This file drives
// the REAL SQLite ledger (temp db under os.tmpdir(), no ledger mock): events
// are written with recordTaskEvent / recordWaveEvent at fixed timestamps, then
// read back through the production query, watchBatch, and the real CLI.
//
// Coverage:
//   1. `--since` boundary is strict `at > cursor`: no duplicate at the exact
//      timestamp, no loss just after it.
//   2. Events drain in ascending (at, id) order even when written out of order
//      or with tied timestamps; watchBatch ties put task rows before wave rows.
//   3. Two-batch resume (disconnect/reconnect): cursor advanced after batch 1
//      picks up exactly batch 2 (no loss, no repeat); a trailing non-terminal
//      row still advances the cursor.
//   4. Negative (must fire RED on bad input): a cursor sitting in an event gap
//      must never pull older events back; a buggy inclusive (`at >= cursor`)
//      read on the same real fixture MUST be rejected by the cursor assertion.
//   5. Real CLI subprocess: `tide watch --since <epoch-ms> --once --json`
//      emits terminal events strictly after the boundary, in order.
//
//   node --test scripts/test-tide-watch-cursor.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const TIDE_CLI = path.join(HERE, "tide.mjs");

// Fixed clock far in the past: timestamps are explicit so the fixture never
// races the wall clock.
const T0 = 1_700_000_000_000;
const T1 = T0 + 1_000;
const T2 = T0 + 2_000;
const T3 = T0 + 3_000;
const T4 = T0 + 4_000;
const T5 = T0 + 5_000;
const T6 = T0 + 6_000;

// Lazy module loading (same pattern as scripts/tide.test.mjs): a broken
// import fails on the specific test name instead of killing the whole file.
let ledgerModule = null;
let tideModule = null;
const loadLedger = async () => (ledgerModule ??= await import(new URL("../lib/wave-ledger.js", import.meta.url).href));
const loadTide = async () => (tideModule ??= await import(new URL("./tide.mjs", import.meta.url).href));

const tempDirs = [];
process.on("exit", () => {
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

/** Point the real ledger module at a throwaway sqlite file for one test. */
async function withLedger(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tide-watch-cursor-${process.pid}-`));
  tempDirs.push(dir);
  const dbPath = path.join(dir, "tide.db");
  const prevDb = process.env.TIDE_DB;
  process.env.TIDE_DB = dbPath;
  const ledger = await loadLedger();
  ledger.configureWaveLedgerDb(dbPath, { explicit: true });
  try {
    return await fn({ dbPath, ledger, tide: await loadTide() });
  } finally {
    try { ledger.closeWaveDb(); } catch { /* already closed */ }
    if (prevDb === undefined) delete process.env.TIDE_DB;
    else process.env.TIDE_DB = prevDb;
  }
}

function seedTask(ledger, { waveId, taskId, createdAt = T0 - 1_000 }) {
  return ledger.createTask({
    taskId,
    waveId,
    changeId: "tide-subscribe-archive-notes-tests",
    repo: "/tmp/fixture-repo",
    baseSha: "859a6948cc629c05bd6e4d970cb5f75af888cd7b",
    branch: "drive/fixture",
    acceptance: [{ id: "a1", kind: "command-succeeds", target: "true" }],
    now: createdAt,
  });
}

/**
 * The cursor contract as ONE assertable predicate. A drain result for a cursor
 * must: (a) contain exactly the expected ids, (b) contain only rows strictly
 * after the cursor (older/boundary rows never come back), (c) be ordered by
 * (at, id) ascending, (d) contain no duplicate ids.
 *
 * The same predicate is applied to the real implementation (must pass) and to
 * deliberately broken inputs (must throw) — the negative half of the
 * discrimination proof.
 */
function assertCursorWindow({ events, cursor, expectedIds, label }) {
  const ids = events.map((e) => e.id);
  assert.deepEqual(ids, expectedIds, `${label}: drained ids（实际 ${JSON.stringify(ids)}，期望 ${JSON.stringify(expectedIds)}）`);
  for (const e of events) {
    assert.ok(
      e.at > cursor,
      `${label}: 游标(${cursor})之前或恰在游标上的事件不得回流（id=${e.id} at=${e.at}）`,
    );
  }
  assert.equal(new Set(ids).size, ids.length, `${label}: 不得重复（ids=${JSON.stringify(ids)}）`);
  for (let i = 1; i < events.length; i++) {
    const prev = events[i - 1];
    const cur = events[i];
    assert.ok(
      prev.at < cur.at || (prev.at === cur.at && prev.id < cur.id),
      `${label}: 事件须按 at,id 递增（${prev.id}@${prev.at} → ${cur.id}@${cur.at}）`,
    );
  }
}

test("真台账：--since 严格 at > 游标——边界不重不漏", async () => {
  await withLedger(async ({ ledger }) => {
    const waveId = "wave-watch-boundary";
    ledger.createWave({ customId: waveId });
    const taskId = "bl-watch-boundary--1.1";
    seedTask(ledger, { waveId, taskId });

    ledger.recordTaskEvent(taskId, "task.transition", { detail: { to: "done", reason: "ok" }, now: T1 });
    ledger.recordTaskEvent(taskId, "task.gate", { detail: { verdict: "pass" }, now: T2 });
    ledger.recordTaskEvent(taskId, "task.transition", { detail: { to: "blocked", reason: "neg" }, now: T3 });
    ledger.recordTaskEvent(taskId, "task.gate", { detail: { verdict: "block" }, now: T4 });

    const all = ledger.listTaskEventsSince(0).filter((e) => e.taskId === taskId);
    const atT1 = all.find((e) => e.at === T1);
    const atT2 = all.find((e) => e.at === T2);
    const atT3 = all.find((e) => e.at === T3);
    const atT4 = all.find((e) => e.at === T4);
    assert.ok(atT1 && atT2 && atT3 && atT4, "fixture 必须落盘四个事件");

    // Exact boundary: the event at the cursor is already seen -> NOT returned
    // (no duplicate); everything strictly after it IS returned (no loss).
    const fromT1 = ledger.listTaskEventsSince(T1);
    assert.deepEqual(
      fromT1.map((e) => e.id),
      [atT2.id, atT3.id, atT4.id],
      "游标 == T1 时不得重复流出 T1 事件，且 T2..T4 不丢",
    );
    for (const e of fromT1) assert.ok(e.at > T1, `回流了 <= 游标的事件 id=${e.id} at=${e.at}`);

    // One millisecond earlier: T1 is included — proves the event was never lost.
    const fromBeforeT1 = ledger.listTaskEventsSince(T1 - 1);
    assert.equal(fromBeforeT1[0].id, atT1.id, "游标在 T1 之前时 T1 事件必须是第一条");
    assert.deepEqual(
      fromBeforeT1.map((e) => e.id),
      [atT1.id, atT2.id, atT3.id, atT4.id],
    );
  });
});

test("真台账：事件按 at 递增，乱序写入与同 at 并列按 id 排", async () => {
  await withLedger(async ({ ledger }) => {
    const waveId = "wave-watch-order";
    ledger.createWave({ customId: waveId });
    const taskId = "bl-watch-order--1.1";
    seedTask(ledger, { waveId, taskId });

    // Written in non-monotonic order with a tied timestamp pair.
    ledger.recordTaskEvent(taskId, "task.gate", { detail: { n: "late" }, now: T3 });
    ledger.recordTaskEvent(taskId, "task.gate", { detail: { n: "early" }, now: T2 });
    ledger.recordTaskEvent(taskId, "task.gate", { detail: { n: "tie-1" }, now: T2 + 500 });
    ledger.recordTaskEvent(taskId, "task.gate", { detail: { n: "tie-2" }, now: T2 + 500 });

    const rows = ledger.listTaskEventsSince(0).filter((e) => e.taskId === taskId);
    const created = rows.find((e) => e.kind === "task.created");
    const early = rows.find((e) => e.detail?.n === "early");
    const tie1 = rows.find((e) => e.detail?.n === "tie-1");
    const tie2 = rows.find((e) => e.detail?.n === "tie-2");
    const late = rows.find((e) => e.detail?.n === "late");
    assert.ok(created && early && tie1 && tie2 && late, "fixture 事件缺失");

    assert.deepEqual(
      rows.map((e) => e.id),
      [created.id, early.id, tie1.id, tie2.id, late.id],
      "读回必须按 (at, id) 递增，而不是插入顺序",
    );
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1];
      const cur = rows[i];
      assert.ok(
        prev.at < cur.at || (prev.at === cur.at && prev.id < cur.id),
        `顺序违例：${prev.id}@${prev.at} → ${cur.id}@${cur.at}`,
      );
    }
    assert.equal(tie1.at, tie2.at);
    assert.ok(tie1.id < tie2.id, "同 at 并列时按 id 升序");
  });
});

test("两批事件续传（watchBatch）：断线重连不丢不重，非终态行也推进游标", async () => {
  await withLedger(async ({ ledger, tide }) => {
    const waveId = "wave-watch-resume";
    ledger.createWave({ customId: waveId });
    const taskId = "bl-watch-resume--1.1";
    seedTask(ledger, { waveId, taskId });

    // Batch 1: done(T1), gate(T2, non-terminal), blocked(T3), trailing gate(T4).
    // wave.closed shares T3 with the blocked transition to exercise the tie rule.
    ledger.recordTaskEvent(taskId, "task.transition", { detail: { to: "done", reason: "ok" }, now: T1 });
    ledger.recordTaskEvent(taskId, "task.gate", { detail: { verdict: "pass" }, now: T2 });
    ledger.recordTaskEvent(taskId, "task.transition", { detail: { to: "blocked", reason: "neg" }, now: T3 });
    ledger.recordTaskEvent(taskId, "task.gate", { detail: { verdict: "block" }, now: T4 });
    ledger.recordWaveEvent(waveId, "wave.closed", { status: "closed" }, { now: T3 });

    const since = T0; // after task.created (T0 - 1000), before every batch event
    const drain1 = tide.watchBatch({
      taskEvents: ledger.listTaskEventsSince(since),
      waveEvents: ledger.listWaveEventsSince(since),
      taskCursor: since,
      waveCursor: since,
    });

    assert.deepEqual(
      drain1.events.map((e) => `${e.kind}@${e.at}`),
      [`task.transition@${T1}`, `task.transition@${T3}`, `wave.closed@${T3}`],
      "终态事件按 at 递增流出；同 at 时 task 行在 wave 行前；非终态 gate 被过滤",
    );
    for (const e of drain1.events) assert.ok(tide.watchLineOf(e), "每条流出的事件必须能渲染成 watch 行");
    assert.equal(drain1.taskCursor, T4, "尾随非终态行也必须把 task 游标推过 T4");
    assert.equal(drain1.waveCursor, T3, "wave 游标推进到 wave.closed 的 at");

    // Batch 2 written while "disconnected" — must be picked up exactly once.
    ledger.recordTaskEvent(taskId, "task.transition", { detail: { to: "failed", reason: "boom" }, now: T5 });
    ledger.recordWaveEvent(waveId, "wave.closed", { status: "closed-again" }, { now: T6 });

    const drain2 = tide.watchBatch({
      taskEvents: ledger.listTaskEventsSince(drain1.taskCursor),
      waveEvents: ledger.listWaveEventsSince(drain1.waveCursor),
      taskCursor: drain1.taskCursor,
      waveCursor: drain1.waveCursor,
    });
    assert.deepEqual(
      drain2.events.map((e) => `${e.kind}@${e.at}`),
      [`task.transition@${T5}`, `wave.closed@${T6}`],
      "续传只拿游标之后的新事件（不重）；新事件一条不丢",
    );
    assert.equal(drain2.taskCursor, T5);
    assert.equal(drain2.waveCursor, T6);

    const keyOf = (e) => `${e.kind}@${e.at}@${e.taskId ?? e.waveId ?? ""}`;
    const allKeys = [...drain1.events, ...drain2.events].map(keyOf);
    assert.equal(new Set(allKeys).size, allKeys.length, `两批合并不得重复：${JSON.stringify(allKeys)}`);
    assert.equal(allKeys.length, 5, "两批合计 5 条终态事件（不丢）");
  });
});

test("负例：游标落在事件间隙——坏输入必须让游标断言真红，真实现必须通过", async () => {
  await withLedger(async ({ dbPath, ledger }) => {
    const waveId = "wave-watch-negative";
    ledger.createWave({ customId: waveId });
    const taskId = "bl-watch-neg--1.1";
    seedTask(ledger, { waveId, taskId });

    ledger.recordTaskEvent(taskId, "task.transition", { detail: { to: "done" }, now: T1 });
    ledger.recordTaskEvent(taskId, "task.gate", { detail: { verdict: "pass" }, now: T2 });
    ledger.recordTaskEvent(taskId, "task.transition", { detail: { to: "blocked" }, now: T3 });
    ledger.recordTaskEvent(taskId, "task.transition", { detail: { to: "failed" }, now: T4 });

    const rows = ledger.listTaskEventsSince(0).filter((e) => e.taskId === taskId);
    const atT1 = rows.find((e) => e.at === T1);
    const atT2 = rows.find((e) => e.at === T2);
    const atT3 = rows.find((e) => e.at === T3);
    const atT4 = rows.find((e) => e.at === T4);
    assert.ok(atT1 && atT2 && atT3 && atT4, "fixture 事件缺失");

    // (1) Cursor sits in the GAP between T2 and T3: only T3.. must flow out;
    // nothing at/before the cursor may come back ("向前不向后").
    const gapCursor = T2 + 500;
    const real = ledger.listTaskEventsSince(gapCursor);
    assertCursorWindow({
      events: real,
      cursor: gapCursor,
      expectedIds: [atT3.id, atT4.id],
      label: "真实实现 @间隙游标",
    });

    // (2) Bad input A — a result that reaches backwards across the gap cursor
    // (e.g. cursor rounded back to the previous event): ids match, but the
    // strict `at > cursor` rule must reject it. This assert.throws fails if
    // the predicate ever stops discriminating.
    assert.throws(
      () => assertCursorWindow({
        events: [atT2, atT3, atT4],
        cursor: gapCursor,
        expectedIds: [atT2.id, atT3.id, atT4.id],
        label: "坏输入：游标回退到间隙之前",
      }),
      /游标/,
      "间隙游标带回过早事件时，游标断言必须真红",
    );

    // (3) Bad input B — the real bug the strict `>` exists for: an inclusive
    // `at >= cursor` read at the exact boundary re-emits the boundary row.
    // Run that buggy SQL against the SAME real fixture and prove (a) it does
    // return the boundary row, (b) the cursor assertion rejects it, while the
    // real implementation at the same cursor excludes it.
    const raw = new Database(dbPath, { readonly: true });
    let buggy;
    try {
      buggy = raw
        .prepare("SELECT id, at FROM task_events WHERE task_id = ? AND at >= ? ORDER BY at, id")
        .all(taskId, T2);
    } finally {
      raw.close();
    }
    assert.ok(buggy.some((r) => r.at === T2), "坏 SQL 必须含边界行（证明 fixture 对边界有区分度）");
    const realAtBoundary = ledger.listTaskEventsSince(T2);
    assert.deepEqual(
      realAtBoundary.map((e) => e.id),
      [atT3.id, atT4.id],
      "真实现游标 == T2 时不得重复 T2 边界事件",
    );
    assert.throws(
      () => assertCursorWindow({
        events: buggy,
        cursor: T2,
        expectedIds: buggy.map((r) => r.id),
        label: "坏输入：at >= 游标的包含式读法",
      }),
      /游标/,
      "边界事件被重发时，游标断言必须真红",
    );

    // (4) Bad input C — out-of-order drain (descending at) must be rejected.
    assert.throws(
      () => assertCursorWindow({
        events: [atT4, atT3],
        cursor: gapCursor,
        expectedIds: [atT4.id, atT3.id],
        label: "坏输入：逆序流出",
      }),
      /递增/,
      "逆序流出必须让游标断言真红",
    );

    // (5) Bad input D — duplicate id must be rejected.
    assert.throws(
      () => assertCursorWindow({
        events: [atT3, atT3],
        cursor: gapCursor,
        expectedIds: [atT3.id, atT3.id],
        label: "坏输入：重复事件",
      }),
      /不得重复/,
      "重复事件必须让游标断言真红",
    );
  });
});

test("CLI 真跑：tide watch --since <epoch-ms> --once --json 边界不重不漏", async () => {
  const seeded = await withLedger(async ({ dbPath, ledger, tide }) => {
    const waveId = "wave-watch-cli";
    ledger.createWave({ customId: waveId });
    const taskId = "bl-watch-cli--1.1";
    seedTask(ledger, { waveId, taskId });

    ledger.recordTaskEvent(taskId, "task.transition", { detail: { to: "done", reason: "ok" }, now: T1 });
    ledger.recordTaskEvent(taskId, "task.gate", { detail: { verdict: "pass" }, now: T2 });
    ledger.recordWaveEvent(waveId, "wave.closed", { status: "closed" }, { now: T2 + 500 });
    ledger.recordTaskEvent(taskId, "task.transition", { detail: { to: "blocked", reason: "neg" }, now: T3 });

    // Close the in-process handle before spawning the CLI on the same file.
    ledger.closeWaveDb();

    const run = spawnSync(
      process.execPath,
      [TIDE_CLI, "watch", "--since", String(T1), "--once", "--json", "--db", dbPath],
      { cwd: REPO, encoding: "utf8", timeout: 60_000 },
    );
    return { run, tide };
  });

  const { run, tide } = seeded;
  assert.equal(run.status, 0, `tide watch 退出码须为 0（stderr: ${run.stderr}）`);
  const lines = String(run.stdout ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));

  // Since == T1 exactly: the T1 done event is already seen (not repeated);
  // wave.closed@T2.5 then blocked@T3 flow out in ascending at order; the
  // non-terminal gate@T2 never appears.
  assert.deepEqual(
    lines.map((e) => `${e.kind}@${e.at}`),
    [`wave.closed@${T2 + 500}`, `task.transition@${T3}`],
    "CLI 输出须严格在 --since 之后、按 at 递增、仅终态",
  );
  for (const e of lines) {
    assert.ok(e.at > T1, `CLI 回流了 <= --since 的事件：${JSON.stringify(e)}`);
    assert.equal(e.line, tide.watchLineOf(e), "每行必须带 watchLineOf 渲染结果");
  }
});

test("CLI 真跑：--since 非法时退出码 2，不静默从头流出一整本台账", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `tide-watch-cursor-bad-${process.pid}-`));
  tempDirs.push(dir);
  const dbPath = path.join(dir, "tide.db");
  const run = spawnSync(
    process.execPath,
    [TIDE_CLI, "watch", "--since", "not-a-time", "--once", "--json", "--db", dbPath],
    { cwd: REPO, encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(run.status, 2, `坏 --since 必须以用法错误退出（rc=${run.status}，stderr: ${run.stderr}）`);
  assert.match(String(run.stderr ?? ""), /--since/, "错误信息须点名 --since");
  assert.equal(String(run.stdout ?? "").trim(), "", "坏游标不得产出任何事件行（不能静默退化成 since=0）");
});

test("parseSinceMs / watchLineOf 边界：ISO 与 epoch 解析、坏时间返回 null、仅终态出行", async () => {
  const tide = await loadTide();

  assert.equal(tide.parseSinceMs("2026-12-12T00:00:00Z"), Date.parse("2026-12-12T00:00:00Z"));
  assert.equal(tide.parseSinceMs(String(T1)), T1);
  assert.equal(tide.parseSinceMs("not-a-time"), null);
  assert.equal(tide.parseSinceMs(null, 123), 123);
  assert.equal(tide.parseSinceMs("  ", 123), 123);

  assert.equal(
    tide.watchLineOf({ kind: "task.transition", taskId: "x", detail: { to: "done" } }),
    "TASK x -> done (-)",
  );
  assert.equal(
    tide.watchLineOf({ kind: "task.transition", taskId: "x", detail: { to: "blocked", reason: "r" } }),
    "TASK x -> blocked (r)",
  );
  assert.equal(tide.watchLineOf({ kind: "wave.closed", waveId: "w" }), "WAVE w closed");
  // Non-terminal / unrelated kinds must not leak into the watch stream.
  assert.equal(tide.watchLineOf({ kind: "task.transition", taskId: "x", detail: { to: "running" } }), null);
  assert.equal(tide.watchLineOf({ kind: "task.gate", detail: { verdict: "pass" } }), null);
  assert.equal(tide.watchLineOf({ kind: "task.created", detail: {} }), null);
});