// ── 派发平面（dispatch plane）：facet 的内置能力，策略可选 ────────────────────
//
// 用户 2026-12-16 03:40 定调：「任务的机制应该支持很多种，让用户根据情况选择，
// 这个机制应该是 facet 的内置能力，tide 是调用这个能力」。
//
// 分层：
//   facet/dispatch-plane.js  ← 本文件：策略注册表 + 选择器 + 计划读写（能力面）
//   tide 的 drive/slot-worker  ← 调用方：选哪种策略、把台账事实喂进来、执行
//
// 已内置的策略（注册式，新增策略 = 加一个 object，不改调用方）：
//   push       推制：drive 每拍按 rankDispatchable 排序切片，直接 spawn lane。
//   pull       领取制：drive 发布全量计划，常驻槽位原子领取（O_EXCL），跑完即领。
//   hybrid     混合：push 负责 first_dispatch/steward（低频、需要串行判断），
//              pull 负责 pool/rework（高频、可并行）——缺省推荐。
//   manual     只出计划不执行（人手动挑）。
//
// 策略是数据不是分支：`strategyFor({ name, specs })` 返回 {name, handles}，
// 调用方按 handles 决定哪些 mode 走哪条路。未知名字 → 回退 push（字节等价）。

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** 内置策略表。handles = 该策略负责执行的 mode；publishesPlan = 是否写领取计划。 */
export const DISPATCH_STRATEGIES = Object.freeze({
  push: Object.freeze({ name: "push", handles: Object.freeze(["pool", "rework", "steward", "first_dispatch"]), publishesPlan: false,
    summary: "推制：每拍排序切片后直接起 lane（现行默认，回滚目标）" }),
  pull: Object.freeze({ name: "pull", handles: Object.freeze(["pool", "rework", "steward", "first_dispatch"]), publishesPlan: true,
    summary: "领取制：发布全量计划，常驻槽位原子领取，跑完即领下一条" }),
  hybrid: Object.freeze({ name: "hybrid", handles: Object.freeze(["pool", "rework"]), publishesPlan: true,
    summary: "混合：push 管 first_dispatch/steward（低频串行判断），pull 管 pool/rework（高频并行）" }),
  manual: Object.freeze({ name: "manual", handles: Object.freeze([]), publishesPlan: true,
    summary: "只发布计划，不起任何 lane（人按计划手动挑）" }),
});

export const DEFAULT_STRATEGY = "push";

/**
 * 选择策略。未知/缺省 → push（与引入本文件之前逐字节等价——回滚面）。
 * @returns {{name: string, handles: string[], publishesPlan: boolean, unknown: string|null}}
 */
export function strategyFor(name = null) {
  const clean = typeof name === "string" && name.trim() ? name.trim() : DEFAULT_STRATEGY;
  const hit = DISPATCH_STRATEGIES[clean];
  if (hit) return { ...hit, handles: [...hit.handles], unknown: null };
  const fallback = DISPATCH_STRATEGIES[DEFAULT_STRATEGY];
  return { ...fallback, handles: [...fallback.handles], unknown: clean };
}

/** 调用方用：该 mode 在本策略下是否由「领取方」执行（推制=都由 drive，混合=一部分）。 */
export function modeOwnedBy(handles, mode) {
  return Array.isArray(handles) && handles.includes(mode);
}

/** 计划文件位置（与 tide 的 pull-plan 同路径；本文件只定义位置，读写调用方做）。 */
export function dispatchPlanPath({ env = process.env } = {}) {
  if (env.TIDE_PULL_PLAN) return env.TIDE_PULL_PLAN;
  // 2026-12-20: a test with TIDE_DB=<tmp>/tide.db must not publish into the
  // production ~/.facet/dispatch/pull-plan.json — production slot workers
  // picked up the fixture entries (legacy-a/b, paas-only-*) and burned real
  // slots on deleted temp repos. Keep the plan next to the temp ledger.
  if (env.TIDE_DB) {
    const abs = path.resolve(env.TIDE_DB);
    const tmpRoots = [os.tmpdir(), "/tmp", "/private/tmp", "/var/tmp"].map((d) => path.resolve(d));
    const isTemp = tmpRoots.some((root) => {
      const rel = path.relative(root, abs);
      return rel && !rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel);
    });
    if (isTemp) return path.join(path.dirname(abs), "dispatch", "pull-plan.json");
  }
  return path.join(os.homedir(), ".facet", "dispatch", "pull-plan.json");
}

/** 读计划（容错：坏文件=空计划）。 */
export function readDispatchPlan({ file = dispatchPlanPath() } = {}) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return { updatedAt: 0, entries: [] }; }
}

/** 写计划（原子性由调用方的合并逻辑保证；这里只是落盘）。 */
export function writeDispatchPlan(plan, { file = dispatchPlanPath() } = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(plan, null, 1));
  return file;
}
