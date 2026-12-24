// ── 领取制计划的纯函数（tide-dispatch-resilience 的派发模式改造, 2026-12-16）──
//
// 用户原话：「派发的时候结合槽位进行操作，应该有一种模式是槽位有空缺直接就去找
// 优先级最高的任务来做，槽位相当于是领取任务，而不是等任务派发到槽位」。
//
// 现行推制：drive 每拍把 change 推进 lane，lane 干完即退——槽位在「lane 死亡 ~
// 下一拍之间」空转，且名额被排序切掉（实测 33 次/拍 ranked beyond top）。
// 领取制：drive 只发布「本拍可领的活」清单（plan 文件），常驻的槽位 worker 各自
// 原子领取一条、跑完立刻领下一条，直到清单空或 live 到顶。
//
// 本模块只有两个纯函数：计划的合并（新压旧、TTL 过期）与领取选择（首个未被占用、
// 且该 change 没有在跑 lane 的条目）。没有 IO——读写在 drive / slot-worker 里。

import { deriveTideFlowDecision, flowSelectionFromChangeRow } from "../../lib/tide-flow-templates.js";
import { isBlockingDisposition, normalizeDisposition } from "../../lib/direction-evolution.js";

/** 一条可领的活。key = mode + changeId，同键新条目压旧条目。 */
export function planKey(entry) {
  return `${entry.mode ?? "pool"}|${entry.changeId ?? ""}`;
}

/**
 * 合并新旧计划：旧条目保留未过期者，新条目覆盖同 key；按 mode 等级 + 到达顺序
 * 排序输出（steward 收口、first_dispatch 点火优先于 rework 返修；未知 mode 排最后）。
 * 2026-12-23：返修条目常驻 20-30 条，旧序把 steward 收口与无卡 change 的点火饿死；
 * 收口/点火数量有限（in-flight 即跳过），给它们让路不会堵死返修。
 */
// 2026-12-20 #41：TTL 120s 短于 launcher 单拍（drive 段每个可跑满 420s，
// 还有 first_dispatch/steward/rework 专用拍只写各自 mode 子集）。结果：主拍
// 发布的 pool 条目 2 分钟就过期，下一次专用拍 merge 时 prev 已空 → 写回
// entries=0 → 18 个 slot worker 全部空等。放到 30min 覆盖最坏一拍（4×420s）
// 且条目仍由 in-flight/claim 守卫去重；要更快过期可显式传 ttlMs 或 env。
const PULL_PLAN_TTL_MS = 30 * 60 * 1000;
export function mergePlan(prev = [], next = [], { now = Date.now(), ttlMs = PULL_PLAN_TTL_MS, replaceModes = [] } = {}) {
  const MODE_ORDER = { steward: 0, first_dispatch: 1, rework: 2, pool: 3 };
  const replaced = new Set(replaceModes);
  const byKey = new Map();
  for (const e of Array.isArray(prev) ? prev : []) {
    if (!e || typeof e.changeId !== "string" || !e.changeId) continue;
    if (!Number.isFinite(e.at) || now - e.at > ttlMs) continue; // 过期不续命
    // A round that owns a mode republishes its COMPLETE candidate set for that
    // mode; keeping old entries after they stopped being eligible made workers
    // claim dead rows and exit in seconds for up to the 30min TTL.
    if (replaced.has(e.mode ?? "pool")) continue;
    byKey.set(planKey(e), e);
  }
  let seq = 0;
  for (const e of Array.isArray(next) ? next : []) {
    if (!e || typeof e.changeId !== "string" || !e.changeId) continue;
    byKey.set(planKey(e), { ...e, at: Number.isFinite(e.at) ? e.at : now, seq: seq++ });
  }
  return [...byKey.values()].sort((a, b) =>
    (MODE_ORDER[a.mode] ?? 9) - (MODE_ORDER[b.mode] ?? 9)
    || (Number(b.priority) || 0) - (Number(a.priority) || 0)
    || (a.seq ?? 0) - (b.seq ?? 0));
}

