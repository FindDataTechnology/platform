// 会话接入层的离线回归：用假的 k8s 端口验证「一会话一沙箱 + 按 sessionId 路由 + 崩溃换 slot +
// 释放回池 + 重启靠日志重建」，不依赖集群（集群侧真跑见 scripts/session-admission-smoke.mjs）。
import assert from "node:assert/strict";
import { createSessionSupervisor, SupervisorError } from "../agent-runner/session-plane/supervisor.js";
import { prewarm, setTarget } from "../agent-runner/session-plane/pool.js";
import { verify } from "../agent-runner/session-plane/session-log.js";
import { createSessionRunner } from "../agent-runner/session-plane/session-runner.js";
import { verifyGrant } from "../agent-runner/session-plane/egress-sidecar.js";

const IMG = `registry.example.test:5000/alpine@sha256:${"c".repeat(64)}`;
let pass = 0;
let fail = 0;
const checks = [];
const check = (name, fn) => checks.push([name, fn]);

function fakeK8s({ failOn = null } = {}) {
  const pods = new Map();
  const calls = { apply: 0, delete: 0 };
  return {
    pods,
    calls,
    async apply(spec) {
      calls.apply += 1;
      const name = spec.metadata.name;
      if (failOn && name.includes(failOn)) throw new Error("pod 永远 Pending（fake）");
      pods.set(name, { spec, endpoint: `http://10.42.0.${pods.size + 10}:8891` });
      return { name };
    },
    async waitReady({ name }) {
      const p = pods.get(name);
      if (!p) throw new Error(`未知 pod ${name}`);
      return { endpoint: p.endpoint };
    },
    async endpointOf({ name }) {
      return pods.get(name)?.endpoint ?? null;
    },
    async delete({ name }) {
      calls.delete += 1;
      pods.delete(name);
    },
  };
}

check("接入：一会话一沙箱（两个会话两个 Pod，endpoint 不同）", async () => {
  const k8s = fakeK8s();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  const a = await sup.admit({ sessionId: "s-a", userId: "u1", harness: "claude-code" });
  const b = await sup.admit({ sessionId: "s-b", userId: "u2", harness: "claude-code" });
  assert.notEqual(a.pod.name, b.pod.name);
  assert.notEqual(a.pod.endpoint, b.pod.endpoint);
  assert.equal(k8s.pods.size, 2);
  assert.equal(sup.snapshot().routes.length, 2);
});

check("会话授信：配了 gatewayGrantKey 后，冷建把会话 grant 放进沙箱 env（且能验签、属本会话）；warm 走 /bind 下发；不配就不放", async () => {
  const GKEY = "sup-grant-key-1";
  const k8s = fakeK8s();
  // warm 认领时 bind 一下并记录 payload
  const binds = [];
  k8s.bind = async ({ name, payload }) => {
    binds.push({ name, payload });
    return { ok: true };
  };
  k8s.label = async () => {};
  const sup = createSessionSupervisor({ image: IMG, k8s, gatewayGrantKey: GKEY });
  const cold = await sup.admit({ sessionId: "s-cold", userId: "u1", harness: "claude-code" });
  const spec = k8s.pods.get(cold.pod.name).spec;
  const env = Object.fromEntries(spec.spec.containers[0].env.map((e) => [e.name, e.value]));
  assert.ok(env.FACET_SESSION_GRANT, "冷建沙箱 env 带 FACET_SESSION_GRANT");
  const v = verifyGrant(env.FACET_SESSION_GRANT, { key: GKEY, sessionId: "s-cold" });
  assert.equal(v.ok, true, "签发给调度层的 grant 网关验签通过，且 sid 就是本会话");
  assert.equal(verifyGrant(env.FACET_SESSION_GRANT, { key: GKEY, sessionId: "s-other" }).reason, "WRONG_SESSION", "不能拿去当别的会话用");

  await sup.fillWarm({ harness: "claude-code", count: 1 });
  const warm = await sup.admit({ sessionId: "s-warm", userId: "u2", harness: "claude-code" });
  assert.equal(warm.pod.coldStart, false, "warm 命中（不新建 Pod）");
  const b = binds.find((x) => x.payload.sessionId === "s-warm");
  assert.ok(b?.payload?.grant, "warm 沙箱在 /bind 时拿到会话 grant");
  assert.equal(verifyGrant(b.payload.grant, { key: GKEY, sessionId: "s-warm" }).ok, true);

  const k8sPlain = fakeK8s();
  const plain = createSessionSupervisor({ image: IMG, k8s: k8sPlain });
  const none = await plain.admit({ sessionId: "s-plain", userId: "u3", harness: "claude-code" });
  const env2 = k8sPlain.pods.get(none.pod.name).spec.spec.containers[0].env.map((e) => e.name);
  assert.ok(!env2.includes("FACET_SESSION_GRANT"), "未配 gatewayGrantKey 时沙箱里没有 grant（不签发无签名密钥的授信）");
});

