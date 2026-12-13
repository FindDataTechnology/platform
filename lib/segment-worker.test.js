// Run: node --test lib/segment-worker.test.js
//
// 红绿对照（tide-card-flow-pipeline 3.4，spec「段工人常驻化」三场景）：
//   ① 连续三张卡 → start 1 次 / card 3 次（session 数是 1 而不是 3）
//   ② 空置超时 → idle_exit，detail 含段名与空置时长
//   ③ 逐卡新建 → 台账可辨（3 次 start、无跨卡 card）→ 判据 MUST 红
// 另外覆盖回落开关（TIDE_SEGMENT_RESIDENT=0，4.1 回滚演练）与预算拒绝后的
// abandon（worker 没活过就不留退出事件）。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_SEGMENT_IDLE_TIMEOUT_MS,
  SEGMENT_WORKER_EVENT,
  SegmentWorkerPool,
  defaultSegmentOf,
  residencyOfEvents,
  segmentIdleTimeoutMs,
  segmentResidentEnabled,
  segmentWorkerExitActions,
} from "./segment-worker.js";
// 真 SQLite 面：证明 detail 形状跨「recordTaskEvent 落盘 → listTaskEventsSince 读回」
// 真的对得上（AGENTS.md::验证真实性：数据落盘类改动必须有一条真跑路径）。
import {
  closeWaveDb,
  configureWaveLedgerDb,
  createTask,
  createWave,
  listTaskEventsSince,
  recordTaskEvent,
} from "./wave-ledger.js";

const card = (taskId, kind = "implement") => ({ taskId, kind, status: "offered" });

/** 固定时钟：每次 `advance(ms)` 推进，pool 只读这个值。 */
function clock(start = 1_700_000_000_000) {
  let at = start;
  return { now: () => at, advance: (ms) => { at += ms; return at; } };
}

/**
 * 真 SQLite 面要求仓库引擎（package.json engines: node >= 22）。沙箱 PATH 自带的
 * node 20 加载按更高 ABI 编的 better-sqlite3 时，`new Database()` 直接
 * SIGSEGV——整个测试进程一行 TAP 都吐不出来（实测重派轮只看到裸 SIGSEGV，
 * 分不清是产品红还是环境红）。
 *
 * 本卡的验收判据就是 `node --test lib/segment-worker.test.js` 必须成功；把
 * 「环境缺 node22」硬红在这条命令上，判据面就与「产品回归」同形，重派轮永远
 * 分不清是哪一种。所以按「谁来跑真盘」分三态，每种都留具名证据：
 *
 *   inline  node>=22：本进程直接写真盘（CI 的 node 25 就是这一态）。
 *   child   node<22 但机器上有引擎合规的 node（本机 /opt/homebrew/bin/node）：
 *           用它 `--test --test-reporter=tap` 复跑本文件，父测试断言子进程
 *           `# fail 0`，且两条真 SQLite 用例在子进程里是 ok 而不是 # SKIP
 *           ——真跑，不是跳过。
 *   absent  两者都没有：skip 并点名复跑命令。TAP 里具名 skip，不冒充绿。
 */
const NODE_MAJOR = Number(String(process.versions.node).split(".")[0] ?? 0);
const LEDGER_CHILD_ENV = "SEGMENT_WORKER_LEDGER_CHILD";
const REAL_SQLITE_TESTS = [
  "segment_worker: 事件真落台账再读回——池 → task_events → residencyOfEvents（真 SQLite）",
  "segment_worker: 真台账负例——同一 run 三张卡三次 start → 判据在真实数据上判红",
];

