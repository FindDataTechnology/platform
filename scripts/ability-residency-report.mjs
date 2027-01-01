#!/usr/bin/env node
// 驻留账：把一段调用序列（JSON）跑成 ability-residency/1，用来回答"按需到底省多少"。
//
// 用法：
//   node scripts/ability-residency-report.mjs <events.json> [--profile <profile.json>] [--policy <policy.json>] [--json]
// events.json：`[{ "at": 0, "traceId": "t1", "units": 10, "sessionId": "s1" }, ...]`（at 为相对秒，可乱序）

import { readFile } from "node:fs/promises";

import { simulateResidency } from "../packages/facet-kernel/src/ability-residency.js";

function parseArgs(argv) {
  const out = { file: null, profile: null, policy: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--profile") out.profile = argv[++i];
    else if (a === "--policy") out.policy = argv[++i];
    else if (!a.startsWith("--")) out.file = a;
  }
  return out;
}

async function readJson(path, fallback) {
  if (!path) return fallback;
  return JSON.parse(await readFile(path, "utf8"));
}

const args = parseArgs(process.argv.slice(2));
if (!args.file) {
  console.error("usage: node scripts/ability-residency-report.mjs <events.json> [--profile p.json] [--policy q.json] [--json]");
  process.exit(2);
}

const events = JSON.parse(await readFile(args.file, "utf8"));
const profile = await readJson(args.profile, { mountModes: ["spawn"], warmPool: "cold" });
const policy = await readJson(args.policy, {});

const out = simulateResidency({ profile, policy, events });
if (args.json) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`模式 ${out.mode ?? "-"}  调用 ${out.calls}`);
  console.log(`活跃 ${out.awakeSeconds}s / 常驻等价 ${out.residentSecondsIfAlwaysOn}s → savedRatio ${out.savedRatio ?? "-"}`);
  console.log(`冷启 ${out.coldStarts} / warm 复用 ${out.warmReuses} / 释放 ${out.releases}`);
  if (out.notes?.length) console.log(`note: ${out.notes.join("; ")}`);
}
process.exit(out.ok ? 0 : 1);
