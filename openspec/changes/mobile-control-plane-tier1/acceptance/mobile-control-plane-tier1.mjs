#!/usr/bin/env node
// Acceptance for mobile-control-plane-tier1 — 真路由 + 真分类 + 真内核调用。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = process.cwd();
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: "pipe" });

const classification = JSON.parse(read("scripts/mobile-parity-classification.json"));
for (const route of ["/tide", "/abilities/board"]) {
  const e = classification.entries.find((x) => x.web === route);
  assert.ok(e, `分类表缺 ${route}`);
  for (const side of ["miniapp", "app"]) {
    assert.equal(e[side]?.status, "已有", `${route} ${side} 仍是 ${e[side]?.status}`);
    assert.ok(e[side]?.ref, `${route} ${side} 缺 ref`);
  }
}
console.log("PASS /tide 与 /abilities/board 四端分类=已有");

const PAGES = [
  "miniapp/src/pages/tide/index.tsx",
  "miniapp/src/pages/abilities-board/index.tsx",
  "app/src/app/tide.tsx",
  "app/src/app/abilities-board.tsx",
];
for (const p of PAGES) {
  assert.ok(existsSync(path.join(ROOT, p)), `缺页面 ${p}`);
  const src = read(p);
  assert.ok(/data-page-state|pageState|ready|loading|error/.test(src), `${p} 未接三态契约`);
  assert.ok(!/row\.updatedAt|row\.status|row\.gateVerdict/.test(src), `${p} 直接上屏原始字段`);
}
const mp = read("miniapp/src/app.config.ts");
assert.ok(mp.includes("pages/tide/index") && mp.includes("pages/abilities-board/index"), "小程序 app.config.ts 未注册两页");
const appTide = read("app/src/app/tide.tsx");
const appBoard = read("app/src/app/abilities-board.tsx");
assert.ok(/tide-board|normalizeTideBoard|mobile-control-plane/.test(appTide + appBoard), "原生页未接内核归一化");
console.log("PASS 四页存在、接线、三态与内核归一化");

run(process.execPath, ["scripts/mobile-parity-gate.mjs", "--out", "evidence/mobile-audit/out"]);
const report = read("evidence/mobile-audit/out/parity-report.md");
assert.ok(report.includes("结论：**PASS**") && report.includes("未分类 0 项"), "三端对账门未 PASS");
console.log("PASS 三端对账门");

const tests = run(process.execPath, ["--test", "test/mobile-*.test.mjs"]);
assert.ok(!/# fail [1-9]/.test(tests), tests.slice(-2000));
console.log("PASS test/mobile-*.test.mjs");

console.log("mobile-control-plane-tier1: ALL PASS");
