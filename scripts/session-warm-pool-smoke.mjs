// warm 池冒烟（真集群）：预建一个真正跑着的会话沙箱 → /bind 认领 → 释放退回 warm → 下一个会话
// 命中同一个 Pod 不再冷启；没绑上的 warm 沙箱必须被删掉并回落冷建。
//
// 用法（需要能 kubectl --context cheap 的机器）：
//   FACET_SMOKE_NODE_IMAGE=<registry>/library/node@sha256:... node scripts/session-warm-pool-smoke.mjs
//
// 沙箱的 NetworkPolicy 只放 facet.io/role=gateway 的 Pod 进 8891，所以 HTTP 探针不直连 Pod IP：
// 起一个带 gateway 标签的临时 Pod，kubectl exec 进它里面发请求（顺带验了这条网络策略的两面）。
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSessionSupervisor } from "../agent-runner/session-plane/supervisor.js";
import { createKubectlPort } from "../agent-runner/session-plane/kubectl-port.js";
import { prewarm, setTarget } from "../agent-runner/session-plane/pool.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLANE_DIR = path.join(HERE, "..", "agent-runner", "session-plane");
// ConfigMap 卷必须同时挂两个源文件：session-runner.js 静态 import ./exec-harness.js。
const RUNNER_SRC_FILES = ["session-runner.js", "exec-harness.js"];
// 沙箱内执行体：echo 式的真进程（不吃凭证、不连网），用来证明「沙箱里真跑完了一轮」。
const TURN_CMD = ["node", "-e", "process.stdin.pipe(process.stdout)"];
const IMAGE = process.env.FACET_SMOKE_NODE_IMAGE;
const CONTEXT = process.env.FACET_KUBE_CONTEXT || "cheap";
const NS = process.env.FACET_NAMESPACE || "fd-prod";
const KUBECTL = process.env.FACET_KUBECTL || "kubectl";
const KEEP = process.env.FACET_SMOKE_KEEP === "1";
const CM_NAME = process.env.FACET_SMOKE_RUNNER_CM || "session-runner-src";
if (!IMAGE || !/@sha256:[0-9a-f]{64}$/.test(IMAGE)) {
  console.error(`需要 FACET_SMOKE_NODE_IMAGE（带 @sha256:...digest；node 镜像即可，runner 只依赖标准库）：${IMAGE ?? "(missing)"}`);
  process.exit(2);
}

const K = (...args) => execFileSync(KUBECTL, ["--context", CONTEXT, "-n", NS, ...args], { encoding: "utf8" });
const ts = Date.now();
const GW = `gw-warm-smoke-${ts}`;
const created = new Set();

function check(cond, msg) {
  if (!cond) {
    console.error(`❌ ${msg}`);
    process.exitCode = 1;
    return false;
  }
  console.log(`✅ ${msg}`);
  return true;
}

function ensureRunnerConfigMap() {
  const yaml = K(
    "create",
    "configmap",
    CM_NAME,
    ...RUNNER_SRC_FILES.flatMap((f) => ["--from-file", `${f}=${path.join(PLANE_DIR, f)}`]),
    "--dry-run=client",
    "-o",
    "yaml",
  );
  execFileSync(KUBECTL, ["--context", CONTEXT, "-n", NS, "apply", "-f", "-"], { input: yaml, encoding: "utf8" });
}

function startGatewayPod() {
  const pod = {
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name: GW, labels: { "facet.io/role": "gateway", "facet.io/smoke": "warm-pool" } },
    spec: {
      restartPolicy: "Never",
      containers: [
        {
          name: "gw",
          image: IMAGE,
          command: ["sleep", "infinity"],
          resources: { requests: { cpu: "50m", memory: "64Mi" }, limits: { cpu: "500m", memory: "256Mi" } },
        },
      ],
    },
  };
  execFileSync(KUBECTL, ["--context", CONTEXT, "-n", NS, "apply", "-f", "-"], { input: JSON.stringify(pod), encoding: "utf8" });
  K("wait", "--for=condition=Ready", `pod/${GW}`, "--timeout=120s");
}

const k8s = createKubectlPort({ context: CONTEXT, kubectl: KUBECTL, namespace: NS, httpVia: GW });
const sup = createSessionSupervisor({ image: IMAGE, k8s, namespace: NS, readyTimeoutMs: 180_000, runnerConfigMap: CM_NAME, turnCmd: TURN_CMD });
const S = { a: `warm-a-${ts}`, b: `warm-b-${ts}`, c: `warm-c-${ts}` };

