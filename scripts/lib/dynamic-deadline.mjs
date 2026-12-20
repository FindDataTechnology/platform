// ── 动态回合死线（2026-12-17 用户：「不同的任务，所能跑的时间应该是不一样，
//    应该有一个可以调整的动态平衡机制」）──
//
// 现状的三层问题：
//   1. 死线只跟 harness 走（claude 40min / doubao 20min），同一 harness 下
//      小卡和大卡一个钟——小卡 5 分钟就完，大卡 40 分钟不够（24h 内 89 次
//      turn_timeout 实测）；
//   2. 死线是常量，跑挂了也不放宽，跑顺了也不收紧；
//   3. 批 lane 用单卡死线跑多个 change，没有批级预算。
//
// 本模块给三层，纯函数（IO 由调用方注入），每层可单独 env 覆盖：
//   · baseline：卡型基线（isBigCard → 大/小）；
//   · calibrated：历史校准——同类卡 wall-clock p75（样本 ≥ MIN_SAMPLES 才生效）；
//   · adjusted：反馈调节——连续超时 ×1.5（上限 MAX_FACTOR），连续顺利 ×0.9
//     （下限 1.0，不收紧到基线以下）。
// 最终死线 = calibrated × adjusted，夹在 [MIN_MS, MAX_MS]。
//
// env（优先级从高到低）：
//   TIDE_TURN_DEADLINE_MS_<HARNESS>     硬覆盖（现有机制，最高）
//   TIDE_DEADLINE_BIG_MS / _SMALL_MS     基线覆盖
//   TIDE_DEADLINE_FEEDBACK=off           关反馈调节

import { legacyHarnessNames } from "../../lib/harness-alias.js";

export const DEADLINE_BASELINE_MS = Object.freeze({ big: 40 * 60 * 1000, small: 20 * 60 * 1000 });
export const MIN_MS = 5 * 60 * 1000;
export const MAX_MS = 90 * 60 * 1000;
export const MIN_SAMPLES = 8;
export const TIMEOUT_PENALTY = 1.5;
export const SMOOTH_CREDIT = 0.9;
export const MAX_FACTOR = 2.0;

/** 卡 → 大/小（与 batch-plan 的 isBigCard 同判据：acc≥3 ∨ files≥4）。 */
export function sizeOf(card) {
  const acc = Array.isArray(card?.acceptance) ? card.acceptance.length : 0;
  const files = Array.isArray(card?.files) ? card.files.length : 0;
  return acc >= 3 || files >= 4 ? "big" : "small";
}

/** 第 1 层：基线（env 可覆盖）。 */
export function baselineMsFor(card, env = process.env) {
  const size = sizeOf(card);
  const key = size === "big" ? "TIDE_DEADLINE_BIG_MS" : "TIDE_DEADLINE_SMALL_MS";
  const n = Number(env?.[key]);
  if (Number.isFinite(n) && n > 0) return n;
  return DEADLINE_BASELINE_MS[size];
}

/**
 * 第 2 层：历史校准——取同类卡 wall-clock 的 p75。
 * samples 是毫秒数组（已完成 turn 的墙钟）。样本不足 → null（回退基线）。
 */
export function calibratedMsOf(samples = [], { minSamples = MIN_SAMPLES } = {}) {
  const xs = (Array.isArray(samples) ? samples : []).filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (xs.length < minSamples) return null;
  const idx = Math.min(xs.length - 1, Math.ceil(0.75 * xs.length) - 1);
  return xs[idx];
}

/**
 * 第 3 层：反馈调节因子。
 * consecutiveTimeouts：该类卡连续 turn_timeout 次数；smoothRuns：连续顺利次数。
 * 净因子 = TIMEOUT_PENALTY^timeouts × SMOOTH_CREDIT^smooth，夹在 [1, MAX_FACTOR]。
 */
export function feedbackFactorOf({ consecutiveTimeouts = 0, smoothRuns = 0 } = {}) {
  const t = Math.max(0, Math.floor(Number(consecutiveTimeouts) || 0));
  const s = Math.max(0, Math.floor(Number(smoothRuns) || 0));
  const raw = Math.pow(TIMEOUT_PENALTY, t) * Math.pow(SMOOTH_CREDIT, s);
  return Math.min(MAX_FACTOR, Math.max(1, raw));
}

/**
 * 合成：给一张卡算最终死线。
 *   优先级：hardOverrideMs > (calibrated ?? baseline) × feedbackFactor，夹 [MIN,MAX]。
 */
export function dynamicDeadlineMsFor({
  card = null,
  harness = null,
  hardOverrideMs = null,
  samples = [],
  consecutiveTimeouts = 0,
  smoothRuns = 0,
  env = process.env,
} = {}) {
  const hard = Number(hardOverrideMs);
  if (Number.isFinite(hard) && hard > 0) return hard;
  // 2026-12-20：通道名带连字符（doubao-cdp）→ env 键必须把非字母数字折成 `_`
  // （tide-launch.sh 写的是 TIDE_TURN_DEADLINE_MS_DOUBAO_CDP）；旧行为把 `-` 原样
  // 带进 env 键，永远读不到。
  const envHardKey = (nm) => `TIDE_TURN_DEADLINE_MS_${String(nm ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
  let envHard = Number(env?.[envHardKey(harness)]);
  // tide-harness-doubao-cdp：旧 env 名（TIDE_TURN_DEADLINE_MS_DOUBAO）改名后仍对
  // doubao-cdp 生效——tide-launch.sh 的 export 是泵启动时定的，改脚本不回溯已跑进程。
  if (!(Number.isFinite(envHard) && envHard > 0)) {
    for (const legacy of legacyHarnessNames(harness)) {
      const v = Number(env?.[envHardKey(legacy)]);
      if (Number.isFinite(v) && v > 0) { envHard = v; break; }
    }
  }
  if (Number.isFinite(envHard) && envHard > 0) return envHard;
  const base = calibratedMsOf(samples) ?? baselineMsFor(card, env);
  const feedbackOn = !/^(off|0|false|no)$/i.test(String(env?.TIDE_DEADLINE_FEEDBACK ?? ""));
  const factor = feedbackOn ? feedbackFactorOf({ consecutiveTimeouts, smoothRuns }) : 1;
  return Math.min(MAX_MS, Math.max(MIN_MS, Math.round(base * factor)));
}

/**
 * 批级预算：一批 n 个 change 的总死线，不是单卡的 n 倍（否则 5 个 change
 * 能跑 200 分钟）。批内按卡各自死线求和，但整体夹在 [MIN, BATCH_MAX_MS]。
 */
export const BATCH_MAX_MS = 75 * 60 * 1000;
export function batchDeadlineMsOf(cardDeadlines = []) {
  const sum = (Array.isArray(cardDeadlines) ? cardDeadlines : []).filter(Number.isFinite).reduce((a, b) => a + b, 0);
  if (sum <= 0) return MIN_MS;
  return Math.min(BATCH_MAX_MS, Math.max(MIN_MS, sum));
}
