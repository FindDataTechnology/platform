// lib/batch-plan.js —— tide-batch-dispatch 1.1/1.2 跨 change 批聚合的纯函数。
//
// 2026-12-19 multi-harness：批缺省 harness 从阶梯主力派生（不写死 doubao）。

import { primaryHarness, DEFAULT_LADDER } from "./harness-ladder.js";
//
// 病（proposal）：单 lane 冷启动 10-30s、单卡回合 5-20min，当前派发逐卡一 lane；
// 段常驻 worker（lib/segment-worker.js）与 `--changes a,b,c` 已在，缺的是「哪些
// 卡能合成一批」与「这批用什么 harness」。这里两个函数只做规划，不做任何 IO：
//   - batchPlanOf：把候选卡按 同 kind ∧ 同仓 ∧ 白名单互不冲突 ∧ needs 已满足
//     聚成批，批大小上限从预算参数注入；声明 harness 不一致的卡不合并。
//     大卡（acc≥3 || files≥4）默认单独成批（planDispatchBatches 再还原为
//     standalone launch）——小 change 合批，大 change 单走，避免一个慢回合
//     拖长整条 lane（2026-12-20 用户纠正）。
//   - batchHarnessOf：批级 harness——卡级 declared 优先于批决策；缺省由调用方
//     注入 defaultHarness（不写死 vendor；体量不参与 harness 选择）。
// 审计不在本模块：每卡独立 claimed/settled/gate 事件由 drive/台账负责，批不是
// 审计单位（spec Scenario: batch failure does not chain）。

/** 大卡判据：与 harness-tiering 的卡级判据逐字一致（acc≥3 || files≥4）。 */
export function isBigCard(card) {
  const acc = Array.isArray(card?.acceptance) ? card.acceptance.length : 0;
  const files = Array.isArray(card?.files) ? card.files.length : 0;
  return acc >= 3 || files >= 4;
}

function repoKey(card) {
  return card?.repo || "";
}

function declaredOf(card) {
  const h = card?.harness;
  return typeof h === "string" && h.trim() ? h.trim() : null;
}

/** needs 全部满足 = 每个依赖的 id 都不在本轮候选池（即已完成）。 */
function needsMet(card, pool, doneTaskIds) {
  const needs = Array.isArray(card?.needs) ? card.needs : [];
  if (needs.length === 0) return true;
  const pendingIds = new Set();
  for (const c of pool) {
    if (c === card) continue;
    if (c.taskId) pendingIds.add(c.taskId); // change 限定，全局唯一
    if (c.changeId === card.changeId && c.id) pendingIds.add(c.id); // 同 change 裸 id
  }
  return needs.every((n) => doneTaskIds.has(n) || !pendingIds.has(n));
}

function filesOf(card) {
  return Array.isArray(card?.files) ? card.files : [];
}

function conflicts(batchCards, card) {
  const mine = new Set(filesOf(card));
  if (mine.size === 0) return false;
  for (const c of batchCards) {
    for (const f of filesOf(c)) if (mine.has(f)) return true;
  }
  return false;
}

function harnessCompatible(batchCards, card) {
  const mine = declaredOf(card);
  if (!mine) return true;
  for (const c of batchCards) {
    const other = declaredOf(c);
    if (other && other !== mine) return false;
  }
  return true;
}

/**
 * 候选池 → 批。返回 `{ batches, held }`：
 *   - batches: [{ kind, repo, harness, via, changes, cards }]，每批一次 lane 调用；
 *   - held: needs 未满足、本轮不可派的卡（drive 照常跳过的对象）。
 * 聚批条件：同 kind ∧ 同仓 ∧ 白名单互不冲突 ∧ needs 已满足；批大小上限从
 * 预算参数 maxBatchSize 注入；声明 harness 不一致的卡不合并进同一批。
 */
function affinityCompatibleOf(a, b) {
  const A = Array.isArray(a) ? a : [];
  const B = Array.isArray(b) ? b : [];
  if (A.length === 0 || B.length === 0) return true;
  return A.some((x) => B.includes(x));
}

/**
 * 两轴聚批（2026-12-17 用户：「可以按照领域聚合，也应该可以按照项目聚合——
 * 一个是业务的视角，一个是系统的视角」）。
 *
 * 仓库（项目）本来就是硬约束：lane 在同一个工作树里跑，跨仓物理上做不到。
 * 真正的选择是同仓之内怎么挑同伴。策略 affinityPolicy：
 *   · domain-first（缺省）：领域亲和（业务）优先，找不到再退回同仓任意批（系统）。
 *   · domain-only：只并同族，找不到就 standalone。
 *   · project-only：不看领域，同仓即并（加领域维度之前的行为）。
 * 批上的 axis 字段标清它是同族并起来的（domain）还是退到同仓兜底的（project），
 * 读面可分辨，不把两种合并混成一种。
 */
