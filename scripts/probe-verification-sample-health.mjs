#!/usr/bin/env node
// 验收探针：健康方向（CQL 官方参考引擎 cql-execution）。
// 这台机器没有 cql-execution 时返回 env_gated（退出 3），而不是 pass —— 环境受限必须显式。
// 有引擎时断言四条：干净队列 pass、错队列 fail、缺出生日期 undetermined、引擎指空也不回退。
// node scripts/probe-verification-sample-health.mjs [--scenario <id>] [--require-engine] [--allow-env-gated]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const sample = path.join(root, "samples", "verification", "health-screening-age");
const STORY = "us-vs-sample-domain-health";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const has = (name) => args.includes(name);
const scenarioFilter = flag("--scenario");
const ACC1 = "acc-us-vs-sample-domain-health-1";
const ACC2 = "acc-us-vs-sample-domain-health-2";
const want = scenarioFilter ?? ACC1;
if (![ACC1, ACC2].includes(want)) {
  console.log(`FAIL 未声明的场景 ${scenarioFilter}`);
  process.exit(1);
}

const isEngine = (p) => p && fs.existsSync(path.join(p, "package.json"));
const engineDir = [
  process.env.CQL_EXECUTION_DIR,
  path.join(sample, "node_modules", "cql-execution"),
  path.join(root, "node_modules", "cql-execution"),
].find(isEngine);

if (!engineDir) {
  const detail = "no_verifier: 本机没有 cql-execution，先 npm i cql-execution（Windows 上 registry.npmmirror.com 可用）";
  console.log(`env_gated ${STORY}.${want} (${detail})`);
  if (has("--allow-env-gated")) {
    console.log(`env_gated ${STORY}: ok-with-explicit-gate`);
    process.exit(0);
  }
  process.exit(3);
}

// 场景 2：零配置起样板（换 cohort 不改 check.mjs，manifest 指向本领域指标）
if (want === ACC2) {
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cql-init-"));
  const out = path.join(tmp2, "health-ability");
  const init = spawnSync(process.execPath, [path.join(root, "scripts", "ability-init.mjs"), "--template", "health-screening-age", "--out", out], {
    cwd: root,
    encoding: "utf8",
  });
  let failed2 = 0;
  const check2 = (label, ok, detail) => {
    if (ok) console.log(`pass ${STORY}.${want}.${label}`);
    else {
      failed2 += 1;
      console.log(`FAIL ${STORY}.${want}.${label}${detail ? ` -> ${detail}` : ""}`);
    }
  };
  check2("ability-init 起出样板", init.status === 0 && fs.existsSync(path.join(out, "check.mjs")), (init.stdout ?? init.stderr ?? "").split("\n")[0]);
  const manifest = fs.existsSync(path.join(out, "manifest.yaml")) ? fs.readFileSync(path.join(out, "manifest.yaml"), "utf8") : "";
  check2("manifest 指向本领域指标 cohort_match", /metric:\s*cohort_match/.test(manifest), manifest.slice(0, 80));
  const run = spawnSync(process.execPath, [path.join(out, "check.mjs"), "missing-dob"], {
    cwd: out,
    encoding: "utf8",
    env: { ...process.env, CQL_EXECUTION_DIR: engineDir },
  });
  check2(
    "起的样板换个队列就能跑（缺证据 → undetermined）",
    run.status === 1 && /^undetermined cohort_match \(evidence_incomplete/.test(run.stdout ?? ""),
    (run.stdout ?? "").split("\n")[0],
  );
  console.log(`${STORY}: ${failed2 === 0 ? "ok" : "failed"}`);
  process.exit(failed2 === 0 ? 0 : 1);
}

const files = ["check.mjs", "measure.elm.json", "expected.json", "cohort-clean.json", "cohort-missing-dob.json", "cohort-shifted.json", "manifest.yaml", "metrics.yaml"];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cql-"));
for (const f of files) fs.copyFileSync(path.join(sample, f), path.join(tmp, f));

const runCheck = (cohort, env = {}) =>
  spawnSync(process.execPath, [path.join(tmp, "check.mjs"), cohort], {
    cwd: tmp,
    encoding: "utf8",
    env: { ...process.env, CQL_EXECUTION_DIR: engineDir, ...env },
  });

let failed = 0;
const check = (label, ok, detail) => {
  if (ok) {
    console.log(`pass ${STORY}.${want}.${label}`);
  } else {
    failed += 1;
    console.log(`FAIL ${STORY}.${want}.${label}${detail ? ` -> ${detail}` : ""}`);
  }
};

// 1) 干净队列：3/3 与手算基准一致
const clean = runCheck("clean");
check("干净队列 pass 3/3", clean.status === 0 && /^pass cohort_match \(cohort_match: 3\/3/.test(clean.stdout ?? ""), (clean.stdout ?? "").split("\n")[0]);

// 2) 错队列（把 p2 生日改到区间内）：必须 fail，而不是「跑了就算过」
const shifted = runCheck("shifted");
check(
  "错队列 fail（cohort_mismatch 指到 p2）",
  shifted.status === 1 && /^fail cohort_match \(cohort_mismatch: p2/.test(shifted.stdout ?? ""),
  (shifted.stdout ?? "").split("\n")[0],
);

// 3) 缺出生日期：必须 undetermined，不能折算成 false
const missing = runCheck("missing-dob");
check(
  "缺出生日期 undetermined（evidence_incomplete 指到 p4）",
  missing.status === 1 && /^undetermined cohort_match \(evidence_incomplete: p4/.test(missing.stdout ?? ""),
  (missing.stdout ?? "").split("\n")[0],
);

// 4) 引擎指到空目录：不许静默回退到别的引擎
const noEngine = runCheck("clean", { CQL_EXECUTION_DIR: path.join(tmp, "no-such-engine") });
check(
  "引擎指空目录时不回退、不产出 pass（no_verifier）",
  noEngine.status === 1 && /^undetermined cohort_match \(no_verifier/.test(noEngine.stdout ?? ""),
  (noEngine.stdout ?? "").split("\n")[0],
);

console.log(`${STORY}: ${failed === 0 ? "ok" : "failed"}`);
process.exit(failed === 0 ? 0 : 1);
