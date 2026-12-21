#!/usr/bin/env node
// ── tide-pool-shadow-compare: 影子期双跑对照探针 (tide-task-pool 1.5 / 3.1) ─────
//
// 影子期（design §D5 第一步）：池路径与旧「lane=change」路径并行双跑，只读、只
// 打印「如果按池派会怎样」，对照判据：每槽任务真可派率 = 带上真可派卡的工作单 /
// 启动的单。旧路径为某 change 起一条 lane 而该 lane 内没有可立即工作的卡 = 空转
// （判失败）；池路径下该 change 不占任何槽。
//
// 一个 beat（对照拍）的两侧：
//   legacy = planRound 式「有 live 非 merge 卡就起 lane」——needs 是否满足不在
//            旧路径判（这正是被池消灭的空转源）
//   pool   = projectCardPool（needs-gated）→ buildTasksFromPool → SlotRunner
//            取队首任务填槽
//
// 真可派 = 卡为 live 状态（ready/queued/offered）且其 needs 全部 done。池路径
// 由构造保证每槽 ≥1 张真可派卡；对照价值在 legacy 侧的空转率。
//
// CLI: node scripts/tide-pool-shadow-compare.mjs --hours N [--db PATH] [--self-prove]
// 默认读 TIDE_DB（缺则 ~/.facet/tide.db）的近 N 小时台账切片；缺库才退到内置负例。

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildTasksFromPool, projectCardPool, SlotRunner, TaskQueue } from "../lib/task-pool.mjs";
import { isPgBackend, syncSqlLines } from "../lib/tide-sync-db.js";

// Exported for tests; not a public API.
export { selfProveScenario, needsOf, ledgerRowToCard };

const LIVE_STATES = Object.freeze(["ready", "queued", "offered"]);

/** Norm needs list into string array: real ledger stores JSON, older rows used `|`. */
function needsOf(card) {
  const raw = card?.needs;
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String);
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter(Boolean).map(String);
    } catch { /* not JSON: fall through to legacy pipe form */ }
    return raw.split("|").filter(Boolean);
  }
  return [];
}

/** Map one sqlite3 pipe-delimited ledger row to a pool card. */
function ledgerRowToCard(row) {
  const [taskId, changeId, kind, status, needs, priority, updatedAt] = row.split("|");
  return { taskId, changeId, kind: kind || "implement", status, needs: needsOf({ needs }), priority: Number(priority) || 0, createdAt: Number(updatedAt) || 0 };
}

/** TRUE dispatchable predicate (shared by both paths so the comparison is apples-to-apples). */
function isGenuinelyDispatchable(card, needsStatus = {}) {
  if (!card) return false;
  if (!LIVE_STATES.includes(card.status)) return false;
  return needsOf(card).every((n) => needsStatus?.[n] === "done");
}

/**
 * OLD path emulation: one lane per change with live non-merge cards. Needs
 * satisfaction was NOT checked here — a change whose cards are all needs-gated
 * still got a lane that exited with zero work (the measured spin).
 */
export function legacyLanesForBeat({ changes = [] } = {}) {
  const lanes = [];
  for (const c of changes) {
    if (c.archived) continue;
    const live = (c.cards ?? []).filter((t) =>
      LIVE_STATES.includes(t.status) && !t.taskId?.endsWith("--merge"));
    if (live.length) lanes.push({ changeId: c.changeId, cards: live });
  }
  return lanes;
}

/** Legacy slot metric: lane carries ≥1 genuinely dispatchable card? */
export function laneTrueDispatchable({ lane, needsStatus = {} } = {}) {
  return lane.cards.some((c) => isGenuinelyDispatchable(c, needsStatus));
}

/**
 * POOL path: project card pool (needs-gated) → batch by role → fill slots.
 * Returns started units: [{slotId, taskId, cardIds}].
 */
export async function poolStartedUnits({ cards = [], needsStatus = {}, slots = 3, batchRules = null } = {}) {
  const pool = projectCardPool(cards, { needsStatus });
  const poolIds = new Set(pool.map((c) => c.taskId));
  const tasks = buildTasksFromPool(pool, { batchRules: batchRules ? { ...batchRules } : undefined });
  const queue = new TaskQueue(tasks);
  const runner = new SlotRunner({ slots, queue });
  await runner.fillAllFree();
  const started = [];
  for (const status of runner.getAllSlotsStatus()) {
    if (status.status === "starting" || status.status === "running") {
      started.push({
        slotId: status.slotId,
        taskId: status.taskId,
        cardIds: status.task?.cardIds ?? [],
        dispatchable: (status.task?.cardIds ?? []).some((id) => poolIds.has(id)),
      });
    }
  }
  return started;
}

/**
 * One beat of the shadow dual-run. Metrics: per-path started-unit counts and
 * true-dispatchable rate. Legacy units = lanes; pool units = slot tasks.
 */
