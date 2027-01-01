// 会话沙箱的轮次通道：把 manager 的「一轮」接到某个 sessionId 自己的沙箱上。
//
// 分层位置（设计 v2 的 L2→L1 之间）：
//   manager.#runTurn  →  本模块（ensure/turn/cancel/release）  →  supervisor（admit/route/release）
//                                                       →  k8s 端口（postJson/getJson）
//                                                       →  沙箱里的 session-runner :8891
//
// 三条纪律：
//   1) 轮次的目标由 sessionId 决定，不由端口或本地 child 决定；
//   2) 只认沙箱自己的 /healthz：路由说「这个沙箱绑的是这个会话」才算数（不信池账）；
//   3) 沙箱没执行体（501 NO_HARNESS）就是失败，原样报出去 —— 绝不落回本地 child 假装成功。
import { SupervisorError } from "./supervisor.js";

const TURN_TIMEOUT_DEFAULT = 180_000;

const err = (code, message, detail = null) =>
  Object.assign(new Error(message), { code, detail, sessionPlane: true });

// 会话沙箱面自己的错误码（A2A 数字码段，接在 -32013 之后）：
//   -32014 沙箱起不来 / 没有入口（重试有意义）
//   -32003 沙箱在但这一轮失败（含 501 没有执行体 —— 部署缺陷，重试无意义）
export const PLANE_CODES = { SANDBOX_UNAVAILABLE: -32014, TURN_FAILED: -32003 };

export function harnessOfEntry(entry) {
  const h = entry?.metadata?.harness;
  return typeof h === "string" && h ? h : "dsh";
}

export function userIdOfEntry(entry) {
  const md = entry?.metadata ?? {};
  const v = md.userId ?? md.user_id ?? md.deployer_id ?? md.tenantId ?? md.tenant_id ?? null;
  return v == null ? "unknown" : String(v);
}

/**
 * @param {object} o
 * @param {object} o.supervisor   createSessionSupervisor() 的实例
 * @param {object} o.k8s          createKubectlPort() 的实例（只需要 postJson/getJson）
 * @param {(entry:object)=>string} [o.harnessOf]
 * @param {(entry:object)=>string} [o.userIdOf]
 * @param {(entry:object)=>string} [o.profileOf]
 * @param {(entry:object)=>string|null} [o.abilityDigestOf]
 * @param {number} [o.turnTimeoutMs]
 * @param {object} [o.log]
 */
