// ── Ability wake executor (ability-wake-executor/1) ─────────────────────────
//
// 唤醒执行器：把「按需驻留」从账目变成真实生命周期。
//
// 契约：
//   - 只在被调用时 start；idleReleaseSeconds 内无人调用就真 stop（不是"还在跑但标闲置"）。
//   - 同一会话跨唤醒身份不变：sessionId 由调用方给，槽位按 sessionId 复用；唤醒不新建会话。
//   - warm 槽：释放后 warmHoldSeconds 内再来，resume 而不是重新冷启（runner 支持 suspend/resume 时）。
//   - 容量上限：超出则明确 `ability_wake_capacity_exhausted`，不排无限队列。
//   - 启动失败：`ability_wake_failed` + 原始错误；不留半死的槽。
//
// 本模块只管生命周期与账，不管容器怎么起——容器由注入的 runner 决定
// （真子进程 / pod / 远程沙箱都行）。这样"不常驻"是可测的行为，而不是配置承诺。

export const WAKE_SCHEMA = "ability-wake-executor/1";

const DEFAULTS = Object.freeze({
  idleReleaseSeconds: 120,
  warmHoldSeconds: 600,
  maxLive: 2,
  maxWarm: 2,
});

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function resolvePolicy(source) {
  const notes = [];
  const policy = { ...DEFAULTS };
  if (!isObj(source)) {
    if (source !== undefined && source !== null) notes.push("policy must be an object; using defaults");
    return { policy, notes };
  }
  for (const [k, v] of Object.entries(source)) {
    if (!(k in DEFAULTS)) {
      notes.push(`unknown policy key "${k}" ignored`);
      continue;
    }
    if (!Number.isFinite(v) || v < 0) {
      notes.push(`policy "${k}" must be a non-negative number; kept ${DEFAULTS[k]}`);
      continue;
    }
    policy[k] = v;
  }
  return { policy, notes };
}

/**
 * @param {object} opts
 * @param {object} opts.runner  必须实现 `start({ sessionId, meta }) -> handle`；
 *                              handle 需有 `stop()`、可选 `suspend()`/`resume()`、可选 `alive()`。
 * @param {function} [opts.now] 毫秒时钟（默认真实时钟，测试可注入）
 * @param {object} [opts.policy] 见 DEFAULTS
 */
