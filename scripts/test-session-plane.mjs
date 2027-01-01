// 会话沙箱执行面（session-plane）回归：14 条，真跑纯函数内核。
//
// 覆盖设计 v2 的七条不变式里可离线判定的部分：会话是调度单元、手可丢弃、状态外置、
// 隔离下沉到 RuntimeClass、凭证不进沙箱、冷启动靠 warm pool、配额显式拒绝。
// 集群侧的实测（runsc 生效、NetworkPolicy 真拦）另有探针，不在本文件里冒充。

import assert from "node:assert/strict";
import { createLease, applyEvent, reschedule, isTerminal, LeaseError } from "../agent-runner/session-plane/lease.js";
import { createPool, claim, release, prewarm, plan, setTarget, snapshot, admitByCapacity } from "../agent-runner/session-plane/pool.js";
import { buildSandboxPodSpec, assertSandboxSpec, buildNetworkPolicy, RESOURCE_PROFILES } from "../agent-runner/session-plane/sandbox-spec.js";
import { createSessionLog, append, slice, verify, replay } from "../agent-runner/session-plane/session-log.js";
import { decideAdmission, shouldReclaimImage } from "../agent-runner/session-plane/quota.js";

let pass = 0;
let fail = 0;
const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const IMG = `ccr.ccs.tencentyun.com/finddata/runtime-acp-claude-code@sha256:${"a".repeat(64)}`;

check("租约：created→claimed→running→park→resume(新 slot)→released，会话不变、slot 换、attempts=2", () => {
  let l = createLease({ sessionId: "s1", userId: "u1", harness: "claude-code", now: 1 });
  l = applyEvent(l, { type: "claim", slotId: "slot-a", at: 2 });
  l = applyEvent(l, { type: "start", at: 3 });
  l = applyEvent(l, { type: "park", reason: "idle", at: 4 });
  assert.equal(l.state, "parked");
  l = applyEvent(l, { type: "resume", slotId: "slot-b", at: 5 });
  assert.equal(l.state, "claimed");
  assert.equal(l.sessionId, "s1");
  assert.equal(l.slotId, "slot-b");
  assert.equal(l.attempts, 2);
  l = applyEvent(l, { type: "release", at: 6 });
  assert.equal(l.state, "released");
  assert.equal(isTerminal(l), true);
  assert.deepEqual(l.history.map((h) => h.state), ["created", "claimed", "running", "parked", "claimed", "released"]);
});

check("租约：终态不可复活（released 再 claim 抛 ILLEGAL_TRANSITION）", () => {
  let l = createLease({ sessionId: "s2", userId: "u1", harness: "qwen", now: 1 });
  l = applyEvent(l, { type: "claim", slotId: "x", at: 2 });
  l = applyEvent(l, { type: "release", at: 3 });
  assert.throws(() => applyEvent(l, { type: "claim", slotId: "y", at: 4 }), (e) => e instanceof LeaseError && e.code === "ILLEGAL_TRANSITION");
});

check("租约：同一会话不得并行占两个 slot（第二次 claim 抛 ALREADY_ACTIVE）", () => {
  const l = applyEvent(createLease({ sessionId: "s3", userId: "u1", harness: "gemini", now: 0 }), { type: "claim", slotId: "a", at: 1 });
  assert.throws(() => applyEvent(l, { type: "claim", slotId: "b", at: 2 }), (e) => e.code === "ALREADY_ACTIVE");
});

check("租约：崩溃重调度保留 sessionId、换新 slot（手可丢弃）", () => {
  const l = applyEvent(createLease({ sessionId: "s4", userId: "u1", harness: "opencode", now: 0 }), { type: "claim", slotId: "old", at: 1 });
  const r = reschedule(l, { slotId: "fresh", reason: "sandbox-crash", at: 9 });
  assert.equal(r.sessionId, "s4");
  assert.equal(r.slotId, "fresh");
  assert.equal(r.attempts, 2);
  assert.equal(r.state, "claimed");
});

check("池：一个 warm slot 只服务一个会话，第二个会话必须冷建", () => {
  const pool = createPool({ targets: { "claude-code": 1 } });
  prewarm(pool, "claude-code");
  const a = claim(pool, { harness: "claude-code", sessionId: "s-a", now: 1 });
  const b = claim(pool, { harness: "claude-code", sessionId: "s-b", now: 2 });
  assert.equal(a.kind, "warm");
  assert.equal(b.kind, "cold");
  assert.notEqual(a.slotId, b.slotId);
  assert.equal(snapshot(pool).coldStarts, 1);
});