check("接入：重复 admit 幂等，不会建第二个 Pod；改 harness 直接拒", async () => {
  const k8s = fakeK8s();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  const first = await sup.admit({ sessionId: "s-a", userId: "u1", harness: "claude-code" });
  const again = await sup.admit({ sessionId: "s-a", userId: "u1", harness: "claude-code" });
  assert.equal(again.idempotent, true);
  assert.equal(again.pod.name, first.pod.name);
  assert.equal(k8s.calls.apply, 1);
  await assert.rejects(() => sup.admit({ sessionId: "s-a", userId: "u1", harness: "gemini" }), (e) => e.code === "SESSION_HARNESS_CONFLICT");
});

check("接入：warm slot 复用与冷建都记在池账上", async () => {
  const k8s = fakeK8s();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  setTarget(sup.pool, "claude-code", 1);
  prewarm(sup.pool, "claude-code");
  const a = await sup.admit({ sessionId: "s-a", userId: "u1", harness: "claude-code" });
  const b = await sup.admit({ sessionId: "s-b", userId: "u2", harness: "claude-code" });
  assert.equal(a.pod.coldStart, false, "第一个应吃 warm slot");
  assert.equal(b.pod.coldStart, true, "第二个应冷建");
  assert.equal(sup.pool.warmHits, 1);
  assert.equal(sup.pool.coldStarts, 1);
});

check("配额：并发到上限显式拒绝，且不建 Pod（不排队、不偷偷放过）", async () => {
  const k8s = fakeK8s();
  const sup = createSessionSupervisor({ image: IMG, k8s, limits: { maxConcurrent: 1, cpuSecondsPerDay: 7200, diskGiB: 20 } });
  await sup.admit({ sessionId: "s-a", userId: "u1", harness: "claude-code" });
  assert.equal(k8s.pods.size, 1);
  await assert.rejects(
    () => sup.admit({ sessionId: "s-b", userId: "u1", harness: "claude-code" }),
    (e) => e.code === "ADMISSION_REJECTED" && e.detail.reason === "concurrent-limit" && k8s.pods.size === 1,
  );
});

check("沙箱起不来：会话进 failed、slot 不泄漏、错误可解释", async () => {
  const k8s = fakeK8s({ failOn: "broken" });
  const sup = createSessionSupervisor({ image: IMG, k8s });
  await assert.rejects(() => sup.admit({ sessionId: "broken", userId: "u1", harness: "claude-code" }), (e) => e.code === "SANDBOX_FAILED");
  const snap = sup.snapshot();
  assert.equal(snap.sessions[0].leaseState, "failed");
  assert.equal(sup.route("broken"), null);
  assert.equal(sup.pool.slots.filter((s) => s.state === "claimed").length, 0, "失败的 slot 应该被释放");
});

check("崩溃恢复：sessionId 不变、换新 slot、attempts+1、旧 Pod 被删", async () => {
  const k8s = fakeK8s();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  const first = await sup.admit({ sessionId: "s-a", userId: "u1", harness: "claude-code" });
  const recovered = await sup.recover("s-a", { reason: "pod-killed" });
  assert.equal(recovered.sessionId, "s-a");
  assert.notEqual(recovered.slotId, first.slotId, "应换 slot");
  assert.equal(recovered.attempts, 2);
  assert.notEqual(recovered.pod.name, first.pod.name);
  assert.equal(k8s.pods.has(first.pod.name), false, "旧 Pod 必须删掉，不能两个沙箱挂同一个会话");
  assert.equal(sup.snapshot().routes.length, 1);
});