export function beatCompare({ lanes = [], poolUnits = [], needsStatus = {} } = {}) {
  const legacy = lanes.map((l) => ({
    changeId: l.changeId,
    unit: "lane",
    dispatchable: laneTrueDispatchable({ lane: l, needsStatus }),
  }));
  const pool = poolUnits.map((u) => ({
    slotId: u.slotId,
    taskId: u.taskId,
    unit: "task",
    dispatchable: u.dispatchable,
  }));
  const rate = (items) => {
    const started = items.length;
    if (!started) return 1; // nothing started = no spin risk, not a miss
    return items.filter((i) => i.dispatchable).length / started;
  };
  return {
    legacy: { started: legacy.length, dispatchable: legacy.filter((i) => i.dispatchable).length, rate: rate(legacy) },
    pool: { started: pool.length, dispatchable: pool.filter((i) => i.dispatchable).length, rate: rate(pool) },
    spinningLanes: legacy.filter((i) => !i.dispatchable).map((i) => i.changeId),
    needsBlockedCount: Array.from(new Set(lanes.flatMap((l) => l.cards.filter((c) => !isGenuinelyDispatchable(c, needsStatus)).map((c) => c.changeId)))),
  };
}

/** Overall rollup across beats: aggregate rates + any spin observed. */
export function rollup(beats = []) {
  const sum = (key) => beats.reduce((acc, b) => acc + (b[key]?.started ?? 0), 0);
  const disp = (key) => beats.reduce((acc, b) => acc + (b[key]?.dispatchable ?? 0), 0);
  const legacyRate = sum("legacy") ? disp("legacy") / sum("legacy") : 1;
  const poolRate = sum("pool") ? disp("pool") / sum("pool") : 1;
  return {
    beats: beats.length,
    legacy: { started: sum("legacy"), dispatchable: disp("legacy"), rate: legacyRate },
    pool: { started: sum("pool"), dispatchable: disp("pool"), rate: poolRate },
    spinningLanesSeen: beats.some((b) => (b.spinningLanes ?? []).length > 0),
  };
}

// ── Built-in self-prove scenario (deterministic; --hours just scales beats) ──
// The spec's negative case: a change whose cards are ALL needs-gated must be
// left alone by the pool while the old path spins a lane on it.

function selfProveScenario() {
  const now = Date.now();
  const cards = [
    // healthy change: two implement cards, needs satisfied
    { taskId: "ch-healthy-1", changeId: "ch-healthy", kind: "implement", status: "done", needs: [], createdAt: now - 60_000, priority: 0 },
    { taskId: "ch-healthy-2.1", changeId: "ch-healthy", kind: "implement", status: "queued", needs: ["ch-healthy-1"], createdAt: now - 50_000, priority: 0 },
    { taskId: "ch-healthy-2.2", changeId: "ch-healthy", kind: "implement", status: "queued", needs: ["ch-healthy-2.1"], createdAt: now - 40_000, priority: 0 },
    // needs-blocked change: ONLY live cards have unsatisfied needs → old path spins, pool silent
    // BOTH cards have needs that aren't done → neither is dispatchable
    { taskId: "ch-spin-1", changeId: "ch-spin", kind: "implement", status: "ready", needs: ["missing-1"], createdAt: now - 30_000, priority: 0 },
    { taskId: "ch-spin-2", changeId: "ch-spin", kind: "review", status: "ready", needs: ["missing-2"], createdAt: now - 20_000, priority: 1 },
    // cross-change review cards → pool batches them into one task
    { taskId: "ch-a--1.1", changeId: "ch-a", kind: "review", status: "ready", needs: [], createdAt: now - 15_000, priority: 0 },
    { taskId: "ch-b--1.1", changeId: "ch-b", kind: "review", status: "ready", needs: [], createdAt: now - 14_000, priority: 0 },
    { taskId: "ch-c--1.1", changeId: "ch-c", kind: "review", status: "ready", needs: [], createdAt: now - 13_000, priority: 0 },
  ];
  // only ch-healthy-{1} is done → 2.1/2.2 needs-unsatisfied; ch-spin both cards needs-unsatisfied
  const needsStatus = { "ch-healthy-1": "done" };
  // Legacy: ch-spin has live cards (implement+review) + ch-healthy live cards → both lanes launch.
  // Pool: ch-healthy 2.1/2.2 dropped (needs), ch-spin both dropped (needs), ch-a/b/c reviews batched.
  const changes = [
    { changeId: "ch-healthy", cards: cards.filter((c) => c.changeId === "ch-healthy") },
    { changeId: "ch-spin", cards: cards.filter((c) => c.changeId === "ch-spin") },
    { changeId: "ch-a", cards: cards.filter((c) => c.changeId === "ch-a") },
    { changeId: "ch-b", cards: cards.filter((c) => c.changeId === "ch-b") },
    { changeId: "ch-c", cards: cards.filter((c) => c.changeId === "ch-c") },
  ];
  return { cards, changes, needsStatus };
}

