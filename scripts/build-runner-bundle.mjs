#!/usr/bin/env node
// ── runner bundle：agent-runner + lib 闭包的独立依赖锁（execution-plane-decoupling 1.6 / P0.5）──
//
// 背景：根 `package-lock.json` 是「整个平台」的锁（1562 个包：electron/playwright/react/
// typescript/所有 harness SDK），照它 `npm ci` 出来的 `/app/node_modules` 872MB，
// platform-api 因此 1,160MB、远超 350MB 预算。可 platform-api 真正要跑的入口是
// `agent-runner/index.js`，它的静态 import 闭包只用到少数几个包。
//
// 本脚本做三件事（纯静态、零网络、结果可复现）：
//   1) 从 agent-runner/index.js 出发做相对 import 闭包扫描（与
//      scripts/check-agent-runner-image-modules.mjs 同一判据），收集所有裸包 import；
//   2) 校验 agent-runner/package.json 的 dependencies 恰好等于这些裸包（精确版本，取根
//      lock 里已安装的版本；多一个少一个都报错）；
//   3) 以根 package-lock.json 为版本真值源，只裁剪出这些依赖的传递闭包，生成
//      agent-runner/package-lock.json（lockfileVersion 3）。
//
// 用法：
//   node scripts/build-runner-bundle.mjs            # 生成/覆盖 agent-runner/package-lock.json
//   node scripts/build-runner-bundle.mjs --check    # 只校验（package.json 与 lock 是否同步，drift → exit 1）
//   node scripts/build-runner-bundle.mjs --json     # 输出统计 JSON（配合以上任一）
import fs from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..");
export const RUNNER_ENTRY = "agent-runner/index.js";
export const RUNNER_PKG_PATH = "agent-runner/package.json";
export const RUNNER_LOCK_PATH = "agent-runner/package-lock.json";
export const ROOT_LOCK_PATH = "package-lock.json";
export const RUNNER_PACKAGE_NAME = "facet-agent-runner";
export const RUNNER_PACKAGE_VERSION = "1.0.0";
export const RUNNER_BUNDLE_SCHEMA = "runner-bundle/1";

// 服务端专用/体积巨头：一旦出现在 runner bundle 的锁里就说明「服务端与执行端没拆开」。
export const FORBIDDEN_IN_RUNNER_BUNDLE = [
  "electron",
  "electron-builder",
  "playwright",
  "@playwright/test",
  "@playwright/mcp",
  "react",
  "react-dom",
  "typescript",
  "vite",
  "exceljs",
  "officeparser",
  "pdf-parse",
  "@llamaindex/core",
  "@zed-industries/claude-code-acp",
  "@google/gemini-cli",
  "@qwen-code/qwen-code",
  "opencode-ai",
  "@anthropic-ai/claude-agent-sdk",
];

const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