check("释放：Pod 被删、路由失效、slot 按 target 回 warm 或丢弃", async () => {
  const k8s = fakeK8s();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  setTarget(sup.pool, "claude-code", 1);
  await sup.admit({ sessionId: "s-a", userId: "u1", harness: "claude-code" });
  const rel = await sup.release("s-a");
  assert.equal(rel.ok, true);
  assert.equal(rel.kept, "warm");
  assert.equal(k8s.pods.size, 0);
  assert.equal(sup.route("s-a"), null);
  assert.equal(sup.snapshot().sessions[0].leaseState, "released");

  const b = await sup.admit({ sessionId: "s-b", userId: "u2", harness: "claude-code" });
  setTarget(sup.pool, "claude-code", 0);
  const rel2 = await sup.release("s-b");
  assert.equal(rel2.kept, "dropped", "池已够时释放应丢弃而不是白占槽位");
  assert.ok(b.pod.name);
});

check("重启重建：从 append-only 日志恢复路由与会话表，且哈希链可验", async () => {
  const k8s = fakeK8s();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  await sup.admit({ sessionId: "s-a", userId: "u1", harness: "claude-code" });
  const released = await sup.admit({ sessionId: "s-b", userId: "u2", harness: "claude-code" });
  await sup.release("s-b");

  const entries = new Map();
  for (const [id, st] of sup.sessions) {
    assert.equal(verify(st.log).ok, true);
    entries.set(id, [...st.log.entries]);
  }

  const revived = createSessionSupervisor({ image: IMG, k8s });
  const stats = revived.restore(entries);
  assert.equal(stats.sessions, 2);
  assert.equal(stats.active, 1, "只有未释放的那个会话是活的");
  assert.equal(revived.route("s-a")?.endpoint, sup.route("s-a")?.endpoint, "重启后按 sessionId 仍路由到同一个沙箱");
  assert.equal(revived.route("s-b"), null, "已释放的会话不得复活");
  assert.ok(released.pod.name);
});

check("日志篡改：restore 会拒绝被改过的日志（不装看不见）", async () => {
  const k8s = fakeK8s();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  await sup.admit({ sessionId: "s-a", userId: "u1", harness: "claude-code" });
  const entries = new Map([["s-a", [...sup.sessions.get("s-a").log.entries]]]);
  entries.get("s-a")[0].payload.slotId = "tampered";
  const revived = createSessionSupervisor({ image: IMG, k8s });
  assert.throws(() => revived.restore(entries), (e) => e instanceof SupervisorError && e.code === "LOG_CORRUPT");
});

// warm 池用的是「真起着的沙箱」：假 k8s 里每个 Pod 都拉一个真 session-runner（本机端口），
// /bind 与 /unbind 走真 HTTP，所以测试断言的是沙箱自己的回答，不是池账自说自话。
function fakeK8sWithRunners() {
  const pods = new Map();
  const calls = { apply: 0, delete: 0, bind: 0, unbind: 0 };
  const post = async (endpoint, p, body) => {
    const r = await fetch(`${endpoint}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return {
    pods,
    calls,
    async apply(spec) {
      calls.apply += 1;
      const name = spec.metadata.name;
      const env = Object.fromEntries((spec.spec.containers[0].env ?? []).map((e) => [e.name, e.value]));
      const runner = createSessionRunner({
        harness: env.FACET_HARNESS,
        sessionId: env.FACET_SESSION_ID || null,
        userId: env.FACET_USER_ID || null,
        port: 0,
        host: "127.0.0.1",
      });
      const { port } = await runner.listen();
      pods.set(name, { spec, endpoint: `http://127.0.0.1:${port}`, runner, labels: { ...spec.metadata.labels } });
      return { name };
    },
    async waitReady({ name }) {
      const p = pods.get(name);
      if (!p) throw new Error(`未知 pod ${name}`);
      return { endpoint: p.endpoint };
    },
    async endpointOf({ name }) {
      return pods.get(name)?.endpoint ?? null;
    },
    async delete({ name }) {
      calls.delete += 1;
      const p = pods.get(name);
      if (p) await p.runner.close().catch(() => {});
      pods.delete(name);
    },
    async bind({ endpoint, payload }) {
      calls.bind += 1;
      const r = await post(endpoint, "/bind", payload);
      return { ok: r.status === 200 && r.body?.ok === true, ...r };
    },
    async unbind({ endpoint, payload }) {
      calls.unbind += 1;
      const r = await post(endpoint, "/unbind", payload);
      return { ok: r.status === 200 && r.body?.ok === true, ...r };
    },
    async label({ name, labels }) {
      const p = pods.get(name);
      if (!p) return;
      for (const [k, v] of Object.entries(labels)) {
        if (v === null) delete p.labels[k];
        else p.labels[k] = v;
      }
    },
  };
}