/**
 * 从计划里选出该槽位可以领取的第一条：
 *   · 已被别的槽位领走（isClaimed）
 *   · 该 change 已有活着 lane（isInFlight，等于推制原来的 in-flight 守卫）
 * 都跳过。返回 null = 本拍没得领（槽位空闲等下一条计划）。
 */
export function claimableEntry(entries = [], { isClaimed = () => false, isInFlight = () => false } = {}) {
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || !e.changeId) continue;
    if (isClaimed(planKey(e))) continue;
    if (isInFlight(e.changeId)) continue;
    return e;
  }
  return null;
}

// ── 1.3（tide-change-db-pull-plan）：计划条目从 PG phase + 卡面状态派生 ───────
//
// 旧实现：整条计划由一个 change-level mode 标志决定（`rework: true` 整拍只做
// rework、`first_dispatch: true` 整拍只做点火、`steward: true` 整拍只做收口），
// 同一拍不可能同时有不同 mode 的 change。新口径：每条计划的 mode 只由该 change
// 的 PG phase 与该 change 的卡面状态派生，调用方不传任何 change-level 模式开关。
// 任何遗留的 `row.mode` 字段都被忽略（不是判据）。

const TERMINAL_PLAN_PHASES = new Set(["archived", "cancelled"]);
const KNOWN_PLAN_PHASES = new Set(["draft", "planned", "executing", "verifying", "landing", "landed", "archived", "cancelled"]);
const LIVE_CARD_STATUSES = new Set(["ready", "queued", "offered", "blocked", "failed", "running"]);

export const PULL_PLAN_MODE_ORDER = Object.freeze({ steward: 0, first_dispatch: 1, rework: 2, pool: 3 });

function isMergeCardOf(card) {
  return String(card?.taskId ?? "").endsWith("--merge");
}

function isBlockedJudgementCard(card) {
  const kind = taskKindOf(card);
  return (kind === "review" || kind === "verify")
    && (card.status === "blocked" || card.gateVerdict === "block");
}

function taskKindOf(card) {
  return card?.kind ?? card?.source?.tide?.kind ?? "implement";
}

function redoTargetsOfCards(cards = []) {
  return (Array.isArray(cards) ? cards : [])
    .filter((c) => c && !isMergeCardOf(c))
    .filter((c) => taskKindOf(c) === "implement")
    .filter((c) => !["done", "cancelled"].includes(c.status))
    .map((c) => c.taskId)
    .filter(Boolean);
}

/**
 * 纯派生：给定一个 change 的 PG phase 与卡面状态，返回本拍它的计划 mode。
 * 返回 null = 本拍不是候选（终态 / draft / 无待办 / env-gated-only）。
 *
 * 规则（顺序即优先级）：
 *   1. 终态（archived/cancelled）或未知/draft phase → null
 *   2. envGatedOnly → null（只剩环境门尾巴，不在派发面）
 *   2.5 phase=landed → 只有 admit 通过的 steward 收口可领；否则 null（交付已在
 *       main，不能用残留的 implement/verify/merge 卡再烧返修/合并回合）
 *   3. planGaps 非空 → first_dispatch（PG 声明了任务但台账缺卡）
 *   4. 零卡 → first_dispatch（从未立案的 PG 行，点火）
 *   5. 有阻塞卡且有未完成 implement 卡 → rework；有阻塞但无 implement 可返修 → pool
 *   6. phase=landing 或 admitOk 且 merge 卡待办 → steward
 *   7. 还有 live 卡 → pool
 *   8. 否则 null
 */
