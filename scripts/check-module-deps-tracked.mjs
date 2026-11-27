#!/usr/bin/env node
// ── Every local module a shipped file imports must be in the index ───────────
//
// 2026-11-28 事故：`lib/fleet-ops-manager.js` 已提交，但它 import 的
// `lib/team-structure.js`（11.4K）从未提交。镜像构建通过、推送成功，容器在
// 冒烟测试里 120 秒后退出：
//     ERR_MODULE_NOT_FOUND: file:///app/lib/team-structure.js
//
// 为什么单测/lint 都抓不住：ESM 的模块解析是**运行期**的。测试只加载被 import
// 到的那部分；一行 `import "./x.js"` 指向不存在的文件，只有在真的加载那条路径时
// 才炸。而快照用的是 `git archive`——**磁盘上有没有不算数，索引里有没有才算数**。
//
// 这条闸的判据是索引，不是磁盘：
//   对每个已跟踪的 .js/.mjs，抽出相对 import（`./` / `../`）的路径，
//   解析到仓内绝对路径后，要求它也在索引里。
// 外部包（不以 . 开头）不归这条管。
//
// Run: node scripts/check-module-deps-tracked.mjs [--json]

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 扫哪些目录：会随镜像发布的运行代码。web/ 是前端打包产物（不按 ESM 解析），
// openspec/ 与 dist-opensource/ 不是运行代码，都不在此列。
// 根级 *.js 必须算进来：`server/*.js` 的 `../db.js` / `../cron.js` 指向的就是它们——
// 不扫根级会把已跟踪的模块报成「缺失」，那种闸一上线就被当噪声关掉。
const SCAN_DIRS = [".", "lib", "server", "gateway", "scripts", "agent-runner"];
const SKIP_DIRS = ["web", "openspec", "dist-opensource", "attic", "node_modules", "docs"];

/** 所有已跟踪的 JS 模块（索引为准）。 */
export function trackedModules() {
  const out = execFileSync("git", ["ls-files", "-z", "--", ...SCAN_DIRS], { cwd: REPO, encoding: "utf8" });
  return out
    .split("\0")
    .filter((f) => /\.(m?js)$/.test(f))
    .filter((f) => !SKIP_DIRS.some((d) => f.startsWith(`${d}/`)))
    // 测试文件不查：它们会故意 import 不存在的路径（`_absent_probe.js`）、
    // 用别名路径（`./src/components/...`），且不进镜像、起不来也不影响生产。
    // 这条闸只回答「容器能不能起来」。
    .filter((f) => !/(^|\/)test[-.]/.test(f) && !/\.test\.(m?js)$/.test(f))
    // scripts/ 下的自测闸与走查脚本同理：它们在源码里写着假路径当作断言数据，
    // 既不进镜像也不在 server 启动路径上。真正要这条闸的只有运行代码。
    .filter((f) => !/^scripts\/(check-|walkthrough-)/.test(f))
    // dsh-profile-template/ 的 bridge 有一条**运行时同目录复制**的写法：
    // writeToolSearchPatch() 把 `server/tool-discovery.js` 复制成 profile 目录里的
    // `tool-discovery.js`，所以源码里 `./tool-discovery.js` 是对的，只是源树里没有
    // 那个名字。这条闸判「源树里有没有」，会把它误报成缺口——按目录排除，
    // 而不是改坏一份正确的运行期写法。
    .filter((f) => !f.startsWith("dsh-profile-template/"))
    // e2e/ 不进镜像。
    .filter((f) => !f.startsWith("e2e/"));
}