check("warm 池：预建沙箱被 /bind 认领（不建新 Pod）；release 退回 warm，下一次接入命中同一个 Pod", async () => {
  const k8s = fakeK8sWithRunners();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  setTarget(sup.pool, "claude-code", 1);
  prewarm(sup.pool, "claude-code");
  const [warmPod] = await sup.fillWarm({ harness: "claude-code", count: 1 });
  assert.ok(warmPod?.name, "fillWarm 要真建出 Pod");
  assert.equal(k8s.pods.get(warmPod.name).runner.state.bound, false, "warm 沙箱出生时不得绑定任何会话");
  assert.equal(k8s.pods.get(warmPod.name).labels["facet.io/warm"], "true");
  assert.equal(k8s.pods.get(warmPod.name).labels["facet.io/session"], undefined, "warm 沙箱不得先挂会话标签");

  const a = await sup.admit({ sessionId: "s-w1", userId: "u1", harness: "claude-code" });
  assert.equal(a.pod.name, warmPod.name, "第一个会话应吃预建的 warm 沙箱");
  assert.equal(a.pod.warmHit, true);
  assert.equal(a.pod.coldStart, false);
  assert.equal(k8s.pods.size, 1, "认领 warm 沙箱不许再建 Pod");
  assert.equal(k8s.calls.apply, 1, "只有 fillWarm 那一次 apply");
  assert.equal(k8s.pods.get(warmPod.name).runner.state.sessionId, "s-w1", "沙箱里的 runner 必须真绑上了这个会话");
  assert.equal(k8s.pods.get(warmPod.name).labels["facet.io/session"], "s-w1");
  assert.equal(k8s.pods.get(warmPod.name).labels["facet.io/warm"], undefined, "被认领后不再标 warm");

  const b = await sup.admit({ sessionId: "s-w2", userId: "u2", harness: "claude-code" });
  assert.notEqual(b.pod.name, warmPod.name, "warm 池空了就冷建");
  assert.equal(b.pod.coldStart, true);
  assert.equal(k8s.pods.size, 2);
  assert.equal(k8s.pods.get(b.pod.name).runner.state.sessionId, "s-w2", "冷建沙箱出生即绑到真 sessionId（不是 Pod 名）");

  const relA = await sup.release("s-w1");
  assert.equal(relA.kept, "warm-pod", "池里还要 warm 槽位：沙箱解绑后退回 warm，不删");
  assert.equal(k8s.pods.has(warmPod.name), true);
  assert.equal(k8s.pods.get(warmPod.name).runner.state.bound, false, "退回 warm 必须真解绑");
  assert.equal(k8s.pods.get(warmPod.name).labels["facet.io/warm"], "true");
  assert.equal(k8s.pods.get(warmPod.name).labels["facet.io/session"], undefined);
  assert.equal(sup.route("s-w1"), null, "释放后路由失效，哪怕 Pod 还活着");

  const c = await sup.admit({ sessionId: "s-w3", userId: "u3", harness: "claude-code" });
  assert.equal(c.pod.name, warmPod.name, "下一个会话应命中退回 warm 的同一个 Pod（不冷启）");
  assert.equal(c.pod.warmHit, true);
  assert.equal(k8s.pods.get(warmPod.name).runner.state.sessionId, "s-w3", "同一沙箱改绑到新会话");
  assert.equal(k8s.pods.get(warmPod.name).runner.state.bindCount, 2, "一次退回 + 一次再认领 = 两次绑定");
  await sup.release("s-w3");
  await sup.release("s-w2");
  for (const p of k8s.pods.values()) await p.runner.close().catch(() => {});
});

check("warm 池：认领失败的 warm 沙箱被删掉并回落冷建（不把死沙箱当命中）", async () => {
  const k8s = fakeK8sWithRunners();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  const [dead] = await sup.fillWarm({ harness: "claude-code", count: 1 });
  await k8s.pods.get(dead.name).runner.close(); // 沙箱里的 runner 死了（/bind 连不上）
  const a = await sup.admit({ sessionId: "s-x", userId: "u1", harness: "claude-code" });
  assert.notEqual(a.pod.name, dead.name);
  assert.equal(a.pod.warmHit, false, "没能 /bind 的沙箱不能算 warm 命中");
  assert.equal(k8s.pods.has(dead.name), false, "坏掉的 warm 沙箱要删掉，不许留在池里");
  assert.equal(sup.warmSnapshot().length, 0);
  assert.equal(k8s.pods.size, 1);
});

