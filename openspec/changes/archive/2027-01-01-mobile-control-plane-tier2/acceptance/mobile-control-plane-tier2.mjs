#!/usr/bin/env node
// Acceptance for mobile-control-plane-tier2 — 真路由 + 真分类 + 真内核调用 + 负例自证。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = process.cwd();
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: "pipe" });

const ROUTES = ["/legal/terms", "/legal/privacy", "/abilities/:abilityId"];

function auditPage(p, src) {
  const problems = [];
  if (!/data-page-state|pageState|notice|error/.test(src)) problems.push(`${p} 未区分三态`);
  if (p.includes("legal")) {
    if (!/terms|privacy/i.test(src)) problems.push(`${p} 未写条款正文`);
    if (/row\.updatedAt/.test(src)) problems.push(`${p} 上屏原始时间戳`);
  }
  if (p.includes("ability-detail")) {
    if (!/fetchAbilities/.test(src)) problems.push(`${p} 未走内核 fetchAbilities`);
    if (!/isControlPlaneUnavailable/.test(src) || !/isControlPlaneAbsent/.test(src)) {
      problems.push(`${p} 未区分 503 与 404`);
    }
    // 未知 id 必须显示「未找到」而不是假数据
    if (!/未找到该能力|notFound|not_found/.test(src)) problems.push(`${p} 未知 abilityId 没有诚实失败态`);
  }
  return problems;
}

const classification = JSON.parse(read("scripts/mobile-parity-classification.json"));
for (const route of ROUTES) {
  const e = classification.entries.find((x) => x.web === route);
  assert.ok(e, `分类表缺 ${route}`);
  for (const side of ["miniapp", "app"]) {
    assert.equal(e[side]?.status, "已有", `${route} ${side} 仍是 ${e[side]?.status}`);
    assert.ok(e[side]?.ref, `${route} ${side} 缺 ref`);
  }
}
console.log("PASS /legal/terms、/legal/privacy、/abilities/:abilityId 四端分类=已有");

const PAGES = [
  "miniapp/src/pages/legal/terms/index.tsx",
  "miniapp/src/pages/legal/privacy/index.tsx",
  "miniapp/src/pages/ability-detail/index.tsx",
  "app/src/app/ability-detail.tsx",
];
const sources = {};
for (const p of PAGES) {
  assert.ok(existsSync(path.join(ROOT, p)), `缺页面 ${p}`);
  sources[p] = read(p);
}
const problems = PAGES.flatMap((p) => auditPage(p, sources[p]));
assert.deepEqual(problems, [], problems.join("；"));
console.log("PASS 四页存在、三态与内核调用齐全");

const cfg = read("miniapp/src/app.config.ts");
assert.ok(cfg.includes("pages/legal/terms/index"), "小程序未注册协议页");
assert.ok(cfg.includes("pages/legal/privacy/index"), "小程序未注册隐私页");
assert.ok(cfg.includes("pages/ability-detail/index"), "小程序未注册能力详情页");
const control = read("miniapp/src/pages/control/index.tsx");
assert.ok(control.includes("/pages/legal/terms/index"), "小程序控制面未指向条款页（注册≠可达）");
assert.ok(control.includes("/pages/legal/privacy/index"), "小程序控制面未指向隐私页");
assert.ok(control.includes("/pages/ability-detail/index"), "小程序控制面未指向能力详情页");
const resources = read("app/src/app/(tabs)/resources.tsx");
assert.ok(resources.includes('"/ability-detail"'), "原生资源页未直达能力详情页");
const back = read("packages/core/src/lib/mobile-back.ts");
assert.ok(back.includes('"pages/ability-detail/index": "pages/control/index"'), "小程序 ability-detail 返回父级未登记");
assert.ok(back.includes('"ability-detail": "control"'), "原生 ability-detail 返回父级未登记");
console.log("PASS 两端注册、真实入站导航与返回父级齐全");

// 负例自证：三类回归各判红一次
const detail = sources["miniapp/src/pages/ability-detail/index.tsx"];
assert.ok(
  auditPage("miniapp/src/pages/ability-detail/index.tsx", detail.replace(/isControlPlaneUnavailable/g, "Boolean")).length > 0,
  "负例未判红：丢失 503 语义仍通过",
);
assert.ok(
  auditPage("miniapp/src/pages/ability-detail/index.tsx", detail.replace(/未找到该能力/, "暂无数据")).length > 0,
  "负例未判红：未知 id 没有诚实失败态仍通过",
);
const terms = sources["miniapp/src/pages/legal/terms/index.tsx"];
assert.ok(
  auditPage("miniapp/src/pages/legal/terms/index.tsx", terms.replace(/data-page-state/g, "data-x")).length > 0,
  "负例未判红：丢三态契约仍通过",
);
console.log("PASS 负例：503 语义 / 未知 id 失败态 / 三态契约均判红");

run(process.execPath, ["scripts/mobile-parity-gate.mjs", "--out", "evidence/mobile-audit/out"]);
const report = read("evidence/mobile-audit/out/parity-report.md");
assert.ok(report.includes("结论：**PASS**") && report.includes("未分类 0 项"), "三端对账门未 PASS");
console.log("PASS 三端对账门");

const tests = run(process.execPath, ["--test", "test/mobile-*.test.mjs"]);
assert.ok(!/# fail [1-9]/.test(tests), tests.slice(-2000));
console.log("PASS test/mobile-*.test.mjs");

console.log("mobile-control-plane-tier2: ALL PASS");
