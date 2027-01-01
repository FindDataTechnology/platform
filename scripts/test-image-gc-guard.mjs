// 7.2 image-gc 接 shouldReclaimImage 的离线回归：
//   - decideImageGc 纯函数：有 Pending / 租约太短 / 钉住集 / 未知态各自给出可解释跳过；
//   - CLI scripts/image-gc-guard.mjs：读 kubectl -o json 与 crictl -o json，输出 JSON + rmi 清单 + 退出码；
//   - 节点脚本 agent-runner/session-plane/k8s/image-gc.sh：PATH 里放假 kubectl / 假 crictl 真跑 bash，
//     断言「有 Pending 时一次 rmi 都不调」「租约太短跳过」「kubectl 挂了按 pending-unknown 跳过」
//     「正常时只删钉住集之外的镜像」「DRY_RUN 不调 rmi」。
import assert from "node:assert/strict";
import { spawnSync, } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  IMAGE_GC_GUARD_SCHEMA,
  decideImageGc,
  extractImagesFromK8sJson,
  parseCrictlImages,
} from "../agent-runner/session-plane/image-gc-guard.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "facet-image-gc-test-"));
const GUARD_CLI = path.join(ROOT, "scripts", "image-gc-guard.mjs");
const GC_SH = path.join(ROOT, "agent-runner", "session-plane", "k8s", "image-gc.sh");

const IMG_A = `ccr.ccs.tencentyun.com/finddata/runtime-acp-claude-code@sha256:${"1".repeat(64)}`;
const IMG_B = `ccr.ccs.tencentyun.com/finddata/runtime-acp-gemini@sha256:${"2".repeat(64)}`;
const IMG_C = `ccr.ccs.tencentyun.com/finddata/runtime-dsh@sha256:${"3".repeat(64)}`;
const IMG_D = `ccr.ccs.tencentyun.com/finddata/tool-browser@sha256:${"4".repeat(64)}`;

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

function writeExec(file, content) {
  fs.writeFileSync(file, content, { mode: 0o755 });
}

// 造一个隔离的「节点」：假 kubectl / 假 crictl / 日志记录文件；每次 run 前重置调用记录。
function makeNode(name, { pendingOutput = "", kubectlPendingRc = 0, workloads = null, images = null, crictlImagesRc = 0, rmiFail = [] } = {}) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  const callsFile = path.join(dir, "calls.log");
  fs.writeFileSync(callsFile, "");
  const state = { dir, callsFile, pendingOutput, workloads, images, rmiFail };

  const kubectl = path.join(dir, "bin", "kubectl");
  writeExec(
    kubectl,
    `#!/bin/bash
echo "kubectl $*" >> "${callsFile}"
if [ "$1" = "--kubeconfig" ]; then shift 2; fi
while [ "$1" = "--request-timeout=20s" ]; do shift; done
# rest: get <kind> ...
args="$*"
case "$args" in
  *"--field-selector=status.phase=Pending"*)
    rc=$(cat "${dir}/pending.rc")
    if [ "$rc" -ne 0 ]; then echo "kubectl: connection refused" >&2; exit "$rc"; fi
    cat "${dir}/pending.txt"; exit 0 ;;
  *"-o json"*)
    if [ ! -f "${dir}/workloads.json" ]; then echo "kubectl: connection refused" >&2; exit 1; fi
    cat "${dir}/workloads.json"; exit 0 ;;
  *)
    echo "unexpected kubectl args: $args" >&2; exit 99 ;;
esac
`,
  );

  const crictl = path.join(dir, "bin", "crictl");
  writeExec(
    crictl,
    `#!/bin/bash
echo "crictl $*" >> "${callsFile}"
if [ "$1" = "images" ] && [ "$2" = "-o" ] && [ "$3" = "json" ]; then
  rc=$(cat "${dir}/images.rc")
  if [ "$rc" -ne 0 ]; then echo "crictl: runtime not ready" >&2; exit "$rc"; fi
  cat "${dir}/images.json"; exit 0
fi
if [ "$1" = "rmi" ]; then
  ref="$2"
  for f in ${rmiFail.join(" ")}; do
    if [ "$f" = "$ref" ]; then echo "image is in use by a container" >&2; exit 1; fi
  done
  exit 0
fi
echo "unexpected crictl args: $*" >&2; exit 99
`,
  );
  if (workloads !== null) fs.writeFileSync(path.join(dir, "workloads.json"), JSON.stringify(workloads));
  if (images !== null) fs.writeFileSync(path.join(dir, "images.json"), JSON.stringify(images));
  fs.writeFileSync(path.join(dir, "pending.txt"), pendingOutput);
  fs.writeFileSync(path.join(dir, "pending.rc"), String(kubectlPendingRc));
  fs.writeFileSync(path.join(dir, "images.rc"), String(crictlImagesRc));
  return state;
}

