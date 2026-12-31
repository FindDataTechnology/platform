#!/usr/bin/env node
// Acceptance for web-typescript-resolution-after-symlink-migration.
//
// 这条判据要能在真实坏数据上红：修法一旦撤掉，typecheck 必须重新报 TS2307。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = process.cwd();
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");

/** 跑 web 自己的 typecheck，返回 stderr+stdout 与退出码（不抛）。 */
function typecheck() {
  try {
    const out = execFileSync("npm", ["--prefix", "web", "run", "typecheck"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: "pipe",
      timeout: 20 * 60 * 1000,
    });
    return { code: 0, out };
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
}

/** 判据本体：typecheck 输出里不得有 TS2307（裸模块解析不到）。 */
function audit(output) {
  const missing = [...output.matchAll(/Cannot find module '([^']+)'/g)].map((m) => m[1]);
  const byName = {};
  for (const name of missing) byName[name] = (byName[name] ?? 0) + 1;
  return { missing, byName };
}

// 1) 先证明这条判据对坏输入会红：拿修复前的真实输出当夹具。
const before = path.join(ROOT, "openspec/changes/web-typescript-resolution-after-symlink-migration/notes/before.txt");
assert.ok(existsSync(before), "缺 notes/before.txt（修复前 typecheck 原文）");
const beforeAudit = audit(read("openspec/changes/web-typescript-resolution-after-symlink-migration/notes/before.txt"));
assert.ok(
  beforeAudit.missing.length >= 23,
  `修复前基线应报 ≥23 个 TS2307，实得 ${beforeAudit.missing.length}：${JSON.stringify(beforeAudit.byName)}`,
);
console.log(`PASS 负例基线：修复前 ${beforeAudit.missing.length} 处解析失败（${Object.keys(beforeAudit.byName).length} 个模块）`);

// 2) 当前树必须干净。
const now = typecheck();
assert.equal(now.code, 0, `web typecheck 仍失败（${now.code}）：\n${now.out.slice(-4000)}`);
const nowAudit = audit(now.out);
assert.deepEqual(nowAudit.missing, [], `仍有模块解析失败：${JSON.stringify(nowAudit.byName)}`);
console.log("PASS 当前树 web typecheck exit 0，零 TS2307");

// 3) 修法不能靠关严格项换绿。
const tsconfig = read("web/tsconfig.json");
for (const flag of ['"strict": true', '"noUnusedLocals": true', '"noUnusedParameters": true']) {
  assert.ok(tsconfig.includes(flag), `web/tsconfig.json 丢了 ${flag}（不许用关严格项换绿）`);
}
console.log("PASS 严格项仍在（strict / noUnusedLocals / noUnusedParameters）");

// 4) 不许把报错文件排除出去。
assert.ok(!/"exclude"/.test(tsconfig) || !/packages\/(core|facet-components)/.test(tsconfig), "tsconfig 把共享源码 exclude 掉了");
console.log("PASS 共享源码未被 exclude");

console.log("web-typescript-resolution-after-symlink-migration: ALL PASS");
