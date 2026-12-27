#!/usr/bin/env node
// ── tide-drive: the DISPATCH PLANE as a tide verb (user 12-12) ──────────────
//
// WHY THIS EXISTS (user ruling, 12-12 16:50):
//   「不应该是靠你的智力水平保证池子有人做，而是要靠机制更好的实施……任务池达到
//   一定的数量，就自动的让某个岗位协调处理，然后那个岗位可以叫停一些任务的计数」
// The coordinator's hand-written /tmp shell loops were the dispatch plane — they
// died with the session and their change list was hand-maintained. This verb is
// that plane promoted into tide itself: ONE round of "read the pool → decide
// what dispatchable → launch lanes under the WIP/budget gate". The launchd job
// `cloud.finddata.tide-dispatch` calls it every few minutes; no session owns it.
//
// WHAT ONE ROUND DOES
//   1. Read the ledger: every change with pending cards (ready/queued/offered).
//   2. Apply the skip rules (identical to the ones the shell loops learned the
//      hard way today):
//        · archived change (openspec/changes/archive/*-<ch>) → skip: the merge
//          already landed; its open cards wait on an external event (ci), and
//          re-dispatching burns slots (12-12: bel burned 4 rounds in 25 min).
//        · merge placeholder ready/offered → that is the STEWARD round's job,
//          never the implementer pool.
//        · the only pending work is a card whose latest task.gate is
//          ci-only-pending → skip: wait for the CI reader's regate.
//   3. Launch `tide-run-backlog` lanes for the rest, respecting:
//        · --limit lanes per round (default: free WIP slots),
//        · the ledger's own budget gate (admitSession refuses; the lane reports),
//        · dual-harness routing: doubao first; when its hourly window fills
//          (perHarnessPerHour in harness.json, minus a 2-slot headroom) the
//          round holds on the next harness the config's priority names until
//          the doubao window rolls (timestamp-bounded count, no live-count
//          oscillation — per-card admit owns concurrency).
//   4. Steward mode (--steward): for changes whose admit passes (可合), run the
//      merge round instead of the implementer lane.
//
// Every launch is a real detached process writing /tmp/drive-<slug>.log; the
// verdicts land in the ledger like any other lane. drive itself is stateless.
//
// USAGE
//   tide drive [--dry-run] [--json] [--limit N] [--steward] [--min-ready N]
//        [--db path] [--repo path]
// Exit: 0 = round completed (launches or none needed); 2 = usage/ledger error.

import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, readdirSync, openSync, readFileSync, writeFileSync, mkdirSync, statSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { tierHarnessForCard } from "./lib/harness-tiering.mjs";
import { batchPlanOf } from "../lib/batch-plan.js";
import { primaryHarness, DEFAULT_LADDER, pickHarnessForWindow } from "../lib/harness-ladder.js";
import { canonicalHarnessName } from "../lib/harness-alias.js";
import { harnessCredsMap } from "../lib/harness-availability.js";
// tide-merge-queue-wiring 1.1: the merge card's done gate. The queue is the only
// writer allowed to close a merge card; the gate lives beside the engine that
// produces the landed event so there is ONE definition of "landed".
import { mergeCardDoneGateOf } from "./tide-merge-queue.mjs";
// tide-worktree-ownership 1.1: every newly created lane worktree goes through the
// managed registry (ownership token + marker under ~/.facet/worktrees by default).
import { defaultWorktreeRoot, ensureManagedWorktree } from "./lib/tide-worktree-registry.mjs";

/** 历史缺省主力（roundHarnessChoice 未显式传 primary 时的回滚面）。 */
export const DOUBAO_LEGACY_PRIMARY = "doubao";
import { roleQualityOf, roleQualityRound, prevAlarmKeysOf } from "../lib/role-quality.mjs";
import { capabilityLoopRound, prevCapabilityLoopKeysOf, readCapabilityLoop } from "../lib/capability-loop.js";
import { runCapabilityLoopTick } from "../lib/capability-loop-tick.js";
import { runAdmRegistryPatrol } from "../lib/adm-registry-smoke.js";
import { runGapScan, shouldEmitSuggestion, buildSuggestionEventInsert, evidenceGapsFromBoards } from "./lib/blueprint-gap-scan.mjs";
import { openFindings, MAX_FINDINGS } from "./lib/findings-loop.mjs";
import { loadTaskPlanFile, planCardSpecs, combinedPlanInfoOf, validateTaskPlan } from "../server/tide-task-plan.js";
// 1.3（tide-change-db-pull-plan）：候选 / phase / 卡面 / pull-plan 从 PG changes
// 行派生（不再只靠 readdir openspec/changes）；mode 由 phase + 卡面派生，不吃
// change-level mode 开关。
import {
  isCandidateChangePhase,
  isTerminalChangePhase,
  planFromChangeRow,
  rowDeclaredTasks,
  writebackChangePhase,
} from "../lib/tide-change-store.js";
import { buildPullPlanFromPg } from "./lib/pull-plan.mjs";
import { directionStoryGate, isBlockingDisposition, storyMapOfBlueprints } from "../lib/direction-evolution.js";
import { loadBlueprints } from "./check-product-blueprint.mjs";
import { MODE_RANK } from "../lib/tide-pool.js";
import { affinityOf } from "../lib/batch-affinity.mjs";
import { planRevives } from "./lib/revive-failed.mjs";
import { compareSchedule, launchOrderOf, validatePlan } from "../lib/schedule-shadow.mjs";
import { planLegacySupersede } from "./tide-inspect.mjs";
import {
  DRIVE_SNAPSHOT_INTERVAL_MS,
  maybeSnapshot,
  openMetricsDb,
  regressionAlarmLine,
  regressionAlarms,
} from "./tide-metrics.mjs";
import { classifyOpenTasks } from "./tide-task-classify.mjs";
import {
  configureWaveLedgerDb, getWaveLedger, listWaves, listTaskLedger,
} from "../lib/wave-ledger.js";
import { isPgBackend, syncSqlLines, syncSqlRows, syncSqlExec } from "../lib/tide-sync-db.js";
import {
  projectCardPool, buildTasksFromPool, getBatchRules,
} from "../lib/task-pool.mjs";
import { buildBoard } from "./tide-blueprint.mjs";
import { readChangeApproval, approvalSkipReason } from "../lib/change-approval.js";
import { harnessHealthOf, preferHarness, busyTimeoutRateFromEnv } from "../lib/harness-health.js";
import { strategyFor, modeOwnedBy, dispatchPlanPath } from "../facet/dispatch-plane.js";
import { satelliteRoots } from "../lib/satellite-roots.js";
import { deliveryLandedOnMain, deliveryShaOfTask } from "./tide-run-backlog.mjs";

const REPO = process.env.TIDE_DRIVE_REPO || process.cwd();
// 代码根（release）与落仓（REPO）分离：外层 wrapper 注入 TIDE_CODE_ROOT，缺省退回旧行为。
const CODE_ROOT = process.env.TIDE_CODE_ROOT || REPO;
const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const val = (n, d = null) => {
  const i = argv.indexOf(`--${n}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  const kv = argv.find((a) => a.startsWith(`--${n}=`));
  return kv ? kv.slice(n.length + 3) : d;
};
const dryRun = has("dry-run");
const asJson = has("json");
const stewardMode = has("steward");
const reworkMode = has("rework");
const firstDispatchMode = has("first-dispatch");
const poolSyncMode = has("pool-sync");
const shadowMode = has("shadow") || (process.env.TIDE_TASK_POOL === "shadow");
const limit = Math.max(0, Number(val("limit", "6")));
// ── Lane-count institution (user 12-12 22:20: 「有设置 lane 数量的制度吗」) ──
// Until now the plane had a CEILING (maxLive) and a per-round cap but no
// TARGET: once the pool drained below capacity nothing aimed it back up until
// the next round noticed. TIDE_LANE_TARGET is that aim point: each round the
// planner may launch up to (target - live) lanes, bounded by --limit and the
// budget gate. Default = maxLive (fill to the ceiling); operators can pin it
// lower (a calm profile) without touching the ceiling.
// 派发策略（facet 内置能力, 2026-12-16）：
//   TIDE_DISPATCH_STRATEGY = push | pull | hybrid | manual
// 缺省 push（= 引入之前的行为）。TIDE_PULL_MODE=1 是它的旧拼写，兼容一代。
const dispatchStrategy = strategyFor(
  process.env.TIDE_DISPATCH_STRATEGY
  || (process.env.TIDE_PULL_MODE === "1" ? "pull" : null),
);
if (dispatchStrategy.unknown) {
  console.error(`tide drive: unknown TIDE_DISPATCH_STRATEGY '${dispatchStrategy.unknown}' — falling back to push`);
}
const laneTarget = (() => {
  const n = Number(val("target", process.env.TIDE_LANE_TARGET || ""));
  return Number.isFinite(n) && n > 0 ? n : null; // null = use free slots
})();

// 进程内 SQLite 连接（2026-12-16 性能修复，用户「facet 和 tide 到世界顶尖」）。
// 原实现每查一次起一个 sqlite3 子进程：实测 9.6ms/次 vs 进程内 0.009ms（1000×）。
// drive 每拍按 change 逐个查（97 个 change × 5-10 次），纯 SQL 开销就 5-6 秒；
// 叠加 git 子进程后整轮被拖到分钟级，槽位空转。连接惰性建立、进程退出时关闭；
// 打不开（库被锁/不存在）时回退到子进程方式，保持既有行为。
let _sqlDb = null;
const _sqlStmts = new Map();
let _sqlBroken = false;
function _db() {
  if (_sqlBroken) return null;
  if (_sqlDb) return _sqlDb;
  try {
    const Database = require("better-sqlite3");
    const d = new Database(DB);
    d.pragma("busy_timeout = 5000");
    d.pragma("journal_mode = WAL");
    _sqlDb = d;
    process.on("exit", () => { try { _sqlDb?.close(); } catch { /* already closed */ } });
    return _sqlDb;
  } catch {
    _sqlBroken = true;
    return null;
  }
}

function sql(query) {
  // PG 优先（2026-12-19 直连面迁移）：PG 是台账后端时这条直连查询也走 PG——
  // 再去读 SQLite 文件只会答出冻结的旧快照。
  if (isPgBackend()) return syncSqlLines(query);
  const d = _db();
  if (d) {
    try {
      // 语句缓存（2026-12-16 实测）：单拍 676 次查询，每次重新 prepare 是主要
      // 开销（prepare 比命中缓存贵 7 倍，且 native 侧要重新编译 SQL）。
      let st = _sqlStmts.get(query);
      if (!st) { st = d.prepare(query); _sqlStmts.set(query, st); }
      const rows = st.all();
      // 与子进程模式同一输出契约：每行是 "|"-joined 的列值字符串。
      return rows.map((r) => Object.values(r).map((v) => (v === null ? "" : String(v))).join("|"));
    } catch {
      // 写语句或 very odd SQL：回落到子进程（保持既有语义，别静默吞错）
    }
  }
  // `.timeout` instead of a PRAGMA statement: sqlite3 echoes the pragma's own
  // result ("5000") as a data line, which poisoned the first row (changeId=5000).
  const out = execFileSync("sqlite3", ["-cmd", ".timeout 5000", DB, query], {
    encoding: "utf8",
    maxBuffer: 32 << 20,
  }).trim();
  return out ? out.split("\n") : [];
}

/** 写语句（单条，或多条 `;` 分隔）：PG 优先；SQLite 走进程内连接，失败回落 CLI。 */
function sqlExec(query) {
  if (isPgBackend()) { syncSqlExec(query); return; }
  const d = _db();
  if (d) {
    try { d.exec(query); return; } catch { /* odd SQL → CLI */ }
  }
  execFileSync("sqlite3", ["-cmd", ".timeout 5000", DB, query], { stdio: "ignore" });
}

function ledgerRow(changeId, statuses = "'ready','queued','offered','running'") {
  // Aggregate the change's cards across ALL waves (cross-wave admit rule).
  const rows = sql(
    `SELECT task_id, status, kind, needs, updated_at FROM task_ledger
      WHERE change_id='${changeId.replace(/'/g, "''")}'
        AND status IN (${statuses})`,
  );
  return rows.map((r) => {
    const [taskId, status, kind, needs, updatedAt] = r.split("|");
    return { taskId, status, kind, needs: needs || "", updatedAt: Number(updatedAt) || 0 };
  });
}

/** Parse ledger `needs` (PG JSON array text, sqlite JSON text, array, or legacy pipe list). */
export function needsOfTask(task) {
  const raw = task?.needs;
  if (Array.isArray(raw)) return raw.map((x) => String(x)).filter(Boolean);
  if (typeof raw !== "string") return [];
  const s = raw.trim();
  if (!s) return [];
  if (s.startsWith("[")) {
    try {
      const arr = JSON.parse(s);
      return Array.isArray(arr) ? arr.map((x) => String(x)).filter(Boolean) : [];
    } catch { /* fall through to legacy pipe split */ }
  }
  return s.split("|").map((x) => x.trim()).filter(Boolean);
}

/** Raw split review/verify ledger ids superseded when a plan uses one combined judge card. */
export function supersededCombinedJudgeIds({ changeId = null, plan = null } = {}) {
  const ids = new Set();
  if (!changeId || !plan || !combinedPlanInfoOf(plan).combined) return ids;
  for (const t of plan.tasks ?? []) {
    if ((t?.kind === "review" || t?.kind === "verify") && t.id !== "review-verify") {
      ids.add(`bl-${changeId}--${t.id}`);
    }
  }
  return ids;
}

/** Blocked prerequisite closure: a task is blocked if it needs any blocked task. */
export function blockedDependencyClosure(cards = [], blockedTaskIds = []) {
  const blocked = new Set(blockedTaskIds ?? []);
  let changed = true;
  while (changed) {
    changed = false;
    for (const t of cards ?? []) {
      if (!t?.taskId || blocked.has(t.taskId)) continue;
      if (needsOfTask(t).some((n) => blocked.has(n))) {
        blocked.add(t.taskId);
        changed = true;
      }
    }
  }
  return blocked;
}

/**
 * Ghost-change guard (tide-ghost-change-dispatch-guard 1.1): a ledger change
 * with no change directory in ANY openspec root (primary repo OR any satellite
 * repo, including each root's archive) must never reach planRound. Returns the
 * named skips for the ghost ids, leaving real changes untouched. Pure: fs and
 * roots are injectable so tests run on an in-memory fixture.
 */
export function ghostChangeSkips(changeIds = [], { repoRoots = [], exists = existsSync, readdir = readdirSync, pgChangeIds = [] } = {}) {
  const directoriesOf = (root) => {
    const found = new Set();
    for (const base of [path.join(root, "openspec", "changes"), path.join(root, "openspec", "changes", "archive")]) {
      let entries;
      try { entries = readdir(base, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries ?? []) {
        if (!entry?.isDirectory?.() || entry.name === "archive") continue;
        found.add(entry.name);
        // Archive dirs are named `<YYYY-MM-DD>-<changeId>`; the bare id must also
        // be known or every archived change reads as a ghost (measured 2026-12-21:
        // ~30 `ghost_change_no_dir` skip lines per drive round, all archived).
        const archived = entry.name.match(/^\d{4}-\d{2}-\d{2}-(.+)$/);
        if (archived) found.add(archived[1]);
      }
    }
    return found;
  };
  const known = new Set();
  // 1.3：PG changes 行是单一真源——仅 PG 立案（盘上还没有 openspec 目录）的行
  // 不是 ghost，旧文件缺失不再等于 change 不存在。
  for (const id of pgChangeIds ?? []) if (id) known.add(String(id));
  for (const root of repoRoots) for (const id of directoriesOf(root)) known.add(id);
  return [...new Set(changeIds)]
    .filter((id) => id && !known.has(id))
    .map((changeId) => ({ changeId, reason: "ghost_change_no_dir" }));
}

// ── 1.3 PG 派生发现面（真实调度入口的纯函数 / 薄封装）────────────────────────
// 仅 PG 行（无 openspec 目录、零台账行）的 first_dispatch 点火候选：phase 非终态、
// 非 draft、台账没登记过、盘上没归档、行里声明了任务。
export function pgIgniteChangeIds({ pgRows = [], ledgerRegistered = new Set(), archivedIds = new Set() } = {}) {
  const registered = ledgerRegistered instanceof Set ? ledgerRegistered : new Set(ledgerRegistered ?? []);
  const archived = archivedIds instanceof Set ? archivedIds : new Set(archivedIds ?? []);
  const ids = new Set();
  for (const row of Array.isArray(pgRows) ? pgRows : []) {
    const id = String(row?.change_id ?? row?.changeId ?? "").trim();
    if (!id) continue;
    if (!isCandidateChangePhase(row.phase) || row.phase === "draft" || isTerminalChangePhase(row.phase)) continue;
    if (registered.has(id) || archived.has(id)) continue;
    if (rowDeclaredTasks(row).length === 0) continue;
    ids.add(id);
  }
  return [...ids].sort();
}

/** 候选 change 清单（PG 行派生，phase 非 archived/cancelled；盘上已归档剔除）。 */
export function candidateChangeIdsForPg({ pgRows = [], archivedIds = new Set() } = {}) {
  const archived = archivedIds instanceof Set ? archivedIds : new Set(archivedIds ?? []);
  return [...new Set((Array.isArray(pgRows) ? pgRows : [])
    .filter((r) => r?.change_id && isCandidateChangePhase(r.phase))
    .map((r) => String(r.change_id))
    .filter((id) => !archived.has(id)))].sort();
}

/** 调度读面：PG changes 行里的候选（真实入口，供 drive / 测试使用）。 */
export async function loadCandidateChangeRows({ db } = {}) {
  const { listCandidateChanges } = await import("../lib/tide-change-store.js");
  return listCandidateChanges({ db });
}

/** 状态推进写回入口（landed / archived → changes.phase / landed_sha）。 */
export async function writebackChangeOutcome(changeId, phase, { db, landedSha, now } = {}) {
  return writebackChangePhase(changeId, phase, { db, landedSha, now });
}

/** 纯函数：PG 行里 phase 还不是 archived、但盘上已归档的 change。 */
export function archivedPhaseWritebacksOf(pgRows = [], { isArchived = () => false } = {}) {
  return (Array.isArray(pgRows) ? pgRows : [])
    .filter((r) => r?.change_id && String(r.phase ?? "") !== "archived")
    .filter((r) => {
      try { return Boolean(isArchived(String(r.change_id))); } catch { return false; }
    })
    .map((r) => ({ changeId: String(r.change_id), phase: "archived" }));
}

/** 归档推进写回：盘上已归档而 PG 行还没 archived 的，逐条写回（幂等、best-effort）。 */
export async function syncArchivedPhasesToPg({ pgRows = [], isArchived = null, db, now } = {}) {
  const probe = typeof isArchived === "function" ? isArchived : (id) => archivedOf(id);
  const targets = archivedPhaseWritebacksOf(pgRows, { isArchived: probe });
  const written = [];
  for (const t of targets) {
    try {
      const row = await writebackChangeOutcome(t.changeId, "archived", { db, now });
      written.push(row);
    } catch { /* best-effort：回写失败不阻断本拍 */ }
  }
  return written;
}

/**
 * 真实 planner 入口：PG changes 行 + 卡面 → 本拍 launch / skip。
 * 没有 change-level mode 参数：每条 mode 由该 change 的 PG phase + 卡面状态派生。
 */
export function planRoundFromPg({
  changeRows = [],
  cardsByChange = new Map(),
  repoOf = () => null,
  priorityOf = () => 0,
  admitOkOf = () => false,
  planGapsOf = () => [],
  envGatedOnlyOf = () => false,
  tierOf = () => null,
  now = Date.now(),
} = {}) {
  const { entries, skipped } = buildPullPlanFromPg({
    changes: changeRows,
    cardsByChange,
    repoOf,
    priorityOf,
    admitOkOf,
    planGapsOf,
    envGatedOnlyOf,
    tierOf,
    now,
  });
  return { launch: entries, skip: skipped };
}

function archivedOf(changeId, { repo = REPO } = {}) {
  // An active dir sharing an archived id is ONE of two things, and content
  // identity tells them apart (finddata-39 2026-12-14, resolving the conflict
  // between c2772e3a9's "active wins" rule and the resurrection-artifact
  // incident the first-dispatch test pins):
  //   · a RESURRECTION ARTIFACT — a subagent/checkout re-created the dir with
  //     the same bytes; ignite it and the archived change runs twice. Filter.
  //   · a NEW change that happens to share the id — the reader re-filed
  //     fix-ci-ci-<date> for a NEW red with new evidence while the earlier
  //     same-day fix sat in archive; this is real work. Ignite.
  // Same proposal.md content ⇒ residue. Different (or missing on either side)
  // ⇒ a distinct change; fail OPEN so a new repair is never silently starved.
  const activeDir = path.join(repo, "openspec", "changes", changeId);
  const archiveRoot = path.join(repo, "openspec", "changes", "archive");
  if (!existsSync(archiveRoot)) return null;
  let hit = null;
  try {
    hit = readdirSync(archiveRoot).find((d) => d.endsWith(`-${changeId}`)) || null;
  } catch {
    return null;
  }
  if (!hit) return null;
  const activeProposal = path.join(activeDir, "proposal.md");
  if (!existsSync(activeProposal)) return hit; // no active copy at all: plain archived
  try {
    const a = readFileSync(activeProposal, "utf8");
    const b = readFileSync(path.join(archiveRoot, hit, "proposal.md"), "utf8");
    return a === b ? hit : null; // identical bytes = residue; differing = new change
  } catch {
    return null; // unreadable comparison: fail open (ignite), never starve new work
  }
}

// The change's review-gate state, read from the plan dir's `.openspec.yaml`
// (change-proposal-review-gate 1.2). planRound stays pure: the caller resolves
// the file, the planner only consumes the result. A MISSING file is stock
// (approved). An unreadable approval FAILS CLOSED (named skip), never open —
// a garbled gate must not become a launch, and it must not abort the round for
// every other change either.
function changeApprovalOf(changeId, { repo = REPO } = {}) {
  const file = path.join(repo, "openspec", "changes", changeId, ".openspec.yaml");
  if (!existsSync(file)) return { status: "approved" };
  try {
    return readChangeApproval(readFileSync(file, "utf8"));
  } catch (e) {
    // Keep the named code (status_invalid vs unreadable) — the skip line is the
    // operator's only hint about what to fix.
    return { status: "unreadable", code: e?.code ?? null, error: e?.message ?? String(e) };
  }
}

// Plans the lane would refuse at card-build time (empty acceptance, empty
// trial) must be a NAMED SKIP here, not a launch that dies after createWave.
// Measured 2026-12-13 20:00: tide-blueprint-change-impact had one implement
// card and no judge rows; the docs-only auto-combine synthesized a judge card
// with acceptance [], buildTideTaskCard threw, and the pump relaunched it every
// tick — 1,643 crash attempts in a day (the root cause is fixed in
// tide-task-plan.js; this preflight is the second line, so ANY future
// build-time refusal costs one skip line instead of a crash loop).
export function planBuildableOf(changeId, { repo = REPO, allowArchived = false, pgRow = null } = {}) {
  let changeDir = path.join(repo, "openspec", "changes", changeId);
  // 1.3：PG changes 行直接作为计划源——仅 PG 立案 / 旧文件缺失 / 只剩 notes
  // 残骸的行不必等「先渲染落盘」就能被 buildable 判据看见。
  const pgBuildable = () => {
    if (!pgRow) return null;
    if (isTerminalChangePhase(pgRow.phase) && !(allowArchived && pgRow.phase === "archived")) {
      return { ok: false, reason: `change phase ${pgRow.phase} (not dispatchable): ${changeId}` };
    }
    if (!isCandidateChangePhase(pgRow.phase) || pgRow.phase === "draft") {
      return { ok: false, reason: `change phase ${pgRow.phase} (not dispatchable): ${changeId}` };
    }
    const plan = planFromChangeRow(pgRow, { changeId });
    if (!plan) return { ok: false, reason: `pg change row declares no tasks: ${changeId}` };
    try {
      const checked = validateTaskPlan(plan, { changeId });
      if (!checked.ok) {
        const why = (checked.errors ?? []).map((e) => `${e.code}@${e.taskId ?? "plan"}:${e.field}`).join(",");
        return { ok: false, reason: `pg plan refused: ${why || "invalid"}`.slice(0, 180) };
      }
      const specs = planCardSpecs({ plan: checked, changeId, taskIdPrefix: "bl" });
      const bad = specs.find((s) => !Array.isArray(s.acceptance) || s.acceptance.length === 0);
      if (bad) return { ok: false, reason: `plan card ${bad.id} has empty acceptance (build would throw)` };
      return { ok: true, source: "pg" };
    } catch (e) {
      return { ok: false, reason: `pg plan refused: ${String(e?.message ?? e).slice(0, 160)}` };
    }
  };
  // 已归档 change（2026-12-23 实测）：steward 回合对 archive 里的 change 仍要能
  // buildable（plan 从 archive/*-<id>/tasks.yaml 读回来，见 run-backlog 的
  // resolvePlanPathFor）。其他轮 allowArchived=false，archived 的照旧 heldBack。
  const hasPlanFile = (dir) => existsSync(path.join(dir, "tasks.yaml")) || existsSync(path.join(dir, "tasks.md"));
  // 两个形态都要回退：changes/<id>/ 不存在；或只剩 ghost notes/（无 tasks.yaml/tasks.md）。
  if (allowArchived && !hasPlanFile(changeDir)) {
    const archiveRoot = path.join(repo, "openspec", "changes", "archive");
    try {
      const hit = readdirSync(archiveRoot).find((d) => d === changeId || d.endsWith(`-${changeId}`)) || null;
      if (hit) changeDir = path.join(archiveRoot, hit);
    } catch { /* unreadable archive = unbuildable as before */ }
  }
  // 2026-12-20: test fixtures (and orphaned ledger rows) used to pass because a
  // missing tasks.yaml returned ok:true; the pump then dispatched phantom
  // changes created by tests against production PG. A change is only buildable
  // when its openspec directory actually exists in the owning repo.
  if (!existsSync(changeDir)) {
    const fromPg = pgBuildable();
    if (fromPg) return fromPg;
    return { ok: false, reason: `change dir missing from repo: openspec/changes/${changeId}` };
  }
  const planPath = path.join(changeDir, "tasks.yaml");
  if (!existsSync(planPath)) {
    // 2026-12-23 巡检：notes-only 残留目录（例如归档/同步后只剩 notes/ 的
    // tide-archive-sweep-durable-push）不是可派发 change。旧 guard 只查目录
    // 存在，drive 每拍把它放进 plan，worker 进干净 worktree 找不到 change dir，
    // 2-12s 快速退出并触发 10min 冷却。legacy change 必须真有 tasks.md。
    if (!existsSync(path.join(changeDir, "tasks.md"))) {
      const fromPg = pgBuildable();
      if (fromPg) return fromPg;
      return { ok: false, reason: `change dir has neither tasks.yaml nor tasks.md: openspec/changes/${changeId}` };
    }
    return { ok: true };
  }
  try {
    const plan = loadTaskPlanFile(planPath, { changeId });
    const specs = planCardSpecs({ plan, changeId, taskIdPrefix: "bl" });
    const bad = specs.find((s) => !Array.isArray(s.acceptance) || s.acceptance.length === 0);
    if (bad) return { ok: false, reason: `plan card ${bad.id} has empty acceptance (build would throw)` };
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: `plan refused: ${String(e?.message ?? e).slice(0, 160)}` };
  }
}

// ── Satellite repo inventory (openspec: satellite-repo-dispatch, task 1.2) ──
// Engine repos (fd-memory / fd-knowledge …) carry their own openspec root, so
// their changes were invisible to the pump. `satelliteRoots` (lib/satellite-
// roots.js, task 1.1) resolves the whitelist + maintenance-roots satellites;
// this function scans each root with the same change-inventory rules as the
// primary repo and tags every candidate with the repo it lives in.
//
// Same-name conflict: paas-tide always wins. A satellite entry sharing a
// primary change id is NOT returned as a candidate — it lands in `skipped`
// with a named reason instead of disappearing silently.
export const SATELLITE_DUPLICATE_PREFIX = "duplicate-of-";

/**
 * Pure satellite inventory. `roots` = resolved satellite list
 * ([{name, path}]); `primaryChangeIds` = active change ids in paas-tide.
 * fs/classifier are injected so tests run on an in-memory fixture.
 *
 * @returns {{ changes: Array<{changeId:string, repo:string, repoName:string, source:"satellite", hasPlan:boolean}>,
 *            skipped: Array<{changeId:string|null, repo:string|null, repoName?:string, reason:string}> }}
 */
export function satelliteChangeInventory({
  roots = [],
  primaryChangeIds = [],
  fs: fsLike = {},
  classify = classifyOpenTasks,
} = {}) {
  const exists = typeof fsLike?.existsSync === "function" ? fsLike.existsSync : existsSync;
  const readdir = typeof fsLike?.readdirSync === "function" ? fsLike.readdirSync : readdirSync;
  const readFile = typeof fsLike?.readFileSync === "function" ? fsLike.readFileSync : readFileSync;
  const ownerOf = new Map();
  for (const id of primaryChangeIds ?? []) ownerOf.set(id, "paas-tide");
  const changes = [];
  const skipped = [];

  for (const root of roots ?? []) {
    const repoPath = root?.path;
    if (!repoPath) continue;
    const repoName = root?.name ?? path.basename(repoPath);
    const dir = path.join(repoPath, "openspec", "changes");
    if (!exists(dir)) {
      skipped.push({
        changeId: null,
        repo: repoPath,
        repoName,
        reason: "satellite root has no openspec/changes directory",
      });
      continue;
    }
    let entries;
    try {
      entries = readdir(dir, { withFileTypes: true });
    } catch (e) {
      skipped.push({
        changeId: null,
        repo: repoPath,
        repoName,
        reason: `satellite root unreadable: ${String(e?.message ?? e).slice(0, 120)}`,
      });
      continue;
    }
    for (const d of entries) {
      if (!d?.isDirectory?.() || d.name === "archive") continue;
      const changeDir = path.join(dir, d.name);
      const hasPlan = exists(path.join(changeDir, "tasks.yaml"));
      const hasLegacy = !hasPlan && exists(path.join(changeDir, "tasks.md"));
      if (!hasPlan && !hasLegacy) continue;
      if (hasLegacy) {
        let runnable = false;
        try {
          const md = readFile(path.join(changeDir, "tasks.md"), "utf8");
          const cls = classify(String(md ?? ""));
          runnable = (cls?.codeable?.length ?? 0) + (cls?.unclassified?.length ?? 0) > 0;
        } catch { runnable = false; }
        if (!runnable) {
          skipped.push({
            changeId: d.name,
            repo: repoPath,
            repoName,
            reason: "legacy change with only env-gated open tasks (真机/集群/线上判据 — 不归卫星仓 inventory)",
          });
          continue;
        }
      }
      const owner = ownerOf.get(d.name);
      if (owner) {
        skipped.push({
          changeId: d.name,
          repo: repoPath,
          repoName,
          reason: `${SATELLITE_DUPLICATE_PREFIX}${owner}: change id already claimed (${owner} wins)`,
        });
        continue;
      }
      ownerOf.set(d.name, repoName);
      changes.push({ changeId: d.name, repo: repoPath, repoName, source: "satellite", hasPlan });
    }
  }
  return { changes, skipped };
}

// Production wrapper: resolve satellites for this drive round. workspaceRoot is
// the paas-tide repo's parent (~/finddata in production; a fixture tmp root in
// tests), so fixture rounds never pull the real machine's satellite repos in.
function resolveSatelliteInventory() {
  const workspaceRoot = path.dirname(path.resolve(REPO));
  const resolved = satelliteRoots({
    workspaceRoot,
    homeDir: os.homedir(),
    rootsPath: process.env.TIDE_MAINTENANCE_ROOTS
      || path.join(workspaceRoot, "fd-infra-deploy", "tools", "maintenance-roots.txt"),
  });
  const primaryDir = path.join(REPO, "openspec", "changes");
  let primaryChangeIds = [];
  if (existsSync(primaryDir)) {
    try {
      primaryChangeIds = readdirSync(primaryDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name !== "archive")
        .map((d) => d.name);
    } catch { /* unreadable primary changes dir: conflict list stays empty */ }
  }
  const inventory = satelliteChangeInventory({ roots: resolved.roots ?? [], primaryChangeIds });
  const rootSkips = (resolved.skipped ?? []).map((s) => ({
    changeId: s.name ? `${s.name}` : "(satellite root)",
    repo: s.path ?? null,
    reason: `satellite-root ${s.reason}${s.source ? ` (${s.source})` : ""}`,
  }));
  return {
    changes: inventory.changes,
    skipped: [...rootSkips, ...inventory.skipped],
    roots: resolved.roots ?? [],
    degraded: Boolean(resolved.degraded),
  };
}

export function cardTierLinesOf(changeId, { repo = REPO } = {}) {
  const planPath = path.join(repo, "openspec", "changes", changeId, "tasks.yaml");
  if (!existsSync(planPath)) return [];
  let specs;
  try {
    specs = planCardSpecs({ plan: loadTaskPlanFile(planPath, { changeId }), changeId, taskIdPrefix: "bl" });
  } catch {
    return []; // planBuildableOf already names the skip; a bad plan adds no log
  }
  return specs.map((s) => {
    const t = tierHarnessForCard({ acceptance: s.acceptance, files: s.files, declared: s.harness });
    return `card=${s.id} acc=${s.acceptance.length} files=${s.files.length} harness=${t.harness}(${t.via})`;
  });
}

function liveCount() {
  const n = sql("SELECT COUNT(*) FROM session_budget WHERE closed_at IS NULL");
  return Number(n[0] ?? 0);
}

/**
 * Round-level harness for lanes whose cards carry no harness of their own (per-
 * card tiering/rolePrefs resolve inside the lane). Pure, so the rule is testable.
 *
 * doubao is the default lane; once its hourly window fills — perHarnessPerHour
 * from harness.json, minus the 2-slot headroom the old 28-of-30 constant
 * encoded — the round switches to the first `priority` harness with visible
 * credentials and window room, and HOLDS there until the doubao window rolls
 * (the count is timestamp-bounded, so rollover un-flips it by itself).
 *
 * No live-count term (2026-12-14 bug): gating on claude's live count flipped
 * the round back to doubao on every tick claude was busy, and the full doubao
 * window refused those lanes — oscillation, not routing. Claude's concurrency
 * is admit's perHarness cap; deciding it here decided nothing.
 */
export function roundHarnessChoice({ priority = [], perHourFor = {}, openedInWindow = {}, creds = {}, primary = null } = {}) {
  // multi-harness（2026-12-19）：主力由调用方从配置阶梯派生并显式传入（harnessForRound）。
  // 未传时按「DOUBAO_LEGACY_PRIMARY」（历史缺省）→ 保持既有单测语义与回滚面。
  if (!primary) primary = DOUBAO_LEGACY_PRIMARY;
  // 规则单一真源在 harness-ladder：pull 槽位与 push 轮级共用，防 nearFull 口径漂移。
  return pickHarnessForWindow({ primary, priority, perHourFor, openedInWindow, creds });
}

async function harnessForRound() {
  // Config plane: the same harness.json (or FACET_HARNESS_CONFIG) the runner
  // and per-card admit read. Absent module = doubao default, no hourly caps.
  let config = null;
  try {
    const { loadHarnessConfig } = await import("../facet/cli/harness-config.mjs");
    config = loadHarnessConfig();
  } catch { /* no config module: caps off */ }
  const openedInWindow = {};
  for (const row of sql(
    `SELECT agent, COUNT(*) FROM session_budget WHERE opened_at > ${Date.now() - 3600000} GROUP BY agent`,
  )) {
    const [rawAgent, n] = row.split("|");
    if (!rawAgent) continue;
    const agent = canonicalHarnessName(rawAgent);
    openedInWindow[agent] = (openedInWindow[agent] || 0) + (Number(n) || 0);
  }

  // Harness health: read recent claimed+settled events to compute timeout/opening
  // rates per harness (doubao/claude). This drives the dispatch bias (preferHarness).
  // TAB separator: JSON escapes raw tabs, so a tab can never appear inside `detail`
  // (the same split discipline roleQualityPatrol uses; `|` CAN appear in JSON).
  let health = {};
  try {
    const parsed = sql(
      `SELECT task_id || char(9) || COALESCE(CAST(attempt AS TEXT),'') || char(9) || kind || char(9) || CAST(at AS TEXT) || char(9) || CAST(detail AS TEXT)
         FROM task_events
        WHERE kind IN ('task.claimed','task.settled','task.retry_capped')
          AND at > ${Date.now() - 30 * 60 * 1000}
        ORDER BY id ASC`,
    ).map((line) => {
      const [taskId, attempt, kind, at, detail] = line.split("\t");
      return { taskId, attempt: attempt === "" ? null : Number(attempt), kind, at: Number(at), detail: JSON.parse(detail) };
    });
    health = harnessHealthOf(parsed, { now: Date.now() });
  } catch { /* best-effort: unreadable trail = empty health = no bias */ }

  // Apply health bias to the priority list: if doubao is busy, prefer claude first
  const rawBasePriority = Array.isArray(config?.priority) ? config.priority : [];
  const basePriority = rawBasePriority.map((h) => canonicalHarnessName(String(h ?? "").trim())).filter(Boolean);
  const biasedPriority = preferHarness(basePriority, health, { busyTimeoutRate: busyTimeoutRateFromEnv() });
  const perHourFor = {};
  for (const [k, v] of Object.entries(config?.limits?.perHarnessPerHour ?? {})) {
    perHourFor[canonicalHarnessName(k)] = v;
  }
  const candidateNames = [...new Set([
    ...biasedPriority,
    ...basePriority,
    ...rawBasePriority,
  ])];
  const creds = harnessCredsMap(candidateNames);

  // multi-harness（2026-12-19）：轮级主力 = 配置阶梯首位（不写死 doubao）。
  // 显式传入后，roundHarnessChoice 不再套历史缺省；无配置 → DEFAULT_LADDER 首位。
  const roundPrimary = primaryHarness({ priority: biasedPriority.length ? biasedPriority : DEFAULT_LADDER.priority }) ?? DOUBAO_LEGACY_PRIMARY;
  return roundHarnessChoice({
    priority: biasedPriority,
    perHourFor,
    openedInWindow,
    creds,
    primary: roundPrimary,
  });
}

// 单拍缓存（2026-12-16）：latestGateOf 在 planRound 里按卡调用（数百次），
// 同一 taskId 常被多个谓词重复问；台账在单拍内不变，进程级 Map 足够。
const _gateCache = new Map();
function latestGateOf(taskId) {
  if (_gateCache.has(taskId)) return _gateCache.get(taskId);
  const v = _latestGateOfUncached(taskId);
  _gateCache.set(taskId, v);
  return v;
}
function _latestGateOfUncached(taskId) {
  // ci-only-pending check: latest task.gate event's missing == ["ci"].
  // A LATER task.requeue invalidates it (2026-12-15: deepen 1.1 was requeued
  // with a fixed acceptance, but this probe kept reading the pre-requeue
  // "missing:[ci]" gate and the pool skipped the card as ci-waiting forever).
  try {
    const newerRequeue = sql(
      `SELECT 1 FROM task_events WHERE task_id='${taskId.replace(/'/g, "''")}'
        AND kind='task.requeue' AND id > COALESCE((SELECT MAX(id) FROM task_events
        WHERE task_id='${taskId.replace(/'/g, "''")}' AND kind='task.gate'), 0) LIMIT 1`,
    );
    if (newerRequeue.length > 0) return null;
    const d = sql(
      `SELECT detail FROM task_events WHERE task_id='${taskId.replace(/'/g, "''")}'
        AND kind='task.gate' ORDER BY id DESC LIMIT 1`,
    );
    if (!d.length) return null;
    const parsed = JSON.parse(d.join("\n"));
    const inner = parsed?.detail && typeof parsed.detail === "object" && parsed.detail.verdict ? parsed.detail : parsed;
    return { verdict: inner?.verdict ?? null, missing: Array.isArray(inner?.missing) ? inner.missing : [] };
  } catch {
    return null;
  }
}

