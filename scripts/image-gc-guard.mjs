#!/usr/bin/env node
// image-gc 守卫 CLI（execution-plane-decoupling 7.2）：worker 脚本
// agent-runner/session-plane/k8s/image-gc.sh 在节点上收集 kubectl/crictl 的原始输出，
// 交给本 CLI 做决定；本 CLI 只调用 image-gc-guard.js 的纯函数，不直接连集群。
//
// 用法：
//   node scripts/image-gc-guard.mjs --pending-pods 0 --lease-min-age 900 --pull-worst-case 300 \
//        --in-use img1,img2 --candidates img1,img2,img3
//   node scripts/image-gc-guard.mjs --pending-pods 0 --pinned-k8s-json workloads.json \
//        --crictl-json images.json --in-use-file in-use.txt --reclaimable-out rmi.txt
// 退出码：0 可回收（stdout JSON action=reclaim）；3 守卫跳过（action=skip）；2 参数/用法错。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  IMAGE_GC_EXIT,
  IMAGE_GC_GUARD_SCHEMA,
  decideImageGc,
  extractImagesFromK8sJson,
  parseCrictlImages,
  splitImageRefs,
} from "../agent-runner/session-plane/image-gc-guard.js";

const USAGE = `用法: image-gc-guard.mjs [--pending-pods N | --pending-unknown] [--lease-min-age SEC] [--pull-worst-case SEC] [--guard RATIO]
  [--in-use REFS]... [--in-use-file FILE] [--candidates REFS]... [--candidates-file FILE]
  [--pinned-k8s-json FILE] [--crictl-json FILE] [--unknown-pinned] [--unknown-candidates]
  [--reclaimable-out FILE]`;

function readNonNegNumber(flag, raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    const e = new Error(`${flag} 需要非负数字，拿到 ${JSON.stringify(raw)}`);
    e.code = "USAGE";
    throw e;
  }
  return n;
}

export function parseImageGcArgs(argv) {
  const opts = {
    pendingUnknown: false,
    pinnedUnknown: false,
    candidatesUnknown: false,
    leaseMinAgeSec: 0,
    pullWorstCaseSec: 0,
    pullWorstCaseGuard: 1.5,
    inUse: [],
    candidates: [],
    pinnedK8sJson: null,
    crictlJson: null,
    reclaimableOut: null,
  };
  const need = (i, flag) => {
    if (i + 1 >= argv.length) {
      const e = new Error(`${flag} 缺少参数`);
      e.code = "USAGE";
      throw e;
    }
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    switch (a) {
      case "--pending-pods":
        opts.pendingPods = readNonNegNumber("--pending-pods", need(i, a));
        i += 1;
        break;
      case "--pending-unknown":
        opts.pendingUnknown = true;
        break;
      case "--lease-min-age":
        opts.leaseMinAgeSec = readNonNegNumber("--lease-min-age", need(i, a));
        i += 1;
        break;
      case "--pull-worst-case":
        opts.pullWorstCaseSec = readNonNegNumber("--pull-worst-case", need(i, a));
        i += 1;
        break;
      case "--guard": {
        const g = readNonNegNumber("--guard", need(i, a));
        if (g <= 0) {
          const e = new Error("--guard 必须 > 0");
          e.code = "USAGE";
          throw e;
        }
        opts.pullWorstCaseGuard = g;
        i += 1;
        break;
      }
      case "--in-use":
        opts.inUse.push(...splitImageRefs(need(i, a)));
        i += 1;
        break;
      case "--in-use-file":
        opts.inUse.push(...splitImageRefs(fs.readFileSync(need(i, a), "utf8")));
        i += 1;
        break;
      case "--candidates":
        opts.candidates.push(...splitImageRefs(need(i, a)));
        i += 1;
        break;
      case "--candidates-file":
        opts.candidates.push(...splitImageRefs(fs.readFileSync(need(i, a), "utf8")));
        i += 1;
        break;
      case "--pinned-k8s-json":
        opts.pinnedK8sJson = need(i, a);
        i += 1;
        break;
      case "--crictl-json":
        opts.crictlJson = need(i, a);
        i += 1;
        break;
      case "--unknown-pinned":
        opts.pinnedUnknown = true;
        break;
      case "--unknown-candidates":
        opts.candidatesUnknown = true;
        break;
      case "--reclaimable-out":
        opts.reclaimableOut = need(i, a);
        i += 1;
        break;
      case "--help":
      case "-h":
        opts.help = true;
        break;
      default: {
        const e = new Error(`未知参数：${a}`);
        e.code = "USAGE";
        throw e;
      }
    }
  }
  return opts;
}

export function runImageGcGuard(argv) {
  let opts;
  try {
    opts = parseImageGcArgs(argv);
  } catch (e) {
    return { exitCode: IMAGE_GC_EXIT.USAGE, stdout: "", stderr: `${e.message}\n${USAGE}\n` };
  }
  if (opts.help) return { exitCode: 0, stdout: `${USAGE}\n`, stderr: "" };
  if (opts.pendingUnknown === false && opts.pendingPods === undefined) {
    return { exitCode: IMAGE_GC_EXIT.USAGE, stdout: "", stderr: `缺少 --pending-pods N 或 --pending-unknown\n${USAGE}\n` };
  }
  let pinnedImages = [];
  if (opts.pinnedK8sJson) {
    try {
      const doc = JSON.parse(fs.readFileSync(opts.pinnedK8sJson, "utf8"));
      pinnedImages = extractImagesFromK8sJson(doc);
    } catch (e) {
      return { exitCode: IMAGE_GC_EXIT.USAGE, stdout: "", stderr: `读不了 --pinned-k8s-json：${e.message}\n` };
    }
    if (!pinnedImages.length) opts.pinnedUnknown = true; // 与老脚本同一安全取向：钉住集为空 = 读不到 = 整轮不删
  }
  let candidates = [...opts.candidates];
  if (opts.crictlJson) {
    try {
      candidates = candidates.concat(parseCrictlImages(JSON.parse(fs.readFileSync(opts.crictlJson, "utf8"))));
    } catch (e) {
      return { exitCode: IMAGE_GC_EXIT.USAGE, stdout: "", stderr: `读不了 --crictl-json：${e.message}\n` };
    }
  }
  const result = decideImageGc({
    pendingPods: opts.pendingPods ?? 0,
    pendingUnknown: opts.pendingUnknown,
    pinnedUnknown: opts.pinnedUnknown,
    candidatesUnknown: opts.candidatesUnknown,
    leaseMinAgeSec: opts.leaseMinAgeSec,
    pullWorstCaseSec: opts.pullWorstCaseSec,
    pullWorstCaseGuard: opts.pullWorstCaseGuard,
    inUse: [...opts.inUse, ...pinnedImages],
    candidates,
  });
  if (opts.reclaimableOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.reclaimableOut)), { recursive: true });
    fs.writeFileSync(opts.reclaimableOut, result.reclaimable.length ? `${result.reclaimable.join("\n")}\n` : "");
  }
  return { exitCode: result.exitCode, stdout: `${JSON.stringify(result)}\n`, stderr: "" };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const r = runImageGcGuard(process.argv.slice(2));
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exit(r.exitCode);
}

export { IMAGE_GC_GUARD_SCHEMA };
