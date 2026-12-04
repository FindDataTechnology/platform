#!/usr/bin/env node
// Spec ↔ code numeric agreement (2026-11-11).
//
// A number that binds behaviour must live in BOTH places: the spec (the contract
// people read) and the code (what actually runs). On 2026-11-11 the wrap-up
// budget had drifted — spec said 90 seconds, code ran 240 — for a whole day,
// silently: the code change was deliberate and documented in the ledger, but the
// spec never followed, so anyone reading the contract or writing an acceptance
// check from it would compute the wrong thing (2.7x off).
//
// This pins the pairs that actually bind. Add a row when a new constant becomes
// part of the contract; do not add rows for numbers that are pure implementation
// detail (buffer sizes, retry counts nobody promises).
//
//   node scripts/check-spec-constants.mjs
//
// Exit 0 = every spec claim matches the code constant. Exit 1 = drift, named.

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Overridable so the negative test can point at a mutated copy of the tree
// without touching the real files (see scripts/test-check-spec-constants.mjs).
const ROOT = resolve(process.env.SPEC_CONSTANTS_ROOT || resolve(import.meta.dirname, ".."));
const read = (p) => readFileSync(resolve(ROOT, p), "utf8");

// scale: the spec expresses the constant in different units than the code
// (ms → seconds), so compare after dividing.
// specGroup/codeGroup: which capture group holds the number when a regex
// needs more than one (e.g. the [floor, ceiling] bounds in one sentence).
export const PAIRS = [
  {
    what: "上下文压力阈值（压缩次数）",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /压缩上下文（`compaction\/start`）达到阈值（默认 (\d+) 次）/,
    code: "server/cron-runner.js",
    codeRe: /const CONTEXT_PRESSURE_COMPACTIONS = (\d+);/,
  },
  {
    what: "早停压缩次数阈值",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /硬阈值（默认 \*\*(\d+)\*\* 次/,
    code: "server/cron-runner.js",
    codeRe: /const EARLY_STOP_COMPACTIONS = (\d+);/,
  },
  {
    what: "早停时间下限（秒）",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /下限（默认 (\d+) 秒）/,
    code: "server/cron-runner.js",
    codeRe: /const EARLY_STOP_MIN_ELAPSED_MS = ([\d_]+);/,
    scale: 1000,
  },
  {
    what: "收尾补数独立预算（秒）",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /独立小预算默认 (\d+) 秒/,
    code: "server/cron-runner.js",
    codeRe: /const WRAPUP_TIMEOUT_MS = ([\d_]+);/,
    scale: 1000,
  },
  {
    what: "提前收口窗口占比（%）",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /达到解析窗口的 (\d+)%/,
    code: "server/cron-runner.js",
    codeRe: /export const OVERFLOW_PREEMPT_RATIO = ([\d.]+);/,
    scale: 0.01,
  },
  {
    what: "回合预算默认（分钟）",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /未声明或非法值 SHALL 用默认 (\d+) 分钟/,
    code: "server/cron-runner.js",
    codeRe: /const TURN_BUDGET_DEFAULT_MS = ([\d_]+) \* 60 \* 1000;/,
  },
  {
    what: "回合预算下限（分钟）",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /界内值 \[(\d+) 分钟, (\d+) 分钟\]/,
    specGroup: 1,
    code: "server/cron-runner.js",
    codeRe: /const TURN_BUDGET_FLOOR_MS = ([\d_]+) \* 60 \* 1000;/,
  },
  {
    what: "回合预算上限（分钟）",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /界内值 \[(\d+) 分钟, (\d+) 分钟\]/,
    specGroup: 2,
    code: "server/cron-runner.js",
    codeRe: /const TURN_BUDGET_CEILING_MS = ([\d_]+) \* 60 \* 1000;/,
  },
  {
    what: "软停比率",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /比率默认 \*\*([\d.]+)\*\*/,
    code: "server/cron-runner.js",
    codeRe: /const SOFT_STOP_DEFAULT_RATIO = ([\d.]+);/,
  },
  {
    what: "运行时就绪等待（秒）",
    spec: "openspec/specs/agent-fleet-core/spec.md",
    specRe: /经有界等待（默认 (\d+) 秒/,
    code: "server/cron-runner.js",
    codeRe: /const RUNTIME_READY_WAIT_MS = ([\d_]+);/,
    scale: 1000,
  },
  {
    what: "快速失败降级重试窗（秒）",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /短窗\(默认 (\d+) 秒\)/,
    code: "server/cron-decisions.js",
    codeRe: /export const RETRY_FAST_DEFAULT_MS = ([\d_]+);/,
    scale: 1000,
  },
  {
    what: "熔断连续失败阈值（次）",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /连续计数达阈值\(默认 (\d+) 次,可配\)/,
    code: "server/llm-lane.js",
    codeRe: /const DEFAULT_THRESHOLD = (\d+);/,
  },
  {
    what: "熔断冷却期（小时）",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /冷却期\(默认 (\d+) 小时,可配\)/,
    code: "server/llm-lane.js",
    codeRe: /const DEFAULT_OPEN_MS = ([\d_]+) \* 60 \* 60 \* 1000;/,
  },
  {
    what: "补跑容忍窗下限（小时）",
    spec: "openspec/specs/cron-module/spec.md",
    specRe: /2× period, (\d+)-hour floor/,
    code: "server/cron-decisions.js",
    codeRe: /export const CATCH_UP_FLOOR_MS = ([\d_]+) \* 60 \* 60 \* 1000;/,
  },
  {
    what: "舰队连败阈值（次）",
    spec: "openspec/specs/agent-fleet-core/spec.md",
    specRe: /连续失败回合数达到阈值（默认 (\d+)，可配置）/,
    code: "server/fleet-reconcile.js",
    codeRe: /const FAILING_STREAK_DEFAULT = (\d+);/,
  },
  {
    // Restored once the spec actually stated it: agent-fleet-core now says
    // 「输出 tokens 不超过桩阈值（默认 128）」in the stub-turn scenario.
    what: "桩回合输出阈值（tokens）",
    spec: "openspec/specs/agent-fleet-core/spec.md",
    specRe: /桩阈值（默认 (\d+)）/,
    code: "server/fleet-events.js",
    codeRe: /export const STUB_OUTPUT_TOKENS = (\d+);/,
  },
];

