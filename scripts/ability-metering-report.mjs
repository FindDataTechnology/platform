#!/usr/bin/env node
// ability-metering-report — 从计量样本（JSONL）复算用量与效率，只输出数据，不出价目。
//
//   node scripts/ability-metering-report.mjs samples.jsonl
//   node scripts/ability-metering-report.mjs samples.jsonl \
//     --cloud '{"provisionedUnits":120,"unit":"slot-second","source":"pool"}' \
//     --local '{"provisionedUnits":43200,"unit":"slot-second","source":"always-on"}'
//
// 设计立场：报表是可复算的（样本进、报表出，同一输入永远同一输出），
// 计费规则（价目、折扣、结算周期）故意不在这里，等真实成本数据齐了再单独做。
import fs from "node:fs";
import { attributeSample, efficiencyMetrics, normalizeMeteringSample, recomputeUsage } from "../lib/ability-metering.js";

function parseArgs(argv) {
  const out = { file: null, cloud: null, local: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--cloud") out.cloud = argv[++i];
    else if (arg === "--local") out.local = argv[++i];
    else if (arg === "--json") out.json = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (!arg.startsWith("-") && !out.file) out.file = arg;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.file) {
  process.stdout.write(
    [
      "usage: node scripts/ability-metering-report.mjs <samples.jsonl> [--json] [--cloud <json>] [--local <json>]",
      "",
      "  samples.jsonl  one metering sample per line (ability-metering-sample/1)",
      "  --cloud/--local  resource ledger for efficiencyMetrics (U/h/R)",
      "",
    ].join("\n"),
  );
  process.exit(args.help ? 0 : 2);
}

const lines = fs
  .readFileSync(args.file, "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line.length > 0 && !line.startsWith("#"));

const samples = [];
const rejected = [];
lines.forEach((line, index) => {
  let raw;
  try {
    raw = JSON.parse(line);
  } catch (err) {
    rejected.push({ line: index + 1, errors: [`invalid json: ${err.message}`] });
    return;
  }
  const normalized = normalizeMeteringSample(raw);
  if (!normalized.ok) {
    rejected.push({ line: index + 1, errors: normalized.errors });
    return;
  }
  samples.push(attributeSample(normalized.sample).sample);
});

const report = recomputeUsage(samples);
const payload = { ok: true, report, rejected };

if (args.cloud || args.local) {
  const readLedger = (value) => (value ? JSON.parse(value) : {});
  const cloud = readLedger(args.cloud);
  const local = readLedger(args.local);
  // 云侧"有多少时间是真有调用在跑"从样本里算，账本只提供"占了多少槽位"和"池子多大"。
  payload.efficiency = efficiencyMetrics({
    cloud: {
      ...cloud,
      activeSeconds: Number((report.totals.durationMs / 1000).toFixed(3)),
      warmHits: report.totals.warmHits,
      coldStarts: report.totals.warmMisses,
      provisionedSlotSeconds: cloud.provisionedUnits,
    },
    local,
  });
}

process.stdout.write(`${JSON.stringify(payload, null, args.json ? 0 : 2)}\n`);
process.exit(rejected.length > 0 ? 1 : 0);