export function derivePlanModeOfChange({
  phase = null,
  cards = [],
  planGaps = [],
  admitOk = false,
  envGatedOnly = false,
} = {}) {
  if (typeof phase !== "string" || !KNOWN_PLAN_PHASES.has(phase)) return null;
  if (TERMINAL_PLAN_PHASES.has(phase)) return null;
  if (phase === "draft") return null;
  if (envGatedOnly) return null;
  // A landed change's code is already in main. Its stale open implement/review/
  // verify rows must NOT re-enter pool/rework; only an admission-passing
  // steward closeout (archive/merge card bookkeeping) may still claim it.
  if (phase === "landed") return admitOk ? "steward" : null;
  const list = Array.isArray(cards) ? cards.filter(Boolean) : [];
  const gaps = Array.isArray(planGaps) ? planGaps.filter(Boolean) : [];
  if (gaps.length > 0) return "first_dispatch";
  if (list.length === 0) return "first_dispatch";
  const nonMerge = list.filter((c) => !isMergeCardOf(c));
  const mergeCard = list.find((c) => isMergeCardOf(c)) ?? null;
  const redo = redoTargetsOfCards(nonMerge);
  const blockedJudgements = nonMerge.filter((c) => isBlockedJudgementCard(c));
  const blockedJudgementIds = new Set(blockedJudgements.map((c) => c.taskId));
  const blockedAny = list.some((c) => c.status === "blocked") || blockedJudgements.length > 0;
  if (blockedAny && redo.length > 0) return "rework";
  if (blockedAny) {
    // Only park a change when no other live card can be worked. A blocked
    // merge placeholder (or a blocked verify whose implement work is already
    // done) has no agent round to run: putting it in `pool` made every tick
    // claim/skip it and write task.skip_blocked forever.
    const actionableLive = nonMerge.some((c) =>
      LIVE_CARD_STATUSES.has(c.status)
      && c.status !== "blocked"
      && !blockedJudgementIds.has(c.taskId));
    return actionableLive ? "pool" : null;
  }
  const mergeDue = Boolean(mergeCard) && LIVE_CARD_STATUSES.has(mergeCard.status);
  if ((mergeDue && admitOk) || phase === "landing") return "steward";
  const live = nonMerge.some((c) => LIVE_CARD_STATUSES.has(c.status));
  if (live) return "pool";
  return null;
}

/**
 * 纯函数：从一条 PG changes 行 + 该 change 的卡面派生 pull-plan 条目。
 * 不接受任何 change-level mode 参数；行上遗留的 `mode` 字段被忽略。
 */
export function planEntryForPgChange({
  row = null,
  changeId = null,
  phase = null,
  cards = [],
  planGaps = [],
  admitOk = false,
  envGatedOnly = false,
  repo = null,
  priority = 0,
  tier = null,
  now = Date.now(),
} = {}) {
  const id = String(changeId ?? row?.change_id ?? row?.changeId ?? "").trim();
  if (!id) return null;
  // Direction disposition: quarantined / superseded / cancelled changes are
  // never schedulable, even while their phase is still planned/executing.
  if (row && isBlockingDisposition(row.disposition)) return null;
  const rowPhase = phase ?? row?.phase ?? null;
  const selection = flowSelectionFromChangeRow(
    row ? { ...row, phase: rowPhase } : { change_id: id, phase: rowPhase, acceptance: {} },
    { envGatedOnly, tier },
  );
  // Explicit flow_template naming an unknown template fails closed: never
  // silently run a task under the wrong flow.
  if (selection.explicitId && !selection.template) return null;
  const mode = derivePlanModeOfChange({
    phase: rowPhase,
    cards,
    planGaps,
    admitOk,
    envGatedOnly,
  });
  if (!mode) return null;
  const entry = {
    changeId: id,
    mode,
    phase: rowPhase,
    priority: Number(priority) || 0,
    at: Number.isFinite(Number(now)) ? Number(now) : Date.now(),
  };
  if (repo) entry.repo = repo;
  if (selection.template) {
    entry.flowId = selection.template.id;
    entry.flowVersion = selection.template.version;
    entry.flowSelection = selection.reason;
    const flowDecision = deriveTideFlowDecision({
      template: selection.template,
      phase: rowPhase,
      cards,
      planGaps,
      admitOk,
      admitMissing: [],
    });
    if (flowDecision.nodeId) entry.flowNode = flowDecision.nodeId;
    if (flowDecision.role) entry.ownerRole = flowDecision.role;
    if (flowDecision.releaseCondition) entry.releaseCondition = flowDecision.releaseCondition;
  }
  if (mode === "rework") {
    const redo = redoTargetsOfCards(cards);
    if (redo.length > 0) entry.redo = redo;
  }
  if (mode === "first_dispatch" && Array.isArray(planGaps) && planGaps.length > 0) entry.planGaps = [...planGaps];
  return entry;
}