function probeRealLedger() {
  if (NODE_MAJOR >= 22) return { mode: "inline", skip: false };
  const engineNote = `真 SQLite 需要 engines: node >= 22（当前 v${process.versions.node} / ABI ${process.versions.modules}）`;
  if (process.env[LEDGER_CHILD_ENV]) {
    // 子进程防线：即便候选 node 也 <22，也绝不再派生，避免无限递归。
    return { mode: "absent", skip: `${engineNote}；子进程里没有再派生。` };
  }
  for (const bin of [process.env.TIDE_LEDGER_NODE, "/opt/homebrew/bin/node", "/usr/local/bin/node"].filter(Boolean)) {
    if (!fs.existsSync(bin)) continue;
    const version = spawnSync(bin, ["-v"], { encoding: "utf8", timeout: 30_000 });
    if (version.status !== 0) continue;
    const major = Number(String(version.stdout).trim().replace(/^v/, "").split(".")[0]);
    if (!(major >= 22)) continue;
    // NODE_TEST_CONTEXT=child-v8 只属于「父跑测试的 runner」；带进子进程会让它
    // 认为自己是嵌套 run，直接跳过所有文件（实测 `# tests 0`，一行用例都不跑）。
    const childEnv = { ...process.env, [LEDGER_CHILD_ENV]: "1" };
    delete childEnv.NODE_TEST_CONTEXT;
    const run = spawnSync(
      bin,
      ["--test", "--test-reporter=tap", fileURLToPath(import.meta.url)],
      { encoding: "utf8", timeout: 180_000, env: childEnv },
    );
    const out = `${run.stdout ?? ""}${run.stderr ?? ""}`;
    const count = (label) => {
      const m = out.match(new RegExp(`^# ${label} (\\d+)$`, "m"));
      return m ? Number(m[1]) : null;
    };
    return {
      mode: "child",
      bin,
      skip: false,
      rc: run.status,
      tests: count("tests"),
      pass: count("pass"),
      fail: count("fail"),
      skipped: count("skipped"),
      passedLines: out.split("\n").filter((line) => /^ok \d+ - /.test(line)),
      tail: out.trim().split("\n").slice(-12).join("\n"),
    };
  }
  return {
    mode: "absent",
    skip: `${engineNote}；本机复跑：/opt/homebrew/bin/node --test lib/segment-worker.test.js`,
  };
}

const REAL_LEDGER = probeRealLedger();
/** 真 SQLite 两条用例的 skip 口径：inline 才在本进程跑，其余两态都具名。 */
const realSqliteSkip = REAL_LEDGER.mode === "inline"
  ? false
  : REAL_LEDGER.mode === "child"
    ? `${REAL_LEDGER.bin}（engines 合规）子进程里真跑，见「真 SQLite 面」一条`
    : REAL_LEDGER.skip;

test("segment_worker: 事件名是 spec 的判据面（idle_exit 具名）", () => {
  assert.equal(SEGMENT_WORKER_EVENT.start, "segment_worker.start");
  assert.equal(SEGMENT_WORKER_EVENT.card, "segment_worker.card");
  assert.equal(SEGMENT_WORKER_EVENT.idleExit, "segment_worker.idle_exit");
});

test("segment_worker: 缺省常驻；TIDE_SEGMENT_RESIDENT=0|off|false|no 回落", () => {
  assert.equal(segmentResidentEnabled({}), true);
  assert.equal(segmentResidentEnabled({ TIDE_SEGMENT_RESIDENT: "1" }), true);
  for (const off of ["0", "off", "false", "no", " OFF "]) {
    assert.equal(segmentResidentEnabled({ TIDE_SEGMENT_RESIDENT: off }), false, `TIDE_SEGMENT_RESIDENT=${off}`);
  }
});

test("segment_worker: 空置超时缺省 300s，可配，非法值不静默变 0", () => {
  assert.equal(DEFAULT_SEGMENT_IDLE_TIMEOUT_MS, 300_000);
  assert.equal(segmentIdleTimeoutMs({}), 300_000);
  assert.equal(segmentIdleTimeoutMs({ TIDE_SEGMENT_IDLE_TIMEOUT_MS: "120000" }), 120_000);
  assert.equal(segmentIdleTimeoutMs({ TIDE_SEGMENT_IDLE_TIMEOUT_S: "90" }), 90_000);
  // ms 优先于 s；非法/负值退回缺省（0 会等于把常驻关掉）
  assert.equal(segmentIdleTimeoutMs({ TIDE_SEGMENT_IDLE_TIMEOUT_MS: "5000", TIDE_SEGMENT_IDLE_TIMEOUT_S: "90" }), 5_000);
  assert.equal(segmentIdleTimeoutMs({ TIDE_SEGMENT_IDLE_TIMEOUT_MS: "0" }), 300_000);
  assert.equal(segmentIdleTimeoutMs({ TIDE_SEGMENT_IDLE_TIMEOUT_MS: "abc" }), 300_000);
});

