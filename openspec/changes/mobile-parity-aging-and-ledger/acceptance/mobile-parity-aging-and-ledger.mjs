#!/usr/bin/env node
// Acceptance for mobile-parity-aging-and-ledger — 真实分类表 + 老化负例双求值。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = process.cwd();
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: "pipe" });

const classification = JSON.parse(read("scripts/mobile-parity-classification.json"));
assert.equal(classification.schema, "mobile-parity-classification/1");
const planned = classification.entries.flatMap((e) => [e.miniapp, e.app]).filter((s) => s?.status === "计划中");
assert.ok(planned.length > 0, "分类表里没有计划中条目");
for (const s of planned) {
  assert.match(String(s.since ?? ""), /^\d{4}-\d{2}-\d{2}$/, `计划中条目缺合法 since：${JSON.stringify(s)}`);
}
console.log(`PASS 计划中 ${planned.length} 条均有 since`);

// 真实分类表跑门：pass 且当前无老化候选
run(process.execPath, ["scripts/mobile-parity-gate.mjs", "--out", "evidence/mobile-audit/out"]);
const candidates = JSON.parse(read("evidence/mobile-audit/out/parity-candidates.json"));
assert.equal(candidates.count ?? candidates.candidates?.length, 0, "真实分类表不应产候选");
console.log("PASS 真实分类表 verdict=pass / 候选 0");

// 负例自证：老化夹具产候选、缺 since 产 problem
const agingTest = "scripts/test-mobile-parity-aging.mjs";
assert.ok(existsSync(path.join(ROOT, agingTest)), `缺少 ${agingTest}`);
const out = run(process.execPath, ["--test", agingTest]);
assert.match(out, /# pass \d+/);
assert.ok(!/# fail [1-9]/.test(out), out);
console.log("PASS 老化夹具单测");

// 蓝图记账
const bp = read("product-blueprints/mobile-clients.yaml");
const version = Number(/^version:\s*(\d+)/m.exec(bp)?.[1] ?? 0);
assert.ok(version >= 20, `蓝图版本仍为 ${version}，未登记 r25–r27`);
assert.ok(bp.includes("fb86327d63"), "蓝图 history 未钉 sourceCommit fb86327d63");
assert.ok(/r25/.test(bp) && /r27/.test(bp), "蓝图 history 缺 r25 或 r27");
assert.ok(bp.includes("docs/verification/mobile-r27-rollout"), "蓝图未引用随仓的 r27 证据路径");
console.log("PASS 蓝图 version/history/A3");

// 随仓证据
for (const commit of ["ff04373", "38eb4f8"]) {
  assert.ok(existsSync(path.join(ROOT, `docs/verification/mobile-r27-rollout/prod-${commit}.md`)), `缺 prod-${commit}.md`);
  assert.ok(existsSync(path.join(ROOT, `docs/verification/mobile-r27-rollout/prod-${commit}.json`)), `缺 prod-${commit}.json`);
}
console.log("PASS 两批 r27 md+json 随仓");

console.log("mobile-parity-aging-and-ledger: ALL PASS");
