#!/usr/bin/env node
// Acceptance for ci-frontend-evidence-chain — 校验工作流与索引的真实声明 + 负例自证。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = process.cwd();
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");

const gates = read(".github/workflows/mobile-gates.yml");
const e2e = read(".github/workflows/app-e2e.yml");
const index = read("e2e/mobile-evidence-index.mjs");

// 1. CI 证据链必须声明浅色与深色两跑 + api-backed 视口门 + artifact
assert.ok(/--scheme\s+light/.test(gates) || /scheme:\s*\[?.*light/.test(gates), "缺浅色视口跑");
assert.ok(/--scheme\s+dark/.test(gates) || /scheme:\s*\[?.*dark/.test(gates) || /深色/.test(gates), "缺深色视口跑");
assert.ok(/mobile-viewport-gate\.mjs/.test(gates), "mobile-gates 未接视口门");
assert.ok(/upload-artifact@v4/.test(gates), "视口证据未上传 artifact");
assert.ok(/serve-spa-static\.mjs/.test(gates) && /--api\b/.test(gates), "缺 api-backed 代理入口");
assert.ok(/node server\.js/.test(gates) && /\/api\/health/.test(gates), "缺真后端启动/健康判据");
assert.ok(/evidence\/mobile-audit\/ci-/.test(gates), "证据目录未按 ci-<sha> 归档");
assert.ok(/ci-lane\.json/.test(gates), "缺浅色+深色聚合判词");
assert.ok(
  /Number\(lightRc\)\s*===\s*0\s*&&\s*Number\(darkRc\)\s*===\s*0\s*\?\s*"pass"\s*:\s*"fail"/.test(gates),
  "深浅任一跑红未聚合为 fail",
);
const pathsDeclaration = /PATHS="([^"]+)"/.exec(gates);
assert.ok(pathsDeclaration, "缺 11 条手机路径声明");
const routes = pathsDeclaration[1].split(",").map((s) => s.trim()).filter(Boolean);
assert.equal(routes.length, 11, `路径数应为 11，实际 ${routes.length}`);
assert.ok(gates.includes('--paths "$PATHS"'), "视口门未复用同一份 11 路径");
assert.ok(/viewport-audit-light/.test(gates) && /viewport-audit-dark/.test(gates), "缺深浅两跑独立输出文件");
console.log("PASS mobile-gates 深浅双跑 + api-backed + artifact");

// 2. Maestro 证据索引含截图/录屏与 sourceCommit / scheme / language + 上架材料索引
assert.ok(/sourceCommit/.test(index), "证据索引缺 sourceCommit");
assert.ok(/screenshot|png/i.test(index), "证据索引缺截图字段");
assert.ok(/video|mp4/i.test(index), "证据索引缺录屏字段");
assert.ok(/scheme/.test(index), "证据索引缺 scheme 标记");
assert.ok(/language/.test(index), "证据索引缺 language 标记");
assert.ok(/store-listing\.json/.test(index) && /store-listing\.md/.test(index), "证据索引缺上架材料索引产物");
assert.ok(/mobile-store-listing-index\/1/.test(index), "缺上架材料索引 schema 声明");
assert.ok(/android-e2e-evidence/.test(e2e) && /ios-e2e-evidence/.test(e2e), "app-e2e 缺双端证据 artifact");
assert.ok(/SOURCE_COMMIT/.test(e2e), "app-e2e 未显式传 SOURCE_COMMIT");
console.log("PASS app-e2e 双端 artifact + 索引字段 + 上架材料索引");

// 3. 负例自证：把深色跑从工作流文本中去掉后，判据必须红
const darkDetector = (text) => /--scheme\s+dark/.test(text) || /深色/.test(text);
assert.ok(darkDetector(gates), "当前工作流深色判红不成立");
assert.ok(!darkDetector(gates.replace(/--scheme\s+dark/g, "").replace(/深色/g, "")), "负例未判红");
console.log("PASS 负例：缺深色跑判红");

// 4. 负例自证：把截图索引字段从索引脚本里去掉后，判据必须红
const screenshotIndexDetector = (text) =>
  /sourceCommit/.test(text) && /screenshot|png/i.test(text) && /video|mp4/i.test(text);
assert.ok(screenshotIndexDetector(index), "当前索引截图判红不成立");
assert.ok(
  !screenshotIndexDetector(index.replace(/screenshot|\.png/gi, "")),
  "负例未判红：缺截图索引",
);
assert.ok(
  !screenshotIndexDetector(index.replace(/sourceCommit/g, "")),
  "负例未判红：缺 sourceCommit",
);
console.log("PASS 负例：缺截图索引 / sourceCommit 判红");

// 5. 纯函数单测（node --test）：索引标记推断、上架材料索引、CLI 夹具
const testFile = path.join(ROOT, "openspec/changes/ci-frontend-evidence-chain/acceptance/mobile-evidence-index.test.mjs");
assert.ok(existsSync(testFile), `缺纯函数测试：${testFile}`);
const unit = spawnSync(process.execPath, ["--test", testFile], { cwd: ROOT, encoding: "utf8" });
if (unit.stdout) process.stdout.write(unit.stdout);
if (unit.stderr) process.stderr.write(unit.stderr);
assert.equal(unit.status, 0, "纯函数单测未通过（node --test）");
console.log("PASS 纯函数单测 node --test");

console.log("ci-frontend-evidence-chain: ALL PASS");
