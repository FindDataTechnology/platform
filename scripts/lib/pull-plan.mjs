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
