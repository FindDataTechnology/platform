#!/usr/bin/env node
// 把 scripts/miniapp-theme-tokens.mjs 的表写成 miniapp/src/app.css 里的变量块，
// 并把 app.css 里写死的 hex 换成 var(--mp-*)。幂等：再跑一次不该改动任何字节。
//
//   node scripts/gen-miniapp-theme.mjs            # 写文件
//   node scripts/gen-miniapp-theme.mjs --check    # 只比对，不写（门用）
//
// 为什么要有这个脚本：颜色表是数据（要能算对比度、要能被门核对），CSS 是产物。
// 手抄两份必然漂移，所以只允许一个方向：表 → CSS。

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { MINIAPP_TOKENS, MINIAPP_HEX_ROLES, hexRoleOfProperty, renderThemeCss } from "./miniapp-theme-tokens.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
export const APP_CSS = join(repo, "miniapp/src/app.css");

const BEGIN = "@mp-theme-begin";
const END = "@mp-theme-end";

/** 把一行声明里的 hex 换成 token；返回 { line, unmapped[] } */
export function rewriteLine(line, roles = MINIAPP_HEX_ROLES) {
  const unmapped = [];
  const decl = line.match(/^(\s*)([a-zA-Z-]+)\s*:\s*(.*)$/);
  if (!decl) {
    // 不是声明行（选择器、大括号、注释）——不动它
    return { line, unmapped };
  }
  const [, indent, property, rest] = decl;
  const role = hexRoleOfProperty(property);
  const body = rest.replace(/#[0-9a-fA-F]{3,8}\b/g, (hex) => {
    const key = hex.toLowerCase();
    const entry = roles[key];
    const token = entry ? entry[role] ?? entry.fill ?? entry.text ?? entry.edge : null;
    if (!token) {
      unmapped.push({ hex: key, property, role });
      return hex;
    }
    return `var(${token})`;
  });
  return { line: `${indent}${property}: ${body}`, unmapped };
}

/** 把 app.css 全文变换成「带变量块 + 全部 hex 已 token 化」的形态。 */
export function transformAppCss(css, tokens = MINIAPP_TOKENS, roles = MINIAPP_HEX_ROLES) {
  const themeBlock = renderThemeCss(tokens);
  const b = css.indexOf(BEGIN);
  const e = css.indexOf(END);
  // 已有块：丢掉它（连同标记所在的整条注释），剩下的正文重新 token 化一遍。
  // 没有块：整份都是正文。两种情况下结果相同，所以脚本幂等。
  const tail = b >= 0 && e > b ? css.slice(css.indexOf("*/", e) + 2) : css;
  const unmapped = [];
  const outLines = [];
  for (const line of tail.split("\n")) {
    const r = rewriteLine(line, roles);
    if (r.unmapped.length) unmapped.push(...r.unmapped);
    outLines.push(r.line);
  }
  const body = outLines.join("\n").replace(/^\n+/, "");
  return { css: `${themeBlock}\n\n${body}`, unmapped };
}

function main() {
  const check = process.argv.includes("--check");
  const src = readFileSync(APP_CSS, "utf8");
  const once = transformAppCss(src);
  const twice = transformAppCss(once.css);
  const idempotent = once.css === twice.css;
  const remaining = (once.css.match(/#[0-9a-fA-F]{3,8}\b/g) || []).length;
  const blockHexes = (renderThemeCss().match(/#[0-9a-fA-F]{3,8}\b/g) || []).length;

  const report = {
    changed: once.css !== src,
    unmapped: once.unmapped,
    idempotent,
    remainingHexInBody: remaining - blockHexes,
    varsUsed: [...once.css.matchAll(/var\((--mp-[a-z0-9-]+)\)/g)].reduce((m, x) => m.set(x[1], (m.get(x[1]) || 0) + 1), new Map()),
  };

  if (check) {
    console.log(JSON.stringify({ ...report, varsUsed: Object.fromEntries(report.varsUsed) }, null, 2));
    if (report.changed) {
      console.error("[gen-miniapp-theme] app.css 与表不一致（--check）");
      process.exitCode = 1;
    }
    return;
  }
  if (!idempotent) {
    console.error("[gen-miniapp-theme] 变换不是幂等的，拒绝写文件");
    process.exitCode = 2;
    return;
  }
  if (once.unmapped.length) {
    console.error("[gen-miniapp-theme] 有 hex 没有 token，先补表：");
    for (const u of once.unmapped) console.error("  ", u.hex, `(${u.property}/${u.role})`);
    process.exitCode = 3;
    return;
  }
  writeFileSync(APP_CSS, once.css);
  console.log(
    `[gen-miniapp-theme] 写入 ${APP_CSS}：${MINIAPP_TOKENS.length} 个 token，` +
      `${[...report.varsUsed.values()].reduce((a, b) => a + b, 0)} 处 var() 引用，正文剩余写死 hex ${report.remainingHexInBody}`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
