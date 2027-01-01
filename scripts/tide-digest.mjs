#!/usr/bin/env node
// ── tide-digest: 一条命令回答「进展如何」，人读版 ≤30 行，AI 读 --json ────────
//
// WHY (2026-12-13, user): 「需要做一个方案，让人和 ai 都能很快的理解项目的进展，
// 现在显然做的不太好」. Answering that used to mean stitching five sources
// (`tide status` / `tide blueprint list` / reader logs / dashboard / a 224KB
// MORNING-BRIEFING). This is the one command面: four sections, same build for
// humans and agents.
//
// 四段 = 四种问题（design D2，判据各一个、不混）:
//   产品面    buildBoard() 的 kpis（与 dashboard stories 面同源，不自己数）
//   在做什么  task_ledger status=running，按 change 归组
//   卡在哪    blocked/ready 卡最近一次 task.gate 的 checks，按缺失项归类
//   需拍板    decisions.md 未勾选行
//
// 纯读面：不写库、不建新存储。规则本体在 scripts/lib/progress-digest.mjs
// （单测 scripts/lib/progress-digest.test.mjs），这里只做 IO。
//
// USAGE
//   tide digest [--json] [--full] [--db <file>] [--root <dir>]
// Exit: 0 = printed; 1 = 产品面判不出（蓝图读不了）; 2 = 台账缺失/读不了
//       —— 「判不出：台账缺失 <path>」，绝不输出全零的正常样子（spec 负例）。

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { buildBoard } from "./tide-blueprint.mjs";
import { isPgBackend } from "../lib/tide-sync-db.js";
import { openMetricsDb, showReport } from "./tide-metrics.mjs";
import {
  assembleDigest,
  countDelivered,
  gateMissingIds,
  latestGate,
  parseDecisions,
  renderDigest,
} from "./lib/progress-digest.mjs";

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(SELF_DIR, "..");
const DAY_MS = 24 * 60 * 60 * 1000;

export function defaultDbPath() {
  return process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
}

/**
 * 「近24h 归档」— from git, not the filesystem: a fresh worktree checkout stamps
 * every archive dir with today's mtime, which would count the whole archive as
 * "today's". archive-sweep commits each archived change, so "which dirs were
 * first added since `sinceMs`" is the honest clock. null = git unreadable.
 */