check("池：同一会话重复认领被拒（invariant：会话是唯一天平的一端）", () => {
  const pool = createPool({ targets: { qwen: 1 } });
  prewarm(pool, "qwen");
  claim(pool, { harness: "qwen", sessionId: "s-dup", now: 1 });
  const again = claim(pool, { harness: "qwen", sessionId: "s-dup", now: 2 });
  assert.equal(again.kind, "rejected");
  assert.equal(again.reason, "session-already-claimed");
});

check("池：释放未超 target 回 warm，超 target 直接丢弃（不白占内存）", () => {
  const pool = createPool({ targets: { gemini: 1 } });
  prewarm(pool, "gemini");
  const a = claim(pool, { harness: "gemini", sessionId: "s-a", now: 1 });
  const b = claim(pool, { harness: "gemini", sessionId: "s-b", now: 2 });
  assert.equal(a.kind, "warm");
  assert.equal(b.kind, "cold");
  // warm=0；释放 a 应回 warm（未超 target=1）
  assert.equal(release(pool, { slotId: a.slotId, now: 3 }).kept, "warm");
  assert.equal(snapshot(pool).byHarness.gemini.warm, 1);
  // warm 已到 target；释放 b 应丢弃（否则空闲槽会无限堆积）
  assert.equal(release(pool, { slotId: b.slotId, now: 4 }).kept, "dropped");
  assert.equal(snapshot(pool).slots, 1);
});

check("池：plan() 夹取 p95×guard 且受 floor/max 约束", () => {
  assert.equal(plan({ p95Concurrency: 0 }), 1);
  assert.equal(plan({ p95Concurrency: 3, guard: 1.2 }), 4);
  assert.equal(plan({ p95Concurrency: 100, max: 8 }), 8);
  const pool = createPool({ targets: {} });
  assert.equal(setTarget(pool, "dsh", 99), 8);
});

check("容量：单节点密度上限到了就拒绝，不排队", () => {
  assert.equal(admitByCapacity({ nodes: 3, maxSandboxesPerNode: 20, active: 59 }).admit, true);
  const full = admitByCapacity({ nodes: 3, maxSandboxesPerNode: 20, active: 60 });
  assert.equal(full.admit, false);
  assert.equal(full.reason, "cluster-capacity");
});

check("沙箱 spec：合规 spec 零违反项（gvisor + 标签 + 只读根 + drop ALL + 无 hostPort + digest 钉住）", () => {
  const spec = buildSandboxPodSpec({ sessionId: "sess-ok", userId: "u1", harness: "claude-code", image: IMG, abilityDigest: `sha256:${"b".repeat(64)}` });
  assert.deepEqual(assertSandboxSpec(spec), []);
  assert.equal(spec.spec.runtimeClassName, "gvisor");
  assert.equal(spec.metadata.labels["facet.io/session"], "sess-ok");
  assert.equal(spec.spec.containers.filter((c) => c.name === "harness-runner").length, 1);
  assert.equal(spec.spec.hostNetwork, false);
  assert.equal(spec.spec.automountServiceAccountToken, false);
});

check("沙箱 spec 断言能抓越界：无 RuntimeClass / hostPort / 明文 token / 未 drop ALL / 镜像未钉 digest", () => {
  const bad = buildSandboxPodSpec({ sessionId: "sess-bad", userId: "u1", harness: "qwen", image: IMG });
  bad.spec.runtimeClassName = undefined;
  bad.spec.containers[0].ports[0].hostPort = 8891;
  bad.spec.containers[0].env.push({ name: "GITHUB_TOKEN", value: "ghp_deadbeef" });
  bad.spec.containers[0].securityContext.capabilities.drop = [];
  bad.spec.containers[0].image = "runtime-acp-qwen:latest";
  const codes = assertSandboxSpec(bad).map((x) => x.code);
  for (const need of ["NO_RUNTIME_CLASS", "HOST_PORT", "SECRET_ENV", "SECRET_VALUE", "CAPS", "UNPINNED_IMAGE"]) {
    assert.ok(codes.includes(need), `未抓到 ${need}：${JSON.stringify(codes)}`);
  }
});