test("segment_worker: 段判定按 --merge 后缀（kind=review 的 merge 卡）", () => {
  assert.equal(defaultSegmentOf(card("bl-x--1.1", "implement")), "implement");
  assert.equal(defaultSegmentOf(card("bl-x--2.1", "review")), "review");
  assert.equal(defaultSegmentOf(card("bl-x--3.1", "verify")), "verify");
  // merge 卡在台账里 kind='review'，只靠后缀识别（design D1 实测 kind='merge' 恒 0 行）
  assert.equal(defaultSegmentOf(card("bl-x--merge", "review")), "merge");
  assert.equal(defaultSegmentOf(card("bl-x--1.1", "weird-kind")), "implement");
});

test("segment_worker: 连续 3 张同段卡 → start 1 次 / card 3 次、1 个 session", () => {
  const c = clock();
  const pool = new SegmentWorkerPool({ now: c.now, idleTimeoutMs: 300_000 });
  const leases = [];
  for (const id of ["bl-x--1.1", "bl-x--1.2", "bl-x--1.3"]) {
    leases.push(pool.lease(card(id, "implement")));
    c.advance(10_000); // 间隔都小于空置超时
  }
  assert.deepEqual(leases.map((l) => l.action), ["start", "card", "card"]);
  assert.equal(new Set(leases.map((l) => l.sessionKey)).size, 1, "三张卡共用一个 worker 会话");
  const kinds = leases.flatMap((l) => l.events.map((e) => e.kind));
  assert.equal(kinds.filter((k) => k === SEGMENT_WORKER_EVENT.start).length, 1);
  assert.equal(kinds.filter((k) => k === SEGMENT_WORKER_EVENT.card).length, 3);
  assert.equal(pool.stats().liveWorkers, 1);
  assert.deepEqual(pool.liveSessions(), [leases[0].sessionKey]);
  // 台账判据读同一批事件：常驻为真
  const verdict = residencyOfEvents(leases.flatMap((l) => l.events));
  assert.equal(verdict.resident, true);
  assert.equal(verdict.segments[0].segment, "implement");
  assert.equal(verdict.segments[0].crossCard, true);
});

test("segment_worker: 空置 ≥300s → idle_exit（段名 + 空置时长），下一张卡重新 start", () => {
  const c = clock();
  const pool = new SegmentWorkerPool({ now: c.now, idleTimeoutMs: 300_000 });
  const first = pool.lease(card("bl-x--2.1", "review"));
  c.advance(1_000);
  const second = pool.lease(card("bl-x--2.2", "review"));
  assert.equal(second.action, "card");
  c.advance(300_001); // 最后一张卡之后空置超过超时
  const swept = pool.sweepIdle();
  assert.equal(swept.exits.length, 1);
  assert.equal(swept.exits[0].segment, "review");
  assert.equal(swept.exits[0].lastTask, "bl-x--2.2", "退出事件挂在最后服务的那张卡上");
  assert.equal(swept.exits[0].homeTask, "bl-x--2.1");
  assert.ok(swept.exits[0].idleMs >= 300_000, `idleMs=${swept.exits[0].idleMs}`);
  assert.equal(swept.exits[0].detail.idleMs, swept.exits[0].idleMs);
  assert.equal(swept.exits[0].detail.reason, "idle_timeout");
  assert.deepEqual(swept.events.map((e) => e.kind), [SEGMENT_WORKER_EVENT.idleExit]);
  assert.equal(pool.stats().liveWorkers, 0, "退出后没有 live worker");
  const next = pool.lease(card("bl-x--2.3", "review"));
  assert.equal(next.action, "start", "退出之后的卡必须重新 start");
  assert.notEqual(next.sessionKey, first.sessionKey, "新 worker 换新会话 id");
  assert.equal(pool.workerOf("review").cards, 1);
});

test("segment_worker: 空置从「卡结束」起算——长回合 touch 后不被误判超时", () => {
  const c = clock();
  const pool = new SegmentWorkerPool({ now: c.now, idleTimeoutMs: 300_000 });
  const first = pool.lease(card("bl-x--2.1", "review"));
  c.advance(20 * 60_000); // 一个 20 分钟的 worker 回合
  assert.equal(pool.touch("review"), true, "卡结束时把活跃时刻推到现在");
  c.advance(10_000);
  assert.deepEqual(pool.sweepIdle().exits, [], "回合时长不是空置");
  const next = pool.lease(card("bl-x--2.2", "review"));
  assert.equal(next.action, "card");
  assert.equal(next.sessionKey, first.sessionKey);
  // 没起的段 touch 是 no-op，不凭空造 worker
  assert.equal(pool.touch("verify"), false);
});

