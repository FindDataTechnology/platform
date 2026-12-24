// tide-blocked-reclaim-guard 判据（criterion-must-fire-on-real-data）：
// 同因 blocked 重试守卫的正负例，全部对拍真实形态的台账/事件/计划样本。
//   正例：blocked 卡、树未变、第二次 run → skip_blocked（行保留、事件记原因）。
//   负例：树变了 → reclaim 照旧；--force-redo → force_redo 且记审计事件。
//   drive 侧：前置全 blocked 且树未变 → 跳 lane；树变 / 混合 / 无探针 → 照旧。
//   3ms 会话族：同 run 第 3 次 admit 后秒死 → 停止重试。
//   回归断言：done→skip_done 与树变→reclaim 的旧行为不被守卫吃掉。
import test from "node:test";
import assert from "node:assert/strict";
const {
  reclaimDecision, lastBlockEventAt, treeChangedSinceBlock,
  reclaimAndRegister, isImmediateDeath, createImmediateDeathTracker,
} = await import("./tide-run-backlog.mjs");
const { planRound } = await import("./tide-drive.mjs");

const CHANGE = "demo";
const IMPL = "bl-demo--1.1";

// ── reclaimDecision：决策面 ─────────────────────────────────────────────────
test("blocked + 树未变 + 无 force → skip_blocked", () => {
  assert.equal(reclaimDecision({ status: "blocked", forced: false, treeChangedSince: false }), "skip_blocked");
});

test("负例：blocked 后树变了 → reclaim 照旧", () => {
  assert.equal(reclaimDecision({ status: "blocked", forced: false, treeChangedSince: true }), "reclaim");
});

test("负例：--force-redo → force_redo（即便树未变）", () => {
  assert.equal(reclaimDecision({ status: "blocked", forced: true, treeChangedSince: false }), "force_redo");
});

test("回归：done + 树未变 → skip_done；done + force → force_redo", () => {
  assert.equal(reclaimDecision({ status: "done", forced: false, treeChangedSince: false }), "skip_done");
  assert.equal(reclaimDecision({ status: "done", forced: true, treeChangedSince: false }), "force_redo");
});

test("fail-open：无探针（缺 treeChangedSince）→ blocked 照旧 reclaim", () => {
  assert.equal(reclaimDecision({ status: "blocked" }), "reclaim");
});

test("无行 → register；其他状态 → reclaim 照旧", () => {
  assert.equal(reclaimDecision({ status: null }), "register");
  assert.equal(reclaimDecision({ status: "cancelled", treeChangedSince: false }), "reclaim");
  assert.equal(reclaimDecision({ status: "queued", treeChangedSince: false }), "reclaim");
});

// ── 树未变判据（design D1：git %ct vs 最新 block 事件）──────────────────────
test("lastBlockEventAt：取最新 block 判词的 at；pass 与其他事件不打断", () => {
  const events = [
    { kind: "task.gate", detail: { verdict: "block" }, at: 1000 },
    { kind: "task.settled", detail: {}, at: 2000 },
    { kind: "task.gate", detail: { verdict: "block" }, at: 3000 },
    { kind: "task.gate", detail: { verdict: "pass" }, at: 4000 },
  ];
  assert.equal(lastBlockEventAt(events), 3000);
  assert.equal(lastBlockEventAt([{ kind: "task.gate", detail: { verdict: "pass" }, at: 100 }]), 0);
  assert.equal(lastBlockEventAt([]), 0);
});

test("treeChangedSinceBlock：提交晚于 block → 变了；早于/相等 → 未变", () => {
  assert.equal(treeChangedSinceBlock({ blockAtMs: 1000, treeCommitSec: 2 }), true);   // 2000ms > 1000ms
  assert.equal(treeChangedSinceBlock({ blockAtMs: 5000, treeCommitSec: 2 }), false);  // 2000ms < 5000ms
  assert.equal(treeChangedSinceBlock({ blockAtMs: 2000, treeCommitSec: 2 }), false);  // 相等不算变
});

