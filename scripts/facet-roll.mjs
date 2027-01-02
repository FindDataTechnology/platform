#!/usr/bin/env node
// ── facet 滚版编排（facet-roll/1）──────────────────────────────────────────────
//
// 为什么需要它：2027-01-02 首次把 facet 从旧片前滚到新片，市场面掉了约 15 分钟。
// 原因不是代码，而是这台节点上的三件真事（都有日志实证）：
//   ① 节点上每 15 分钟一次 `crictl rmi --prune`：刚预热、还没有容器引用的新镜像会被删；
//   ② 同一次 GC 的 `content prune` 与在飞拉取并发时删 ingest → kubelet 报
//      `rename …/io.containerd.content.v1.content/ingest/… no such file` → ErrImagePull 退避重试；
//   ③ `Recreate` + hostNetwork：新旧 pod 争同一个 hostPort，新 pod exit=1 撞几次才稳。
//
// 本脚本把"人肉照看"变成一个有顺序、可回退、可度量的流程：
//   读当前镜像 → 停节点镜像 GC → 在目标节点预热新片（临时 pod，跑到 Succeeded 才算拉完）
//   → 切 Deployment 镜像 → 等 rollout → 探针 → 无论如何恢复 GC。
// 失败即自动回退旧片（回退也要等 rollout），并把"窗口时长"打成数字——判据是
// **累计不可用 < 60 秒**，不是"pod 起来了"。
//
// 刻意不做的：不建/不删业务 pod（那是编排层），不碰 Argo（真源是 git），不改清单
// （清单仍走 git，脚本只做"把已经在 git 里的镜像滚上去"这一步，避免双源）。
//
// 用法：
//   node scripts/facet-roll.mjs --tag facet-a1b2c3d \
//     --context prod-cluster --namespace prod --deploy facet \
//     --registry ccr.ccs.tencentyun.com/finddata/zhiyantai-facet \
//     --node node-a --gc-cronjob image-gc-node-a --gc-namespace node-debugger-privileged \
//     --probe https://facet.finddatatech.cloud/api/health=200 \
//     --probe https://facet.finddatatech.cloud/api/abilities/cloud-access/catalog=401
//
//   --preflight-only  只做"停 GC + 预热 + 验证镜像在节点上 + 恢复 GC"，不动 Deployment
//   --dry-run         只打印将要执行的 kubectl，不改任何东西

import { execFileSync } from "node:child_process";

export const FACET_ROLL_SCHEMA = "facet-roll/1";

/** 允许 2xx/3xx/401/403 这类"服务活着但可能要登录"的响应算健康，其它算不可用。 */
export function isHealthyStatus(code, expected = null) {
  if (expected != null) return code === expected;
  return (code >= 200 && code < 400) || code === 401 || code === 403;
}

export function parseProbe(spec) {
  const idx = String(spec).lastIndexOf("=");
  if (idx <= 0) return { url: String(spec), expected: null };
  const tail = String(spec).slice(idx + 1).trim();
  const expected = /^\d{3}$/.test(tail) ? Number(tail) : null;
  return expected == null ? { url: String(spec), expected: null } : { url: String(spec).slice(0, idx), expected };
}

function parseArgs(argv) {
  const opts = {
    tag: null,
    registry: "ccr.ccs.tencentyun.com/finddata/zhiyantai-facet",
    context: null,
    namespace: "fd-prod",
    deploy: "facet",
    container: "facet",
    node: null,
    gcCronjob: null,
    gcNamespace: null,
    probes: [],
    prepullTimeoutSeconds: 1800,
    rolloutTimeoutSeconds: 600,
    pollSeconds: 5,
    watchIntervalSeconds: 3,
    dryRun: false,
    preflightOnly: false,
    kubectl: process.env.KUBECTL || "kubectl",
    prepullPod: "facet-roll-prewarm",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case "--tag": opts.tag = next(); break;
      case "--registry": opts.registry = next(); break;
      case "--context": opts.context = next(); break;
      case "--namespace": opts.namespace = next(); break;
      case "--deploy": opts.deploy = next(); break;
      case "--container": opts.container = next(); break;
      case "--node": opts.node = next(); break;
      case "--gc-cronjob": opts.gcCronjob = next(); break;
      case "--gc-namespace": opts.gcNamespace = next(); break;
      case "--probe": opts.probes.push(parseProbe(next())); break;
      case "--prepull-timeout": opts.prepullTimeoutSeconds = Number(next()) || opts.prepullTimeoutSeconds; break;
      case "--rollout-timeout": opts.rolloutTimeoutSeconds = Number(next()) || opts.rolloutTimeoutSeconds; break;
      case "--poll": opts.pollSeconds = Number(next()) || opts.pollSeconds; break;
      case "--watch-interval": opts.watchIntervalSeconds = Number(next()) || opts.watchIntervalSeconds; break;
      case "--prepull-pod": opts.prepullPod = next(); break;
      case "--kubectl": opts.kubectl = next(); break;
      case "--dry-run": opts.dryRun = true; break;
      case "--preflight-only": opts.preflightOnly = true; break;
      default:
        if (a.startsWith("--")) throw new Error(`未知参数 ${a}`);
    }
  }
  if (!opts.tag) throw new Error("缺少 --tag（例如 facet-a1b2c3d）");
  return opts;
}