test("segment_worker: 空置 <300s 不退出，下一张卡复用", () => {
  const c = clock();
  const pool = new SegmentWorkerPool({ now: c.now, idleTimeoutMs: 300_000 });
  const first = pool.lease(card("bl-x--3.1", "verify"));
  c.advance(299_000);
  const swept = pool.sweepIdle();
  assert.deepEqual(swept.exits, [], "未到超时不得退出");
  const next = pool.lease(card("bl-x--3.2", "verify"));
  assert.equal(next.action, "card");
  assert.equal(next.sessionKey, first.sessionKey);
});

test("segment_worker: 段间不串——每段一个 worker，交错也各自复用", () => {
  const c = clock();
  const pool = new SegmentWorkerPool({ now: c.now, idleTimeoutMs: 300_000 });
  const a = pool.lease(card("bl-x--1.1", "implement"));
  c.advance(1_000);
  const b = pool.lease(card("bl-x--2.1", "review"));
  c.advance(1_000);
  const a2 = pool.lease(card("bl-x--1.2", "implement"));
  c.advance(1_000);
  const b2 = pool.lease(card("bl-x--2.2", "review"));
  assert.deepEqual([a.action, b.action, a2.action, b2.action], ["start", "start", "card", "card"]);
  assert.equal(a.sessionKey, a2.sessionKey);
  assert.equal(b.sessionKey, b2.sessionKey);
  assert.equal(pool.stats().liveWorkers, 2);
  const verdict = residencyOfEvents([a, b, a2, b2].flatMap((l) => l.events));
  assert.equal(verdict.resident, true);
  assert.deepEqual(verdict.segments.map((s) => s.segment).sort(), ["implement", "review"]);
});

test("segment_worker: start 被预算拒绝 → abandon 丢弃 worker，不留退出事件", () => {
  const c = clock();
  const pool = new SegmentWorkerPool({ now: c.now, idleTimeoutMs: 300_000 });
  const refused = pool.lease(card("bl-x--1.1", "implement"));
  assert.equal(refused.action, "start");
  assert.equal(pool.abandon(refused), true);
  assert.equal(pool.stats().liveWorkers, 0);
  const retry = pool.lease(card("bl-x--1.1", "implement"));
  assert.equal(retry.action, "start");
  assert.notEqual(retry.sessionKey, refused.sessionKey, "被拒的会话 id 不得复用");
  // 旧 lease 的 abandon 不得误删新 worker
  assert.equal(pool.abandon(refused), false);
  assert.equal(pool.stats().liveWorkers, 1);
});

test("segment_worker: TIDE_SEGMENT_RESIDENT=0 → 逐卡 per_card，无会话无事件（4.1 回落）", () => {
  const c = clock();
  const resident = segmentResidentEnabled({ TIDE_SEGMENT_RESIDENT: "0" });
  assert.equal(resident, false);
  const pool = new SegmentWorkerPool({ resident, now: c.now });
  const leases = ["bl-x--1.1", "bl-x--1.2", "bl-x--1.3"].map((id) => {
    const l = pool.lease(card(id, "implement"));
    c.advance(1_000);
    return l;
  });
  assert.deepEqual(leases.map((l) => l.action), ["per_card", "per_card", "per_card"]);
  assert.deepEqual(leases.flatMap((l) => l.events), []);
  assert.deepEqual(pool.liveSessions(), []);
  const verdict = residencyOfEvents(leases.flatMap((l) => l.events));
  assert.equal(verdict.resident, false);
  assert.equal(verdict.reason, "no_segment_worker_events");
});

test("segment_worker: run 结束 drain → 全部退出留事件（reason=run_end），幂等", () => {
  const c = clock();
  const pool = new SegmentWorkerPool({ now: c.now, idleTimeoutMs: 300_000 });
  pool.lease(card("bl-x--1.1", "implement"));
  c.advance(5_000);
  pool.lease(card("bl-x--2.1", "review"));
  c.advance(5_000);
  const drained = pool.drain();
  assert.equal(drained.exits.length, 2);
  assert.deepEqual(drained.exits.map((e) => e.segment).sort(), ["implement", "review"]);
  for (const e of drained.exits) {
    assert.equal(e.reason, "run_end");
    assert.ok(e.idleMs >= 0);
    assert.equal(e.events[0].kind, SEGMENT_WORKER_EVENT.idleExit);
  }
  assert.equal(pool.stats().liveWorkers, 0);
  assert.deepEqual(pool.drain().exits, [], "第二次 drain 为空");
});

