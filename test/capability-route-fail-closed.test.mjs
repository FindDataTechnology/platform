// show-per-post-capability-attribution 2.1: /:id/capabilities 按岗过滤必须
// fail-closed——过滤键一个都不命中时如实报错（404），两个键互相冲突时
// 报错（400），MUST NOT 静默回落成并集/空表（空表会让读者以为这个岗没有能力）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = readFileSync(resolve(ROOT, "server/routes/role-guidance.js"), "utf8");

test("capabilities route: 按岗过滤 fail-closed（无命中 404、键冲突 400）", () => {
  const idx = SOURCE.indexOf('router.get("/:id/capabilities"');
  assert.ok(idx > 0, "找不到 router.get(\"/:id/capabilities\")");
  const block = SOURCE.slice(idx, idx + 2000);

  // 分支不得是空壳（原实现 else if 分支只有注释、无代码）
  assert.ok(
    !/else if \(memberRef && agentId\)\s*\{\s*\/\/ Both provided/.test(block),
    "memberRef+agentId 冲突分支不能是空壳",
  );

  // 无命中 → 404 + 如实原因
  assert.ok(
    /matched\.length === 0[\s\S]{0,120}404/.test(block),
    "无命中时应 404 如实报错，不回落并集",
  );
  assert.ok(
    /该岗位不在本包编制内/.test(block),
    "无命中原因必须是「该岗位不在本包编制内」",
  );

  // 两键冲突 → 400
  assert.ok(
    /matched\.length > 1[\s\S]{0,120}400/.test(block),
    "memberRef 与 agentId 指向不同岗位时应 400 报错",
  );
});