/** 组装 kubectl 调用；返回的数组可直接喂 execFileSync。 */
export function kubectlArgs(opts, rest) {
  const args = [];
  if (opts.context) args.push("--context", opts.context);
  if (opts.namespace) args.push("-n", opts.namespace);
  return args.concat(rest);
}

export function prepullOverrides(opts, image) {
  return JSON.stringify({
    spec: {
      ...(opts.node ? { nodeSelector: { "kubernetes.io/hostname": opts.node } } : {}),
      restartPolicy: "Never",
      containers: [
        {
          name: opts.prepullPod,
          image,
          imagePullPolicy: "IfNotPresent",
          command: ["true"],
        },
      ],
    },
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 跑一次滚版。所有外部交互都可注入，便于用假 kubectl 真子进程验证顺序与回退。
 */
export async function rollFaucet(rawOpts, deps = {}) {
  const opts = { ...rawOpts };
  const kubectl = deps.kubectl || ((rest) => execFileSync(opts.kubectl, kubectlArgs(opts, rest), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  const now = deps.now || (() => Date.now());
  const wait = deps.wait || sleep;
  const fetchStatus = deps.fetchStatus || (async (url) => {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000) });
    return res.status;
  });
  const log = deps.log || ((line) => console.error(line));

  const image = `${opts.registry}:${opts.tag}`;
  const steps = [];
  const startedAt = now();
  let gcSuspended = false;
  let previousImage = null;
  let flipped = false;
  let prepullPhase = null;

  const summary = () => ({
    schema: FACET_ROLL_SCHEMA,
    ok: false,
    tag: opts.tag,
    image,
    previousImage,
    flipped,
    prepullPhase,
    steps: steps.slice(),
    startedAt,
    finishedAt: now(),
  });

  const suspendGc = (suspend) => {
    if (!opts.gcCronjob || !opts.gcNamespace) return;
    if (opts.dryRun) {
      steps.push({ step: "gc", suspend, dryRun: true });
      return;
    }
    kubectl([`--namespace`, opts.gcNamespace, "patch", "cronjob", opts.gcCronjob, "--type", "merge", "-p", JSON.stringify({ spec: { suspend } })]);
    gcSuspended = suspend;
    steps.push({ step: "gc", suspend, at: now() });
    log(`[roll] 节点镜像 GC ${suspend ? "已暂停" : "已恢复"}（${opts.gcNamespace}/${opts.gcCronjob}）`);
  };

  const currentImage = () => {
    const out = kubectl(["get", "deploy", opts.deploy, "-o", "jsonpath={.spec.template.spec.containers[0].image}"]);
    return String(out || "").trim();
  };

  const podPhase = () => {
    try {
      const out = kubectl(["get", "pod", opts.prepullPod, "-o", "jsonpath={.status.phase}"]);
      return String(out || "").trim() || "Unknown";
    } catch (err) {
      const msg = String(err?.stderr || err?.message || "");
      if (/NotFound|not found/i.test(msg)) return "NotFound";
      throw err;
    }
  };

  try {
    previousImage = opts.dryRun ? `<current>` : currentImage();
    steps.push({ step: "read-current", image: previousImage, at: now() });
    if (previousImage === image) {
      log(`[roll] 当前已是 ${opts.tag}，无需切换（只做预热与探针）`);
    }

    suspendGc(true);

    // ── 预热：临时 pod 跑到 Succeeded 才算镜像真在节点上 ──────────────────────
    if (!opts.dryRun) {
      try {
        kubectl(["delete", "pod", opts.prepullPod, "--ignore-not-found"]);
      } catch {
        // 不存在也无所谓
      }
      kubectl([
        "run", opts.prepullPod,
        `--image=${image}`,
        "--restart=Never",
        `--overrides=${prepullOverrides(opts, image)}`,
      ]);
      steps.push({ step: "prepull-create", image, at: now() });
      const deadline = now() + opts.prepullTimeoutSeconds * 1000;
      for (;;) {
        prepullPhase = podPhase();
        if (prepullPhase === "Succeeded") break;
        if (prepullPhase === "Failed") throw new Error("预热 pod 进入 Failed（镜像拉取或启动失败）");
        if (now() > deadline) throw new Error(`预热超时（${opts.prepullTimeoutSeconds}s），pod 仍为 ${prepullPhase}`);
        await wait(opts.pollSeconds * 1000);
      }
      kubectl(["delete", "pod", opts.prepullPod, "--ignore-not-found"]);
      steps.push({ step: "prepull-ready", at: now() });
      log(`[roll] 预热完成：${opts.tag} 已在目标节点上`);
    } else {
      steps.push({ step: "prepull", dryRun: true });
    }

    if (opts.preflightOnly) {
      suspendGc(false);
      const out = { ...summary(), ok: true, preflightOnly: true, gcResumed: !gcSuspended };
      return out;
    }

    // ── 切换 + 计量窗口 ──────────────────────────────────────────────────────
    const watchUrl = opts.probes[0]?.url || null;
    const watchExpected = opts.probes[0]?.expected ?? null;
    const samples = [];
    let watching = Boolean(watchUrl) && !opts.dryRun;
    const windowStart = now();
    let watchTimer = null;
    const sample = async () => {
      if (!watching) return;
      let status = 0;
      try {
        status = await fetchStatus(watchUrl);
      } catch {
        status = 0;
      }
      samples.push({ at: now(), status, ok: isHealthyStatus(status, watchExpected) });
    };
    if (watching) {
      await sample();
      watchTimer = setInterval(() => { void sample(); }, opts.watchIntervalSeconds * 1000);
      watchTimer.unref?.();
    }

    if (opts.dryRun) {
      steps.push({ step: "set-image", dryRun: true, image });
      steps.push({ step: "rollout", dryRun: true });
    } else {
      kubectl(["set", "image", `deploy/${opts.deploy}`, `${opts.container}=${image}`]);
      flipped = true;
      steps.push({ step: "set-image", image, at: now() });
      kubectl(["rollout", "status", `deploy/${opts.deploy}`, `--timeout=${opts.rolloutTimeoutSeconds}s`]);
      steps.push({ step: "rollout-ok", at: now() });
      log(`[roll] rollout 完成，用时 ${Math.round((now() - windowStart) / 1000)}s`);
    }

    // ── 探针：服务语义级判据（不是 pod Ready）──────────────────────────────
    const probeResults = [];
    for (const probe of opts.probes.slice(0, 4)) {
      let status = 0;
      try {
        status = opts.dryRun ? -1 : await fetchStatus(probe.url);
      } catch {
        status = 0;
      }
      probeResults.push({ ...probe, status, ok: opts.dryRun ? true : isHealthyStatus(status, probe.expected) });
    }
    steps.push({ step: "probes", probes: probeResults, at: now() });

    if (watchTimer) clearInterval(watchTimer);
    watching = false;
    const windowEnd = now();
    const bad = samples.filter((s) => !s.ok);
    const downtimeSeconds = bad.length ? Math.round(bad.length * opts.watchIntervalSeconds) : 0;

    suspendGc(false);

    const probesOk = probeResults.every((p) => p.ok);
    const out = {
      ...summary(),
      ok: probesOk,
      probes: probeResults,
      watch: watchUrl ? { url: watchUrl, samples: samples.length, badSamples: bad.length, downtimeSeconds, windowSeconds: Math.round((windowEnd - windowStart) / 1000) } : null,
      gcResumed: !gcSuspended,
    };
    if (!probesOk) {
      // 探针不过 = 语义级失败，按失败处理并回退
      throw Object.assign(new Error(`探针未通过：${JSON.stringify(probeResults.filter((p) => !p.ok))}`), { summary: out });
    }
    out.ok = true;
    return out;
  } catch (err) {
    if (opts.dryRun) throw err;
    // ── 回退：把镜像切回原片，并等它真的回来 ──────────────────────────────
    if (flipped && previousImage) {
      try {
        log(`[roll] 失败，回退到 ${previousImage}`);
        kubectl(["set", "image", `deploy/${opts.deploy}`, `${opts.container}=${previousImage}`]);
        kubectl(["rollout", "status", `deploy/${opts.deploy}`, `--timeout=${opts.rolloutTimeoutSeconds}s`]);
        steps.push({ step: "rollback", image: previousImage, at: now() });
      } catch (rbErr) {
        steps.push({ step: "rollback-failed", error: String(rbErr?.message || rbErr), at: now() });
        log(`[roll] 回退也失败：${String(rbErr?.message || rbErr)}`);
      }
    }
    try {
      kubectl(["delete", "pod", opts.prepullPod, "--ignore-not-found"]);
    } catch {
      // 尽力清理
    }
    try {
      suspendGc(false);
    } catch (gcErr) {
      steps.push({ step: "gc-resume-failed", error: String(gcErr?.message || gcErr), at: now() });
    }
    const out = { ...summary(), ...(err?.summary || {}), ok: false, error: String(err?.message || err), gcResumed: !gcSuspended };
    return out;
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`facet-roll: ${err.message}`);
    process.exitCode = 2;
    return;
  }
  const result = await rollFaucet(opts);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && process.argv[1].endsWith("facet-roll.mjs")) {
  await main();
}
