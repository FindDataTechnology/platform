// 会话接入层的离线回归：用假的 k8s 端口验证「一会话一沙箱 + 按 sessionId 路由 + 崩溃换 slot +
// 释放回池 + 重启靠日志重建」，不依赖集群（集群侧真跑见 scripts/session-admission-smoke.mjs）。
import assert from "node:assert/strict";
import { createSessionSupervisor, SupervisorError } from "../agent-runner/session-plane/supervisor.js";
import { prewarm, setTarget } from "../agent-runner/session-plane/pool.js";
import { verify } from "../agent-runner/session-plane/session-log.js";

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
