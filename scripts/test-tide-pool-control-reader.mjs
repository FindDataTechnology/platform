// tide-pool-control-has-reader 判据（openspec change: tide-pool-control-has-reader 1.1）。
//
// 病（proposal）：`tide pool pause|drain` 写 pool_paused_changes /
// pool_drained_changes，但唯一派发路径（tide-drive.mjs）与唯一领卡路径
// （tide-slot-worker.mjs）都不读——只有写者没有读者的死控制面。
//
// 覆盖（tasks.yaml 1.1 验收）：
//   (a) planRound 前过滤：paused/drained 的 change 不出现于 launch，skip 行
//       reason 分别是 pool_paused / pool_drained；
//   (b) drain 与 pause 语义可分（drain 连 rework/steward/ignition 轮都不给）；
//   (c) slot worker 领卡前二次核 paused/drained（fixture 行 → 跳过）；
//   (d) 负例：不在表里的 change 逐字节行为不变（resume 后与 pause 前逐值一致）；
//   (e) 真跑路径：临时 sqlite 库写 fixture 行 → 真跑 tide-drive --dry-run --json
//       读到表并产出具名 skip（不是只测纯函数，读库那一环也走真 CLI）。
//
// Run: node --test scripts/test-tide-pool-control-reader.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const {
  planRound,
  poolControlStateFromRows,
  poolControlSkipReason,
} = await import("./tide-drive.mjs");
const {
  pickClaimable,
  poolControlFromRows,
} = await import("./tide-slot-worker.mjs");
const { claimableEntry } = await import("./lib/pull-plan.mjs");

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const readyCard = (changeId) => ({
  taskId: `bl-${changeId}--1.1`,
  status: "ready",
  kind: "implement",
  needs: "",
  updatedAt: 0,
});

const poolChange = (changeId, extra = {}) => ({
  changeId,
  repo: null,
  cards: [readyCard(changeId)],
  implementIds: [`bl-${changeId}--1.1`],
  planGaps: [],
  priority: 0,
  archived: null,
  approval: { status: "approved" },
  reviewVerdict: null,
  blockedTaskIds: [],
  treeChangedSince: true,
  ...extra,
});

// ── 纯函数：行解析 & gate ───────────────────────────────────────────────────
test("poolControlStateFromRows: sqlite3 '|'-joined 行解析成 Set（空行/空值忽略）", () => {
  const st = poolControlStateFromRows(["ch-a|1730000000000", "ch-b", "", "  ch-c |1"], ["ch-d|42"]);
  assert.deepEqual([...st.pausedChanges].sort(), ["ch-a", "ch-b", "ch-c"]);
  assert.deepEqual([...st.drainedChanges], ["ch-d"]);
  assert.equal(poolControlStateFromRows().pausedChanges.size, 0);
  assert.equal(poolControlStateFromRows(null, undefined).drainedChanges.size, 0);
});

test("poolControlSkipReason: paused→pool_paused, drained→pool_drained, 无标记→null", () => {
  assert.equal(poolControlSkipReason({ changeId: "x", poolPaused: true }), "pool_paused");
  assert.equal(poolControlSkipReason({ changeId: "x", poolDrained: true }), "pool_drained");
  assert.equal(poolControlSkipReason({ changeId: "x" }), null);
  assert.equal(poolControlSkipReason(null), null);
});

// ── (a) planRound 过滤：pause / drain 具名 skip ─────────────────────────────
test("(a) paused change 不进 launch，skip 行 reason=pool_paused", () => {
  const { launch, skip } = planRound({
    changes: [poolChange("ch-a", { poolPaused: true }), poolChange("ch-b")],
  });
  assert.deepEqual(launch.map((p) => p.changeId), ["ch-b"]);
  assert.deepEqual(skip, [{ changeId: "ch-a", reason: "pool_paused" }]);
});

