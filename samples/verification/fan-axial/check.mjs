#!/usr/bin/env node
// 样板自检（自包含，可单独拷走）：区间不相交 → fail，完全包含 → pass，跨越边界 → undetermined，
// 证据缺失 → undetermined。语义与判定核 lib/verification-kernel.js 第 3–5 步一致（内联版，内核接入见 v2）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const csvPath = process.argv[2] ?? path.join(here, "sample.csv");

const lines = fs
  .readFileSync(csvPath, "utf8")
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter(Boolean);
if (lines.length < 2) {
  console.log("undetermined: 没有样本行");
  process.exit(1);
}

const header = lines[0].split(",").map((h) => h.trim());
const idx = (name) => header.indexOf(name);
for (const col of ["metric", "value", "bound", "target", "tolerance"]) {
  if (idx(col) < 0) {
    console.log(`undetermined: 缺列 ${col}`);
    process.exit(1);
  }
}

const rows = lines.slice(1).map((line) => {
  const cells = line.split(",").map((c) => c.trim());
  return {
    metric: cells[idx("metric")],
    value: cells[idx("value")],
    bound: cells[idx("bound")],
    target: cells[idx("target")],
    tolerance: cells[idx("tolerance")],
  };
});

const states = [];
for (const row of rows) {
  if (row.value === "" || !Number.isFinite(Number(row.value))) {
    states.push({ metric: row.metric, state: "undetermined", reason: "missing_evidence" });
    continue;
  }
  const value = Number(row.value);
  const bound = Math.abs(Number(row.bound ?? 0));
  const target = Number(row.target);
  const tolerance = Math.abs(Number(row.tolerance ?? 0));
  const low = target - Math.abs(target * tolerance);
  const high = target + Math.abs(target * tolerance);
  const evLow = value - bound;
  const evHigh = value + bound;
  if (evHigh < low || evLow > high) {
    states.push({ metric: row.metric, state: "fail", reason: "out_of_tolerance", value, bound });
  } else if (evLow >= low && evHigh <= high) {
    states.push({ metric: row.metric, state: "pass", reason: "within_tolerance", value, bound });
  } else {
    states.push({ metric: row.metric, state: "undetermined", reason: "bound_overlaps_target", value, bound });
  }
}

const overall = states.some((s) => s.state === "fail")
  ? "fail"
  : states.some((s) => s.state === "undetermined")
    ? "undetermined"
    : "pass";

for (const s of states) console.log(`${s.state} ${s.metric} (${s.reason})`);
console.log(`${overall} 共 ${states.length} 条样本`);
process.exit(overall === "pass" ? 0 : 1);
