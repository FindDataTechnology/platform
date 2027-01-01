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
  logSink = null, // 可接 PG：({sessionId, entry}) => void|Promise，失败计入 logSinkErrors 并可由 logSinkErrors() 读出
  loadLog = null, // 6.1：按 sessionId 读回历史事件（通常是 PG store.load / store.sink 的对端），供 admit/wake 续链
  logRestore = new Map(), // 离线恢复：sessionId -> entries（不接 PG 时直接喂历史日志）
} = {}) {
  if (!image) throw new SupervisorError("NO_IMAGE", "会话沙箱必须钉住 harness 镜像 digest");
  if (!k8s) throw new SupervisorError("NO_K8S_PORT", "缺少 k8s 端口，无法建沙箱");

  const sessions = new Map(); // sessionId -> {lease, pod, log, entry?}
  const pods = new Map(); // podName -> sessionId（删除时反查）
  // warm 池的「实物」：已经跑起来、正等着 /bind 的沙箱 Pod（不是池账里的逻辑槽位）。
  const warm = new Map(); // harness -> [{name, endpoint, readyAt}]
  const logCorrupt = new Set(); // 验链失败的会话（wake 拒绝恢复，绝不拿坏日志重建）

  const grantFor = (sessionId) =>
    gatewayGrantKey && sessionId ? mintGrant({ sessionId, key: gatewayGrantKey, ttlMs: gatewayGrantTtlMs, now }) : null;

  const emit = (state, type, payload = null) => {
    appendLog(state.log, { type, payload, at: now() });
    if (logSink) {
      const entry = state.log.entries[state.log.entries.length - 1];
      // sink 失败不能悄悄改变调度结果，但要留在证据里（6.1 落 PG 时会变成告警）。
      const failed = () => {
        state.logSinkErrors = (state.logSinkErrors ?? 0) + 1;
      };
      try {
        const r = logSink({ sessionId: state.lease.sessionId, entry });
        if (r && typeof r.catch === "function") r.catch(failed);
      } catch {
        failed();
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

  // warm 池只是缓存，可以缩到 0（scale-to-zero）：空闲 ≥ idleMs 的 warm 沙箱直接删掉；keep 留最靠后摆好的几个。
  // 被会话认领中的 Pod 不在 warm map 里，这里碰不到；删 Pod 也同步出 warm 账，不会留下「账上有、实际没」的槽。
  async function reapWarm({ harness = null, idleMs = 0, keep = 0, now: at = now() } = {}) {
    const reaped = [];
    for (const [h, list] of [...warm.entries()]) {
      if (harness && h !== harness) continue;
      const newestFirst = [...list].sort((a, b) => (b.readyAt ?? 0) - (a.readyAt ?? 0));
      const survivors = newestFirst.slice(0, keep);
      for (const w of newestFirst.slice(keep)) {
        if (at - (w.readyAt ?? 0) < idleMs) { survivors.push(w); continue; }
        await k8s.delete({ name: w.name, namespace }).catch(() => {});
        pods.delete(w.name);
        reaped.push(w.name);
      }
      if (survivors.length) warm.set(h, survivors);
      else warm.delete(h);
    }
    return { reaped };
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
      if (existing.lease.state === "parked") {
        // 6.2 turn 边界 suspend 之后的会话：不是终态，重新 wake（重放日志 → 重新 claim slot → 起新沙箱）。
        const woken = await wake(sessionId, { reason: "resume-after-suspend" });
        return { ...woken, idempotent: false, resumed: true };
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
    // 6.1：同一 sessionId 再接入（终态后重来/进程重启后）要把历史事件接上，哈希链才不断。
    let prior = [];
    if (existing?.log?.entries?.length) prior = existing.log.entries;
    else if (logRestore.has(sessionId)) prior = logRestore.get(sessionId) ?? [];
    else if (typeof loadLog === "function") prior = (await loadLog(sessionId)) ?? [];
    const state = { lease: applyEvent(applyEvent(lease0, { type: "claim", slotId: picked.slotId, at: now() }), { type: "start", slotId: picked.slotId, at: now() }), pod: null, log: createSessionLog({ sessionId, entries: prior }) };
    sessions.set(sessionId, state);
    emit(state, "session.started", { slotId: picked.slotId, harness, userId: userId ?? null, coldStart: picked.coldStart });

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

  // 6.2 turn 边界 suspend：归还 CPU/内存但保留会话与卷快照。租约进 parked（不是终态），
  // slot 释放回池、Pod 删掉；事件日志记 session.suspended（带 workspaceManifest），
  // 下一轮 admit/wake 会重放日志、重新 claim slot、起新沙箱。产物/卷由调用方快照成
  // 对象存储 manifest 后把 digest 交进来（调度层不直接碰对象存储）。
  async function suspend(sessionId, { reason = "turn-end", workspaceManifest = null } = {}) {
    const state = sessions.get(sessionId);
    if (!state) return { ok: false, reason: "unknown-session" };
    if (isTerminal(state.lease)) return { ok: false, reason: "terminal" };
    if (state.lease.state !== "running" && state.lease.state !== "claimed") {
      return { ok: false, reason: `not-active:${state.lease.state}` };
    }
    const slotId = state.lease.slotId;
    const podName = state.pod?.name;
    state.lease = applyEvent(state.lease, { type: "park", reason, at: now() });
    releaseSlot(pool, { slotId, now: now() });
    if (podName) {
      await k8s.delete({ name: podName, namespace }).catch(() => {});
      pods.delete(podName);
    }
    state.pod = null;
    emit(state, "session.suspended", { reason, slotId, workspaceManifest: workspaceManifest ?? null });
    return { ok: true, suspended: true, leaseState: state.lease.state, slotId, workspaceManifest: workspaceManifest ?? null };
  }

  // 6.1 wake(sessionId)：事件日志是唯一真相。验链 → replay → 重新占 slot → 起新沙箱
  // （sessionId 不变，旧 Pod 若还在就删掉）。进程重启/沙箱丢失后靠它把会话接回来；
  // 日志优先取进程内已有的链，其次 logRestore / loadLog（PG store.load）读回的历史。
  async function wake(sessionId, { reason = "wake" } = {}) {
    if (!sessionId) throw new SupervisorError("BAD_REQUEST", "wake 需要 sessionId");
    const existing = sessions.get(sessionId);
    if (existing && !isTerminal(existing.lease) && existing.pod?.endpoint) {
      emit(existing, "session.woken", { slotId: existing.lease.slotId, reason, reused: true });
      return { ...publicView(existing), woken: true, replayed: false, reused: true };
    }
    let entries = existing?.log?.entries?.length ? existing.log.entries : logRestore.get(sessionId) ?? [];
    if (!entries.length && typeof loadLog === "function") entries = (await loadLog(sessionId)) ?? [];
    if (!entries.length) throw new SupervisorError("NO_SESSION", `会话 ${sessionId} 没有可重放的日志`);
    const log = createSessionLog({ sessionId, entries });
    const v = verify(log);
    if (!v.ok) {
      logCorrupt.add(sessionId);
      throw new SupervisorError("LOG_CORRUPT", `会话 ${sessionId} 日志哈希链在 ${v.brokenAt} 断了（${v.reason}）`, v);
    }
    const rep = replay(log);
    let startIdx = -1;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i].type === "session.started") {
        startIdx = i;
        break;
      }
    }
    if (startIdx < 0) throw new SupervisorError("LOG_NO_START", `会话 ${sessionId} 日志缺少 session.started`);
    const started = entries[startIdx];
    const tail = entries.slice(startIdx + 1);
    const lease0 = createLease({
      sessionId,
      userId: started.payload?.userId ?? "unknown",
      harness: started.payload?.harness,
      abilityDigest: started.payload?.abilityDigest ?? null,
      imageDigest: image,
      now: started.at,
    });
    const slot0 = started.payload?.slotId ?? "replay";
    let lease = applyEvent(applyEvent(lease0, { type: "claim", slotId: slot0, at: started.at }), { type: "start", slotId: slot0, at: started.at });
    const releasedEvt = tail.find((e) => e.type === "session.released");
    const failedEvt = tail.find((e) => e.type === "sandbox.failed");
    if (releasedEvt || failedEvt) {
      // 重放出来已经是终态：不复活，只把状态重建出来（woken:false）。
      const evt = releasedEvt ?? failedEvt;
      lease = applyEvent(lease, { type: releasedEvt ? "release" : "fail", reason: evt.payload?.reason ?? "wake-terminal", at: evt.at });
      const state = { lease, pod: null, log, logSinkErrors: 0 };
      sessions.set(sessionId, state);
      return { ...publicView(state), woken: false, replayed: true, released: true };
    }
    const decision = decideAdmission({ limits, usage: (usageOf ?? selfUsage)({ userId: lease.userId, sessionId }) });
    if (!decision.admit) throw new SupervisorError("ADMISSION_REJECTED", `拒绝唤醒：${decision.reason}`, decision);
    const picked = claim(pool, { harness: lease.harness, sessionId, now: now() });
    if (picked.kind === "rejected") throw new SupervisorError("SLOT_BUSY", `会话 ${sessionId} 已占 slot ${picked.slotId}`);
    try {
      lease = reschedule(lease, { slotId: picked.slotId, reason, at: now() });
    } catch (e) {
      releaseSlot(pool, { slotId: picked.slotId, now: now() });
      throw e;
    }
    const state = { lease, pod: null, log, logSinkErrors: 0 };
    sessions.set(sessionId, state);
    emit(state, "session.woken", { slotId: picked.slotId, reason, attempts: lease.attempts, events: entries.length, turns: rep.turns });
    const oldPod = [...tail].reverse().find((e) => e.type === "sandbox.ready")?.payload?.pod;
    if (oldPod) await k8s.delete({ name: oldPod, namespace }).catch(() => {});
    const spec = buildSandboxPodSpec({
      sessionId: podNameOf(sessionId, lease.attempts ?? 2).replace(/^sess-/, ""),
      userId: lease.userId,
      harness: lease.harness,
      image: lease.imageDigest ?? image,
      abilityDigest: lease.abilityDigest,
      profile: lease.profile ?? "standard",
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
    spec.metadata.name = podNameOf(sessionId, lease.attempts ?? 2);
    spec.metadata.labels["facet.io/session"] = String(sessionId);
    try {
      const applied = await k8s.apply(spec);
      const name = applied?.name ?? spec.metadata.name;
      const ready = await k8s.waitReady({ name, namespace, timeoutMs: readyTimeoutMs });
      state.pod = { name, endpoint: ready?.endpoint ?? (await k8s.endpointOf({ name, namespace })), coldStart: picked.coldStart };
      pods.set(name, sessionId);
      // 租约从 claimed 进 running：重放恢复出来的是一个真正跑起来的会话，不是半截状态。
      state.lease = applyEvent(state.lease, { type: "start", at: now() });
      emit(state, "sandbox.ready", { pod: name, endpoint: state.pod.endpoint, coldStart: picked.coldStart, woken: true });
      return { ...publicView(state), woken: true, replayed: true, events: entries.length, turns: rep.turns };
    } catch (e) {
      state.lease = applyEvent(state.lease, { type: "fail", reason: String(e?.message ?? e) });
      releaseSlot(pool, { slotId: picked.slotId, now: now() });
      emit(state, "sandbox.failed", { reason: String(e?.message ?? e) });
      throw new SupervisorError("SANDBOX_FAILED", `唤醒会话 ${sessionId} 失败：${e?.message ?? e}`);
    }
  }

  // 进程重启：从 append-only 日志重建会话表与池占用（不信任内存）。
  function restore(entriesBySession = new Map()) {
    for (const [sessionId, entries] of entriesBySession) {
      const log = createSessionLog({ sessionId, entries });
      const v = verify(log);
      if (!v.ok) throw new SupervisorError("LOG_CORRUPT", `会话 ${sessionId} 日志哈希链在 ${v.brokenAt} 断了`);
      const replayed = replay(log);
      // 同一 sessionId 可能有多轮生命周期（终态后重新接入）：以最后一次 session.started 为准。
      let startIdx = -1;
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        if (entries[i].type === "session.started") {
          startIdx = i;
          break;
        }
      }
      if (startIdx < 0) continue;
      const started = entries[startIdx];
      const tail = entries.slice(startIdx + 1);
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
      // 重放 tail 里的生命周期事件：suspend（parked）/ wake（reschedule→start）/ released / failed。
      let pod = null;
      for (const e of tail) {
        const at = e.at ?? replayed.lastAt;
        if (e.type === "sandbox.ready" || e.type === "sandbox.claimed-warm") {
          pod = { name: e.payload?.pod, endpoint: e.payload?.endpoint, coldStart: Boolean(e.payload?.coldStart), warmHit: e.type === "sandbox.claimed-warm" || Boolean(e.payload?.warmHit) };
          if (lease.state === "claimed") lease = applyEvent(lease, { type: "start", at });
        } else if (e.type === "session.suspended" && !isTerminal(lease) && lease.state !== "parked") {
          lease = applyEvent(lease, { type: "park", reason: e.payload?.reason ?? "suspended", at });
          pod = null;
        } else if (e.type === "session.rescheduled" && !isTerminal(lease)) {
          lease = reschedule(lease, { slotId: e.payload?.slotId ?? lease.slotId, reason: e.payload?.reason ?? "rescheduled", at });
          pod = null;
        } else if (e.type === "session.woken" && !e.payload?.reused && !isTerminal(lease)) {
          lease = reschedule(lease, { slotId: e.payload?.slotId ?? lease.slotId, reason: e.payload?.reason ?? "woken", at });
          pod = null;
        } else if (e.type === "sandbox.failed" && !isTerminal(lease)) {
          lease = applyEvent(lease, { type: "fail", reason: String(e.payload?.reason ?? ""), at });
          pod = null;
        } else if (e.type === "session.released" && !isTerminal(lease)) {
          lease = applyEvent(lease, { type: "release", at });
          pod = null;
        }
      }
      sessions.set(sessionId, { lease, log, pod });
    }
    return { sessions: sessions.size, active: [...sessions.values()].filter((s) => !isTerminal(s.lease)).length };
  }

  function snapshot() {
    return {
      sessions: [...sessions.values()].map(publicView),
      pool: poolSnapshot(pool),
      warm: warmSnapshot(),
      logCorrupt: [...logCorrupt],
      logSinkErrors: [...sessions.values()].reduce((n, s) => n + (s.logSinkErrors ?? 0), 0),
      routes: [...sessions.keys()].map((id) => route(id)).filter(Boolean),
    };
  }

  return { admit, route, release, recover, restore, wake, suspend, snapshot, pods, pool, sessions, limits, fillWarm, warmSnapshot, reapWarm };
}

export { createPool, setTarget, prewarm };