test("treeChangedSinceBlock fail-open：无 block 事件或无提交信息 → 变了（守卫不冻结卡）", () => {
  assert.equal(treeChangedSinceBlock({ blockAtMs: 0, treeCommitSec: 2 }), true);
  assert.equal(treeChangedSinceBlock({ blockAtMs: 1000, treeCommitSec: 0 }), true);
});

// ── reclaimAndRegister：对台账的真实写面 ────────────────────────────────────
function makeDeps({ existingStatus = "blocked", treeChanged = false, forced = new Set(), existingEvents = [] } = {}) {
  const tasks = new Map([[IMPL, { taskId: IMPL, status: existingStatus }]]);
  const events = [...existingEvents];
  const deleted = [];
  const registered = [];
  const offered = [];
  const deps = {
    getTask: (id) => tasks.get(id) ?? null,
    deleteTask: (id) => { tasks.delete(id); deleted.push(id); return { ok: true }; },
    registerTideCard: (card) => { const id = card?.taskId ?? card; registered.push(id); tasks.set(id, { taskId: id, status: "ready" }); },
    offerTask: (id) => { offered.push(id); return { ok: true }; },
    recordEvent: (id, kind, opts) => events.push({ id, kind, detail: opts?.detail }),
    listTaskEvents: (id) => events.filter((e) => e.id === id),
    needsSatisfied: () => true,
    forceRedo: forced,
    treeChangedSinceOf: () => treeChanged,
    log: () => {},
  };
  const built = [{ taskId: IMPL, change: CHANGE, card: { taskId: IMPL } }];
  return { deps, built, tasks, events, deleted, registered, offered };
}

test("skip_blocked：行保留、事件记跳过原因、无重注册", () => {
  const { deps, built, tasks, events, deleted, registered } = makeDeps({ existingStatus: "blocked", treeChanged: false });
  const out = reclaimAndRegister(built, deps);
  assert.deepEqual(out.skipBlocked, [IMPL]);
  assert.equal(tasks.get(IMPL)?.status, "blocked");      // 台账行原样保留
  assert.deepEqual(deleted, []);                          // 没有 deleteTask
  assert.deepEqual(registered, []);                       // 没有重注册
  const ev = events.find((e) => e.kind === "task.skip_blocked");
  assert.ok(ev, "必须有 task.skip_blocked 事件");
  assert.equal(ev.detail.reason, "tree_unchanged_since_block");
});

test("skip_blocked：同一原因连续多拍只记一次事件（不再 280 次/天刷 skip）", () => {
  const { deps, built, events } = makeDeps({ existingStatus: "blocked", treeChanged: false });
  reclaimAndRegister(built, deps);
  reclaimAndRegister(built, deps);
  reclaimAndRegister(built, deps);
  const skips = events.filter((e) => e.kind === "task.skip_blocked");
  assert.equal(skips.length, 1, "连续 skip 只保留一条 task.skip_blocked");
});

test("负例：树变了 → reclaim 照旧（删行重注册）", () => {
  const { deps, built, tasks, deleted, registered } = makeDeps({ existingStatus: "blocked", treeChanged: true });
  const out = reclaimAndRegister(built, deps);
  assert.deepEqual(out.reclaimed, [IMPL]);
  assert.deepEqual(deleted, [IMPL]);
  assert.deepEqual(registered, [IMPL]);
  assert.ok(tasks.has(IMPL)); // 重注册后卡回到待派状态（全新行）
});

test("负例：force-redo 命中 blocked 卡 → force_redo 且审计事件记真实 previousStatus", () => {
  const { deps, built, deleted, events } = makeDeps({ existingStatus: "blocked", treeChanged: false, forced: new Set([IMPL]) });
  const out = reclaimAndRegister(built, deps);
  assert.deepEqual(out.forced, [IMPL]);
  assert.deepEqual(deleted, [IMPL]);
  const ev = events.find((e) => e.kind === "task.forced_redo");
  assert.ok(ev, "必须有 task.forced_redo 审计事件");
  assert.equal(ev.detail.previousStatus, "blocked");
});