function readableSnapshotSha() {
  // The ci-reader records the last green snapshot; reuse it so the deterministic
  // merge settle judges the same CI face every other settle uses.
  try {
    const raw = readFileSync(path.join(os.homedir(), ".facet", "ci-reader-state.json"), "utf8");
    const state = JSON.parse(raw);
    const last = state?.lastProcessed;
    if (last && last.conclusion === "green-settled" && /^[0-9a-f]{40}$/.test(last.sha ?? "")) return last.sha;
    const processed = Array.isArray(state?.processed) ? state.processed.filter((s) => /^[0-9a-f]{40}$/.test(s)) : [];
    return processed[processed.length - 1] ?? null;
  } catch {
    return null;
  }
}

function latestReviewVerdictOf(changeId) {
  // A review card settles back to `ready` on a ci-only gate while its VERDICT
  // row says block (measured 23:48: add-ops-blueprint 2.1 filed 3 block rows,
  // card ready). That shape used to be invisible to rework (filters on card
  // status=blocked) and to pool (filters on gate verdict=block) — the same
  // judge-spinning family. Read the verdict row itself.
  try {
    const d = sql(
      `SELECT verdict FROM wave_reviews WHERE change_id='${changeId.replace(/'/g, "''")}'
        ORDER BY id DESC LIMIT 1`,
    );
    return d[0] ?? null;
  } catch {
    return null;
  }
}

// ── verdict-idempotency (Memo B3 / 12-13 实测 13× block streak) ─────────────
// A "wait row" is a wave_reviews block whose reasons say the ONLY thing wrong
// is an unjudged ci (tide-regate files gate-unknown as block by design:
// `missing: ci` + `ci: unknown — ...`). These are waits, not verdicts — two
// identical ci-waits on an unchanged tree escalated a healthy card that was
// merely between snapshots (measured 2026-12-14, add-progress-digest--3.1:
// 5-row streak where 2 rows were pure ci-waits). Mirror of the skip family's
// "wait treated as judgement" on the escalation face.
export function isWaitRow(reasons) {
  if (!Array.isArray(reasons) || reasons.length === 0) return false;
  for (const r of reasons) {
    const s = String(r);
    if (/^missing:\s*ci$/.test(s)) continue; // exactly ci, no other gap
    if (/^ci: unknown\b/.test(s)) continue; // ci probe could not judge yet
    return false; // any other line = a real verdict row
  }
  return true;
}

// Tail run of identical non-pass verdicts for one task. `reviews` is the
// id-ascending wave_reviews array [{taskId, verdict, reasons, at}] (at = epoch
// ms or ISO). Wait rows are skipped entirely: they neither extend nor
// interrupt a streak.
export function verdictStreak({ reviews = [], taskId } = {}) {
  const empty = { verdict: null, streak: 0, firstAt: null, lastAt: null };
  if (!taskId) return empty;
  const mine = reviews.filter((r) => r.taskId === taskId && !isWaitRow(r.reasons));
  if (!mine.length) return empty;
  const last = mine[mine.length - 1];
  if (last.verdict === "pass" || last.verdict == null) return empty;
  const verdict = last.verdict;
  let start = mine.length - 1;
  while (start > 0 && mine[start - 1].verdict === verdict) start--;
  return { verdict, streak: mine.length - start, firstAt: mine[start].at, lastAt: last.at };
}

// Idempotency decision (pure): latest task.escalated detail (JSON string or
// object) → whether a new event should be written. Same reason with streak >=
// current suppresses; growth or a different reason writes.
export function shouldWriteEscalation({ latest, streak, reason = "verdict-idempotent" }) {
  if (!latest) return true;
  try {
    const parsed = typeof latest === "string" ? JSON.parse(latest) : latest;
    const detail = parsed?.detail && typeof parsed.detail === "object" ? parsed.detail : parsed;
    return !(detail?.reason === reason && Number(detail?.streak ?? 0) >= streak);
  } catch {
    return true;
  }
}

function reviewsOf(changeId) {
  try {
    // TAB separator: reasons are JSON (raw tabs always escaped, so a tab can
    // never appear inside a field). NOT char(31): the sqlite3 CLI renders
    // control chars as caret notation ("^_"), so that split never matched.
    return sql(
      `SELECT COALESCE(task_id,'') || char(9) || verdict || char(9) || COALESCE(at,0) || char(9) || CAST(COALESCE(reasons,'[]') AS TEXT) FROM wave_reviews WHERE change_id='${changeId.replace(/'/g, "''")}' ORDER BY id ASC`,
    ).map((row) => {
      const [taskId, verdict, at, reasons] = row.split("\t");
      let parsed = [];
      try { parsed = JSON.parse(reasons ?? "[]"); } catch { /* legacy row */ }
      return { taskId, verdict, at: Number(at) || at, reasons: parsed };
    });
  } catch {
    return [];
  }
}

function treeChangedSince(changeId, firstAt, { repo = REPO } = {}) {
  // Caller-side git probe (planRound stays pure). Fail-open: no history / bad
  // timestamp → false → no escalation, existing behaviour preserved.
  try {
    const out = execFileSync("git", ["-C", repo, "log", "-1", "--format=%ct", "--", `openspec/changes/${changeId}/`], { encoding: "utf8" }).trim();
    if (!out) return false;
    const ts = Number(out) * 1000;
    const firstMs = typeof firstAt === "number" ? firstAt : Date.parse(firstAt);
    return Number.isFinite(ts) && Number.isFinite(firstMs) && ts > firstMs;
  } catch {
    return false;
  }
}

