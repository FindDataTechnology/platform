#!/usr/bin/env node
// ── 启动期 TDZ 守卫（check-facet-init-order）──────────────────────────────────
//
// 真实事故（2027-01-02，ability-hosting）：给 `registerAbilityCloudAccessRoutes({...})`
// 里加了 `listHosted: abilityStore ? ... : null`，而 `let abilityStore` 写在同文件
// 后面 350 行——模块求值时先执行注册调用，读到一个还没初始化的 `let`，直接
// `ReferenceError: Cannot access 'abilityStore' before initialization`，facet 起不来。
//
// 单测全绿、`node --check` 也绿（语法没问题），只有"真的启动一次"才暴露。
// 本脚本测的就是那件事：**在同一模块里，`register*(...)` 调用引用到的顶层 `let/const`
// 名字，必须在调用之前就已声明**。它不替代冒烟，只是把这类顺序错误提前到离线。

import { readFileSync } from "node:fs";

const DECL_RE = /^(?:export\s+)?(let|const)\s+([A-Za-z_$][\w$]*)\s*[=;]/;
const REGISTER_CALL_RE = /register[A-Za-z0-9_]*\(/g;

/** 返回 { ok, violations: [{ name, declaredAt, usedAt, context }] } */
export function scanInitOrder(source) {
  const lines = String(source ?? "").split("\n");
  /** name -> 声明行号（1-based，最后一次声明为准） */
  const declaredAt = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const m = DECL_RE.exec(lines[i]);
    if (m) declaredAt.set(m[2], i + 1);
  }

  // 找出每个 register*( 调用的起止行（按括号配平），只在顶层调用里找引用。
  const violations = [];
  const seen = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    REGISTER_CALL_RE.lastIndex = 0;
    if (!REGISTER_CALL_RE.test(lines[i])) continue;
    const start = i;
    let depth = 0;
    let end = start;
    for (let j = start; j < lines.length; j += 1) {
      for (const ch of lines[j]) {
        if (ch === "(") depth += 1;
        else if (ch === ")") depth -= 1;
      }
      end = j;
      if (depth <= 0) break;
    }
    const block = lines.slice(start, end + 1).join("\n");
    for (const [name, declLine] of declaredAt) {
      if (declLine <= start + 1) continue; // 声明在调用之前：安全
      // 只认"作为标识符出现"，且不是声明行本身/注释里的字面。
      const identRe = new RegExp(`(?<![\\w$.'"?])${name.replace(/\$/g, "\\$")}(?![\\w$])`);
      if (!identRe.test(block)) continue;
      const key = `${name}@${start + 1}`;
      if (seen.has(key)) continue;
      seen.add(key);
      violations.push({
        name,
        declaredAt: declLine,
        usedAt: start + 1,
        context: lines[start].trim().slice(0, 120),
      });
    }
  }

  return { ok: violations.length === 0, violations };
}

function main(argv) {
  const idx = argv.indexOf("--file");
  const file = idx >= 0 ? argv[idx + 1] : "facet/index.js";
  if (!file) {
    console.error("用法: node scripts/check-facet-init-order.mjs --file facet/index.js");
    return 2;
  }
  let source;
  try {
    source = readFileSync(file, "utf8");
  } catch (err) {
    console.error(`读不到 ${file}: ${err.message}`);
    return 2;
  }
  const { ok, violations } = scanInitOrder(source);
  if (ok) {
    console.log(`${file}: OK — 顶层 register* 调用没有引用后置声明的 let/const`);
    return 0;
  }
  console.error(`${file}: ${violations.length} 处启动期 TDZ 风险（模块求值就会 ReferenceError）`);
  for (const v of violations) {
    console.error(`  - ${v.name}: 第 ${v.usedAt} 行被 register 调用引用，但第 ${v.declaredAt} 行才声明（${v.context}）`);
  }
  return 1;
}

if (process.argv[1] && process.argv[1].endsWith("check-facet-init-order.mjs")) {
  process.exitCode = main(process.argv.slice(2));
}