export function createAbilityWakeExecutor({ runner, now = Date.now, policy } = {}) {
  if (!runner || typeof runner.start !== "function") {
    throw new Error("ability wake executor requires a runner with start()");
  }
  const { policy: p, notes } = resolvePolicy(policy);

  /** sessionId → slot */
  const slots = new Map();
  /** 历史事件（append-only，供审计/报表） */
  const events = [];
  let seq = 0;

  function record(type, payload) {
    events.push({ at: now(), type, ...payload });
  }

  function slotOf(sessionId) {
    return slots.get(sessionId) ?? null;
  }

  function countStates() {
    let live = 0;
    let warm = 0;
    for (const s of slots.values()) {
      if (s.state === "live") live += 1;
      else if (s.state === "warm") warm += 1;
    }
    return { live, warm };
  }

  function destroy(slot, reason) {
    try {
      slot.handle?.stop?.();
    } catch (err) {
      record("stop_error", { sessionId: slot.sessionId, error: String(err?.message || err) });
    }
    slots.delete(slot.sessionId);
    record("destroy", { sessionId: slot.sessionId, reason, slotId: slot.slotId });
  }

  /**
   * 取一个可用的活槽（被调用时）。
   * 返回 `{ ok, leaseId, sessionId, slotId, coldStart, warmResume, code? }`。
   */
  function acquire({ sessionId, meta } = {}) {
    const sid = typeof sessionId === "string" && sessionId ? sessionId : null;
    if (!sid) return { ok: false, code: "ability_wake_session_required" };
    const t = now();
    const existing = slotOf(sid);

    if (existing && existing.state === "live") {
      existing.lastUsedAt = t;
      record("touch", { sessionId: sid, slotId: existing.slotId });
      return { ok: true, leaseId: existing.leaseId, sessionId: sid, slotId: existing.slotId, coldStart: false, warmResume: false };
    }

    // warm 槽：resume 优先，runner 不支持就按冷启处理（不假装复用）
    if (existing && existing.state === "warm" && typeof existing.handle?.resume === "function" && t <= existing.warmUntil) {
      try {
        existing.handle.resume();
      } catch {
        destroy(existing, "resume_failed");
        return acquire({ sessionId: sid, meta });
      }
      existing.state = "live";
      existing.lastUsedAt = t;
      existing.warmUntil = null;
      record("warm_resume", { sessionId: sid, slotId: existing.slotId });
      return { ok: true, leaseId: existing.leaseId, sessionId: sid, slotId: existing.slotId, coldStart: false, warmResume: true };
    }
    if (existing && existing.state === "warm") destroy(existing, "warm_expired_or_unsupported");

    const { live, warm } = countStates();
    if (live >= p.maxLive) {
      record("capacity_rejected", { sessionId: sid, live });
      return { ok: false, code: "ability_wake_capacity_exhausted", live };
    }
    if (warm >= p.maxWarm) {
      // 先淘汰最早进入 warm 的槽，给新会话腾位置
      const oldest = [...slots.values()].filter((s) => s.state === "warm").sort((a, b) => a.warmUntil - b.warmUntil)[0];
      if (oldest) destroy(oldest, "warm_evicted");
    }

    seq += 1;
    const slotId = `slot-${seq}`;
    const leaseId = `lease-${seq}`;
    try {
      const handle = runner.start({ sessionId: sid, slotId, meta });
      const slot = { sessionId: sid, slotId, leaseId, state: "live", handle, startedAt: t, lastUsedAt: t, warmUntil: null };
      slots.set(sid, slot);
      record("cold_start", { sessionId: sid, slotId });
      return { ok: true, leaseId, sessionId: sid, slotId, coldStart: true, warmResume: false };
    } catch (err) {
      record("start_failed", { sessionId: sid, error: String(err?.message || err) });
      return { ok: false, code: "ability_wake_failed", error: String(err?.message || err) };
    }
  }

  /**
   * 一次真调用：**先唤醒（或复用）再执行**，执行完 touch 续命。
   *
   * 语义要点：
   *   · "调用到达才唤醒"就落在这里——invoke 自己会 acquire，不需要调用方先 wake 一次；
   *   · runner 的 handle 必须实现 `request({ tool, args })`；没有就明说 `ability_invoke_unsupported`
   *     （不许假装执行了、更不许返回空结果）；
   *   · 执行失败区分三类：超时 `ability_invoke_timeout`、worker 掉了 `ability_worker_exited`、
   *     工具自己报错 `ability_tool_error`——调用方要能分辨"是我的参数错还是机器没了"。
   */
  async function invoke({ sessionId, tool, args = null, ability = null, timeoutMs = null } = {}) {
    const lease = acquire({ sessionId, meta: ability });
    if (!lease.ok) return { ...lease, phase: "acquire" };
    const slot = slotOf(sessionId);
    if (!slot?.handle || typeof slot.handle.request !== "function") {
      return { ok: false, code: "ability_invoke_unsupported", lease, phase: "request" };
    }
    const started = now();
    try {
      const result = await slot.handle.request({ tool, args, ability, timeoutMs });
      slot.lastUsedAt = now();
      const durationMs = now() - started;
      record("invoke", { sessionId, slotId: slot.slotId, tool, ok: true, durationMs, coldStart: lease.coldStart });
      return { ok: true, lease, result, durationMs };
    } catch (err) {
      const durationMs = now() - started;
      const code = err?.code || "ability_invoke_failed";
      record("invoke", { sessionId, slotId: slot.slotId, tool, ok: false, code, durationMs });
      // worker 死了或超时：槽位不再可用，直接销毁，别留个半死的"活槽"（下次调用会重新冷启）
      if (code === "ability_worker_exited" || code === "ability_invoke_timeout") destroy(slot, code);
      return { ok: false, code, error: String(err?.message || err), lease, phase: "request", durationMs };
    }
  }

  /** 调用结束：标记最后一次使用时刻（不立即释放，交给 sweep 判断 idle）。 */
  function touch({ sessionId } = {}) {
    const slot = slotOf(sessionId);
    if (!slot || slot.state !== "live") return { ok: false, code: "ability_wake_slot_missing" };
    slot.lastUsedAt = now();
    record("touch", { sessionId, slotId: slot.slotId });
    return { ok: true, sessionId, slotId: slot.slotId };
  }

  /** 主动释放：真停，不进入 warm 池。 */
  function release({ sessionId, reason = "explicit" } = {}) {
    const slot = slotOf(sessionId);
    if (!slot) return { ok: false, code: "ability_wake_slot_missing" };
    destroy(slot, reason);
    return { ok: true, sessionId };
  }

  /** 时间推进：idle 过期真停；warm 过期销毁。返回本次做了哪些动作。 */
  function sweep() {
    const t = now();
    const stopped = [];
    const warmed = [];
    const destroyed = [];
    for (const slot of [...slots.values()]) {
      if (slot.state === "live" && t - slot.lastUsedAt >= p.idleReleaseSeconds * 1000) {
        if (typeof slot.handle?.suspend === "function" && p.warmHoldSeconds > 0) {
          try {
            slot.handle.suspend();
            slot.state = "warm";
            slot.warmUntil = t + p.warmHoldSeconds * 1000;
            record("suspend", { sessionId: slot.sessionId, slotId: slot.slotId });
            warmed.push(slot.sessionId);
            continue;
          } catch {
            // 挂起失败就当停掉
          }
        }
        try {
          slot.handle?.stop?.();
        } catch (err) {
          record("stop_error", { sessionId: slot.sessionId, error: String(err?.message || err) });
        }
        slots.delete(slot.sessionId);
        record("idle_release", { sessionId: slot.sessionId, slotId: slot.slotId });
        stopped.push(slot.sessionId);
      } else if (slot.state === "warm" && t > slot.warmUntil) {
        destroy(slot, "warm_expired");
        destroyed.push(slot.sessionId);
      }
    }
    return { ok: true, stopped, warmed, destroyed };
  }

  function snapshot() {
    return {
      schema: WAKE_SCHEMA,
      policy: p,
      notes,
      ...countStates(),
      slots: [...slots.values()].map((s) => ({
        sessionId: s.sessionId,
        slotId: s.slotId,
        state: s.state,
        startedAt: s.startedAt,
        lastUsedAt: s.lastUsedAt,
        warmUntil: s.warmUntil,
      })),
      events: events.length,
    };
  }

  return { acquire, touch, release, sweep, snapshot, invoke, events: () => events.slice() };
}

/**
 * 真子进程 runner：用于本机验证"确实起了、确实停了"，也可作为 pod/sandbox runner 的参照实现。
 * command 默认起一个常驻 node 进程（不做事，只为被观测）。
 */
export function createProcessWakeRunner({ spawn, command = process.execPath, args = ["-e", "setInterval(() => {}, 1000);"] } = {}) {
  if (typeof spawn !== "function") throw new Error("createProcessWakeRunner requires spawn()");
  const children = new Map();
  return {
    start({ sessionId }) {
      const child = spawn(command, args, { stdio: "ignore" });
      children.set(sessionId, child);
      return {
        pid: child.pid,
        alive: () => !child.killed && child.exitCode === null,
        stop: () => {
          children.delete(sessionId);
          try {
            child.kill("SIGTERM");
          } catch {
            // 已退出
          }
        },
      };
    },
    livePids: () => [...children.values()].map((c) => c.pid),
  };
}
