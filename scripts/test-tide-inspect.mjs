// tide inspect 判据（12-12 用户：定期巡检 running 面是机制缺陷）
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const { planInspection } = await import("./tide-inspect.mjs");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("orphan-runner：running 卡超 grace 且无 runner → reclaim；负例：runner 活着或龄期内不碰", () => {
  const now = 10_000_000;
  const { reclaim } = planInspection({
    now, graceMs: 60_000,
    runningCards: [
      { taskId: "a", changeId: "ca", updatedAt: now - 120_000, runnerAlive: false }, // orphan
      { taskId: "b", changeId: "cb", updatedAt: now - 120_000, runnerAlive: true },  // alive
      { taskId: "c", changeId: "cc", updatedAt: now - 10_000, runnerAlive: false },  // 龄期内
    ],
  });
  assert.deepEqual(reclaim.map((r) => r.taskId), ["a"]);
});

test("budget-leak：任务终态或该 change 无 runner → 关会话；负例：offered+runner 活着=调度间隙瞬态不碰", () => {
  const now = 10_000_000;
  const { closeBudget } = planInspection({
    now, graceMs: 60_000,
    budgetRows: [
      { sessionId: "s1", taskId: "t-done", openedAt: now - 120_000, taskStatus: "done", runnerAlive: true },      // terminal → close
      { sessionId: "s2", taskId: "t-dead", openedAt: now - 120_000, taskStatus: "offered", runnerAlive: false },   // no runner → close
      { sessionId: "s3", taskId: "t-live", openedAt: now - 120_000, taskStatus: "offered", runnerAlive: true },    // transient → keep
      { sessionId: "s4", taskId: "t-young", openedAt: now - 1_000, taskStatus: "done", runnerAlive: true },        // 龄期内 → keep
    ],
  });
  assert.deepEqual(closeBudget.map((b) => b.sessionId).sort(), ["s1", "s2"]);
});

test("conductor 会话（无 taskId）不判（不是槽泄漏的面）", () => {
  const { closeBudget } = planInspection({ now: 10_000_000, graceMs: 1, budgetRows: [{ sessionId: "host", taskId: "", openedAt: 1, taskStatus: "" }] });
  assert.equal(closeBudget.length, 0);
});

test("over-ceiling: live > maxLive is reported (report-only), within limits is not", async () => {
  const { planInspection } = await import("./tide-inspect.mjs");
  const over = planInspection({ liveSessions: 12, maxLive: 10, now: 1_000_000 });
  assert.equal(over.overCeiling?.over, 2);
  const ok = planInspection({ liveSessions: 10, maxLive: 10, now: 1_000_000 });
  assert.equal(ok.overCeiling, null);
});

test("leak 判据双信号：pgrep 死但 heartbeat 新鲜 → 不判死；双陈旧才判", async () => {
  const { planInspection } = await import("./tide-inspect.mjs");
  const now = 10_000_000;
  const fresh = planInspection({
    budgetRows: [{ sessionId: "s1", taskId: "t1", openedAt: now - 500_000, taskStatus: "running", runnerAlive: false, taskUpdatedAt: now - 10_000 }],
    now, graceMs: 120_000,
  });
  assert.equal(fresh.closeBudget.length, 0, "heartbeat fresh → live lane, not a leak");
  const stale = planInspection({
    budgetRows: [{ sessionId: "s2", taskId: "t2", openedAt: now - 500_000, taskStatus: "running", runnerAlive: false, taskUpdatedAt: now - 400_000 }],
    now, graceMs: 120_000,
  });
  assert.equal(stale.closeBudget.length, 1, "both signals stale → leak");
});

test("node lease 龄期：>40s 判 stale，Ready condition 不算数", async () => {
  const { staleNodeLeases } = await import("./tide-inspect.mjs");
  const now = 10_000_000;
  const leases = [
    { name: "fresh-node", renewTime: new Date(now - 5_000).toISOString() },
    { name: "dead-node", renewTime: new Date(now - 8 * 3600_000).toISOString() },
    { name: "unparseable", renewTime: null },
  ];
  const r = staleNodeLeases({ now, maxAgeMs: 40_000, getLeases: () => leases });
  assert.equal(r.ok, false);
  assert.deepEqual(r.stale.map((s) => s.name), ["dead-node"]);
});

