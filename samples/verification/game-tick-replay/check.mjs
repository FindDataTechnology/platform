#!/usr/bin/env node
// 样板自检（自包含，可单独拷走）：两次回放逐 tick 状态哈希对比。
// pass = 逐 tick 完全一致且 tick 数相同；fail = 存在首个分歧 tick 或 tick 数不同；
// undetermined = 缺文件 / 缺哈希 / tick 序号不连续（永不等于 pass）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const aPath = process.argv[2] ?? path.join(here, "run-a.json");
const bPath = process.argv[3] ?? path.join(here, "run-b.json");

const load = (p) => {
  if (!fs.existsSync(p)) return { state: "undetermined", reason: "missing_evidence", file: path.basename(p) };
  try {
    return { state: "ok", data: JSON.parse(fs.readFileSync(p, "utf8")) };
  } catch {
    return { state: "undetermined", reason: "malformed_evidence", file: path.basename(p) };
  }
};

const A = load(aPath);
const B = load(bPath);
for (const r of [A, B]) {
  if (r.state !== "ok") {
    console.log(`undetermined run (${r.reason}: ${r.file})`);
    process.exit(1);
  }
}

const ticksOf = (run) => (Array.isArray(run?.ticks) ? run.ticks : null);
const ta = ticksOf(A.data);
const tb = ticksOf(B.data);
if (!ta || !tb || ta.length === 0 || tb.length === 0) {
  console.log("undetermined run (missing_evidence: 没有 tick 序列)");
  process.exit(1);
}

const contiguous = (ts) => ts.every((x, i) => Number(x?.t) === i);
const hashed = (ts) => ts.every((x) => typeof x?.hash === "string" && x.hash.length > 0);
if (!contiguous(ta) || !contiguous(tb) || !hashed(ta) || !hashed(tb)) {
  console.log("undetermined run (evidence_incomplete: tick 序号不连续或缺哈希)");
  process.exit(1);
}

if (ta.length !== tb.length) {
  console.log(`fail first_divergence_tick (tick_count_mismatch: ${ta.length} vs ${tb.length})`);
  process.exit(1);
}

let firstDiv = -1;
for (let i = 0; i < ta.length; i++) {
  if (ta[i].hash !== tb[i].hash) {
    firstDiv = i;
    break;
  }
}

if (firstDiv >= 0) {
  // 首个分歧之后的所有 tick 不再可比：只报下标，不继续统计。
  console.log(`fail first_divergence_tick (diverged at tick ${firstDiv}: ${ta[firstDiv].hash} vs ${tb[firstDiv].hash})`);
  console.log(`fail 共 ${ta.length} 个 tick，首个分歧 @${firstDiv}`);
  process.exit(1);
}

console.log(`pass first_divergence_tick (identical: ${ta.length} ticks)`);
console.log(`pass 共 ${ta.length} 个 tick，逐 tick 哈希一致`);
process.exit(0);