check("warm 池：可缩到 0 —— 空闲 warm 沙箱被 reapWarm 删掉并销账，认领中的会话 Pod 不受影响", async () => {
  const k8s = fakeK8sWithRunners();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  const [, w2] = await sup.fillWarm({ harness: "claude-code", count: 2 });
  assert.equal(sup.warmSnapshot().length, 2);
  const a = await sup.admit({ sessionId: "s-reap", userId: "u1", harness: "claude-code" });
  assert.equal(a.pod.warmHit, true, "先从 warm 池认领一个");

  const r = await sup.reapWarm({ harness: "claude-code", idleMs: 0 });
  assert.deepEqual(r.reaped, [w2.name], "空着的那个 warm 沙箱被回收");
  assert.equal(sup.warmSnapshot().length, 0, "warm 账清零（缩到 0）");
  assert.equal(k8s.pods.has(w2.name), false, "被 reap 的 warm Pod 必须真删");
  assert.equal(k8s.pods.has(a.pod.name), true, "认领中的会话 Pod 不能被 warm 回收碰到");

  // keep 语义：摆回 2 个 warm，keep=1 时只回收 1 个
  await sup.fillWarm({ harness: "claude-code", count: 2 });
  const r2 = await sup.reapWarm({ harness: "claude-code", idleMs: 0, keep: 1 });
  assert.equal(r2.reaped.length, 1);
  assert.equal(sup.warmSnapshot().length, 1);

  await sup.release("s-reap");
  for (const p of k8s.pods.values()) await p.runner.close().catch(() => {});
});

check("6.1 日志 sink：每条事件都落 sink（含 userId），异步失败计入 snapshot.logSinkErrors", async () => {
  const k8s = fakeK8s();
  const seen = [];
  const sup = createSessionSupervisor({
    image: IMG,
    k8s,
    logSink: ({ sessionId, entry }) => {
      seen.push({ sessionId, ...entry });
    },
  });
  await sup.admit({ sessionId: "s-sink", userId: "u9", harness: "claude-code" });
  const st = sup.sessions.get("s-sink");
  assert.equal(seen.length, st.log.entries.length, "每个事件都要进 sink");
  assert.deepEqual(seen.map((e) => e.seq), st.log.entries.map((e) => e.seq));
  assert.equal(seen[0].type, "session.started");
  assert.equal(seen[0].payload.userId, "u9", "session.started 要带 userId（重放恢复要靠它重建租约）");
  assert.equal(sup.snapshot().logSinkErrors, 0);

  const bad = createSessionSupervisor({ image: IMG, k8s: fakeK8s(), logSink: async () => { throw new Error("pg down"); } });
  await bad.admit({ sessionId: "s-bad", userId: "u1", harness: "claude-code" });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(bad.snapshot().logSinkErrors >= 1, "异步 sink 失败不能吞掉，要能数出来");
});