check("沙箱 spec：init/sidecar 的 runAsNonRoot 必须显式 runAsUser（否则镜像默认 root 直接起不来）", () => {
  // 2026-12-31 集群实测：init 容器声明 runAsNonRoot 但没写 runAsUser，kubelet 报
  // CreateContainerConfigError: container has runAsNonRoot and image will run as root，pod 永远 Pending。
  const good = buildSandboxPodSpec({ sessionId: "sess-uid", userId: "u1", harness: "claude-code", image: IMG });
  assert.equal(good.spec.initContainers[0].securityContext.runAsUser, 10001);
  const bad = buildSandboxPodSpec({ sessionId: "sess-uid2", userId: "u1", harness: "claude-code", image: IMG, sidecars: ["browser"] });
  delete bad.spec.initContainers[0].securityContext.runAsUser;
  delete bad.spec.containers[1].securityContext.runAsUser;
  const codes = assertSandboxSpec(bad).map((x) => x.code);
  assert.equal(codes.filter((c) => c === "RNO_ROOT_USER").length, 2, `init 与 sidecar 都要被抓：${JSON.stringify(codes)}`);
});

check("沙箱 spec：按需 sidecar（browser）与 heavy 档资源，且导出只有代理", () => {
  const spec = buildSandboxPodSpec({ sessionId: "sess-heavy", userId: "u2", harness: "claude-code", image: IMG, profile: "heavy", sidecars: ["browser"] });
  assert.deepEqual(assertSandboxSpec(spec), []);
  const runner = spec.spec.containers[0];
  assert.equal(runner.resources.limits.cpu, RESOURCE_PROFILES.heavy.cpu);
  assert.deepEqual(spec.spec.containers.map((c) => c.name), ["harness-runner", "tool-browser"]);
  const envNames = runner.env.map((e) => e.name);
  assert.ok(envNames.includes("HTTPS_PROXY"));
  assert.ok(!envNames.some((n) => /TOKEN|SECRET|PASSWORD/i.test(n)));
});

check("沙箱 spec：warm 池沙箱出生不带会话身份（env 为空、无 session/user 标签），且断言会拒被预先挂上会话标签的 warm 沙箱", () => {
  const warm = buildSandboxPodSpec({ sessionId: "claude-code-xyz-0", userId: "warm", harness: "claude-code", image: IMG, warm: true });
  assert.deepEqual(assertSandboxSpec(warm), []);
  assert.equal(warm.metadata.name.startsWith("warm-claude-code-"), true);
  assert.equal(warm.metadata.labels["facet.io/warm"], "true");
  assert.equal(warm.metadata.labels["facet.io/session"], undefined);
  const env = Object.fromEntries(warm.spec.containers[0].env.map((e) => [e.name, e.value]));
  assert.equal(env.FACET_SESSION_ID, "", "warm 沙箱 env 里不得带会话身份（要等 /bind）");
  assert.equal(env.FACET_USER_ID, "");
  const tampered = buildSandboxPodSpec({ sessionId: "claude-code-xyz-1", userId: "warm", harness: "claude-code", image: IMG, warm: true });
  tampered.metadata.labels["facet.io/session"] = "sneaky-session";
  assert.ok(assertSandboxSpec(tampered).some((x) => x.code === "WARM_HAS_SESSION"));
  // 冷建沙箱仍带真实会话身份（对照）
  const cold = buildSandboxPodSpec({ sessionId: "sess-cold", userId: "u1", harness: "claude-code", image: IMG });
  assert.equal(Object.fromEntries(cold.spec.containers[0].env.map((e) => [e.name, e.value])).FACET_SESSION_ID, "sess-cold");
});

check("NetworkPolicy：入站只放 gateway、出站只放 DNS + egress-proxy（默认拒绝）", () => {
  const np = buildNetworkPolicy({});
  assert.deepEqual(np.spec.policyTypes, ["Ingress", "Egress"]);
  assert.equal(np.spec.egress.length, 3);
  const ports = np.spec.egress.flatMap((r) => r.ports.map((p) => p.port));
  assert.deepEqual(ports.sort(), [53, 53, 3128, 8899].sort());
  // 第三条只到平台侧模型出口网关（凭证注入在那里），不是任意出网。
  const gw = np.spec.egress.find((r) => r.ports.some((p) => p.port === 8899));
  assert.deepEqual(gw.to[0].podSelector.matchLabels, { app: "model-egress" });
  assert.equal(np.spec.ingress[0].ports[0].port, 8891);
});

