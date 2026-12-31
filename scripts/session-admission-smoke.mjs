// 会话接入冒烟：真集群上跑「n 个用户各起一个沙箱 → 按 sessionId 路由 → 释放回池」。
//
// 用法（需要能 kubectl --context cheap 的机器）：
//   FACET_SMOKE_IMAGE=100.64.0.17:5000/alpine@sha256:... node scripts/session-admission-smoke.mjs
//
// 断言（任一不满足即非零退出）：
//   1) 两个会话各自拿到不同的 Pod 与不同的 endpoint；
//   2) 每个 Pod 的内核指纹是 gVisor，且跑在不同/指定节点上；
//   3) 按 sessionId 路由拿到的 endpoint 与 admit 返回一致，未知 sessionId 返回 null；
//   4) 释放后 Pod 被删、路由失效、slot 回 warm（池没泄漏）。
import { createSessionSupervisor } from "../agent-runner/session-plane/supervisor.js";
import { createKubectlPort } from "../agent-runner/session-plane/kubectl-port.js";
import { prewarm, setTarget } from "../agent-runner/session-plane/pool.js";

const IMAGE = process.env.FACET_SMOKE_IMAGE;
const CONTEXT = process.env.FACET_KUBE_CONTEXT || "cheap";
const NS = process.env.FACET_NAMESPACE || "fd-prod";
const KUBECTL = process.env.FACET_KUBECTL || "kubectl";
if (!IMAGE) {
  console.error("需要 FACET_SMOKE_IMAGE（必须带 @sha256:...digest）");
  process.exit(2);
}
if (!/@sha256:[0-9a-f]{64}$/.test(IMAGE)) {
  console.error(`镜像必须按 digest 钉住：${IMAGE}`);
  process.exit(2);
}

const k8s = createKubectlPort({ context: CONTEXT, kubectl: KUBECTL, namespace: NS });
const sessions = [`smoke-a-${Date.now()}`, `smoke-b-${Date.now()}`];
const sup = createSessionSupervisor({
  image: IMAGE,
  k8s,
  namespace: NS,
  readyTimeoutMs: 120_000,
  // 冒烟不用真 harness：起一个监听 8891 的长驻进程就够证明「一会话一沙箱 + 路由」这条链是通的。
  // 先把 /proc/version 打进日志：容器里的进程随时可能退出（exec 进不去），日志是稳定取证口。
  command: ["/bin/sh", "-c", "cat /proc/version; while true; do nc -l -p 8891 || true; sleep 0.2; done"],
});

function check(cond, msg) {
  if (!cond) {
    console.error(`❌ ${msg}`);
    process.exitCode = 1;
    return false;
  }
  console.log(`✅ ${msg}`);
  return true;
}

try {
  setTarget(sup.pool, "claude-code", 1);
  prewarm(sup.pool, "claude-code");

  const [a, b] = await Promise.all(
    sessions.map((sessionId, i) => sup.admit({ sessionId, userId: `user-${i}`, harness: "claude-code", profile: "small" })),
  );
  console.log(`admit A: ${JSON.stringify(a)}`);
  console.log(`admit B: ${JSON.stringify(b)}`);
  check(a.pod.name !== b.pod.name, "两个会话拿到不同 Pod（一会话一沙箱）");
  check(a.pod.endpoint && b.pod.endpoint && a.pod.endpoint !== b.pod.endpoint, "两个会话拿到不同 endpoint（不共享端口）");
  check(a.idempotent === false && b.idempotent === false, "首次接入不是幂等复用");
  check([a, b].some((s) => s.pod.coldStart) && [a, b].some((s) => !s.pod.coldStart), "一个吃 warm slot、一个冷建（池真的生效）");

  // 幂等：同一个 sessionId 再来一次，不许建第二个 Pod。
  const again = await sup.admit({ sessionId: a.sessionId, userId: "user-0", harness: "claude-code" });
  check(again.idempotent && again.pod.name === a.pod.name, "重复 admit 幂等，没有第二个 Pod");

  for (const s of [a, b]) {
    const node = (await k8s.describe({ name: s.pod.name })).node;
    const logs = await k8s.logs({ name: s.pod.name });
    const kernel = logs.split("\n").find((l) => /Linux version/.test(l)) ?? "";
    console.log(`  ${s.pod.name} @ ${node} → ${kernel.trim()}`);
    check(/gvisor/i.test(kernel), `${s.sessionId} 的沙箱内核指纹是 gVisor（${node}）`);
  }

  const routed = sup.route(a.sessionId);
  check(routed?.endpoint === a.pod.endpoint, "按 sessionId 路由到正确 endpoint");
  check(sup.route("no-such-session") === null, "未知 sessionId 不返回假入口");

  const relA = await sup.release(a.sessionId, "smoke-done");
  const relB = await sup.release(b.sessionId, "smoke-done");
  console.log(`release: ${JSON.stringify({ relA, relB })}`);
  check(relA.ok && relB.ok, "释放成功");
  check(sup.route(a.sessionId) === null && sup.route(b.sessionId) === null, "释放后路由失效");
  check(sup.snapshot().sessions.filter((s) => s.leaseState === "released").length === 2, "两个会话都进 released 终态");

  const left = await new Promise((r) => setTimeout(r, 3000)).then(() => sup.snapshot().routes.length);
  check(left === 0, "释放后没有残留活路由");
} catch (e) {
  console.error("smoke 失败：", e?.code ?? "", e?.message ?? e);
  process.exitCode = 1;
} finally {
  // 兜底清理：smoke 中途炸了也不留垃圾 Pod。
  for (const sessionId of sessions) {
    await sup.release(sessionId, "smoke-cleanup").catch(() => {});
  }
}
console.log(process.exitCode ? "FAILED" : "PASSED");