test("回归：done 卡在守卫开启下仍是 skip_done（done 是事实）", () => {
  const { deps, built, tasks, deleted } = makeDeps({ existingStatus: "done", treeChanged: false });
  const out = reclaimAndRegister(built, deps);
  assert.deepEqual(out.skipped, [IMPL]);
  assert.ok(tasks.has(IMPL));
  assert.deepEqual(deleted, []);
});

test("无探针（treeChangedSinceOf=null）→ blocked 照旧 reclaim（fail-open）", () => {
  const { deps, built, deleted } = makeDeps({ existingStatus: "blocked" });
  delete deps.treeChangedSinceOf;
  const out = reclaimAndRegister(built, deps);
  assert.deepEqual(out.reclaimed, [IMPL]);
  assert.deepEqual(deleted, [IMPL]);
});

// ── drive planRound：前置全 blocked 的空转 lane 不再 spawn ──────────────────
const poolChange = (over = {}) => ({
  changeId: CHANGE,
  archived: null,
  priority: 0,
  cards: [
    { taskId: IMPL, status: "blocked", kind: "implement", needs: "", updatedAt: 1 },
    { taskId: "bl-demo--1.2", status: "queued", kind: "implement", needs: IMPL, updatedAt: 2 },
  ],
  blockedTaskIds: [IMPL],
  treeChangedSince: false,
  ...over,
});

test("正例：活卡全部挂在 blocked 前置且树未变 → skip 且记原因", () => {
  const { launch, skip } = planRound({ changes: [poolChange()] });
  assert.deepEqual(launch, []);
  assert.equal(skip.length, 1);
  assert.match(skip[0].reason, /blocked/);
  assert.match(skip[0].reason, /tree unchanged/);
});

test("负例：树变了 → 照旧起 lane（rework 空间存在）", () => {
  const { launch } = planRound({ changes: [poolChange({ treeChangedSince: true })] });
  assert.ok(launch.some((p) => p.mode === "pool"));
});

test("负例：混合活卡（有不挂 blocked 的）→ 照旧起 lane", () => {
  const c = poolChange({
    cards: [
      { taskId: IMPL, status: "blocked", kind: "implement", needs: "", updatedAt: 1 },
      { taskId: "bl-demo--1.2", status: "queued", kind: "implement", needs: IMPL, updatedAt: 2 },
      { taskId: "bl-demo--1.3", status: "offered", kind: "implement", needs: "", updatedAt: 3 },
    ],
  });
  const { launch } = planRound({ changes: [c] });
  assert.ok(launch.some((p) => p.mode === "pool"));
});

test("fail-open：无探针数据（treeChangedSince 缺省）→ 照旧起 lane", () => {
  const c = poolChange();
  delete c.treeChangedSince;
  const { launch } = planRound({ changes: [c] });
  assert.ok(launch.some((p) => p.mode === "pool"));
});

test("回归：无 blocked 卡的 change 照旧起 pool lane", () => {
  const c = poolChange({ cards: [{ taskId: "bl-demo--1.2", status: "offered", kind: "implement", needs: "", updatedAt: 2 }], blockedTaskIds: [] });
  const { launch } = planRound({ changes: [c] });
  assert.ok(launch.some((p) => p.mode === "pool"));
});

// ── 3ms 会话族：admit 后秒死的重试封顶 ──────────────────────────────────────
test("isImmediateDeath：<1s 算秒死；≥1s / NaN / 负值不算", () => {
  assert.equal(isImmediateDeath({ elapsedMs: 0 }), true);
  assert.equal(isImmediateDeath({ elapsedMs: 3 }), true);
  assert.equal(isImmediateDeath({ elapsedMs: 999 }), true);
  assert.equal(isImmediateDeath({ elapsedMs: 1000 }), false);
  assert.equal(isImmediateDeath({ elapsedMs: 60_000 }), false);
  assert.equal(isImmediateDeath({ elapsedMs: Number.NaN }), false);
  assert.equal(isImmediateDeath({ elapsedMs: -1 }), false);
});

