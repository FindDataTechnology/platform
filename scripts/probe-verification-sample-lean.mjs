#!/usr/bin/env node
// 验收探针：真实 Lean 4 内核样板（科研方向）。
// 这台机器没有 lean 时返回 env_gated（退出 3），而不是 pass —— 环境受限必须显式。
// 有引擎时断言四条：clean 证明 pass、sorry 蒙过的假命题 fail、老实证假命题 fail、无引擎不给 pass。
// node scripts/probe-verification-sample-lean.mjs [--scenario <id>] [--require-engine] [--allow-env-gated]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const sample = path.join(root, "samples", "verification", "research-lean-proof");
const STORY = "us-vs-sample-real-engine";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const has = (name) => args.includes(name);
const scenarioFilter = flag("--scenario");
const want = "acc-us-vs-sample-real-engine-2";
if (scenarioFilter && scenarioFilter !== want) {
  console.log(`FAIL 未声明的场景 ${scenarioFilter}`);
  process.exit(1);
}

// 引擎探活：跑一次真实证明，拿到 pass 才算有引擎（Lean 没有可靠的轻量 --version 探活语义，且样板要求的是「能验」）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-lean-"));
for (const f of ["proof.lean", "proof-sorry.lean", "proof-wrong.lean", "check.mjs", "manifest.yaml", "metrics.yaml"]) {
  fs.copyFileSync(path.join(sample, f), path.join(tmp, f));
}
const runCheck = (file, opts = {}) =>
  spawnSync(process.execPath, [path.join(tmp, "check.mjs"), file], { cwd: tmp, encoding: "utf8", env: { ...process.env, ...opts.env } });

const first = runCheck("proof.lean");
const firstOut = first.stdout ?? "";

if (/no_verifier/.test(firstOut)) {
  const detail = `no_verifier: 本机没有 Lean 4，需在有引擎的机器上跑（Windows admin 那台已装 4.37.1，LEAN_BIN 指到 lean.exe）`;
  if (has("--allow-env-gated")) {
    console.log(`env_gated ${STORY}.${want} (${detail})`);
    console.log(`env_gated ${STORY}: ok-with-explicit-gate`);
    process.exit(0);
  }
  console.log(`env_gated ${STORY}.${want} (${detail})`);
  process.exit(3);
}

let failed = 0;
const check = (label, ok, detail) => {
  if (ok) {
    console.log(`pass ${STORY}.${want}.${label}`);
  } else {
    failed += 1;
    console.log(`FAIL ${STORY}.${want}.${label}${detail ? ` -> ${detail}` : ""}`);
  }
};

// 1) 干净证明：内核接受 + 三条闭包全部落在白名单
check(
  "clean 证明 pass 且闭包 3/3 干净",
  first.status === 0 && /^pass axiom_free_theorems \(axiom_closure_clean: 3\/3/.test(firstOut),
  firstOut.split("\n")[0],
);

// 2) sorry 蒙过的假命题必须 fail —— 这是「编过 ≠ 证完」的核心反例
const sorryRun = runCheck("proof-sorry.lean");
check(
  "sorry 蒙过的假命题 fail（sorry_used）",
  sorryRun.status === 1 && /^fail axiom_free_theorems \(sorry_used: .*sorryAx/.test(sorryRun.stdout ?? ""),
  (sorryRun.stdout ?? "").split("\n")[0],
);

// 3) 老实证假命题必须 fail（内核拒绝）
const wrongRun = runCheck("proof-wrong.lean");
check(
  "老实证假命题被内核拒绝 fail（kernel_rejected）",
  wrongRun.status === 1 && /^fail axiom_free_theorems \(kernel_rejected/.test(wrongRun.stdout ?? ""),
  (wrongRun.stdout ?? "").split("\n")[0],
);

// 4) 无引擎不给 pass：把 LEAN_BIN 指到不存在的路径，必须 undetermined
const noEngine = runCheck("proof.lean", { env: { LEAN_BIN: path.join(tmp, "definitely-not-here", process.platform === "win32" ? "lean.exe" : "lean") } });
check(
  "引擎不可用时不产出 pass（undetermined no_verifier）",
  noEngine.status === 1 && /^undetermined axiom_free_theorems \(no_verifier/.test(noEngine.stdout ?? ""),
  (noEngine.stdout ?? "").split("\n")[0],
);

console.log(`${STORY}: ${failed === 0 ? "ok" : "failed"}`);
process.exit(failed === 0 ? 0 : 1);
