// 会话接入与路由：把「一会话一沙箱」从内核函数变成可跑的服务面。
//
// 分层位置（设计 v2 的 L2 调度层）：
//   manager / 平台 API  →  本模块 admit/route/release  →  k8s 端口（建/等/删 pod）
//                                                    →  session-plane 内核（lease/pool/spec/log/quota）
//
// 三条不变式由本模块守：
//   1) 一个 sessionId 只对应一个活着的沙箱 Pod（重复 admit 是幂等的，不会起第二个）；
//   2) 对外入口按 sessionId 路由，不按端口号分配（同一个会话换了 slot 也还是同一个 sessionId）；
//   3) 所有状态变化都进 append-only 会话日志，进程重启后靠日志重建路由表，不靠内存里的 Map 假装记得。
//
// k8s 端口（注入，便于离线回归）：{ apply(spec) → {name}, waitReady({name, namespace, timeoutMs}) → {endpoint},
//   delete({name, namespace}), endpointOf({name, namespace}) → string|null }
import { applyEvent, createLease, isTerminal, reschedule } from "./lease.js";
import { claim, createPool, release as releaseSlot, setTarget, prewarm, snapshot as poolSnapshot } from "./pool.js";
import { assertSandboxSpec, buildSandboxPodSpec } from "./sandbox-spec.js";
import { mintGrant } from "./egress-sidecar.js";
import { decideAdmission } from "./quota.js";
import { append as appendLog, createSessionLog, replay, verify } from "./session-log.js";

const DEFAULT_LIMITS = { maxConcurrent: 3, cpuSecondsPerDay: 7200, diskGiB: 20 };

export class SupervisorError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "SupervisorError";
    this.code = code;
    this.detail = detail;
  }
}

