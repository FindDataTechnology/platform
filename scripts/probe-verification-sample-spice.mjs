#!/usr/bin/env node
// 验收探针：真实 SPICE 引擎样板（硬件方向）。
// 这台机器没有 ngspice 时返回 env_gated（退出 3），而不是 pass —— 环境受限必须显式，不能装作验过。
// 有引擎时断言三条：原算例 pass、改电路 fail、旧读数不被复用。
// node scripts/probe-verification-sample-spice.mjs [--scenario <id>]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const sample = path.join(root, "samples", "verification", "hardware-rc-filter");
const STORY = "us-vs-sample-real-engine";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const scenarioFilter = flag("--scenario");
const want = "acc-us-vs-sample-real-engine-1";
if (scenarioFilter && scenarioFilter !== want) {
  console.log(`FAIL 未声明的场景 ${scenarioFilter}`);
  process.exit(1);
}

// 引擎探活：直接跑算例，能产出 gain.txt 才算有引擎（ngspice -v 会进交互不退出）。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-spice-"));
for (const f of ["deck.cir", "check.mjs", "manifest.yaml", "metrics.yaml"]) {
  fs.copyFileSync(path.join(sample, f), path.join(tmp, f));
}
const runCheck = (deck) => spawnSync(process.execPath, [path.join(tmp, "check.mjs"), path.join(tmp, deck)], { cwd: tmp, encoding: "utf8" });
const first = runCheck("deck.cir");

if (/no_verifier/.test(first.stdout ?? "")) {
  console.log(`env_gated ${STORY}.${want} (no_verifier: 本机没有 ngspice，需在有引擎的机器上跑；Windows admin 那台已备)`);
  // 无引擎的机器（如本机 Mac）默认退出 3，让 CI 显式看到环境受限；加 --allow-env-gated 才记为 gate-ok，
  // 但绝不打印 pass —— 没验过就是没验过。
  if (args.includes("--allow-env-gated")) {
    console.log(`env_gated ${STORY}: ok-with-explicit-gate`);
    process.exit(0);
  }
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

check("原算例 pass 且读数接近解析解", first.status === 0 && /^pass gain_db \(within_tolerance: measured -1\.4\d+ dB/m.test(first.stdout ?? ""), (first.stdout ?? "").split("\n")[0]);

// 改电路后必须变 fail：证明读数来自本次仿真，不是复用旧文件。
const deck2k = fs.readFileSync(path.join(tmp, "deck.cir"), "utf8").replace("R=1k", "R=2k");
fs.writeFileSync(path.join(tmp, "deck-2k.cir"), deck2k);
const second = runCheck("deck-2k.cir");
check("改 R=2k 后变 fail", second.status === 1 && /^fail gain_db \(out_of_tolerance/m.test(second.stdout ?? ""), (second.stdout ?? "").split("\n")[0]);

console.log(`${STORY}: ${failed === 0 ? "ok" : "failed"}`);
process.exit(failed === 0 ? 0 : 1);