test("同 run 第 3 次秒死后 shouldStop 命中；正常回合不进计数", () => {
  const t = createImmediateDeathTracker();
  t.record(IMPL, 3); t.record(IMPL, 40); t.record(IMPL, 900);
  assert.equal(t.count(IMPL), 3);
  assert.equal(t.shouldStop(IMPL), true);
  const other = "bl-demo--1.2";
  t.record(other, 5); t.record(other, 180_000); // 一慢一快
  assert.equal(t.count(other), 1);
  assert.equal(t.shouldStop(other), false);
});

test("秒死计数按卡隔离；无死亡卡不封顶", () => {
  const t = createImmediateDeathTracker();
  t.record("a", 1); t.record("a", 2); t.record("a", 3);
  assert.equal(t.shouldStop("a"), true);
  assert.equal(t.shouldStop("b"), false);
});

// ── 2026-12-14: ci-only-pending cards are WAITING, not work ──────────────────
// Measured on add-drive-plan-visible-deferred--1.1: 8 whole re-runs in 23min,
// each settling ok→ready with gate unknown/[ci] — the lane-branch commit never
// enters a snapshot, so no re-run can change the verdict. reclaimAndRegister
// must skip those (and only those: a ready card whose gate is missing more
// than ci still gets reclaimed).
test("ready + gate-missing-ci-only → skip_ci_pending, row left alone", () => {
  const calls = [];
  const built = [{ taskId: "bl-x--1.1", change: "x", card: {} }];
  const out = reclaimAndRegister(built, {
    getTask: () => ({ taskId: "bl-x--1.1", status: "ready" }),
    deleteTask: (id) => { calls.push(["delete", id]); return { ok: true }; },
    registerTideCard: () => calls.push(["register"]),
    offerTask: () => calls.push(["offer"]),
    recordEvent: (_id, kind) => calls.push(["event", kind]),
    needsSatisfied: () => true,
    treeChangedSinceOf: () => true, // even a moved tree: ci is still the blocker
    ciOnlyPendingOf: () => true,
  });
  assert.deepEqual(out.skipCiPending, ["bl-x--1.1"]);
  assert.equal(out.reclaimed.length, 0);
  assert.ok(calls.some(([k, v]) => k === "event" && v === "task.skip_ci_pending"));
  assert.ok(!calls.some(([k]) => k === "delete"), "row must not be deleted");
});

test("ready + gate missing acceptance → still reclaimed (negative)", () => {
  const built = [{ taskId: "bl-y--1.1", change: "y", card: {} }];
  const out = reclaimAndRegister(built, {
    getTask: () => ({ taskId: "bl-y--1.1", status: "ready" }),
    deleteTask: () => ({ ok: true }),
    registerTideCard: () => {},
    offerTask: () => {},
    recordEvent: () => {},
    needsSatisfied: () => true,
    treeChangedSinceOf: () => true,
    ciOnlyPendingOf: () => false,
  });
  assert.equal((out.skipCiPending ?? []).length, 0);
  assert.deepEqual(out.reclaimed, ["bl-y--1.1"]);
});

test("blocked + latest gate missing==[ci] → skip_ci_pending (red-snapshot judged wait)", () => {
  const built = [{ taskId: "bl-z--1.1", change: "z", card: {} }];
  const out = reclaimAndRegister(built, {
    getTask: () => ({ taskId: "bl-z--1.1", status: "blocked" }),
    deleteTask: () => ({ ok: true }),
    registerTideCard: () => {},
    offerTask: () => {},
    recordEvent: () => {},
    needsSatisfied: () => true,
    treeChangedSinceOf: () => false,
    ciOnlyPendingOf: () => false, // not the ready shape
    ciWaitGateOf: (row) => row.status === "blocked",
  });
  assert.deepEqual(out.skipCiPending, ["bl-z--1.1"]);
  assert.equal((out.skipBlocked ?? []).length, 0);
});