async function runSelfProve(beats) {
  const s = selfProveScenario();
  const beatSlices = [];
  for (let i = 0; i < beats; i++) beatSlices.push({ ...s, cards: s.cards.map((c) => ({ ...c })) });
  const results = [];
  for (const slice of beatSlices) {
    const lanes = legacyLanesForBeat({ changes: slice.changes });
    const units = await poolStartedUnits({ cards: slice.cards, needsStatus: slice.needsStatus, slots: 6 });
    results.push(beatCompare({ lanes, poolUnits: units, needsStatus: slice.needsStatus }));
  }
  return rollup(results);
}

// ── Real-ledger mode (TIDE_DB given): one shadow beat over the live ledger ──
function sql(db, query) {
  // PG 优先（2026-12-19 直连面迁移）：PgSyncDatabase（行值 "|"-joined，与 sqlite3 CLI 同形）。
  if (isPgBackend()) return syncSqlLines(query).join("\n");
  return execFileSync("sqlite3", ["-cmd", ".timeout 5000", db, query], { encoding: "utf8", maxBuffer: 32 << 20 }).trim();
}

async function runOnLedger(db, hours) {
  const since = Date.now() - Math.max(0, hours) * 3_600_000;
  const window = `updated_at >= ${Math.trunc(since)}`;
  const rows = sql(db, `SELECT task_id, change_id, kind, status, needs, priority, updated_at FROM task_ledger WHERE status IN ('ready','queued','offered','blocked','running','leased') AND ${window}`).split("\n").filter(Boolean);
  const cards = rows.map(ledgerRowToCard);
  const needsStatus = {};
  for (const c of cards) if (c.status === "done") needsStatus[c.taskId] = "done";
  // done rows aren't in the rows set; union them for needs satisfaction
  for (const r of sql(db, `SELECT task_id FROM task_ledger WHERE status='done'`).split("\n").filter(Boolean)) needsStatus[r.split("|")[0]] = "done";
  const liveByChange = new Map();
  for (const c of cards) {
    if (!LIVE_STATES.includes(c.status)) continue;
    if (!liveByChange.has(c.changeId)) liveByChange.set(c.changeId, []);
    liveByChange.get(c.changeId).push(c);
  }
  const changes = [...liveByChange].map(([changeId, cards]) => ({ changeId, cards }));
  const lanes = legacyLanesForBeat({ changes });
  const units = await poolStartedUnits({ cards, needsStatus, slots: Number(process.env.TIDE_SESSION_MAX_LIVE || 18) });
  return beatCompare({ lanes, poolUnits: units, needsStatus });
}

function printHuman(label, summary) {
  const pct = (x) => `${Math.round(x * 100)}%`;
  console.log(`tide pool shadow-compare (${label})`);
  console.log(`  legacy(lane=change): ${summary.legacy.started} lane(s), 真可派率 ${pct(summary.legacy.rate)}, 空转 lane ${summary.legacy.started - summary.legacy.dispatchable}`);
  console.log(`  pool(card→task):     ${summary.pool.started} task(s), 真可派率 ${pct(summary.pool.rate)}`);
  console.log(`  beats: ${summary.beats ?? 1}${summary.beats ? "" : " (real ledger single beat)"}`);
  console.log(`  spinningLanesSeen: ${summary.spinningLanesSeen ?? (summary.spinningLanes?.length ? summary.spinningLanes.join(", ") : "none")}`);
}

async function main() {
  const argv = process.argv.slice(2);
  const has = (n) => argv.includes(`--${n}`);
  const val = (n, d = null) => {
    const i = argv.indexOf(`--${n}`);
    if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
    const kv = argv.find((a) => a.startsWith(`--${n}=`));
    return kv ? kv.slice(n.length + 3) : d;
  };
  const hours = Math.max(0, Number(val("hours", "1")) || 1);
  const beats = Math.max(1, Math.round(hours * 4));
  const db = val("db", process.env.TIDE_DB || join(homedir(), ".facet", "tide.db"));
  // 存在 ≠ 可判：CI runner 上 facet 初始化会留下一个空库文件（existsSync 真、
  // 里面没有 task_ledger），只判存在会炸「no such table」（2026-12-21 shard 5）。
  const ledgerReadable = () => {
    if (isPgBackend()) return true;
    if (!existsSync(db)) return false;
    try { execFileSync("sqlite3", ["-cmd", ".timeout 5000", db, "SELECT 1 FROM task_ledger LIMIT 1"], { stdio: "ignore", timeout: 10_000 }); return true; } catch { return false; }
  };

  let summary;
  if (!has("self-prove") && ledgerReadable()) {
    summary = { ...await runOnLedger(db, hours), beats: 1 };
    printHuman(`real ledger ${db} (last ${hours}h)`, summary);
  } else {
    summary = await runSelfProve(beats);
    printHuman(`self-prove ${hours}h / ${beats} beats`, summary);
  }
  if (summary.pool.rate < 1) {
    console.error(`FAIL: pool path produced a non-dispatchable task/rate ${summary.pool.rate}`);
    return 1;
  }
  return 0;
}

// Exported for tests; CLI only when invoked directly.
const isMain = process.argv[1] && process.argv[1].endsWith("tide-pool-shadow-compare.mjs");
if (isMain) main().then((code) => process.exit(code ?? 0)).catch((e) => { console.error(e); process.exit(1); });