try {
  console.log("准备：写 runner 源码 ConfigMap + 起 gateway 探针 Pod");
  ensureRunnerConfigMap();
  startGatewayPod();

  // ── 预建 warm 沙箱 ───────────────────────────────────────────────
  setTarget(sup.pool, "claude-code", 1);
  prewarm(sup.pool, "claude-code");
  const [warmPod] = await sup.fillWarm({ harness: "claude-code", count: 1, profile: "small" });
  created.add(warmPod.name);
  console.log(`  warm 沙箱: ${warmPod.name} @ ${warmPod.endpoint}`);
  const h0 = await k8s.getJson(warmPod.endpoint, "/healthz");
  check(h0.status === 200 && h0.body.bound === false, `warm 沙箱已就绪且未绑定任何会话（/healthz bound=${h0.body.bound}）`);
  check(h0.body.execReady === true, `沙箱里有执行体（/healthz execReady=${h0.body.execReady}, exec=${h0.body.exec}）`);

  // ── 会话 A 认领 warm 沙箱：只 /bind，不建新 Pod ────────────────────
  const a = await sup.admit({ sessionId: S.a, userId: "user-a", harness: "claude-code", profile: "small" });
  console.log(`  admit A: ${JSON.stringify(a)}`);
  check(a.pod.warmHit === true && a.pod.name === warmPod.name, "会话 A 命中预建的 warm 沙箱（不是新冷建）");
  check(a.pod.coldStart === false, "A 没有付冷启代价");
  const ha = await k8s.getJson(sup.route(S.a).endpoint, "/healthz");
  check(ha.body.bound === true && ha.body.sessionId === S.a, `沙箱自己作证绑到了 A（/healthz sessionId=${ha.body.sessionId}）`);
  const labelA = K("get", "pod", warmPod.name, "-o", 'jsonpath={.metadata.labels.facet\\.io/session}').trim();
  check(labelA === S.a, `Pod 标签已改为会话 A（facet.io/session=${labelA}）`);
  // ── A 在自己的沙箱里真跑一轮（真进程，不是打桩）─────────────────────
  const turn = await k8s.postJson(sup.route(S.a).endpoint, "/turn", { input: "沙箱内真跑一轮" });
  check(
    turn.status === 200 && turn.body?.ok === true && turn.body?.output?.text === "沙箱内真跑一轮",
    `A 在自己的沙箱里真跑完一轮（status=${turn.status} text=${JSON.stringify(turn.body?.output?.text)} usage=${turn.body?.output?.usage}）`,
  );
  const hTurn = await k8s.getJson(sup.route(S.a).endpoint, "/healthz");
  check(hTurn.body.turns === 1, `轮次计数落回沙箱（/healthz turns=${hTurn.body.turns}）`);
  const rc = K("get", "pod", warmPod.name, "-o", "jsonpath={.spec.runtimeClassName}").trim();
  const kernel = (await k8s.describe({ name: warmPod.name })).kernel;
  console.log(`  ${warmPod.name} runtimeClassName=${rc} kernel=${kernel.trim()}`);
  check(rc === "gvisor" && /gvisor/i.test(kernel), "warm 沙箱同样跑在 gVisor 上");

  // ── 会话 B：池空了 → 冷建，出生即绑定 ──────────────────────────────
  const b = await sup.admit({ sessionId: S.b, userId: "user-b", harness: "claude-code", profile: "small" });
  created.add(b.pod.name);
  console.log(`  admit B: ${JSON.stringify(b)}`);
  check(b.pod.name !== warmPod.name && b.pod.coldStart === true, "会话 B 冷建了自己的沙箱");
  const hb = await k8s.getJson(sup.route(S.b).endpoint, "/healthz");
  check(hb.body.bound === true && hb.body.sessionId === S.b, `冷建沙箱出生就绑到了真会话 id（/healthz sessionId=${hb.body.sessionId}）`);

  // ── 释放 A：退回 warm（解绑 + 改标签），Pod 不删 ─────────────────────
  const relA = await sup.release(S.a, "smoke-done");
  console.log(`  release A: ${JSON.stringify(relA)}`);
  check(relA.kept === "warm-pod", "A 释放后沙箱退回 warm 池（不删 Pod）");
  check(sup.route(S.a) === null, "A 的路由立刻失效（哪怕 Pod 还活着）");
  const hA2 = await k8s.getJson(warmPod.endpoint, "/healthz");
  check(hA2.body.bound === false, "退回 warm 的沙箱真解绑了（/healthz bound=false）");

  // ── 会话 C：命中退回 warm 的同一个 Pod，不再冷启 ─────────────────────
  const c = await sup.admit({ sessionId: S.c, userId: "user-c", harness: "claude-code", profile: "small" });
  console.log(`  admit C: ${JSON.stringify(c)}`);
  check(c.pod.warmHit === true && c.pod.name === warmPod.name, "会话 C 命中同一个 warm 沙箱（零冷启复用）");
  const hc = await k8s.getJson(sup.route(S.c).endpoint, "/healthz");
  check(hc.body.bound === true && hc.body.sessionId === S.c, `同一个沙箱改绑到 C（/healthz sessionId=${hc.body.sessionId}）`);

  // 退回 warm 又被 C 认领的同一个沙箱，照样能跑一轮（warm 复用不等于状态残留）
  const turnC = await k8s.postJson(sup.route(S.c).endpoint, "/turn", { input: "warm 复用再跑一轮" });
  check(turnC.status === 200 && turnC.body?.output?.text === "warm 复用再跑一轮", `warm 复用后同一个 Pod 仍能真跑一轮（status=${turnC.status}）`);

  await sup.release(S.b, "smoke-done");
  await sup.release(S.c, "smoke-done");
} catch (e) {
  console.error("smoke 失败：", e?.code ?? "", e?.message ?? e);
  process.exitCode = 1;
} finally {
  for (const sid of Object.values(S)) await sup.release(sid, "smoke-cleanup").catch(() => {});
  if (!KEEP) {
    for (const name of created) {
      try {
        execFileSync(KUBECTL, ["--context", CONTEXT, "-n", NS, "delete", "pod", name, "--ignore-not-found", "--wait=false"], { stdio: "ignore" });
      } catch {}
    }
    for (const w of sup.warmSnapshot()) {
      try {
        execFileSync(KUBECTL, ["--context", CONTEXT, "-n", NS, "delete", "pod", w.name, "--ignore-not-found", "--wait=false"], { stdio: "ignore" });
      } catch {}
    }
    try {
      execFileSync(KUBECTL, ["--context", CONTEXT, "-n", NS, "delete", "pod", GW, "--ignore-not-found", "--wait=false"], { stdio: "ignore" });
      execFileSync(KUBECTL, ["--context", CONTEXT, "-n", NS, "delete", "configmap", CM_NAME, "--ignore-not-found"], { stdio: "ignore" });
    } catch {}
  }
}
console.log(process.exitCode ? "FAILED" : "PASSED");