// ── staleMerge 性能判据（2026-12-19 实测事故的钉子）──────────────────────────
//
// 事故形状：staleMerge 对每张 merge 卡 spawn 一个 `node tide.mjs admit`，55 张
// × 1.75-4.44s = inspect 跑 120-148s，超过故事探针的 120s 预算，于是判据读到
// 「inspect --json 读不出」——一个超时穿着产品故障的外衣。
//
// 这条钉的是**形状**而不是耗时（耗时会随机器漂，形状不会）：staleMerge 段
// 不许再起子进程。它要能红：把批量改回逐卡 execFileSync 时立刻红。
test("staleMerge 走进程内批量：不再逐卡 spawn admit 子进程", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./tide-inspect.mjs", import.meta.url), "utf8");
  const start = src.indexOf("// stale-blocked merge cards");
  assert.ok(start > 0, "找不到 staleMerge 段（改名了？请同步这条判据）");
  const end = src.indexOf("// stale-pass blocked cards", start);
  assert.ok(end > start, "找不到 staleMerge 段的结尾标记");
  const block = src.slice(start, end);
  assert.doesNotMatch(
    block,
    /execFileSync\("node"/,
    "staleMerge 段又起 node 子进程了：55 张 merge 卡会把它拖成分钟级，探针 120s 会超时",
  );
  assert.match(block, /mergeGateFor/, "staleMerge 应该复用进程内的 mergeGateFor 判定");
  assert.match(block, /recordEvent:\s*null/, "巡检是只读报告：mergeGateFor 不许拿到写事件的 sink");
  // 2026-12-24：判词必须与 `tide admit` 同口径——不接 gateDetailOf 时，combined
  // 判官卡（--review-verify）的 verify 证据读不到，mergeGateFor 永远判
  // missing:["verify"]，admit 已可合的 queued merge 卡永远收不成 stale（实历 5 张）。
  assert.match(block, /gateDetailOf/, "staleMerge 判 verify 段必须像 tide admit 一样接 gateDetailOf");
});

// ── inspect-reclaim-before-admit（tide-interrupted-task-resume 1.1）───────────
//
// 事故（12-19 08:16 重启）：12 张 08:06–08:10 claim 的卡随机器被杀，台账停在
// running、session_budget 未关 → in-flight 守卫拒派、live 18/24。负责回收的
// `inspect --apply` 却把 orphan 回收排在 ~60 张 merge 卡的 admit 扫描之后
// （20-40s/张），点火半小时零 reclaim，最后人工 cancel+requeue 12 张才救回。
//
// 判据要能红：把回收挪回 admit 之后（或让它读 admit 结论）时，第 1 条（--reclaim-only
// 早退/顺序）与第 3 条（夹具库上第二条扫描段会崩）都会红。

const reclaimCardsFixture = ({ now, ageMs = 600_000, runnerAlive = false, count = 12 }) => ({
  runningCards: Array.from({ length: count }, (_, i) => ({
    taskId: `bl-fixture-${i + 1}--1.1`,
    changeId: `fixture-${i + 1}`,
    updatedAt: now - ageMs,
    runnerAlive,
  })),
  budgetRows: Array.from({ length: count }, (_, i) => ({
    sessionId: `sess-${i + 1}`,
    taskId: `bl-fixture-${i + 1}--1.1`,
    openedAt: now - ageMs,
    taskStatus: "running",
    changeId: `fixture-${i + 1}`,
    taskUpdatedAt: now - ageMs,
    runnerAlive,
  })),
});