export function createSessionSupervisor({
  image,
  k8s,
  namespace = "fd-prod",
  runtimeClass = "gvisor",
  proxy,
  limits = DEFAULT_LIMITS,
  usageOf = null, // 不给就按本进程自己的活会话算（多副本时由调用方注入真实用量）
  pool = createPool({ targets: {} }),
  now = () => Date.now(),
  readyTimeoutMs = 90_000,
  command = null,
  args = null,
  runnerConfigMap = null,
  // 沙箱内执行体（部署配置，透传到 pod spec；凭证不进沙箱，走 egress-proxy 注入）
  turnCmd = null,
  turnEnv = null,
  // 模型出口网关的授信签名 key：给了它，每个会话在接入时签发一枚 grant（写进沙箱 env /
  // warm 绑定时随 /bind 下发），沙箱拿它当占位 key 打网关；解绑即清。
  gatewayGrantKey = null,
  gatewayGrantTtlMs = 24 * 3600 * 1000,
  recycleWarm = true,
  logSink = null, // 可接 PG：({sessionId, entry}) => void，失败不许吞掉（6.1 的接线点）
} = {}) {
  if (!image) throw new SupervisorError("NO_IMAGE", "会话沙箱必须钉住 harness 镜像 digest");
  if (!k8s) throw new SupervisorError("NO_K8S_PORT", "缺少 k8s 端口，无法建沙箱");

  const sessions = new Map(); // sessionId -> {lease, pod, log, entry?}
  const pods = new Map(); // podName -> sessionId（删除时反查）
  // warm 池的「实物」：已经跑起来、正等着 /bind 的沙箱 Pod（不是池账里的逻辑槽位）。
  const warm = new Map(); // harness -> [{name, endpoint, readyAt}]

  const grantFor = (sessionId) =>
    gatewayGrantKey && sessionId ? mintGrant({ sessionId, key: gatewayGrantKey, ttlMs: gatewayGrantTtlMs, now }) : null;

  const emit = (state, type, payload = null) => {
    appendLog(state.log, { type, payload, at: now() });
    if (logSink) {
      try {
        logSink({ sessionId: state.lease.sessionId, entry: state.log.entries[state.log.entries.length - 1] });
      } catch {
        // sink 失败不能悄悄改变调度结果，但要留在证据里（6.1 落 PG 时会变成告警）。
        state.logSinkErrors = (state.logSinkErrors ?? 0) + 1;
      }
    }
  };

  // Pod 名带尝试序号：第一次 sess-<id>，崩溃重调度后 sess-<id>-a2……同名重建会撞上正在
  // Terminating 的旧 Pod（apply 只会更新它，不会给你一个新沙箱），所以名字必须换。
  const podNameOf = (sessionId, attempt = 1) => {
    const base = `sess-${String(sessionId).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 44)}`;
    return attempt > 1 ? `${base}-a${attempt}` : base;
  };

  const selfUsage = () => {
    const live = [...sessions.values()].filter((s) => !isTerminal(s.lease));
    return {
      activeSessions: live.length,
      cpuSecondsToday: live.length * 60,
      diskGiB: live.reduce((n, s) => n + (s.lease.profile === "heavy" ? 16 : s.lease.profile === "small" ? 2 : 8), 0),
    };
  };

  // 沙箱里的 runner 只认 env 里的 FACET_SESSION_ID 当自己的会话身份：Pod 名为了不撞号会被
  // 截断/加尝试序号，所以不能在 buildSandboxPodSpec 里拿名字当会话 id，必须在这里盖回真 sessionId。
  function stampSession(spec, sessionId) {
    const env = spec.spec?.containers?.find((c) => c.name === "harness-runner")?.env?.find((e) => e.name === "FACET_SESSION_ID");
    if (env) env.value = String(sessionId);
    return spec;
  }

  // 预建 warm 沙箱：Pod 现在就起起来、session-runner 已在 8891 上等 /bind。
  async function fillWarm({ harness, count = 1, image: img = image, profile = "small", command: cmd = command, args: a = args } = {}) {
    if (!harness) throw new SupervisorError("BAD_REQUEST", "fillWarm 需要 harness");
    const created = [];
    for (let i = 0; i < count; i += 1) {
      const wid = `${harness}-${Date.now().toString(36)}-${i}`;
      const spec = buildSandboxPodSpec({
        sessionId: wid,
        userId: "warm",
        harness,
        image: img,
        profile,
        runtimeClass,
        warm: true,
        proxy,
        command: cmd,
        args: a,
        runnerConfigMap,
        turnCmd,
        turnEnv,
      });
      if (assertFails(spec).length) throw new SupervisorError("BAD_SPEC", `warm 沙箱规格不合规：${JSON.stringify(assertFails(spec))}`);
      try {
        const applied = await k8s.apply(spec);
        const name = applied?.name ?? spec.metadata.name;
        const ready = await k8s.waitReady({ name, namespace, timeoutMs: readyTimeoutMs });
        const endpoint = ready?.endpoint ?? (await k8s.endpointOf({ name, namespace }));
        const entry = { name, endpoint, harness, readyAt: now() };
        warm.set(harness, [...(warm.get(harness) ?? []), entry]);
        created.push(entry);
      } catch (e) {
        throw new SupervisorError("WARM_FAILED", `warm 沙箱 ${spec.metadata.name} 未就绪：${e?.message ?? e}`);
      }
    }
    return created;
  }

  // 认领一个 warm 沙箱：先 /bind 把会话身份写进沙箱里的 runner，成功后补标签；失败的（已死/被别人
  // 绑走/绑的是别的 harness）删掉再试下一个，绝不把「没绑上」的沙箱当命中交出去。
  async function claimWarm({ sessionId, userId, harness, abilityDigest }) {
    const list = warm.get(harness) ?? [];
    while (list.length) {
      const cand = list.shift();
      warm.set(harness, list);
      try {
        if (typeof k8s.bind !== "function") throw new Error("k8s 端口没有 bind（无法把会话绑进 warm 沙箱）");
        const grant = grantFor(sessionId);
        const payload = { sessionId, userId, harness, abilityDigest, ...(grant ? { grant } : {}) };
        const bound = await k8s.bind({ name: cand.name, endpoint: cand.endpoint, payload });
        if (bound && bound.ok === false) throw new Error(bound.body?.error ?? `bind 被拒（status ${bound.status}）`);
        if (typeof k8s.label === "function") {
          await k8s.label({ name: cand.name, labels: { "facet.io/session": String(sessionId), "facet.io/user": String(userId), "facet.io/warm": null } });
        }
        return { ...cand, warmHit: true };
      } catch {
        await k8s.delete({ name: cand.name, namespace }).catch(() => {});
      }
    }
    return null;
  }

  function assertFails(spec) {
    // 延迟 import 会变成 async；sandbox-spec → supervisor 单向依赖即可（这里直接引，见文件顶部 import）。
    return assertSandboxSpec(spec);
  }

  function warmSnapshot() {
    return [...warm.entries()].flatMap(([harness, list]) => list.map((w) => ({ ...w, harness })));
  }

  function publicView(state) {
    return {
      sessionId: state.lease.sessionId,
      leaseState: state.lease.state,
      harness: state.lease.harness,
      slotId: state.lease.slotId,
      attempts: state.lease.attempts ?? 0,
      pod: state.pod
        ? { name: state.pod.name, endpoint: state.pod.endpoint ?? null, coldStart: Boolean(state.pod.coldStart), warmHit: Boolean(state.pod.warmHit) }
        : null,
    };
  }

  async function admit({ sessionId, userId, harness, abilityDigest = null, profile = "standard", sidecars = [], sidecarImages = {} }) {
    if (!sessionId || !harness) throw new SupervisorError("BAD_REQUEST", "admit 需要 sessionId 与 harness");
    const existing = sessions.get(sessionId);
    if (existing && !isTerminal(existing.lease)) {
      // 幂等：同一会话重复 admit 直接给既有入口，绝不建第二个 Pod。
      if (existing.lease.harness !== harness) {
        throw new SupervisorError("SESSION_HARNESS_CONFLICT", `会话 ${sessionId} 已绑 ${existing.lease.harness}，不能改成 ${harness}`);
      }
      emit(existing, "session.reused", { slotId: existing.lease.slotId });
      return { ...publicView(existing), idempotent: true };
    }

    const decision = decideAdmission({ limits, usage: (usageOf ?? selfUsage)({ userId, sessionId }) });
    if (!decision.admit) throw new SupervisorError("ADMISSION_REJECTED", `拒绝接入：${decision.reason}`, decision);

    const picked = claim(pool, { harness, sessionId, now: now() });
    if (picked.kind === "rejected") {
      throw new SupervisorError("SLOT_BUSY", `会话 ${sessionId} 已占 slot ${picked.slotId}`);
    }

    const lease0 = createLease({ sessionId, userId, harness, abilityDigest, imageDigest: image, profile, now: now() });
    const state = { lease: applyEvent(applyEvent(lease0, { type: "claim", slotId: picked.slotId, at: now() }), { type: "start", slotId: picked.slotId, at: now() }), pod: null, log: createSessionLog({ sessionId }) };
    sessions.set(sessionId, state);
    emit(state, "session.started", { slotId: picked.slotId, harness, coldStart: picked.coldStart });

    // 先看 warm 池有没有真起着的沙箱：有就只 /bind，不再建 Pod。
    const hit = await claimWarm({ sessionId, userId, harness, abilityDigest });
    if (hit) {
      state.pod = { name: hit.name, endpoint: hit.endpoint, coldStart: false, warmHit: true };
      pods.set(hit.name, sessionId);
      emit(state, "sandbox.claimed-warm", { pod: hit.name, endpoint: hit.endpoint, slotId: picked.slotId });
      return { ...publicView(state), idempotent: false };
    }

    const spec = buildSandboxPodSpec({
      sessionId: podNameOf(sessionId, state.lease.attempts ?? 1).replace(/^sess-/, ""),
      userId,
      harness,
      image,
      abilityDigest,
      profile,
      runtimeClass,
      sidecars,
      sidecarImages,
      proxy,
      command,
      args,
      runnerConfigMap,
      turnCmd,
      turnEnv,
      sessionGrant: grantFor(sessionId),
    });
    // 名字由尝试序号决定，标签仍用真实 sessionId（审计与路由都看 sessionId）。
    stampSession(spec, sessionId);
    spec.metadata.name = podNameOf(sessionId, state.lease.attempts ?? 1);
    spec.metadata.labels["facet.io/session"] = String(sessionId);
    try {
      const applied = await k8s.apply(spec);
      const name = applied?.name ?? spec.metadata.name;
      const ready = await k8s.waitReady({ name, namespace, timeoutMs: readyTimeoutMs });
      state.pod = { name, endpoint: ready?.endpoint ?? (await k8s.endpointOf({ name, namespace })), coldStart: picked.coldStart };
      pods.set(name, sessionId);
      emit(state, "sandbox.ready", { pod: name, endpoint: state.pod.endpoint, coldStart: picked.coldStart });
      return { ...publicView(state), idempotent: false };
    } catch (e) {
      // 建不起来就是失败态：释放 slot，别把死会话挂在 running 上。
      state.lease = applyEvent(state.lease, { type: "fail", reason: String(e?.message ?? e) });
      releaseSlot(pool, { slotId: picked.slotId, now: now() });
      emit(state, "sandbox.failed", { reason: String(e?.message ?? e) });
      throw new SupervisorError("SANDBOX_FAILED", `会话 ${sessionId} 沙箱未就绪：${e?.message ?? e}`);
    }
  }

  // 按 sessionId 路由：入口只有这一个来源，不按端口号挑。
  function route(sessionId) {
    const state = sessions.get(sessionId);
    if (!state || isTerminal(state.lease)) return null;
    if (!state.pod?.endpoint) return null;
    return { sessionId, endpoint: state.pod.endpoint, pod: state.pod.name, harness: state.lease.harness, leaseState: state.lease.state };
  }

  async function release(sessionId, reason = "client-release") {
    const state = sessions.get(sessionId);
    if (!state) return { ok: false, reason: "unknown-session" };
    if (isTerminal(state.lease)) return { ok: true, already: true };
    const podName = state.pod?.name;
    const endpoint = state.pod?.endpoint;
    const harness = state.lease.harness;
    // 先记下 slotId：release 事件会把 lease.slotId 置空，晚一步读就丢（2026-12-31 实测 kept=unknown）。
    const slotId = state.lease.slotId;
    state.lease = applyEvent(state.lease, { type: "release", at: now() });
    const kept = releaseSlot(pool, { slotId, now: now() });

    // 池里还要留着 warm 槽位：把沙箱里的绑定解掉、退回 warm 池（下次接入直接 /bind，不再冷启）。
    let recycled = false;
    if (kept.kept === "warm" && recycleWarm && podName && endpoint && typeof k8s.unbind === "function") {
      try {
        const r = await k8s.unbind({ name: podName, endpoint, payload: { sessionId } });
        if (r && r.ok === false) throw new Error(r.body?.error ?? `unbind 被拒（status ${r.status}）`);
        if (typeof k8s.label === "function") {
          await k8s.label({ name: podName, labels: { "facet.io/warm": "true", "facet.io/session": null, "facet.io/user": null } });
        }
        warm.set(harness, [...(warm.get(harness) ?? []), { name: podName, endpoint, harness, readyAt: now() }]);
        state.pod = null;
        pods.delete(podName);
        recycled = true;
      } catch {
        recycled = false;
      }
    }
    if (!recycled && podName) {
      await k8s.delete({ name: podName, namespace });
      pods.delete(podName);
    }
    const outcome = recycled ? "warm-pod" : kept.kept ?? "unknown";
    emit(state, "session.released", { reason, kept: outcome });
    return { ok: true, kept: outcome };
  }

  // 沙箱手死了（Pod 消失 / 探针失败）：会话不换 id，换 slot 重来。
  async function recover(sessionId, { reason = "sandbox-lost" } = {}) {
    const state = sessions.get(sessionId);
    if (!state || isTerminal(state.lease)) throw new SupervisorError("NO_SESSION", `会话 ${sessionId} 不可恢复`);
    const dead = state.pod?.name;
    if (dead) {
      await k8s.delete({ name: dead, namespace }).catch(() => {});
      pods.delete(dead);
    }
    releaseSlot(pool, { slotId: state.lease.slotId, now: now() });
    const picked = claim(pool, { harness: state.lease.harness, sessionId, now: now() });
    state.lease = reschedule(state.lease, { slotId: picked.slotId, reason, at: now() });
    state.pod = null;
    emit(state, "session.rescheduled", { slotId: picked.slotId, reason, attempts: state.lease.attempts });
    const spec = buildSandboxPodSpec({
      sessionId: podNameOf(sessionId, state.lease.attempts ?? 2).replace(/^sess-/, ""),
      userId: state.lease.userId,
      harness: state.lease.harness,
      image: state.lease.imageDigest ?? image,
      abilityDigest: state.lease.abilityDigest,
      profile: state.lease.profile ?? "standard",
      runtimeClass,
      proxy,
      command,
      args,
      runnerConfigMap,
      turnCmd,
      turnEnv,
      sessionGrant: grantFor(sessionId),
    });
    stampSession(spec, sessionId);
    spec.metadata.name = podNameOf(sessionId, state.lease.attempts ?? 2);
    spec.metadata.labels["facet.io/session"] = String(sessionId);
    const applied = await k8s.apply(spec);
    const name = applied?.name ?? spec.metadata.name;
    const ready = await k8s.waitReady({ name, namespace, timeoutMs: readyTimeoutMs });
    state.pod = { name, endpoint: ready?.endpoint ?? (await k8s.endpointOf({ name, namespace })), coldStart: picked.coldStart };
    pods.set(name, sessionId);
    emit(state, "sandbox.ready", { pod: name, endpoint: state.pod.endpoint, coldStart: picked.coldStart, rescheduled: true });
    return publicView(state);
  }

  // 进程重启：从 append-only 日志重建会话表与池占用（不信任内存）。
  function restore(entriesBySession = new Map()) {
    for (const [sessionId, entries] of entriesBySession) {
      const log = createSessionLog({ sessionId, entries });
      const v = verify(log);
      if (!v.ok) throw new SupervisorError("LOG_CORRUPT", `会话 ${sessionId} 日志哈希链在 ${v.brokenAt} 断了`);
      const replayed = replay(log);
      const started = entries.find((e) => e.type === "session.started");
      if (!started) continue;
      const released = entries.some((e) => e.type === "session.released");
      const lease0 = createLease({
        sessionId,
        userId: started.payload?.userId ?? "unknown",
        harness: started.payload?.harness,
        now: started.at,
      });
      let lease = applyEvent(applyEvent(lease0, { type: "claim", slotId: started.payload?.slotId, at: started.at }), {
        type: "start",
        slotId: started.payload?.slotId,
        at: started.at,
      });
      if (released) lease = applyEvent(lease, { type: "release", at: replayed.lastAt });
      const ready = [...entries].reverse().find((e) => e.type === "sandbox.ready");
      sessions.set(sessionId, {
        lease,
        log,
        pod: ready && !released ? { name: ready.payload?.pod, endpoint: ready.payload?.endpoint, coldStart: Boolean(ready.payload?.coldStart) } : null,
      });
    }
    return { sessions: sessions.size, active: [...sessions.values()].filter((s) => !isTerminal(s.lease)).length };
  }

  function snapshot() {
    return {
      sessions: [...sessions.values()].map(publicView),
      pool: poolSnapshot(pool),
      warm: warmSnapshot(),
      routes: [...sessions.keys()].map((id) => route(id)).filter(Boolean),
    };
  }

  return { admit, route, release, recover, restore, snapshot, pods, pool, sessions, limits, fillWarm, warmSnapshot };
}

export { createPool, setTarget, prewarm };
