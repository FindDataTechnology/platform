// 会话租约：执行面的唯一调度单元。
//
// 设计依据（FACET-ACP执行面重构设计-v2 §3 不变式 1/2）：会话是调度单元，不是进程、不是 pod、
// 更不是 pod 里的一个端口。一次会话一条租约，租约绑定「一个 slot = 一个沙箱」；沙箱（手）可丢弃，
// 会话（sessionId + 事件日志）不可丢弃 —— 崩了换新 slot 继续，sessionId 不变。
//
// 纯函数 + 显式 now，无 IO，便于单测与回放。

export const LEASE_STATES = ["created", "claimed", "running", "parked", "released", "failed"];

// parked → claimed 是「resume 到（可能换了一个）slot」，这是把手当牛的关键：同一个会话可以
// 先后跑在两个不同沙箱上，租约不换。
const TRANSITIONS = {
  created: ["claimed", "released", "failed"],
  claimed: ["running", "parked", "released", "failed"],
  running: ["parked", "released", "failed"],
  parked: ["claimed", "released", "failed"],
  released: [],
  failed: [],
};

export class LeaseError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "LeaseError";
    this.code = code;
  }
}

export function assertTransition(from, to) {
  if (!LEASE_STATES.includes(to)) {
    throw new LeaseError("UNKNOWN_STATE", `未知租约状态：${to}`);
  }
  if (!(TRANSITIONS[from] ?? []).includes(to)) {
    throw new LeaseError("ILLEGAL_TRANSITION", `非法租约状态迁移：${from} → ${to}`);
  }
  return true;
}

export function isTerminal(lease) {
  return lease.state === "released" || lease.state === "failed";
}

export function isActive(lease) {
  return lease.state === "claimed" || lease.state === "running";
}

export function createLease({ sessionId, userId, harness, abilityDigest, imageDigest, profile = "standard", now = 0 }) {
  if (!sessionId) throw new LeaseError("BAD_SESSION", "sessionId 必填");
  if (!userId) throw new LeaseError("BAD_USER", "userId 必填（配额与审计都挂在用户上）");
  if (!harness) throw new LeaseError("BAD_HARNESS", "harness 必填（warm pool 按 harness 分池）");
  return {
    sessionId,
    userId,
    harness,
    abilityDigest: abilityDigest ?? null,
    imageDigest: imageDigest ?? null,
    profile,
    state: "created",
    slotId: null,
    history: [{ state: "created", at: now, reason: null }],
    createdAt: now,
    claimedAt: null,
    parkedAt: null,
    releasedAt: null,
    attempts: 0,
  };
}

// 事件驱动迁移。事件形状：{type:"claim"|"start"|"park"|"resume"|"release"|"fail", slotId?, reason?, at?}
export function applyEvent(lease, event) {
  const at = event.at ?? 0;
  const next = { ...lease, history: [...lease.history] };
  const move = (state, patch = {}) => {
    assertTransition(lease.state, state);
    Object.assign(next, patch, { state, history: [...next.history, { state, at, reason: event.reason ?? null }] });
  };
  switch (event.type) {
    case "claim": {
      if (!event.slotId) throw new LeaseError("NO_SLOT", "claim 必须带 slotId");
      if (isActive(lease)) throw new LeaseError("ALREADY_ACTIVE", `会话 ${lease.sessionId} 已占用 slot ${lease.slotId}，不得并行占两个`);
      move("claimed", { slotId: event.slotId, claimedAt: at, parkedAt: null, attempts: lease.attempts + 1 });
      return next;
    }
    case "start":
      move("running");
      return next;
    case "park":
      move("parked", { parkedAt: at });
      return next;
    case "resume": {
      if (!event.slotId) throw new LeaseError("NO_SLOT", "resume 必须带 slotId（可以换新沙箱，但不能没有沙箱）");
      // parked → claimed：slot 允许换（手可丢弃），sessionId 不允许换。
      move("claimed", { slotId: event.slotId, claimedAt: at, parkedAt: null, attempts: lease.attempts + 1 });
      return next;
    }
    case "release":
      move("released", { releasedAt: at, slotId: null });
      return next;
    case "fail":
      move("failed", { releasedAt: at, slotId: null });
      return next;
    default:
      throw new LeaseError("UNKNOWN_EVENT", `未知租约事件：${event.type}`);
  }
}

// 崩溃重调度：不改 sessionId，只换 slot。等价于 park + resume，但语义上强调「手死了」。
export function reschedule(lease, { slotId, reason, at = 0 }) {
  const parked = isActive(lease) ? applyEvent(lease, { type: "park", reason, at }) : lease;
  if (parked.state === "released" || parked.state === "failed") {
    throw new LeaseError("TERMINAL", `会话 ${lease.sessionId} 已终态，不能重调度`);
  }
  return applyEvent(parked, { type: "resume", slotId, reason, at });
}
