#!/usr/bin/env node
// Acceptance for mobile-interaction-ci-green — 断言必须判真实行为，且负例可触发。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = process.cwd();
const FILES = [
  "scripts/test-pack-workbench-model.mjs",
  "scripts/test-contract-sections-shared.mjs",
  "scripts/test-gateway-assembly.mjs",
];

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: "pipe", ...opts });
}

function fails(cmd, args) {
  try { run(cmd, args); return false; } catch { return true; }
}

// 1. 三条陈旧断言逐条全绿，且断言仍存在（不是靠删测试变绿）
for (const f of FILES) {
  const src = readFileSync(path.join(ROOT, f), "utf8");
  assert.ok(src.includes("test("), `${f} 不含测试用例`);
  run(process.execPath, ["--test", f]);
  console.log(`PASS ${f}`);
}

// 2. biome error 数为 0
const biome = path.join(ROOT, "node_modules/.bin/biome");
assert.ok(existsSync(biome), "缺少本地 biome");
const out = run(biome, ["check", ".", "--diagnostic-level=error"]);
assert.ok(!out.includes("Found 1 error") && !/Found [1-9]\d* errors/.test(out), "biome 仍有 error");
console.log("PASS biome --diagnostic-level=error");

// 3. 负例自证：临时改动测试期望，必须判红（不改产品代码，跑完还原）
const modelTest = path.join(ROOT, "scripts/test-pack-workbench-model.mjs");
const original = readFileSync(modelTest, "utf8");
const tmp = mkdtempSync(path.join(tmpdir(), "mobile-ci-green-"));
try {
  const broken = original.replace(
    /assert\.deepEqual\(resolveSelection\(null, model\), \{[\s\S]*?\}\);/,
    'assert.deepEqual(resolveSelection(null, model), { kind: "pack", packId: "p2A", view: { boardId: "ops-overview" } });',
  );
  assert.notEqual(broken, original, "未找到 resolveSelection(null) 的断言，无法做负例自证");
  writeFileSync(modelTest, broken);
  assert.ok(fails(process.execPath, ["--test", "scripts/test-pack-workbench-model.mjs"]),
    "负例未判红：旧期望居然通过，说明 resolveSelection 行为没改或断言失效");
  console.log("PASS 负例：旧 resolveSelection 期望判红");
} finally {
  writeFileSync(modelTest, original);
  rmSync(tmp, { recursive: true, force: true });
}

console.log("mobile-interaction-ci-green: ALL PASS");