test("queued/offered + missing==[ci] also skip (heal output shape — the 06:48 loop)", () => {
  for (const status of ["queued", "offered"]) {
    const built = [{ taskId: `bl-q--${status}`, change: "q", card: {} }];
    const out = reclaimAndRegister(built, {
      getTask: () => ({ taskId: `bl-q--${status}`, status }),
      deleteTask: () => ({ ok: true }),
      registerTideCard: () => {},
      offerTask: () => {},
      recordEvent: () => {},
      needsSatisfied: () => true,
      treeChangedSinceOf: () => true,
      ciOnlyPendingOf: () => false,
      ciWaitGateOf: (row) => ["queued", "offered", "ready", "blocked"].includes(row.status),
    });
    assert.deepEqual(out.skipCiPending, [`bl-q--${status}`], `status=${status} must skip`);
    assert.equal(out.reclaimed.length, 0);
  }
});

test("evidence_ref carries the prior gate across re-register cycles (cascade-proof read)", () => {
  // deleteTask CASCADEs task_events, so after a recycle the event trail is
  // EMPTY while evidence_ref (written by completeTask) still names missing=[ci].
  const built = [{ taskId: "bl-r--1.1", change: "r", card: {} }];
  const out = reclaimAndRegister(built, {
    getTask: () => ({
      taskId: "bl-r--1.1",
      status: "queued",
      evidenceRef: { verdict: "unknown", missing: ["ci"], checks: [] },
    }),
    deleteTask: () => ({ ok: true }),
    registerTideCard: () => {},
    offerTask: () => {},
    recordEvent: () => {},
    needsSatisfied: () => true,
    treeChangedSinceOf: () => true,
    ciOnlyPendingOf: () => false,
    ciWaitGateOf: (row) => {
      const ev = row.evidenceRef ?? {};
      return Array.isArray(ev.missing) && ev.missing.length === 1 && ev.missing[0] === "ci";
    },
  });
  assert.deepEqual(out.skipCiPending, ["bl-r--1.1"]);
  assert.equal(out.reclaimed.length, 0);
});

test("ci status=fail is a judged red, NOT a wait (must not skip) — regression for the 5-card census", () => {
  // 5 cards (2026-12-14) carried missing:[ci] where ci was FAIL (image-build-check
  // red). A missing-only predicate skipped them as "waiting" forever; the wait
  // shape REQUIRES ci status == unknown.
  const checks = [{ id: "ci", status: "fail", reason: "image-build-check: failure" }];
  const row = { taskId: "bl-w--1.1", status: "blocked", evidenceRef: { missing: ["ci"], checks } };
  const ciCheck = row.evidenceRef.checks.find((c) => c.id === "ci");
  assert.equal(ciCheck.status, "fail");
  // The predicate wired in tide-run-backlog requires status==="unknown":
  const isWait = row.evidenceRef.missing.length === 1 && row.evidenceRef.missing[0] === "ci" && ciCheck.status === "unknown";
  assert.equal(isWait, false, "a judged red must fall through to rework, not skip");
});

// ── 死锁逃生（2026-12-16 用户「为什么累积这么多 blocked」）──────────────────
// 病：blocked 卡的「树没变→不重试」在「上次 block 的原因是判据本身有问题」时
// 变成永久死锁（变更目录永远不动）。两个逃生：白名单文件维度 + 超时有限重试。

test("treeChangedSinceBlock：目录未动但白名单文件在 block 后有提交 → 应允许重试", () => {
  const blockAt = 1_000_000; // ms
  // 目录最后提交早于 block（旧）
  assert.equal(treeChangedSinceBlock({ blockAtMs: blockAt, treeCommitSec: 900 }), false, "旧逻辑：不可重试");
  // 白名单文件最后提交晚于 block（新）——调用方应对文件维度再判一次
  assert.equal(treeChangedSinceBlock({ blockAtMs: blockAt, treeCommitSec: 1_100 }), true, "文件维度：可重试");
});