check("事件日志：seq 单调 + 哈希链可验 + 篡改被抓 + wake 重放出同样的工具调用序列", () => {
  const log = createSessionLog({ sessionId: "sess-log" });
  append(log, { type: "turn.start", at: 1 });
  append(log, { type: "tool.call", payload: { name: "read" }, at: 2 });
  append(log, { type: "message", payload: { role: "assistant", text: "hi" }, at: 3 });
  append(log, { type: "tool.call", payload: { name: "edit" }, at: 4 });
  append(log, { type: "tool.call", payload: { name: "bash" }, at: 5 });
  assert.equal(log.entries.map((e) => e.seq).join(","), "0,1,2,3,4");
  assert.equal(verify(log).ok, true);
  const state = replay(log);
  assert.deepEqual(state.toolCalls, ["read", "edit", "bash"]);
  assert.equal(state.turns, 1);
  assert.equal(state.lastSeq, 4);
  assert.equal(slice(log, { from: 2, to: 3 }).length, 2);
  log.entries[3].payload = { name: "rm-rf" };
  const bad = verify(log);
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "content-tampered");
  assert.equal(bad.brokenAt, 3);
});

check("配额：正常放行；并发/CPU 秒/磁盘超限各自给可解释拒绝码", () => {
  const limits = { maxConcurrent: 2, cpuSecondsPerDay: 600, diskGiB: 5 };
  assert.equal(decideAdmission({ limits, usage: { activeSessions: 0, cpuSecondsToday: 0, diskGiB: 0 }, request: { cpuSecondsEstimate: 60, diskGiBEstimate: 1 } }).admit, true);
  assert.equal(decideAdmission({ limits, usage: { activeSessions: 2, cpuSecondsToday: 0, diskGiB: 0 } }).reason, "concurrent-limit");
  assert.equal(decideAdmission({ limits, usage: { activeSessions: 0, cpuSecondsToday: 580, diskGiB: 0 }, request: { cpuSecondsEstimate: 60 } }).reason, "cpu-seconds-exhausted");
  assert.equal(decideAdmission({ limits, usage: { activeSessions: 0, cpuSecondsToday: 0, diskGiB: 4.5 }, request: { diskGiBEstimate: 1 } }).reason, "disk-limit");
});

check("回收护栏：有 Pending 就跳过；LEASE_MIN_AGE 小于最坏拉取×1.5 就拒绝并给出所需值", () => {
  assert.equal(shouldReclaimImage({ pendingPods: 2, leaseMinAgeSec: 99999, pullWorstCaseSec: 60 }).reason, "pending-pod");
  assert.equal(shouldReclaimImage({ inUse: true, pendingPods: 0 }).reason, "in-use");
  const short = shouldReclaimImage({ pendingPods: 0, leaseMinAgeSec: 120, pullWorstCaseSec: 300 });
  assert.equal(short.reclaim, false);
  assert.equal(short.reason, "lease-too-short");
  assert.equal(short.minRequiredSec, 450);
  assert.equal(shouldReclaimImage({ pendingPods: 0, leaseMinAgeSec: 600, pullWorstCaseSec: 300 }).reclaim, true);
});

check("端到端算例：10 个用户 / 5 种 harness，每会话独占 slot，warm 6 次、cold 4 次，无共享", () => {
  const pool = createPool({ targets: { "claude-code": 2, gemini: 1, qwen: 1, opencode: 1, dsh: 1 } });
  for (const h of Object.keys(pool.targets)) prewarm(pool, h);
  const users = [
    ["u1", "claude-code"], ["u2", "claude-code"], ["u3", "gemini"], ["u4", "qwen"], ["u5", "opencode"],
    ["u6", "dsh"], ["u7", "claude-code"], ["u8", "gemini"], ["u9", "claude-code"], ["u10", "qwen"],
  ];
  const assigned = [];
  users.forEach(([userId, harness], i) => {
    const l = applyEvent(createLease({ sessionId: `sess-${userId}`, userId, harness, now: i }), { type: "claim", slotId: claim(pool, { harness, sessionId: `sess-${userId}`, now: i }).slotId, at: i });
    assigned.push(l);
    applyEvent(l, { type: "start", at: i + 1 });
  });
  assert.equal(assigned.length, 10);
  assert.equal(new Set(assigned.map((l) => l.slotId)).size, 10, "有会话共享了 slot");
  const snap = snapshot(pool);
  assert.equal(snap.warmHits, 6);
  assert.equal(snap.coldStarts, 4);
  assert.equal(snap.byHarness["claude-code"].claimed, 4);
});

for (const [name, fn] of checks) {
  try {
    fn();
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail += 1;
    console.error(`  NOT OK  ${name}\n        ${e?.message ?? e}`);
  }
}
console.log(`\n${pass}/${checks.length} checks passed${fail ? `, ${fail} failed` : ""}`);
process.exit(fail ? 1 : 0);
