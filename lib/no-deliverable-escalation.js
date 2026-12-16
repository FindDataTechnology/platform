/**
 * no-deliverable-escalation — 执行岗空转两轮后强制换人（tide-no-deliverable-escalation 1.1）。
 *
 * 事实（finddata-39 巡检 19:35，2026-12-14 复核）：最近 6h 的 `task.convergence`
 * 按 claim agent 分组，backlog-doubao 170 轮里 77 轮 `opening_only_no_deliverable`
 * （45.3%），backlog-claude 4 轮 0 空转；2h 内 11 张卡各吃满 3 轮空转，反复
 * ready/blocked → rework → 再派 doubao。`tide-convergence-corrective` 只教「同一
 * harness 下一轮改正」，没有换人机制——所以「连续 N 轮空转」这件事今天没有消费者，
 * 第三轮照旧落 doubao，继续空转。
 *
 * 本模块是那件事的唯一判据与事件形状：纯函数、零 IO、不认识 wave-ledger。
 * `scripts/tide-run-backlog.mjs` 只做接线（读事件、写事件、换 --harness）。
 *
 * 判据：一张卡的**最近 N 条** `task.convergence` 的 reason 全为
 * `opening_only_no_deliverable` ⇒ 本次强制换到 claude。空转是事实，declared 是
 * 意图——**事实压过意图**（declared 也换，事件里留痕写明 from）。
 *
 * 事件形状（`task.harness_escalated` detail）：任务卡、从哪个 harness、第几轮空转。
 * 同一段空转只写一次：已有 `task.harness_escalated` 比最后一条 convergence 更新时
 * 不再重复写（重派同一张卡不该刷屏）。
 */

/** 空转的 reason 真值（`server/tide-convergence.js::classifyConvergence`）。 */
export const NO_DELIVERABLE_REASON = "opening_only_no_deliverable";

/** 换到哪个 harness（本 change 的唯一目标；配置化留给以后有第二个候选时再谈）。 */
export const ESCALATE_TO = "claude";

/** 解析结果的 via：看板「为什么这张卡跑在 X」直接展示它。 */
export const ESCALATE_VIA = "no-deliverable-escalation";

/** 连续几轮空转触发换人。 */
export const DEFAULT_ESCALATION_THRESHOLD = 2;

/** 台账事件名（`recordTaskEvent` 的 kind）。 */
export const CONVERGENCE_EVENT = "task.convergence";
export const SETTLED_EVENT = "task.settled";
export const ESCALATION_EVENT = "task.harness_escalated";
export const IDLE_ROUND_CHURN_EVENT = "task.idle_round_churn";

/**
 * 三条「不出活」reason：
 *   opening_only_no_deliverable — 说得快不干（isNoDeliverableReason 另兜 opening_only 前缀）
 *   turn_timeout               — 干不完（doubao 20min 死线，1.1 自己的死法）
 *   idle_round_churn           — 秒退轮 churn（10 轮 50 秒只回开场白，1.2）
 * 连续 N 轮同族（或混合）即可换人。deliverable_unobservable 暂不列入（第二批复核）。
 * 换人时 to=claude：claude 40min 死线常能做完（finddata-39 实测）。
 * idle_round_churn 作为单条事件进入读面——一次 churn 就触发一次换人判定，
 * 阈值 1 足够（churn 本身已证明该 harness 在该卡上无效）。
 */
export const ESCALATABLE_REASONS = new Set([NO_DELIVERABLE_REASON, "turn_timeout", "idle_round_churn"]);

/**
 * 环境级「启动即死」：风控/凭证/账号问题时 ACP 进程 <1s 退出，**一次就该换人**
 * （2026-12-16 用户点破：豆包被风控后 immediate_death_cap 把五张卡全冻在
 * offered，没有任何机制换 harness，lane 空转 4/24）。不同于能力级空转——那是
 * 模型做不完（要 streak 才换），这是通道本身此刻不可用。信号源 =
 * task.retry_capped(detail.reason=immediate_death)，由 run-backlog 的秒死
 * tracker 在同一个 run 内写。
 */
export const ENV_DEATH_REASON = "immediate_death";
export const ENV_DEATH_EVENT = "task.retry_capped";

/** 最近一条事件是不是环境级秒死（换人判据的第一优先级）。 */
export function latestIsEnvDeath(events = []) {
  if (!Array.isArray(events)) return false;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i];
    if (e?.kind !== ENV_DEATH_EVENT) continue;
    return e?.detail?.reason === ENV_DEATH_REASON;
  }
  return false;
}

/**
 * 一条 reason 是不是「空转」。
 * 双族精确匹配（ESCALATABLE_REASONS）；opening_only 前缀兜底口径简写。
 */
