// lib/dispatch-modes.js —— 派发/执行机制目录与现场信号（纯函数，无 IO）。
//
// 用户 2026-12-20：「把这些任务的派发和执行都做成不同的机制，然后告诉这个
// 智能体，根据实际情况，智能体它会自主的选择」、「小的 change 应该合并，
// 大的 change 还是应该单独的走，而不是...时间会耗的特别长」。
//
// 所以这里不做硬路由：只把三种机制的能力边界、命令形态、风险说清楚，
// 给出基于当前 change 体量的现场信号和默认建议；选择权交给智能体/操作者。
// 自动 batchPlanOf 仍守一条硬边界——大卡不混进小卡批（防止整条 lane 被拖长）。

import { isBigCard } from "./batch-plan.js";

export const DISPATCH_MODE_CATALOG = Object.freeze([
  Object.freeze({
    id: "single",
    label: "单 change 独立执行",
    mechanism: "tide dispatch --changes <change-id>",
    whenToUse: "大 change（acceptance≥3 或 files≥4）、跨模块/高风险、需要独立 worktree 与独立 gate/merge/archive 的 change；或没有合适小批同伴的单个 change。",
    guardrail: "大 change 不与其它 change 合批，否则一个慢回合会拖长整条 lane。",
    command: "tide dispatch --changes <change-id> --repo <repo> --cwd <隔离 worktree>",
  }),
  Object.freeze({
    id: "small-batch",
    label: "小 change 合批",
    mechanism: "tide dispatch --changes <id1>,<id2>,...（一次 lane 处理多个同批 change）",
    whenToUse: "2–5 个同仓、文件白名单互不相交、同 kind/同领域亲和、且都在小卡边界内（单个 change acceptance≤2 且 files≤3）的小 change；适合共享一次冷启动、一次 worktree、一次 lane。",
    guardrail: "大 change（acceptance≥3 或 files≥4）不得混入小批；自动 batchPlanOf 会把大卡单拎，手工派发前先用 tide dispatch-modes 看信号。",
    command: "tide dispatch --changes <id1>,<id2>,... --repo <repo> --cwd <隔离 worktree>",
  }),
  Object.freeze({
    id: "goal-session",
    label: "目标会话统一编排",
    mechanism: "一个 owner 会话领目标，自己或开子代理/ACP 会话处理多个相关 change，统一验收、合并、归档",
    whenToUse: "多个 change 属于同一目标/需求且需要共享上下文与连续决策，尤其小 change 多于 5 个或跨批依赖较多时；owner 负责规划和集成，不是把所有代码塞进一个无限长回合。",
    guardrail: "owner 不绕过 gate/合并规则；大 change 仍按单 change 独立执行，不因放进一个目标就拖长小 change 的交付。",
    command: "读 tide-goal / tide-flow；由 owner 会话用 tide status/list、tide dispatch、子代理或 ACP 执行，按目标汇总证据并统一归档",
  }),
]);

/**
 * 由一组卡（通常是一个 change 的 live implement 卡）聚合出体量信号。
 * 与 batchCardFor / isBigCard 同口径：acceptance 总数 ≥3 或 files 并集 ≥4 → big。
 */
export function profileOfCards(cards = []) {
  const acceptance = [];
  const files = new Set();
  for (const c of Array.isArray(cards) ? cards : []) {
    if (!c) continue;
    const acc = Array.isArray(c.acceptance) ? c.acceptance : [];
    for (const a of acc) acceptance.push(a);
    const fs = Array.isArray(c.files) ? c.files : Array.isArray(c.fileWhitelist) ? c.fileWhitelist : [];
    for (const f of fs) if (f) files.add(String(f));
  }
  const profileCard = { acceptance, files: [...files] };
  const big = isBigCard(profileCard);
  const reasons = [];
  if (acceptance.length >= 3) reasons.push(`acceptance=${acceptance.length} ≥ 3`);
  if (files.size >= 4) reasons.push(`files=${files.size} ≥ 4`);
  return {
    size: big ? "big" : "small",
    big,
    acceptanceCount: acceptance.length,
    fileCount: files.size,
    reasons: big ? reasons : [],
    threshold: { maxAcceptance: 2, maxFiles: 3 },
  };
}