function resetNode(node, patch = {}) {
  Object.assign(node, patch);
  fs.writeFileSync(node.callsFile, "");
  if (patch.pendingOutput !== undefined) fs.writeFileSync(path.join(node.dir, "pending.txt"), patch.pendingOutput);
  if (patch.kubectlPendingRc !== undefined) fs.writeFileSync(path.join(node.dir, "pending.rc"), String(patch.kubectlPendingRc));
  if (patch.crictlImagesRc !== undefined) fs.writeFileSync(path.join(node.dir, "images.rc"), String(patch.crictlImagesRc));
  if (patch.workloads !== undefined) fs.writeFileSync(path.join(node.dir, "workloads.json"), JSON.stringify(patch.workloads));
  if (patch.images !== undefined) fs.writeFileSync(path.join(node.dir, "images.json"), JSON.stringify(patch.images));
}

function runGc(node, env = {}) {
  const base = {
    PATH: `${path.join(node.dir, "bin")}:/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin`,
    GC_LOG: path.join(node.dir, "gc.log"),
    GC_STORE: path.join(node.dir, "store"),
    GC_LOCK: path.join(node.dir, "gc.lock"),
    GC_IN_USE_FILE: path.join(node.dir, "in-use.txt"),
    LEASE_MIN_AGE: "900",
    PULL_WORST_CASE: "300",
  };
  const r = spawnSync("bash", [GC_SH], { env: { ...base, ...env }, encoding: "utf8" });
  const calls = fs.readFileSync(node.callsFile, "utf8").split("\n").filter(Boolean);
  const log = fs.existsSync(base.GC_LOG) ? fs.readFileSync(base.GC_LOG, "utf8") : "";
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls, log, rmi: calls.filter((c) => c.startsWith("crictl rmi ")).map((c) => c.slice("crictl rmi ".length)) };
}

function crictlDoc(images) {
  return {
    images: images.map(([ref, kind]) => {
      if (kind === "digest") return { id: `sha256:${ref.slice(-64)}`, repoDigests: [ref], repoTags: ["<none>:<none>"] };
      return { id: `sha256:${"0".repeat(64)}`, repoDigests: [], repoTags: [ref] };
    }),
  };
}

check("7.2 纯函数 decideImageGc：有 Pending → skip/pending-pod；租约不足 → skip/lease-too-short（带 minRequiredSec）；未知态各自跳过", () => {
  const pending = decideImageGc({ pendingPods: 2, leaseMinAgeSec: 99999, pullWorstCaseSec: 300, candidates: [IMG_A, IMG_B], inUse: [IMG_A] });
  assert.equal(pending.action, "skip");
  assert.equal(pending.exitCode, 3);
  assert.equal(pending.decision.reason, "pending-pod");
  assert.deepEqual(pending.reclaimable, []);

  const short = decideImageGc({ pendingPods: 0, leaseMinAgeSec: 300, pullWorstCaseSec: 300, candidates: [IMG_A], inUse: [] });
  assert.equal(short.action, "skip");
  assert.equal(short.decision.reason, "lease-too-short");
  assert.equal(short.decision.minRequiredSec, 450);
  assert.equal(short.schema, IMAGE_GC_GUARD_SCHEMA);

  assert.equal(decideImageGc({ pendingUnknown: true, leaseMinAgeSec: 999, pullWorstCaseSec: 1, candidates: [IMG_A] }).decision.reason, "pending-unknown");
  assert.equal(decideImageGc({ pinnedUnknown: true, leaseMinAgeSec: 999, pullWorstCaseSec: 1, candidates: [IMG_A] }).decision.reason, "pinned-unknown");
  assert.equal(decideImageGc({ candidatesUnknown: true, leaseMinAgeSec: 999, pullWorstCaseSec: 1 }).decision.reason, "candidates-unknown");

  const allPinned = decideImageGc({ pendingPods: 0, leaseMinAgeSec: 900, pullWorstCaseSec: 300, candidates: [IMG_A, IMG_B], inUse: [IMG_A, IMG_B] });
  assert.equal(allPinned.action, "skip");
  assert.equal(allPinned.decision.reason, "all-in-use");

  const ok = decideImageGc({ pendingPods: 0, leaseMinAgeSec: 450, pullWorstCaseSec: 300, candidates: [IMG_A, IMG_B, IMG_C], inUse: [IMG_A] });
  assert.equal(ok.action, "reclaim");
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.decision.reason, "ok");
  assert.equal(ok.decision.minRequiredSec, 450);
  assert.deepEqual(ok.reclaimable, [IMG_B, IMG_C], "只删不在钉住集里的镜像");
  assert.deepEqual(ok.keep, [IMG_A]);
});

