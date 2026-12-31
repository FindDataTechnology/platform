#!/usr/bin/env node
// domains/research-note/verify.mjs —— 投研备忘领域包的证伪执行器（示例数据，非真实行情）
//
// 用法：node domains/research-note/verify.mjs [--data <returns.csv>]
// 读一份月度收益 CSV（列：month,return），输出一行确定性 JSON（键序固定、四舍五入固定）：
//   {"n":12,"mean_return":0.012833,"win_rate":0.6667}
// 退出码：0 = 样本均值 > 0（命题未被证伪）；1 = 均值 <= 0 或无样本（证伪）。
// 证据 run_id 的口径见同目录 README：obs:sha256:<stdout 去首尾空白后 sha256 前 12 hex>。
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA = path.join(HERE, "data", "returns-sample.csv");

function parseArgs(argv) {
  let data = DEFAULT_DATA;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--data") {
      data = argv[i + 1];
      i += 1;
      if (!data) {
        process.stderr.write("verify: --data 缺少路径\n");
        process.exit(2);
      }
    } else if (arg.startsWith("--data=")) {
      data = arg.slice("--data=".length);
      if (!data) {
        process.stderr.write("verify: --data 缺少路径\n");
        process.exit(2);
      }
    } else if (arg === "-h" || arg === "--help") {
      process.stdout.write("用法: node domains/research-note/verify.mjs [--data <returns.csv>]\n");
      process.exit(0);
    } else {
      process.stderr.write(`verify: 未知参数 ${arg}\n`);
      process.exit(2);
    }
  }
  return { data };
}

function round(value, digits) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export function readReturns(text) {
  const rows = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("month,"));
  const values = [];
  for (const row of rows) {
    const [, ret] = row.split(",");
    const num = Number(ret);
    if (!Number.isFinite(num)) {
      process.stderr.write(`verify: 非法收益行：${row}\n`);
      process.exit(2);
    }
    values.push(num);
  }
  return values;
}

/** 纯函数：样本 → 确定性输出对象。 */
export function summarize(values) {
  const n = values.length;
  const mean = n === 0 ? 0 : values.reduce((a, b) => a + b, 0) / n;
  const wins = values.filter((v) => v > 0).length;
  return {
    n,
    mean_return: round(mean, 6),
    win_rate: n === 0 ? 0 : round(wins / n, 4),
  };
}

export function formatSummary(summary) {
  return JSON.stringify({ n: summary.n, mean_return: summary.mean_return, win_rate: summary.win_rate });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { data } = parseArgs(process.argv.slice(2));
  let text;
  try {
    text = readFileSync(data, "utf8");
  } catch (err) {
    process.stderr.write(`verify: 读不到数据文件 ${data}：${err.message}\n`);
    process.exit(2);
  }
  const summary = summarize(readReturns(text));
  process.stdout.write(`${formatSummary(summary)}\n`);
  process.exit(summary.n > 0 && summary.mean_return > 0 ? 0 : 1);
}