/**
 * 完整 PG 派生计划：`changes` 是 PG changes 行，`cardsByChange` 是每个 change
 * 的台账卡面。没有 round-level / change-level mode 参数——每条 mode 独立派生，
 * 同一份计划里可以同时出现 first_dispatch / rework / steward / pool。
 */
export function buildPullPlanFromPg({
  changes = [],
  cardsByChange = new Map(),
  repoOf = () => null,
  priorityOf = () => 0,
  admitOkOf = () => false,
  planGapsOf = () => [],
  envGatedOnlyOf = () => false,
  tierOf = () => null,
  storyGateOf = null,
  now = Date.now(),
} = {}) {
  const cardsFor = (id) => {
    if (cardsByChange instanceof Map) return cardsByChange.get(id) ?? [];
    if (cardsByChange && typeof cardsByChange === "object") return cardsByChange[id] ?? [];
    return [];
  };
  const entries = [];
  const skipped = [];
  for (const row of Array.isArray(changes) ? changes : []) {
    const id = String(row?.change_id ?? row?.changeId ?? "").trim();
    if (!id) continue;
    const cards = cardsFor(id);
    const disposition = normalizeDisposition(row?.disposition);
    if (isBlockingDisposition(disposition)) {
      skipped.push({ changeId: id, phase: row?.phase ?? null, reason: `disposition_${disposition}` });
      continue;
    }
    if (typeof storyGateOf === "function") {
      const gate = storyGateOf(id, row);
      if (gate && gate.ok === false) {
        skipped.push({
          changeId: id,
          phase: row?.phase ?? null,
          reason: `direction_stale${Array.isArray(gate.codes) && gate.codes.length ? `:${gate.codes.join(",")}` : ""}`,
        });
        continue;
      }
    }
    // PG 行没声明任务、卡面又为零：不是可派发候选（例如只写了 proposal 的空行）。
    const declared = Array.isArray(row?.acceptance?.tasks) ? row.acceptance.tasks.length : null;
    if (declared === 0 && cards.length === 0) {
      skipped.push({ changeId: id, phase: row?.phase ?? null, reason: "no_declared_tasks" });
      continue;
    }
    const entry = planEntryForPgChange({
      row,
      changeId: id,
      phase: row?.phase ?? null,
      cards,
      planGaps: planGapsOf(id, row) ?? [],
      admitOk: admitOkOf(id, row) === true,
      envGatedOnly: envGatedOnlyOf(id, row) === true,
      repo: repoOf(id, row),
      priority: priorityOf(id, row),
      tier: tierOf(id, row),
      now,
    });
    if (entry) entries.push(entry);
    else skipped.push({ changeId: id, phase: row?.phase ?? null, reason: "terminal_or_idle" });
  }
  const seqOf = new Map(entries.map((e, i) => [e, i]));
  entries.sort((a, b) =>
    (PULL_PLAN_MODE_ORDER[a.mode] ?? 9) - (PULL_PLAN_MODE_ORDER[b.mode] ?? 9)
    || (Number(b.priority) || 0) - (Number(a.priority) || 0)
    || (seqOf.get(a) ?? 0) - (seqOf.get(b) ?? 0));
  return { entries, skipped };
}
