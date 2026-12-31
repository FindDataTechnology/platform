#!/usr/bin/env node
// Acceptance for facet-interaction-surface-status — 蓝图状态必须与 change 完成度一致。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = process.cwd();
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: "pipe" });

const bp = read("product-blueprints/interaction-surface.yaml");
const version = Number(/^version:\s*(\d+)/m.exec(bp)?.[1] ?? 0);
assert.ok(version >= 2, `蓝图版本仍为 ${version}，未回填`);
const stories = [...bp.matchAll(/^  - id: (\S+)[\s\S]*?^    status: (\S+)/gm)].map((m) => ({ id: m[1], status: m[2] }));
assert.equal(stories.length, 12, `故事数应为 12，实得 ${stories.length}`);
const drafts = stories.filter((s) => s.status === "draft");
const ready = stories.filter((s) => s.status === "ready");
assert.ok(ready.length >= 8, `仅 ${ready.length} 个故事 ready，与 6 个近乎完成的 change 不符`);
assert.ok(drafts.length <= 2, `仍有 ${drafts.length} 个 draft 未解释`);
assert.ok(bp.includes("subtree") || bp.includes("packages/ds"), "未如实登记未完成项");
console.log(`PASS 12 故事：ready ${ready.length} / draft ${drafts.length} / 其它 ${12 - ready.length - drafts.length}`);

run(process.execPath, ["scripts/check-product-blueprint.mjs", "--strict", "product-blueprints/interaction-surface.yaml"]);
console.log("PASS check-product-blueprint --strict");

// 负例自证：把第一个 ready 伪改成 draft，判据必须红
const detector = (text) => {
  const s = [...text.matchAll(/^  - id: (\S+)[\s\S]*?^    status: (\S+)/gm)].map((m) => m[2]);
  return s.filter((x) => x === "ready").length >= 8;
};
assert.ok(!detector(bp.replace(/status: ready/, "status: draft")), "负例未判红");
console.log("PASS 负例：伪改状态判红");

console.log("facet-interaction-surface-status: ALL PASS");
