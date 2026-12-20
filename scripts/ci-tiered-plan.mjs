#!/usr/bin/env node
// scripts/ci-tiered-plan.mjs —— ci-path-tiered-gates 1.2：把真实 git diff 映射成
// push 级 CI 分档计划（纯函数在 lib/ci-path-tier.js，本文件只做 IO + 输出）。
//
// Proposal 2026-12-16：3 个纯数据 JSON 改动不该铸造 1672 测试文件 × 8 分片 ×
// ~30 分钟的全量 CI。本脚本读 `git diff --name-only BASE HEAD`，输出 JSON：
//   {
//     "tier": "data"|"docs"|"code",
//     "suites": [...],          // 来自 tierOf：gates/pack-contracts | lint | all
//     "run_unit": ["all"] | ["pack-contracts"] | [],
//     "run_e2e":  true | false,
//     "run_gates": true         // lint/typecheck 便宜，三档都跑
//   }
// CI workflow 用这些字段决定 unit / e2e / gates job 的 `if:`：
//   code → 逐 job 等价现状（unit 全量、e2e 全量、gates 全跑）
//   data → unit 只跑 pack-contracts 子集，e2e 全 skip（不静默），gates 照跑
//   docs → unit/e2e skip，gates 照跑（lint 在 gates 里）
// 任何无法计算的分档（git 失败、空 diff、不可分类路径）→ fail-closed 到 code，
// 绝不因为算不出 diff 就缩 CI 面；此时仍退出 0，让全量 CI 照常跑。
//
// Usage:
//   node scripts/ci-tiered-plan.mjs --base <rev> --head <rev>
//   node scripts/ci-tiered-plan.mjs <base> <head>
//   CI_TIERED_BASE=<rev> CI_TIERED_HEAD=<rev> node scripts/ci-tiered-plan.mjs
//   node scripts/ci-tiered-plan.mjs --repo <dir> --base <rev> --head <rev>
//   node scripts/ci-tiered-plan.mjs --self-check   # 无 git 依赖的纯映射自检
//
// Exit: 0 = plan emitted (含 fail-closed code plan), 2 = CLI 参数错误。
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { tierOf } from "../lib/ci-path-tier.js";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 纯映射：改动文件清单 → CI 分档计划。白名单收窄只在 tierOf 里，这里不做
 * 第二套判定，只把档位翻译成 job 级开关（fail-closed：只有明确 data/docs 才缩面）。
 */
export function planForFiles(changedFiles) {
  const { tier, suites } = tierOf(changedFiles);
  if (tier === "code") {
    return { tier, suites, run_unit: ["all"], run_e2e: true, run_gates: true };
  }
  if (tier === "data") {
    return {
      tier,
      suites,
      run_unit: ["pack-contracts"],
      run_e2e: false,
      run_gates: true,
    };
  }
  // area（2026-12-20 巡检 #24）：tide/facet 自己的面只跑 tide+facet 测试子集，
  // 不骑 paas 全量 1769 文件；unit 分片由 unit-shard.mjs --area tide-facet 过滤。
  if (tier === "area") {
    return {
      tier,
      suites,
      run_unit: ["tide-facet"],
      run_e2e: false,
      run_gates: true,
    };
  }
  // docs：suites 只有 lint，lint 在 gates job 内；unit/e2e 不跑。
  return { tier, suites, run_unit: [], run_e2e: false, run_gates: true };
}

/** 防止以 `-` 开头的 ref 被 git 当作命令行选项。 */
function assertSafeRef(ref, label) {
  if (typeof ref !== "string" || !ref.trim()) {
    throw new Error(`missing ${label} ref`);
  }
  const r = ref.trim();
  if (r.startsWith("-") || /\s/.test(r)) {
    throw new Error(`unsafe ${label} ref: ${JSON.stringify(ref)}`);
  }
  return r;
}

/**
 * 读真实 diff。返回 { files, error }：git 失败不抛，由调用方 fail-closed。
 * 用 `git diff --name-only -z BASE HEAD`（two-dot，直接比两棵树），-z 免路径转义。
 */