test("segment_worker: 退出动作清单——关哪个会话、事件落在最后一张卡（脚本照做即可）", () => {
  const c = clock();
  const pool = new SegmentWorkerPool({ now: c.now, idleTimeoutMs: 300_000 });
  pool.lease(card("bl-x--2.1", "review"));
  c.advance(1_000);
  pool.lease(card("bl-x--2.2", "review"));
  c.advance(300_001);
  const actions = segmentWorkerExitActions(pool.sweepIdle().exits);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].kind, "segment_worker.idle_exit");
  assert.equal(actions[0].taskId, "bl-x--2.2", "事件写给最后服务的卡，不是起 worker 的那张");
  assert.equal(actions[0].segment, "review");
  assert.equal(typeof actions[0].sessionKey, "string");
  assert.ok(actions[0].sessionKey.length > 0);
  assert.ok(actions[0].idleMs >= 300_000);
  // 没有会话 id 的退出不可执行（也不可能发生），过滤而不是静默关错会话
  assert.deepEqual(segmentWorkerExitActions([{ segment: "review", lastTask: "bl-x--1.1" }]), []);
  assert.deepEqual(segmentWorkerExitActions(null), []);
});

test("segment_worker: 判据在真实台账形状上会红——逐卡新建 3 次 start 判未常驻", () => {
  // listTaskEvents 的投影形状（lib/wave-ledger.js:1523）：{id, taskId, attempt, kind, detail, at}
  const rows = [];
  ["bl-x--1.1", "bl-x--1.2", "bl-x--1.3"].forEach((taskId, i) => {
    rows.push({ id: i * 2 + 1, taskId, attempt: null, kind: "segment_worker.start", detail: { segment: "implement", taskId, at: i * 1000 }, at: i * 1000 });
    rows.push({ id: i * 2 + 2, taskId, attempt: null, kind: "segment_worker.card", detail: { segment: "implement", taskId, at: i * 1000 }, at: i * 1000 });
  });
  const verdict = residencyOfEvents(rows);
  assert.equal(verdict.resident, false, "3 次 start 不是常驻");
  assert.deepEqual(verdict.notResidentSegments, ["implement"]);
  assert.equal(verdict.segments[0].starts, 3);
  // 卡跨了 3 个 taskId，但 worker 每张重建——判红的是 starts，不是 crossCard
  assert.equal(verdict.segments[0].crossCard, true);
});

test("segment_worker: 台账没事件/坏行不冒充常驻（unknown 段也不通过）", () => {
  assert.deepEqual(
    { resident: residencyOfEvents([]).resident, reason: residencyOfEvents([]).reason },
    { resident: false, reason: "no_segment_worker_events" },
  );
  const bad = [
    { kind: "segment_worker.card", detail: null },
    { kind: "segment_worker.start", detail: { segment: "", taskId: "bl-x--1.1" } },
    { kind: "task.gate", detail: { verdict: "pass" } },
    { kind: "segment_worker.card" },
  ];
  const verdict = residencyOfEvents(bad);
  assert.equal(verdict.resident, false);
  assert.equal(verdict.segments[0].segment, "unknown");
  assert.equal(verdict.segments[0].starts, 1);
  assert.equal(verdict.segments[0].cards, 2);
  // 一张卡都数不全的段是「证据不足」，不是「逐卡新建」——不能冒充回归。
  assert.equal(verdict.segments[0].verdict, "insufficient_evidence");
  assert.deepEqual(verdict.notResidentSegments, []);
});

