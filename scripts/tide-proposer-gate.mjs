// ── tide-proposer-gate: 提案泵闸 ─────────────────────────────────────────────
//
// 背景（2026-12-21 实测，负向对照见 notes/round-20261221.md）：
// `scripts/tide-launch.sh` 的提案块每 2h **无条件**点火
// `--changes tide-proposer-sweep --force-redo bl-tide-proposer-sweep`，而
//   (a) 已生效规格 `openspec/specs/tide-proposer-proactivity/spec.md` 要求
//       「gaps 为空时本拍 SHALL 不启动回合」；
//   (b) 最新 `drive.proposal_suggestions`（wave_events id=23493）的 gaps 为空；
//   (c) 被点名的 change 只剩归档副本
//       `openspec/changes/archive/2026-12-15-tide-proposer-sweep/`（origin/main
//       c071482 树内 `git ls-tree -r --name-only origin/main` 只命中 archive 路径）。
// 结果每拍把一个「没有目录的 change」派给 worker：台账
// `task_ledger` 里 `bl-tide-proposer-sweep` 最近一行为 failed
// （wave backlog-1797681411316-9ph5ow）——worker 拿到的模板让读
// openspec/changes/tide-proposer-sweep/{proposal,tasks}，那东西不存在。
//
// 本闸只做一件事：把「这一拍该不该起回合」变成可复算的判决，并把判决写进
// 日志。它不建 change、不派卡、不写台账（台账只读打开）。
//
// 判决（纯函数 proposerRoundDecision）：
//   force                           → run,  "forced"（人工厚立案回合的逃生口）
//   台账无可用事件                    → skip, "no_ledger_event"（读不到就不烧）
//   最新事件 gaps 非空                → run,  "gaps"
//   最新事件 gaps 为空                → skip, "no_gaps"（规格 (a) 的那一拍）
// run 时的执行形态 mode：
//   载体 change 目录可读             → "round"（沿用卡片回合，走既有 dispatch 行）
//   载体目录缺失（已归档/未建）       → "script"（确定性退路：sweep 脚本 + first-dispatch）
//
// **闸只认 gaps 轴**：2026-12-20 development-lanes 把 depthGaps/storyGaps/
// evidenceGaps 三条纸面轴退场（`roundPlan(..., {retirePaperAxes:true})` 只剩
// 缺蓝图领域）。闸若按那三条点火，就会出现「闸说该跑、脚本立刻 axis:none
// 空转」——那正是本次要修的同一类毛病（判决与消费者口径不一致）。三条轴
// 仍然读出来放进 --json 供观测，但**不参与判决**。
//
// CLI: node scripts/tide-proposer-gate.mjs [--repo ROOT] [--change <id>]
//        [--db PATH] [--force 0|1] [--json]
// 默认输出一行 `<run|skip> <mode|reason>`，供 shell `case` 直接分支；
// --json 输出完整判决对象。exit 恒为 0 —— 判决不是错误，缺参才是（exit 2）。

import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isPgBackend, pgSyncDb } from "../lib/tide-sync-db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

/** 缺口四轴（顺序即报告顺序）。只有 GAP_AXES[0]（gaps）参与判决。 */
export const GAP_AXES = ["gaps", "depthGaps", "storyGaps", "evidenceGaps"];

/** 参与判决的轴。其余三轴已在 2026-12-20 退场，只报告不点火。 */
export const LIVE_AXES = ["gaps"];

/**
 * 把一条 event 的 detail 解析成缺口计数。detail 可能是 JSON 串（sqlite）
 * 或已被桥归一的对象（PG）；两者都认，坏数据返回 null（= 不可用）。
 * @param {string|object} detail
 * @returns {{axis: Record<string, number>, total: number}|null}
 */
