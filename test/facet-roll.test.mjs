import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { rollFaucet, parseProbe, isHealthyStatus, prepullOverrides, FACET_ROLL_SCHEMA } from "../scripts/facet-roll.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

function baseOpts(overrides = {}) {
  return {
    tag: "facet-new123",
    registry: "registry.example/zhiyantai-facet",
    context: null,
    namespace: "fd-prod",
    deploy: "facet",
    container: "facet",
    node: "node-a",
    gcCronjob: "image-gc-node-a",
    gcNamespace: "node-debugger",
    probes: [{ url: "http://probe.test/api/health", expected: 200 }],
    prepullTimeoutSeconds: 30,
    rolloutTimeoutSeconds: 30,
    pollSeconds: 0,
    watchIntervalSeconds: 1,
    dryRun: false,
    preflightOnly: false,
    kubectl: "kubectl",
    prepullPod: "facet-roll-prewarm",
    ...overrides,
  };
}

/** 记录调用顺序的假 kubectl，行为由 phases / 是否失败决定。 */
function fakeKubectl({ oldImage = "registry.example/zhiyantai-facet:facet-old", phases = ["Succeeded"], failRollout = false } = {}) {
  const calls = [];
  let phaseIndex = 0;
  let failRolloutOnce = failRollout;
  const fn = (rest) => {
    const line = rest.join(" ");
    calls.push(line);
    if (line.includes("get deploy")) return oldImage;
    if (line.includes("get pod")) {
      const phase = phases[Math.min(phaseIndex, phases.length - 1)];
      phaseIndex += 1;
      return phase;
    }
    if (line.includes("rollout status")) {
      if (failRolloutOnce === "always" || failRolloutOnce === true) {
        failRolloutOnce = false;
        throw Object.assign(new Error("rollout failed"), { stderr: "error: deployment exceeded its progress deadline" });
      }
      return "deployment \"facet\" successfully rolled out";
    }
    return "";
  };
  fn.calls = calls;
  return fn;
}

const noSleep = async () => {};

for (const [name, expected] of [["200", true], ["302", true], ["401", true], ["500", false], ["0", false]]) {
  test(`isHealthyStatus 判定 ${name}`, () => {
    assert.equal(isHealthyStatus(Number(expected === true ? name : name), null), expected);
  });
}

test("parseProbe 解析 url=status 与裸 url", () => {
  assert.deepEqual(parseProbe("https://x/api/health=200"), { url: "https://x/api/health", expected: 200 });
  assert.deepEqual(parseProbe("https://x/api/packs"), { url: "https://x/api/packs", expected: null });
  // 只有三位数字才当状态码，避免把 query 里的 = 当状态
  assert.deepEqual(parseProbe("https://x/s?q=abc"), { url: "https://x/s?q=abc", expected: null });
});

test("prepullOverrides 固定节点、IfNotPresent、一次性命令", () => {
  const parsed = JSON.parse(prepullOverrides(baseOpts(), "reg/img:tag"));
  assert.deepEqual(parsed.spec.nodeSelector, { "kubernetes.io/hostname": "node-a" });
  assert.equal(parsed.spec.restartPolicy, "Never");
  assert.equal(parsed.spec.containers[0].image, "reg/img:tag");
  assert.equal(parsed.spec.containers[0].imagePullPolicy, "IfNotPresent");
});

test("happy path：停 GC → 预热 → 切 → rollout → 探针 → 恢复 GC", async () => {
  const kubectl = fakeKubectl();
  const probesSeen = [];
  const result = await rollFaucet(baseOpts(), {
    kubectl,
    wait: noSleep,
    fetchStatus: async (url) => {
      probesSeen.push(url);
      return 200;
    },
    log: () => {},
  });

  const lines = kubectl.calls;
  const idx = (pred) => lines.findIndex(pred);
  const gcSuspend = idx((l) => l.includes("patch cronjob") && l.includes('"suspend":true'));
  const prepull = idx((l) => l.includes("run facet-roll-prewarm"));
  const setImage = idx((l) => l.includes("set image"));
  const rollout = idx((l) => l.includes("rollout status"));
  const gcResume = idx((l) => l.includes("patch cronjob") && l.includes('"suspend":false'));

  assert.ok(gcSuspend >= 0 && prepull > gcSuspend, "预热必须在停 GC 之后");
  assert.ok(setImage > prepull && rollout > setImage, "切换必须在预热之后");
  assert.ok(gcResume > rollout, "恢复 GC 必须在 rollout 之后");
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.schema, FACET_ROLL_SCHEMA);
  assert.equal(result.gcResumed, true);
  assert.equal(result.previousImage, "registry.example/zhiyantai-facet:facet-old");
  assert.equal(result.watch.samples >= 1, true);
  assert.equal(result.watch.downtimeSeconds, 0);
  assert.ok(probesSeen.length >= 1);
  // 临时 pod 建完要删掉，不留垃圾
  assert.ok(lines.filter((l) => l.includes("delete pod facet-roll-prewarm")).length >= 2);
});

