// ── dispatch-ladder — 派发失败七族阶梯（openspec: tide-dispatch-resilience 1.1）──
//
// 病（proposal Why）：派发失败没有分类学——env 秒死、能力不匹配、模型空转、
// 坏卡、陈旧 worktree、预算拒绝全部混成一个「重试」，同一族失败反复烧回合，
// 而真正该换人/换 harness/交人的时候没人判断。修法：把「失败 → 下一步」写成
// 数据（七族各有有序阶梯，末级一律交人），由调用方逐步迈，每步落
// task.dispatch_step 事件。
//
// 本模块是纯函数：零 IO、不认识台账。`lib/dispatch-ladder.test.mjs` 钉住每条。
//
// 开关：TIDE_DISPATCH_LADDER=0 时 classifyFailure 返回 null（调用方走现状路径，
// 字节等价回滚）。

export const FAMILIES = Object.freeze([
  "env_death",        // 环境层：ACP 启动失败/秒死/端口被杀
  "capability",       // 能力层：该 harness 做不动这类卡（连续零交付）
  "model_loop",       // 模型空转：只有开场白/重复同一动作
  "bad_card",         // 卡本身坏：白名单空/判据不可满足/依赖环
  "stale_worktree",   // lane 树陈旧或不可修复
  "budget_refusal",   // 预算/并发拒绝（不是卡的错）
  "all_exhausted",    // 终态：所有候选耗尽 → 交人
]);

// 每族的阶梯：从当前 step 走到下一步。step 名是事件里的 from/to 值。
export const LADDERS = Object.freeze({
  env_death: Object.freeze(["retry_same", "switch_harness", "retry_after_backoff", "block_exhausted"]),
  capability: Object.freeze(["switch_harness", "swap_role_harness", "block_exhausted"]),
  model_loop: Object.freeze(["rework_with_nudge", "switch_harness", "block_exhausted"]),
  bad_card: Object.freeze(["block_card_defect"]),          // 坏卡不重试，直接具名交人
  stale_worktree: Object.freeze(["repair_worktree", "block_exhausted"]),
  budget_refusal: Object.freeze(["wait_next_tick"]),        // 不是卡的错，不迈步
  all_exhausted: Object.freeze([]),                         // 终点：不重派
});

// reason → family 的映射。未知 reason 返回 null（不吞：调用方记事件但不动卡）。
const REASON_FAMILY = Object.freeze([
  [/^(acp_startup|acp_spawn|env_|port_|eaddrinuse)/i, "env_death"],
  [/^(turn_timeout|opening_only|no_deliverable)/i, "model_loop"],
  [/^(capability|harness_unsuitable|incomplete_rate)/i, "capability"],
  [/^(whitelist_empty|bad_whitelist|acceptance_impossible|needs_cycle)/i, "bad_card"],
  [/^(stale_worktree|worktree_unrepairable|lane_tree_old)/i, "stale_worktree"],
  [/^(max-live-sessions|budget_|max_new_per_hour)/i, "budget_refusal"],
]);

/** 失败 reason（或事件 detail）→ {family, step}；无法归类返回 null（不吞）。 */
export function classifyFailure(reason) {
  if (String(process.env.TIDE_DISPATCH_LADDER ?? "1") === "0") return null;
  const r = String(reason ?? "").trim();
  if (!r) return null;
  for (const [re, family] of REASON_FAMILY) {
    if (re.test(r)) return { family, step: LADDERS[family][0] ?? null };
  }
  return null;
}

/**
 * 依据历史决定下一步。
 * @param family 族名（classifyFailure 的返回值之一）
 * @param history 该卡已迈过的 step 名数组（按时间序）
 * @returns {step, done, exhausted} —— step=null 表示无可迈步（坏卡/预算/终态）
 */
export function resolveStep(family, history = []) {
  const ladder = LADDERS[String(family ?? "")];
  if (!Array.isArray(ladder) || ladder.length === 0) {
    return { step: null, done: true, exhausted: family === "all_exhausted" };
  }
  const seen = new Set((Array.isArray(history) ? history : []).map(String));
  const next = ladder.find((s) => !seen.has(s));
  if (!next) return { step: null, done: true, exhausted: true };
  return { step: next, done: false, exhausted: next === "block_exhausted" };
}

/** 阶梯走完时卡应落的 waiting_reason（供调用方落 blocked）。 */
export const EXHAUSTED_REASON = "dispatch_exhausted";