test("(a) drained change 不进 launch，skip 行 reason=pool_drained", () => {
  const { launch, skip } = planRound({
    changes: [poolChange("ch-a", { poolDrained: true }), poolChange("ch-b")],
  });
  assert.deepEqual(launch.map((p) => p.changeId), ["ch-b"]);
  assert.deepEqual(skip, [{ changeId: "ch-a", reason: "pool_drained" }]);
});

// ── (b) drain 与 pause 语义：任何轮都绕不开；理由具名可区分 ─────────────────
test("(b) drain 连 rework 轮也不给（blocked 判词卡本来会进 rework）", () => {
  const blockedReview = {
    taskId: "bl-ch-a--2.1",
    status: "blocked",
    kind: "review",
    needs: "",
    updatedAt: 1,
  };
  const baseline = planRound({
    rework: true,
    changes: [poolChange("ch-a", { cards: [blockedReview] })],
  });
  assert.deepEqual(baseline.launch.map((p) => p.mode), ["rework"], "负例：未 drain 时 rework 轮确实收它");

  const drained = planRound({
    rework: true,
    changes: [poolChange("ch-a", { cards: [blockedReview], poolDrained: true })],
  });
  assert.deepEqual(drained.launch, []);
  assert.deepEqual(drained.skip, [{ changeId: "ch-a", reason: "pool_drained" }]);
});

test("(b) pause 挡在每一轮之前：rework / steward / first_dispatch 都 skip（理由 pool_paused）", () => {
  const blockedReview = {
    taskId: "bl-ch-a--2.1",
    status: "blocked",
    kind: "review",
    needs: "",
    updatedAt: 1,
  };
  const paused = poolChange("ch-a", {
    cards: [blockedReview, { ...readyCard("ch-a"), taskId: "bl-ch-a--merge", kind: "review", status: "ready" }],
    admitOk: true,
    neverRegistered: true,
    poolPaused: true,
  });
  for (const kwargs of [{ rework: true }, { steward: true }, { firstDispatch: true }, { inlineRework: true }]) {
    const r = planRound({ changes: [paused], ...kwargs });
    assert.deepEqual(r.launch, [], `paused change 不得进入 ${JSON.stringify(kwargs)} 轮`);
    assert.deepEqual(r.skip, [{ changeId: "ch-a", reason: "pool_paused" }]);
  }
});

test("(b) drain 也挡 steward / first_dispatch，reason=pool_drained（与 pause 具名可分）", () => {
  const drainedMerge = poolChange("ch-a", {
    cards: [{ taskId: "bl-ch-a--merge", status: "ready", kind: "review", needs: "", updatedAt: 0 }],
    admitOk: true,
    neverRegistered: true,
    poolDrained: true,
  });
  for (const kwargs of [{ steward: true }, { firstDispatch: true }]) {
    const r = planRound({ changes: [drainedMerge], ...kwargs });
    assert.deepEqual(r.launch, []);
    assert.deepEqual(r.skip, [{ changeId: "ch-a", reason: "pool_drained" }]);
  }
});

// ── resume 后恢复 / (d) 负例 ────────────────────────────────────────────────
test("resume 后恢复：无标记的 change 计划与 pause 前逐值一致", () => {
  const before = planRound({ changes: [poolChange("ch-a")] });
  const { pausedChanges, drainedChanges } = poolControlStateFromRows(["ch-a|1"], []);
  assert.equal(pausedChanges.has("ch-a"), true);
  // resume = 表里删掉该行 → Set 为空 → 不带任何标记
  assert.equal(poolControlStateFromRows(["ch-b|1"], []).pausedChanges.has("ch-a"), false);
  const after = planRound({ changes: [poolChange("ch-a")] });
  assert.deepEqual(after, before);
  assert.deepEqual(before.launch.map((p) => p.changeId), ["ch-a"]);
  assert.deepEqual(before.skip, []);
  assert.equal(drainedChanges.size, 0);
});

