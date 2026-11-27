#!/usr/bin/env node
// 模块依赖必须已跟踪（2026-11-28 事故的闸）。
//
// lib/fleet-ops-manager.js 已提交，它 import 的 lib/team-structure.js 从未提交；
// 镜像构建通过、推送成功，容器在冒烟测试 120s 后退出 ERR_MODULE_NOT_FOUND。
// 单测抓不住：ESM 解析在运行期；快照用 git archive，磁盘上有不算数、索引里才有。
//
// Run: node --test scripts/test-module-deps-tracked.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDeps, relativeSpecifiers, resolveSpecifier } from "./check-module-deps-tracked.mjs";

test("当前索引里没有「import 了未跟踪模块」的缺口", () => {
  const { missing } = checkDeps();
  assert.deepEqual(missing, [], `未跟踪的依赖：\n${missing.map((m) => `  ${m.from} → ${m.target}`).join("\n")}`);
});

test("红证明：import 一个不存在的模块必须被发现", () => {
  const { missing } = checkDeps({
    readFile: (rel) => (rel === "lib/__proof__.js" ? 'import { x } from "./definitely-not-here.js";\n' : ""),
    modules: ["lib/__proof__.js"],
  });
  assert.equal(missing.length, 1, "闸没有报出缺失——它没在读源码");
  assert.equal(missing[0].target, "lib/definitely-not-here.js");
});

test("绿证明：import 一个已跟踪的模块不得报缺失", () => {
  const { missing } = checkDeps({
    readFile: (rel) => (rel === "lib/__proof__.js" ? 'import { y } from "./injection-surface.js";\n' : ""),
    modules: ["lib/__proof__.js"],
  });
  assert.deepEqual(missing, [], "对已跟踪的模块报红——闸在误报，没人会留着它");
});

test("解析器：相对路径、省略扩展名、目录 index 都认", () => {
  assert.deepEqual(relativeSpecifiers('import a from "./x.js";\nexport { b } from "../y/z.js";\nimport "node:fs";'), ["./x.js", "../y/z.js"]);
  assert.equal(resolveSpecifier("lib/a/b.js", "../c.js"), "lib/c.js");
  assert.equal(resolveSpecifier("lib/a.js", "../../out.js"), null, "仓外路径不归这条管");
});