export function batchPlanOf(candidates = [], { maxBatchSize = 5, doneTaskIds = new Set(), affinityOf = null, affinityPolicy = "domain-first", defaultHarness = null } = {}) {
  const cap = Number.isFinite(maxBatchSize) && maxBatchSize > 0 ? Math.floor(maxBatchSize) : 5;
  const pool = candidates.filter(Boolean);
  const batches = [];
  const held = [];
  const policy = ["domain-first", "domain-only", "project-only"].includes(affinityPolicy) ? affinityPolicy : "domain-first";
  const canShare = (b, card) =>
    b.size === "small" &&
    !isBigCard(card) &&
    b.kind === card.kind &&
    b.repo === repoKey(card) &&
    b.cards.length < cap &&
    !conflicts(b.cards, card) &&
    harnessCompatible(b.cards, card);
  const domainMatch = (b, card) =>
    typeof affinityOf === "function" && b.cards.every((c) => affinityCompatibleOf(affinityOf(c), affinityOf(card)));
  for (const card of pool) {
    if (!needsMet(card, pool, doneTaskIds)) {
      held.push(card);
      continue;
    }
    // 小 change 合批，大 change 单走：大卡不参与任何合批（axis=standalone），
    // 由调用方 planDispatchBatches 还原成原来的 standalone launch。
    if (isBigCard(card)) {
      batches.push({ kind: card.kind, repo: repoKey(card), harness: null, via: null, axis: "standalone", size: "big", changes: [], cards: [card] });
      continue;
    }
    let target = policy === "project-only" ? null : batches.find((b) => canShare(b, card) && domainMatch(b, card));
    if (!target && policy !== "domain-only") {
      target = batches.find((b) => canShare(b, card));
      if (target) target.axis = "project";
    }
    if (target) {
      target.cards.push(card);
    } else {
      batches.push({ kind: card.kind, repo: repoKey(card), harness: null, via: null, axis: "domain", size: "small", changes: [], cards: [card] });
    }
  }
  for (const b of batches) {
    const d = batchHarnessOf(b, { defaultHarness });
    b.harness = d.harness;
    b.via = d.via;
    b.changes = [...new Set(b.cards.map((c) => c.changeId).filter(Boolean))];
  }
  return { batches, held };
}

/**
 * 批级 harness 决策。卡级 declared 优先于批决策：batchPlanOf 保证整批最多一个
 * distinct declared（声明不一致不合并），存在则直接用声明值；防御性处理 >1 冲突
 * 时回落默认。
 *
 * 2026-12-19 harness-neutrality（用户裁决「大卡也走豆包」）：原先「大卡占比 >50%
 * → claude，否则 doubao」把两个 harness 名写死在这里，第三家进不来，且大卡永远
 * 被拽回 claude。现在缺省落 `defaultHarness`（调用方按配置的 priority/models 注入，
 * 缺省 doubao）；批次不再按体量切 harness——体量只影响**回合死线**（大卡长钟），
 * 不影响谁跑。真正需要 claude 长钟的大卡应在卡上声明 `harness: claude`，那是作者
 * 意图，不是在批级猜。
 *
 * @param {object} batch
 * @param {{defaultHarness?: string}} [opts]
 */
export function batchHarnessOf(batch, { defaultHarness } = {}) {
  const cards = Array.isArray(batch) ? batch : batch?.cards ?? [];
  const declared = new Set(cards.map(declaredOf).filter(Boolean));
  if (declared.size === 1) return { harness: [...declared][0], via: "declared" };
  // 声明冲突（防御性）：批内已同质，>1 只可能是调用方直接喂了混合批，取首个声明。
  if (declared.size > 1) return { harness: [...declared][0], via: "declared-conflict" };
  // 缺省落阶梯主力（不写死 doubao）；调用方注入 defaultHarness 时优先用它。
  const fallback = typeof defaultHarness === "string" && defaultHarness.trim()
    ? defaultHarness.trim()
    : (primaryHarness(DEFAULT_LADDER) ?? "doubao");
  return { harness: fallback, via: "default" };
}