export function readChangedFiles({ base, head, repo = REPO_ROOT } = {}) {
  try {
    const b = assertSafeRef(base, "base");
    const h = assertSafeRef(head ?? "HEAD", "head");
    const out = execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", b, h],
      { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const files = out.split("\0").filter((s) => s.length > 0);
    return { files, error: null };
  } catch (err) {
    const msg = err?.stderr?.toString?.().trim() || err?.message || String(err);
    return { files: null, error: msg };
  }
}

/** 解析 argv → { base, head, repo, selfCheck, error }。支持 --base/--head/--repo 与位置参数。 */
export function parseArgs(argv = [], env = process.env) {
  const opts = {
    base: null,
    head: null,
    repo: null,
    selfCheck: false,
    error: null,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--self-check") {
      opts.selfCheck = true;
    } else if (a === "--base" || a === "--head" || a === "--repo") {
      const v = argv[i + 1];
      if (v === undefined) {
        opts.error = `${a} requires a value`;
        break;
      }
      opts[a.slice(2)] = v;
      i += 1;
    } else if (a.startsWith("--base=")) {
      opts.base = a.slice("--base=".length);
    } else if (a.startsWith("--head=")) {
      opts.head = a.slice("--head=".length);
    } else if (a.startsWith("--repo=")) {
      opts.repo = a.slice("--repo=".length);
    } else if (a.startsWith("-")) {
      opts.error = `unknown option: ${a}`;
      break;
    } else {
      positional.push(a);
    }
  }
  if (!opts.error && positional.length > 2) {
    opts.error = "too many positional arguments (expected [base] [head])";
  }
  if (!opts.error) {
    if (opts.base === null && positional.length >= 1) opts.base = positional[0];
    if (opts.head === null && positional.length >= 2) opts.head = positional[1];
  }
  if (!opts.error && !opts.selfCheck) {
    if (opts.base === null) {
      opts.base =
        env.CI_TIERED_BASE ||
        env.GITHUB_BASE_SHA ||
        env.GITHUB_EVENT_BEFORE ||
        "HEAD^";
    }
    if (opts.head === null) {
      opts.head = env.CI_TIERED_HEAD || env.GITHUB_SHA || "HEAD";
    }
  }
  return opts;
}

/** 无 git 依赖的纯映射自检（tasks.yaml 1.3 验收也会跑 `--self-check`）。 */
export function runSelfCheck() {
  const cases = [
    {
      name: "data: 3 个白名单 JSON → pack-contracts 子集，e2e skip",
      files: [
        "market-catalog.json",
        "packs/knowledge/manifest.json",
        "packs/memory/manifest.json",
      ],
      expect: {
        tier: "data",
        suites: ["gates", "pack-contracts"],
        run_unit: ["pack-contracts"],
        run_e2e: false,
        run_gates: true,
      },
    },
    {
      name: "docs: .md → lint，unit/e2e skip",
      files: ["docs/runbooks/x.md"],
      expect: {
        tier: "docs",
        suites: ["lint"],
        run_unit: [],
        run_e2e: false,
        run_gates: true,
      },
    },
    {
      name: "area: tide/facet 自己的面 → tide-facet 子集，e2e skip",
      files: ["scripts/tide-run-backlog.mjs", "lib/wave-ledger.js", "facet/cli/init.test.mjs", "openspec/changes/tide-x/tasks.yaml"],
      expect: {
        tier: "area",
        suites: ["gates"],
        run_unit: ["tide-facet"],
        run_e2e: false,
        run_gates: true,
      },
    },
    {
      name: "负例：混合面（area + code）→ code 全量",
      files: ["scripts/tide-run-backlog.mjs", "web/src/App.tsx"],
      expect: {
        tier: "code",
        suites: ["all"],
        run_unit: ["all"],
        run_e2e: true,
        run_gates: true,
      },
    },
    {
      name: "code: 源码 → 全量",
      files: ["web/src/App.tsx"],
      expect: {
        tier: "code",
        suites: ["all"],
        run_unit: ["all"],
        run_e2e: true,
        run_gates: true,
      },
    },
    {
      name: "负例：混合面（data + code）→ code 全量",
      files: ["packs/x.json", "web/src/App.tsx"],
      expect: {
        tier: "code",
        suites: ["all"],
        run_unit: ["all"],
        run_e2e: true,
        run_gates: true,
      },
    },
    {
      name: "负例：白名单外目录的 json → code 不缩面",
      files: ["unknown/new-dir/x.json"],
      expect: {
        tier: "code",
        suites: ["all"],
        run_unit: ["all"],
        run_e2e: true,
        run_gates: true,
      },
    },
    {
      name: "负例：空 diff → code 全量（fail-closed）",
      files: [],
      expect: {
        tier: "code",
        suites: ["all"],
        run_unit: ["all"],
        run_e2e: true,
        run_gates: true,
      },
    },
  ];
  for (const c of cases) {
    const got = planForFiles(c.files);
    if (JSON.stringify(got) !== JSON.stringify(c.expect)) {
      throw new Error(
        `self-check failed: ${c.name}\n  expect ${JSON.stringify(c.expect)}\n  got    ${JSON.stringify(got)}`,
      );
    }
  }
  return { selfCheck: "ok", checks: cases.length };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const opts = parseArgs(argv, env);
  if (opts.error) {
    process.stderr.write(`ci-tiered-plan: ${opts.error}\n`);
    return 2;
  }
  if (opts.selfCheck) {
    const result = runSelfCheck();
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return 0;
  }
  const { files, error } = readChangedFiles({
    base: opts.base,
    head: opts.head,
    repo: opts.repo ? path.resolve(opts.repo) : REPO_ROOT,
  });
  if (error) {
    // fail-closed：算不出 diff 就按 code 全量跑，绝不缩面。
    process.stderr.write(`ci-tiered-plan: git diff failed, fail-closed to code: ${error}\n`);
    process.stdout.write(`${JSON.stringify(planForFiles(null))}\n`);
    return 0;
  }
  process.stdout.write(`${JSON.stringify(planForFiles(files))}\n`);
  return 0;
}

if (isEntrypoint(import.meta.url)) {
  process.exitCode = main();
}