/** 从一个模块的源码里抽相对 import/export-from 的路径。 */
export function relativeSpecifiers(src) {
  const specs = new Set();
  const re = /(?:import\s[^'"]*?from\s*|import\s*|export\s[^'"]*?from\s*)["']([^"']+)["']/g;
  for (const m of String(src ?? "").matchAll(re)) {
    const s = m[1];
    if (s.startsWith(".")) specs.add(s);
  }
  return [...specs];
}

/** 把相对 specifier 解析成仓内相对路径；解析不出来返回 null。 */
export function resolveSpecifier(fromRel, spec) {
  const base = path.posix.dirname(fromRel.replace(/\\/g, "/"));
  const joined = path.posix.normalize(path.posix.join(base, spec));
  if (joined.startsWith("..")) return null; // 仓外，不归这条管
  return joined;
}

/** @returns {{missing: Array<{from: string, spec: string, target: string}>}} */
export function checkDeps({ readFile = null, modules = null } = {}) {
  const read = readFile ?? ((rel) => execFileSync("git", ["show", `HEAD:${rel}`], { cwd: REPO, encoding: "utf8" }));
  // 「已跟踪集合」永远是真实索引的全量；`modules` 只限定**扫哪些文件**。
  // 把两者混成一个参数是个陷阱：注入一个假模块后索引集只剩它自己，任何 import
  // 都被判缺失，green proof 于是永远红（2026-11-28 自撞）。
  const trackedSet = new Set(trackedModules());
  const tracked = Array.isArray(modules) ? modules : [...trackedSet];
  const missing = [];
  for (const rel of tracked) {
    let src;
    try { src = read(rel); } catch { continue; }
    for (const spec of relativeSpecifiers(src)) {
      const target = resolveSpecifier(rel, spec);
      if (!target) continue;
      // e2e/ 在 .gitignore 里（不进仓、不进镜像），引用它不构成本闸要找的问题。
      if (target.startsWith("e2e/")) continue;
      // .ts / .tsx 不进这条闸：它们由前端打包器（Vite）在构建期解析，
      // 不是 Node 的 ESM 运行期加载——本闸管的是「容器起不来」那一类。
      if (/\.tsx?$/.test(target)) continue;
      if (trackedSet.has(target)) continue;
      // 目录 import（`./foo` → `./foo/index.js`）与省略扩展名都要试一遍。
      const candidates = [target, `${target}.js`, `${target}.mjs`, `${target}/index.js`];
      if (candidates.some((c) => trackedSet.has(c))) continue;
      missing.push({ from: rel, spec, target });
    }
  }
  return { missing };
}

// ── 双向证明（specs/release-gate-integrity 的纪律）──────────────────────────
// 只会红的闸，和一个「永远红」的坏规则分不开；只会绿的闸，和一个「永远绿」的
// 空规则分不开。两个证明都用同一套解析逻辑跑，只是换输入：
//   --red-proof   喂一段 import 不存在的模块的源码，必须报出缺口
//   --green-proof 喂一段 import 已跟踪模块的源码，必须不报
function proveRed() {
  const { missing } = checkDeps({
    readFile: (rel) =>
      rel === "lib/__proof__.js" ? 'import { x } from "./definitely-not-here.js";\n' : "",
    modules: ["lib/__proof__.js"],
  });
  return missing.length === 1;
}
function proveGreen() {
  // green proof 必须跑**真实索引**：上面那个假模块的漏洞是——注入 modules 后
  // trackedSet 只含它自己，任何 import 都会被报缺失，于是 green proof 永远红。
  // 这里改从已跟踪模块里取一个真实存在的相对 import，它必须不报。
  const real = trackedModules().find((f) => {
    try {
      const src = execFileSync("git", ["show", `HEAD:${f}`], { cwd: REPO, encoding: "utf8" });
      return relativeSpecifiers(src).some((spec) => {
        const t = resolveSpecifier(f, spec);
        return t && !/\.tsx?$/.test(t) && /^lib\//.test(t);
      });
    } catch { return false; }
  });
  if (!real) return false;
  const { missing } = checkDeps({ modules: [real] });
  return missing.length === 0;
}

function main() {
  const wantJson = process.argv.includes("--json");
  if (process.argv.includes("--red-proof")) {
    const ok = proveRed();
    console.log(`[module-deps] red proof: ${ok ? "fires on a missing import ✓" : "DID NOT FIRE — the gate is not reading the tree ✗"}`);
    process.exit(ok ? 0 : 1);
  }
  if (process.argv.includes("--green-proof")) {
    const ok = proveGreen();
    console.log(`[module-deps] green proof: ${ok ? "quiet on a tracked import ✓" : "FALSE POSITIVE — it reports healthy code ✗"}`);
    process.exit(ok ? 0 : 1);
  }
  const { missing } = checkDeps();
  const ok = missing.length === 0;
  if (wantJson) console.log(JSON.stringify({ missing, ok }, null, 2));
  else if (!ok) {
    for (const m of missing) {
      console.error(`[module-deps] ${m.from} imports '${m.spec}' → ${m.target}, which is NOT in the index`);
    }
    console.error(`  fix: git add <the missing file> && commit — 快照用 git archive，磁盘上有不算数`);
  }
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
