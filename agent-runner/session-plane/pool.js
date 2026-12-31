// Warm pool：按 harness 分池的空槽集合。
//
// 依据设计 v2 §5.4：10 个用户各用不同 ACP 时，正确形状不是「一个巨 pod 装 10 套」，也不是
// 「每用户一个常驻进程」，而是「每 harness 一个池 + 会话认领 + 空闲归还」。池里有空槽就亚秒级
// 拿到；池空就冷建（此时才付镜像拉取），并把冷建次数与耗时记账，用来调池大小。

export const SLOT_STATES = ["warm", "claimed", "draining"];

let seq = 0;
const nextSlotId = (harness) => `${harness}-slot-${++seq}`;

export function createPool({ targets = {}, maxSlotsPerHarness = 8 } = {}) {
  return { targets: { ...targets }, maxSlotsPerHarness, slots: [], coldStarts: 0, warmHits: 0 };
}

// 池大小策略：desired = clamp(ceil(p95 并发 × guard), floor, max)。
// 不拍脑袋，用实测 p95 并发回归调；floor 至少 1 保证单用户场景不冷建。
export function plan({ p95Concurrency = 1, guard = 1.2, floor = 1, max = 8 }) {
  // 没有并发压力时不要凭 guard 虚增：p95=0 就只留 floor（避免小规模时白摆空槽）。
  if (!(p95Concurrency > 0)) return Math.max(0, Math.min(max, floor));
  const want = Math.ceil(p95Concurrency * Math.max(1, guard));
  return Math.min(max, Math.max(floor, want));
}

export function setTarget(pool, harness, size) {
  pool.targets[harness] = Math.max(0, Math.min(pool.maxSlotsPerHarness, Math.floor(size)));
  return pool.targets[harness];
}

const slotsOf = (pool, harness) => pool.slots.filter((s) => s.harness === harness);

function newSlot(pool, harness, state) {
  const slot = { slotId: nextSlotId(harness), harness, state, sessionId: null };
  pool.slots.push(slot);
  return slot;
}

// 预先摆好空槽（warm pool 的「造」）。中间层实现会真的把 pod 提前拉起来。
export function prewarm(pool, harness) {
  const target = pool.targets[harness] ?? 0;
  const current = slotsOf(pool, harness).filter((s) => s.state === "warm").length;
  const created = [];
  for (let i = current; i < target; i += 1) created.push(newSlot(pool, harness, "warm"));
  return created;
}

export function claim(pool, { harness, sessionId, now = 0 }) {
  // 一个会话只能占一个 slot（不变式：会话是调度单元）。
  const busy = pool.slots.find((s) => s.sessionId === sessionId && s.state === "claimed");
  if (busy) return { kind: "rejected", reason: "session-already-claimed", slotId: busy.slotId };
  const warm = slotsOf(pool, harness).find((s) => s.state === "warm");
  if (warm) {
    Object.assign(warm, { state: "claimed", sessionId, claimedAt: now });
    pool.warmHits += 1;
    return { kind: "warm", slotId: warm.slotId, coldStart: false };
  }
  // 池空：冷建一个（调用方负责真的建沙箱，并把耗时记进指标）。
  const slot = newSlot(pool, harness, "claimed");
  slot.sessionId = sessionId;
  slot.claimedAt = now;
  slot.coldStart = true;
  pool.coldStarts += 1;
  return { kind: "cold", slotId: slot.slotId, coldStart: true };
}

export function release(pool, { slotId, now = 0 }) {
  const slot = pool.slots.find((s) => s.slotId === slotId);
  if (!slot) return { ok: false, reason: "unknown-slot" };
  const target = pool.targets[slot.harness] ?? 0;
  const warmNow = slotsOf(pool, slot.harness).filter((s) => s.state === "warm" && s.slotId !== slotId).length;
  if (warmNow < target) {
    Object.assign(slot, { state: "warm", sessionId: null, releasedAt: now });
    return { ok: true, kept: "warm" };
  }
  // 池已够：直接丢掉，别白占内存。
  pool.slots = pool.slots.filter((s) => s.slotId !== slotId);
  return { ok: true, kept: "dropped" };
}

export function snapshot(pool) {
  const byHarness = {};
  for (const slot of pool.slots) {
    byHarness[slot.harness] ??= { warm: 0, claimed: 0 };
    byHarness[slot.harness][slot.state === "warm" ? "warm" : "claimed"] += 1;
  }
  return { byHarness, coldStarts: pool.coldStarts, warmHits: pool.warmHits, slots: pool.slots.length };
}

// 单节点密度上限：一会话一沙箱以后，pod 数会明显上升，必须显式设上限并拒绝而不是排队。
export function admitByCapacity({ nodes, maxSandboxesPerNode, active }) {
  const capacity = Math.max(0, nodes) * Math.max(0, maxSandboxesPerNode);
  if (active >= capacity) return { admit: false, reason: "cluster-capacity", capacity };
  return { admit: true, capacity, remaining: capacity - active };
}