test("(d) 负例：不在表里的 change 不产生 pool skip，行为与基线逐字节一致", () => {
  const base = poolChange("stock-change");
  delete base.poolPaused;
  delete base.poolDrained;
  const flaggedFalse = { ...base, poolPaused: false, poolDrained: false };
  const r1 = planRound({ changes: [base] });
  const r2 = planRound({ changes: [flaggedFalse] });
  assert.deepEqual(r1, r2);
  assert.equal(r1.skip.length, 0);
  assert.equal(JSON.stringify(r1.launch), JSON.stringify(r2.launch));
});

// ── (c) slot worker 领卡前二次核 ────────────────────────────────────────────
test("(c) slot worker：paused 表里的 change 被领卡选择跳过（fixture 行 → poolControlFromRows）", () => {
  const entries = [
    { changeId: "ch-a", mode: "pool", priority: 5 },
    { changeId: "ch-b", mode: "pool", priority: 1 },
  ];
  const control = poolControlFromRows(["ch-a|1730000000000"], []);
  const pick = pickClaimable(entries, { poolControl: control });
  assert.equal(pick.changeId, "ch-b", "paused 的 ch-a 不得被领");
});

test("(c) slot worker：drained 同样跳过；全被控时返回 null（本拍不领）", () => {
  const entries = [
    { changeId: "ch-a", mode: "pool" },
    { changeId: "ch-b", mode: "rework" },
  ];
  const control = poolControlFromRows(["ch-a|1"], ["ch-b|2"]);
  assert.equal(pickClaimable(entries, { poolControl: control }), null);
});

test("(c) slot worker 负例：无控制状态时与 claimableEntry 逐值相同（含 isClaimed/isInFlight）", () => {
  const entries = [
    { changeId: "ch-a", mode: "pool" },
    { changeId: "ch-b", mode: "rework" },
    { changeId: "ch-c", mode: "pool" },
  ];
  const opts = { isClaimed: (k) => k === "pool|ch-a", isInFlight: (c) => c === "ch-b" };
  const base = claimableEntry(entries, opts);
  assert.equal(base.changeId, "ch-c");
  assert.equal(pickClaimable(entries, { ...opts, poolControl: null }).changeId, "ch-c");
  assert.equal(pickClaimable(entries, { ...opts, poolControl: poolControlFromRows([], []) }).changeId, "ch-c");
  // claim 状态仍然生效：paused 掉 ch-c 后不该越权领 ch-a/ch-b，而是没得领
  assert.equal(pickClaimable(entries, { ...opts, poolControl: poolControlFromRows(["ch-c"], []) }), null);
});