check("7.2 解析：extractImagesFromK8sJson 递归找 image（含 Job 模板 / initContainers）；parseCrictlImages 优先 repoDigests、跳过 <none>", () => {
  const doc = {
    items: [
      { spec: { containers: [{ image: IMG_A }, { image: IMG_A }], initContainers: [{ image: IMG_B }] } },
      { spec: { jobTemplate: { spec: { template: { spec: { containers: [{ image: IMG_C }] } } } } } },
      { metadata: { name: "no-image" } },
    ],
  };
  assert.deepEqual(extractImagesFromK8sJson(doc), [IMG_A, IMG_B, IMG_C]);
  assert.deepEqual(extractImagesFromK8sJson({ items: [] }), []);
  const parsed = parseCrictlImages({
    images: [
      { repoDigests: [IMG_A], repoTags: ["foo:latest", "<none>:<none>"] },
      { repoDigests: [], repoTags: ["bar:v1", "bar:v2", "<none>:<none>"] },
      { repoDigests: ["x@sha256:<none>"], repoTags: ["<none>:<none>"] },
    ],
  });
  assert.deepEqual(parsed, [IMG_A, "bar:v1", "bar:v2"]);
});

check("7.2 CLI image-gc-guard.mjs：JSON 输出 + --reclaimable-out 清单 + 退出码 0/3/2（有 Pending 时 exit 3 且清单为空）", () => {
  const dir = path.join(TMP, "cli");
  fs.mkdirSync(dir, { recursive: true });
  const pinnedFile = path.join(dir, "pinned.json");
  fs.writeFileSync(pinnedFile, JSON.stringify({ items: [{ spec: { containers: [{ image: IMG_A }] } }, { spec: { containers: [{ image: IMG_B }] } }] }));
  const crictlFile = path.join(dir, "images.json");
  fs.writeFileSync(crictlFile, JSON.stringify(crictlDoc([[IMG_A, "digest"], [IMG_B, "digest"], [IMG_C, "digest"], [IMG_D, "digest"]])));
  const inUseFile = path.join(dir, "in-use.txt");
  fs.writeFileSync(inUseFile, `${IMG_A}\n`);
  const outFile = path.join(dir, "rmi.txt");

  const ok = spawnSync(process.execPath, [GUARD_CLI, "--pending-pods", "0", "--pinned-k8s-json", pinnedFile, "--crictl-json", crictlFile, "--in-use-file", inUseFile, "--lease-min-age", "900", "--pull-worst-case", "300", "--reclaimable-out", outFile], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const okJson = JSON.parse(ok.stdout);
  assert.equal(okJson.action, "reclaim");
  assert.deepEqual(okJson.reclaimable, [IMG_C, IMG_D], "钉住集（A/B）与租约 in-use 之外的才可删");
  assert.equal(fs.readFileSync(outFile, "utf8"), `${IMG_C}\n${IMG_D}\n`);

  const pending = spawnSync(process.execPath, [GUARD_CLI, "--pending-pods", "1", "--pinned-k8s-json", pinnedFile, "--crictl-json", crictlFile, "--lease-min-age", "900", "--pull-worst-case", "300", "--reclaimable-out", outFile], { encoding: "utf8" });
  assert.equal(pending.status, 3);
  const pj = JSON.parse(pending.stdout);
  assert.equal(pj.action, "skip");
  assert.equal(pj.decision.reason, "pending-pod");
  assert.equal(pj.reclaimable.length, 0);
  assert.equal(fs.readFileSync(outFile, "utf8"), "", "跳过时 rmi 清单必须为空");

  const emptyPinned = path.join(dir, "empty-pinned.json");
  fs.writeFileSync(emptyPinned, JSON.stringify({ items: [] }));
  const e = spawnSync(process.execPath, [GUARD_CLI, "--pending-pods", "0", "--pinned-k8s-json", emptyPinned, "--crictl-json", crictlFile, "--lease-min-age", "900", "--pull-worst-case", "300"], { encoding: "utf8" });
  assert.equal(e.status, 3, "钉住集为空 = 算不出钉住集 → 保守跳过");

  const bad = spawnSync(process.execPath, [GUARD_CLI, "--pending-pods", "abc"], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  const missing = spawnSync(process.execPath, [GUARD_CLI, "--lease-min-age", "10"], { encoding: "utf8" });
  assert.equal(missing.status, 2, "没给 --pending-pods / --pending-unknown 是用法错");
});

check("7.2 节点脚本 image-gc.sh：正常路径只 rm 非钉住镜像；租约 in-use 清单也钉住；crictl rmi 拒了计 kept 不影响退出码", () => {
  const node = makeNode("node-ok", {
    pendingOutput: "",
    workloads: { items: [{ spec: { containers: [{ image: IMG_A }] } }, { spec: { jobTemplate: { spec: { template: { spec: { containers: [{ image: IMG_B }] } } } } } }] },
    images: crictlDoc([[IMG_A, "digest"], [IMG_B, "digest"], [IMG_C, "digest"], [IMG_D, "digest"], ["legacy-tag:v1", "tag"]]),
    rmiFail: [IMG_D],
  });
  fs.mkdirSync(path.join(node.dir, "store"), { recursive: true });
  fs.writeFileSync(path.join(node.dir, "in-use.txt"), `${IMG_C}\n`);
  const r = runGc(node);
  assert.equal(r.status, 0, `stderr=${r.stderr}\nlog=${r.log}`);
  assert.deepEqual(r.rmi.sort(), [IMG_D, "legacy-tag:v1"].sort(), "只尝试删不在钉住集里的（D 的 rmi 会失败但仍尝试）");
  assert.match(r.log, /done: removed=1 kept=1/);
  assert.match(r.log, /"action":"reclaim"/);
  assert.equal(fs.existsSync(path.join(node.dir, "gc.lock")), false, "锁目录跑完要释放");

  // DRY_RUN：决定要删但一次 rmi 都不调
  fs.writeFileSync(node.callsFile, "");
  const dry = runGc(node, { DRY_RUN: "1" });
  assert.equal(dry.status, 0);
  assert.equal(dry.rmi.length, 0, "DRY_RUN 不许调 crictl rmi");
  assert.match(dry.log, /DRY would rmi/);
  assert.match(dry.log, /done dry-run: would_remove=2/);
});

check("7.2 节点脚本 image-gc.sh：有 Pending → exit 3 且一次 rmi 都不调；租约太短 → exit 3；kubectl 出错 → pending-unknown 跳过", () => {
  const node = makeNode("node-guard", {
    pendingOutput: "pod/sess-a\npod/sess-b\n",
    workloads: { items: [{ spec: { containers: [{ image: IMG_A }] } }] },
    images: crictlDoc([[IMG_A, "digest"], [IMG_B, "digest"]]),
  });
  const pending = runGc(node);
  assert.equal(pending.status, 3);
  assert.equal(pending.rmi.length, 0, "Pending 时不删任何镜像");
  assert.match(pending.log, /"reason":"pending-pod"/);
  assert.match(pending.log, /skip \(guard\)/);

  resetNode(node, { pendingOutput: "" });
  const short = runGc(node, { LEASE_MIN_AGE: "120", PULL_WORST_CASE: "300" });
  assert.equal(short.status, 3);
  assert.equal(short.rmi.length, 0);
  assert.match(short.log, /"reason":"lease-too-short"/);
  assert.match(short.log, /"minRequiredSec":450/);

  resetNode(node, { kubectlPendingRc: 1 });
  const broken = runGc(node);
  assert.equal(broken.status, 3);
  assert.equal(broken.rmi.length, 0);
  assert.match(broken.log, /"reason":"pending-unknown"/);

  resetNode(node, { kubectlPendingRc: 0, crictlImagesRc: 1, pendingOutput: "" });
  const noCrictl = runGc(node);
  assert.equal(noCrictl.status, 3);
  assert.equal(noCrictl.rmi.length, 0);
  assert.match(noCrictl.log, /"reason":"candidates-unknown"/);
});

let pass = 0;
let fail = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    pass += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    fail += 1;
    console.error(`  NOT OK  ${name}\n        ${e?.stack ?? e}`);
  }
}
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {}
console.log(`\n${pass}/${checks.length} checks passed${fail ? `, ${fail} failed` : ""}`);
process.exit(fail ? 1 : 0);