// Constants whose spec half exists but cannot be machine-compared reliably.
// Each entry is a deliberate hole, not an oversight — a row here is better
// than a fragile regex that would report drift on unrelated text.
export const EXEMPTIONS = [
  {
    what: "补跑乘数（2× period）",
    reason: "乘数 2 是公式系数，内联在 catchUpWindowMs 的 Math.max(2 * periodMs, ...) 里，没有独立常量名；按裸数字锚定只会命中无关的 2。",
  },
  {
    what: "舰队在途上限 FLEET_MAX_INFLIGHT 默认 4",
    reason: "默认值以内联字面量出现（server/worker-slots.js 与 fleet-concurrency-view.js 各一份），无单一命名常量；锚定一处会漏另一处。",
  },
  {
    what: "运行时就绪重试阶梯 30s / 90s / 180s",
    reason: "常量 RUNTIME_READY_RETRY_LADDER_MS 是数组，本闸只比标量；拆成三行反而要求 spec 分别声明三个数而它只写「30s / 90s / 180s」一处。",
  },
];

let bad = 0;

export function check() {
  bad = 0;
  for (const p of PAIRS) {
    if (!existsSync(resolve(ROOT, p.spec)) || !existsSync(resolve(ROOT, p.code))) {
      console.error(`✗ ${p.what}: 缺文件（${p.spec} 或 ${p.code}）—— 在发布线上跑这个脚本`);
      bad++;
      continue;
    }
    const sm = p.specRe.exec(read(p.spec));
    const cm = p.codeRe.exec(read(p.code));
    if (!sm || !cm) {
      console.error(`✗ ${p.what}: 取不到数字（spec ${sm ? "命中" : "未命中"}，code ${cm ? "命中" : "未命中"}）—— 措辞或常量名变了，先修脚本`);
      bad++;
      continue;
    }
    const specVal = Number(sm[p.specGroup ?? 1]);
    const rawCode = Number(String(cm[p.codeGroup ?? 1]).replace(/_/g, ""));
    // DIVIDE, not multiply. The header's contract is "the spec expresses the
    // constant in different units than the code (ms → seconds), so compare after
    // dividing": code 60_000 ms ÷ 1000 = the spec's 60 seconds, and the
    // 0.95 ratio ÷ 0.01 = the spec's 95%. Multiplying inverted that and made
    // every scaled row fail forever (60_000 × 1000 = 60,000,000 "vs" 60), so the
    // gate reported drift on a repo where the two sides agreed byte for byte.
    // Found 2026-11-12: the three scaled rows had been red since the gate landed.
    const codeVal = p.scale ? rawCode / p.scale : rawCode;
    const ok = Math.abs(specVal - codeVal) < 1e-9;
    if (ok) {
      console.log(`  ✓ ${p.what}: spec ${specVal} = code ${codeVal}`);
    } else {
      console.error(`  ✗ ${p.what}: spec 写 ${specVal}，代码是 ${codeVal} —— 二者必须一致（改一边就改另一边）`);
      bad++;
    }
  }
  // Exemptions are printed so the holes are visible on every run, not buried
  // in the source: a reader must be able to see what this gate deliberately
  // does NOT cover.
  for (const e of EXEMPTIONS) console.log(`  · 豁免 ${e.what}：${e.reason}`);
  return bad;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  if (check()) {
    console.error(`check-spec-constants: FAIL (${bad} 处)`);
    process.exit(1);
  }
  console.log("check-spec-constants: PASS");
}
