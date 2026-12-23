#!/usr/bin/env node
// ── tide-eval-delta-lines ────────────────────────────────────────────────────
// 输出 merge 闸门要求的 `eval delta` 段（server/tide-gate.js 的 parseEvalDelta：
// 段内至少两项 done_cards_aligned / gate_pass_code / slot_hours_per_card / replay）。
//
// 机制缺陷（2026-12-23 实测）：prompt 让 steward 在回合报告末尾手写 eval delta，
// 但 steward 已被压成「只跑一条 bash 并回传脚本输出」（stewardOneShotScript），
// 脚本输出里没有这段 → P1/P3/P4 三张 merge 卡的 eval-delta 全是 unknown，
// 单这一项就让 verdict 永远到不了 pass。这里直接从 tide-eval-report --json 的
// 7 天桶算出三项读数，由 steward 脚本写进 notes/steward-merge.md 并回显；
// gate 的 evalDeltaFromEvidence 会从 changed files 或回合输出里读到它。
//
// 用法：node scripts/tide-eval-delta-lines.mjs [--days 7]
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const EVAL_DELTA_WINDOW_DAYS = 7;

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** 由 tide-eval-report --json 的返回体生成 `eval delta:` 段文本（>=2 项指标）。 */
export function evalDeltaLines(report) {
  const days = Array.isArray(report?.days) ? report.days : [];
  if (days.length === 0) throw new Error("evalDeltaLines: report has no day buckets");
  const sum = (k) => days.reduce((a, d) => a + num(d?.[k]), 0);
  const done = sum("done_cards");
  const aligned = sum("done_cards_aligned");
  const gatePass = sum("gate_pass");
  const gateDenom = days.reduce((a, d) => a + Math.max(0, num(d?.gate_total) - num(d?.gate_infra_red)), 0);
  const minutes = sum("harness_minutes");
  const lines = ["eval delta:"];
  lines.push(`done_cards_aligned: ${aligned}（近 ${days.length} 天合计；done_cards ${done}）`);
  if (gateDenom > 0) lines.push(`gate_pass_code: ${Math.round((gatePass / gateDenom) * 1000) / 10}%（近 ${days.length} 天 ${gatePass}/${gateDenom}）`);
  else lines.push("gate_pass_code: n/a（窗口内无可判 gate）");
  if (done > 0) lines.push(`slot_hours_per_card: ${Math.round((minutes / 60 / done) * 100) / 100} h/卡（近 ${days.length} 天均值）`);
  else lines.push("slot_hours_per_card: n/a（窗口内无完成卡）");
  return lines.join("\n");
}

/** 调同目录的 tide-eval-report.mjs 取 JSON 报告。 */
export function loadEvalReport({ days = EVAL_DELTA_WINDOW_DAYS, here = path.dirname(fileURLToPath(import.meta.url)), exec = execFileSync } = {}) {
  const out = exec(process.execPath, [path.join(here, "tide-eval-report.mjs"), "--days", String(days), "--json"], {
    encoding: "utf8",
    timeout: 90_000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(String(out ?? ""));
}

function argOf(argv, name, fallback) {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = argv[i + 1];
  return v && !v.startsWith("--") ? v : fallback;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  const daysArg = Number(argOf(process.argv.slice(2), "days", String(EVAL_DELTA_WINDOW_DAYS)));
  const days = Number.isFinite(daysArg) && daysArg > 0 ? Math.floor(daysArg) : EVAL_DELTA_WINDOW_DAYS;
  try {
    const report = loadEvalReport({ days });
    console.log(evalDeltaLines(report));
  } catch (err) {
    console.error(`tide-eval-delta-lines: ${String(err?.message ?? err).slice(0, 240)}`);
    process.exit(1);
  }
}