export function countArchivedSince(rootDir, sinceMs) {
  try {
    const out = execFileSync(
      "git",
      [
        "-C", rootDir,
        "log",
        `--since=${new Date(sinceMs).toISOString()}`,
        "--diff-filter=A",
        "--name-only",
        "--format=",
        "--",
        "openspec/changes/archive",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20_000, maxBuffer: 16 << 20 },
    );
    const dirs = new Set();
    for (const line of out.split("\n")) {
      const match = line.trim().match(/^openspec\/changes\/archive\/([^/]+)\//);
      if (match) dirs.add(match[1]);
    }
    return dirs.size;
  } catch {
    return null;
  }
}

/** All ledger cards, deduped by task id (one row per wave by construction). */
export function readAllTasks(ledger) {
  const byId = new Map();
  for (const waveId of ledger.listWaves()) {
    for (const task of ledger.listTaskLedger(waveId)) {
      if (!byId.has(task.taskId)) byId.set(task.taskId, task);
    }
  }
  return [...byId.values()];
}

/**
 * 「评估基准」小节的数据面（tide-eval-baseline 1.3）：与 `tide metrics show`
 * 同一份实现（`showReport` → `baselineOf` + `compareWithBaseline`），digest
 * 不自己算第二份判定。读不到快照 = 判不出，明说原因，绝不拿全 0 冒充读数。
 */
export function evalSectionOf(dbFile) {
  try {
    const db = openMetricsDb(dbFile, { create: false });
    if (!db) {
      return {
        ok: false,
        code: "NO_SNAPSHOT",
        message: `无快照：台账 ${dbFile} 不存在或还没有 tide_metric_snapshots——先跑 tide metrics snapshot`,
      };
    }
    const report = showReport(db);
    if (!report.ok) {
      return { ok: false, code: report.code, message: report.message };
    }
    return {
      ok: true,
      bucket: report.bucket,
      takenAt: report.takenAt,
      schema: report.schema,
      rows: report.rows,
      alarms: report.alarms,
    };
  } catch (e) {
    // 快照面坏了不拖垮整个 digest：四段照印，评估基准如实说判不出。
    return {
      ok: false,
      code: "EVAL_UNAVAILABLE",
      message: `判不出：评估快照读不了（${String(e?.message ?? e)}）`,
    };
  }
}

/**
 * One digest build. `out`/`err` are injectable so a caller (tide.mjs 1.2) can
 * mount this verb without capturing process.std*. Never writes anything.
 */
export async function digestMain(argv = [], {
  root = DEFAULT_ROOT,
  dbPath = null,
  now = new Date(),
  out = (line) => console.log(line),
  err = (line) => console.error(line),
} = {}) {
  const args = [...argv];
  const valueFlag = (name) => {
    const index = args.indexOf(`--${name}`);
    if (index === -1) return null;
    const value = args[index + 1] ?? null;
    args.splice(index, 2);
    return value;
  };
  const rootFlag = valueFlag("root");
  const rootDir = rootFlag ? path.resolve(rootFlag) : root;
  const dbFile = path.resolve(valueFlag("db") ?? dbPath ?? defaultDbPath());
  const json = args.includes("--json");
  const full = args.includes("--full");
  const nowMs = new Date(now).getTime();
  const sinceMs = nowMs - DAY_MS;

  // 负例（spec）：台账不存在 = 判不出 + exit 2，绝不输出全零的正常样子。
  // PG 后端下没有本地 SQLite 文件也是正常态——跳过文件检查，读失败走下面的 LEDGER_UNREADABLE。
  if (!isPgBackend() && !fs.existsSync(dbFile)) {
    if (json) {
      out(JSON.stringify({ ok: false, code: "LEDGER_MISSING", path: dbFile, message: `判不出：台账缺失 ${dbFile}` }, null, 2));
    } else {
      out(`判不出：台账缺失 ${dbFile}`);
    }
    return 2;
  }

  let ledger;
  try {
    ledger = await import("../lib/wave-ledger.js");
  } catch (e) {
    const message = `判不出：台账模块不可用（${String(e?.message ?? e)}）`;
    if (json) out(JSON.stringify({ ok: false, code: "LEDGER_UNAVAILABLE", path: dbFile, message }, null, 2));
    else out(message);
    return 2;
  }
  try {
    ledger.configureWaveLedgerDb(dbFile);
  } catch (e) {
    const message = `判不出：台账读不了 ${dbFile}（${String(e?.message ?? e)}）`;
    if (json) out(JSON.stringify({ ok: false, code: "LEDGER_UNREADABLE", path: dbFile, message }, null, 2));
    else out(message);
    return 2;
  }

  const isMerge = typeof ledger.isMergeAdmissionCard === "function"
    ? ledger.isMergeAdmissionCard
    : () => false;

  let tasks;
  let deliveredEvents = [];
  try {
    tasks = readAllTasks(ledger);
    deliveredEvents = ledger.listTaskEventsSince(sinceMs);
  } catch (e) {
    const message = `判不出：台账读不了 ${dbFile}（${String(e?.message ?? e)}）`;
    if (json) out(JSON.stringify({ ok: false, code: "LEDGER_UNREADABLE", path: dbFile, message }, null, 2));
    else out(message);
    return 2;
  }

  const taskById = new Map(tasks.map((task) => [task.taskId, task]));
  const activeCards = [];
  const stuckCandidates = [];
  let excludedMergeCards = 0;
  for (const task of tasks) {
    if (isMerge(task)) {
      // Merge 占位卡的 gate 说的是「admit 还没过」，是实现判定的上游，不是卡点
      // （blueprint 已按同一规则丢弃；在这里数进来会把流程状态冒充实现欠账）。
      if (task.status === "blocked" || task.status === "ready" || task.status === "running") excludedMergeCards += 1;
      continue;
    }
    if (task.status === "running") activeCards.push(task);
    else if (task.status === "blocked" || task.status === "ready") stuckCandidates.push(task);
  }

  // 卡在哪：blocked 全收；ready 只收「gate 缺 ci」的（design D2）——ready 且
  // gate 全过的是已完成待收口，不是卡点。
  const stuckCards = [];
  for (const task of stuckCandidates) {
    const gate = latestGate(ledger.listTaskEvents(task.taskId));
    if (task.status === "ready") {
      const missing = gateMissingIds(gate?.detail ?? null);
      if (!(missing && missing.includes("ci"))) continue;
    }
    stuckCards.push({ taskId: task.taskId, changeId: task.changeId, status: task.status, gate: gate?.detail ?? null });
  }

  const deliveredEventsForCards = deliveredEvents.filter((event) => {
    const task = taskById.get(event.taskId);
    return !task || !isMerge(task);
  });
  const deliveredToday = countDelivered(deliveredEventsForCards, sinceMs);
  const archivedToday = countArchivedSince(rootDir, sinceMs);

  // 产品面：buildBoard 是唯一来源（spec: MUST NOT 自行重算蓝图）；>5s 给人读版
  // 一条 stderr 进度，不占 stdout 行预算。
  let slowTimer = null;
  if (!json) slowTimer = setTimeout(() => err("正在读蓝图…"), 5000);
  let built = null;
  let productSource = "buildBoard";
  try {
    built = await buildBoard({ root: rootDir, dbPath: dbFile });
    if (built?.ok === false) productSource = "unavailable: 蓝图解析失败";
    if (built?.gateSource?.startsWith("unavailable")) err(`tide digest: ${built.gateSource} —— gate 状态按「未判」处理（故事不会 verified）`);
  } catch (e) {
    productSource = `unavailable: ${String(e?.message ?? e)}`;
  } finally {
    if (slowTimer) clearTimeout(slowTimer);
  }

  // 需拍板：decisions.md 只取未勾选行；文件不存在如实说，不假装「没有待拍板项」。
  const decisionsPath = path.join(rootDir, "decisions.md");
  let decisions = { path: "decisions.md", present: false, open: [] };
  try {
    const text = fs.readFileSync(decisionsPath, "utf8");
    decisions = { path: "decisions.md", present: true, ...parseDecisions(text) };
  } catch {
    // absent = present:false; digest 说「无 decisions.md」而不是 0 项。
  }

  const report = assembleDigest({
    now,
    productSource,
    gateSource: built?.gateSource ?? null,
    boards: built?.boards ?? [],
    deliveredToday,
    archivedToday,
    activeCards,
    stuckCards,
    decisions,
    excludedMergeCards,
    evalReport: evalSectionOf(dbFile),
  });

  if (json) {
    out(JSON.stringify({ ok: productSource === "buildBoard", ...report }, null, 2));
  } else {
    out(renderDigest(report, { full }));
  }
  return productSource === "buildBoard" ? 0 : 1;
}

const invokedDirectly = isScriptEntry("tide-digest.mjs", import.meta.url);
if (invokedDirectly) {
  process.exitCode = await digestMain(process.argv.slice(2));
}