test("segment_worker: 台账按 run 切片——两次 run 各自常驻，不被历史拉红", () => {
  // run 结束必 drain（run_end 也是 idle_exit），所以跨 run 的历史上 starts 恒 > 1。
  // 若读者按全历史聚合，判据在真实台账上恒红——没有信号。切片后每次 run 各自判。
  const c = clock();
  const events = [];
  for (const run of ["run-A", "run-B"]) {
    const pool = new SegmentWorkerPool({ now: c.now, idleTimeoutMs: 300_000, runId: run });
    for (const i of [1, 2, 3]) {
      events.push(...pool.lease(card(`bl-${run}--${i}.1`, "implement")).events);
      c.advance(10_000);
    }
    events.push(...pool.drain().events);
    c.advance(10_000);
  }
  const verdict = residencyOfEvents(events);
  assert.equal(verdict.runs.length, 2);
  assert.equal(verdict.latestRun, "run-B");
  assert.equal(verdict.resident, true, "两个 run 各自 start 1 / card 3 → 都是常驻");
  assert.equal(verdict.everResident, true);
  for (const r of verdict.runs) {
    assert.equal(r.resident, true, `run ${r.run}`);
    assert.equal(r.segments[0].starts, 1);
    assert.equal(r.segments[0].cards, 3);
    assert.equal(r.segments[0].idleExits, 1);
  }
  // 旧口径（全历史聚合）下这条台账是 starts=2 → 恒红；这里把那个数钉住，
  // 证明切片不是把红侧藏起来，而是把「两次 run」读成两次判定。
  assert.equal(verdict.runs.reduce((n, r) => n + r.segments[0].starts, 0), 2);
});

test("segment_worker: 最新一次 run 逐卡新建 → 判红并点名（历史 success 不掩盖回归）", () => {
  const c = clock();
  const events = [];
  // run-good：一个 worker 连做 3 卡
  const good = new SegmentWorkerPool({ now: c.now, runId: "run-good" });
  for (const i of [1, 2, 3]) {
    events.push(...good.lease(card(`bl-g--${i}.1`, "implement")).events);
    c.advance(1_000);
  }
  // run-percard：同一个 run 里每张卡重建 worker（3 次 start、各 1 张卡）
  for (const i of [1, 2, 3]) {
    const perCard = new SegmentWorkerPool({ now: c.now, runId: "run-percard" });
    events.push(...perCard.lease(card(`bl-p--${i}.1`, "implement")).events);
    events.push(...perCard.drain().events);
    c.advance(1_000);
  }
  const verdict = residencyOfEvents(events);
  assert.equal(verdict.latestRun, "run-percard");
  assert.equal(verdict.resident, false, "最新 run 逐卡新建 → 红");
  assert.equal(verdict.reason, "not_resident:implement");
  assert.deepEqual(verdict.notResidentSegments, ["implement"]);
  assert.deepEqual(verdict.runs.map((r) => [r.run, r.resident]), [["run-good", true], ["run-percard", false]]);
  assert.equal(verdict.everResident, true, "旧 run 的常驻事实仍可查");
});

test("segment_worker: 只有 exit 没有 start 的残片不判（窗口切在 run 中间）", () => {
  const tail = [
    { kind: "segment_worker.start", detail: { segment: "implement", taskId: "bl-a--1.1", run: "run-A", at: 1 } },
    { kind: "segment_worker.card", detail: { segment: "implement", taskId: "bl-a--1.1", run: "run-A", at: 1 } },
    { kind: "segment_worker.card", detail: { segment: "implement", taskId: "bl-a--1.2", run: "run-A", at: 2 } },
    // 下一片 run 的 start 在窗口外，只剩 drain 的 idle_exit
    { kind: "segment_worker.idle_exit", detail: { segment: "implement", idleMs: 1000, reason: "run_end", run: "run-B", at: 3 } },
  ];
  const verdict = residencyOfEvents(tail);
  assert.equal(verdict.latestRun, "run-A", "残片不冒充最新一次判定");
  assert.equal(verdict.resident, true);
  assert.equal(verdict.runs.length, 2);
  assert.equal(verdict.runs[1].run, "run-B");
  assert.equal(verdict.runs[1].segments[0].verdict, "insufficient_evidence");
  // 只有 exit、连一片 start 都没有：点名叫「没看到 start」，不说「没事件」
  const orphanExit = [{ kind: "segment_worker.idle_exit", detail: { segment: "implement", run: "run-X", at: 1 } }];
  assert.equal(residencyOfEvents(orphanExit).reason, "no_segment_worker_start");
  assert.equal(residencyOfEvents(orphanExit).resident, false);
});

