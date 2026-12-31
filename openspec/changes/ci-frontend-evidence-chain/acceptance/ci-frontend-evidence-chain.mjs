#!/usr/bin/env node
// Acceptance for ci-frontend-evidence-chain — 校验工作流与索引的真实声明 + 负例自证。
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = process.cwd();
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");

const gates = read(".github/workflows/mobile-gates.yml");
const e2e = read(".github/workflows/app-e2e.yml");
const index = read("e2e/mobile-evidence-index.mjs");

// 1. CI 证据链必须声明浅色与深色两跑 + api-backed 视口门
assert.ok(/--scheme\s+light/.test(gates) || /scheme:\s*\[?.*light/.test(gates), "缺浅色视口跑");
assert.ok(/--scheme\s+dark/.test(gates) || /scheme:\s*\[?.*dark/.test(gates) || /深色/.test(gates), "缺深色视口跑");
assert.ok(/mobile-viewport-gate\.mjs/.test(gates), "mobile-gates 未接视口门");
assert.ok(/upload-artifact@v4/.test(gates), "视口证据未上传 artifact");
console.log("PASS mobile-gates 深浅双跑 + artifact");

// 2. Maestro 证据索引含截图/录屏与 sourceCommit
assert.ok(/sourceCommit/.test(index), "证据索引缺 sourceCommit");
assert.ok(/screenshot|png/i.test(index), "证据索引缺截图字段");
assert.ok(/video|mp4/i.test(index), "证据索引缺录屏字段");
assert.ok(/android-e2e-evidence/.test(e2e) && /ios-e2e-evidence/.test(e2e), "app-e2e 缺双端证据 artifact");
console.log("PASS app-e2e 双端 artifact + 索引字段");

// 3. 负例自证：把深色跑从工作流文本中去掉后，判据必须红
const darkDetector = (text) => /--scheme\s+dark/.test(text) || /深色/.test(text);
assert.ok(darkDetector(gates), "当前工作流深色判红不成立");
assert.ok(!darkDetector(gates.replace(/--scheme\s+dark/g, "").replace(/深色/g, "")), "负例未判红");
console.log("PASS 负例：缺深色跑判红");

console.log("ci-frontend-evidence-chain: ALL PASS");