// ── (e) 真跑路径：drive --dry-run --json 真读库表 ───────────────────────────
function driveFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-pool-control-reader-"));
  const work = path.join(root, "repo");
  const changes = path.join(work, "openspec", "changes");
  for (const id of ["paused-demo", "drained-demo", "stock-demo"]) {
    fs.mkdirSync(path.join(changes, id), { recursive: true });
    fs.writeFileSync(path.join(changes, id, "tasks.md"), "# Tasks\n\n- [ ] 1.1 fixture\n");
  }
  const db = path.join(root, "tide.db");
  const q = (s) => execFileSync("sqlite3", [db, s], { encoding: "utf8" });
  q(`CREATE TABLE task_ledger (
      task_id TEXT PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT, change_id TEXT,
      repo TEXT NOT NULL, base_sha TEXT NOT NULL, branch TEXT NOT NULL,
      file_whitelist TEXT NOT NULL DEFAULT '[]', acceptance TEXT NOT NULL DEFAULT '[]',
      deliverable TEXT NOT NULL DEFAULT 'required', kind TEXT NOT NULL DEFAULT 'implement',
      needs TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'queued',
      attempt INTEGER NOT NULL DEFAULT 0, priority INTEGER NOT NULL DEFAULT 0,
      evidence_ref TEXT, lease_owner TEXT, lease_expires_at INTEGER, heartbeat_at INTEGER,
      assign_to TEXT, created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)`);
  q(`CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL,
      attempt INTEGER, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL)`);
  q(`CREATE TABLE session_budget (session_id TEXT PRIMARY KEY, task_id TEXT, parent_id TEXT,
      agent TEXT, opened_at INTEGER NOT NULL, closed_at INTEGER)`);
  q(`CREATE TABLE session_budget_refusals (id INTEGER PRIMARY KEY AUTOINCREMENT)`);
  q(`CREATE TABLE wave_ledger (wave_id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER, closed_at INTEGER, updated_at INTEGER)`);
  q(`CREATE TABLE wave_events (id INTEGER PRIMARY KEY AUTOINCREMENT, wave_id TEXT, kind TEXT, detail TEXT, at INTEGER)`);
  q(`CREATE TABLE wave_reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, wave_id TEXT, task_id TEXT, reviewer TEXT, verdict TEXT, detail TEXT, at INTEGER)`);
  q(`CREATE TABLE pool_paused_changes (change_id TEXT PRIMARY KEY, paused_at INTEGER NOT NULL)`);
  q(`CREATE TABLE pool_drained_changes (change_id TEXT PRIMARY KEY, drained_at INTEGER NOT NULL)`);
  for (const id of ["paused-demo", "drained-demo", "stock-demo"]) {
    q(`INSERT INTO task_ledger (task_id, wave_id, change_id, repo, base_sha, branch, kind, status, updated_at)
       VALUES ('bl-${id}--1.1', 'w-1', '${id}', '/tmp/r', 'deadbeef', 'b', 'implement', 'ready', 0)`);
  }
  q(`INSERT INTO pool_paused_changes (change_id, paused_at) VALUES ('paused-demo', 1730000000000)`);
  q(`INSERT INTO pool_drained_changes (change_id, drained_at) VALUES ('drained-demo', 1730000000000)`);
  return { root, work, db };
}

function runDryRun({ work, db }) {
  const out = execFileSync(
    "node",
    [path.join(REPO, "scripts", "tide-drive.mjs"), "--dry-run", "--json", "--limit", "10"],
    {
      encoding: "utf8",
      env: { ...process.env, TIDE_DRIVE_REPO: work, TIDE_DB: db },
      cwd: REPO,
      timeout: 120_000,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return JSON.parse(out.slice(out.indexOf("{")));
}

test("(e) 真跑 dry-run：库表里的 paused/drained 被读到并进具名 skip；resume 后回到 planned", () => {
  const fx = driveFixture();
  try {
    const json = runDryRun(fx);
    assert.ok(Array.isArray(json.planned), "dry-run 计划形状不变（planned 是数组）");
    const planned = json.planned.map((p) => p.changeId);
    assert.ok(planned.includes("stock-demo"), "表外的 change 照常进 planned（负例）");
    assert.ok(!planned.includes("paused-demo"), "paused 的 change 不得进 planned");
    assert.ok(!planned.includes("drained-demo"), "drained 的 change 不得进 planned");
    const skipOf = (id) => json.skipped.filter((s) => s.changeId === id).map((s) => s.reason);
    assert.deepEqual(skipOf("paused-demo"), ["pool_paused"]);
    assert.deepEqual(skipOf("drained-demo"), ["pool_drained"]);
    assert.deepEqual(skipOf("stock-demo"), []);

    // resume：删 paused 行 → 重新跑 → 回到 planned，且 skip 行消失
    execFileSync("sqlite3", [fx.db, "DELETE FROM pool_paused_changes WHERE change_id='paused-demo'"]);
    const resumed = runDryRun(fx);
    const resumedPlanned = resumed.planned.map((p) => p.changeId);
    assert.ok(resumedPlanned.includes("paused-demo"), "resume 后该 change 按原规则回到 planned");
    assert.ok(!resumedPlanned.includes("drained-demo"), "drain 行还在，仍不得进 planned");
    assert.deepEqual(resumed.skipped.filter((s) => s.changeId === "paused-demo"), []);
  } finally {
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});