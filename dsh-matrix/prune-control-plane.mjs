#!/usr/bin/env node
// dsh-matrix/prune-control-plane.mjs — 控制面镜像专用裁剪：不烘 harness 运行时依赖树
// （ability-cloud-split 2.1 / 2.2）。
//
// WHY
// ---
// 2027-01-02 公开快照 CI 首次实测拆薄后的 platform 镜像 389.5MB（docker save|gzip -9
// 上界），比 platform-api 的 350MB 预算超 39.5MB。大头不是控制面代码，而是
// node_modules 里 ~318MB（501 个包）只因为 dsh-sdk-client 声明了
// `@deepseek-ai/dsh` 而被带进来的 **dsh 运行时家族**：@deepseek-ai/dsh 的 91 个插件
// 依赖（dsh-experimental-* / dsh-tool-* / dsh-client-ui-* …），以及它们拉进来的
// openai / @anthropic-ai/sdk / @google/genai / @opentelemetry / sherpa-onnx …。
// 拆薄后 /opt/dsh 已经不在这张镜像里了（dsh 运行时归 docker/harness-dsh.Dockerfile）；
// 控制面只 import dsh-sdk-client 的 HarnessClient —— 它 lib/index.js 运行时只 import
// dsh-session 与 dsh-sdk-protocol 两个 peer，不碰 @deepseek-ai/dsh 本体。
//
// WHAT
// ----
// 读 npm ci 之后 /app 的 package-lock.json，按「只通过 @deepseek-ai/dsh 才可达」
// 计算可删集合（不按名字一刀切：根上新增一个依赖，它的闭包自动保留，不会误删）：
//   · 起点 = 根 package.json 的 dependencies / optionalDependencies；
//   · 边   = 已安装包的 dependencies / optionalDependencies / peerDependencies，
//            按 Node 解析规则（自身上级 node_modules → 逐级向上）落到 lock 里的具体路径；
//   · 闭包①：含 @deepseek-ai/dsh 全量可达；闭包②：遇到 @deepseek-ai/dsh 不进入；
//   · 差集 = harness-runtime-only —— 只有 dsh 运行时才会加载的包；
//   · KEEP 名单里的包不删（出货源码真的 import 它们，但根 package.json 没声明、
//     今天靠 dsh 树 hoist 才解析得到 —— 删了会炸，见 KEEP 注释）。
//
// 与 dsh-matrix/prune.mjs 的分工：prune.mjs 是 4 个安装点共享的名字清单（dsh 镜像也
// 吃它，动不得）；本脚本只服务控制面镜像（根 Dockerfile），在 prune.mjs 之后跑。
//
// USAGE
//   node dsh-matrix/prune-control-plane.mjs --tree /app [--dry-run] [--json]
// 退出码：0 正常（含「没有可删的」）；1 树里没有 package-lock.json / 参数坏。

import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** dsh 运行时包：它的依赖闭包就是「harness 运行时树」。 */
export const RUNTIME_ROOT = "@deepseek-ai/dsh";

/**
 * 差集里必须留下的包（出货源码真的 import，只是根 package.json 没声明）。
 * 删了它们在容器里会直接 ERR_MODULE_NOT_FOUND。名字 = npm 包名。
 */
export const KEEP = [
  {
    name: "yaml",
    why: "facet/tide-slots.js、lib/capability-revisions.js 运行时 import yaml（根 package.json 未声明，今天靠 dsh 树 hoist 才解析得到）；本 change 不动 package.json，显式保留。",
  },
  {
    name: "@deepseek-ai/dsh-mcp-client",
    why: "dsh-profile-template/platform-preset-bridge.js 引用（dsh profile 的插件桥模板）；模板随 dsh profile 走，保留以免模板在控制面镜像里断链。",
  },
];

const LOCK_EDGE_KINDS = ["dependencies", "optionalDependencies", "peerDependencies"];

function packageNameOfKey(key) {
  const idx = key.lastIndexOf("node_modules/");
  return idx === -1 ? null : key.slice(idx + "node_modules/".length);
}

