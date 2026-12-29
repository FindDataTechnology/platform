#!/usr/bin/env node
// 验收探针：us-vs-sample-fan（含越界、缺证据两个反例：判据必须有区分力，不能自证）
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STORY = "us-vs-sample-fan";
const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const onlyStory = flag("--story");
const onlyScenario = flag("--scenario");

const failures = [];
const results = [];
function check(scenario, name, ok, detail) {
  if (!ok) failures.push(`${scenario}: ${name}${detail ? ` — ${detail}` : ""}`);
}
function run(scenario, body) {
  if (onlyScenario && onlyScenario !== scenario) return;
  body();
  results.push(scenario);
}

function nodeRun(script, nodeArgs, cwd) {
  return spawnSync(process.execPath, [script, ...nodeArgs], { cwd, encoding: "utf8" });
}

const REQUIRED = ["manifest.yaml", "metrics.yaml", "sample.csv", "check.mjs", "README.md"];

run("acc-us-vs-sample-fan-1", () => {
  const s = "acc-us-vs-sample-fan-1";
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-sample-"));
  const init = nodeRun(path.join(repoRoot, "scripts/ability-init.mjs"), ["--template", "fan-axial", "--out", tmp, "--self-check"], repoRoot);
  check(s, "ability-init --self-check 退出 0", init.status === 0, `status=${init.status} ${init.stderr}`.trim());
  check(s, "自检输出含 pass", /(^|\n)pass/.test(init.stdout ?? ""), (init.stdout ?? "").slice(0, 120));
  for (const f of REQUIRED) check(s, `生成 ${f}`, fs.existsSync(path.join(tmp, f)));

  const manifest = fs.readFileSync(path.join(tmp, "manifest.yaml"), "utf8");
  for (const slot of ["requires:", "grades:", "contract:", "ontology_ext:", "paradigm:", "provider_prefs:"]) {
    check(s, `manifest 含槽 ${slot}`, manifest.includes(slot), slot);
  }
  check(s, "manifest 不含实现字段", !/\bimplementation:/.test(manifest), "出现 implementation");

  const self = nodeRun(path.join(tmp, "check.mjs"), [], tmp);
  check(s, "check.mjs 退出 0", self.status === 0, `status=${self.status} ${self.stdout}`);
  check(s, "check.mjs 输出 pass", /(^|\n)pass/.test(self.stdout ?? ""), self.stdout);
  fs.rmSync(tmp, { recursive: true, force: true });
});

run("acc-us-vs-sample-fan-2", () => {
  const s = "acc-us-vs-sample-fan-2";
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-sample-neg-"));
  const init = nodeRun(path.join(repoRoot, "scripts/ability-init.mjs"), ["--template", "fan-axial", "--out", tmp], repoRoot);
  check(s, "样板生成成功", init.status === 0, `status=${init.status}`);

  const csvPath = path.join(tmp, "sample.csv");
  const original = fs.readFileSync(csvPath, "utf8");
  const header = original.split(/\r?\n/)[0];

  fs.writeFileSync(csvPath, `${header}\nairflow,m3/h,200.0,0.5,120,0.05\n`);
  const out = nodeRun(path.join(tmp, "check.mjs"), [], tmp);
  check(s, "越界 → 非零退出", out.status !== 0, `status=${out.status}`);
  check(s, "越界 → 输出 fail", /(^|\n)fail/.test(out.stdout ?? ""), out.stdout);
  check(s, "越界 → 不是 pass", !/(^|\n)pass 共/.test(out.stdout ?? ""), out.stdout);

  fs.writeFileSync(csvPath, `${header}\nairflow,m3/h,,0.5,120,0.05\n`);
  const missing = nodeRun(path.join(tmp, "check.mjs"), [], tmp);
  check(s, "缺证据 → 非零退出", missing.status !== 0, `status=${missing.status}`);
  check(s, "缺证据 → 输出 undetermined", /undetermined/.test(missing.stdout ?? ""), missing.stdout);

  fs.writeFileSync(csvPath, original);
  const restored = nodeRun(path.join(tmp, "check.mjs"), [], tmp);
  check(s, "改回区间内 → 退出 0", restored.status === 0, `status=${restored.status}`);
  check(s, "改回区间内 → 输出 pass", /(^|\n)pass 共/.test(restored.stdout ?? ""), restored.stdout);
  fs.rmSync(tmp, { recursive: true, force: true });
});

if (onlyStory && onlyStory !== STORY) {
  console.error(`fail ${onlyStory}: 未知 story`);
  process.exit(1);
}
if (failures.length) {
  for (const f of failures) console.error(`fail ${STORY}: ${f}`);
  process.exit(1);
}
if (!results.length) {
  console.error(`fail ${STORY}: 没有匹配的场景`);
  process.exit(1);
}
for (const s of results) console.log(`pass ${STORY}.${s}`);
