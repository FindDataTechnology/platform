#!/usr/bin/env node
// 验收探针：us-vs-sample-second-domain（游戏逐 tick 回放样板）
// node scripts/probe-verification-sample-game.mjs [--story <id>] [--scenario <id>]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const TEMPLATE = "game-tick-replay";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const storyFilter = flag("--story");
const scenarioFilter = flag("--scenario");

const results = [];
const check = (scenario, label, ok, detail) => {
  results.push({ scenario, label, ok: Boolean(ok), detail });
};

const run = (name, fn) => {
  if (storyFilter && storyFilter !== "us-vs-sample-second-domain") return;
  if (scenarioFilter && scenarioFilter !== name) return;
  const scenario = name;
  try {
    fn(scenario);
  } catch (error) {
    check(scenario, "探针自身异常", false, String(error?.message ?? error));
  }
};

const tmpDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `vs-game-${tag}-`));

run("acc-us-vs-sample-second-domain-1", (s) => {
  const out = tmpDir("init");
  const r = spawnSync(process.execPath, [path.join(root, "scripts/ability-init.mjs"), "--template", TEMPLATE, "--out", out, "--self-check"], { encoding: "utf8" });
  check(s, "ability-init 起第二领域样板并自检 pass", r.status === 0 && /^pass first_divergence_tick/m.test(r.stdout), r.stdout.split("\n").slice(-2).join(" | ").trim());
  const files = fs.readdirSync(out).sort();
  check(s, "样板含 manifest/契约/两份回放/自检脚本", ["check.mjs", "manifest.yaml", "metrics.yaml", "README.md", "run-a.json", "run-b.json"].every((f) => files.includes(f)), files.join(","));
  const manifest = fs.readFileSync(path.join(out, "manifest.yaml"), "utf8");
  check(s, "换领域只换契约：manifest 指向游戏指标而非风扇指标", /first_divergence_tick/.test(manifest) && !/airflow|m3\/h/.test(manifest), manifest.split("\n").find((l) => l.includes("metric")) ?? "");
});

run("acc-us-vs-sample-second-domain-2", (s) => {
  const out = tmpDir("mutate");
  spawnSync(process.execPath, [path.join(root, "scripts/ability-init.mjs"), "--template", TEMPLATE, "--out", out], { encoding: "utf8" });

  const bPath = path.join(out, "run-b.json");
  const diverged = JSON.parse(fs.readFileSync(bPath, "utf8"));
  diverged.ticks[7].hash = "deadbeef07";
  const divergedPath = path.join(out, "run-b-diverged.json");
  fs.writeFileSync(divergedPath, JSON.stringify(diverged, null, 2));

  const failRun = spawnSync(process.execPath, [path.join(out, "check.mjs"), path.join(out, "run-a.json"), divergedPath], { encoding: "utf8" });
  check(
    s,
    "首个分歧 → fail 且报出分歧 tick 下标",
    failRun.status === 1 && /^fail first_divergence_tick \(diverged at tick 7/m.test(failRun.stdout),
    failRun.stdout.trim().split("\n")[0] ?? "",
  );

  const aPath = path.join(out, "run-a.json");
  const gapped = JSON.parse(fs.readFileSync(aPath, "utf8"));
  gapped.ticks[3].hash = "";
  const gappedPath = path.join(out, "run-a-gap.json");
  fs.writeFileSync(gappedPath, JSON.stringify(gapped, null, 2));
  const undetRun = spawnSync(process.execPath, [path.join(out, "check.mjs"), aPath, gappedPath], { encoding: "utf8" });
  check(
    s,
    "缺哈希 → undetermined 且绝不等于 pass",
    undetRun.status === 1 && /^undetermined run \(evidence_incomplete/m.test(undetRun.stdout) && !/^pass /m.test(undetRun.stdout),
    undetRun.stdout.trim(),
  );
});

let failed = 0;
for (const r of results) {
  if (r.ok) {
    console.log(`pass ${r.scenario}.${r.label}`);
  } else {
    failed += 1;
    console.log(`FAIL ${r.scenario}.${r.label}${r.detail ? ` → ${r.detail}` : ""}`);
  }
}
if (results.length === 0) {
  console.log("FAIL 没有匹配的场景");
  process.exit(1);
}
console.log(`us-vs-sample-second-domain: ${results.length - failed}/${results.length} checks`);
process.exit(failed === 0 ? 0 : 1);
