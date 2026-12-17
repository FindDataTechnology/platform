// lib/batch-plan.js —— tide-batch-dispatch 1.1/1.2 跨 change 批聚合的纯函数。
//
// 病（proposal）：单 lane 冷启动 10-30s、单卡回合 5-20min，当前派发逐卡一 lane；
// 段常驻 worker（lib/segment-worker.js）与 `--changes a,b,c` 已在，缺的是「哪些
// 卡能合成一批」与「这批用什么 harness」。这里两个函数只做规划，不做任何 IO：
//   - batchPlanOf：把候选卡按 同 kind ∧ 同仓 ∧ 白名单互不冲突 ∧ needs 已满足
//     聚成批，批大小上限从预算参数注入；声明 harness 不一致的卡不合并。
//   - batchHarnessOf：批级 harness——大卡（acc≥3 || files≥4）占比 >50% → claude，
//     否则 doubao；卡级 declared 优先于批决策。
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

export function batchPlanOf(candidates = [], { maxBatchSize = 5, doneTaskIds = new Set(), affinityOf = null } = {}) {
  const cap = Number.isFinite(maxBatchSize) && maxBatchSize > 0 ? Math.floor(maxBatchSize) : 5;
  const pool = candidates.filter(Boolean);
  const batches = [];
  const held = [];
  for (const card of pool) {
    if (!needsMet(card, pool, doneTaskIds)) {
      held.push(card);
      continue;
    }
    const target = batches.find(
      (b) =>
        b.kind === card.kind &&
        b.repo === repoKey(card) &&
        b.cards.length < cap &&
        !conflicts(b.cards, card) &&
        harnessCompatible(b.cards, card) &&
        // 领域亲和（2026-12-17）：批内已卡的族集合与候选的族集合须相交
        // （任一方空=未知，不拦）。affinityOf 由调用方注入，缺省不判。
        (typeof affinityOf !== "function" || b.cards.every((c) => affinityCompatibleOf(affinityOf(c), affinityOf(card))))
    );
    if (target) {
      target.cards.push(card);
    } else {
      batches.push({ kind: card.kind, repo: repoKey(card), harness: null, via: null, changes: [], cards: [card] });
    }
  }
  for (const b of batches) {
    const d = batchHarnessOf(b);
    b.harness = d.harness;
    b.via = d.via;
    b.changes = [...new Set(b.cards.map((c) => c.changeId).filter(Boolean))];
  }
  return { batches, held };
}

/**
 * 批级 harness 决策。大卡（acc≥3||files≥4）占比 >50% → claude，否则 doubao；
 * 整批单 harness，批内不混。卡级 declared 优先于批决策：batchPlanOf 保证整批
 * 最多一个 distinct declared（声明不一致不合并），存在则直接用声明值；
 * 防御性处理 >1 冲突时回落 majority。
 */
export function batchHarnessOf(batch) {
  const cards = Array.isArray(batch) ? batch : batch?.cards ?? [];
  const declared = new Set(cards.map(declaredOf).filter(Boolean));
  if (declared.size === 1) return { harness: [...declared][0], via: "declared" };
  const n = cards.length;
  const big = cards.filter(isBigCard).length;
  const harness = n > 0 && big / n > 0.5 ? "claude" : "doubao";
  return { harness, via: "majority" };
}