test("reclaim 快路：12 张 running 无 runner + 12 行未关预算 → 全部落账，动作里没有 admit", async () => {
  const { healReclaim } = await import("./tide-inspect.mjs");
  const now = 20_000_000;
  const { runningCards, budgetRows } = reclaimCardsFixture({ now });
  const plan = planInspection({ runningCards, budgetRows, now, graceMs: 120_000 });
  assert.equal(plan.reclaim.length, 12, "12 张僵死卡没有全部进回收计划");
  assert.equal(plan.closeBudget.length, 12, "12 行未关预算没有全部进关闭计划");

  const stmts = [];
  const out = healReclaim({ reclaim: plan.reclaim, closeBudget: plan.closeBudget, now, exec: (q) => stmts.push(q) });
  // 12 张卡 = 12 件事。同一张卡既在 reclaim 又在 closeBudget（该 change 无 runner
  // 同时也是 no_runner 型预算泄漏）时，旧实现报 healed=24：一件修复数成两件，
  // 重启现场的操作手会以为修了 24 处。
  assert.equal(out.healed, 12, "12 张卡的回收应只计 12 次修复（预算行已随卡一起关）");
  assert.equal(out.reclaimed.length, 12);
  assert.equal(out.covered.length, 12, "12 行预算应记为「已被 reclaim 覆盖」");
  assert.equal(out.closed.length, 0, "已随卡关闭的预算行不应再走 budget-leak 分支");
  assert.deepEqual(out.failed, [], "正常夹具不该有落账失败");

  // 落账动作里不许有任何 admit 成分：回收判的只是「running 卡 + 没有活 runner」。
  assert.equal(stmts.filter((q) => /admit/i.test(q)).length, 0, "回收动作里出现 admit —— 回收又依赖 admit 了");
  const cardWrites = stmts.filter((q) => q.includes("task.orphan_reclaimed"));
  assert.equal(cardWrites.length, 12, "task.orphan_reclaimed 落账条数不对");
  for (const q of cardWrites) {
    assert.match(q, /UPDATE task_ledger SET status='ready'/, "回收没把卡写回 ready");
    assert.match(q, /UPDATE session_budget SET closed_at=/, "回收没关预算行：槽还不回来");
    assert.match(q, /UPDATE task_claims SET status='closed'/, "回收没关 claim");
  }
  // 审计不许说谎：一行本来就不是泄漏的会话（它是被 orphan-reclaim 一起关掉的）
  // 不该被记成 task.budget_leak_closed——那条事件在复盘时指向错误的故障面。
  assert.equal(
    stmts.filter((q) => q.includes("task.budget_leak_closed")).length,
    0,
    "随卡关闭的预算行被写成了 budget_leak_closed：一条假的泄漏审计",
  );
});

test("负例：runner 活着的 running 卡不动、预算行不关", async () => {
  const { healReclaim } = await import("./tide-inspect.mjs");
  const now = 20_000_000;
  const { runningCards, budgetRows } = reclaimCardsFixture({ now, runnerAlive: true });
  const plan = planInspection({ runningCards, budgetRows, now, graceMs: 120_000 });
  assert.deepEqual(plan.reclaim, [], "runner 活着的卡被回收了");
  assert.deepEqual(plan.closeBudget, [], "runner 活着时预算行被关了");
  const stmts = [];
  const out = healReclaim({ reclaim: plan.reclaim, closeBudget: plan.closeBudget, now, exec: (q) => stmts.push(q) });
  assert.equal(out.healed, 0);
  assert.equal(stmts.length, 0, "无事可治却写了台账");
  assert.deepEqual(out.failed, [], "无 runner 活着的卡时不该出现落账失败");
});

// 负例（给上面那条去重判据配的）：真泄漏不能被「已被 reclaim 覆盖」吞掉。
test("负例：终态任务留下未关预算行（无 reclaim 覆盖）→ 仍写 task.budget_leak_closed", async () => {
  const { healReclaim } = await import("./tide-inspect.mjs");
  const now = 20_000_000;
  const plan = planInspection({
    now, graceMs: 120_000,
    budgetRows: [{ sessionId: "s-zombie", taskId: "t-done", openedAt: now - 600_000, taskStatus: "done", taskUpdatedAt: now - 600_000, runnerAlive: true }],
  });
  assert.equal(plan.reclaim.length, 0, "终态任务不该被判成 orphan-runner（它不在 running 面）");
  assert.equal(plan.closeBudget.length, 1, "终态任务的预算行应进 closeBudget");
  const stmts = [];
  const out = healReclaim({ reclaim: plan.reclaim, closeBudget: plan.closeBudget, now, exec: (q) => stmts.push(q) });
  assert.equal(out.healed, 1);
  assert.deepEqual(out.covered, [], "没有 reclaim 覆盖时不许把真泄漏记成 covered");
  assert.equal(out.closed.length, 1);
  assert.match(stmts[0], /task\.budget_leak_closed/, "真泄漏的审计事件被去重逻辑吞掉了");
});

