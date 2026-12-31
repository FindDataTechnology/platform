#!/usr/bin/env node
// Acceptance for mobile-control-plane-tier1 — 真路由 + 真分类 + 真内核调用。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = process.cwd();
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: "pipe" });

// ── 判据本体：单独成函数，负例直接跑在改写后的源码上 ────────────────────────
/**
 * 一页「接线合格」= 走内核归一化 + 原始时间戳不上屏 + 词条经内核映射。
 * 不检查 `row.status` 这类原始值是否出现：不认识的词原样显示是诚实行为
 * （把它藏起来才是撒谎），要禁的是「把原始 ISO 时间直接摆上屏」。
 */
function auditPage(p, src) {
  const problems = [];
  if (!/normalizeTideBoard(Page)?|fetchAbilities|mobile-control-plane/.test(src)) {
    problems.push(`${p} 未接内核归一化`);
  }
  if (/row\.updatedAt\b/.test(src)) problems.push(`${p} 把原始 updatedAt 上屏（应走内核的 updatedLabel）`);
  if (/data-page-state|pageState/.test(src) === false && !/notice|error/.test(src)) {
    problems.push(`${p} 未区分加载/错误/空态`);
  }
  if (p.includes("pages/tide") || p.endsWith("app/tide.tsx")) {
    if (!/tideBoardStatusKey/.test(src)) problems.push(`${p} 未用内核的状态词条映射`);
    if (!/tideBoardVerdictKey/.test(src)) problems.push(`${p} 未用内核的闸门词条映射`);
  }
  if (p.includes("abilities-board")) {
    if (!/isControlPlaneUnavailable/.test(src) || !/isControlPlaneAbsent/.test(src)) {
      problems.push(`${p} 未区分 503（能力库没起来）与 404（没有这个面）`);
    }
  }
  return problems;
}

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
const sources = {};
for (const p of PAGES) {
  assert.ok(existsSync(path.join(ROOT, p)), `缺页面 ${p}`);
  sources[p] = read(p);
}
const problems = PAGES.flatMap((p) => auditPage(p, sources[p]));
assert.deepEqual(problems, [], problems.join("；"));
console.log("PASS 四页存在、走内核归一化、原始时间戳不上屏、三态与错误分类齐全");

const mp = read("miniapp/src/app.config.ts");
assert.ok(mp.includes("pages/tide/index") && mp.includes("pages/abilities-board/index"), "小程序 app.config.ts 未注册两页");
// 注册 ≠ 可达：小程序的两页必须有真实入站导航（只注册不接入口 = 发了却到不了）
const control = read("miniapp/src/pages/control/index.tsx");
assert.ok(control.includes("/pages/tide/index"), "控制面未给 pages/tide/index 任何入站导航（注册了却到不了）");
assert.ok(control.includes("/pages/abilities-board/index"), "控制面未给 pages/abilities-board/index 任何入站导航");
const resources = read("app/src/app/(tabs)/resources.tsx");
assert.ok(resources.includes('"/tide"') && resources.includes('"/abilities-board"'), "原生资源页未给两页入站导航");
console.log("PASS 两页在两端都有真实入站导航");

// 负例自证：三类回归各判红一次
const tide = sources["miniapp/src/pages/tide/index.tsx"];
assert.ok(
  auditPage("pages/tide", tide.replace("row.updatedLabel,", "row.updatedAt,")).length > 0,
  "负例未判红：把 updatedAt 直接上屏仍通过",
);
assert.ok(
  auditPage("pages/tide", tide.replace(/tideBoardStatusKey/g, "String")).length > 0,
  "负例未判红：绕开状态词条映射仍通过",
);
const board = sources["miniapp/src/pages/abilities-board/index.tsx"];
assert.ok(
  auditPage("pages/abilities-board", board.replace(/isControlPlaneUnavailable/g, "Boolean")).length > 0,
  "负例未判红：把 503 当成普通错误仍通过",
);
console.log("PASS 负例：原始时间戳 / 绕开词条映射 / 丢失 503 语义均判红");

run(process.execPath, ["scripts/mobile-parity-gate.mjs", "--out", "evidence/mobile-audit/out"]);
const report = read("evidence/mobile-audit/out/parity-report.md");
assert.ok(report.includes("结论：**PASS**") && report.includes("未分类 0 项"), "三端对账门未 PASS");
console.log("PASS 三端对账门");

const tests = run(process.execPath, ["--test", "test/mobile-*.test.mjs"]);
assert.ok(!/# fail [1-9]/.test(tests), tests.slice(-2000));
console.log("PASS test/mobile-*.test.mjs");

console.log("mobile-control-plane-tier1: ALL PASS");