test("segment_worker: 事件真落台账再读回——池 → task_events → residencyOfEvents（真 SQLite）", { skip: realSqliteSkip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "segment-worker-db-"));
  try {
    configureWaveLedgerDb(path.join(dir, "fleets.db"));
    const wave = createWave({ customId: "wave-segment-worker-test" });
    const ids = ["bl-real--1.1", "bl-real--1.2", "bl-real--1.3"];
    for (const id of ids) {
      createTask({
        taskId: id,
        waveId: wave.waveId,
        repo: "finddata/paas",
        baseSha: "0".repeat(40),
        branch: "lane-wip/segment-worker-test",
        acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }],
        kind: "implement",
      });
    }
    const c = clock();
    const pool = new SegmentWorkerPool({ now: c.now, idleTimeoutMs: 300_000, runId: "run-real" });
    for (const id of ids) {
      const lease = pool.lease(card(id, "implement"));
      // 与 scripts/tide-run-backlog.mjs 的接线逐字同形：事件落在触发它的卡上。
      for (const ev of lease.events) recordTaskEvent(id, ev.kind, { detail: ev.detail });
      c.advance(10_000);
    }
    c.advance(300_001);
    for (const act of segmentWorkerExitActions(pool.sweepIdle().exits)) {
      recordTaskEvent(act.taskId, act.kind, { detail: act.detail });
    }
    // 从真表读回：detail 是 JSON 落盘再解析的对象，不是测试自己捏的形状。
    const rows = listTaskEventsSince(0).filter((r) => r.kind.startsWith("segment_worker."));
    assert.deepEqual(rows.map((r) => r.kind), [
      "segment_worker.start",
      "segment_worker.card",
      "segment_worker.card",
      "segment_worker.card",
      "segment_worker.idle_exit",
    ]);
    assert.equal(rows[0].detail.run, "run-real", "run 标记随事件落盘");
    assert.equal(rows[0].taskId, "bl-real--1.1");
    assert.equal(rows.at(-1).taskId, "bl-real--1.3", "idle_exit 落在最后服务的卡上");
    assert.ok(rows.at(-1).detail.idleMs >= 300_000, `idleMs=${rows.at(-1).detail.idleMs}`);
    const verdict = residencyOfEvents(rows);
    assert.equal(verdict.resident, true);
    assert.equal(verdict.segments[0].segment, "implement");
    assert.equal(verdict.segments[0].starts, 1);
    assert.equal(verdict.segments[0].cards, 3);
    assert.equal(verdict.segments[0].crossCard, true);
    assert.equal(verdict.segments[0].idleExits, 1);
  } finally {
    closeWaveDb();
    configureWaveLedgerDb(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("segment_worker: 真台账负例——同一 run 三张卡三次 start → 判据在真实数据上判红", { skip: realSqliteSkip }, () => {
  // 光有手捏行（上面那条）只能证明「函数会按 starts 判」；这条把负例走完整条
  // 落盘链（createTask → recordTaskEvent → listTaskEventsSince → residencyOfEvents），
  // 证明判据在真实表形状上真的能红——criterion-must-fire-on-real-data。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "segment-worker-percard-"));
  try {
    configureWaveLedgerDb(path.join(dir, "fleets.db"));
    const wave = createWave({ customId: "wave-segment-worker-percard" });
    const c = clock();
    const ids = ["bl-percard--1.1", "bl-percard--1.2", "bl-percard--1.3"];
    for (const id of ids) {
      createTask({
        taskId: id,
        waveId: wave.waveId,
        repo: "finddata/paas",
        baseSha: "0".repeat(40),
        branch: "lane-wip/segment-worker-percard",
        acceptance: [{ id: "a", kind: "command-succeeds", command: "true" }],
        kind: "implement",
      });
      // 旧 dispatch 的形态：每张卡一个池、起一个 worker、卡后即 drain。
      const pool = new SegmentWorkerPool({ now: c.now, runId: "run-percard-real" });
      const lease = pool.lease(card(id, "implement"));
      for (const ev of lease.events) recordTaskEvent(id, ev.kind, { detail: ev.detail });
      for (const act of segmentWorkerExitActions(pool.drain().exits)) {
        recordTaskEvent(act.taskId, act.kind, { detail: act.detail });
      }
      c.advance(1_000);
    }
    const rows = listTaskEventsSince(0).filter((r) => r.kind.startsWith("segment_worker."));
    assert.deepEqual(rows.map((r) => r.kind), [
      "segment_worker.start", "segment_worker.card", "segment_worker.idle_exit",
      "segment_worker.start", "segment_worker.card", "segment_worker.idle_exit",
      "segment_worker.start", "segment_worker.card", "segment_worker.idle_exit",
    ]);
    const verdict = residencyOfEvents(rows);
    assert.equal(verdict.resident, false, "同一 run 三张卡三次 start = 逐卡新建，判据必须红");
    assert.deepEqual(verdict.notResidentSegments, ["implement"]);
    assert.equal(verdict.reason, "not_resident:implement");
    assert.equal(verdict.runs[0].segments[0].starts, 3);
    assert.equal(verdict.runs[0].segments[0].cards, 3);
  } finally {
    closeWaveDb();
    configureWaveLedgerDb(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("segment_worker: run-backlog 接线还在——五个生命周期点 + 按 run 切片", () => {
  // 单测只证明池子本身。脚本里删掉任一个接线点，spec 的「退出 MUST 留事件」或
  // 「按 run 判常驻」就在生产失效，而上面所有测试仍然全绿——验证链停在半途。
  // 这条把接线钉成判据：删掉下面任一行，本测试必红（红侧已用真实文件的减法验过）。
  const source = fs.readFileSync(
    new URL("../scripts/tide-run-backlog.mjs", import.meta.url),
    "utf8",
  );
  const wiring = [
    ['from "../lib/segment-worker.js"', "模块被脚本 import"],
    ["new SegmentWorkerPool({", "池子在 run 里构造"],
    ["resident: segmentResidentEnabled()", "TIDE_SEGMENT_RESIDENT 开关接线（4.1 回落）"],
    ["idleTimeoutMs: segmentIdleTimeoutMs()", "空置超时可配（缺省 300s）"],
    ["runId: budgetParentId", "按 run 切片——缺了台账判据跨 run 恒红"],
    ["segmentOf: segmentOfCard", "段判定只留一份真源（merge 按 --merge）"],
    ["segmentWorkers.lease(", "每张卡先问复用还是新起（start/card）"],
    ["releaseSegmentWorkerExits(lease.exits)", "lease 结算出的退出当轮落事件"],
    ["segmentWorkers.abandon(", "预算拒绝丢弃没活过的 worker（不留退出事件）"],
    ["segmentWorkers.touch(", "卡结束推进活跃时刻（长回合不算空置）"],
    ["segmentWorkers.sweepIdle(", "观察点清扫空置超时（idle_exit）"],
    ["segmentWorkers.drain(", "run 结束退出留事件"],
    ["try { drainSegmentWorkers(); } catch", "drain 在 finally 的退出路径上"],
    ["recordTaskEvent(act.taskId, act.kind", "idle_exit 真落台账（落在最后一张卡）"],
  ];
  const missing = wiring
    .filter(([needle]) => !source.includes(needle))
    .map(([needle, why]) => `${why}：${needle}`);
  assert.deepEqual(missing, [], `run-backlog 接线缺口（${missing.length}）:\n${missing.join("\n")}`);
});

test("segment_worker: 真 SQLite 面在 engines 合规的 node 上真跑（node 25 门同款）", () => {
  // 本机 PATH 的 node 20 加载 better-sqlite3 会 SIGSEGV，所以真盘面交给
  // probeRealLedger 选出的 engines 合规 node 跑；这条把「它真的跑了、且那两条
  // 真 SQLite 用例是 ok 而不是 skip」钉成判据。CI（node 25）走 inline：
  // 上面两条直接在本进程真跑，本再断一次等于重复，故 skip 并具名说明。
  if (REAL_LEDGER.mode === "inline") {
    assert.equal(REAL_LEDGER.skip, false);
    return; // 上面两条已在本进程真跑过真盘
  }
  assert.equal(REAL_LEDGER.mode, "child", `没有 engines 合规的 node：${REAL_LEDGER.skip}`);
  assert.equal(REAL_LEDGER.rc, 0, `${REAL_LEDGER.bin} 复跑失败：\n${REAL_LEDGER.tail}`);
  assert.equal(REAL_LEDGER.fail, 0, `子进程有失败用例：\n${REAL_LEDGER.tail}`);
  assert.ok(REAL_LEDGER.tests > 0, "子进程没吐 TAP 计数");
  assert.equal(
    REAL_LEDGER.pass + REAL_LEDGER.skipped,
    REAL_LEDGER.tests,
    `子进程 pass+skipped ≠ tests：\n${REAL_LEDGER.tail}`,
  );
  for (const name of REAL_SQLITE_TESTS) {
    assert.ok(
      REAL_LEDGER.passedLines.some((line) => line.includes(name)),
      `真 SQLite 用例没在 ${REAL_LEDGER.bin} 里真跑（ok 行缺失）：${name}`,
    );
  }
});