export function createSessionPlaneBridge({
  supervisor,
  k8s,
  harnessOf = harnessOfEntry,
  userIdOf = userIdOfEntry,
  profileOf = () => "standard",
  abilityDigestOf = () => null,
  turnTimeoutMs = TURN_TIMEOUT_DEFAULT,
  log = console,
  now = () => Date.now(),
  // 6.2 turn 边界钩子：beforeTurn 在每轮 POST /turn 前把上次挂起快照的 workspace 还原进沙箱；
  // afterTurn 在轮次成功后做工作区 COW 快照并挂起沙箱（挂起成功 → 下次走 wake 重新接入）。
  beforeTurn = null,
  afterTurn = null,
} = {}) {
  if (!supervisor) throw err("NO_SUPERVISOR", "会话面 bridge 需要 supervisor");
  if (!k8s?.postJson || !k8s?.getJson) throw err("NO_K8S_PORT", "会话面 bridge 需要 k8s 的 postJson/getJson");

  const admitted = new Map(); // sessionId -> {endpoint, pod, warmHit, harness, at}
  const inflightAdmit = new Map(); // sessionId -> Promise
  const queues = new Map(); // sessionId -> Promise（单会话串行）
  const queueDepth = new Map(); // sessionId -> 排队深度（尾 promise 清不掉时兜底）
  const stats = { turns: 0, warmHits: 0, coldStarts: 0, reused: 0, readmits: 0, failures: 0, noHarness: 0, cancels: 0, suspends: 0, beforeTurnFailures: 0, afterTurnFailures: 0 };

  // 沙箱自己作证：/healthz 说 bound 且 sessionId 对得上，才复用它。
  async function healthy(sessionId, info) {
    if (!info?.endpoint) return false;
    try {
      const r = await k8s.getJson(info.endpoint, "/healthz");
      const body = r?.body ?? {};
      return r?.status === 200 && body.bound === true && String(body.sessionId) === String(sessionId) && body.ok === true;
    } catch {
      return false;
    }
  }

  async function ensure(entry, sessionId) {
    const cached = admitted.get(sessionId);
    if (cached && (await healthy(sessionId, cached))) {
      stats.reused += 1;
      return cached;
    }
    if (inflightAdmit.has(sessionId)) return inflightAdmit.get(sessionId);
    const harness = harnessOf(entry);
    const p = (async () => {
      let view;
      try {
        view = await supervisor.admit({
          sessionId,
          userId: userIdOf(entry),
          harness,
          profile: profileOf(entry),
          abilityDigest: abilityDigestOf(entry),
        });
      } catch (e) {
        throw err(PLANE_CODES.SANDBOX_UNAVAILABLE, `会话 ${sessionId} 的沙箱起不来：${e?.message ?? e}`, { cause: e?.code ?? null });
      }
      const endpoint = view?.pod?.endpoint ?? supervisor.route(sessionId)?.endpoint ?? null;
      if (!endpoint) throw err(PLANE_CODES.SANDBOX_UNAVAILABLE, `会话 ${sessionId} 的沙箱没有可用入口（endpoint 为空）`);
      const info = { endpoint, pod: view?.pod?.name ?? null, warmHit: Boolean(view?.pod?.warmHit), harness, at: now() };
      if (info.warmHit) stats.warmHits += 1;
      else stats.coldStarts += 1;
      admitted.set(sessionId, info);
      log?.log?.(`[session-plane] 会话 ${sessionId} → 沙箱 ${info.pod ?? "-"}（${info.warmHit ? "warm 命中" : "冷建"}）`);
      return info;
    })();
    inflightAdmit.set(sessionId, p);
    try {
      return await p;
    } finally {
      inflightAdmit.delete(sessionId);
    }
  }

  // 单会话串行：同一个会话的轮次排队（沙箱里同时只跑一轮），不同会话互不影响。
  async function serialize(sessionId, fn) {
    const prev = queues.get(sessionId) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    queues.set(sessionId, tail);
    const depth = (queueDepth.get(sessionId) ?? 0) + 1;
    queueDepth.set(sessionId, depth);
    try {
      return await run;
    } finally {
      const left = (queueDepth.get(sessionId) ?? 1) - 1;
      if (left <= 0) {
        queueDepth.delete(sessionId);
        // 只有当队列尾仍是自己这一条时才清，避免把后来者的尾巴删掉。
        if (queues.get(sessionId) === tail) queues.delete(sessionId);
      } else {
        queueDepth.set(sessionId, left);
      }
    }
  }

  async function postTurn(info, payload) {
    return k8s.postJson(info.endpoint, "/turn", payload);
  }

  async function turn(entry, sessionId, text, { onDelta, timeoutMs = null } = {}) {
    const sid = String(sessionId);
    return serialize(sid, async () => {
      const budgetMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : turnTimeoutMs;
      const runBefore = async (stageInfo) => {
        if (typeof beforeTurn !== "function") return;
        try {
          await beforeTurn({ sessionId: sid, entry, info: stageInfo });
        } catch (e) {
          stats.beforeTurnFailures += 1;
          log?.warn?.(`[session-plane] 会话 ${sid} turn 前 workspace 还原失败：${e?.message ?? e}`);
        }
      };
      let info = await ensure(entry, sid);
      await runBefore(info);
      let r = await postTurn(info, { input: text, timeoutMs: budgetMs });
      const code = r?.body?.error;
      if (r?.status === 409 && code === "NOT_BOUND") {
        // 沙箱活着但把会话丢了（Pod 被换过 / unbind 过）：重建一次，不无限重试。
        stats.readmits += 1;
        admitted.delete(sid);
        info = await ensure(entry, sid);
        await runBefore(info);
        r = await postTurn(info, { input: text, timeoutMs: budgetMs });
      }
      if (r?.status === 501 && r?.body?.error === "NO_HARNESS") {
        stats.noHarness += 1;
        throw err(PLANE_CODES.TURN_FAILED, `沙箱内没有 harness 执行体（501 NO_HARNESS）：这个会话的沙箱镜像没配 FACET_SESSION_TURN_CMD，拒绝伪造一轮`);
      }
      if (r?.status === 200 && r?.body?.ok === true) {
        stats.turns += 1;
        if (r.body.cancelled === true) return { text: "", cancelled: true, usage: null, sandbox: { pod: info.pod, warmHit: info.warmHit } };
        const out = r.body.output ?? {};
        const reply = typeof out.text === "string" ? out.text : "";
        // 命令式 harness 一批一批出不来的：整段文本在收尾时作为一次 delta 交出去（诚实：不是逐字流）。
        if (typeof onDelta === "function" && reply) onDelta(reply, false);
        if (typeof afterTurn === "function") {
          try {
            const hook = await afterTurn({ sessionId: sid, entry, info, reply });
            if (hook?.suspended) {
              stats.suspends += 1;
              admitted.delete(sid); // 沙箱已挂起删除：下次 ensure 走 supervisor.admit → wake 重建
            }
          } catch (e) {
            stats.afterTurnFailures += 1;
            log?.warn?.(`[session-plane] 会话 ${sid} turn 后挂起失败：${e?.message ?? e}`);
          }
        }
        return {
          text: reply,
          usage: out.usage ?? null,
          durationMs: out.durationMs ?? null,
          sandbox: { pod: info.pod, warmHit: info.warmHit, endpoint: info.endpoint },
        };
      }
      stats.failures += 1;
      const detail = r?.body?.detail ?? r?.body?.error ?? `status ${r?.status}`;
      throw err(PLANE_CODES.TURN_FAILED, `会话 ${sid} 的沙箱轮次失败：${detail}`, {
        status: r?.status,
        error: r?.body?.error ?? null,
        stderrTail: r?.body?.stderrTail ?? null,
      });
    });
  }

  async function cancel(_entry, sessionId, payload = {}) {
    const sid = String(sessionId);
    const info = admitted.get(sid);
    if (!info) return { stopped: "not-running" };
    const r = await k8s.postJson(info.endpoint, "/cancel", { sessionId: sid, ...payload });
    if (r?.status === 200) {
      stats.cancels += 1;
      return { stopped: r.body?.stopped ?? "unknown" };
    }
    return { stopped: "not-running", status: r?.status ?? 0 };
  }

  async function release(_entry, sessionId, reason = "client-release") {
    const sid = String(sessionId);
    admitted.delete(sid);
    try {
      return await supervisor.release(sid, reason);
    } catch (e) {
      if (e instanceof SupervisorError) return { ok: false, reason: e.code };
      throw e;
    }
  }

  // 进程退出/换版：名下会话的沙箱按纪律交回（能回收成 warm 就回收，不能就删）。
  async function releaseAll(reason = "bridge-stop") {
    const results = [];
    for (const sid of [...admitted.keys()]) results.push({ sessionId: sid, ...(await release(null, sid, reason).catch((e) => ({ ok: false, reason: e?.code ?? String(e) }))) });
    return results;
  }

  function snapshot() {
    return {
      ...stats,
      sessions: [...admitted.entries()].map(([sessionId, info]) => ({ sessionId, ...info })),
      supervisored: supervisor.snapshot?.() ?? null,
    };
  }

  return { ensure, turn, cancel, release, releaseAll, snapshot, admitted, stats };
}
