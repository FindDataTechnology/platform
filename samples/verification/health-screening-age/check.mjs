#!/usr/bin/env node
// 样板自检（自包含）：健康方向。用 CQL 官方 JS 参考实现（cql-execution）跑一条真实筛查规则，
// 再把每个患者的判词与外部手算基准逐条比对。引擎缺失 → undetermined no_verifier，绝不等于 pass。
// 找不到引擎时用 CQL_EXECUTION_DIR 指向 cql-execution 包目录。
// 用法：node check.mjs [clean|missing-dob|shifted]
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const cohort = process.argv[2] ?? "clean";

// 指标契约（与 metrics.yaml 同步；owner 由签字人填）
const CONTRACT = { metric: "cohort_match" };

const undetermined = (reason, extra) => {
  console.log(`undetermined ${CONTRACT.metric} (${reason}${extra ? `: ${extra}` : ""})`);
  process.exit(1);
};

const expected = JSON.parse(fs.readFileSync(path.join(here, "expected.json"), "utf8"));
const spec = expected.cohorts[cohort];
if (!spec) undetermined("missing_evidence", `expected.json 里没有 cohort '${cohort}'`);

// 引擎解析：显式 env → 样板自带 node_modules → 仓根 node_modules
// 显式 CQL_EXECUTION_DIR 一旦给了就必须是引擎，不静默回退（否则「指着空目录也能 pass」）
const require = createRequire(path.join(here, "check.mjs"));
const isEngine = (p) => fs.existsSync(path.join(p, "package.json"));
let engineDir;
if (process.env.CQL_EXECUTION_DIR) {
  if (!isEngine(process.env.CQL_EXECUTION_DIR)) undetermined("no_verifier", `CQL_EXECUTION_DIR 下没有 cql-execution: ${process.env.CQL_EXECUTION_DIR}`);
  engineDir = process.env.CQL_EXECUTION_DIR;
} else {
  engineDir = [
    path.join(here, "node_modules", "cql-execution"),
    path.join(here, "..", "..", "..", "node_modules", "cql-execution"),
  ].find(isEngine);
}
if (!engineDir) undetermined("no_verifier", "找不到 cql-execution，先 npm i cql-execution 或用 CQL_EXECUTION_DIR 指定");
const cql = require(engineDir);

const elm = JSON.parse(fs.readFileSync(path.join(here, "measure.elm.json"), "utf8"));
const patients = JSON.parse(fs.readFileSync(path.join(here, spec.file), "utf8"));

const lib = new cql.Library(elm);
const executor = new cql.Executor(lib);
const psource = new cql.PatientSource(patients.records);

const results = await executor.exec(psource);
const perPatient = results.patientResults ?? {};

const mismatched = [];
const unknown = [];
let matched = 0;
for (const [pid, want] of Object.entries(spec.expect)) {
  const got = perPatient[pid]?.[expected.measure];
  const norm = got === undefined || got === null ? null : Boolean(got);
  if (want === null) {
    // 基准本身就不给判词：只记录证据不全，不算匹配
    unknown.push(`${pid}(expect=null,got=${norm === null ? "null" : norm})`);
    if (norm !== null) mismatched.push(`${pid} expect=null got=${norm}`);
    continue;
  }
  if (norm === null) {
    unknown.push(`${pid}(expect=${want},got=null)`);
    continue;
  }
  if (norm === want) matched += 1;
  else mismatched.push(`${pid} expect=${want} got=${norm}`);
}

const total = Object.keys(spec.expect).length;
if (mismatched.length > 0) {
  console.log(`fail ${CONTRACT.metric} (cohort_mismatch: ${mismatched.join(" ; ")}; matched ${matched}/${total})`);
  process.exit(1);
}
if (unknown.length > 0) {
  console.log(`undetermined ${CONTRACT.metric} (evidence_incomplete: ${unknown.join(" ; ")}; matched ${matched}/${total})`);
  process.exit(1);
}

console.log(`pass ${CONTRACT.metric} (cohort_match: ${matched}/${total} 与手算基准一致, cohort=${cohort}, asOf=${expected.asOf})`);
console.log(`engine cql-execution@${JSON.parse(fs.readFileSync(path.join(engineDir, "package.json"), "utf8")).version}`);
process.exit(0);