function writeEscalation({ taskId, verdict, streak, reason = "verdict-idempotent" }) {
  if (dryRun) return false;
  const escaped = taskId.replace(/'/g, "''");
  const latest = sql(
    `SELECT detail FROM task_events WHERE task_id='${escaped}' AND kind='task.escalated' ORDER BY id DESC LIMIT 1`,
  );
  if (!shouldWriteEscalation({ latest: latest[0] ?? null, streak, reason })) return false;
  const payload = JSON.stringify({ reason, taskId, verdict, streak });
  try {
    sqlExec(`INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${escaped}','task.escalated','${payload.replace(/'/g, "''")}',${Date.now()});`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Cross-change dispatch ordering — pure, so the priority rule is testable.
 * 用户 2026-12-13:「任务池没有加急的概念吗？就是加急的优先安排实施？」
 * The ledger has a `priority` column (DEFAULT 0) that NOTHING read: every card
 * was 0 and the sort ignored it. Now: operator band first (explicit priority
 * >= OPERATOR_PRIORITY_FLOOR — the escape hatch, 2026-12-15), then mode (rework
 * unsticks chains > steward frees waves > ignition > pool), then the change's
 * MAX card priority (a change is as urgent as its most urgent card), then
 * pending count, then id.
 */
// Lossless slug: truncating to 14 chars collapsed fix-ci-ci-20261213 and
// fix-ci-ci-20261214 onto the SAME worktree+branch (`fix-ci-ci-2026`), and two
// lanes then fought over one tree (measured 2026-12-14: mixed logs, one lane's
// uncommitted files surfacing in the other's delivery scan). Date-suffixed
// change families differ only in the tail — the tail is exactly what must
// survive. Kept pure so the collision rule has a test.
export function laneSlug(changeId) {
  return String(changeId ?? "").replace(/^tide-/, "").replace(/[^a-z0-9]/g, "-");
}

/** Which worktree a lane for `changeId` runs in. Pure: `exists` injected. */
export function laneWorktreeFor({ changeId, changeIds = [], exists = () => false, home = os.homedir(), branchPathOf = null, repoBase = null }) {
  // 2026-12-16 (307 次 pid=undefined 的根因): older laneSlug truncation rules left
  // worktrees at names today's naming cannot reconstruct (`paas-tide-drive-facet-
  // own-rep-wt` predates the 14-char rule), yet the BRANCH is still checked out
  // there — 再新建同名分支会失败，spawn 拿到 nonexistent cwd。先查 live git worktree list：
  // `drive/<slug>` IS the lane worktree, whatever it is called.
  if (branchPathOf instanceof Map) {
    const held = branchPathOf.get(`drive/${laneSlug(changeId)}`);
    if (typeof held === "string" && held) {
      return { slug: laneSlug(changeId), wt: held, legacy: true };
    }
  }
  const slug = laneSlug(changeId);
  // Satellite repos (satellite-repo-dispatch 2.1): a change owned by
  // fd-memory/fd-knowledge gets its lane worktree inside ITS repo, named after
  // the repo so two satellites with the same change id cannot collide. Default
  // (null/paas-tide) keeps the historical path byte-identical.
  const repoName = repoBase && path.resolve(repoBase) !== path.resolve(REPO) ? path.basename(repoBase) : "paas-tide";
  const full = path.join(home, "finddata", `${repoName}-drive-${slug}-wt`);
  // In-flight legacy worktrees (14-char slug) may hold uncollected WIP; keep
  // using one when it exists and no OTHER change maps to the same truncated
  // slug (that ambiguity is exactly the collision).
  const legacySlug = slug.slice(0, 14);
  const legacy = path.join(home, "finddata", `${repoName}-drive-${legacySlug}-wt`);
  const legacyAmbiguous = changeIds.some((id) => id !== changeId && laneSlug(id).slice(0, 14) === legacySlug);
  if (!exists(full) && exists(legacy) && !legacyAmbiguous) return { slug: legacySlug, wt: legacy, legacy: true };
  return { slug, wt: full, legacy: false };
}

/** branch → worktree path from `git worktree list`; shared by judge-reachable probe and dispatch. */
function readWorktreeBranchMap(repoPath) {
  const map = new Map();
  try {
    const porcelain = execFileSync("git", ["-C", repoPath, "worktree", "list", "--porcelain"], { encoding: "utf8", timeout: 15_000 });
    let wt = null;
    for (const line of porcelain.split("\n")) {
      if (line.startsWith("worktree ")) wt = line.slice("worktree ".length);
      else if (line.startsWith("branch ") && wt) {
        const br = line.slice("branch ".length).replace(/^refs\/heads\//, "");
        if (br.startsWith("drive/") && !map.has(br)) map.set(br, wt);
      }
    }
  } catch { /* git unreadable: callers fall back to name-derived paths */ }
  return map;
}

// ── Operator priority floor: the cross-mode escape hatch ───────────────────
// 2026-12-15 巡检实测: a change the operator explicitly expedited
// (`tide prioritize --level 200`) sat an hour without a lane while rework +
// steward rotated continuously. rankDispatchable put MODE_RANK first and let
// priority order only WITHIN a mode band — so `tide prioritize`'s NAME ("treat
// this as more urgent") outranked its actual semantics ("earlier inside your
// own band").
//
// MODE_RANK itself is right and stays (a rework that unsticks a chain, or a
// steward that frees a wave, IS more urgent than ordinary pool work — operator
// ruling 12-12 / 12-13). What was missing is the escape hatch: work the
// OPERATOR named by hand must be able to cross the mode layer.
//
// `TIDE_OPERATOR_PRIORITY_FLOOR` must be > 0: every ledger row defaults to
// priority 0, so a floor of 0 would make the WHOLE ledger cross-rank and
// silently delete the mode layer — the exact regression this change refuses to
// ship. Garbage also falls back to the default.
export const DEFAULT_OPERATOR_PRIORITY_FLOOR = 100;
export function operatorPriorityFloor(env = process.env) {
  const raw = Number(env?.TIDE_OPERATOR_PRIORITY_FLOOR);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_OPERATOR_PRIORITY_FLOOR;
}

/**
 * Does this dispatch unit carry an explicit operator priority at/above the
 * floor? RAW priority, never priority+aging: aging accelerates INSIDE a band
 * only — an idle rework card must not outrank fresh delivery across the layer
 * (that would starve new work, the reverse incident).
 */
export function crossesModeLayer(item, floor = operatorPriorityFloor()) {
  return (Number(item?.priority) || 0) >= floor;
}

/**
 * The dry-run launch line. Pure so the `[cross-rank]` marker is judged by a
 * test rather than by eyeballing a log (spec Scenario 高优 pool 卡越过 rework).
 */
export function launchLineOf(p, floor = operatorPriorityFloor()) {
  return `  → ${p.changeId} (${p.mode})${crossesModeLayer(p, floor) ? " [cross-rank]" : ""}`;
}

/**
 * Honest one-line verdict for `tide prioritize` (spec requirement 「tide
 * prioritize 输出跨层语义」). Pure; both texts are pinned by the change's
 * scenarios (200 报跨层 / 50 报同层).
 * The below-floor text must NOT contain the substring 「跨层」 — the 50 scenario
 * asserts its ABSENCE, so 「不跨层」/「才跨层」 phrasing turns the test red (by
 * design: a message that names the other band while claiming the near one is
 * exactly the lying-name defect this change exists to kill).
 */
export function prioritizeNote(level, floor = operatorPriorityFloor()) {
  const n = Number(level);
  if (!Number.isFinite(n)) return null;
  if (n >= floor) return `跨层生效：priority=${n} ≥ ${floor}，排在 rework/steward 之前（不论 mode）`;
  return `同层提前：priority=${n} < ${floor}，只在同 mode 带内提前（rework/steward 仍先）`;
}

export function rankDispatchable(items, { pendingOf = new Map(), lastLaunchedOf = new Map(), now = Date.now(), operatorFloor = operatorPriorityFloor() } = {}) {
  // Starvation guard (2026-12-14, fifth hunger shape): the static sort starved
  // four changes FOREVER — they never appeared in a top-8 slice (low pending
  // counts lose every tie), so `⚡ launched` count for them was literally 0.
  // A change idle for >2h ranks as if it had +1 priority per idle hour (capped
  // at +10: aging must beat ordinary ties, not override explicit priorities
  // above 10). Deterministic: injected `now`.
  const agingOf = (changeId) => {
    const last = Number(lastLaunchedOf.get(changeId)) || 0;
    if (!last) return 10; // never launched = maximally starved
    const idleH = (now - last) / 3_600_000;
    return idleH > 2 ? Math.min(10, Math.floor(idleH - 2)) : 0;
  };
  // After score ties, compare RAW idle time before pending count: with every
  // old change saturating the +10 cap, falling through to pending-count
  // re-created the original starvation (bigger changes always win). Idle
  // hours as the first tiebreak keeps the oldest-waiting change first.
  const idleOf = (changeId) => {
    const last = Number(lastLaunchedOf.get(changeId)) || 0;
    return last ? (now - last) / 3_600_000 : Number.MAX_SAFE_INTEGER;
  };
  // Band 0 = operator-named (crosses the mode layer), band 1 = ordinary. The
  // band is the FIRST key, so an explicit operator priority beats MODE_RANK;
  // below the floor every key is the pre-existing one, value for value.
  const bandOf = (it) => (crossesModeLayer(it, operatorFloor) ? 0 : 1);
  return [...items].sort((a, b) => {
    const bandA = bandOf(a);
    const bandB = bandOf(b);
    if (bandA !== bandB) return bandA - bandB;
    // Inside the operator band the mode layer no longer orders: the operator's
    // explicit priority IS the ranking. Below the floor MODE_RANK is untouched.
    const modeA = bandA === 0 ? 0 : (MODE_RANK[a.mode] ?? 9);
    const modeB = bandB === 0 ? 0 : (MODE_RANK[b.mode] ?? 9);
    return modeA - modeB
      || (Number(b.priority) || 0) + agingOf(b.changeId) - ((Number(a.priority) || 0) + agingOf(a.changeId))
      || idleOf(b.changeId) - idleOf(a.changeId)
      || (pendingOf.get(b.changeId) ?? 0) - (pendingOf.get(a.changeId) ?? 0)
      || a.changeId.localeCompare(b.changeId);
  });
}

/**
 * tide-legacy-card-supersede 1.1: remove superseded legacy whole-change cards
 * from a change's live card set and implement-redo targets. Pure: `c` is
 * mutated in place, `ledgerIds` are ALL task ids of the change in the ledger
 * (so done split rows count as evidence). Returns the superseded records.
 */
export function applyLegacySupersedeFilter(c, ledgerIds = null) {
  const rows = [
    ...(c.cards ?? []).map((t) => ({ taskId: t.taskId, changeId: c.changeId, status: t.status })),
    ...(c.implementIds ?? []).map((taskId) => ({ taskId, changeId: c.changeId, status: "ready" })),
    ...(ledgerIds ?? []).map((taskId) => ({ taskId, changeId: c.changeId })),
  ];
  const superseded = planLegacySupersede({ rows });
  if (superseded.length === 0) return [];
  const ids = new Set(superseded.map((s) => s.taskId));
  c.cards = (c.cards ?? []).filter((t) => !ids.has(t.taskId));
  c.implementIds = (c.implementIds ?? []).filter((taskId) => !ids.has(taskId));
  return superseded;
}

// blocked whose latest gate verdict is unknown with missing == [ci] — waiting
// on an external fact; the rework leg must not force-redo it.
function ciOnlyBlocked(taskId) {
  try {
    const d = sql(
      `SELECT detail FROM task_events WHERE task_id='${String(taskId).replace(/'/g, "''")}'
        AND kind='task.gate' ORDER BY id DESC LIMIT 1`,
    );
    if (!d.length) return false;
    const g = JSON.parse(d[0]);
    const missing = Array.isArray(g?.missing) ? g.missing : [];
    const ci = (Array.isArray(g?.checks) ? g.checks : []).find((c) => c?.id === "ci");
    return missing.length === 1 && missing[0] === "ci" && (ci?.status ?? "unknown") === "unknown";
  } catch { return false; }
}

/**
 * A blocked judgement whose ONLY failing/missing input is `ci` is an external
 * wait, not an implementer defect: force-redoing the implementer re-runs the
 * same code against the same red snapshot, burns slots and inflates
 * `rework_claim_share` (measured 2026-12-25: 47 rework claims / 44% of
 * mode-tagged claims; e.g. bl-tide-acp-rate-limit-backoff--review-verify was
 * blocked on `ci` alone, then force-redid --1.2). CI red/unknown is healed by
 * snapshot publish or the CI fix lane, never by rework.
 */
function infraBlockedOnly(taskId) {
  try {
    const d = sql(
      `SELECT detail FROM task_events WHERE task_id='${String(taskId).replace(/'/g, "''")}'
        AND kind='task.gate' ORDER BY id DESC LIMIT 1`,
    );
    if (!d.length) return false;
    const g = JSON.parse(d[0]);
    const checks = Array.isArray(g?.checks) ? g.checks : [];
    const missing = Array.isArray(g?.missing) ? g.missing : [];
    const failed = checks.filter((c) => c?.status === "fail").map((c) => String(c?.id ?? ""));
    const missingOther = missing.filter((m) => m !== "ci");
    return g?.verdict === "block"
      && missingOther.length === 0
      && failed.every((id) => id === "ci")
      && (failed.includes("ci") || missing.includes("ci"));
  } catch { return false; }
}

/**
 * Rework candidacy — ONE predicate, TWO legs (tide-rework-inline-priority).
 * The dedicated `--rework` round and the main round's inline leg MUST agree on
 * who counts as rework work: a second hand-rolled copy of these filters is how
 * the two rounds would drift apart (one force-redoing what the other skips).
 * Pure: `now` and `ciOnlyOf` are injected (the ci-only probe reads the ledger).
 * Returns { eligible, redo, reason } — reason is the NAMED skip the caller emits.
 */
export function reworkDecisionOf(c, { now = Date.now(), ciOnlyOf = ciOnlyBlocked, infraOnlyOf = infraBlockedOnly } = {}) {
  const isMerge = (t) => t.taskId.endsWith("--merge");
  const isJudgement = (t) => t.kind === "review" || t.kind === "verify";
  // External-wait blocks never justify redoing an implementer (see infraBlockedOnly).
  const nonActionable = (t) => ciOnlyOf(t.taskId) || infraOnlyOf(t.taskId);
  // A blocked REVIEW/VERIFY card is the rework trigger: its verdict is the spec
  // for the next implementer round. The merge placeholder never triggers rework:
  // its block is the admission gate (missing review/verify SEGMENTS), which
  // re-running the implementer cannot create (b7 22:05 — the remaining hole).
  const blockedRows = (c.cards ?? []).filter((t) => t.status === "blocked" && isJudgement(t) && !isMerge(t) && t.gateVerdict !== "env_gated_pending" && !nonActionable(t));
  // main() strips ready/offered judgement rows whose LATEST verdict is block out
  // of c.cards into c.blockedJudgement (see the ci-only filter). They are the
  // same trigger in a different card state — a filed block verdict leaves the
  // judgement card ready (measured 23:48).
  const stripped = (c.blockedJudgement ?? []).filter((t) => isJudgement(t) && !isMerge(t) && !nonActionable(t));
  const blockedJudgement = [...new Map([...blockedRows, ...stripped].map((t) => [t.taskId, t])).values()];
  // Blocked IMPLEMENT cards (b7 19:25 2026-12-13): a second orphan shape — pool
  // skips blocked, and the judgement filters above only cover review/verify, so
  // an implement card blocked on a STALE ci verdict deadlocks its whole change
  // (measured on add-worktree-lifecycle). Rework-able only when the block is old
  // enough to pre-date today's fixes (>45min).
  const staleBlockedImplement = (c.cards ?? []).filter((t) =>
    t.status === "blocked"
    && (t.kind === "implement" || !t.kind)
    && !isMerge(t)
    && t.updatedAt > 0
    // A blocked card whose ONLY missing check is ci is WAITING for an external
    // fact — the rework leg's --force-redo bypasses every skip guard by design,
    // so it must apply the same predicate first (measured 2026-12-14, finddata-39:
    // 36 rework launches force-redoing cards already regressed to ready+ci-only).
    && !ciOnlyOf(t.taskId)
    && !infraOnlyOf(t.taskId)
    && now - t.updatedAt > 45 * 60 * 1000);
  // A filed BLOCK verdict row is a rework signal when judgement work is still
  // pending on it. When every judgement card is DONE, the block was superseded
  // by the final pass — a STALE row (measured 23:54: an 19:26 block force-redid
  // six done cards on two healthy changes).
  // A review card settles done once the reviewer has written its note; the
  // verdict row it filed can still be block. A queued/running judge is active
  // and must be allowed to finish; otherwise the latest block verdict IS the
  // block (ready/offered rows with a block verdict are already stripped into
  // blockedJudgement by main(); done rows mean the review already happened).
  const judgementActive = [...(c.cards ?? []), ...(c.blockedJudgement ?? [])]
    .some((t) => isJudgement(t) && !isMerge(t) && t.gateVerdict !== "env_gated_pending"
      && ["queued", "running"].includes(t.status));
  // If the only blocked judgement card is blocked on an external CI wait, the
  // historical wave_reviews block must not relight the rework leg.
  const infraOnlyJudge = (c.cards ?? []).some((t) => isJudgement(t) && !isMerge(t) && t.gateVerdict === "block" && nonActionable(t));
  const verdictBlocked = blockedJudgement.length === 0 && c.reviewVerdict === "block" && !judgementActive && !infraOnlyJudge;
  if (blockedJudgement.length === 0 && !verdictBlocked && staleBlockedImplement.length === 0) {
    const envGatedBlocked = (c.cards ?? []).some((t) => t.status === "blocked" && isJudgement(t) && !isMerge(t) && t.gateVerdict === "env_gated_pending");
    return { eligible: false, redo: [], reason: envGatedBlocked ? "env-gated pending — use tide env-round" : "no blocked review/verify card in rework round" };
  }
  // Stale-blocked implement cards join the redo set: old rows are reclaimed in
  // place by reclaimDecision ("reclaim" for any non-done status).
  const staleIds = staleBlockedImplement.map((t) => t.taskId);
  const redoTargets = [...(c.implementIds ?? [])];
  // A blocked review after the implement cards were already accepted has no
  // non-done implement row to redo. Without this fallback rework skips forever
  // ("blocked judgement with no redo targets, tree unchanged"), which is the
  // exact deadlock seen on tide-acp-rate-limit-backoff / edge-caddy-boot-order.
  // Only a genuinely blocked/pending judgement (or a latest block verdict with
  // no active judge) earns the done-card redo; a stale ready-row block does not.
  if (redoTargets.length === 0 && (blockedRows.length > 0 || verdictBlocked) && Array.isArray(c.doneImplementIds)) {
    for (const id of c.doneImplementIds) if (!redoTargets.includes(id)) redoTargets.push(id);
  }
  const redo = [...new Set([...redoTargets, ...staleIds])];
  // Empty redo + blocked judgement + unchanged tree: the lane's ONLY work would
  // be judging cards the runner immediately skip_blocked — a spawn-and-exit tick
  // (add-acp-turn-watchdog measured in 19 of 20 rounds 2026-12-14). A tree change
  // reopens it. NOTE: do NOT skip a NON-empty redo just because its targets are
  // blocked — rework dispatches them with --force-redo on purpose (measured:
  // add-collector-repo-gates--1.1 starved 5.7h under an over-broad guard).
  if (redo.length === 0 && (blockedJudgement.length > 0 || verdictBlocked) && c.treeChangedSince === false) {
    return { eligible: false, redo: [], reason: "blocked judgement with no redo targets, tree unchanged (judge would re-block)" };
  }
  if (redo.length === 0 && verdictBlocked) {
    return { eligible: false, redo: [], reason: "blocked review verdict with no implement cards to redo" };
  }
  return { eligible: true, redo, reason: "blocked review/verify judgement" };
}

// ── Pool control reader (openspec: tide-pool-control-has-reader 1.1) ────────
// `tide pool pause|drain` writes pool_paused_changes / pool_drained_changes but
// the dispatch path never read them (control face with no reader —
// closed-loop-must-have-probe-and-reader counter-example: the command lied).
// The caller resolves the DB rows once per round into per-change flags
// (planRound stays pure); planRound skips paused/drained changes BEFORE every
// round (pool/rework/steward/ignition), at the same gate position as the
// approval gate, with a NAMED reason so the skip row says why.
export function poolControlStateFromRows(pausedRows = [], drainedRows = []) {
  // sqlite3 CLI rows are "|"-joined lines ("<change_id>" or "<change_id>|ts").
  const ids = (rows) => new Set((Array.isArray(rows) ? rows : [])
    .map((r) => String(r ?? "").split("|")[0].trim())
    .filter(Boolean));
  return { pausedChanges: ids(pausedRows), drainedChanges: ids(drainedRows) };
}

/** Pure gate: NAMED skip reason for a paused/drained change, else null. */
export function poolControlSkipReason(c) {
  if (!c) return null;
  // drain = removed from the queue (stronger); pause = held. Both block every
  // round; the reason names which table the change is in.
  if (c.poolDrained === true || c.poolControl === "drained") return "pool_drained";
  if (c.poolPaused === true || c.poolControl === "paused") return "pool_paused";
  return null;
}

/** Steward 模式只需要对「有 merge 卡待收口」的 change 跑准入判定。
 *  旧实现给每个台账 change 都 spawn 一次 `tide admit`（200+ 次 × node 启动/查询），
 *  满载机器上单拍 >420s 被 timeout 杀掉，pull-plan 写不出来 → 所有 admit 可合的
 *  change 永远卡在 merge 卡，steward 轮从未真正落地（2026-12-23 实测）。 */
export function stewardAdmitCandidatesOf(changes = []) {
  return (Array.isArray(changes) ? changes : []).filter((c) => {
    if (!c || c.archived || c.poolPaused || c.poolDrained || c.envGatedOnly) return false;
    if (approvalSkipReason(c.approval?.status ?? "approved")) return false;
    const cards = Array.isArray(c.cards) ? c.cards : [];
    return cards.some((t) => typeof t?.taskId === "string" && t.taskId.endsWith("--merge")
      && ["ready", "offered", "blocked", "failed"].includes(t.status));
  });
}

export function planRound({ changes, rework = false, inlineRework = false, firstDispatch = false, steward = false, now = Date.now(), ciOnlyOf = ciOnlyBlocked } = {}) {
  // Pure planner: changes = [{changeId, cards:[{taskId,status,kind}|…], archived, admitOk}]
  // Returns {launch:[…], skip:[{changeId, reason}]}.
  // inlineRework=true: the MAIN round (no --rework) also plans rework candidates
  // into the same launch list, so they enter the single rankDispatchable pass and
  // MODE_RANK.rework = 0 finally bites in a tight round (tide-rework-inline-priority).
  // Default false keeps every pre-existing caller byte-identical; main() opts in.
  // rework=true: a BLOCKED change is work, not a dead end — the review verdict
  // is the spec for the next round, and the implementer lane reclaims the
  // blocked rows in place (reclaimDecision: blocked → reclaim). This is the
  // review→rework loop as a mechanism (user 12-12: 返工也走 tide，不靠会话).
  const launch = [];
  const skip = [];
  for (const c of changes) {
    if (c.archived) { skip.push({ changeId: c.changeId, reason: `archived (${c.archived})` }); continue; }
    // Pool control gate (tide-pool-control-has-reader 1.1): a change paused or
    // drained via `tide pool pause|drain` enters NO round (pool/rework/
    // steward/ignition) — same gate position as the approval gate below, so no
    // mode can route around it. Named reason: pool_paused / pool_drained.
    const poolReason = poolControlSkipReason(c);
    if (poolReason) { skip.push({ changeId: c.changeId, reason: poolReason }); continue; }
    // ENV-GATED-ONLY gate (2026-12-22): every open plan task needs a real
    // cluster/device/CI — no lane can advance it (the worker's only honest
    // answer is BLOCKED). Scheduled rounds name-skip; `tide env-round <taskId>`
    // is the consumer that dispatches only the tails. Measured: 351 rework
    // lanes / 70 waves (68 empty) / ~25 slot-hours burned in 12h on one such
    // change. Placed before every mode so no round can route around it.
    if (c.envGatedOnly) {
      skip.push({ changeId: c.changeId, reason: "all open tasks are environment-gated (real cluster/device/CI) — use `tide env-round` for the tails, scheduled rounds skip" });
      continue;
    }
    // change-proposal-review-gate 1.2 (spec: unapproved changes never dispatch):
    // a proposed / changes_requested change is NOT work — a human has to read
    // the solution (tasks.yaml) first. The reason is NAMED per status, never
    // silent. Absent approval key = approved (stock changes unchanged bytes).
    // Placed before every mode so no round (pool/rework/steward/ignition) can
    // route around it; caller reads the status (planRound stays pure).
    // An UNREADABLE approval fails closed — a garbled gate is not a pass.
    const approvalStatus = c.approval?.status ?? "approved";
    const approvalReason = approvalStatus === "unreadable"
      ? (c.approval?.code ?? "change_approval_unreadable")
      : approvalSkipReason(approvalStatus);
    if (approvalReason) { skip.push({ changeId: c.changeId, reason: approvalReason }); continue; }
    // verdict-idempotency: N=2+ identical non-pass verdict on an unchanged tree
    // with judge work pending → escalate event, NO judge lane, NO implement redo.
    // Requires an audited rework attempt first (b7 20:10): a verdict pair that
    // predates any forced_redo is the ORIGINAL judgement, not a repeated one —
    // escalating on it starves the very rework that would change the verdict.
    if (c.streak && c.streak.count >= 2 && !c.streak.treeChangedSince && c.judgementPending && c.streak.reworkAttempted === true) {
      launch.push({
        changeId: c.changeId,
        ...(c.repo ? { repo: c.repo } : {}),
        mode: "escalate",
        escalate: {
          taskId: c.streak.taskId,
          verdict: c.streak.verdict,
          streak: c.streak.count,
          reason: "verdict-idempotent",
        },
      });
      continue;
    }
    if (firstDispatch) {
      // A change with a plan file but ZERO ledger rows can never be seen by the
      // pool round (it reads the ledger). Without ignition, proposer-filed
      // changes sit unregistered forever (b7 18:12, add-domain-blueprints-lex).
      if (c.neverRegistered && !c.archived) { launch.push({ changeId: c.changeId, ...(c.repo ? { repo: c.repo } : {}), mode: "first_dispatch", priority: c.priority ?? 0 }); continue; }
      skip.push({ changeId: c.changeId, reason: "already has ledger rows (pool/steward rounds own it)" });
      continue;
    }
    if (rework) {
      // A blocked REVIEW/VERIFY card is the rework trigger: its verdict is the
      // spec for the next implementer round. The redo targets are the change's
      // implement cards (done ones included — force-redo is the audited way to
      // re-run them; the implementer's prompt names the review findings file).
      // The predicate is shared with the main round's inline leg (reworkDecisionOf).
      const d = reworkDecisionOf(c, { now, ciOnlyOf });
      if (!d.eligible) { skip.push({ changeId: c.changeId, reason: d.reason }); continue; }
      launch.push({ changeId: c.changeId, ...(c.repo ? { repo: c.repo } : {}), mode: "rework", redo: d.redo, priority: c.priority ?? 0 });
      continue;
    }
    const envPendingJudgeCard = (t) => (t.kind === "review" || t.kind === "verify")
      && !t.taskId.endsWith("--merge") && t.gateVerdict === "env_gated_pending";
    const live = (c.cards ?? []).filter((t) => ["ready", "queued", "offered", "failed"].includes(t.status)
      && !envPendingJudgeCard(t));
    const nonMerge = live.filter((t) => t.kind !== "review" || !t.taskId.endsWith("--merge"));
    const mergeCard = (c.cards ?? []).find((t) => t.taskId.endsWith("--merge"));
    // A merge placeholder left failed/blocked after admission passes (or after
    // a regate) is still due: steward owns closing it. Previously only
    // ready/offered counted, so a failed/blocked merge row held its change
    // forever even when `tide admit` printed 可合.
    const mergeDue = Boolean(mergeCard) && ["ready", "offered", "failed", "blocked"].includes(mergeCard.status);
    // A ready/blocked merge card whose latest gate misses ONLY ci is waiting for
    // an external snapshot, not for a steward turn. Scheduling it re-launches
    // `tide-run-backlog --role steward`, which immediately skips it (ci pending)
    // and exits in ~10s → 10min cooldown loop (measured tide-ghost-change-dispatch-guard
    // at 02:47). Skip it here until CI reader or snapshot moves the gate.
    // EXCEPT when the delivery never reached main (deliveryNotLanded：前滚 main 失败，
    // 如 worktree_add 超时 → 2026-12-23 tide-change-db-first 实历): CI 永远看不到没进
    // main 的交付，gate 只缺 ci 是假等待——继续 skip 会把卡锁死在 ready。交 steward 回合重试前滚。
    const mergeWaitCi = Boolean(mergeCard)
      && (mergeCard.status === "ready" || mergeCard.status === "blocked")
      && typeof ciOnlyOf === "function"
      && ciOnlyOf(mergeCard.taskId)
      && c.deliveryNotLanded !== true;
    if (mergeWaitCi) {
      skip.push({ changeId: c.changeId, reason: "merge card waiting CI (gate missing only ci)" });
      continue;
    }
    // Plan gap beats every other verdict: with a declared-but-rowless card the
    // ledger can never show the change complete and admit can never pass, no
    // matter which round runs. Re-dispatch registers the missing rows (done
    // cards skip) — see planGaps at the inventory site.
    if ((c.planGaps ?? []).length > 0 && !steward) {
      launch.push({ changeId: c.changeId, ...(c.repo ? { repo: c.repo } : {}), mode: "first_dispatch", priority: c.priority ?? 0, planGaps: c.planGaps });
      continue;
    }
    // ORPHAN-ONLY GUARD (2026-12-16, lane 只起 7/24 的诊断): a plan-shaped
    // change whose every live card is an id the CURRENT tasks.yaml no longer
    // declares (old card numbers from a rewritten plan, or placeholder rows of
    // an archived change) cannot be advanced by any lane: the runner only
    // dispatches ids the plan declares, so launching it is spawn-and-exit
    // churn that eats a slice slot every round (measured: 1327 launches).
    // Named skip; `tide inspect` retires those rows (planLegacySupersede
    // extension below). Fail-open: no plan/orphan probe = pre-guard behaviour.
    if (!steward && (c.orphanOnly === true)) {
      skip.push({ changeId: c.changeId, reason: "only orphan rows left (not in current plan) — inspect retires them" });
      continue;
    }
    if (steward) {
      // A steward round ONLY closes merge cards whose admission passes — it is
      // never a pool round (bug 19:17: admitted changes fell through to pool).
      if (c.admitOk && mergeDue) launch.push({ changeId: c.changeId, ...(c.repo ? { repo: c.repo } : {}), mode: "steward", priority: c.priority ?? 0 });
      else skip.push({ changeId: c.changeId, reason: c.admitOk ? "no merge card due" : "admit not passing" });
      continue;
    }
    if (c.admitOk && mergeDue) { launch.push({ changeId: c.changeId, ...(c.repo ? { repo: c.repo } : {}), mode: "steward", priority: c.priority ?? 0 }); continue; }
    // INLINE REWORK (tide-rework-inline-priority; user 12-15 06:15:「修打回的情况，
    // 应该 priority 的优先级更高才对吧」). MODE_RANK says rework is rank 0, but that
    // rank only ever acted inside the dedicated --rework round (3min beat, limit 10)
    // while this round fires every 15s — the repair of a blocked change queued 12×
    // slower than new work, the exact inverse of the rank. So the main round plans
    // rework candidates into the SAME launch list, behind the one rankDispatchable
    // pass below. Predicate is the dedicated leg's own (reworkDecisionOf), plus one
    // inline-only requirement: a redo TARGET. With none, a "rework" launch is just a
    // judge re-run — pool work, owned by the nonMerge===0 branch right below (b7 23:58)
    // and it must keep its pool rank instead of jumping ahead of the queue.
    // Steward merge is checked first on purpose: an admissible change is finished
    // work (23:54: a stale block row force-redid six accepted deliveries).
    if (inlineRework) {
      const d = reworkDecisionOf(c, { now, ciOnlyOf });
      if (d.eligible && d.redo.length > 0) {
        launch.push({ changeId: c.changeId, ...(c.repo ? { repo: c.repo } : {}), mode: "rework", redo: d.redo, priority: c.priority ?? 0, inline: true });
        continue;
      }
    }
    // JUDGE-UNREACHABLE: every blocked judgement card's worktree is gone — no
    // round can re-judge it (worth naming rather than re-launching forever).
    if (c.judgeUnreachable === true && !steward) {
      skip.push({ changeId: c.changeId, reason: "judge unreachable: blocked review/verify with no worktree — needs a human (dispatch_exhausted)" });
      continue;
    }
    if (c.envGatedPendingJudgement === true && nonMerge.length === 0 && (c.blockedJudgement ?? []).length === 0) {
      skip.push({ changeId: c.changeId, reason: "env-gated pending — use tide env-round for the tails" });
      continue;
    }
    if (nonMerge.length === 0) {
      if ((c.blockedJudgement ?? []).length > 0) {
        // The only live work is a blocked judgement. Rework the implementer
        // when there are non-done implement cards to redo; with none (all
        // accepted), the correct response is re-running the JUDGE on the
        // current tree — release it back to the pool, never force-redo done.
        if ((c.implementIds ?? []).length > 0) {
          launch.push({ changeId: c.changeId, ...(c.repo ? { repo: c.repo } : {}), mode: "rework", redo: (c.implementIds ?? []), priority: c.priority ?? 0 });
        } else {
          launch.push({ changeId: c.changeId, ...(c.repo ? { repo: c.repo } : {}), mode: "pool", priority: c.priority ?? 0 });
        }
        continue;
      }
      skip.push({ changeId: c.changeId, reason: "no non-merge work pending (steward/CI owns the rest)" }); continue;
    }
    // tide-blocked-reclaim-guard: every live non-merge card hangs on a BLOCKED
    // prerequisite and the change tree is unchanged — a lane would only reclaim
    // the blocked row and re-produce the same block (measured: one card burned
    // 4 blocked rounds/h). Skip with a named reason; a tree change or an
    // operator --force-redo reopens it. Fail-open: no probe data
    // (treeChangedSince !== false) keeps the pre-guard launch behaviour.
    const blockedIds = new Set(c.blockedTaskIds ?? []);
    const blockedClosure = blockedDependencyClosure(c.cards ?? [], blockedIds);
    if (
      nonMerge.length > 0 && blockedIds.size > 0 && c.treeChangedSince === false
      && nonMerge.every((t) => needsOfTask(t).some((n) => blockedClosure.has(n)))
    ) {
      skip.push({ changeId: c.changeId, reason: "live work all blocked on blocked prerequisites (tree unchanged)" });
      continue;
    }
    launch.push({ changeId: c.changeId, ...(c.repo ? { repo: c.repo } : {}), mode: "pool", priority: c.priority ?? 0 });
  }
  return { launch, skip };
}

/**
 * Round slice — the launcher's own truncation, pure so the "rework first"
 * contract is judged on the slice that ACTUALLY launches (a ranked list that
 * never reached a slot proves nothing). Rescue launches (plan-gap) are exempt
 * from the cap, exactly as the launcher honours them; every ordinary launch
 * beyond the cap becomes a NAMED skip — silent slicing hid starved changes for
 * a day (measured 2026-12-14, four changes with `⚡ launched` = 0).
 */
/**
 * rework 名额上限（2026-12-16, lane 只起 7/24 诊断）：MODE_RANK 让 rework 排最前，
 * 而 sliceRound 按 ranked 顺序切——一个积压的 rework 带就能把整拍名额吃光，
 * 新派 pool 永远排不进（实测：`ranked beyond top 17` 满屏，同时 live 只有 5-8）。
 * 修法：rework 拿不超过 span 的名额（缺省一半，TIDE_REWORK_SLICE_SHARE 可调），
 * 余下名额里其余模式按原顺序补满。rework 自己超过篇幅的部分照旧具名 deferred
 * （不静默丢），下一拍照样轮到它（aging 已保证它排前面）。
 */
export function sliceRound({ ranked, limit, free = limit, reworkShare = Number(process.env.TIDE_REWORK_SLICE_SHARE || 0.5), operatorFloor = operatorPriorityFloor() } = {}) {
  const rescues = ranked.filter((p) => (p.planGaps ?? []).length > 0);
  const rest = ranked.filter((p) => (p.planGaps ?? []).length === 0);
  const span = Math.max(0, Math.min(limit, free));
  const cap = Math.max(0, span - rescues.length);
  // operator band 名额（fix-slice-operator-band 1.1）：rankDispatchable 把操作者
  // 显式 priority 做成第一键（band-0 越过 mode 层），但本函数随后按类别重排
  // （rescues → rework → others）——于是 band 只影响 others 内部先后，排不到
  // rework 前面。实测 2026-12-20：priority=200 的卡 free=33 时仍排第 6（4 个
  // plan-gap rescue + 2 个 rework），操作者写下的优先级一个名额都没抢到。
  // 修法：band-0 项单独占名额，顺序 rescue → band-0 → rework → 其余；band-0
  // 为空时本函数退化成原实现（逐项与改动前一致，见测试负例）。
  const band0 = rest.filter((p) => crossesModeLayer(p, operatorFloor));
  const outside = rest.filter((p) => !crossesModeLayer(p, operatorFloor));
  const reworks = outside.filter((p) => p.mode === "rework");
  const others = outside.filter((p) => p.mode !== "rework");
  const share = Number.isFinite(reworkShare) && reworkShare >= 0 && reworkShare <= 1 ? reworkShare : 0.5;
  let band0Cap = Math.min(band0.length, cap);
  // band-0 吃满 cap 时给 rework 让出 1 个名额（band-0 里若已含 rework，那条本身
  // 就是 rework 名额，不再额外让）——用户裁定两个方向都不许饿死。
  if (band0Cap > 0 && reworks.length > 0 && cap - band0Cap < 1) {
    const coversRework = band0.slice(0, band0Cap).some((p) => p.mode === "rework");
    if (!coversRework) band0Cap = Math.max(0, cap - 1);
  }
  const chosenBand0 = band0.slice(0, band0Cap);
  // 用户 2026-12-15「修打回的 priority 该更高」：rework 先吃到名额上限，只有
  // 超出 cap 的部分才让 pool 进场。`reworkShare` 改为**下限保护**（pool 至少
  // 拿到 (1-share) 的名额）而非 rework 的上限——两个方向都保留：
  //   · rework 多于 cap → pool 至少 floor(cap*(1-share)) 个（原保护意图）
  //   · rework 少于 cap → 全上，余量给 pool（原本就这样）
  // 余下名额（tail）照旧按 reworkShare 下限保护分配到 rework / 其余。band-0
  // 为空时 tail === cap，公式与改动前逐项相同。
  const tail = Math.max(0, cap - chosenBand0.length);
  const poolFloor = Math.max(0, Math.floor(tail * (1 - share)));
  let reworkCap = Math.min(reworks.length, Math.max(0, tail - poolFloor), tail);
  // band-0 非空时 rework 至少保留 1 个（share=0 这类配置下原公式会给 0）。
  if (chosenBand0.length > 0 && reworks.length > 0 && !chosenBand0.some((p) => p.mode === "rework")) {
    reworkCap = Math.max(reworkCap, Math.min(1, reworks.length, tail));
  }
  const chosenRework = reworks.slice(0, reworkCap);
  const chosenOther = others.slice(0, Math.max(0, tail - chosenRework.length));
  const planned = [...rescues, ...chosenBand0, ...chosenRework, ...chosenOther];
  const deferred = [...reworks.slice(chosenRework.length), ...others.slice(chosenOther.length)];
  // Preserve the full launch shape (mode/priority/redo/planGaps). Dropping it
  // here turned deferred rework/steward entries into pool entries and lost the
  // --force-redo targets the slot worker needs, so blocked cards were retried
  // without the redo and skipped unchanged forever.
  const capacityDeferred = [
    // band-0 被名额挤掉的项要具名可见（不静默丢）：操作者点名的工作没拿到槽，
    // 下一拍 aging 仍保证它排前面，但这一轮必须能被人看见原因。
    ...band0.slice(chosenBand0.length).map((p) => ({
      ...p,
      reason: `operator_band_out_of_slots: no free slot this round (operator band ranked beyond top ${cap}; rework keeps ≥1 slot)`,
    })),
    ...deferred.map((p) => ({
      ...p,
      reason: `no free slot this round (ranked beyond top ${cap}; prioritise or wait)`,
    })),
  ];
  return { planned, capacityDeferred };
}

// tide-acp-rate-limit-backoff 1.2: 重启首拍渐入。launcher 在每拍 export
// TIDE_LAUNCH_TICK（0 起），drive 据此限制前几拍的 launch 数，避免 20 条
// lane 同时拉起造成的 429 thundering herd；非 launcher 手跑（无该 env）不变。
export function restartRampCapForTick(rawTick, env = process.env) {
  if (String(env?.TIDE_RESTART_RAMP ?? "") === "0") return null;
  if (rawTick == null || rawTick === "") return null;
  const tick = Number(rawTick);
  if (!Number.isInteger(tick) || tick < 0) return null;
  if (tick === 0) return 4;
  if (tick === 1) return 8;
  if (tick === 2) return 16;
  return null;
}

export function applyRestartRampToPlan({ planned = [], deferred = [], cap = null, tick = null } = {}) {
  if (!Number.isFinite(cap) || cap < 0 || planned.length <= cap) {
    return { planned: [...planned], deferred: [...deferred], rampSkips: [] };
  }
  const keep = planned.slice(0, cap);
  const rampSkips = planned.slice(cap).map((p) => ({
    ...p,
    reason: `restart_ramp: launcher tick ${tick ?? "?"} cap ${cap} (first beats after restart)`,
  }));
  return { planned: keep, deferred: [...deferred, ...rampSkips], rampSkips };
}

// ── Coordinator scheduling (tide-coordinator-scheduling 1.2 接线) ────────────
// 病（proposal）：排期是 rankDispatchable 的纯机械排序，协调岗没有可比较的产物。
// 1.1 已交付纯函数（compareSchedule/validatePlan）；这里只做两件 IO + 一个开关面：
//   · 影子模式（TIDE_SCHEDULE_SHADOW=1）：每拍把机械 ranked 与协调岗计划做
//     compareSchedule，detail 落 schedule.shadow wave_event（含一致率与可回放
//     分歧清单）；同 detail 不重复追加（泵每 15s 一拍）。
//   · 接管（TIDE_SCHEDULE_AUTHORITY=coordinator）：launch 顺序来自计划；其余值
//     （含缺省）一律机械——回滚就是把开关改回 mechanical，零代码差异。
// 计划文件由协调岗回合（--role dispatcher）产出，drive 只读。

/** 影子模式开关：显式开启词才开（缺省/任何关词 = 不读计划、不进新分支）。 */
/**
 * 本拍由 drive 进程（push 侧）直接 spawn 的 entries。
 * 2026-12-20 #41 根因：原实现只做 modeOwnedBy(handles, mode) 正过滤，而
 * pull.handles 含全部 mode，于是 PULL 模式 drive 每拍仍直接 spawn lane，
 * 与 slot-worker 重复派发，并绕过 slot-worker 的 worktree fail-closed 同步
 * （drive 自身只打 NOT fast-forwarded 告警后照跑旧码）——夹具污染复发源。
 * - push: 全由 drive 起；
 * - hybrid: 只起 pull 没接管的 mode（first_dispatch/steward）；
 * - pull/manual: 一个都不起（pull 全交 slot worker；manual 只出计划）。
 */
export function pushPlannedOf(strategy, planned) {
  if (!Array.isArray(planned) || planned.length === 0) return [];
  const name = strategy?.name;
  if (name === "push") return [...planned];
  if (name === "hybrid") return planned.filter((p) => !modeOwnedBy(strategy.handles, p.mode));
  return [];
}

export function scheduleShadowEnabled(env = process.env) {
  const v = String(env?.TIDE_SCHEDULE_SHADOW ?? "").trim().toLowerCase();
  return v === "1" || v === "on" || v === "true" || v === "yes";
}

/** launch 顺序来源：只有精确的 coordinator 值接管；其余一律 mechanical（回滚面）。 */
export function scheduleAuthorityOf(env = process.env) {
  return String(env?.TIDE_SCHEDULE_AUTHORITY ?? "").trim().toLowerCase() === "coordinator" ? "coordinator" : "mechanical";
}

/** 计划文件路径：协调岗回合写它、drive 每拍读它，同一个 env 钉同一个文件。 */
export function schedulePlanPathOf(env = process.env) {
  return env?.TIDE_SCHEDULE_PLAN || path.join(os.homedir(), ".facet", "dispatch", "schedule-plan.json");
}

/** 读计划：不存在 = 安静缺席；存在但坏 JSON = 带原因的缺席（不静默当没有计划）。 */
export function readSchedulePlan(planPath) {
  if (!planPath || !existsSync(planPath)) return { present: false, proposed: null, error: null };
  try {
    return { present: true, proposed: JSON.parse(readFileSync(planPath, "utf8")), error: null };
  } catch (e) {
    return { present: false, proposed: null, error: `unreadable plan ${planPath}: ${e?.message ?? e}` };
  }
}

/** 一拍影子的可回放事实。detail 不嵌时间：同拍重复写靠它去重，时间在 wave_events.at 上。 */
export function scheduleShadowEventOf({ mechanical = [], proposed = null, planPresent = false, now = Date.now() } = {}) {
  const comparison = compareSchedule({ mechanical, proposed });
  const detail = JSON.stringify({
    planPresent: !!planPresent,
    mechanical,
    plan: launchOrderOf(proposed),
    agree: comparison.agree,
    agreementRate: comparison.agreementRate,
    disagree: comparison.disagree,
  });
  return { kind: "schedule.shadow", detail, comparison, at: now };
}

/** INSERT 与 role_quality_alarm 同一原子去重形态：最新同 kind detail 相同则不追加。
 *  PG 侧 detail 是 JSONB：拿结构化等值比较（IS DISTINCT FROM ...::jsonb），
 *  SQLite 侧保持原文 IS NOT 文本比较。 */
export function buildScheduleShadowInsert({ detail, now = Date.now(), pg = false }) {
  const escaped = String(detail).replace(/'/g, "''");
  if (pg) {
    return `INSERT INTO wave_events (wave_id, kind, detail, at) SELECT 'drive','schedule.shadow','${escaped}',${now} `
      + "WHERE (SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='schedule.shadow' ORDER BY id DESC LIMIT 1) "
      + `IS DISTINCT FROM '${escaped}'::jsonb;`;
  }
  return `INSERT INTO wave_events (wave_id, kind, detail, at) SELECT 'drive','schedule.shadow','${escaped}',${now} `
    + "WHERE (SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='schedule.shadow' ORDER BY id DESC LIMIT 1) "
    + `IS NOT '${escaped}';`;
}

/**
 * 接管：计划的 launch 顺序前置，计划外（如本拍新出现的可派项）保持机械序垫后。
 * 计划先过 validatePlan（候选集 = 本拍机械 ranked）：引用非候选 changeId 或携带
 * 立案字段 → 拒绝接管、保留机械序，并给出可见原因。未接管时返回同一个数组
 * （identity），这就是「回滚字节等价」的机械面。
 */
export function applyScheduleAuthority({ ranked = [], plan = null } = {}) {
  if (!plan) return { applied: false, ranked, reason: null };
  const check = validatePlan(plan, { candidateChangeIds: ranked.map((p) => p.changeId) });
  if (!check.ok) return { applied: false, ranked, reason: check.errors.join("; ") };
  const planIndex = new Map(launchOrderOf(plan).map((id, i) => [id, i]));
  const inPlan = ranked.filter((p) => planIndex.has(p.changeId)).sort((a, b) => planIndex.get(a.changeId) - planIndex.get(b.changeId));
  const rest = ranked.filter((p) => !planIndex.has(p.changeId));
  return { applied: true, ranked: [...inPlan, ...rest], reason: null };
}

// ── Batch dispatch (tide-batch-dispatch 1.2 派发接线) ────────────────────────
// 病（proposal）：单 lane 冷启动 10-30s、单卡回合 5-20min，逐卡一 lane 让积压
// 28 倍于执行。batchPlanOf（lib/batch-plan.js）已把「同 kind ∧ 同仓 ∧ 白名单
// 互不冲突 ∧ needs 已满足」聚批与批级 harness 决策做成纯函数；这里的接线层把
// drive 的 planned[]（每 change 一 launch）转成批：每批一次 lane 调用，
// `--changes` 带批内全部 change，批 harness 来自 batchHarnessOf。审计逐卡不变
// （批不是审计单位，见 spec Scenario: batch failure does not chain）。

/** 切批开关：缺省开；TIDE_BATCH_DISPATCH=0|off|false|no → 现状逐卡派发。 */
export function batchDispatchEnabled(env = process.env) {
  return !FEATURE_OFF.test(String(env?.TIDE_BATCH_DISPATCH ?? "").trim());
}

/**
 * 把一轮的 planned[] 转成「逐卡 launch + 批 launch」。
 * - enabled=false（TIDE_BATCH_DISPATCH=0）：launches 原样、batches=[] ——
 *   负例判据锚在逐项 {changeId, mode, priority} 与切批前逐值相等。
 * - enabled=true：pool 模式的 launch 按 change 的 live 卡合成候选，交给
 *   batchPlanOf 聚批；批内 ≥2 个 change 才成批（单张卡留 standalone，
 *   语义同现状——不因批而改变可派性）。只有 kind=implement 的 pool 卡参与
 *   （proposal Out of Scope：review/verify/merge 段不动）；声明 harness
 *   不一致的 change 不批；launch 对象原样复用（mode/priority 不被改写）。
 */
export function planDispatchBatches({ launches = [], cardsByChange = new Map(), enabled = true, maxBatchSize = 5, affinityPolicy, defaultBatchHarness = null } = {}) {
  if (!enabled) return { launches: [...launches], batches: [] };
  // multi-harness（2026-12-19）：批缺省取阶梯主力（调用方注入优先，否则默认阶梯首位）。
  const batchDefault = defaultBatchHarness ?? primaryHarness(DEFAULT_LADDER) ?? "doubao";
  const cap = Number.isFinite(maxBatchSize) && maxBatchSize > 1 ? Math.floor(maxBatchSize) : 5;
  const standalone = [];
  const candidates = [];
  for (const p of launches) {
    // 2026-12-17 用户裁决：「让一个会话同时处理一个问题域的 rework」——rework
    // 也参与聚批（原先 proposal Out of Scope 只批 pool）。rework 的红线是它
    // 自带的 --force-redo 列表，聚批时逐 change 保留（见 redoByChange）。
    if (p.mode !== "pool" && p.mode !== "rework") { standalone.push(p); continue; }
    const cards = (cardsByChange instanceof Map ? cardsByChange.get(p.changeId) : cardsByChange?.[p.changeId]) ?? [];
    if (cards.length === 0) { standalone.push(p); continue; }
    const syn = batchCardFor(p, cards);
    if (!syn) { standalone.push(p); continue; }
    syn.mode = p.mode;
    syn.redo = Array.isArray(p.redo) ? p.redo : [];
    candidates.push(syn);
  }
  const { batches } = batchPlanOf(candidates, {
    maxBatchSize: cap,
    affinityOf: (c) => affinityOf(c.files ?? []),
    // 两轴（2026-12-17 用户）：缺省 domain-first——业务视角优先、系统视角兜底。
    // env TIDE_BATCH_AFFINITY=domain-only|project-only 可切。
    affinityPolicy: affinityPolicy ?? process.env.TIDE_BATCH_AFFINITY ?? "domain-first",
    // 2026-12-19：批缺省 harness 走配置优先序（不再按大卡占比硬切 claude）。
    defaultHarness: batchDefault,
  });
  const out = [];
  for (const b of batches) {
    if (b.cards.length === 1) {
      const original = launches.find((p) => p.changeId === b.cards[0].changeId);
      if (original) standalone.push(original);
      continue;
    }
    const batchChanges = [...new Set(b.cards.map((c) => c.changeId).filter(Boolean))];
    // rework 批：逐 change 的 force-redo 列表（批 lane 的 argv 逐条展开）。
    const redoByChange = b.cards.some((c) => c.mode === "rework")
      ? Object.fromEntries(b.cards.map((c) => [c.changeId, c.redo ?? []]).filter(([, r]) => r.length))
      : null;
    out.push({
      kind: b.kind,
      repo: b.repo,
      harness: b.harness,
      via: b.via,
      mode: b.cards.some((c) => c.mode === "rework") ? "rework" : "pool",
      axis: b.axis ?? "domain",
      changes: batchChanges,
      cards: b.cards,
      ...(redoByChange ? { redoByChange } : {}),
    });
  }
  return { launches: standalone, batches: out };
}

/**
 * change 级别的批候选合成：批候选 = 该 change 的 live **implement** 卡（review/
 * verify/merge 卡不入批——spec「review/verify/merge 段不动」，runner 的段切换
 * deferral 也会把它们留在 queued）。声明 harness 不互相矛盾；白名单取 implement
 * 卡并集、acceptance 取总数（isBigCard 的口径与 harness-tiering 逐字一致）。
 * 返回 null = 该 change 本轮无可批的 implement 卡（留 standalone）。
 * shortcut→已修的坑：上版按「live 卡全同 kind」整段排除 mixed change，而真实台账
 * 里每个在途 change 都是 combined plan（implement+review/verify 同 live）→ 候选
 * 恒空、批在真实数据上永不成立（3.1 verify 实测 0 条批 lane 的根因）。
 */
function batchCardFor(p, cards) {
  const impl = cards.filter((c) => (c.kind || "implement") === "implement");
  if (impl.length === 0) return null;
  const declared = new Set(impl.map((c) => c.harness).filter(Boolean));
  if (declared.size > 1) return null;
  const files = [...new Set(impl.flatMap((c) => c.files ?? []))];
  const acc = impl.reduce((n, c) => n + (Array.isArray(c.acceptance) ? c.acceptance.length : 0), 0);
  return {
    taskId: `bl-${p.changeId}--batch`,
    id: "batch",
    kind: "implement",
    repo: typeof p.repo === "string" && p.repo ? p.repo : "",
    changeId: p.changeId,
    files,
    acceptance: Array(acc).fill("a"),
    needs: [], // pool 已判定可派：needs 已满足，不因批重判
    harness: [...declared][0] ?? null,
  };
}

/** 批的 `--changes` 参数值：批内全部 change 逗号连接（runner 已支持 a,b,c）。 */
export function batchChangesArg(batch) {
  return (batch?.changes ?? []).join(",");
}

/**
 * 批 lane 的 argv（每批恰一次 spawnLane 的唯一构造点）：`--changes` 带全批、
 * `--harness` 取批级决策（b.harness，卡级 declared 已并入），批 harness 缺省
 * 才落轮级。抽成纯函数让「每批一次 lane 调用」在测试里可直接钉住。
 */
export function batchLaneArgs(batch, { harness, wt, slug, fleetTag }) {
  // rework 批：逐 change 展开它的 force-redo 卡（runner 的 --force-redo 可重复）。
  const redoArgs = [];
  for (const ids of Object.values(batch?.redoByChange ?? {})) {
    for (const tid of ids) redoArgs.push("--force-redo", tid);
  }
  // 批级轮数：单 change lane 缺省 10 轮够用；批内 N 个 change 各要自己的
  // 轮次，10 轮会被前几个吃光（2026-12-17 实测批 lane 46 分钟停在 max_rounds）。
  const batchSize = Math.max(1, Array.isArray(batch?.changes) ? batch.changes.length : 1);
  const maxRounds = Math.min(40, 10 * batchSize);
  return [
    "scripts/tide-run-backlog.mjs",
    "--changes", batchChangesArg(batch),
    ...(redoArgs.length ? redoArgs : []),
    "--harness", batch.harness ?? harness,
    "--max-rounds", String(maxRounds),
    "--fleet", `drive-batch-${batch?.mode === "rework" ? "rework-" : ""}${slug}-${fleetTag}`,
    "--repo", wt, "--cwd", wt, "--allow-in-flight",
  ];
}

/**
 * 判活 pgrep 模式：兼容单卡 `tide-run-backlog.mjs --changes ${changeId}`（历史
 * 形态，scripts/test-tide-drive.mjs 的源匹配钉住此字面量）与批 lane
 * `--changes a,b,c` —— change id 必须是 `--changes ` 后的逗号分隔 token，
 * 绝不子串匹配（ab 不误命 abx）。
 */
function laneAlivePattern(changeId) {
  return `tide-run-backlog.mjs --changes ([^ ]*,)?${changeId}(,| |$)`;
}

// ── Runner liveness recheck (2026-12-16: zombie runner held a change in-flight) ─
// A matching runner process is only *alive* if it still has a live turn:
// at least one live child (facet/ACP turn) OR its own CPU time advanced across
// a short sample window. Process exists + no children + flat CPU = zombie.
// Pure decision function so the negative case (live runner never judged
// zombie) is unit-testable without real processes.
const ZOMBIE_CPU_SAMPLE_MS = 2000;

export function isZombieRunner({ pgrepHit = false, liveChildren = 0, cpuAdvanced = false } = {}) {
  if (!pgrepHit) return false;
  return !(Number(liveChildren) > 0) && !cpuAdvanced;
}

/** Parse `ps -o time=` ([[dd-]hh:]mm:ss[.cc]) into seconds; null if unparseable. */
export function parseCpuTime(text) {
  let rest = String(text ?? "").trim();
  if (!rest) return null;
  let days = 0;
  const dash = rest.indexOf("-");
  if (dash > 0) {
    days = Number(rest.slice(0, dash));
    rest = rest.slice(dash + 1);
  }
  const parts = rest.split(":").map((x) => Number(x));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  let sec = 0;
  for (const n of parts) sec = sec * 60 + n;
  return days * 86400 + sec;
}

function liveChildCountOf(pid) {
  try {
    const out = execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\n").map((s) => s.trim()).filter(Boolean).length;
  } catch { return 0; }
}

function cpuSecondsOf(pid) {
  try {
    const out = execFileSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return parseCpuTime(out);
  } catch { return null; }
}

function sampleSleep(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Probe a matched runner pid: children first (cheap), then two CPU samples
 * `sampleMs` apart only when there are no children. Vanished pid → zombie
 * false (nothing to complain about; caller just ignores it).
 */
export function probeRunnerLiveness(pid, {
  sampleMs = ZOMBIE_CPU_SAMPLE_MS,
  liveChildrenOf = liveChildCountOf,
  cpuSecondsOf: cpuOf = cpuSecondsOf,
  sleep = sampleSleep,
} = {}) {
  const liveChildren = liveChildrenOf(pid);
  if (liveChildren > 0) {
    return { pgrepHit: true, liveChildren, cpuAdvanced: false, zombie: false, vanished: false };
  }
  const first = cpuOf(pid);
  if (first == null) return { pgrepHit: false, liveChildren: 0, cpuAdvanced: false, zombie: false, vanished: true };
  sleep(sampleMs);
  const second = cpuOf(pid);
  if (second == null) return { pgrepHit: false, liveChildren: 0, cpuAdvanced: false, zombie: false, vanished: true };
  const cpuAdvanced = second > first;
  const zombie = isZombieRunner({ pgrepHit: true, liveChildren, cpuAdvanced });
  return { pgrepHit: true, liveChildren, cpuAdvanced, zombie, vanished: false };
}

/**
 * Live-runner check for a change: find node tide-run-backlog pids whose argv
 * names this change, then require liveness (child or CPU progress). Zombie
 * pids are warned once and ignored. Exported so a real fake-runner process can
 * prove the wiring (and the warning) end-to-end.
 */
export function runnerAliveForChange(changeId, { warn = console.warn } = {}) {
  let pids = "";
  try {
    pids = execFileSync("pgrep", ["-f", laneAlivePattern(changeId)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch { return false; }
  for (const pid of pids.split("\n").map((s) => s.trim()).filter(Boolean)) {
    try {
      const cmd = execFileSync("ps", ["-o", "command=", "-p", pid], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      if (!/(^|\/)node .*tide-run-backlog\.mjs/.test(cmd.trim())) continue;
      // Existence alone is not liveness (2026-12-16): a runner whose turns
      // all exited stays as a node husk and pinned the change in-flight for
      // 42 min. No live child AND flat CPU across the sample window →
      // zombie: not in-flight, warn, do not kill (ops action).
      const probe = probeRunnerLiveness(pid);
      if (probe.zombie) {
        warn(`tide drive: zombie runner ${pid} for ${changeId} — ignored`);
        continue;
      }
      if (!probe.vanished) return true;
    } catch { /* pid gone */ }
  }
  return false;
}

/**
 * 该 change 本轮可派的 live 卡（ready/queued/offered、非 merge），带计划
 * 元数据（files/acceptance/harness）——聚批条件按卡判。读不到计划 = 空元数据，
 * 白名单视为无声明（batchPlanOf 对空白名单不判冲突）。
 */
function batchableCardsOf(changeId) {
  const live = ledgerRow(changeId).filter(
    (t) => ["ready", "queued", "offered"].includes(t.status)
      && !(t.kind === "review" && t.taskId.endsWith("--merge")),
  );
  let specs = [];
  try {
    const planFile = path.join(REPO, "openspec", "changes", changeId, "tasks.yaml");
    if (existsSync(planFile) && !archivedOf(changeId)) {
      specs = planCardSpecs({ plan: loadTaskPlanFile(planFile, { changeId }), changeId, taskIdPrefix: "bl" });
    }
  } catch { specs = []; }
  const byId = new Map(specs.map((s) => [s.taskId, s]));
  return live.map((t) => {
    const s = byId.get(t.taskId) ?? {};
    return {
      taskId: t.taskId,
      kind: t.kind || "implement",
      files: Array.isArray(s.files) ? s.files : [],
      acceptance: Array.isArray(s.acceptance) ? s.acceptance : [],
      harness: typeof s.harness === "string" && s.harness.trim() ? canonicalHarnessName(s.harness.trim()) : null,
      needs: [],
    };
  });
}

// ── Orphan reclaim (12-12 21:50 用户：槽泄漏没人收 = 满载幻觉) ─────────────
// A runner killed between settle and its exit hooks leaves BOTH a running card
// row and an open session_budget row; maxLive then reports "full" while the
// pool is empty (measured三次 today: 5 zombie sessions held slots for 30min+).
// Every drive round reclaims them: cards `running` whose dispatch session is
// open but OLDER than the turn ceiling AND whose runner process is gone get
// their claim+session closed and return to ready.
function reclaimOrphans({ maxAgeMs = 45 * 60 * 1000 } = {}) {
  const now = Date.now();
  const rows = sql(
    `SELECT task_id, change_id FROM task_ledger WHERE status='running' AND updated_at < ${now - maxAgeMs}`,
  );
  const reclaimed = [];
  for (const row of rows) {
    const [taskId, changeId] = row.split("|");
    // Liveness = a runner process for THIS change (the lane argv carries
    // `--changes <changeId>`; the per-task session id lives only in the budget
    // row, not in any argv — checking argv for it can never match).
    let alive = false;
    try {
      execFileSync("pgrep", ["-f", laneAlivePattern(changeId)], { stdio: "ignore" });
      alive = true;
    } catch { alive = false; }
    if (alive) continue;
    try {
      sqlExec(
        `UPDATE task_claims SET status='closed', closed_at=${now}, close_reason='orphaned_runner' WHERE task_id='${taskId.replace(/'/g, "''")}' AND status='active';` +
        `UPDATE session_budget SET closed_at=${now} WHERE task_id='${taskId.replace(/'/g, "''")}' AND closed_at IS NULL;` +
        `UPDATE task_ledger SET status='ready', lease_owner=NULL, lease_expires_at=NULL, updated_at=${now} WHERE task_id='${taskId.replace(/'/g, "''")}' AND status='running';` +
        `INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${taskId.replace(/'/g, "''")}','task.orphan_reclaimed','{"via":"drive orphan reclaim","maxAgeMs":${maxAgeMs}}',${now});`,
      );
      reclaimed.push(taskId);
    } catch { /* best-effort; the ledger row remains visible */ }
  }
  return reclaimed;
}

// Revive ENVIRONMENT-failed cards in place (b7 2026-12-13): see
// scripts/lib/revive-failed.mjs for the WHY and the narrow signature list.
// Runs BEFORE planning so revived rows enter the same round the pool sees.
function reviveEnvFailed() {
  const rows = sql(
    "SELECT task_id, change_id FROM task_ledger WHERE status='failed' AND change_id IS NOT NULL",
  );
  if (rows.length === 0) return [];
  const cards = rows.map((row) => {
    const [taskId, changeId] = row.split("|");
    // Archived change = a finished fact (b7 20:52 2026-12-13: revive re-ignited
    // tide-dispatcher-inspection hours after its archive — the stale legacy row
    // is history, not owed work). planRevives gets archived:true cards skipped.
    if (changeId && archivedOf(changeId)) return { taskId, changeId, status: "failed", archived: true, lastSettleDetail: null };
    // Merge both evidence shapes (settle error AND the failed transition's
    // reason): the steward probe fails a card AFTER its turn, so its only
    // evidence is the transition detail.
    let lastSettleDetail = null;
    try {
      const settle = sql(
        `SELECT detail FROM task_events WHERE task_id='${taskId.replace(/'/g, "''")}' AND kind='task.settled' ORDER BY at DESC LIMIT 1`,
      )[0];
      const transition = sql(
        `SELECT detail FROM task_events WHERE task_id='${taskId.replace(/'/g, "''")}' AND kind='task.transition' AND json_extract(detail,'$.to')='failed' ORDER BY at DESC LIMIT 1`,
      )[0];
      const settleDetail = settle ? JSON.parse(settle) : {};
      const transitionDetail = transition ? JSON.parse(transition) : {};
      lastSettleDetail = { ...transitionDetail, ...settleDetail, evidenceRef: settleDetail.evidenceRef ?? null, reason: transitionDetail.reason ?? settleDetail.reason ?? null };
    } catch { /* unreadable trail = no evidence = no revive */ }
    return { taskId, changeId, status: "failed", lastSettleDetail };
  });
  const reviveCounts = new Map();
  for (const row of sql(
    "SELECT task_id, COUNT(*) FROM task_events WHERE kind='task.requeue' AND json_extract(detail,'$.reason')='env_failure_revive' GROUP BY task_id",
  )) {
    const [taskId, n] = row.split("|");
    reviveCounts.set(taskId, Number(n) || 0);
  }
  const plan = planRevives(cards, { reviveCounts });
  const revived = [];
  for (const r of plan) {
    try {
      execFileSync("node", [path.join(CODE_ROOT, "scripts", "tide.mjs"), "requeue", r.taskId, "--reason", "env_failure_revive", "--db", DB], { encoding: "utf8", timeout: 30_000, stdio: "ignore" });
      revived.push(r);
    } catch (e) {
      console.error(`tide drive: 复活 ${r.taskId} 失败（${r.signature}）：${String(e?.message ?? e).slice(0, 160)}`);
    }
  }
  return revived;
}

/**
 * 岗位质量巡检一拍（tide-role-quality-loop 1.1）：近 24h 的 claimed+settled →
 * 按 role 读数 → 跌破阈值产具名告警行并落 drive.role_quality_alarm。
 * 纯决策在 lib/role-quality.mjs（roleQualityRound）；这里只做两件 IO。
 * 告警只报告，不改 persona（spec：决策归人或提案岗）。
 */
export function roleQualityPatrol({ query = sql, emit = null, dryRun = false, now = Date.now(), windowMs = 24 * 3600 * 1000 } = {}) {
  const since = now - windowMs;
  const events = [];
  for (const line of query(
    `SELECT task_id || char(9) || COALESCE(CAST(attempt AS TEXT),'') || char(9) || kind || char(9) || CAST(at AS TEXT) || char(9) || CAST(detail AS TEXT)
       FROM task_events WHERE kind IN ('task.claimed','task.settled','task.retry_capped') AND at > ${since}`,
  )) {
    const [taskId, attempt, kind, at, detail] = line.split("\t");
    try {
      events.push({ taskId, attempt: attempt === "" ? null : Number(attempt), kind, at: Number(at), detail: JSON.parse(detail) });
    } catch { /* malformed detail is not a readable event */ }
  }
  const readings = roleQualityOf(events);
  let prev = [];
  const prevRows = query("SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='drive.role_quality_alarm' ORDER BY id DESC LIMIT 1");
  if (prevRows.length) prev = prevAlarmKeysOf(prevRows[0]);
  const round = roleQualityRound({ readings, prevAlarmKeys: prev, dryRun });
  if (round.action === "print-and-emit" && emit) emit(JSON.stringify({ alarms: round.alarms }), now);
  return { ...round, readings };
}

// ── Capability loop patrol (facet-capset-loop-surface) ───────────────────────
// 每拍读近 7 天 work book 的 capabilitySet 快照 ↔ evidence/ledger 归因，以及
// proposeCapabilityRevisions 产出的修订草稿（全部 status=draft）。有草稿才产
// 具名告警行并落 drive.capability_loop_alarm；草稿集合不变则静默（泵 15s 一拍，
// 与 role-quality 同一打印纪律）。只报告——草稿生效归人批准，绝不自动应用。
export const CAPABILITY_LOOP_ALARM_KIND = "drive.capability_loop_alarm";

/** 一拍告警的 detail：只有草稿身份，**不含时间**（时间去重靠 wave_events.at）。 */
export function capabilityLoopAlarmDetailOf(proposals = []) {
  return JSON.stringify({
    proposals: (Array.isArray(proposals) ? proposals : []).map((p) => ({
      id: p?.id ?? null,
      target: p?.target ?? null,
      action: p?.action ?? null,
      capabilityId: p?.capabilityId ?? null,
    })),
  });
}

/** INSERT 与 role_quality_alarm 同一原子去重形态：最新同 kind detail 相同则不追加。 */
export function capabilityLoopEventSql({ detail, at, pg = false }) {
  const escaped = String(detail ?? "").replace(/'/g, "''");
  const dedupe = pg ? `IS DISTINCT FROM '${escaped}'::jsonb` : `IS NOT '${escaped}'`;
  return `INSERT INTO wave_events (wave_id, kind, detail, at) SELECT 'drive','${CAPABILITY_LOOP_ALARM_KIND}','${escaped}',${Number(at)} `
    + `WHERE (SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='${CAPABILITY_LOOP_ALARM_KIND}' ORDER BY id DESC LIMIT 1) `
    + `${dedupe};`;
}

/**
 * 一拍的能力闭环巡检（IO 可注入：read / query / emit / dryRun / now）。
 * 读数失败抛错，由 main() 的 best-effort 包装只 warn 不中断本拍派发。
 */
export function capabilityLoopPatrol({
  read = readCapabilityLoop,
  query = sql,
  emit = null,
  dryRun = false,
  now = Date.now(),
  windowMs = 7 * 24 * 3600 * 1000,
  env = process.env,
} = {}) {
  const loop = read({ since: now - windowMs, until: now, env });
  let prev = [];
  const prevRows = query(
    `SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='${CAPABILITY_LOOP_ALARM_KIND}' ORDER BY id DESC LIMIT 1`,
  );
  if (prevRows.length) prev = prevCapabilityLoopKeysOf(prevRows[0]);
  const round = capabilityLoopRound({ loop, prevKeys: prev, dryRun });
  if (round.action === "print-and-emit" && emit) emit(capabilityLoopAlarmDetailOf(round.proposals), now);
  return { ...round, attribution: loop.attribution, proposalsCount: loop.proposals?.count ?? round.proposals.length };
}

// ── Eval snapshot + regression alarm (tide-eval-baseline 1.3) ────────────────
// 每拍末尾 best-effort 做一次评估快照：距上次 taken_at < 55 分钟跳过（泵 15s
// 一拍，否则半小时就写几千行）；到点则 upsert 今日桶（Asia/Shanghai）并对
// 前 7 日中位基线出判定。有 worse 指标 → 打具名 `[eval] ⚠ <id> current=…
// baseline=… Δ=…` 行 + 写一条 wave_events(wave_id='drive',
// kind='drive.eval_regression')，detail 与上一条相同则不追加（与
// drive.role_quality_alarm 同一原子去重形态）。
//
// 失败纪律（spec）：快照/对比/写事件任何一步抛错只 warn，绝不中断本拍既有输出
// 与派发——退化只是报告，决策归人或提案岗（proposal「Out of Scope」）。
// 纯判定在 lib/eval-baseline.js（1.1），快照/守卫在 scripts/tide-metrics.mjs（1.2）；
// 这里只做「本拍的 IO + 告警线」。
export const EVAL_REGRESSION_KIND = "drive.eval_regression";

/** 一拍告警的 detail：指标读数，**不含时间**（时间在 wave_events.at 上，同拍重复靠 detail 去重）。 */
export function evalAlarmDetailOf(alarms = []) {
  return JSON.stringify({
    alarms: (Array.isArray(alarms) ? alarms : []).map((row) => ({
      id: row?.id ?? null,
      current: row?.current ?? null,
      baseline: row?.baseline ?? null,
      deltaPct: row?.deltaPct ?? null,
      verdict: row?.verdict ?? null,
    })),
  });
}

/** INSERT 与 role_quality_alarm 同一原子去重形态：最新同 kind detail 相同则不追加。 */
export function evalRegressionEventSql({ detail, at, pg = false }) {
  const escaped = String(detail ?? "").replace(/'/g, "''");
  // PG 侧 detail 是 jsonb：同值比较要 `IS DISTINCT FROM '<json>'::jsonb`；
  // SQLite 侧是 TEXT：`IS NOT '<text>'`。与 buildSuggestionEventInsert 同口径。
  const dedupe = pg ? `IS DISTINCT FROM '${escaped}'::jsonb` : `IS NOT '${escaped}'`;
  return `INSERT INTO wave_events (wave_id, kind, detail, at) SELECT 'drive','${EVAL_REGRESSION_KIND}','${escaped}',${Number(at)} `
    + `WHERE (SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='${EVAL_REGRESSION_KIND}' ORDER BY id DESC LIMIT 1) `
    + `${dedupe};`;
}

/**
 * 一拍的评估巡检。返回 { wrote, skipped, reason, bucket, alarms, lines, eventWritten }；
 * 所有 IO 可注入（db / dbFile / now / emit / log / warn），测试用临时 SQLite 夹具
 * 直接验间隔守卫与去重，不需要起一整轮 drive。
 */
export function evalSnapshotPatrol({
  db = null,
  dbFile = DB,
  now = Date.now(),
  dryRun = false,
  minIntervalMs = DRIVE_SNAPSHOT_INTERVAL_MS,
  emit = null,
  log = null,
  warn = null,
} = {}) {
  const say = log ?? ((line) => console.log(line));
  const sayWarn = warn ?? ((line) => console.warn(line));
  if (dryRun) return { wrote: false, skipped: true, reason: "dry-run", alarms: [], lines: [] };
  try {
    const handle = db ?? openMetricsDb(dbFile, { create: true });
    if (!handle) return { wrote: false, skipped: true, reason: "db-unavailable", alarms: [], lines: [] };
    const round = maybeSnapshot(handle, { now, minIntervalMs });
    if (!round.wrote) {
      return {
        wrote: false,
        skipped: true,
        reason: round.reason ?? "interval",
        elapsedMs: round.elapsedMs ?? null,
        alarms: [],
        lines: [],
      };
    }
    const alarms = round.report?.ok ? regressionAlarms(round.report.rows) : [];
    const lines = alarms.map((row) => regressionAlarmLine(row));
    let eventWritten = false;
    if (alarms.length) {
      const sql = evalRegressionEventSql({
        detail: evalAlarmDetailOf(alarms),
        at: now,
        pg: isPgBackend(),
      });
      try {
        (emit ?? sqlExec)(sql);
        eventWritten = true;
      } catch (e) {
        // 事件写失败不吞告警行（人还得看见），也不中断 drive。
        sayWarn(`tide drive: eval regression event write failed (best-effort): ${e?.message ?? e}`);
      }
    }
    for (const line of lines) say(line);
    return {
      wrote: true,
      skipped: false,
      bucket: round.bucket,
      takenAt: round.takenAt,
      alarms,
      lines,
      eventWritten,
    };
  } catch (e) {
    sayWarn(`tide drive: eval snapshot patrol failed (best-effort): ${e?.message ?? e}`);
    return { wrote: false, skipped: false, error: String(e?.message ?? e), alarms: [], lines: [] };
  }
}

// ── Findings → proposal suggestions (add-findings-capture-loop 1.3) ──────────
// The archive sweep parks graded review findings in a wave-level inbox
// (`drive.improvement_findings`), but the proposer only ever saw blueprint
// gaps: `drive.proposal_suggestions` was written from the gap scan alone, so
// review findings had NO downstream (proposal.md「findings 没有任何下游」).
// Every drive round now merges the still-open findings into that same event
// (design D5) — ONE writer, ONE event per round, so the gap scan and the
// findings cannot overwrite each other. Comparison against the previous event
// keeps re-runs idempotent; `tide findings consume` removes a fingerprint from
// the next round's open set.
export const IMPROVEMENT_FINDINGS_KIND = "drive.improvement_findings";
export const FINDINGS_CONSUMED_KIND = "drive.findings_consumed";
export const PROPOSAL_SUGGESTIONS_KIND = "drive.proposal_suggestions";
export const SUGGESTIONS_LIMIT = MAX_FINDINGS;

function parseJsonText(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * `wave_events` rows (`{detail}`, id ASC) → latest capture per changeId.
 * Older captures for the same change lose: design D5 step 1 reads "每个
 * changeId 取最新一条". Rows must arrive ascending so a later row overwrites.
 */
export function latestCapturesByChange(rows = []) {
  const byChange = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const detail = typeof row?.detail === "string" ? parseJsonText(row.detail) : row?.detail;
    if (!detail || typeof detail !== "object" || Array.isArray(detail)) continue;
    const changeId = typeof detail.changeId === "string" ? detail.changeId.trim() : "";
    if (!changeId || !Array.isArray(detail.findings)) continue;
    byChange.set(changeId, {
      changeId,
      findings: detail.findings,
      capturedAt: detail.capturedAt ?? row?.at ?? null,
    });
  }
  return byChange;
}

/** `drive.findings_consumed` rows → the consumed fingerprint set (design D5 step 2). */
export function consumedFingerprints(rows = []) {
  const set = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const detail = typeof row?.detail === "string" ? parseJsonText(row.detail) : row?.detail;
    const fingerprint = typeof detail?.fingerprint === "string" ? detail.fingerprint.trim() : "";
    if (fingerprint) set.add(fingerprint);
  }
  return set;
}

/**
 * The proposer's open set: latest capture per change, minus consumed, graded
 * blocker → should-fix → nit, newest first within a grade, capped at 20.
 * Sorting/capping lives in the pure `openFindings` (findings-loop 1.1).
 */
export function collectOpenFindings({ inboxRows = [], consumedRows = [], limit = SUGGESTIONS_LIMIT } = {}) {
  const captures = [...latestCapturesByChange(inboxRows).values()];
  const consumed = [...consumedFingerprints(consumedRows)];
  const open = openFindings({ inbox: captures, consumed });
  const cap = Number.isFinite(limit) && limit >= 0 ? Math.min(limit, MAX_FINDINGS) : MAX_FINDINGS;
  return open.slice(0, cap);
}

function sameStringList(a, b) {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  return left.length === right.length && left.every((value, i) => value === right[i]);
}

function fingerprintSequence(findings) {
  return (Array.isArray(findings) ? findings : [])
    .map((finding) => (typeof finding?.fingerprint === "string" ? finding.fingerprint : null))
    .filter(Boolean)
    .sort();
}

function sameFingerprintSet(a, b) {
  return sameStringList(fingerprintSequence(a), fingerprintSequence(b));
}

function depthSignature(list) {
  return (Array.isArray(list) ? list : []).map((d) => `${d?.domain ?? ""}:${d?.depthGap ?? ""}`).join(",");
}

function storySignature(list) {
  return (Array.isArray(list) ? list : []).map((g) => `${g?.product ?? ""}:${g?.unlinked ?? ""}`).join(",");
}

// Fourth axis signature: product + missing-scenario total. A story gaining its
// evidence (count drops) or a new gap arriving must both refresh the event.
function evidenceSignature(list) {
  return (Array.isArray(list) ? list : []).map((g) => `${g?.product ?? ""}:${g?.totalMissingScenarios ?? ""}`).join(",");
}

/**
 * Pure merge decision (design D5 step 4): the detail that WOULD be written and
 * what changed versus the previous suggestions event. Each axis keeps its
 * existing "active non-empty change" gate (a cleared gap set stays silent —
 * test-blueprint-gap-scan round 4); findings write whenever the fingerprint
 * set differs (including the last finding being consumed, so the next event
 * drops it).
 */
export function planSuggestionsMerge({
  gaps = [],
  covered = [],
  claimed = [],
  depthGaps = [],
  storyGaps = [],
  evidenceGaps = [],
  open = [],
  prevDetail = null,
} = {}) {
  const prev = prevDetail && typeof prevDetail === "object" && !Array.isArray(prevDetail) ? prevDetail : {};
  const gapList = Array.isArray(gaps) ? gaps : [];
  const depthList = Array.isArray(depthGaps) ? depthGaps : [];
  const storyList = Array.isArray(storyGaps) ? storyGaps : [];
  const evidenceList = Array.isArray(evidenceGaps) ? evidenceGaps : [];
  const openList = Array.isArray(open) ? open : [];
  const prevFindings = Array.isArray(prev.findings) ? prev.findings : [];

  const gapsChanged = shouldEmitSuggestion({ gaps: gapList, prevGaps: prev.gaps });
  const depthChanged = depthList.length > 0 && depthSignature(depthList) !== depthSignature(prev.depthGaps);
  const storyChanged = storyList.length > 0 && storySignature(storyList) !== storySignature(prev.storyGaps);
  const evidenceChanged = evidenceList.length > 0 && evidenceSignature(evidenceList) !== evidenceSignature(prev.evidenceGaps);
  const findingsChanged =
    !sameFingerprintSet(openList, prevFindings) && (openList.length > 0 || prevFindings.length > 0);

  return {
    detail: { gaps: gapList, covered, claimed, depthGaps: depthList, storyGaps: storyList, evidenceGaps: evidenceList, findings: openList },
    gapsChanged,
    depthChanged,
    storyChanged,
    evidenceChanged,
    findingsChanged,
    changed: gapsChanged || depthChanged || storyChanged || evidenceChanged || findingsChanged,
  };
}

/** `sqlite3 -json` rows — the CLI path this file already uses for every read. */
export function realSqlRows(db, statement) {
  // PG 优先：PG 是台账后端时走 PgSyncDatabase（返回同形状的行对象）。
  if (isPgBackend()) return syncSqlRows(statement);
  const out = execFileSync("sqlite3", ["-json", "-cmd", ".timeout 5000", db, statement], {
    encoding: "utf8",
    maxBuffer: 32 << 20,
  }).trim();
  if (!out) return [];
  try {
    return JSON.parse(out);
  } catch {
    throw new Error(`sqlite3 -json returned unparseable output: ${out.slice(0, 200)}`);
  }
}

export function realSqlWrite(db, statement) {
  if (isPgBackend()) { syncSqlExec(statement); return; }
  execFileSync("sqlite3", ["-cmd", ".timeout 5000", db, statement], { stdio: "ignore" });
}

/**
 * fix-drive-plan-priority: a change with ZERO ledger rows has no task_ledger
 * priority yet — its tasks.yaml `priority` values are the only declaration on
 * disk, so first dispatch must read MAX(card.priority) from the plan. Once any
 * ledger row exists, the ledger is authoritative (an operator's per-card edit
 * must not be overridden by the static plan).
 */
export function changePriorityOf({ ledgerCount = 0, ledgerPriority = 0, plan = null } = {}) {
  if (Number(ledgerCount) > 0) return { priority: Number(ledgerPriority) || 0, source: "ledger" };
  const tasks = Array.isArray(plan?.tasks) ? plan.tasks : [];
  const priority = tasks.reduce((max, t) => Math.max(max, Number(t?.priority) || 0), 0);
  return { priority, source: "plan" };
}

function severityTally(findings = []) {
  const tally = { blocker: 0, "should-fix": 0, nit: 0 };
  for (const finding of findings) {
    if (finding?.severity in tally) tally[finding.severity] += 1;
  }
  return tally;
}

/**
 * One round of the proposal channel: gap scan + open findings → at most ONE
 * `drive.proposal_suggestions` event (design D5). Best-effort like the gap-only
 * writer it replaces: a failed probe keeps the previous data and NEVER blocks
 * dispatch. A degraded probe must not look like "nothing to suggest" — that
 * would silently delete the proposer's input — so failures reuse the previous
 * event's fields and an unreadable previous event suppresses the write.
 *
 * @returns {Promise<{gaps: string[], covered: string[], claimed: string[],
 *                    depthGaps: object[], storyGaps: object[], findings: object[],
 *                    changed: boolean, wrote: boolean, degraded: string[]}>}
 */
export async function emitProposalSuggestions({
  repo = REPO,
  db = DB,
  dryRun = false,
  limit = SUGGESTIONS_LIMIT,
  gapScan = runGapScan,
  boardScan = null,
  sqlRows = realSqlRows,
  sqlWrite = realSqlWrite,
  log = console.log,
  warn = console.warn,
  now = Date.now,
} = {}) {
  const degraded = [];

  let prevDetail = null;
  let prevReadable = true;
  try {
    const prevRows = sqlRows(
      db,
      `SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='${PROPOSAL_SUGGESTIONS_KIND}' ORDER BY id DESC LIMIT 1`,
    );
    const raw = prevRows[0]?.detail;
    prevDetail = typeof raw === "string" ? parseJsonText(raw) : (raw ?? null);
  } catch (e) {
    prevReadable = false;
    prevDetail = null;
    degraded.push("previous-suggestions-unreadable");
    warn(`tide drive: previous proposal suggestions unreadable (best-effort): ${e?.message ?? e}`);
  }

  let gaps = Array.isArray(prevDetail?.gaps) ? prevDetail.gaps : [];
  let covered = Array.isArray(prevDetail?.covered) ? prevDetail.covered : [];
  let claimed = Array.isArray(prevDetail?.claimed) ? prevDetail.claimed : [];
  let depthGaps = Array.isArray(prevDetail?.depthGaps) ? prevDetail.depthGaps : [];
  let storyGapsFull = Array.isArray(prevDetail?.storyGaps) ? prevDetail.storyGaps : [];
  try {
    const scan = await gapScan({ repoRoot: repo });
    gaps = Array.isArray(scan?.gaps) ? scan.gaps : [];
    covered = Array.isArray(scan?.covered) ? scan.covered : [];
    claimed = Array.isArray(scan?.claimed) ? scan.claimed : [];
    depthGaps = Array.isArray(scan?.depthGaps) ? scan.depthGaps : [];
    storyGapsFull = Array.isArray(scan?.storyGaps) ? scan.storyGaps : [];
  } catch (e) {
    // Keep the previous gaps: a broken scan must neither clear the event nor
    // fabricate "all domains covered".
    degraded.push("gap-scan-failed");
    warn(`tide drive: blueprint gap scan failed (best-effort, previous gaps kept): ${e?.message ?? e}`);
  }

  // Fourth axis (2026-12-18 proposer-scenario-evidence-axis): evidence gaps —
  // stories that HAVE linked changes but those changes lack scenario evidence.
  // Injected (`boardScan`), not built here: the board read pulls the ledger's
  // native sqlite addon, and unit lanes import this function directly (the
  // ABI hazard test-blueprint-gap-scan names). main() passes the real scan on
  // its interval gate; an absent scan keeps the previous event's list.
  let evidenceGaps = Array.isArray(prevDetail?.evidenceGaps) ? prevDetail.evidenceGaps : [];
  if (typeof boardScan === "function") {
    try {
      evidenceGaps = evidenceGapsFromBoards(await boardScan({ repo }));
    } catch (e) {
      degraded.push("evidence-gap-scan-failed");
      warn(`tide drive: evidence gap scan failed (best-effort, previous evidenceGaps kept): ${e?.message ?? e}`);
    }
  }

  const carrierTop = [...storyGapsFull]
    .sort((a, b) => (Number(b?.unlinked) || 0) - (Number(a?.unlinked) || 0))
    .slice(0, 10);

  let open = Array.isArray(prevDetail?.findings) ? prevDetail.findings : [];
  try {
    const inboxRows = sqlRows(
      db,
      `SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='${IMPROVEMENT_FINDINGS_KIND}' ORDER BY id ASC`,
    );
    const consumedRows = sqlRows(
      db,
      `SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='${FINDINGS_CONSUMED_KIND}' ORDER BY id ASC`,
    );
    open = collectOpenFindings({ inboxRows, consumedRows, limit });
  } catch (e) {
    // Unreadable inbox ≠ "no findings": a transient ledger error must not drop
    // the previous list from the suggestion event.
    degraded.push("findings-inbox-unreadable");
    warn(`tide drive: findings inbox unreadable (best-effort, previous findings kept): ${e?.message ?? e}`);
  }

  const plan = planSuggestionsMerge({
    gaps,
    covered,
    claimed,
    depthGaps,
    storyGaps: carrierTop,
    evidenceGaps,
    open,
    prevDetail,
  });

  let wrote = false;
  if (!dryRun && plan.changed) {
    if (!prevReadable) {
      // Without the previous event "changed" is unproven — writing could add a
      // duplicate suggestion row every round. Skip and say so.
      warn("tide drive: previous suggestions event unreadable — skipping this round's write");
    } else {
      const detail = JSON.stringify(plan.detail);
      // Write-time guard: a probe racing the 15s pump past the read above
      // cannot append a duplicate row — spec「写入恰好一条」holds at the write.
      const insert = buildSuggestionEventInsert({ detail, now: Number(now()), pg: isPgBackend() });
      sqlWrite(db, insert);
      wrote = true;
    }
  }

  const gapAxisPresent = gaps.length > 0 || depthGaps.length > 0 || carrierTop.length > 0 || evidenceGaps.length > 0;
  const depthTop = depthGaps.slice(0, 3).map((d) => `${d.domain}(+${d.depthGap})`).join(" ");
  const storyGapTotal = storyGapsFull.reduce((n, g) => n + (Number(g?.unlinked) || 0), 0);
  const carrierTopNow = [...storyGapsFull]
    .sort((a, b) => (Number(b?.unlinked) || 0) - (Number(a?.unlinked) || 0))
    .slice(0, 10);
  const evidenceTop = evidenceGaps[0];
  const gapLine = `tide drive: blueprint gaps → ${gaps.join(", ") || "(none)"} (covered: ${covered.length}, claimed: ${claimed.length}; stories-without-carrier: ${storyGapTotal}; shallow: ${depthTop || "none"}; no-carrier: ${carrierTopNow[0] ? `${carrierTopNow[0].product}(x${carrierTopNow[0].unlinked})` : "none"}; evidence-gap: ${evidenceTop ? `${evidenceTop.product}(x${evidenceTop.totalMissingScenarios})` : "none"})`;
  const findingsLine = (suffix = "") => {
    const tally = severityTally(open);
    log(
      `${open.length ? `tide drive: proposal findings → ${open.length} open (blocker=${tally.blocker}, should-fix=${tally["should-fix"]}, nit=${tally.nit})` : "tide drive: proposal findings → 0 open (all consumed)"}${suffix}`,
    );
    for (const finding of open.slice(0, 5)) {
      log(`  · ${finding.fingerprint} [${finding.severity}] ${finding.changeId}: ${String(finding.text ?? "").replace(/\s+/g, " ").slice(0, 140)}${suffix}`);
    }
  };

  if (dryRun) {
    if (gapAxisPresent) log(`${gapLine} [dry-run]`);
    if (open.length > 0 || plan.findingsChanged) findingsLine(" [dry-run]");
  } else if (wrote) {
    if (plan.gapsChanged || plan.depthChanged || plan.storyChanged || plan.evidenceChanged) log(gapLine);
    if (plan.findingsChanged) findingsLine();
  }

  return {
    gaps,
    covered,
    claimed,
    depthGaps,
    storyGaps: carrierTop,
    evidenceGaps,
    findings: open,
    changed: plan.changed,
    wrote,
    degraded,
  };
}


// ── Pool sync (tide-task-pool 1.2): project ledger cards → task_queue ────────
// `readOnly` (shadow mode): no writes — projection only, for the dual-run
// compare. Uses sqlite3 CLI like the rest of drive's write face.
async function syncTaskPool({ readOnly = null, quiet = false } = {}) {
  const write = readOnly === null ? !dryRun : !readOnly;

  configureWaveLedgerDb(DB);

  const waves = listWaves({});
  let targetWaveId = null;
  for (const wid of waves) {
    const w = getWaveLedger(wid);
    if (w && w.status === "open") { targetWaveId = wid; break; }
  }
  if (!targetWaveId && waves.length > 0) targetWaveId = waves[0];
  if (!targetWaveId) {
    if (!quiet) {
      if (asJson) console.log(JSON.stringify({ wave: null, tasks: [], blocked: [], slots: { ceiling: 0, reserved: 0, active: 0, freeToPool: 0, freeToOffer: 0 } }, null, 2));
      else console.log("tide drive (pool-sync): no open wave");
    }
    return { wave: null, rows: [], blocked: [], slots: { ceiling: 0, reserved: 0, active: 0, freeToPool: 0, freeToOffer: 0 } };
  }

  const wave = getWaveLedger(targetWaveId);
  const tasks = listTaskLedger(targetWaveId);

  const needsStatus = {};
  for (const t of tasks) {
    if (t.status === "done") needsStatus[t.taskId] = "done";
  }

  const cardPool = projectCardPool(tasks, { needsStatus });
  const builtTasks = buildTasksFromPool(cardPool, { batchRules: getBatchRules() });

  if (write) {
    const now = Date.now();
    // The queue table lives in the same ledger DB; ensure it exists before the
    // first upsert — a missing table would otherwise fail silently (stdio ignore).
    sqlExec(`
      CREATE TABLE IF NOT EXISTS task_queue (
        task_id TEXT PRIMARY KEY,
        batch_task_id TEXT,
        card_ids TEXT NOT NULL,
        role_family TEXT NOT NULL,
        change_id TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        updated_at INTEGER NOT NULL
      );
    `);
    for (const task of builtTasks) {
      const cardIdsJson = JSON.stringify(task.cardIds);
      // 可移植 upsert：SQLite 3.24+ 与 Postgres 都认 ON CONFLICT ... DO UPDATE
      // （原文的 INSERT OR REPLACE 是 SQLite 专有，PG 会直接语法错）。
      sqlExec(`
        INSERT INTO task_queue (task_id, batch_task_id, card_ids, role_family, change_id, priority, created_at, status, updated_at)
        VALUES ('${task.taskId}', '${task.taskId}', '${cardIdsJson.replace(/'/g, "''")}', '${task.roleFamily}', '${task.changeId}', ${task.priority}, ${task.createdAt}, 'queued', ${now})
        ON CONFLICT(task_id) DO UPDATE SET
          batch_task_id=excluded.batch_task_id, card_ids=excluded.card_ids, role_family=excluded.role_family,
          change_id=excluded.change_id, priority=excluded.priority, created_at=excluded.created_at,
          status=excluded.status, updated_at=excluded.updated_at;
      `);
    }
    // Mark stale queue entries as done. An EMPTY pool must drain every 'queued'
    // row too — `NOT IN ('')` matches all rows (task ids are never ''), and
    // skipping here leaves dead 'queued' rows the slot runner would pick up as
    // zero-work tasks (spec 空转负例; pinned red→green by test ⑬).
    const currentTaskIds = builtTasks.map((t) => t.taskId).join("','");
    sqlExec(`
      UPDATE task_queue SET status='done', updated_at=${now} WHERE status='queued' AND task_id NOT IN ('${currentTaskIds}');
    `);
  }

  const rows = builtTasks.sort((a, b) => {
    const pa = a.priority ?? 0;
    const pb = b.priority ?? 0;
    if (pb !== pa) return pb - pa;
    const ca = a.createdAt ?? 0;
    const cb = b.createdAt ?? 0;
    if (ca !== cb) return ca - cb;
    return String(a.taskId ?? "").localeCompare(String(b.taskId ?? ""));
  });

  const ceiling = wave.wipLimit ? Number(wave.wipLimit) : (wave.capacity ?? 0) * 2;
  const reserved = rows.filter((t) => t.status === "running" || t.status === "leased").length;
  const freeToPool = Math.max(0, ceiling - rows.length);
  const freeToOffer = Math.max(0, (wave.capacity ?? 0) - reserved);

  const poolFace = {
    wave: { waveId: wave.waveId, capacity: wave.capacity, wipLimit: wave.wipLimit, status: wave.status },
    rows: rows.map((r) => ({
      taskId: r.taskId,
      changeId: r.changeId,
      status: r.status,
      priority: r.priority,
      kind: r.kind,
      role: r.roleFamily,
      createdAt: r.createdAt,
    })),
    blocked: [],
    slots: { ceiling, reserved, active: rows.length, freeToPool, freeToOffer },
  };

  if (!quiet) {
    if (asJson) {
      console.log(JSON.stringify(poolFace, null, 2));
    } else {
      console.log(`tide drive (pool-sync): wave=${wave.waveId} queue=${rows.length} blocked=0 freeToPool=${freeToPool} freeToOffer=${freeToOffer}`);
    }
  }

  return poolFace;
}

export async function main() {
  // Pool sync mode is independent and runs first (tide-task-pool 1.2).
  if (poolSyncMode) {
    if (!isPgBackend() && !existsSync(DB)) { console.error(`tide drive: ledger missing at ${DB}`); return 2; }
    await syncTaskPool();
    return 0;
  }
  // TIDE_TASK_POOL=on: the plan round degrades to pool sync (drive's plan round
  // replaced by the pool projection). Applies to normal (non-steward/rework/
  // first-dispatch) rounds.
  const poolModeOn = process.env.TIDE_TASK_POOL === "on";
  if (poolModeOn && !stewardMode && !reworkMode && !firstDispatchMode) {
    if (!isPgBackend() && !existsSync(DB)) { console.error(`tide drive: ledger missing at ${DB}`); return 2; }
    await syncTaskPool();
    return 0;
  }
  if (!isPgBackend() && !existsSync(DB)) { console.error(`tide drive: ledger missing at ${DB}`); return 2; }
  // ── tide-change-db-first 1.3：PG 行 → openspec 渲染（立案免 commit）───────
  // changes 表是 change 状态的单一真源：PG 里活跃 phase 的行若 openspec 目录
  // 缺文件（仅 PG 立案 / 旧文件缺失 / 只剩 notes 残骸）→ 本拍先按行补齐渲染，
  // 后面的发现（plan-gap sweep）、planBuildableOf 与 first_dispatch 照常看见它。
  // 只补缺文件、不覆盖盘上已有内容；表没建 / 查询失败静默跳过（旧路径不受影响）。
  if (!dryRun && isPgBackend()) {
    try {
      const { materializeMissingChangesFromPg } = await import("./tide-change-render.mjs");
      const mat = await materializeMissingChangesFromPg({ root: REPO });
      if (mat.materialized?.length) {
        console.log(`tide drive: 从 PG changes 行渲染 ${mat.materialized.length} 个 change：${mat.materialized.map((m) => `${m.changeId}(${m.written.join("/")})`).join(", ")}`);
      }
    } catch { /* changes 表未建 / PG 查询失败：保持旧路径 */ }
  }
  // ── tide-change-db-pull-plan 1.3：PG changes 行是候选/phase/卡面/pull-plan
  // 的派生源。旧实现只认 readdir openspec/changes；现在先读 PG 候选行，后面
  // ghost guard / plan-gap / first_dispatch / 卡面 / planBuildableOf 都以它为准。
  let pgChangeRows = [];
  if (isPgBackend()) {
    try { pgChangeRows = await loadCandidateChangeRows({}); } catch { pgChangeRows = []; }
  }
  const pgRowById = new Map(pgChangeRows.map((r) => [String(r.change_id), r]));
  if (!dryRun && pgChangeRows.length > 0) {
    try { await syncArchivedPhasesToPg({ pgRows: pgChangeRows }); } catch { /* best-effort 归档回写 */ }
  }
  const orphans = dryRun ? [] : reclaimOrphans({});
  if (orphans.length) console.log(`tide drive: 回收 ${orphans.length} 张孤儿 running 卡（runner 已死、会话槽已泄漏）：${orphans.join(", ")}`);
  if (!dryRun) {
    const revived = reviveEnvFailed();
    if (revived.length) console.log(`tide drive: 复活 ${revived.length} 张环境级失败卡（failed→ready 原位，证据：${revived.map((r) => `${r.taskId.slice(0, 40)}(${r.signature},第${r.revives + 1}次)`).join("; ")}）`);
  }
  // Full periodic inspection (user 12-12): superset of reclaimOrphans — also
  // heals terminal-task budget rows. Runs BEFORE planning so the WIP count the
  // planner sees is the real one.
  // 2026-12-16 性能修复（用户「facet 和 tide 到世界顶尖」）：inspect 空闲 58-67s、
  // 负载下翻倍，而 launcher 的 drive 节拍是 15s——单拍成本 > 节拍间隔，泵被自己
  // 的自愈拖死（实测单拍 74s CPU 且零业务输出）。inspect 是周期维护不是每拍必需：
  // 用跨进程时间戳文件降到缺省每 5 分钟一次（TIDE_INSPECT_MIN_INTERVAL_MS 可调），
  // 且失败不阻塞规划（既有语义不变）。
  const inspectDue = (() => {
    if (dryRun) return false;
    const minMs = Number(process.env.TIDE_INSPECT_MIN_INTERVAL_MS || 300_000);
    const stamp = path.join(os.homedir(), ".facet", "dispatch", "inspect.last-run");
    try {
      const last = Number(readFileSync(stamp, "utf8").trim()) || 0;
      if (Date.now() - last < minMs) return false;
    } catch { /* no stamp → due */ }
    try { mkdirSync(path.dirname(stamp), { recursive: true }); writeFileSync(stamp, String(Date.now())); } catch { /* best effort */ }
    return true;
  })();

  // Evidence gap scan — same interval discipline as inspect: a period check so
  // the 15s pump doesn't rebuild 32 boards every tick. Default 10min (600s),
  // TIDE_EVIDENCE_GAP_MIN_INTERVAL_MS overrides. Between scans the previous
  // event's evidenceGaps list is reused (emitProposalSuggestions keeps it).
  const evidenceGapScanDue = (() => {
    if (dryRun) return true; // dry-run reads the live board but writes nothing
    const minMs = Number(process.env.TIDE_EVIDENCE_GAP_MIN_INTERVAL_MS ?? 600_000);
    const stamp = path.join(os.homedir(), ".facet", "dispatch", "evidence-gap-scan.last-run");
    try {
      const last = Number(readFileSync(stamp, "utf8").trim()) || 0;
      if (Date.now() - last < minMs) return false;
    } catch { /* no stamp → due */ }
    try { mkdirSync(path.dirname(stamp), { recursive: true }); writeFileSync(stamp, String(Date.now())); } catch { /* best effort */ }
    return true;
  })();
  const boardScan = evidenceGapScanDue
    ? async ({ repo: root }) => (await buildBoard({ root })).boards
    : null;
  if (inspectDue) {
    // 2026-12-19 泵停摆根因（第四层）：inspect 仍是**同步**的。2026-12-16 的
    // 节流把它降到 5 分钟一次，但没改它的**时长**——空闲单跑 112s，12 槽并发
    // 负载下 260-330s。叠加规划段 ~161s，一旦这拍撞上 inspect 就 > DRIVE_CAP=420，
    // 整轮被 timeout SIGTERM 打断在写 pull-plan 之前（实测：inspect 判红的两拍
    // 之后 log 就没有 "launch(es)" 行，pull-plan 冻住两小时）。inspect 是**周期
    // 自愈**（回收孤儿/budget-leak/supersede），不是本拍的业务输入；它的产物由
    // 下一拍读到就够（5 分钟节流本身已经承认了这个延迟）。所以改成**后台点火**：
    // 子进程自己写 /tmp/tide-inspect.log，父进程立刻继续规划。
    // 重入锁：同一时刻只有一个 inspect 在跑。锁**由子进程 wrapper 释放**——
    // 父进程 unref 之后无法回收它（2026-12-19 实测：inspect 已 healed=5 收工，
    // 锁却留到 15 分钟陈旧线才被下一拍清掉，等于每 15min 才真跑一次自愈）。
    try {
      const lockDir = path.join(os.homedir(), ".facet", "dispatch", "locks");
      const lock = path.join(lockDir, "inspect.lock");
      mkdirSync(lockDir, { recursive: true });
      const stale = (() => {
        try { return (Date.now() - statSync(lock).mtimeMs) > 3_600_000; } catch { return false; }
      })();
      if (stale) { try { rmSync(lock, { recursive: true, force: true }); } catch { /* race */ } }
      let started = false;
      try { mkdirSync(lock); started = true; } catch { /* another inspect is in flight */ }
      if (started) {
        const logFd = openSync("/tmp/tide-inspect.log", "a");
        // 用 /bin/sh 包一层：inspect 退出（任何码）后删锁，父进程只管点火。
        const cmd = `node ${JSON.stringify(path.join(CODE_ROOT, "scripts", "tide-inspect.mjs"))} --apply; rc=$?; rm -rf ${JSON.stringify(lock)}; exit $rc`;
        const child = spawn("/bin/sh", ["-c", cmd], {
          detached: true,
          stdio: ["ignore", logFd, logFd],
        });
        child.unref();
        console.log(`tide drive: inspect 已后台点火 pid=${child.pid} → /tmp/tide-inspect.log（不阻塞本拍规划）`);
      }
    } catch (e) {
      console.warn(`tide drive: inspect 点火失败（best-effort）：${e?.message ?? e}`);
    }
  }
  // ── Role quality patrol (tide-role-quality-loop 1.1) ────────────────────────
  // Every round: read 24h claimed+settled, aggregate per role, name the roles
  // whose rates crossed their configured threshold. Report only — persona
  // changes stay a human/proposer decision (spec). Same print discipline as the
  // gap scan: an unchanged alarm set prints nothing (the pump runs every 15s).
  try {
    const rq = roleQualityPatrol({
      dryRun,
      emit: dryRun ? null : (detail, at) => {
        // Same atomic re-check as buildSuggestionEventInsert: SQLite serialises
        // writers, so a second pump racing the read above cannot append a
        // duplicate alarm row ("exactly one row per unchanged alarm set").
        const escaped = detail.replace(/'/g, "''");
        const dedupe = isPgBackend() ? `IS DISTINCT FROM '${escaped}'::jsonb` : `IS NOT '${escaped}'`;
        sqlExec(
          `INSERT INTO wave_events (wave_id, kind, detail, at) SELECT 'drive','drive.role_quality_alarm','${escaped}',${at} `
          + "WHERE (SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='drive.role_quality_alarm' ORDER BY id DESC LIMIT 1) "
          + `${dedupe};`);
      },
    });
    if (rq.action !== "silent") {
      const human = `tide drive: role-quality 告警 → ${rq.lines.join("; ")}`;
      if (asJson) console.error(dryRun ? `${human} [dry-run]` : human);
      else console.log(dryRun ? `${human} [dry-run]` : human);
    }
  } catch (e) {
    console.warn(`tide drive: role-quality patrol failed (best-effort): ${e.message}`);
  }
  // ── Capability loop patrol (facet-capset-loop-surface) ──────────────────────
  // Every round: read the last 7 days' capabilitySet attribution + revision
  // drafts (lib/capability-loop.js, same reading as the metrics collector/HTTP).
  // Report only — drafts stay status=draft until a human approves. Unchanged
  // draft key set prints nothing (pump runs every 15s); failure only warns.
  try {
    const cl = capabilityLoopPatrol({
      dryRun,
      emit: dryRun ? null : (detail, at) => {
        sqlExec(capabilityLoopEventSql({ detail, at, pg: isPgBackend() }));
      },
    });
    if (cl.action !== "silent") {
      const human = `tide drive: capability-loop 修订草稿 → ${cl.lines.join("; ")}`;
      if (asJson) console.error(dryRun ? `${human} [dry-run]` : human);
      else console.log(dryRun ? `${human} [dry-run]` : human);
    }
  } catch (e) {
    console.warn(`tide drive: capability-loop patrol failed (best-effort): ${e.message}`);
  }
  // ── Capability loop self-iteration tick (facet-capset-self-iterate) ─────────
  // Reads <root>/capability-loop-policy.json: absent or disabled → no-op (cheap,
  // no work-book read). Enabled + due (minIntervalMs) → auto-applies only the
  // explicit allowlist (recalibrate-cost / request-permission) via
  // autoApplyRevisions and records <root>/capability-loop-tick.json. Verification-
  // system drafts are never auto-decided. Best-effort: a failure only warns.
  try {
    const ct = runCapabilityLoopTick({ dryRun, env: process.env, now: Date.now() });
    const touched = ct.autoApply?.applied?.length || ct.autoApply?.planned?.length || ct.autoApply?.failures?.length;
    if ((ct.action === "applied" || ct.action === "dry-run") && touched) {
      const human = `tide drive: capability-loop 自迭代 → applied=${ct.autoApply.applied.length} planned=${ct.autoApply.planned.length} skipped=${ct.autoApply.skipped.length} failures=${ct.autoApply.failures.length}`;
      if (asJson) console.error(dryRun ? `${human} [dry-run]` : human);
      else console.log(dryRun ? `${human} [dry-run]` : human);
    }
  } catch (e) {
    console.warn(`tide drive: capability-loop tick failed (best-effort): ${e.message}`);
  }
  // ── ADM registry patrol (us-adm-incremental-retrain) ────────────────────────
  // Reads <root>/adm/registry-patrol.json: absent or disabled → no-op (cheap,
  // no store read, no files written). Enabled + due → registry diff + fixed
  // 50–100 probe replay; a drop above threshold derives an ADM retrain work
  // card. Never touches the active adapter pointer. Best-effort: warn only.
  try {
    const ap = runAdmRegistryPatrol({ dryRun, env: process.env, now: Date.now() });
    if (ap.action === "retrain_derived" || ap.action === "checked") {
      const human = `tide drive: adm registry 冒烟 → ${ap.action} changed=${ap.result?.changed} drop=${ap.result?.smoke?.drop ?? "n/a"} retrain=${ap.result?.retrainCard?.cardId ?? "-"}`;
      if (asJson) console.error(dryRun ? `${human} [dry-run]` : human);
      else console.log(dryRun ? `${human} [dry-run]` : human);
    }
  } catch (e) {
    console.warn(`tide drive: adm registry patrol failed (best-effort): ${e.message}`);
  }
  // Change inventory: every change with live cards, newest waves only matter
  // because task_id is the ledger's primary key.
  // rework inventories blocked+done PLUS ready: a filed block verdict leaves the
  // judgement card ready (measured 23:48), and the verdict row is the trigger.
  // The main round now ALSO reads blocked rows (tide-rework-inline-priority): its
  // inline leg must see the same rework candidates the --rework round sees, and a
  // change whose only rows are blocked judgement cards is invisible to a
  // ready/queued/offered filter (4 such changes in the 12-15 ledger). Its card
  // query stays narrower than rework's (no `done`: done rows are not work and
  // would inflate the pending-count tiebreak).
  const inlineRework = !reworkMode && !stewardMode && !firstDispatchMode;
  // `failed` must be in the discovery filter too: the card query below already
  // reads failed rows (2026-12-22), but a change whose ONLY non-done row is a
  // failed merge card (e.g. steward_zero_output: tide-landing-truthful,
  // fix-ci-ci-20261219, ops-external-probe-operator-cards,
  // tide-dashboard-story-evidence-batch1) was invisible to EVERY round — main
  // never computes admitOk, and steward only sees changes discovered here, so
  // the failed merge card parked the change forever (2026-12-23 13:47 patrol).
  const statusFilter = reworkMode
    ? "'blocked','done','ready'"
    : "'ready','queued','offered','blocked','failed'";
  const ignitionSkips = [];
  // ── Satellite repo inventory (openspec: satellite-repo-dispatch 1.2) ──────
  // Satellite roots resolve once per round; their candidates join the same
  // discovery list as paas-tide changes and carry `repo`. Same-name conflict:
  // paas-tide wins; the satellite copy is already in `satelliteSkips` with a
  // named reason. Unavailable roots are named there too, never crash the pump.
  let satelliteInventory = { changes: [], skipped: [], roots: [], degraded: false };
  try {
    satelliteInventory = resolveSatelliteInventory();
  } catch (e) {
    satelliteInventory.skipped.push({
      changeId: "(satellite root)",
      repo: null,
      reason: `satellite inventory failed: ${String(e?.message ?? e).slice(0, 120)}`,
    });
  }
  const satelliteSkips = satelliteInventory.skipped;
  const changeRepoOf = new Map((satelliteInventory.changes ?? []).map((c) => [c.changeId, c.repo]));
  const repoOf = (changeId) => changeRepoOf.get(changeId) ?? REPO;
  let changeIds = [...new Set(sql(
    `SELECT DISTINCT change_id FROM task_ledger WHERE status IN (${statusFilter}) AND change_id IS NOT NULL`,
  ))];
  // Ghost guard (tide-ghost-change-dispatch-guard 1.1): ledger rows whose
  // change directory is absent from EVERY openspec root (primary + satellites,
  // including archive) are named skips, never launches. The fixture-driven
  // ghost changes (ch-seed / probe-change / ghost-x …) used to burn 4 slots.
  const ghostSkips = ghostChangeSkips(changeIds, {
    repoRoots: [REPO, ...(satelliteInventory.roots ?? []).map((root) => (typeof root === "string" ? root : root?.path)).filter(Boolean)],
    pgChangeIds: pgChangeRows.map((r) => String(r.change_id)),
  });
  const ghostIds = new Set(ghostSkips.map((s) => s.changeId));
  if (ghostIds.size > 0) changeIds = changeIds.filter((id) => !ghostIds.has(id));
  // Plan-gap sweep (b7 19:10 2026-12-13): a change whose plan declares a card
  // the ledger never had is invisible to EVERY status-filtered round — its
  // existing rows are all done/blocked, so the pool filter above excludes it
  // and nothing heals it (measured: three changes deadlocked on missing
  // review rows for 10+ hours). Union in every un-archived plan change whose
  // declared ids are not all in the ledger; the planGaps branch below then
  // re-dispatches it through the same register path first-dispatch uses.
  if (!reworkMode && !firstDispatchMode) {
    const dir = path.join(REPO, "openspec", "changes");
    const ledgerByChange = new Map();
    for (const row of sql("SELECT change_id, task_id FROM task_ledger WHERE change_id IS NOT NULL")) {
      const [cid, tid] = row.split("|");
      if (!ledgerByChange.has(cid)) ledgerByChange.set(cid, new Set());
      ledgerByChange.get(cid).add(tid);
    }
    if (existsSync(dir)) {
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (!d.isDirectory() || d.name === "archive") continue;
        if (!existsSync(path.join(dir, d.name, "tasks.yaml"))) continue;
        if (archivedOf(d.name)) continue;
        try {
          const plan = loadTaskPlanFile(path.join(dir, d.name, "tasks.yaml"), { changeId: d.name });
          const declared = planCardSpecs({ plan, changeId: d.name, taskIdPrefix: "bl" }).map((s) => s.taskId);
          const have = ledgerByChange.get(d.name) ?? new Set();
          if (declared.some((id) => !have.has(id))) changeIds.push(d.name);
        } catch { /* unreadable plan = the dispatch round's complaint */ }
      }
      changeIds = [...new Set(changeIds)];
    }
    // 1.3：PG changes 行（无目录 / 只有 notes 残骸）声明的卡在台账缺失同样是
    // plan-gap 候选——旧实现只扫 openspec/changes 目录，这类行永远补不上卡。
    for (const row of pgChangeRows) {
      const id = String(row?.change_id ?? "").trim();
      if (!id || row.phase === "draft" || isTerminalChangePhase(row.phase)) continue;
      if (archivedOf(id)) continue;
      const plan = planFromChangeRow(row, { changeId: id });
      if (!plan) continue;
      try {
        const declared = planCardSpecs({ plan, changeId: id, taskIdPrefix: "bl" }).map((s) => s.taskId);
        const have = ledgerByChange.get(id) ?? new Set();
        if (declared.some((tid) => !have.has(tid))) changeIds.push(id);
      } catch { /* PG 行计划不合法 = 派发轮的抱怨，不在这里 */ }
    }
    // Satellite repos run the SAME plan-gap sweep on their own openspec root;
    // only non-conflicting satellite ids reach satelliteInventory.changes.
    for (const sc of satelliteInventory.changes) {
      const planPath = path.join(sc.repo, "openspec", "changes", sc.changeId, "tasks.yaml");
      if (!existsSync(planPath)) continue;
      try {
        const plan = loadTaskPlanFile(planPath, { changeId: sc.changeId });
        const declared = planCardSpecs({ plan, changeId: sc.changeId, taskIdPrefix: "bl" }).map((s) => s.taskId);
        const have = ledgerByChange.get(sc.changeId) ?? new Set();
        if (declared.some((id) => !have.has(id))) changeIds.push(sc.changeId);
      } catch { /* unreadable plan = the dispatch round's complaint */ }
    }
    changeIds = [...new Set(changeIds)];
  }
  if (firstDispatchMode) {
    // A change with a plan file but ZERO ledger rows can never be seen by the
    // pool round (it reads the ledger). Without ignition, proposer-filed
    // changes sit unregistered forever (b7 18:12, add-domain-blueprints-lex).
    // Legacy md-only changes (tasks.md, no tasks.yaml) count too: the runner
    // already dispatches them (whole change = one card, tick acceptance), but
    // this inventory used to scan tasks.yaml alone — 14 in-flight legacy
    // changes with zero rows were invisible to EVERY round (measured 2026-12-14).
    // A legacy change whose open tasks are ALL environment-gated is a NAMED
    // SKIP: the runner `continue`s before registering rows, so launching it
    // would be a spawn-and-exit every round (the 1643-crash family).
    const ledgerChanges = new Set(sql("SELECT DISTINCT change_id FROM task_ledger WHERE change_id IS NOT NULL"));
    const dir = path.join(REPO, "openspec", "changes");
    const legacyRunnable = (name) => {
      try {
        const md = readFileSync(path.join(dir, name, "tasks.md"), "utf8");
        const cls = classifyOpenTasks(md);
        return cls.codeable.length + cls.unclassified.length > 0;
      } catch { return false; }
    };
    const planChanges = existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .filter((name) => existsSync(path.join(dir, name, "tasks.yaml"))
            || (existsSync(path.join(dir, name, "tasks.md")) && !archivedOf(name) && legacyRunnable(name)))
          .filter((name) => !ledgerChanges.has(name))
      : [];
    // Satellite candidates join ignition with the same zero-ledger-row rule.
    const satellitePlanChanges = (satelliteInventory.changes ?? [])
      .map((c) => c.changeId)
      .filter((name) => !ledgerChanges.has(name));
    // 1.3：仅 PG 行（无 openspec 目录、零台账行）的点火候选直接从 changes 行
    // 派生，不再等「先从 PG 渲染落盘」才能被 readdir 看见。
    const archivedPgIds = new Set(
      pgChangeRows.map((r) => String(r.change_id)).filter((id) => archivedOf(id)),
    );
    const pgIgnite = pgIgniteChangeIds({
      pgRows: pgChangeRows,
      ledgerRegistered: ledgerChanges,
      archivedIds: archivedPgIds,
    });
    changeIds = [...new Set([...planChanges, ...satellitePlanChanges, ...pgIgnite])];
    // 静默失效律：被排除的 env-gated-only 不能无声消失，落成具名 skip 行。
    if (existsSync(dir)) {
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        if (!d.isDirectory() || d.name === "archive" || ledgerChanges.has(d.name)) continue;
        if (existsSync(path.join(dir, d.name, "tasks.yaml")) || !existsSync(path.join(dir, d.name, "tasks.md"))) continue;
        if (archivedOf(d.name)) continue;
        if (!legacyRunnable(d.name)) ignitionSkips.push({ changeId: d.name, reason: "legacy change with only env-gated open tasks (真机/集群/线上判据 — 不归 ignition)" });
      }
    }
  }
  // 2026-12-16 性能修复：changeIds 来自台账全量（270 个，含已归档的 197 个），
  // 而 map 回调里每个都要跑 5-10 次 SQL + 文件读（实测 200ms+/个）→ 单拍几十秒
  // 全花在已归档 change 上。归档的一律不进本轮（它们的卡不该被派发/返修）。
  // 2026-12-20 #42：与 forced_redo 同病——原来每个 change 都跑一次
  // task_events LIKE 前缀全表扫（单条 5-18s × 90+ change = 打满 420s 写不出
  // pull-plan）。按 change 维度一次 GROUP BY 预算最新 block 时间，循环里查 Map。
  const lastBlockAtByChange = new Map();
  try {
    for (const line of sql(
      `SELECT t.change_id || char(9) || MAX(e.at)
         FROM task_events e JOIN task_ledger t ON t.task_id = e.task_id
        WHERE e.kind='task.gate' AND json_extract(e.detail,'$.verdict')='block'
          AND e.task_id >= 'bl-' AND e.task_id < 'bm'
        GROUP BY t.change_id`,
    )) {
      const [cid, at] = line.split("\t");
      if (cid && at) lastBlockAtByChange.set(cid, Number(at) || 0);
    }
  } catch { /* probe failure = pre-guard behaviour */ }
  const _archivedPre = new Set();
  for (const id of changeIds) if (archivedOf(id)) _archivedPre.add(id);
  // archived change 的未收口 merge 卡（2026-12-23 实测）：archive 已被 steward step3 合进
  // main 后 change 目录从 changes/ 消失 → _archivedPre 把整条 change 剔出本轮（归档的
  // 不该被派发/返修）。但 merge 占位卡 bl-<id>--merge 可能还没 done（ready/failed/blocked）：
  // 归档只证明交付在 main，不证明卡收口；剔掉后 steward 的「确定性 regate 收口」永远跑不到
  // 它（P1 tide-landing-truthful / P3 tide-merge-queue-preview-ci 实测：归档后从 steward 候选
  // 消失，drive --steward 只列 tide-change-db-first）。steward 轮把这类 change 当正常候选
  // （archived 置空）：admit → 确定性 regate → 判不过才派 LLM 回合（run-backlog 会从 archive
  // 找回 plan）。其他轮不受影响：archivedMergeOpen 只在 stewardMode 填充。
  const archivedMergeOpen = new Set();
  if (stewardMode) {
    try {
      for (const line of sql(
        `SELECT change_id FROM task_ledger WHERE task_id LIKE '%-merge' AND change_id IS NOT NULL AND status IN ('ready','offered','blocked','failed')`,
      )) {
        const id = String(line).split("|")[0].trim();
        if (id && _archivedPre.has(id)) archivedMergeOpen.add(id);
      }
    } catch { /* probe failure = pre-guard behaviour */ }
  }
  // Pool control reader (tide-pool-control-has-reader 1.1): read the pause/drain
  // tables once per round. Missing table / unreadable DB fails OPEN (= stock
  // behaviour, no control state) — the control face must never crash the pump.
  const poolControlState = (() => {
    const readIds = (table) => { try { return sql(`SELECT change_id FROM ${table}`); } catch { return []; } };
    return poolControlStateFromRows(readIds("pool_paused_changes"), readIds("pool_drained_changes"));
  })();
  const worktreeMaps = new Map();
  const worktreeMapOf = (repoPath) => {
    let m = worktreeMaps.get(repoPath);
    if (!m) { m = readWorktreeBranchMap(repoPath); worktreeMaps.set(repoPath, m); }
    return m;
  };
  const changes = changeIds.filter((id) => {
    if (_archivedPre.has(id) && !archivedMergeOpen.has(id)) return false;
    // 1.3：PG 行 phase 是候选真源——draft/终态行不进调度清单。
    const pgRow = pgRowById.get(id);
    if (pgRow && (pgRow.phase === "draft" || isTerminalChangePhase(pgRow.phase))) return false;
    // landed 的交付已经在 main：除 steward 收口轮外，不能再让残留的
    // implement/verify/merge 卡把它拉回 pool/rework/first_dispatch 重跑
    // （2026-12-25 实测 fix-judge 等 7 个 landed change 仍在反复烧回合）。
    if (pgRow && pgRow.phase === "landed" && !stewardMode) return false;
    return true;
  }).map((changeId) => {
    const repo = repoOf(changeId);
    const pgRow = pgRowById.get(changeId) ?? null;
    // 旧文件缺失（仅 PG 行 / 只剩 notes）时，PG 行本身就是计划源。
    const pgPlan = pgRow && isCandidateChangePhase(pgRow.phase) ? planFromChangeRow(pgRow, { changeId }) : null;
    // rework inventories blocked+done+ready: a filed block verdict leaves the
    // judgement card ready (the verdict row is the trigger, the card is where
    // the pending state lives). Main also reads `failed` (2026-12-22): failed
    // implement/review/verify rows were invisible to every round and parked
    // their changes in "no non-merge work pending" forever.
    let cards = ledgerRow(changeId, reworkMode
      ? "'blocked','done','ready','offered','failed'"
      : "'ready','queued','offered','running','blocked','failed'");
    // PLAN GAP (b7 19:05 2026-12-13): the plan file declares cards the ledger
    // has no row for. Nothing used to heal this — first-dispatch only fires on
    // changes with ZERO rows, rework only on BLOCKED review/verify rows, and
    // steward only when admit already passes. A change whose review card was
    // added to tasks.yaml after the implement card was registered therefore
    // deadlocked all three rounds forever (`admit` missing [review] → steward
    // skips "admit not passing"; rework skips "no blocked review/verify card";
    // rows exist → first-dispatch skips). Re-dispatch is the heal: registration
    // skips done cards and mints the missing ones (reclaimAndRegister).
    let planGaps = [];
    const supersededJudgeCards = new Set();
    let changePlan = null;
    try {
      const planFile = path.join(repo, "openspec", "changes", changeId, "tasks.yaml");
      const filePlan = existsSync(planFile) && !archivedOf(changeId, { repo })
        ? loadTaskPlanFile(planFile, { changeId })
        : null;
      const plan = filePlan ?? pgPlan;
      changePlan = plan;
      if (plan) {
        const planIds = planCardSpecs({ plan, changeId, taskIdPrefix: "bl" }).map((s) => s.taskId);
        const haveIds = new Set(sql(
          `SELECT task_id FROM task_ledger WHERE change_id='${changeId.replace(/'/g, "''")}'`,
        ));
        planGaps = planIds.filter((id) => !haveIds.has(id));
        // 2026-12-23 巡检：docs-only auto-combined / review_verify: combined
        // 的 change 只由合成的 review-verify 卡推进；旧的分卡 review/verify
        // 台账行（add-domain-blueprints-lex 的 2.1/3.1 queued）若继续留在
        // cards 里，pool 会以为还有非 merge 活，每拍派 lane → 2s 退出冷却。
        for (const id of supersededCombinedJudgeIds({ changeId, plan })) supersededJudgeCards.add(id);
      }
    } catch { /* unreadable plan is the dispatch round's own complaint, not ours */ }
    if (supersededJudgeCards.size > 0) {
      cards = cards.filter((t) => !supersededJudgeCards.has(t.taskId));
    }
    for (const t of cards) {
      if (t.status === "blocked" && (t.kind === "review" || t.kind === "verify") && !t.taskId.endsWith("--merge")) {
        t.gateVerdict = latestGateOf(t.taskId)?.verdict ?? null;
      }
    }
    // ORPHAN-ONLY probe (paired with the guard below): live set = cards the
    // planning decision can act on; if the change is plan-shaped and none of
    // its live cards' ids exist in the current plan (and none is the merge
    // card), a lane cannot advance it. Computed here where the plan is already
    // loaded; probe failure leaves `orphanOnly` undefined (guard fails open).
    let orphanOnly;
    try {
      const planFile2 = path.join(repo, "openspec", "changes", changeId, "tasks.yaml");
      const plan2 = existsSync(planFile2) && !archivedOf(changeId, { repo })
        ? loadTaskPlanFile(planFile2, { changeId })
        : pgPlan;
      if (!plan2) orphanOnly = undefined;
      else {
        // RAW ids too: planCardSpecs collapses review+verify into ONE
        // --review-verify card, so `--3.1`(verify) never appears in its output
        // while being a real plan card. Judging orphans on specs alone skipped
        // add-judge-batching with its verify card still queued (2026-12-16
        // 07:56 — the same trap planLegacySupersede hit; rawPlanIdsOf is the
        // fix there too).
        const planIds2 = new Set([
          ...planCardSpecs({ plan: plan2, changeId, taskIdPrefix: "bl" }).map((sp) => sp.taskId),
          ...(plan2.tasks ?? []).map((t) => `bl-${changeId}--${t.id}`),
        ]);
        const liveIds = sql(
          `SELECT task_id FROM task_ledger WHERE change_id='${changeId.replace(/'/g, "''")}'
             AND status IN ('ready','queued','offered','running','blocked')`,
        );
        const nonMerge = liveIds.filter((id) => !id.endsWith("--merge"));
        orphanOnly = nonMerge.length > 0 && nonMerge.every((id) => !planIds2.has(id));
      }
    } catch { orphanOnly = undefined; }
    // JUDGE-UNREACHABLE probe (2026-12-16, 20h-blocked verify 实测): a blocked
    // judgement card whose lane worktree is GONE judges file-whitelist/openspec
    // as unknown forever, and rework skips it ("tree unchanged, no redo") — a
    // permanent block no round can move (steel-cells-cold-data-to-rustfs--verify
    // sat 20h). That is the ladder's exhausted end: surface it as
    // waiting_reason=dispatch_exhausted so attention sees it (never auto-revive:
    // recreating the worktree would run an UNKNOWN tree).
    let judgeUnreachable = false;
    try {
      const blockedJudges = sql(
        `SELECT task_id FROM task_ledger WHERE change_id='${changeId.replace(/'/g, "''")}'
           AND status='blocked' AND kind IN ('review','verify') AND task_id NOT LIKE '%--merge'`,
      );
      if (blockedJudges.length > 0) {
        // Check the REAL worktree map first (pump worktrees are named
        // `paas-tide-pump-wt-drive-*`; the older probe only knew `paas-tide-drive-*`,
        // so it called a live worktree unreachable — measured fix-judge-fix-package-test-faces).
        const { slug: jSlug, wt: jWt } = laneWorktreeFor({ changeId, changeIds: [], exists: existsSync, branchPathOf: worktreeMapOf(repo), repoBase: repo });
        const repoBaseName = path.basename(repo) || "paas-tide";
        const names = [
          jWt,
          path.join(os.homedir(), "finddata", `paas-tide-drive-${jSlug}-wt`),
          path.join(os.homedir(), "finddata", `paas-tide-drive-${laneSlug(changeId).slice(0, 14)}-wt`),
          path.join(os.homedir(), "finddata", `paas-tide-drive-${String(changeId).replace(/[^a-zA-Z0-9]/g, "-")}-wt`),
          path.join(os.homedir(), "finddata", `${repoBaseName}-drive-${jSlug}-wt`),
          path.join(os.homedir(), "finddata", `${repoBaseName}-drive-${laneSlug(changeId).slice(0, 14)}-wt`),
        ];
        judgeUnreachable = names.every((d) => !existsSync(d));
      }
    } catch { judgeUnreachable = false; }
    // Redo targets: NON-done implement cards only (b7 23:58). An accepted card
    // (done) is re-opened ONLY by an operator's explicit --force-redo — a
    // scheduled round redo of done cards silently threw away six accepted
    // deliveries (measured 23:54, stale verdict rows on two healthy changes).
    const implementIds = sql(
      `SELECT task_id FROM task_ledger
        WHERE change_id='${changeId.replace(/'/g, "''")}'
          AND COALESCE(kind,'implement')='implement'
          AND task_id NOT LIKE '%--merge'
          -- Env-round rows (er-bl-...-rN) are executed by tide env-round,
          -- not by the lane's tasks.yaml dispatcher. Counting them as redo
          -- targets made rework lanes spawn only to skip them and exit
          -- (knowledge-standalone-deploy 12s quick-exit loop, 2026-12-23).
          AND task_id NOT LIKE 'er-%'
          -- Terminal facts are not redo targets. Cancelled matters: a
          -- superseded legacy card (task.legacy_card_superseded) is cancelled,
          -- and treating it as rework-able kept add-acp-turn-watchdog picked
          -- as a zero-work rework lane 19 of 20 rounds (measured 2026-12-14).
          AND status NOT IN ('done','cancelled')`,
    );
    const doneImplementIds = sql(
      `SELECT task_id FROM task_ledger
        WHERE change_id='${changeId.replace(/'/g, "''")}'
          AND COALESCE(kind,'implement')='implement'
          AND task_id NOT LIKE '%--merge'
          AND task_id NOT LIKE 'er-%'
          AND status='done'`,
    );
    const ledgerPriority = Number(sql(
      `SELECT COALESCE(MAX(priority),0) FROM task_ledger WHERE change_id='${changeId.replace(/'/g, "''")}'`,
    )[0] ?? 0);
    const ledgerRowCount = Number(sql(
      `SELECT COUNT(*) FROM task_ledger WHERE change_id='${changeId.replace(/'/g, "''")}'`,
    )[0] ?? 0);
    const resolvedPriority = changePriorityOf({ ledgerCount: ledgerRowCount, ledgerPriority, plan: changePlan });
    const priority = resolvedPriority.priority;
    const prioritySource = resolvedPriority.source;
    // tide-blocked-reclaim-guard: the pool planner needs to know which cards are
    // blocked (the needs targets it must not spin on) and whether the change's
    // tree moved after the latest block verdict. Fail-open true = old behaviour.
    const blockedTaskIds = sql(
      `SELECT task_id FROM task_ledger WHERE change_id='${changeId.replace(/'/g, "''")}' AND status='blocked'`,
    ).map((r) => r.split("|")[0]);
    let treeMovedAfterBlock = true;
    try {
      const lastBlockAt = lastBlockAtByChange.get(changeId) ?? 0;
      if (lastBlockAt > 0) treeMovedAfterBlock = treeChangedSince(changeId, lastBlockAt, { repo });
    } catch { /* probe failure = pre-guard behaviour */ }
    // ENV-GATED-ONLY probe (2026-12-22): a change whose every plan task declares
    // `cls: env-gated` (real cluster / real device / real CI) cannot be advanced
    // by ANY lane — the worker's only honest answer is BLOCKED, and the rework
    // round would re-dispatch it every tick. Measured live: platform-single-node-
    // unpin burned 351 rework lanes / ~25 slot-hours and 70 waves (68 empty) in
    // 12h while its 4/4 cards were cls=env-gated. `tide env-round` is the real
    // consumer of those tails; scheduled rounds must name-skip it instead.
    // The declaration source is tasks.yaml `cls` — the same field the runner and
    // the gate classify by. tasks.md prose is NOT the source (its free-text lines
    // never match the env-gated patterns; measured all-false above).
    // Fail-open: no/unreadable plan = pre-guard behaviour.
    let envGatedOnly = false;
    try {
      const planPath = path.join(repo, "openspec", "changes", changeId, "tasks.yaml");
      const plan = existsSync(planPath) && !archivedOf(changeId, { repo })
        ? loadTaskPlanFile(planPath, { changeId })
        : pgPlan;
      if (plan) {
        const tasks = Array.isArray(plan?.tasks) ? plan.tasks : [];
        envGatedOnly = tasks.length > 0 && tasks.every((t) => t?.cls === "env-gated");
      }
    } catch { envGatedOnly = false; }
    return { changeId, repo, cards, implementIds, doneImplementIds, envGatedPendingJudgement: cards.some((t) => t.status !== "done" && (t.kind === "review" || t.kind === "verify") && !t.taskId.endsWith("--merge") && t.gateVerdict === "env_gated_pending"), planGaps, orphanOnly, judgeUnreachable, priority, prioritySource, neverRegistered: firstDispatchMode, archived: archivedMergeOpen.has(changeId) ? null : (archivedOf(changeId, { repo }) ?? (pgRow && isTerminalChangePhase(pgRow.phase) ? `pg:${pgRow.phase}` : null)), approval: changeApprovalOf(changeId, { repo }), reviewVerdict: latestReviewVerdictOf(changeId), blockedTaskIds, treeChangedSince: treeMovedAfterBlock, envGatedOnly, ...(poolControlState.pausedChanges.has(changeId) ? { poolPaused: true } : {}), ...(poolControlState.drainedChanges.has(changeId) ? { poolDrained: true } : {}) };
  });
  // ci-only-pending cards are "waiting", not "work" — drop them from the card
  // set so the POOL planner sees the honest shape. Steward mode must NOT drop
  // them: a merge placeholder waiting on ci is exactly what the steward round
  // exists to close once the snapshot turns green (measured 19:15: two
  // admissible merge cards were skipped because this filter ran in every mode).
  // Rework mode also keeps ci-only cards: a filed block verdict leaves its
  // judgement card ready on a ci-only gate, and the card is the pending state
  // the rework filter reads (measured 00:05: the ci-only filter emptied
  // c.cards and the verdict-row trigger saw nothing).
  if (!stewardMode && !reworkMode) {
    for (const c of changes) {
      // A review/verify card whose LATEST verdict is block is a rework signal,
      // not a pool target: re-dispatching the judge on an unchanged tree yields
      // the same block forever (measured 19:45: facet-plugin-host review/verify
      // re-ran every 4 minutes, 74 sessions/h at ~4 min each, zero done moves).
      const blockedJudgement = [];
      c.cards = c.cards.filter((t) => {
        // Legacy queued card with no needs is a real dispatchable row too (not a
        // needs-chain placeholder); it must still honor the ci-only filter or the
        // pool launches it only for the runner to skip on the same gate.
        const queuedNoNeeds = t.status === "queued" && needsOfTask(t).length === 0;
        if (t.status !== "ready" && t.status !== "offered" && !queuedNoNeeds) return true; // queued with needs = needs-chain, real
        const g = latestGateOf(t.taskId);
        // The MERGE placeholder is kind=review but its block is the admission
        // gate (missing review/verify SEGMENTS) — re-running the implementer
        // can never create those segments, so it must never enter the rework
        // trigger (measured 22:00: budget-aware-ordering's merge card looped
        // force-redo on a done implement card every 4 minutes, done 167→166).
        const isMergePlaceholder = t.taskId.endsWith("--merge");
        const isJudgement = !isMergePlaceholder && (t.kind === "review" || t.kind === "verify");
        if (isJudgement && ((g && g.verdict === "block") || c.reviewVerdict === "block")) { blockedJudgement.push(t); return false; }
        // A blocked merge placeholder is also not pool work: steward owns it.
        if (isMergePlaceholder && g && g.verdict === "block") return false;
        const ciOnly = g && g.verdict !== "pass" && Array.isArray(g.missing) && g.missing.length === 1 && g.missing[0] === "ci";
        return !ciOnly;
      });
      c.blockedJudgement = blockedJudgement;
    }
  }
  // Admission for steward mode (read-only CLI call).
  if (stewardMode) {
    const admitCandidates = stewardAdmitCandidatesOf(changes);
    for (const c of admitCandidates) {
      try {
        const out = execFileSync("node", [path.join(CODE_ROOT, "scripts", "tide.mjs"), "admit", "--change", c.changeId, "--db", DB], { encoding: "utf8" });
        c.admitOk = out.includes("— 可合");
      } catch { c.admitOk = false; }
      // 确定性 merge 收口（01:55 实测定型）：admit 可合 + merge 卡的交付已在
      // 当前树（regate pass）时，steward LLM 回合四连 opening_only_no_deliverable，
      // regate --merged HEAD 一次收口。LLM 回合只在 regate 判不过时才是必需的。
      if (c.admitOk && !dryRun) {
        const mergeCard = (c.cards ?? []).find((t) => t.taskId.endsWith("--merge") && ["ready", "offered", "blocked", "failed"].includes(t.status));
        if (mergeCard) {
          try {
            // tide-landing-truthful 1.2：steward 的确定性收口必须有「交付在
            // main」的硬证据。admit 绿只说明别的卡全 done——12-22 实测因此把
            // `bl-…--merge` 假 done 过一次。交付不在 main → 本拍不落 done，
            // 交后面的 steward 回合 / 下一拍再判。
            const changeTasks = sql(
              `SELECT task_id || char(9) || COALESCE(kind, 'implement') || char(9) || COALESCE(status, '') || char(9) || COALESCE(attempt::text, '0') FROM task_ledger WHERE change_id='${c.changeId.replace(/'/g, "''")}'`,
            ).map((line) => {
              const [taskId, kind = "implement", status = "", attempt = "0"] = String(line).split("\t");
              return { taskId: taskId ?? "", kind: kind || "implement", status: status || undefined, attempt: Number(attempt) || 0 };
            });
            const landing = deliveryLandedOnMain({
              changeId: c.changeId,
              tasks: changeTasks,
              // 台账走本进程的驱动面（sql/syncSql*）：PG 后端时 lib 的 taskDb()
              // 会另起连接，和 drive 的 sql() 不是同一口径。这里只读已落库的
              // detail，形状与 listTaskEvents 相同。task.prechecked_done 也要读：
              // deliveryLandedOnMain 靠它识别 attempt=0 的预检收口卡（不欠交付）。
              readEvents: (id) => sql(
                `SELECT kind || char(9) || CAST(detail AS TEXT) FROM task_events WHERE task_id='${id.replace(/'/g, "''")}' AND kind IN ('task.delivery_landed','task.prechecked_done') ORDER BY id`,
              ).map((line) => {
                const tab = String(line).indexOf("\t");
                const kind = tab >= 0 ? String(line).slice(0, tab) : "task.delivery_landed";
                const raw = tab >= 0 ? String(line).slice(tab + 1) : "{}";
                let detail = {};
                try { detail = JSON.parse(raw); } catch { detail = {}; }
                return { kind, detail };
              }),
              resolveSha: (id) => deliveryShaOfTask({ repo: REPO, taskId: id }),
              isAncestor: (sha, ref) => {
                execFileSync("git", ["-C", REPO, "merge-base", "--is-ancestor", sha, ref], { stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 });
                return true;
              },
            });
            if (landing.landed !== true) {
              // 交付不在 main：本拍不跑确定性收口。planRound 仍会派 steward 回合
              // （admitOk && mergeDue），由它把 lane 合进 main；下一拍的落地判据
              // 再看一遍。卡绝不在这里被记为 done。
              // deliveryNotLanded：告知 planRound 不要把它当「等 CI」跳过——CI 永远看不到
              // 没进 main 的交付（2026-12-23 change-db-first 前滚失败后卡在 gate 只缺 ci）。
              c.deliveryNotLanded = true;
              console.log(`tide drive (steward): ${mergeCard.taskId} 不落 done —— 交付不在 main（${landing.reason}），交 steward 回合`);
            } else {
              // tide-merge-queue-wiring 1.1：merge 卡只在**队列 landed 事件**之后才 done。
              // P1 的「交付是 main 祖先」仍是硬判据（landing.landed），这里再要第二条：
              // 台账里 bl-<change>--merge 上有 merge_queue.landed（队列真落过，或队列读到
              // 「already_ancestor」）。二者缺一就不落 done——没有队列背书时本拍留 ready，
              // 下一拍（队列每 10min 一轮）会补上事件再收口；不静默、不假 done。
              const mergeQueueEvents = sql(
                `SELECT kind || char(9) || CAST(detail AS TEXT) FROM task_events WHERE task_id='${mergeCard.taskId.replace(/'/g, "''")}' AND kind LIKE 'merge_queue.%' ORDER BY id`,
              ).map((line) => {
                const tab = String(line).indexOf("\t");
                const kind = tab >= 0 ? String(line).slice(0, tab) : String(line);
                let detail = {};
                try { detail = JSON.parse(tab >= 0 ? String(line).slice(tab + 1) : "{}"); } catch { detail = {}; }
                return { kind, detail };
              });
              const doneGate = mergeCardDoneGateOf({ events: mergeQueueEvents, deliveryOnMain: true });
              if (!doneGate.allowed) {
                c.deliveryNotLanded = false;
                console.log(`tide drive (steward): ${mergeCard.taskId} 不落 done —— ${doneGate.reason}（等合并队列 landed 事件）`);
              } else {
                const snap = readableSnapshotSha();
                // regate deliberately refuses symbolic refs (`refs move; a short
                // prefix can name a different commit elsewhere`), so resolve HEAD
                // to the full sha here. Passing "HEAD" made EVERY merge card fail
                // the deterministic settle with a usage error (measured 2026-12-21:
                // the same two lines repeated ~29× per drive round in tide-drive.log).
                const headSha = execFileSync("git", ["-C", REPO, "rev-parse", "--verify", "HEAD^{commit}"], { encoding: "utf8" }).trim();
                const args = [path.join(CODE_ROOT, "scripts", "tide-regate.mjs"), mergeCard.taskId, "--merged", headSha, "--db", DB];
                if (snap) args.push("--ci-snapshot", snap);
                const out = execFileSync("node", args, { encoding: "utf8", timeout: 90_000 });
                if (/settled → done/.test(out)) {
                  console.log(`tide drive (steward): ${mergeCard.taskId} settled by deterministic regate (deliverable already in tree)`);
                  c.mergeSettledByRegate = true;
                  // 1.3：落地状态推进写回 changes.phase=landed + landed_sha。
                  try { await writebackChangeOutcome(c.changeId, "landed", { landedSha: headSha }); } catch { /* best-effort 回写 */ }
                }
              }
            }
          } catch { /* regate 判不过 → 走 LLM steward 回合 */ }
        }
      }
    }
  }
  // 2026-12-20 #42：task_events 只有 (task_id,id) btree 且库默认 collation 下
  // LIKE 前缀用不上索引；循环里每个候选 change 都做一次 LIKE 会全表扫 196MB
  // task_events（实测单条 10s+，跑满 420s 也写不出 pull-plan → 18 槽空转）。
  // forced_redo 审计行很少，整表按 kind 取一次到内存，再按前缀判断。
  let forcedRedoTaskIds = null;
  const forcedRedoTaskIdsOf = () => {
    if (forcedRedoTaskIds == null) {
      try {
        forcedRedoTaskIds = sql("SELECT task_id FROM task_events WHERE task_id >= 'bl-' AND task_id < 'bm' AND kind='task.forced_redo'").map((r) => String(r).split("|")[0]);
      } catch { forcedRedoTaskIds = []; }
    }
    return forcedRedoTaskIds;
  };
  for (const c of changes) {
    if (c.mergeSettledByRegate) c.admitOk = false; // merge card gone → planRound skips naturally
  }
  // verdict-idempotency: compute the tail streak for pending judge cards and
  // gate on tree changes HERE (planRound stays pure — no git/DB side effects).
  for (const c of changes) {
    const reviews = reviewsOf(c.changeId);
    const judgeTaskIds = new Set([
      ...(c.blockedJudgement ?? []).map((t) => t.taskId),
      ...(c.cards ?? [])
        .filter((t) => (t.kind === "review" || t.kind === "verify") && !t.taskId.endsWith("--merge") && t.status !== "done")
        .map((t) => t.taskId),
    ]);
    for (const taskId of judgeTaskIds) {
      const s = verdictStreak({ reviews, taskId });
      if (s.streak < 2) continue;
      c.streak = {
        taskId,
        verdict: s.verdict,
        count: s.streak,
        firstAt: s.firstAt,
        lastAt: s.lastAt,
        treeChangedSince: treeChangedSince(c.changeId, s.firstAt, { repo: c.repo ?? REPO }),
        // b7 20:10 2026-12-13: the escalation contract is "N identical verdicts
        // on an UNCHANGED tree with judge work pending → stop burning lanes".
        // It must not fire before a rework has EVER been attempted: measured
        // add-worktree-lifecycle/judge-verdict-idempotency — their 2× block
        // rows pre-dated the stale-blocked-implement rescue, so escalate
        // intercepted every rework round and the implement cards stayed
        // blocked forever (the exact deadlock the rescue was built to break).
        // A change with zero audited force_redo rows gets one rework first.
        reworkAttempted: (() => {
          try {
            const prefix = `bl-${c.changeId}--`;
            return forcedRedoTaskIdsOf().some((t) => t.startsWith(prefix));
          } catch { return false; }
        })(),
      };
      c.judgementPending = true;
      break;
    }
  }
  // tide-legacy-card-supersede 1.1: inspect --apply heals superseded legacy
  // cards to cancelled (D1/D2). Until that heal lands, drive must not treat
  // such a card as live work — 15 stock cards were pinning their changes
  // "busy" forever (needs=[] ⇒ guard 1.2 never fires, lane dies in seconds).
  // Same predicate as the heal, reused verbatim. Sibling evidence is read
  // from the FULL ledger: done split rows don't appear in the pending filter,
  // yet the spec says they still supersede the old delivery shape.
  for (const c of changes) {
    const legacyId = `bl-${c.changeId}`;
    const legacyShaped = (c.cards ?? []).some((t) => t.taskId === legacyId) || (c.implementIds ?? []).includes(legacyId);
    if (!legacyShaped) continue;
    const ledgerIds = sql(`SELECT task_id FROM task_ledger WHERE change_id='${c.changeId.replace(/'/g, "''")}'`).map((l) => l.split("|")[0]);
    applyLegacySupersedeFilter(c, ledgerIds);
  }
  const { launch, skip } = planRound({ changes, rework: reworkMode, inlineRework, firstDispatch: firstDispatchMode, steward: stewardMode });
  // Escalations are side effects (event + human line), never lane launches.
  const escalations = launch.filter((p) => p.mode === "escalate");
  const dispatchable = launch.filter((p) => p.mode !== "escalate");
  for (const p of escalations) {
    const { taskId, verdict, streak } = p.escalate;
    const written = writeEscalation({ taskId, verdict, streak });
    // --json = ONE machine-read document on stdout; human lines ride stderr
    // (same contract as the summary/suggestions lines below). The escalate
    // line used to console.log on stdout and broke JSON.parse(--json output)
    // whenever any change was escalated.
    (asJson ? console.error : console.log)(`[escalate] change=${p.changeId} task=${taskId} verdict=${verdict} streak=${streak} — tree unchanged since first block${written ? "" : " (already logged or dry-run)"}`);
  }
  // Cross-change ordering: mode first, then the change's expedite priority
  // (tide prioritize), then pending count — see rankDispatchable.
  const pendingOf = new Map(changes.map((c) => [c.changeId, (c.cards ?? []).length]));
  // Last-launched per change: newest transition/claim/settle event on its
  // cards. NOT task.created — registration fires once, so every old change
  // would look equally starved and aging would sort nothing (first version's
  // bug, caught on a dry-run). Missing = never launched = maximally starved.
  const lastLaunchedOf = new Map();
  try {
    for (const line of sql(
      `SELECT change_id || char(9) || MAX(at) FROM task_events e
         JOIN task_ledger t ON t.task_id = e.task_id
        WHERE e.kind IN ('task.transition','task.claimed','task.settled') AND t.change_id IS NOT NULL GROUP BY t.change_id`,
    )) {
      // TAB separator, not char(31): the sqlite3 CLI renders control chars as
      // their caret notation (char(31) arrives as the two bytes "^_"), so a
      // char(31) split NEVER matched and every change read as "never launched"
      // — aging became a constant and the pending-count tiebreak gave the top
      // slice to the MOST-blocked changes (inverted incentive; measured
      // 2026-12-14: three 9-37h-starved cards lost every round). Change ids
      // cannot contain a tab; verified through the CLI, not a library.
      const [cid, at] = line.split("\t");
      lastLaunchedOf.set(cid, Number(at) || 0);
    }
  } catch { /* probe failure = pre-aging order */ }
  const ranked = rankDispatchable(dispatchable, { pendingOf, lastLaunchedOf });
  dispatchable.length = 0;
  dispatchable.push(...ranked);

  // ── Coordinator scheduling (tide-coordinator-scheduling 1.2 接线) ──────────
  // 病：排期是 rankDispatchable 的纯机械排序。两开关都关时不读计划、不进任何
  // 新分支——这就是「回滚字节等价」的负例面。接管只重排 ranked 链表（计划内项
  // 按计划序前置、计划外垫后），后面的过滤/切片原样沿用；影子比较的基准是
  // 「机械 top-slice」（sliceRound 切出的 planned），不是全量 ranked——计划只
  // 排本拍能发的批，拿全量比一致率结构性恒 0，A2 的「一致率达标」永远触发不了。
  const scheduleAuthority = scheduleAuthorityOf(process.env);
  const scheduleShadowOn = scheduleShadowEnabled(process.env);
  const schedulePlanRead = scheduleShadowOn || scheduleAuthority === "coordinator"
    ? (() => {
      const read = readSchedulePlan(schedulePlanPathOf(process.env));
      if (read.error) console.error(`tide drive: schedule plan unreadable — ${read.error}`);
      return read;
    })()
    : { present: false, proposed: null, error: null };
  if (scheduleAuthority === "coordinator") {
    const applied = applyScheduleAuthority({ ranked: dispatchable, plan: schedulePlanRead.present ? schedulePlanRead.proposed : null });
    if (!applied.applied) {
      console.warn(`tide drive: schedule authority=coordinator without an admissible plan — mechanical order kept${applied.reason ? ` (${applied.reason})` : ""}`);
    } else {
      dispatchable.length = 0;
      dispatchable.push(...applied.ranked);
      console.log(`tide drive: schedule authority=coordinator — launch order from plan ${schedulePlanPathOf(process.env)}`);
    }
  }

  // tide-intra-change-parallel-wiring 1.1：change 级 in-flight 守卫已移除。
  // 同 change 的白名单不相交卡允许并行（批内选卡在 run-backlog/claimTask 按
  // 卡判、并发上限取 policy）；计划按 change 发布仍由 claim 文件去重，重复
  // 领到的 lane 会被 claimTask 的卡级闸具名拒绝，不会写同一个文件。
  const filtered = [];
  const heldBack = [];
  for (const p of dispatchable) {
    // Build-time preflight (see planBuildableOf): a refused plan is this
    // round's skip, never a lane that dies after createWave. PG 行随行传入，
    // 仅 PG 立案 / 旧文件缺失不必等渲染落盘即可 buildable。
    const buildable = planBuildableOf(p.changeId, { repo: p.repo ?? REPO, allowArchived: stewardMode, pgRow: pgRowById.get(p.changeId) ?? null });
    if (!buildable.ok) heldBack.push({ changeId: p.changeId, reason: `unbuildable: ${buildable.reason}` });
    else filtered.push(p);
  }
  const live = liveCount();
  // Plan-gap rescue is a mechanism-health action (same class as rework and
  // ignition, user's 12-12 ruling): a change deadlocked on a row `admit` will
  // never see must not queue behind pool capacity — measured 19:20 2026-12-13,
  // three changes starved at free=0 for 10+ hours. Rescue launches alone are
  // exempt from the pool ceiling; ordinary pool work still respects it.
  // Reserved slots (b7 12-12 22:35 L3): pool lanes saturated maxLive for hours
  // while 22 merge cards starved — steward/rework were capped by the same
  // ceiling, so the critical path never got a slot. Merge/rework are always
  // entitled to the full ceiling; the pool stops TIDE_RESERVED_SLOTS short.
  const RESERVED = (() => {
    // Ignition is a mechanism health action (like rework), not capacity
    // expansion: exempt it too, or never-registered changes starve forever
    // while live sits at max (b7 23:20 measured: carrier idle 50+ min).
    if (stewardMode || reworkMode || firstDispatchMode) return 0;
    // 2026-12-20 #42：pull/manual 的计划发布包含 planned + capacityDeferred
    // （全量 ranked），RESERVED 只影响 push 的直起 lane 切片，却要在每拍对
    // 50+ merge change 逐个 spawn `tide admit`（实测单次 12-23s，直接跑满
    // 420s 而写不出 pull-plan）。pull/manual 下直接免掉这段扫描。
    if (dispatchStrategy.name === "pull" || dispatchStrategy.name === "manual") return 0;
    const v = Number(process.env.TIDE_RESERVED_SLOTS);
    const max = Number.isFinite(v) && v >= 0 ? v : 2;
    // Bill by ADMISSIBLE merge cards, not waiting ones (调度岗 12-12 首轮巡检
    // 缺口 3：36 张 merge 等待但 0 张可合时，预留的 2 槽保护的是 0 张卡，
    // 白扣 20% 产能)。admit is a read-only CLI call per change; the steward
    // round would pay it anyway.
    const mergeChanges = sql(
      "SELECT DISTINCT change_id FROM task_ledger WHERE task_id LIKE '%--merge' AND status IN ('ready','offered','queued') AND change_id IS NOT NULL",
    );
    // 2026-12-20 measured: this loop spawns one `tide admit` subprocess per
    // pending merge change EVERY 15s drive tick (1.75-4.44s each, 50+ changes →
    // 90-230s/tick), single-handedly outliving the pump beat and starving the
    // planner. The count only decides whether to hold back at most 2 slots, so
    // cache it briefly; keyed by the merge-change set so a new merge card
    // recomputes immediately. Dry-run stays uncached (tests/fixture probes).
    const mergeKey = mergeChanges.map((c) => c.trim()).sort().join(",");
    const stamp = path.join(os.homedir(), ".facet", "dispatch", "reserved-admissible.json");
    const ttlMs = Number(process.env.TIDE_RESERVED_RECOMPUTE_MS || 120_000);
    let admissible = null;
    try {
      const c = JSON.parse(readFileSync(stamp, "utf8"));
      if (c && c.key === mergeKey && Number.isFinite(c.count) && Date.now() - Number(c.at) < ttlMs) admissible = Number(c.count);
    } catch { /* no cache yet */ }
    if (admissible == null) {
      admissible = 0;
      for (const cid of mergeChanges) {
        try {
          const out = execFileSync("node", [path.join(CODE_ROOT, "scripts", "tide.mjs"), "admit", "--change", cid.trim(), "--db", DB], { encoding: "utf8" });
          if (out.includes("— 可合")) admissible += 1;
        } catch { /* not admissible */ }
      }
      if (!dryRun) {
        try {
          mkdirSync(path.dirname(stamp), { recursive: true });
          writeFileSync(stamp, JSON.stringify({ at: Date.now(), key: mergeKey, count: admissible }));
        } catch { /* cache is best-effort */ }
      }
    }
    return Math.min(max, admissible);
  })();
  // 缺省与 SESSION_BUDGET_DEFAULTS 同源（24）：手跑 drive 不带 env 时曾按 10 算
  // ceiling → free=1、49 个 change 排队（2026-12-16 07:47 实测虚惊）；两处缺省
  // 不一致 = 同一台机器两个并发观。
  const { sessionBudgetLimits } = await import("../lib/wave-ledger.js");
  const maxLiveDefault = sessionBudgetLimits().maxLive;
  const ceiling = Math.max(0, Number(process.env.TIDE_SESSION_MAX_LIVE || maxLiveDefault) - live - RESERVED);
  // Target aims the pool back up; free-to-ceiling bounds it; --limit caps the round.
  // Steward/rework ignore the pool target — a reserve slot freed up is theirs to take.
  const want = stewardMode || reworkMode || firstDispatchMode ? ceiling : laneTarget != null ? Math.max(0, laneTarget - live) : ceiling;
  // Rescue launches bypass the pool ceiling (see hasRescue above); normal
  // pool work is still capped by free slots. The slice itself is the pure
  // sliceRound so the "rework ranks first" contract is judged on what launches.
  const free = Math.min(ceiling, want);
  const rampTick = process.env.TIDE_LAUNCH_TICK;
  const rampCap = restartRampCapForTick(rampTick, process.env);
  const sliced = sliceRound({ ranked: filtered, limit, free });
  const ramped = applyRestartRampToPlan({ planned: sliced.planned, deferred: sliced.capacityDeferred, cap: rampCap, tick: rampTick });
  const planned = ramped.planned;
  const capacityDeferred = ramped.deferred;
  const rampSkips = ramped.rampSkips;
  // ── 领取制计划发布（2026-12-16, 用户：「槽位相当于是领取任务」）─────────────
  // PULL 模式下槽位 worker 不靠本进程 spawn：本拍把「所有够格可领的」写进计划
  // 文件（含被 sliceRound 切掉的 capacityDeferred——它们只是没赶上本拍名额，
  // 不是没活），常驻槽位各自原子领取。计划文件在 drive 里合并（新压旧、TTL）。
  try {
    if (dispatchStrategy.publishesPlan && !dryRun) {
      const { mergePlan } = await import("./lib/pull-plan.mjs");
      const planPath = dispatchPlanPath();
      const nowMs = Date.now();
      let prev = [];
      try { prev = JSON.parse(readFileSync(planPath, "utf8")).entries ?? []; } catch { /* first beat */ }
      const planEntryOf = (p) => {
        const { reason: _deferReason, ...rest } = p;
        return {
          ...rest,
          mode: rest.mode ?? "pool",
          priority: rest.priority ?? 0,
          at: nowMs,
          repo: repoOf(p.changeId),
        };
      };
      const baseNext = [
        // `repo` rides the entry so the slot worker can build the lane INSIDE
        // the change's owning repo (satellite-repo-dispatch 2.1). Without it the
        // worker assumed every change lives in paas-tide and a deploy-repo
        // change got a `paas-tide-drive-*` tree whose change dir does not exist
        // — the runner degraded to the legacy placeholder triple every tick
        // (measured 2026-12-18: logto-manifest-in-infra regenerated 3×).
        // Both planned and capacityDeferred entries keep their full launch shape
        // (redo/planGaps/mode) — with live full, only capacityDeferred is left
        // and dropping redo there broke every rework round.
        ...planned.map(planEntryOf),
        ...capacityDeferred.map(planEntryOf),
      ];
      // 1.3：pull-plan 条目 mode 由 PG phase + 卡面状态派生，不再由单一的
      // change-level mode 开关决定整条计划（stewardMode/firstDispatchMode/
      // reworkMode 只保留为旧回滚面，不参与 mode 判定）。
      let driveStoriesById = new Map();
      try { driveStoriesById = storyMapOfBlueprints(loadBlueprints(REPO)); } catch { /* direction gate best-effort; disposition still enforced */ }
      const pgDerived = pgChangeRows.length > 0
        ? buildPullPlanFromPg({
          changes: pgChangeRows,
          cardsByChange: new Map(changes.map((c) => [c.changeId, c.cards ?? []])),
          repoOf: (id) => repoOf(id),
          priorityOf: (id) => changes.find((c) => c.changeId === id)?.priority ?? 0,
          admitOkOf: (id) => changes.find((c) => c.changeId === id)?.admitOk === true,
          planGapsOf: (id) => changes.find((c) => c.changeId === id)?.planGaps ?? [],
          envGatedOnlyOf: (id) => changes.find((c) => c.changeId === id)?.envGatedOnly === true,
          storyGateOf: (_id, row) => directionStoryGate(row, driveStoriesById),
          now: nowMs,
        })
        : { entries: [], skipped: [] };
      const derivedById = new Map(pgDerived.entries.map((e) => [e.changeId, e]));
      const directionAllowed = (changeId) => {
        const row = pgRowById.get(changeId);
        if (!row) return true;
        if (isBlockingDisposition(row.disposition)) return false;
        return directionStoryGate(row, driveStoriesById).ok;
      };
      let next = baseNext.filter((e) => directionAllowed(e.changeId)).map((e) => {
        const d = derivedById.get(e.changeId);
        if (!d) return e;
        return {
          ...e,
          mode: d.mode,
          ...(d.redo ? { redo: d.redo } : {}),
          ...(d.planGaps ? { planGaps: d.planGaps } : {}),
          ...(d.flowId ? {
            flowId: d.flowId,
            flowVersion: d.flowVersion,
            flowSelection: d.flowSelection,
            ...(d.flowNode ? { flowNode: d.flowNode } : {}),
            ...(d.ownerRole ? { ownerRole: d.ownerRole } : {}),
            ...(d.releaseCondition ? { releaseCondition: d.releaseCondition } : {}),
          } : {}),
        };
      });
      const inRound = new Set(changes.map((c) => c.changeId));
      for (const d of pgDerived.entries) {
        if (next.some((e) => e.changeId === d.changeId)) continue;
        // 仅 PG 行（零台账卡）在点火拍 / 本拍候选清单里也直接产出条目。
        if (firstDispatchMode || inRound.has(d.changeId)) next.push(planEntryOf({ ...d, repo: d.repo ?? repoOf(d.changeId) }));
      }
      if (rampCap != null) {
        const rampChangeIds = new Set(rampSkips.map((p) => p.changeId));
        next = next.filter((e) => !rampChangeIds.has(e.changeId));
        if (next.length > rampCap) {
          const extra = next.slice(rampCap);
          next = next.slice(0, rampCap);
          capacityDeferred.push(...extra.map((e) => ({
            ...e,
            reason: `restart_ramp: launcher tick ${rampTick} cap ${rampCap} (first beats after restart)`,
          })));
        }
      }
      const ownedModes = [...new Set([
        ...(stewardMode ? ["steward"]
          : firstDispatchMode ? ["first_dispatch"]
            : reworkMode ? ["rework"]
              : ["pool", "rework"]),
        ...next.map((e) => e.mode).filter(Boolean),
      ])];
      const entries = mergePlan(prev, next, { now: nowMs, replaceModes: ownedModes });
      mkdirSync(path.dirname(planPath), { recursive: true });
      writeFileSync(planPath, JSON.stringify({ updatedAt: nowMs, entries }, null, 1));
    }
  } catch (e) {
    console.error(`tide drive: pull-plan write failed (best-effort): ${e?.message ?? e}`);
  }
  // 影子比较的机械基准 = 本拍 top-slice（见上方接线注释：全量 ranked 会让一致率
  // 结构性恒 0）。detail 不含时间，泵每 15s 一拍靠 detail 去重不刷屏。
  if (scheduleShadowOn) {
    const ev = scheduleShadowEventOf({ mechanical: planned.map((p) => p.changeId), proposed: schedulePlanRead.proposed, planPresent: schedulePlanRead.present });
    if (dryRun) {
      console.log(`tide drive: schedule.shadow (dry-run, not written) — ${ev.detail}`);
    } else {
      try {
        sqlExec(buildScheduleShadowInsert({ detail: ev.detail, pg: isPgBackend() }));
      } catch (e) {
        console.warn(`tide drive: schedule.shadow write failed (best-effort): ${e.message}`);
      }
    }
    if (schedulePlanRead.present) {
      const line = `tide drive: schedule shadow — agreement ${(ev.comparison.agreementRate * 100).toFixed(0)}% (agree ${ev.comparison.agree}, disagree ${ev.comparison.disagree.length})`;
      if (asJson) console.error(dryRun ? `${line} [dry-run]` : line);
      else console.log(dryRun ? `${line} [dry-run]` : line);
    }
  }

  // ── Shadow mode compare (tide-task-pool 1.2): dual-run ──────────────────
  // The legacy plan is compared against the pool projection READ-ONLY. The
  // pool side never writes; this is the 24h dual-run switch (design §D5).
  if (shadowMode && !stewardMode && !reworkMode && !firstDispatchMode) {
    try {
      const poolFace = await syncTaskPool({ readOnly: true, quiet: true });
      const legacyChanges = new Set(planned.map((p) => p.changeId));
      const poolChanges = new Set((poolFace?.rows ?? []).map((r) => r.changeId));
      const newPoolOnly = [...poolChanges].filter((c) => !legacyChanges.has(c));
      (asJson ? console.error : console.log)(
        `tide drive (shadow): legacy=${planned.length} lane(s) across ${legacyChanges.size} change(s) | pool=${poolFace?.rows?.length ?? 0} task(s) across ${poolChanges.size} change(s)`
        + (newPoolOnly.length ? ` | pool-only: ${newPoolOnly.join(", ")}` : ""),
      );
    } catch (e) {
      console.error(`tide drive (shadow): pool projection failed (legacy still ran): ${e.message}`);
    }
  }

  const harness = await harnessForRound();

  // ── Batch dispatch (tide-batch-dispatch 1.2 派发接线) ─────────────────────
  // planned[] 保持逐 change 形状（负例：TIDE_BATCH_DISPATCH=0 时与切批前逐项
  // {changeId,mode,priority} 逐值相等，由 planDispatchBatches 原样返回保证）；
  // batches 是批 lane 的派发计划——每批一次 lane 调用，--changes 带批内全部
  // change，批 harness 来自 batchHarnessOf（卡级 declared 优先）。
  const batchEnabled = batchDispatchEnabled(process.env);
  const batchMax = (() => {
    const n = Number(process.env.TIDE_BATCH_MAX);
    return Number.isFinite(n) && n > 1 ? Math.floor(n) : 5;
  })();
  const cardsByChange = new Map();
  if (batchEnabled) {
    for (const p of planned) {
      // 2026-12-17：rework 也聚批（用户裁决「一个会话处理一个问题域的 rework」）。
      if (p.mode !== "pool" && p.mode !== "rework") continue;
      cardsByChange.set(p.changeId, batchableCardsOf(p.changeId));
    }
  }
  // 策略过滤：交给领取方的 mode 不在本进程 spawn（hybrid 下 push 仍管
  // first_dispatch/steward；pull 下本进程一个都不起）。
  const pushPlanned = pushPlannedOf(dispatchStrategy, planned);
  const { launches: laneLaunches, batches } = planDispatchBatches({
    // 策略过滤：交给领取方的 mode 不在这里 spawn（hybrid 下 push 仍管
    // first_dispatch/steward；pull 下本进程一个都不起）。push（缺省）下
    // handles 含全部 mode，planned 原样——字节等价。
    launches: pushPlanned,
    cardsByChange,
    enabled: batchEnabled,
    maxBatchSize: batchMax,
    // 2026-12-19：批缺省 harness = 配置优先序首位（默认 doubao）。
    defaultBatchHarness: harness,
  });

  // ── Proposal suggestions: blueprint gap scan + open findings ───────────────
  // (add-blueprint-gap-scan + add-findings-capture-loop 1.3)
  // Runs every drive round: merges unconsumed archive findings into the same
  // drive.proposal_suggestions wave_event as the blueprint gaps (one writer,
  // one event, design D5). Best-effort — failures don't block dispatch. The
  // launcher pumps every 15s, so an unchanged list prints nothing (review 2.1
  // should-fix 1) and writes nothing; --dry-run only prints.
  let suggestions = { gaps: [], covered: [], claimed: [], depthGaps: [], storyGaps: [], findings: [], changed: false, wrote: false, degraded: [] };
  try {
    suggestions = await emitProposalSuggestions({
      repo: REPO,
      db: DB,
      dryRun,
      // Fourth axis needs the board read; injected so the pure emit path stays
      // offline (the board pulls the ledger's native sqlite addon).
      boardScan,
      // --json means stdout is ONE machine-read document; human lines ride
      // stderr in json mode so JSON.parse(stdout) keeps working.
      log: asJson ? (...args) => console.error(...args) : (...args) => console.log(...args),
    });
  } catch (e) {
    console.warn(`tide drive: proposal suggestions failed (best-effort): ${e?.message ?? e}`);
  }

  // ── Eval snapshot + regression alarm (tide-eval-baseline 1.3) ──────────────
  // 每拍末尾 best-effort：间隔守卫 → 快照 → 对基线出 worse 告警。本轮没有
  // 任何派发（planned=0）也照跑——快照是「日桶」读数，不该只在有活时写。
  // 失败只 warn（spec：不得影响本轮既有输出与派发）。
  let evalRound = { wrote: false, skipped: true, reason: dryRun ? "dry-run" : null, alarms: [] };
  if (!dryRun) {
    try {
      evalRound = evalSnapshotPatrol({
        dbFile: DB,
        now: Date.now(),
        // --json 时 stdout 是一份机读文档：[eval] 行走 stderr（同 role-quality）。
        log: asJson ? (line) => console.error(line) : (line) => console.log(line),
      });
    } catch (e) {
      console.warn(`tide drive: eval snapshot failed (best-effort): ${e?.message ?? e}`);
    }
  }
  const evalSummary = {
    wrote: Boolean(evalRound.wrote),
    skipped: Boolean(evalRound.skipped),
    reason: evalRound.reason ?? null,
    bucket: evalRound.bucket ?? null,
    alarms: (evalRound.alarms ?? []).map((row) => row.id),
    error: evalRound.error ?? null,
  };

  if (asJson) {
    console.log(JSON.stringify({ db: DB, stewardMode, harness, batchEnabled, free, planned, batches, skipped: [...skip, ...ghostSkips, ...heldBack, ...ignitionSkips, ...satelliteSkips, ...capacityDeferred], dryRun, eval: evalSummary, suggestions: { gaps: suggestions.gaps, findings: suggestions.findings } }, null, 2));
  } else {
    console.log(`tide drive${stewardMode ? " (steward)" : ""}${reworkMode ? " (rework)" : ""}${firstDispatchMode ? " (first-dispatch)" : ""}: ${planned.length} launch(es), ${skip.length + ghostSkips.length + heldBack.length + ignitionSkips.length + satelliteSkips.length} skip(s), free=${free}, harness=${harness} (per-card tiering in lane)${batchEnabled ? `, batch=${batches.length}` : ", batch=off"}${dryRun ? " [dry-run]" : ""}`);
    for (const p of planned) console.log(launchLineOf(p) + (p.repo && p.repo !== REPO ? ` [${p.repo}]` : ""));
    for (const b of batches) console.log(`  ⇉ batch ${b.changes.join(",")} (${b.harness} via ${b.via})`);
    for (const s of [...skip, ...ghostSkips, ...heldBack, ...ignitionSkips, ...satelliteSkips, ...capacityDeferred]) console.log(`  ⊘ ${s.changeId}: ${s.reason}`);
  }

  // 早退在 gap scan 之后（2026-12-16 修回原位：我接策略时把它挪到 scan 前，
  // `--limit 0` 的 fixture 轮永远到不了 gap scan，test-blueprint-gap-scan 全红）。
  if (dryRun || pushPlanned.length === 0) return 0;

  const allChangeIds = changes.map((c) => c.changeId);
  // branch → worktree path, straight from git (see laneWorktreeFor's 2026-12-16 note).
  const branchPathOf = readWorktreeBranchMap(REPO);
  for (const p of laneLaunches) {
    // Lossless slug (see laneWorktreeFor): date-suffixed changes must not share
    // a worktree; an unambiguous legacy dir with in-flight WIP is still reused.
    // A satellite change's lane is built INSIDE its owning repo (2.1): the
    // worktree, the branch, and the node_modules link all follow repoOf().
    const repoBase = repoOf(p.changeId);
    const { slug, wt: plannedWt } = laneWorktreeFor({ changeId: p.changeId, changeIds: allChangeIds, exists: existsSync, branchPathOf, repoBase });
    const ensured = ensureLaneWorktree({ changeId: p.changeId, wt: plannedWt, repoBase });
    if (!ensured.ok) {
      console.error(`tide drive: ✗ skip ${p.changeId} — managed worktree unavailable (${ensured.code ?? "create_failed"}): ${String(ensured.error ?? "").split("\n")[0]}`);
      continue;
    }
    const wt = ensured.path;
    const baseArgs = ["scripts/tide-run-backlog.mjs", "--changes", p.changeId];
    if (p.mode === "steward") baseArgs.push("--role", "steward");
    // rework: force-redo every implement card so the completed rounds re-run
    // against the new review verdict (audited: task.forced_redo events).
    if (p.mode === "rework") for (const tid of p.redo ?? []) baseArgs.push("--force-redo", tid);
    // Unique fleet per launch (12-12 19:05 user): a fixed fleet name meant a
    // dead lane's open wave blocked every future launch of the same change
    // ("fleet already has an open wave", 8× on one change). Concurrency safety
    // now rides the in-flight guard above, not the fleet name.
    const fleetTag = Date.now().toString(36).slice(-5);
    const laneArgs = [...baseArgs,
      // steward used to be pinned to doubao here (pre-tiering leftover); the
      // merge card's role=tide-steward now resolves through rolePrefs inside
      // the lane, so every lane takes the round harness.
      "--harness", harness,
      "--fleet", `drive-${p.mode}-${slug}-${fleetTag}`, "--repo", wt, "--cwd", wt, "--allow-in-flight"];
    spawnLane({ laneArgs, wt, slug, label: p.changeId });
  }
  for (const b of batches) {
    // 批的工作树按批内第一个 change 命名；slug 只是工作树目录名，批的
    // --changes 由 batchChangesArg 带全（runner 已支持 a,b,c）。
    // Satellite coverage (2026-12-17): the single-change lane above passes
    // repoBase (satellite 2.1), but this batch path did not — a satellite
    // batch built its tree under the paas-tide prefix, the change dir did not
    // exist there, and the runner degraded to legacy placeholder rows
    // (measured: memory-bench-poison-baseline --review/--verify). A batch is
    // same-repo by construction (batchPlanOf groups by repo), so the first
    // change's repo is the whole batch's repo.
    const batchRepoBase = repoOf(b.changes[0]);
    const { slug, wt: plannedWt } = laneWorktreeFor({ changeId: b.changes[0], changeIds: allChangeIds, exists: existsSync, branchPathOf, repoBase: batchRepoBase });
    const ensured = ensureLaneWorktree({ changeId: b.changes[0], wt: plannedWt, repoBase: batchRepoBase });
    if (!ensured.ok) {
      console.error(`tide drive: ✗ skip batch ${b.changes.join(",")} — managed worktree unavailable (${ensured.code ?? "create_failed"}): ${String(ensured.error ?? "").split("\n")[0]}`);
      continue;
    }
    const wt = ensured.path;
    const laneArgs = batchLaneArgs(b, { harness, wt, slug, fleetTag: Date.now().toString(36).slice(-5) });
    spawnLane({ laneArgs, wt, slug, label: `batch ${b.changes.join(",")} (${b.harness})` });
  }
  return 0;
}

// 每轮只 fetch 一次 origin/main（2026-12-16）：16 个 lane 各 fetch 一次 = 16 次
// 并发打同一 remote，单拍 74s CPU。drive 是单进程单轮，进程级标志足够。
let _originMainFetchedAt = 0;
const ORIGIN_FRESH_MS = Number(process.env.TIDE_ORIGIN_FRESH_MS || 90_000);
function originMainFresh() {
  return Date.now() - _originMainFetchedAt < ORIGIN_FRESH_MS;
}
function markOriginMainFresh() {
  _originMainFetchedAt = Date.now();
}

// Worktree 准备：给 lane 用的独立工作树（缺则从当前分支新建；在则 fetch+merge
// 到最新，分叉工作树保留自身交付历史）。整段搬自原派发循环（G12 家族三连修），
// 普通 lane 与批 lane 共用。
function ensureLaneWorktree({ changeId, wt, repoBase = REPO }) {
  if (!existsSync(wt)) {
    // tide-worktree-ownership 1.1: 新树必须经登记表创建；返回的托管路径替代旧派生路径。
    const res = ensureManagedWorktree({
      changeId,
      repoBase,
      root: defaultWorktreeRoot(),
      linkNodeModulesFrom: repoBase,
    });
    if (!res.ok) {
      console.error(`tide drive: ✗ worktree for ${changeId} could not be registered/created (${res.code}): ${String(res.error ?? res.code).split("\n")[0]}`);
      return { ok: false, code: res.code, error: res.error };
    }
    return { ok: true, path: res.path, created: res.created, entry: res.entry };
  }
  // G12 family (12-12 19:05): a worktree pinned at an old commit runs OLD
  // code — the F36 initialize fix was in main while every relauched lane
  // still died on the 30s timeout. Fast-forward to the current branch
  // before spawning; a diverged worktree (own delivery commits) keeps its
  // history and the lane reports honestly.
  // Runtime-written tracked file: facet chat rewrites `.facet-acp-sessions.json`
  // on EVERY lane run, so the worktree is permanently dirty and the merge below
  // fails forever — the lane then runs PINNED OLD CODE (measured 2026-12-15
  // 08:15: equip-skill-structure worktree 27 commits behind carried a stale
  // tide-drive.mjs that reverted roleQualityPatrol). Stash it across the merge.
  const RUNTIME_TRACKED = [".facet-acp-sessions.json"];
  const dirtyRuntime = RUNTIME_TRACKED.filter((f) => {
    try {
      execFileSync("git", ["-C", wt, "diff", "--quiet", "--", f], { stdio: "ignore", timeout: 10_000 });
      return false;
    } catch { return true; }
  });
  if (dirtyRuntime.length) {
    try { execFileSync("git", ["-C", wt, "stash", "push", "-q", "-m", "lane-runtime-files", "--", ...dirtyRuntime], { stdio: "ignore", timeout: 30_000 }); } catch { /* best effort */ }
  }
  try {
    // 2026-12-16 性能修复：原先每个 lane 启动前都 fetch 一次（16 lane = 16 次
    // 并发 fetch 同一 remote，单拍烧 74s CPU 且零业务输出）。改为每轮 fetch
    // 一次（main() 开头的 refreshOriginMain），这里只在 ref 缺失时补一次。
    if (!originMainFresh()) {
      execFileSync("git", ["-C", wt, "fetch", "origin", "main", "-q"], { stdio: "ignore", timeout: 60_000 });
      markOriginMainFresh();
    }
    // Real merge, not ff-only (12-13 21:05): a lane branch carrying its own
    // delivery commits DIVERGES by design, so ff-only always failed and the
    // lane kept running the worktree's OLD tide-run-backlog.mjs — the model
    // fix was in main while every relaunched lane still died on it.
    const mergeOnce = () => execFileSync("git", ["-C", wt, "merge", "origin/main", "--no-edit", "-q"], { stdio: "ignore", timeout: 120_000 });
    try {
      mergeOnce();
    } catch {
      // Untracked-collision form (12-13 23:08): the collector already put
      // this change's dir in main, so the worktree's untracked copy blocks
      // the merge ("would be overwritten"). Remove ONLY the untracked files
      // that main already has (identical role) — files main does NOT have
      // are the lane's uncollected products and must survive (a blanket
      // clean -fd of the dir would delete notes no one collected).
      const dir = `openspec/changes/${changeId}/`;
      const untracked = execFileSync("git", ["-C", wt, "status", "--porcelain", "--", dir], { encoding: "utf8", timeout: 30_000 })
        .split("\n").filter((l) => l.startsWith("?? ")).map((l) => l.slice(3).trim()).filter(Boolean);
      for (const f of untracked) {
        let inMain = false;
        try { execFileSync("git", ["-C", wt, "cat-file", "-e", `origin/main:${f}`], { stdio: "ignore", timeout: 10_000 }); inMain = true; } catch { /* not in main */ }
        if (inMain) { try { execFileSync("git", ["-C", wt, "clean", "-fdq", "--", f], { stdio: "ignore", timeout: 10_000 }); } catch { /* best effort */ } }
      }
      mergeOnce();
    }
  } catch {
    // LOUD (12-13 01:10): a dirty/diverged worktree silently pinned every
    // lane to its old commit for hours — the tiering fix was in main while
    // 3.1 kept running pinned doubao code (G12 family, second visit).
    // The lane still runs (its delivery commits may matter), but the
    // staleness must be visible in the drive log and the plan output.
    const behind = (() => {
      try { return execFileSync("git", ["-C", wt, "rev-list", "--count", "HEAD..origin/main"], { encoding: "utf8", timeout: 30_000 }).trim(); } catch { return "?"; }
    })();
    console.error(`tide drive: ⚠ worktree ${wt} NOT fast-forwarded (behind ${behind} commit(s)) — the lane runs PINNED OLD CODE. Fix: preserve its dirty files on a branch and reset --hard origin/main.`);
  }
  // 已存在的树（含历史未登记树）只读复用，绝不自动获得回收资格。
  return { ok: true, path: wt, reused: true };
}

function spawnLane({ laneArgs, wt, slug, label }) {
  const log = openSync(`/tmp/drive-${slug}.log`, "a");
  // Budget env must ride the CHILD explicitly: the runner reads
  // sessionBudgetLimits() from its own process env, and a launcher missing
  // TIDE_SESSION_MAX_LIVE silently falls back to 7 (measured 12-12: pilot
  // refused at max-live-sessions while the plane allowed 10).
  const childEnv = {
    ...process.env,
    TIDE_SESSION_MAX_LIVE: process.env.TIDE_SESSION_MAX_LIVE || "10",
    TIDE_SESSION_MAX_PER_HOUR: process.env.TIDE_SESSION_MAX_PER_HOUR || "40",
  };
  // Lane code comes from the MAIN tree, the worktree is only the workspace:
  // a diverged/dirty worktree copy of the runner silently runs old code
  // (G12 family). argv[0] is rewritten to the absolute main-tree script.
  const mainScript = path.join(CODE_ROOT, "scripts", "tide-run-backlog.mjs");
  const spawnArgs = laneArgs[0].endsWith("tide-run-backlog.mjs") ? [mainScript, ...laneArgs.slice(1)] : laneArgs;
  // A missing cwd makes spawn fail ASYNC (pid undefined, 0-byte log) while the
  // slice slot is already spent — check it first and report named (2026-12-16).
  if (!existsSync(wt)) {
    console.error(`tide drive: ✗ NOT launched ${label} — cwd ${wt} does not exist (worktree create refused; see the ✗ line above)`);
    return false;
  }
  const child = spawn("node", spawnArgs, { cwd: wt, detached: true, stdio: ["ignore", log, log], env: childEnv });
  child.on("error", (e) => console.error(`tide drive: ✗ lane ${label} spawn failed: ${e?.message ?? e}`));
  child.unref();
  console.log(`  ⚡ launched ${label} pid=${child.pid} log=/tmp/drive-${slug}.log`);
  return true;
}

// ── card-flow-pipeline rollback switches (design.md §Migration step 4 / task 4.1) ──
// Three features were added to the card flow: segment CONWIP permits, segment
// switch deferral, and resident segment workers. Each has a rollback switch;
// when all are on, behavior is byte-for-byte identical to the pre-change path.
// This is the rehearsal: flip the switches, prove parity with the legacy gate.

/** Four segments in flow order. Merge cards are kind='review' with `--merge` suffix. */
export const SEGMENTS = ["implement", "review", "verify", "merge"];

/** Default permits: sum 10 = default maxLive. */
export const DEFAULT_SEGMENT_PERMITS = Object.freeze({ implement: 4, review: 3, verify: 2, merge: 1 });

const ROLLBACK_ON = /^(1|true|yes|on)$/i;
const FEATURE_OFF = /^(0|off|false|no|none|disabled)$/i;

/**
 * Read rollback config from env. All features ON by default.
 * `TIDE_FLOW_ROLLBACK=1` turns all off; individual switches can also be set.
 * Mirrors `lib/segment-worker.js::segmentResidentEnabled` for the worker flag.
 */
export function flowRollbackConfig(env = process.env) {
  const allOff = ROLLBACK_ON.test(String(env?.TIDE_FLOW_ROLLBACK ?? "").trim());
  return {
    permitsOff: allOff || FEATURE_OFF.test(String(env?.TIDE_SEGMENT_PERMITS ?? "").trim()),
    suppressionOff: allOff || FEATURE_OFF.test(String(env?.TIDE_SEGMENT_SWITCH_SUPPRESS ?? "").trim()),
    workerPerCard: allOff || FEATURE_OFF.test(String(env?.TIDE_SEGMENT_RESIDENT ?? "").trim()),
  };
}

/**
 * Legacy global-only admission (pre-change behavior). Walks demand in segment
 * order, spending global free slots on the first segments it meets — the exact
 * `globalOnlyAdmit` from the reference kernel, ported here so the production
 * gate can be tested without importing from openspec/.
 */
export function legacyAdmit({ demand = {}, globalFree = 0 } = {}) {
  const admitted = [];
  const refused = [];
  for (const segment of SEGMENTS) {
    const n = Number(demand[segment]) || 0;
    for (let i = 0; i < n; i += 1) {
      if (admitted.length < globalFree) admitted.push({ segment, taskId: `${segment[0]}${i + 1}` });
      else refused.push({ segment, reason: "global_full", used: admitted.length, permits: globalFree });
    }
  }
  return { admitted, refused };
}

/**
 * Segment-aware admission with rollback support. Under rollback (permitsOff),
 * returns exactly what `globalOnlyAdmit` would — proving "回落即现行行为".
 */
export function flowAdmit({ demand = {}, permits = DEFAULT_SEGMENT_PERMITS, used = {}, globalFree = 0, env = process.env } = {}) {
  const rollback = flowRollbackConfig(env);
  if (rollback.permitsOff) return legacyAdmit({ demand, globalFree });

  const ent = {};
  for (const s of SEGMENTS) {
    const free = Math.max(0, (Number(permits[s]) || 0) - (Number(used[s]) || 0));
    ent[s] = Math.min(Number(demand[s]) || 0, free);
  }
  const admitted = [];
  const refused = [];
  const taken = Object.fromEntries(SEGMENTS.map((s) => [s, 0]));
  let progress = true;
  while (admitted.length < globalFree && progress) {
    progress = false;
    for (const s of SEGMENTS) {
      if (admitted.length >= globalFree) break;
      if (taken[s] >= ent[s]) continue;
      taken[s] += 1;
      admitted.push({ segment: s, taskId: `${s[0]}${taken[s]}` });
      progress = true;
    }
  }
  for (const s of SEGMENTS) {
    const leftover = (Number(demand[s]) || 0) - taken[s];
    if (leftover <= 0) continue;
    const free = Math.max(0, (Number(permits[s]) || 0) - (Number(used[s]) || 0) - taken[s]);
    refused.push({
      segment: s,
      reason: free === 0 ? "segment_full" : "global_full",
      used: Number(used[s]) || 0,
      permits: Number(permits[s]) || 0,
      leftover,
    });
  }
  return { admitted, refused };
}

// Exported for tests; run only when invoked as CLI.
const isMain = isScriptEntry("tide-drive.mjs", import.meta.url);
if (isMain) main().then((code) => process.exit(code ?? 0)).catch((e) => { console.error(e); process.exit(1); });