/**
 * 台账行 → 体量信号。优先取非 cancelled 的 implement 行；没有 implement 时
 * 取全部非 cancelled 行（老 legacy 单卡 change 的 kind 统一为 implement）。
 */
export function classifyChangeRows(rows = []) {
  const alive = (Array.isArray(rows) ? rows : []).filter((r) => r && r.status !== "cancelled");
  const impl = alive.filter((r) => (r.kind ?? "implement") === "implement");
  const use = impl.length ? impl : alive;
  const cards = use.map((r) => ({
    acceptance: r.acceptance ?? r.card?.acceptance ?? [],
    files: r.fileWhitelist ?? r.files ?? r.card?.files ?? [],
  }));
  return {
    ...profileOfCards(cards),
    source: "ledger",
    taskRows: use.length,
  };
}

/** 批级守门：小批里禁止出现任何大卡/大 change。 */
export function validateSmallBatch(profiles = []) {
  const list = (Array.isArray(profiles) ? profiles : []).map((p, i) => ({ index: i, ...p }));
  const rejected = list.filter((p) => p.big === true || p.size === "big");
  return { ok: rejected.length === 0, rejected };
}

/**
 * 给智能体的现场信号与机制建议（不是硬路由）。
 * 输入缺省时返回完整目录 + 通用说明；有 profile 时额外返回 recommendedMode。
 */
export function dispatchModeAdvice({
  profile = null,
  peerSmallCount = 0,
  changeCount = 1,
  sameGoal = false,
} = {}) {
  const big = Boolean(profile?.big);
  const peer = Math.max(0, Number(peerSmallCount) || 0);
  const count = Math.max(1, Number(changeCount) || 1);
  const preferGoal = count > 5 || (sameGoal && count > 1);
  const preferredId = preferGoal ? "goal-session" : big ? "single" : peer > 0 && profile ? "small-batch" : "single";
  const modes = DISPATCH_MODE_CATALOG.map((mode) => {
    let available = true;
    let reason = "";
    if (mode.id === "single") {
      reason = big
        ? "大 change：独立 worktree/lane，避免拖长整条批"
        : peer === 0
          ? "没有可合批的小 change 同伴，单走最清晰"
          : "也可单走；若想共享冷启动可选小批";
    } else if (mode.id === "small-batch") {
      available = !big;
      reason = big
        ? "大 change 不进小批（acceptance≥3 或 files≥4）；单走"
        : peer > 0
          ? `有 ${peer} 个可合批的小 change 同伴（上限 5）`
          : "当前没有可合批的同伴；单走即可";
    } else if (mode.id === "goal-session") {
      reason = preferGoal
        ? `同一目标/多 change（${count} 个）：一个 owner 会话统一规划与验收`
        : "单个或少量 change 不需要目标会话；多个强相关 change 再考虑";
    }
    return {
      ...mode,
      available,
      recommended: mode.id === preferredId,
      reason,
      ...(mode.id === "goal-session" && big
        ? { warning: "目标里含大 change：大 change 仍按 single 独立走，owner 只做协调与集成" }
        : {}),
    };
  });
  return {
    profile: profile ?? null,
    peerSmallCount: peer,
    changeCount: count,
    sameGoal: Boolean(sameGoal),
    recommendedMode: preferredId,
    agentChoice: true,
    note: "以上是能力目录与现场信号，不是固定路由；智能体可按现场情况选择机制并留痕。",
    modes,
  };
}

export function modesForChange(rows = [], opts = {}) {
  const profile = classifyChangeRows(rows);
  return dispatchModeAdvice({ profile, ...opts });
}