export function isNoDeliverableReason(reason) {
  if (typeof reason !== "string") return false;
  if (ESCALATABLE_REASONS.has(reason)) return true;
  return reason.startsWith("opening_only");
}

/**
 * 一张卡的事件序列 → 各轮「不出活」的 reason（时间正序，未知记 null）。
 *
 * **三个写面都读**（tide-idle-round-churn-escalation 1.2 补 idle 面）：
 *   面 1 `task.convergence`：每轮一条（detail.reason）——但 turn_timeout 路径在
 *       server/tide-dispatch.js:566-571 push 完 round 就 break，**早于** :613 的
 *       收敛事件写入，所以 timeout 轮在这面上不存在；
 *   面 2 `task.settled`：detail.evidenceRef.rounds[] 带该次 dispatch 的全部轮
 *       （含 timeout 轮，r.reason）。只读面 1 = 1.1 自己的死法对本判据不可见；
 *   面 3 `task.idle_round_churn`：秒退轮 churn 事件（1.1 写入，1.2 读面），
 *       无 attempt/round 但自身即 reason 信号。
 *
 * 同一轮可能两面都记（非 timeout 轮）：按 `attempt/round` 去重，先到先得
 * （事件时间正序 ⇒ 收敛事件先入，settle 只补 timeout 轮）。attempt 缺失时按
 * 事件序号隔离（宁可 streak 虚高也不漏判——漏判 = 机制对自己无效）。
 */
export function convergenceReasonsOf(events = []) {
  if (!Array.isArray(events)) return [];
  const seen = new Map();
  const push = (key, reason) => { if (!seen.has(key)) seen.set(key, reason); };
  for (let i = 0; i < events.length; i += 1) {
    const e = events[i];
    const d = e?.detail && typeof e.detail === "object" ? e.detail : null;
    if (e?.kind === CONVERGENCE_EVENT && d) {
      push(`${d.attempt ?? e?.attempt ?? `i${i}`}/${d.round ?? `i${i}`}`, d.reason ?? null);
    } else if (e?.kind === SETTLED_EVENT && d) {
      const ev = d.evidenceRef && typeof d.evidenceRef === "object" ? d.evidenceRef : null;
      const rounds = Array.isArray(ev?.rounds) ? ev.rounds : [];
      for (const r of rounds) {
        push(`${ev?.attempt ?? `i${i}`}/${r?.round ?? `i${i}`}`, r?.reason ?? null);
      }
    } else if (e?.kind === IDLE_ROUND_CHURN_EVENT) {
      // 秒退轮 churn 自身即 reason：与 attempt/round 命名空间隔离
      // （churn 事件无 attempt/round，用独立前缀防碰撞）。
      push(`idle/i${i}`, "idle_round_churn");
    }
  }
  return [...seen.values()];
}

/** 末尾连续空转了几轮（事件里留痕的 streak；不是只回 threshold）。 */
export function trailingNoDeliverableStreak(reasons = []) {
  if (!Array.isArray(reasons)) return 0;
  let n = 0;
  for (let i = reasons.length - 1; i >= 0; i -= 1) {
    if (!isNoDeliverableReason(reasons[i])) break;
    n += 1;
  }
  return n;
}

/**
 * 是否该换人：最近 `threshold` 条 convergence 的 reason 全是空转。
 *
 * @param {Array<string|null>} convergenceReasons 时间正序
 * @param {{threshold?: number}} [opts]
 * @returns {boolean}
 */
export function shouldEscalateHarness(convergenceReasons = [], { threshold = DEFAULT_ESCALATION_THRESHOLD } = {}) {
  const n = Number.isFinite(threshold) ? Math.floor(threshold) : DEFAULT_ESCALATION_THRESHOLD;
  if (!Array.isArray(convergenceReasons) || n < 1) return false;
  if (convergenceReasons.length < n) return false;
  return convergenceReasons.slice(-n).every((r) => isNoDeliverableReason(r));
}

/**
 * 换人事件的构造（纯函数）：任务卡、从哪个 harness、第几轮空转、触发原因。
 *
 * @param {string|null} taskId
 * @param {string|null} from 不换人时这张卡会跑的 harness
 * @param {number} streak 末尾连续空转轮数
 * @param {string|null} [triggerReason] 实际触发的 reason（opening_only_no_deliverable | turn_timeout）
 */
export function escalateEvent(taskId, from = null, streak = 0, triggerReason = NO_DELIVERABLE_REASON) {
  const cleanFrom = typeof from === "string" && from.trim() ? from.trim() : null;
  return {
    kind: ESCALATION_EVENT,
    detail: {
      taskId: typeof taskId === "string" && taskId.trim() ? taskId.trim() : null,
      from: cleanFrom,
      to: ESCALATE_TO,
      streak: Number.isFinite(streak) && streak > 0 ? Math.floor(streak) : 0,
      via: ESCALATE_VIA,
      reason: typeof triggerReason === "string" && triggerReason.trim() ? triggerReason : NO_DELIVERABLE_REASON,
    },
  };
}