export function gapAxisCounts(detail) {
  let parsed = detail;
  if (typeof detail === "string") {
    try {
      parsed = JSON.parse(detail);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const axis = {};
  let total = 0;
  for (const key of GAP_AXES) {
    const rows = parsed[key];
    const n = Array.isArray(rows) ? rows.length : 0;
    axis[key] = n;
    total += n;
  }
  return { axis, total };
}

/**
 * 取最新一条**可用**的 `drive.proposal_suggestions` 事件的解析结果。
 * 与 `scripts/tide-proposer-sweep.mjs` 的三个选择器同语义：按 id 降序，坏数据
 * 跳过继续看更旧的（只有**可用**的最旧/最新之别，不会把坏数据当「空」）。
 * @param {Array<{id?: number, kind: string, detail: string|object}>} events
 * @returns {{id: number, counts: {axis: Record<string,number>, total: number}}|null}
 */
export function latestSuggestionsEvent(events) {
  if (!Array.isArray(events) || events.length === 0) return null;
  const sorted = [...events].sort((a, b) => (b.id ?? 0) - (a.id ?? 0));
  for (const event of sorted) {
    if (!event || event.kind !== "drive.proposal_suggestions") continue;
    const counts = gapAxisCounts(event.detail);
    if (!counts) continue;
    return { id: Number(event.id ?? 0), counts };
  }
  return null;
}

/**
 * 本拍判决。纯函数：台账事件、force、载体目录可读性全部由调用方传入。
 * @param {{events?: Array, force?: boolean, carrierDirExists?: boolean}} input
 * @returns {{run: boolean, reason: string, mode: "round"|"script"|null, eventId: number|null, axis: Record<string,number>}}
 */
export function proposerRoundDecision({ events = [], force = false, carrierDirExists = false } = {}) {
  const mode = carrierDirExists ? "round" : "script";
  if (force) {
    return { run: true, reason: "forced", mode, eventId: null, axis: {} };
  }
  const latest = latestSuggestionsEvent(events);
  if (!latest) {
    return { run: false, reason: "no_ledger_event", mode: null, eventId: null, axis: {} };
  }
  const liveTotal = LIVE_AXES.reduce((sum, key) => sum + Number(latest.counts.axis[key] ?? 0), 0);
  if (liveTotal === 0) {
    return { run: false, reason: "no_gaps", mode: null, eventId: latest.id, axis: latest.counts.axis };
  }
  return { run: true, reason: "gaps", mode, eventId: latest.id, axis: latest.counts.axis };
}

/**
 * 载体 change 目录是否可读（live）。归档副本**不算**——被判「可读」的代价是
 * worker 真能读到 proposal/tasks；归档目录读不到那两份文件。
 * @param {string} root - repo root
 * @param {string} changeId
 */
export function carrierDirExists(root, changeId) {
  if (!changeId) return false;
  return existsSync(path.join(root, "openspec", "changes", changeId));
}

/**
 * 只读台账里最近的 suggestions 事件（与 sweep 脚本同查询同库选择）。
 * @param {{dbPath?: string}} [opts]
 * @returns {Array<{id:number, kind:string, detail:string|object}>}
 */
export function readSuggestionsEvents({ dbPath } = {}) {
  const q = "SELECT id, kind, detail FROM wave_events WHERE kind='drive.proposal_suggestions' ORDER BY id DESC LIMIT 20";
  try {
    if (isPgBackend()) return pgSyncDb().prepare(q).all();
    const file = dbPath || process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
    if (!existsSync(file)) return [];
    // 同步打开只需读；缺 better-sqlite3 时落进 catch，判决照常给出。
    const Database = requireBetterSqlite();
    const db = Database(file, { readonly: true });
    try {
      return db.prepare(q).all();
    } finally {
      db.close();
    }
  } catch {
    return []; // 无台账/读失败 → 上抛为 no_ledger_event，判决照常给出
  }
}

// better-sqlite3 是同步 API，这里保持同步调用面（与 sweep 脚本一致）。
function requireBetterSqlite() {
  const req = createRequire(import.meta.url);
  const mod = req("better-sqlite3");
  return mod.default ?? mod;
}

const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};

function main() {
  const root = arg("repo") || repoRoot;
  const changeId = arg("change") || "tide-proposer-sweep";
  const forceArg = arg("force");
  // 显式参数优先；未传时认环境逃生口 TIDE_PROPOSER_FORCE=1（design D3：
  // 人工厚立案回合可直接 `TIDE_PROPOSER_FORCE=1 node scripts/tide-proposer-gate.mjs
  // --repo . --change tide-proposer-sweep`，round.sh 走 --force 同一判决）。
  const force = forceArg !== null
    ? forceArg === "1" || forceArg === "true"
    : process.env.TIDE_PROPOSER_FORCE === "1" || process.env.TIDE_PROPOSER_FORCE === "true";
  const asJson = process.argv.includes("--json");
  if (process.argv.includes("--repo") && !arg("repo")) {
    console.error("tide-proposer-gate: --repo 需要一个路径参数");
    process.exit(2);
  }
  const events = readSuggestionsEvents({ dbPath: arg("db") ? path.resolve(arg("db")) : undefined });
  const decision = proposerRoundDecision({ events, force, carrierDirExists: carrierDirExists(root, changeId) });
  if (asJson) {
    console.log(JSON.stringify({ ...decision, changeId, root, events: events.length }, null, 2));
  } else {
    console.log(`${decision.run ? "run" : "skip"} ${decision.run ? decision.mode : decision.reason}`);
  }
  process.exit(0);
}

/**
 * 是否是「直接当脚本跑」。不能直接比 `fileURLToPath(import.meta.url)`——
 * 经符号链接调用时 node 把 import.meta.url 解析成 realpath 而 argv[1] 还是
 * 链接路径，两边不等 ⇒ main 静默不执行、闸输出空行（2026-12-21 实测：轮次
 * 入口用链接路径跑闸，stdout 为空，日志只剩 `gate: `）。
 */
export function invokedAsScript(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

export { main };

if (invokedAsScript()) {
  try {
    main();
  } catch (err) {
    console.error(`tide-proposer-gate: ${err?.message ?? err}`);
    process.exit(2);
  }
}