/** Node 解析顺序：<from>/node_modules/<name> → 逐级向上找，直到根 node_modules/<name>。 */
export function resolveKey(lock, fromKey, name) {
  const pk = lock.packages ?? {};
  let base = fromKey;
  for (;;) {
    const candidate = (base ? `${base}/node_modules/` : "node_modules/") + name;
    if (Object.hasOwn(pk, candidate)) return candidate;
    if (!base) return null;
    const idx = base.lastIndexOf("/node_modules/");
    base = idx === -1 ? "" : base.slice(0, idx);
  }
}

function edgesOf(lock, key) {
  const entry = lock.packages?.[key];
  if (!entry) return [];
  const out = [];
  for (const kind of LOCK_EDGE_KINDS) {
    for (const name of Object.keys(entry[kind] ?? {})) {
      const to = resolveKey(lock, key, name);
      if (to) out.push(to);
    }
  }
  return out;
}

function closure(lock, startKeys, skipKey) {
  const seen = new Set();
  const queue = [];
  for (const k of startKeys) {
    if (!k || k === skipKey) continue;
    if (!seen.has(k)) {
      seen.add(k);
      queue.push(k);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const next of edgesOf(lock, cur)) {
      if (next === skipKey || seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen;
}

/**
 * 计算「只通过 @deepseek-ai/dsh 才可达」的 lock 路径集合（harness-runtime-only）。
 * 纯函数：只读 lock，不摸盘。返回按字典序排序的 lock key 数组。
 */
export function computeHarnessRuntimePrune(lock, { runtimeRoot = RUNTIME_ROOT, keep = KEEP } = {}) {
  const pk = lock.packages ?? {};
  const root = pk[""] ?? {};
  const roots = [];
  for (const kind of ["dependencies", "optionalDependencies"]) {
    for (const name of Object.keys(root[kind] ?? {})) {
      const k = resolveKey(lock, "", name);
      if (k) roots.push(k);
    }
  }
  const runtimeKey = resolveKey(lock, "", runtimeRoot);
  const all = closure(lock, roots, null);
  const withoutRuntime = closure(lock, roots, runtimeKey);
  const keepNames = new Set(keep.map((k) => k.name));
  const prune = [];
  for (const key of all) {
    if (withoutRuntime.has(key)) continue;
    if (key === runtimeKey) {
      prune.push(key);
      continue;
    }
    const name = packageNameOfKey(key);
    if (!name) continue;
    if (keepNames.has(name)) continue;
    prune.push(key);
  }
  prune.sort();
  return prune;
}

function parseArgs(argv) {
  const args = { tree: "/app", dryRun: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--tree") {
      args.tree = argv[i + 1];
      i += 1;
      if (!args.tree) {
        console.error("[prune-control-plane] --tree needs a directory");
        process.exit(1);
      }
    } else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--json") args.json = true;
    else {
      console.error(`[prune-control-plane] unknown argument: ${a}`);
      process.exit(1);
    }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const lockPath = join(args.tree, "package-lock.json");
  if (!existsSync(lockPath)) {
    console.error(`[prune-control-plane] no package-lock.json under ${args.tree} — is this a platform install tree?`);
    process.exit(1);
  }
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  const prune = computeHarnessRuntimePrune(lock);

  let removed = 0;
  for (const key of prune) {
    const dir = join(args.tree, key);
    if (!existsSync(dir)) continue;
    if (!args.dryRun) rmSync(dir, { recursive: true, force: true });
    removed += 1;
  }
  if (args.json) {
    console.log(JSON.stringify({ tree: args.tree, candidates: prune.length, removed, dryRun: args.dryRun }));
  } else {
    const verb = args.dryRun ? "would remove" : "removed";
    console.log(
      `[prune-control-plane] ${verb} ${removed} package dir(s) — harness-runtime-only closure via ${RUNTIME_ROOT} (candidates ${prune.length}) from ${args.tree}`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