// 落账失败必须可见：旧版 `catch {}` 让「写不进去」与「本来就干净」都是 exit 0、healed=0。
test("写不进去要说话：exec 全抛 → healed=0、failed 逐条留错、无法回报 reclaimed", async () => {
  const { healReclaim } = await import("./tide-inspect.mjs");
  const now = 20_000_000;
  const { runningCards, budgetRows } = reclaimCardsFixture({ now });
  const plan = planInspection({ runningCards, budgetRows, now, graceMs: 120_000 });
  const out = healReclaim({
    reclaim: plan.reclaim, closeBudget: plan.closeBudget, now,
    exec: () => { throw new Error("attempt to write a readonly database"); },
  });
  assert.equal(out.healed, 0, "写失败却报成治好了");
  assert.deepEqual(out.reclaimed, [], "写失败却报告了 reclaimed");
  assert.deepEqual(out.closed, []);
  // 12 张卡 + 12 行预算（卡没治成，所以预算也没有被 reclaim 覆盖）
  assert.equal(out.failed.length, 24, "落账失败没有被逐条记住");
  assert.match(out.failed[0].error, /readonly/, "失败原因被吞掉了");
  assert.equal(out.failed[0].kind, "reclaim");
});

test("--reclaim-only --apply：夹具库上 12 张僵死卡回 ready，且根本没进 merge/admit 扫描", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "inspect-reclaim-"));
  const dbFile = path.join(dir, "tide.db");
  const now = Date.now();
  // 只建回收需要的四张表：wave_ledger 故意不建——真走到第二段（staleOffered
  // 联表 / MergeGate 扫描）时 sqlite 会报错，子进程就不是 exit 0 了。
  const db = new Database(dbFile);
  db.exec(`
    CREATE TABLE task_ledger (task_id TEXT PRIMARY KEY, change_id TEXT, status TEXT, updated_at INTEGER, lease_owner TEXT, lease_expires_at INTEGER);
    CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, kind TEXT, detail TEXT, at INTEGER);
    CREATE TABLE task_claims (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, status TEXT, closed_at INTEGER, close_reason TEXT);
    CREATE TABLE session_budget (session_id TEXT PRIMARY KEY, task_id TEXT, opened_at INTEGER, closed_at INTEGER);
  `);
  const addCard = db.prepare("INSERT INTO task_ledger (task_id, change_id, status, updated_at) VALUES (?,?,?,?)");
  const addClaim = db.prepare("INSERT INTO task_claims (task_id, status) VALUES (?, 'active')");
  const addBudget = db.prepare("INSERT INTO session_budget (session_id, task_id, opened_at) VALUES (?,?,?)");
  for (let i = 1; i <= 12; i += 1) {
    const taskId = `bl-fixture-${i}--1.1`;
    addCard.run(taskId, `fixture-${i}`, "running", now - 600_000);
    addClaim.run(taskId);
    addBudget.run(`sess-${i}`, taskId, now - 600_000);
  }
  db.close();

  const r = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", "tide-inspect.mjs"), "--reclaim-only", "--apply", "--json", "--grace-ms=1000"],
    {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, TIDE_DB: dbFile, TIDE_LEDGER_BACKEND: "sqlite", TIDE_ALLOW_PG_IN_TESTS: "0" },
    },
  );
  assert.equal(r.status, 0, `--reclaim-only --apply 应 exit 0；stderr=${String(r.stderr).slice(0, 400)}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.reclaimOnly, true, "--reclaim-only 没走快路");
  assert.equal(out.reclaim.length, 12);
  // 12 张卡就是 12 次修复：预算行随卡一起关，记 covered 而不重复计数。
  assert.equal(out.healed, 12, "12 张僵死卡应报 healed=12（旧实现双计成 24）");
  assert.equal(out.covered.length, 12);
  assert.deepEqual(out.failed, [], `落账不该有失败；stderr=${String(r.stderr).slice(0, 400)}`);

  const check = new Database(dbFile, { readonly: true });
  const count = (sql) => check.prepare(sql).get().n;
  const ready = count("SELECT COUNT(*) AS n FROM task_ledger WHERE status='ready'");
  const events = count("SELECT COUNT(*) AS n FROM task_events WHERE kind='task.orphan_reclaimed'");
  const leakEvents = count("SELECT COUNT(*) AS n FROM task_events WHERE kind='task.budget_leak_closed'");
  const closedBudgets = count("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NOT NULL");
  const closedClaims = count("SELECT COUNT(*) AS n FROM task_claims WHERE status='closed'");
  check.close();
  assert.equal(ready, 12, "12 张僵死卡没有全部回 ready");
  assert.equal(events, 12, "task.orphan_reclaimed 没有逐卡落账");
  assert.equal(leakEvents, 0, "随卡关闭的预算行被写成了 budget_leak_closed：一份假的泄漏审计");
  assert.equal(closedBudgets, 12, "session_budget 未关：槽没还回来");
  assert.equal(closedClaims, 12, "claim 未关");
  rmSync(dir, { recursive: true, force: true });
});

// 落账写不进去时，重启后的第一拍必须非 0——否则「12 张僵死卡还在」与「本来就干净」
// 在退出码上完全一样（这正是本卡要消灭的那类静默）。
// 夹具手法：库文件 chmod 0444（目录仍可写），读查询照旧成功、写语句必然失败。
test("落账失败要非 0 退出：0444 夹具库上 --reclaim-only --apply 不能报成功", (t) => {
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    t.diagnostic("以 root 运行，0444 挡不住写入，跳过这条判据");
    return;
  }
  const dir = mkdtempSync(path.join(tmpdir(), "inspect-reclaim-ro-"));
  const dbFile = path.join(dir, "tide.db");
  const now = Date.now();
  const db = new Database(dbFile);
  db.exec(`
    CREATE TABLE task_ledger (task_id TEXT PRIMARY KEY, change_id TEXT, status TEXT, updated_at INTEGER, lease_owner TEXT, lease_expires_at INTEGER);
    CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, kind TEXT, detail TEXT, at INTEGER);
    CREATE TABLE task_claims (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, status TEXT, closed_at INTEGER, close_reason TEXT);
    CREATE TABLE session_budget (session_id TEXT PRIMARY KEY, task_id TEXT, opened_at INTEGER, closed_at INTEGER);
  `);
  const addCard = db.prepare("INSERT INTO task_ledger (task_id, change_id, status, updated_at) VALUES (?,?,?,?)");
  const addBudget = db.prepare("INSERT INTO session_budget (session_id, task_id, opened_at) VALUES (?,?,?)");
  for (let i = 1; i <= 12; i += 1) {
    addCard.run(`bl-fixture-${i}--1.1`, `fixture-${i}`, "running", now - 600_000);
    addBudget.run(`sess-${i}`, `bl-fixture-${i}--1.1`, now - 600_000);
  }
  db.close();
  chmodSync(dbFile, 0o444);

  const r = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts", "tide-inspect.mjs"), "--reclaim-only", "--apply", "--json", "--grace-ms=1000"],
    {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, TIDE_DB: dbFile, TIDE_LEDGER_BACKEND: "sqlite", TIDE_ALLOW_PG_IN_TESTS: "0" },
    },
  );
  assert.notEqual(r.status, 0, `写不进去却 exit ${r.status}：重启后的第一拍会把僵死卡当成已回收`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.healed, 0, "写失败却报 healed>0");
  assert.equal(out.failed.length, 24, "12 张卡 + 12 行预算的落账失败没有被逐条报出");
  assert.match(String(out.failed[0].error), /readonly|read-only|attempt to write/i, `失败原因不具体：${out.failed[0].error}`);

  chmodSync(dbFile, 0o644);
  rmSync(dir, { recursive: true, force: true });
});

test("顺序判据：回收落账与 --reclaim-only 早退都在 merge/admit 扫描之前", () => {
  const src = readFileSync(new URL("./tide-inspect.mjs", import.meta.url), "utf8");
  const mainStart = src.indexOf("async function main()");
  const mergeScan = src.indexOf("// stale-blocked merge cards", mainStart);
  const reclaimCall = src.indexOf("healReclaim({", mainStart);
  const reclaimOnlyGate = src.indexOf("if (reclaimOnly)", mainStart);
  assert.ok(mainStart > 0 && mergeScan > mainStart, "找不到 main / merge 扫描块（改名了？同步这条判据）");
  assert.ok(reclaimCall > mainStart, "main 里找不到 healReclaim 落账调用");
  assert.ok(reclaimCall < mergeScan, "回收被挪到 merge/admit 扫描之后：重启后第一拍又要等 admit 才还槽");
  assert.ok(reclaimOnlyGate > mainStart && reclaimOnlyGate < mergeScan, "--reclaim-only 早退必须早于 merge 扫描");

  // 回收计划不许读 admit 侧的任何结论（注释不算，只看代码行）。
  // 切片从 main 开头到落账调用为止——2026-12-22 实测：切片若从 `const reclaimPlan`
  // 那一行起算，把它前面插一行 `const x = staleMerge;` 的突变查不出来（判据漏检）。
  // reclaim 段里本来就不该出现 merge/admit 的任何标识符，所以起点取 main 开头。
  const planSlice = src.slice(mainStart, reclaimCall);
  const codeOnly = planSlice.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(codeOnly, /staleMerge|stalePass|staleEvidence/, "reclaim 计划读了 admit 侧结果：回收又依赖 admit 了");
  // 反向：确认这一段真的取到了 reclaim 计划（否则切片落空、上面那条断言永久为真）。
  assert.match(codeOnly, /const reclaimPlan = planInspection\(/, "切片没覆盖 reclaim 计划：判据空转");
});

// ── 判活模式（负例「runner 活着的卡不动」的真实数据一半）──────────────────────
//
// 上面两条负例把 `runnerAlive` 当布尔夹具传进来，所以**判活模式本身**（inspect
// 真去 pgrep 的那条 ERE）从没被判定过。2026-12-16 起 `tide-drive` 按批派 lane，
// argv 是 `--changes a,b,c`（scripts/tide-drive.mjs::batchLaneArgs）；旧模式
// `--changes ${id}( |$)` 只认单卡形态，于是批 lane 里的活 runner 全读成「死」——
// inspect 会回收正在跑的卡并关它的预算行。这一条就是那个形状的钉子。
const ARGV = (changes) =>
  `node scripts/tide-run-backlog.mjs --changes ${changes} --harness claude --max-rounds 20 --fleet drive-batch-x --repo /w --cwd /w --allow-in-flight`;
const hits = (pattern, argv) => new RegExp(pattern).test(argv);

test("判活模式：单卡与批 lane（首/中/末位）都命中，子串不误命", async () => {
  const { runnerAlivePattern } = await import("./tide-inspect.mjs");
  // 单卡形态（历史，仍存在）
  assert.equal(hits(runnerAlivePattern("alpha"), ARGV("alpha")), true, "单卡 runner 没被判活");
  // 批 lane：同一 change 在首、中、末位都要命中
  assert.equal(hits(runnerAlivePattern("alpha"), ARGV("alpha,beta,gamma")), true, "批 lane 首位没命中");
  assert.equal(hits(runnerAlivePattern("beta"), ARGV("alpha,beta,gamma")), true, "批 lane 中位没命中");
  assert.equal(hits(runnerAlivePattern("gamma"), ARGV("alpha,beta,gamma")), true, "批 lane 末位没命中");
  // 负例：子串/前缀不许误命（`ab` 不是 `abx`，也不是 `xab`）
  assert.equal(hits(runnerAlivePattern("ab"), ARGV("abx")), false, "ab 误命 abx：会把别人的 runner 当自己的");
  assert.equal(hits(runnerAlivePattern("ab"), ARGV("xab")), false, "ab 误命 xab");
  assert.equal(hits(runnerAlivePattern("ab"), ARGV("a,abx")), false, "ab 误命批内的 abx");
  // 负例：id 里的正则元字符要转义（旧模式把 `.` 当通配）
  assert.equal(hits(runnerAlivePattern("fix.v1"), ARGV("fixXv1")), false, "点号没转义：fix.v1 误命 fixXv1");
  assert.equal(hits(runnerAlivePattern("fix.v1"), ARGV("fix.v1")), true, "点号转义过头：真 id 反而不命中");
});

test("判活模式：旧窄模式在批 lane 上读成死（本卡要红的形状）", async () => {
  const { runnerAlivePattern } = await import("./tide-inspect.mjs");
  // 旧模式原样：`tide-run-backlog\.mjs --changes ${id}( |$)`
  const oldNarrow = (id) => `tide-run-backlog\\.mjs --changes ${id}( |$)`;
  const argv = ARGV("alpha,beta,gamma");
  assert.equal(hits(oldNarrow("beta"), argv), false, "旧窄模式居然命中了批 lane：这条负例失去意义");
  assert.equal(hits(runnerAlivePattern("beta"), argv), true, "新模式没修好批 lane 判活");
  // 旧模式对单卡仍命中——旧口径没错、只是窄；新口径是它的超集。
  assert.equal(hits(oldNarrow("alpha"), ARGV("alpha")), true);
});

test("runnerAlive：pgrep 收到 token 边界模式；空 changeId 判不了 → 不治", async () => {
  const { runnerAlive, runnerAlivePattern } = await import("./tide-inspect.mjs");
  const seen = [];
  const alive = runnerAlive("beta", { pgrep: (p) => { seen.push(p); return true; } });
  assert.equal(alive, true);
  assert.deepEqual(seen, [runnerAlivePattern("beta")], "传给 pgrep 的不是判活模式：接线断了");
  // 空 changeId：无法判定 → 视为活（不得回收无主卡）。pgrep 一次都不许起。
  const notCalled = [];
  assert.equal(runnerAlive("", { pgrep: () => { notCalled.push(1); return false; } }), true);
  assert.equal(runnerAlive(null, { pgrep: () => { notCalled.push(1); return false; } }), true);
  assert.deepEqual(notCalled, [], "空 changeId 仍去 pgrep：判不了的东西被当成死");
});

test("接线：main 的判活走 runnerAlive，不许就地再拼一条窄模式", () => {
  const src = readFileSync(new URL("./tide-inspect.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(
    src,
    /--changes \$\{changeId\}\( \|\$\)/,
    "又出现单卡窄模式：批 lane 里的活卡会被回收",
  );
  assert.match(src, /runnerAliveFor = \(changeId\) => runnerAlive\(changeId\)/, "判活没接到 runnerAlive");
  assert.equal(
    (src.match(/execFileSync\("pgrep"/g) ?? []).length,
    1,
    "pgrep 调用点不止一处：判活模式分叉（别处会漂回窄口径）",
  );
});

// ── 顶棚口径必须与派发器同源（2026-12-22 假红实证）──────────────────────────
//
// 2026-12-22：inspect 用 `Number(process.env.TIDE_SESSION_MAX_LIVE || 10)` 取
// 顶棚。在没 export 该变量的 shell 里跑，15 个活会话被判成「超限 5 个」——
// 而派发器（lib/wave-ledger.js::sessionBudgetLimits）的缺省是 24。同一时刻
// 同一个数字，两个读面两个答案：一个说池子满了、一个说还有空位。巡检面
// 报假红会把人的注意力引到不存在的问题上。
//
// 判据钉的是「读同一处」而不是某个数字：源码里不许再出现裸的 `|| 10`，
// main 必须调 sessionBudgetLimits()。
test("接线：inspect 的 maxLive 走 sessionBudgetLimits()，不许裸写默认值", () => {
  const src = readFileSync(new URL("./tide-inspect.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(
    src,
    /TIDE_SESSION_MAX_LIVE\s*\|\|\s*\d+/,
    "又出现裸的 process.env.TIDE_SESSION_MAX_LIVE || <数字>：顶棚口径与派发器分家了",
  );
  assert.match(src, /const maxLive = sessionBudgetLimits\(\)\.maxLive/, "maxLive 没接到 sessionBudgetLimits()");
  assert.match(
    src,
    /import \{[^}]*sessionBudgetLimits[^}]*\} from "\.\.\/lib\/wave-ledger\.js"/,
    "wave-ledger 的 sessionBudgetLimits 没被引入",
  );
});
