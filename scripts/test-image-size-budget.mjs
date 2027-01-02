#!/usr/bin/env node
// 体积闸门的回归（execution-plane-decoupling 任务 1.4）：闸门自己红了能不能红、
// 绿了会不会误红。不依赖 docker / registry —— 全部走 --report 纯评估路径。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const SCRIPT = path.join(REPO, "scripts", "image-size-budget.mjs");
const BUDGETS = path.join(REPO, "docker", "image-budgets.json");
const MB = 1_000_000;

const ROOT = mkdtempSync(path.join(tmpdir(), "img-budget-"));
const reportPath = (name, body) => {
  const p = path.join(ROOT, name);
  writeFileSync(p, JSON.stringify(body));
  return p;
};
const run = (report, extra = []) => {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, "--report", report, "--budgets", BUDGETS, ...extra], { encoding: "utf8" });
    return { code: 0, out };
  } catch (err) {
    return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
};

const budgets = JSON.parse(readFileSync(BUDGETS, "utf8"));
const enforced = Object.entries(budgets.budgets).filter(([, s]) => s.enforced !== false).map(([name]) => name);
const atBudget = Object.fromEntries(enforced.map((name) => [name, { compressedBytes: budgets.budgets[name].mb * MB }]));

const checks = [];
const check = (name, fn) => checks.push({ name, fn });

check("全部镜像都在预算内 → 绿", () => {
  const r = run(reportPath("green.json", { images: atBudget }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /OK/);
});

check("任一镜像超 1MB → 红，并点名是谁", () => {
  const images = { ...atBudget, "tool-browser": { compressedBytes: (budgets.budgets["tool-browser"].mb + 1) * MB } };
  const r = run(reportPath("over.json", { images }));
  assert.equal(r.code, 1, "over-budget must fail");
  assert.match(r.out, /tool-browser is .* > /);
});

check("缺一个被 gate 的镜像 → 红（缺省不等于达标）；--scope 只放行本 job 没测的别的镜像，scope 内缺省仍红", () => {
  const images = { ...atBudget };
  delete images["runtime-dsh"];
  const r = run(reportPath("missing.json", { images }));
  assert.equal(r.code, 1);
  assert.match(r.out, /no measurement for runtime-dsh/);
  // 矩阵 CI：一个 job 只测 base + 自己那个 harness —— scope 外的不算缺省
  const scoped = run(reportPath("missing.json", { images }), ["--scope", "base-runtime,runtime-acp-claude-code"]);
  assert.equal(scoped.code, 0, scoped.out);
  // 但 scope 内缺了仍然红
  const scopedRed = run(reportPath("missing.json", { images }), ["--scope", "base-runtime,runtime-dsh"]);
  assert.equal(scopedRed.code, 1);
  assert.match(scopedRed.out, /no measurement for runtime-dsh/);
});

check("enforced:false 的项超预算只记录不 gate", () => {
  // ability-cloud-split 2.2 之后真实表里已经没有 enforced:false 的项（platform-api 收成
  // enforced:true），所以这里用一份临时预算表把 platform-api 放松回 enforced:false
  // 来验证「只记录不 gate」这条语义本身；真实表的 enforced 状态由
  // scripts/test-image-split.mjs 断言。
  const relaxed = JSON.parse(readFileSync(BUDGETS, "utf8"));
  relaxed.budgets["platform-api"].enforced = false;
  const relaxedPath = path.join(ROOT, "budgets-unenforced.json");
  writeFileSync(relaxedPath, JSON.stringify(relaxed));
  const images = { ...atBudget, "platform-api": { compressedBytes: 5_600 * MB } };
  const r = run(reportPath("unenforced.json", { images }), ["--budgets", relaxedPath]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /OVER-UNENFORCED/);
});

check("别的 harness 的 SDK 出现在同一镜像 → 红", () => {
  const r = run(reportPath("forbid.json", {
    images: atBudget,
    paths: { "runtime-acp-claude-code": { present: ["/opt/harness/node_modules/@google"] } },
  }));
  assert.equal(r.code, 1);
  assert.match(r.out, /still ships \/opt\/harness\/node_modules\/@google/);
});

check("声明的依赖缺失 → 红（拆薄不许变成少装）", () => {
  const r = run(reportPath("require.json", {
    images: atBudget,
    paths: { "tool-browser": { present: ["/opt/browser-mcp/node_modules/@playwright/mcp"] } },
  }));
  assert.equal(r.code, 1);
  assert.match(r.out, /missing declared \/opt\/browser-mcp\/ms-playwright/);
});

check("真实生产单镜像必须被判红（这是本 change 的存在理由）", () => {
  // 2026-12-31 实测 zhiyantai-platform:sha-4234364 = 1,160MB 压缩 / 5.58GB 解压。
  const r = run(reportPath("prod.json", {
    images: { ...atBudget, "platform-api": { compressedBytes: 1_160 * MB } },
    paths: { "runtime-acp-claude-code": { present: ["/opt/harness/node_modules/@google", "/opt/harness/node_modules/@qwen-code", "/opt/harness/node_modules/@oven", "/opt/dsh", "/opt/browser-mcp"] } },
  }));
  assert.equal(r.code, 1);
  assert.match(r.out, /·|OVER-UNENFORCED|still ships/);
  assert.match(r.out, /@qwen-code|@google|@oven/);
});

let failed = 0;
for (const { name, fn } of checks) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`not ok - ${name}\n  ${err?.stack || err}`);
  }
}
rmSync(ROOT, { recursive: true, force: true });
if (failed > 0) {
  console.error(`\n${failed}/${checks.length} checks failed`);
  process.exit(1);
}
console.log(`\n${checks.length}/${checks.length} checks passed`);