check("6.1 wake：新进程从日志重放恢复（重新 claim slot / 新 Pod -a2 / 旧 Pod 删 / 链继续；重复 wake 复用；篡改拒绝）", async () => {
  const k8s = fakeK8s();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  const first = await sup.admit({ sessionId: "s-wake", userId: "u7", harness: "claude-code" });
  const entries = [...sup.sessions.get("s-wake").log.entries];
  const oldPod = first.pod.name;
  const stored = new Map([["s-wake", entries]]);
  const revived = createSessionSupervisor({ image: IMG, k8s, loadLog: async (sid) => stored.get(sid) ?? [] });
  const w = await revived.wake("s-wake", { reason: "process-restart" });
  assert.equal(w.sessionId, "s-wake", "sessionId 不变");
  assert.equal(w.woken, true);
  assert.equal(w.replayed, true);
  assert.equal(w.events, entries.length);
  assert.equal(w.leaseState, "running");
  assert.notEqual(w.slotId, first.slotId, "wake 要重新 claim 一个 slot");
  assert.match(w.pod.name, /-a2$/);
  assert.equal(k8s.pods.has(oldPod), false, "旧 Pod 要删掉");
  assert.equal(k8s.pods.has(w.pod.name), true);
  assert.equal(revived.route("s-wake")?.pod, w.pod.name);
  const log = revived.sessions.get("s-wake").log;
  assert.equal(verify(log).ok, true, "续写后的哈希链仍可验");
  const added = log.entries.slice(entries.length).map((e) => e.type);
  assert.ok(added.includes("session.woken"), "wake 本身也要进日志");
  assert.ok(added.includes("sandbox.ready"));
  stored.set("s-wake", [...log.entries]);
  const again = await revived.wake("s-wake");
  assert.equal(again.reused, true, "活着的会话重复 wake 直接复用");
  assert.equal(again.replayed, false);
  assert.equal(again.pod.name, w.pod.name);

  const tampered = entries.map((e) => ({ ...e, payload: { ...e.payload } }));
  tampered[0].payload.harness = "tampered";
  const bad = createSessionSupervisor({ image: IMG, k8s: fakeK8s(), logRestore: new Map([["s-bad", tampered]]) });
  await assert.rejects(() => bad.wake("s-bad"), (e) => e instanceof SupervisorError && e.code === "LOG_CORRUPT");
  assert.equal(bad.snapshot().routes.length, 0, "坏日志不许拿来建沙箱");
  assert.deepEqual(bad.snapshot().logCorrupt, ["s-bad"]);
});

check("6.1 wake：重放出来已是终态的会话不复活（woken:false, released:true），不建 Pod", async () => {
  const k8s = fakeK8s();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  await sup.admit({ sessionId: "s-rel", userId: "u1", harness: "claude-code" });
  await sup.release("s-rel");
  const entries = [...sup.sessions.get("s-rel").log.entries];
  const before = k8s.calls.apply;
  const fresh = createSessionSupervisor({ image: IMG, k8s, logRestore: new Map([["s-rel", entries]]) });
  const w = await fresh.wake("s-rel");
  assert.equal(w.woken, false);
  assert.equal(w.released, true);
  assert.equal(w.leaseState, "released");
  assert.equal(k8s.calls.apply, before, "终态会话 wake 不建 Pod");
  assert.equal(fresh.route("s-rel"), null);
});

check("6.2 suspend：turn 边界挂起 → parked / Pod 删 / slot 还池 / 路由失效；再 admit 走 wake 恢复（新 Pod -a2）", async () => {
  const k8s = fakeK8s();
  const sup = createSessionSupervisor({ image: IMG, k8s });
  const first = await sup.admit({ sessionId: "s-susp", userId: "u1", harness: "claude-code" });
  const digest = "a".repeat(64);
  const s = await sup.suspend("s-susp", { reason: "turn-end", workspaceManifest: digest });
  assert.equal(s.suspended, true);
  assert.equal(s.leaseState, "parked");
  assert.equal(s.workspaceManifest, digest);
  assert.equal(sup.route("s-susp"), null, "挂起后无入口");
  assert.equal(k8s.pods.has(first.pod.name), false, "挂起要删 Pod 归还 CPU/内存");
  assert.equal(sup.pool.slots.filter((sl) => sl.state === "claimed").length, 0, "slot 要还池");
  const entries = sup.sessions.get("s-susp").log.entries;
  assert.equal(entries.at(-1).type, "session.suspended");
  assert.equal(entries.at(-1).payload.workspaceManifest, digest);
  assert.equal(verify(sup.sessions.get("s-susp").log).ok, true);

  const resumed = await sup.admit({ sessionId: "s-susp", userId: "u1", harness: "claude-code" });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.woken, true);
  assert.equal(resumed.leaseState, "running");
  assert.equal(resumed.attempts, 2);
  assert.match(resumed.pod.name, /-a2$/);
  assert.equal(k8s.pods.has(resumed.pod.name), true);
  assert.equal(sup.route("s-susp")?.pod, resumed.pod.name, "恢复后按 sessionId 仍能路由");
});

for (const [name, fn] of checks) {
  try {
    await fn();
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail += 1;
    console.error(`  NOT OK  ${name}\n        ${e?.message ?? e}`);
  }
}
console.log(`\n${pass}/${checks.length} checks passed${fail ? `, ${fail} failed` : ""}`);
process.exit(fail ? 1 : 0);