test("预热 pod Failed：一格都不切，GC 仍被恢复", async () => {
  const kubectl = fakeKubectl({ phases: ["Pending", "Failed"] });
  const result = await rollFaucet(baseOpts(), { kubectl, wait: noSleep, fetchStatus: async () => 200, log: () => {} });

  assert.equal(result.ok, false);
  assert.match(result.error, /预热 pod 进入 Failed/);
  assert.equal(kubectl.calls.some((l) => l.includes("set image")), false, "预热失败绝不能切镜像");
  assert.ok(kubectl.calls.some((l) => l.includes("patch cronjob") && l.includes('"suspend":false')));
  assert.equal(result.gcResumed, true);
});

test("预热超时：不切镜像并报超时", async () => {
  const kubectl = fakeKubectl({ phases: ["Pending"] });
  const result = await rollFaucet(baseOpts({ prepullTimeoutSeconds: 0 }), {
    kubectl,
    wait: noSleep,
    fetchStatus: async () => 200,
    log: () => {},
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /预热超时/);
  assert.equal(kubectl.calls.some((l) => l.includes("set image")), false);
});

test("rollout 失败：自动回退旧片并等它回来", async () => {
  const kubectl = fakeKubectl({ failRollout: true });
  const result = await rollFaucet(baseOpts(), { kubectl, wait: noSleep, fetchStatus: async () => 200, log: () => {} });

  assert.equal(result.ok, false);
  const setImages = kubectl.calls.filter((l) => l.includes("set image"));
  assert.equal(setImages.length, 2, "先切新片、再切回旧片");
  assert.match(setImages[1], /facet-old$/);
  const rollbackStep = result.steps.find((s) => s.step === "rollback");
  assert.ok(rollbackStep, "steps 里要留下回退记录");
  assert.equal(result.gcResumed, true);
});

test("探针 500：语义级失败也要回退，并记下窗口内不可用样本", async () => {
  const kubectl = fakeKubectl();
  const result = await rollFaucet(baseOpts({ watchIntervalSeconds: 1 }), {
    kubectl,
    wait: async (ms) => { await new Promise((r) => setTimeout(r, ms)); },
    fetchStatus: async () => 500,
    log: () => {},
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /探针未通过/);
  assert.equal(kubectl.calls.filter((l) => l.includes("set image")).length, 2);
  assert.ok(result.watch && result.watch.badSamples >= 1);
  assert.equal(result.gcResumed, true);
});

test("preflight-only：只预热不动 Deployment", async () => {
  const kubectl = fakeKubectl({ phases: ["Pending", "Succeeded"] });
  const result = await rollFaucet(baseOpts({ preflightOnly: true }), { kubectl, wait: noSleep, fetchStatus: async () => 200, log: () => {} });
  assert.equal(result.ok, true);
  assert.equal(result.preflightOnly, true);
  assert.equal(kubectl.calls.some((l) => l.includes("set image")), false);
  assert.equal(kubectl.calls.some((l) => l.includes("rollout")), false);
  assert.ok(kubectl.calls.some((l) => l.includes('"suspend":false')));
});

test("CLI --dry-run 不碰 kubectl，输出 facet-roll/1 结果", () => {
  const out = execFileSync(process.execPath, [
    path.join(REPO, "scripts/facet-roll.mjs"),
    "--tag", "facet-dry0001",
    "--probe", "https://example.invalid/api/health=200",
    "--kubectl", "/nonexistent/kubectl",
    "--dry-run",
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const parsed = JSON.parse(out);
  assert.equal(parsed.schema, FACET_ROLL_SCHEMA);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.steps.some((s) => s.step === "set-image" && s.dryRun));
});

test("CLI 缺 --tag 时以退出码 2 拒绝", () => {
  let code = 0;
  try {
    execFileSync(process.execPath, [path.join(REPO, "scripts/facet-roll.mjs")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    code = err.status;
  }
  assert.equal(code, 2);
});