/**
 * 同一段空转只写一次事件：最后一条 `task.convergence` 比最后一条
 * `task.harness_escalated` 更新，才说明「又空转了一轮」——重派同一张卡不该刷屏。
 */
export function shouldEmitEscalation(events = []) {
  if (!Array.isArray(events) || events.length === 0) return false;
  let lastRound = -1;
  let lastEscalated = -1;
  for (let i = 0; i < events.length; i += 1) {
    const kind = events[i]?.kind;
    // 轮次标记两个面都算：timeout 轮只出现在 settle 面（收敛事件写入前就
    // break）——只认收敛面会让 timeout 触发的换人之后永远不再留痕。
    if (kind === CONVERGENCE_EVENT || kind === SETTLED_EVENT || kind === ENV_DEATH_EVENT || kind === IDLE_ROUND_CHURN_EVENT) lastRound = i;
    else if (kind === ESCALATION_EVENT) lastEscalated = i;
  }
  return lastRound >= 0 && lastRound > lastEscalated;
}

/**
 * 卡片最终 harness 的优先级（从 `resolveCardHarness` 抽出的纯选择）：
 * 换人 > declared > 大卡保护(claude) > 岗位偏好 > 档位兜底。
 *
 * 换人时 declared/tiered/rolePref 一律被替换——空转是事实，声明是意图。
 *
 * @param {{tiered: {harness: string, via: string}, rolePref?: {harness: string|null, via: string}, escalate?: boolean}} o
 */
export function decideCardHarness({ tiered, rolePref = null, escalate = false } = {}) {
  if (escalate) return { harness: ESCALATE_TO, via: ESCALATE_VIA };
  if (!tiered || typeof tiered !== "object") return { harness: null, via: "default" };
  if (tiered.via === "declared" || tiered.harness === ESCALATE_TO) return tiered;
  if (rolePref && rolePref.harness) return { harness: rolePref.harness, via: rolePref.via };
  return tiered;
}

/**
 * 换人事件的落盘（接线点）：只在 emit=true 时调用一次 `recordEvent`。
 *
 * `recordEvent` 的形状 = wave-ledger 的 `recordTaskEvent(taskId, kind, {attempt, detail})`；
 * 直接传它即可。lib 不认识台账，所以这里收函数不收模块——同 `segment-worker.js` 的
 * 「策略在 lib、落事件在脚本」分工。返回 true 表示这次真写了。
 */
export function recordEscalationEvent(recordEvent, { taskId = null, attempt = null, escalation = null } = {}) {
  if (typeof recordEvent !== "function") return false;
  if (!escalation || escalation.emit !== true || !escalation.event) return false;
  if (typeof taskId !== "string" || !taskId.trim()) return false;
  recordEvent(taskId, escalation.event.kind, { attempt: attempt ?? null, detail: escalation.event.detail });
  return true;
}

/**
 * 事件序列 → 本次是否需要换人（以及要写的那个事件）。
 *
 * @param {{taskId?: string|null, events?: Array<object>, threshold?: number,
 *          baseHarness?: string|null}} o
 *   baseHarness = 不换人时这张卡会跑的 harness（事件里的 from）。
 * @returns {null | {streak: number, emit: boolean, event: ReturnType<typeof escalateEvent>}}
 *   null = 不换人；emit=false = 该换但这段空转已经留过痕，不再重复写。
 */
export function escalationFor({ taskId = null, events = [], threshold = DEFAULT_ESCALATION_THRESHOLD, baseHarness = null } = {}) {
  // 环境级秒死（风控/凭证）：一次即换人，先于能力级 streak 判（2026-12-16）。
  const envDeath = latestIsEnvDeath(events);
  const reasons = convergenceReasonsOf(events);
  if (!envDeath && !shouldEscalateHarness(reasons, { threshold })) return null;
  // 已经在这条 harness 上（declared claude / 大卡保护）：没有「换人」这件事，
  // 再写 from=claude,to=claude 的事件只会误导读者。留给人三查（claude 也空转
  // = 卡本身有问题，不是 harness 的问题）。
  if (typeof baseHarness === "string" && baseHarness.trim() === ESCALATE_TO) return null;
  const streak = trailingNoDeliverableStreak(reasons);
  const triggerReason = envDeath ? ENV_DEATH_REASON : (reasons[reasons.length - 1] ?? NO_DELIVERABLE_REASON);
  return {
    streak,
    emit: shouldEmitEscalation(events),
    event: escalateEvent(taskId, baseHarness ?? null, streak, triggerReason),
  };
}
