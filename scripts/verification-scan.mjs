#!/usr/bin/env node
// CLI：领域四问扫描（D5）
// node scripts/verification-scan.mjs --spec <domain-spec.json> [--json]
import fs from "node:fs";
import { scan } from "../lib/verification-scan.js";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const specPath = flag("--spec");
if (!specPath) {
  console.error("usage: node scripts/verification-scan.mjs --spec <domain-spec.json> [--json]");
  process.exit(2);
}

// 用户通常手写 YAML；先按 JSON 解析，失败再按 YAML 解析，避免“能写出来却跑不起来”。
const raw = fs.readFileSync(specPath, "utf8");
let spec;
try {
  spec = JSON.parse(raw);
} catch {
  const { parse } = await import("yaml");
  spec = parse(raw);
}
const result = scan(spec);

if (args.includes("--json")) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`领域：${result.domain ?? "(未命名)"}  等级：${result.grade}  结论：${result.verdict}`);
  console.log(`Q1 可执行校验器：${result.q1_verifier.source}（executable=${result.q1_verifier.executable}）`);
  console.log(`Q2 覆盖到哪：${result.q2_coverage.value ?? "未知"}`);
  console.log(`Q3 单次成本：${result.q3_cost.status === "known" ? `${result.q3_cost.value} ${result.q3_cost.unit}` : "unknown"}`);
  console.log(`Q4 目标可测：${result.q4_measurable.measurable}`);
  console.log(`下一步：${result.next.action}`);
  if (result.next.requiresContractSignature) console.log(`待签字段：${result.next.contractFields.join(" / ")}`);
  if (result.next.kernel) console.log(`判定核入口：${result.next.kernel}`);
}

process.exit(result.verdict === "blocked" ? 3 : 0);