// 静态 import/export ... from "x"（支持多行 `import {\n a,\n b\n} from "x"`，用 [^;] 限界避免跨语句）、
// 副作用 import "x"、字面量动态 import("x")、require("x")。先剥注释再扫，避免文档文本被当成 import。
const IMPORT_RE =
  /\b(?:import|export)\b(?:[^;"']|"[^"]*"|'[^']*')*?\bfrom\s*["']([^"']+)["']|(?:^|[\n;])[ \t]*import\s*["']([^"']+)["']|\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
const NON_LITERAL_DYNAMIC_RE = /\bimport\s*\(\s*(?!["'\s])/g;

// 剥注释：只认「行首或空白之后」的 /* ... */ 与 //，避免把正则字面量 `/\/*$/`、URL 里的 //
// 误当注释起点（状态机版在 object-store.js 的 `.replace(/\/*$/, "/")` 上踩过这个坑）。
export function stripComments(src) {
  return src
    .replace(/(^|[ \t])\/\*[\s\S]*?\*\//gm, "$1")
    .replace(/(^|[ \t])\/\/[^\n]*/gm, "$1");
}

export function packageNameOf(spec) {
  if (spec.startsWith("@")) return spec.split("/").slice(0, 2).join("/");
  return spec.split("/")[0];
}

function resolveRelative(fromAbs, spec) {
  const base = path.resolve(path.dirname(fromAbs), spec);
  for (const c of [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, path.join(base, "index.js"), path.join(base, "index.mjs")]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

/**
 * 从 agent-runner/index.js 出发的静态 import 闭包（相对路径展开；绝对/裸包只登记不展开）。
 * 返回 { files, bare: {pkg: [importer...]}, nonLiteralDynamic: [{file, count}], missingRelative: [{file, spec}] }
 */
export function scanRunnerClosure(rootDir = REPO_ROOT, entry = RUNNER_ENTRY) {
  const entryAbs = path.resolve(rootDir, entry);
  const seen = new Set([entryAbs]);
  const queue = [entryAbs];
  const bare = new Map();
  const nonLiteralDynamic = [];
  const missingRelative = [];
  while (queue.length) {
    const abs = queue.shift();
    const rel = path.relative(rootDir, abs).split(path.sep).join("/");
    let src;
    try {
      src = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const text = stripComments(src);
    const nl = (text.match(NON_LITERAL_DYNAMIC_RE) ?? []).length;
    if (nl > 0) nonLiteralDynamic.push({ file: rel, count: nl });
    IMPORT_RE.lastIndex = 0;
    for (const m of text.matchAll(IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (!spec) continue;
      if (spec.startsWith(".")) {
        const target = resolveRelative(abs, spec);
        if (!target) {
          missingRelative.push({ file: rel, spec });
          continue;
        }
        if (!seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
        continue;
      }
      if (spec.startsWith("/") || spec.startsWith("node:") || BUILTINS.has(spec)) continue;
      const name = packageNameOf(spec);
      if (BUILTINS.has(name)) continue;
      if (!bare.has(name)) bare.set(name, []);
      if (!bare.get(name).includes(rel)) bare.get(name).push(rel);
    }
  }
  const files = [...seen].map((abs) => path.relative(rootDir, abs).split(path.sep).join("/")).sort();
  const bareSorted = Object.fromEntries([...bare.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { files, bare: bareSorted, nonLiteralDynamic, missingRelative };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function stableSort(value) {
  if (Array.isArray(value)) return value.map(stableSort);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const k of Object.keys(value).sort()) out[k] = stableSort(value[k]);
  return out;
}

/** 在 package-lock.json 的 packages 表里按 Node 解析顺序找依赖（从 fromPath 逐级向上）。 */
export function resolveInLock(packages, fromPath, depName) {
  let base = fromPath;
  for (;;) {
    const cand = base ? `${base}/node_modules/${depName}` : `node_modules/${depName}`;
    if (packages[cand]) return cand;
    if (!base) return null;
    const idx = base.lastIndexOf("/node_modules/");
    base = idx === -1 ? "" : base.slice(0, idx);
  }
}

/** 根 lock 版本真值 → runner package.json 应有的依赖（精确版本，排序）。 */
export function expectedRunnerDeps(rootDir = REPO_ROOT) {
  const closure = scanRunnerClosure(rootDir);
  const rootLock = readJson(path.join(rootDir, ROOT_LOCK_PATH));
  const pk = rootLock.packages ?? {};
  const out = {};
  const missing = [];
  for (const name of Object.keys(closure.bare).sort()) {
    const key = resolveInLock(pk, "", name);
    if (!key) {
      missing.push(name);
      continue;
    }
    out[name] = pk[key].version;
  }
  return { deps: out, missing, closure };
}

/** 从根 lock 裁剪出 dependencies 的传递闭包（含 dependencies/optionalDependencies/peerDependencies）。 */
export function pruneLockForDeps(rootLock, dependencies) {
  const pk = rootLock.packages ?? {};
  const picked = new Map();
  const missing = [];
  const queue = [];
  for (const name of Object.keys(dependencies)) {
    const key = resolveInLock(pk, "", name);
    if (!key) missing.push({ from: "", field: "dependencies", name });
    else queue.push(key);
  }
  while (queue.length) {
    const key = queue.shift();
    if (picked.has(key)) continue;
    picked.set(key, true);
    const entry = pk[key];
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const dep of Object.keys(entry[field] ?? {})) {
        const found = resolveInLock(pk, key, dep);
        if (found) {
          if (!picked.has(found)) queue.push(found);
        } else if (field !== "peerDependencies" || !entry.peerDependenciesMeta?.[dep]?.optional) {
          missing.push({ from: key, field, name: dep });
        }
      }
    }
  }
  return { keys: [...picked.keys()].sort(), missing };
}

export function generateRunnerLock(rootDir = REPO_ROOT) {
  const pkgPath = path.join(rootDir, RUNNER_PKG_PATH);
  const pkg = readJson(pkgPath);
  const rootLock = readJson(path.join(rootDir, ROOT_LOCK_PATH));
  const pk = rootLock.packages ?? {};
  const { keys, missing } = pruneLockForDeps(rootLock, pkg.dependencies ?? {});
  const packages = {};
  packages[""] = {
    name: pkg.name,
    version: pkg.version,
    dependencies: pkg.dependencies ?? {},
    ...(pkg.engines ? { engines: pkg.engines } : {}),
  };
  for (const key of keys) {
    const entry = { ...pk[key] };
    delete entry.dev;
    delete entry.devOptional;
    delete entry.extraneous;
    packages[key] = entry;
  }
  const lock = {
    name: pkg.name,
    version: pkg.version,
    lockfileVersion: 3,
    requires: true,
    packages,
  };
  return { lockText: `${JSON.stringify(stableSort(lock), null, 2)}\n`, lock, missing, keyCount: keys.length };
}

/** 校验 agent-runner/package.json 与闭包 / 根 lock 一致。返回 findings（空 = 通过）。 */
export function checkRunnerPackageJson(rootDir = REPO_ROOT) {
  const findings = [];
  const pkgPath = path.join(rootDir, RUNNER_PKG_PATH);
  if (!fs.existsSync(pkgPath)) return { findings: [{ kind: "missing", message: "缺 agent-runner/package.json" }], pkg: null, expected: null };
  const pkg = readJson(pkgPath);
  const { deps: expected, missing, closure } = expectedRunnerDeps(rootDir);
  if (pkg.name !== RUNNER_PACKAGE_NAME) findings.push({ kind: "name", message: `name 应为 ${RUNNER_PACKAGE_NAME}，实际 ${pkg.name}` });
  if (pkg.version !== RUNNER_PACKAGE_VERSION) findings.push({ kind: "version", message: `version 应为 ${RUNNER_PACKAGE_VERSION}，实际 ${pkg.version}` });
  if (pkg.type !== "module") findings.push({ kind: "type", message: `type 应为 module（与根 package.json 一致），实际 ${pkg.type}` });
  if (pkg.private !== true) findings.push({ kind: "private", message: "private 应为 true（不是发布包，只是镜像内安装清单）" });
  for (const name of missing) findings.push({ kind: "missingInRootLock", message: `闭包用到的 ${name} 在根 package-lock.json 里找不到` });
  const actual = pkg.dependencies ?? {};
  for (const name of Object.keys(expected)) {
    if (!(name in actual)) findings.push({ kind: "undeclared", message: `闭包 import 了 ${name}，但 agent-runner/package.json 没声明` });
    else if (actual[name] !== expected[name]) findings.push({ kind: "version", message: `${name} 应精确锁到根 lock 的 ${expected[name]}，实际声明 ${actual[name]}` });
  }
  for (const name of Object.keys(actual)) {
    if (!(name in expected)) findings.push({ kind: "extra", message: `agent-runner/package.json 多声明了 ${name}（闭包里没有 import）` });
  }
  for (const [name, files] of Object.entries(closure.bare)) {
    if (FORBIDDEN_IN_RUNNER_BUNDLE.includes(name)) findings.push({ kind: "forbidden", message: `闭包引入了服务端/重依赖 ${name}（${files[0]}）` });
  }
  if (closure.missingRelative.length) {
    for (const m of closure.missingRelative) findings.push({ kind: "missingRelative", message: `${m.file} 的 ${m.spec} 解析不到文件` });
  }
  return { findings, pkg, expected, closure };
}

/** 校验 runner lock 的结构完整性（不依赖 npm ci 也能发现「缺包/多包/未锁版本」）。 */
export function checkRunnerLockShape(rootDir = REPO_ROOT) {
  const findings = [];
  const lockPath = path.join(rootDir, RUNNER_LOCK_PATH);
  if (!fs.existsSync(lockPath)) return [{ kind: "missing", message: "缺 agent-runner/package-lock.json" }];
  let lock;
  try {
    lock = readJson(lockPath);
  } catch (e) {
    return [{ kind: "json", message: `读不了 agent-runner/package-lock.json：${e.message}` }];
  }
  const pkg = readJson(path.join(rootDir, RUNNER_PKG_PATH));
  if (lock.lockfileVersion !== 3) findings.push({ kind: "lockfileVersion", message: `lockfileVersion 应为 3，实际 ${lock.lockfileVersion}` });
  if (lock.name !== pkg.name || lock.version !== pkg.version) findings.push({ kind: "root", message: "lock name/version 与 package.json 不一致" });
  const rootEntry = lock.packages?.[""] ?? {};
  if (JSON.stringify(stableSort(rootEntry.dependencies ?? {})) !== JSON.stringify(stableSort(pkg.dependencies ?? {}))) {
    findings.push({ kind: "rootDeps", message: 'lock packages[""].dependencies 与 package.json dependencies 不一致' });
  }
  const keys = Object.keys(lock.packages ?? {}).filter((k) => k !== "");
  if (lock.packages?.[""] === undefined) findings.push({ kind: "rootEntry", message: 'lock 缺 packages[""] 根条目' });
  for (const key of keys) {
    if (!key.startsWith("node_modules/") && !key.includes("/node_modules/")) {
      findings.push({ kind: "path", message: `非法包路径 ${key}` });
      continue;
    }
    const e = lock.packages[key];
    if (!e.version) findings.push({ kind: "version", message: `${key} 缺 version` });
    if (!e.resolved) findings.push({ kind: "resolved", message: `${key} 缺 resolved` });
    if (!e.integrity) findings.push({ kind: "integrity", message: `${key} 缺 integrity` });
    if (e.dev) findings.push({ kind: "dev", message: `${key} 带 dev 标记（生产 bundle 不该有 dev 依赖）` });
    const name = packageNameOf(key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length));
    if (FORBIDDEN_IN_RUNNER_BUNDLE.includes(name)) findings.push({ kind: "forbidden", message: `${key} 属于服务端重依赖，不该在 runner bundle 里` });
  }
  // 可达性：每个包（含根）声明的每一条依赖都必须能在锁内按 Node 解析顺序找到。
  const pk = lock.packages ?? {};
  const reachable = new Set();
  const queue = [];
  for (const dep of Object.keys(rootEntry.dependencies ?? {})) {
    const r = resolveInLock(pk, "", dep);
    if (!r) findings.push({ kind: "lockMissing", message: `根依赖 ${dep} 不在 lock 里` });
    else queue.push(r);
  }
  while (queue.length) {
    const key = queue.shift();
    if (reachable.has(key)) continue;
    reachable.add(key);
    const entry = pk[key];
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const dep of Object.keys(entry[field] ?? {})) {
        const r = resolveInLock(pk, key, dep);
        if (!r) {
          if (field !== "peerDependencies" || !entry.peerDependenciesMeta?.[dep]?.optional) findings.push({ kind: "lockMissing", message: `${key} 的 ${field}.${dep} 不在 lock 里` });
        } else if (!reachable.has(r)) queue.push(r);
      }
    }
  }
  for (const key of keys) {
    if (!reachable.has(key)) findings.push({ kind: "extraneous", message: `${key} 不可从根依赖到达（多带的包）` });
  }
  return findings;
}

export function runBundleCheck(rootDir = REPO_ROOT) {
  const pkgRes = checkRunnerPackageJson(rootDir);
  const findings = [...pkgRes.findings];
  if (!pkgRes.pkg) return { ok: false, findings };
  findings.push(...checkRunnerLockShape(rootDir));
  // 与生成结果逐字节对比（发现手改 lock / 根 lock 升级后未同步）
  try {
    const expectedText = generateRunnerLock(rootDir).lockText;
    const actualText = fs.readFileSync(path.join(rootDir, RUNNER_LOCK_PATH), "utf8");
    if (expectedText !== actualText) findings.push({ kind: "drift", message: "agent-runner/package-lock.json 与 build-runner-bundle.mjs 从根 lock 裁剪出的结果不一致（跑 node scripts/build-runner-bundle.mjs 重新生成）" });
  } catch (e) {
    findings.push({ kind: "drift", message: `无法比对生成锁：${e.message}` });
  }
  return { ok: findings.length === 0, findings, pkgRes };
}

export function summarizeBundle(rootDir = REPO_ROOT) {
  const closure = scanRunnerClosure(rootDir);
  const pkg = fs.existsSync(path.join(rootDir, RUNNER_PKG_PATH)) ? readJson(path.join(rootDir, RUNNER_PKG_PATH)) : { dependencies: {} };
  const lock = fs.existsSync(path.join(rootDir, RUNNER_LOCK_PATH)) ? readJson(path.join(rootDir, RUNNER_LOCK_PATH)) : { packages: {} };
  const rootLock = readJson(path.join(rootDir, ROOT_LOCK_PATH));
  const keys = Object.keys(lock.packages ?? {}).filter((k) => k !== "");
  return {
    schema: RUNNER_BUNDLE_SCHEMA,
    entry: RUNNER_ENTRY,
    closureFiles: closure.files.length,
    runnerFiles: closure.files.filter((f) => f.startsWith("agent-runner/")).length,
    outsideFiles: closure.files.filter((f) => !f.startsWith("agent-runner/")).length,
    // 与 Dockerfile 的 COPY 粒度对齐：scripts/ 只带 scripts/lib/ 子树（闭包只触及那里）。
    topLevelOutside: [...new Set(closure.files.filter((f) => !f.startsWith("agent-runner/")).map((f) => (f.startsWith("scripts/") ? "scripts/lib/" : f.includes("/") ? f.split("/")[0] + "/" : f)))].sort(),
    bareImports: Object.keys(closure.bare),
    nonLiteralDynamic: closure.nonLiteralDynamic,
    declaredDeps: Object.keys(pkg.dependencies ?? {}).sort(),
    lockPackages: keys.length,
    rootLockPackages: Object.keys(rootLock.packages ?? {}).length - 1,
    lockfileVersion: lock.lockfileVersion ?? null,
  };
}

function main(argv) {
  const check = argv.includes("--check");
  const json = argv.includes("--json");
  const rootIdx = argv.indexOf("--root");
  const rootDir = rootIdx > 0 ? path.resolve(argv[rootIdx + 1]) : REPO_ROOT;
  if (check) {
    const r = runBundleCheck(rootDir);
    if (json) console.log(JSON.stringify({ ok: r.ok, findings: r.findings, ...summarizeBundle(rootDir) }, null, 2));
    else if (r.ok) console.log(`runner bundle OK：${summarizeBundle(rootDir).bareImports.length} 个直接依赖 · ${summarizeBundle(rootDir).lockPackages} 个锁内包 · 闭包 ${summarizeBundle(rootDir).closureFiles} 文件`);
    else for (const f of r.findings) console.error(`- [${f.kind}] ${f.message}`);
    process.exit(r.ok ? 0 : 1);
  }
  const pkgRes = checkRunnerPackageJson(rootDir);
  if (pkgRes.findings.length) {
    for (const f of pkgRes.findings) console.error(`- [${f.kind}] ${f.message}`);
    process.exit(1);
  }
  const gen = generateRunnerLock(rootDir);
  if (gen.missing.length) {
    for (const m of gen.missing) console.error(`- [lockMissing] ${m.from || "(root)"} 的 ${m.field}.${m.name} 在根 lock 里找不到`);
    process.exit(1);
  }
  fs.writeFileSync(path.join(rootDir, RUNNER_LOCK_PATH), gen.lockText);
  if (json) console.log(JSON.stringify({ ok: true, written: RUNNER_LOCK_PATH, lockPackages: gen.keyCount, ...summarizeBundle(rootDir) }, null, 2));
  else console.log(`写入 ${RUNNER_LOCK_PATH}：${gen.keyCount} 个包（根 lock 裁剪而来，直接依赖 ${Object.keys(pkgRes.pkg.dependencies).length} 个）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
