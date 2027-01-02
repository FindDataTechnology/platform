#!/usr/bin/env node
// ── facet 镜像瘦身：把「平台负重」按数据从 facet 片里摘掉（facet-image-prune/1）──
//
// 背景（2027-01-02 实测）：facet 压缩片 454MB、展开 1.46GB，其中 /app/node_modules
// 展开 1.1GB。按目录量出来的大头全是平台负重：LibreOffice WASM 146MB、pdfjs-dist
// 71MB、pdf-parse 57MB、tesseract.js-core 44MB、sherpa-onnx 32MB…… 而 facet/index.js
// 的导入闭包（673 个文件）只引用 59 个裸包，上面这些一个都不在里头。
//
// 但「闭包不直接引用」不等于「可以删」：它们可能是被引用包的传递依赖
// （例如 @deepseek-ai/dsh-sdk-client 自带一票客户端依赖）。所以两种模式：
//
//   --check                     离线（仓库里就能跑，CI 用）：闭包里**直接**引用了
//                               却在 pruning 名单里的包 → 红，并在名单里点名谁引的。
//   --apply --app /app          构建期（builder 阶段，node_modules 在）：先求闭包，
//                               再沿着 package.json 的 dependencies/peerDependencies
//                               做传递闭包，只有「既不在闭包里、也不在传递闭包里」的
//                               才真删；否则打印 skip 与原因，绝不硬删。
//
// 这一条「宁可少省几十 MB，也不删掉运行时要的东西」是有意的：镜像小是省拉取时间，
// 少一个模块是生产 500，两者不对等。省下来的量必须打到日志里（freedMB），
// 否则瘦身会变成没人复核的传说。

import fs from "node:fs";
import path from "node:path";

const EXTS = [".js", ".mjs", ".cjs", ".json", ".ts", ".tsx"];
const NODE_BUILTIN = /^node:/;

export function isBareSpecifier(spec) {
  if (!spec) return false;
  if (NODE_BUILTIN.test(spec)) return false;
  if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("data:")) return false;
  return true;
}

export function packageNameOf(spec) {
  if (!isBareSpecifier(spec)) return null;
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

function resolveRelative(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base,
    ...EXTS.map((e) => base + e),
    ...EXTS.map((e) => path.join(base, "index" + e)),
  ];
  for (const c of candidates) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      // 继续找下一个候选
    }
  }
  return null;
}

/**
 * 从入口出发求「相对 import 闭包」+ 闭包里出现过的裸包。
 * 同时收 import from / import() / require() 三种字面量形式——动态拼接的路径没法静态判定，
 * 这也是 --apply 还要做传递闭包、并且运行时仍保留冒烟的原因。
 */
export function analyzeClosure(entry, { repo = process.cwd(), maxBytes = 4_000_000 } = {}) {
  const seen = new Set();
  const bare = new Map();
  const stack = [path.resolve(repo, entry)];
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    let src = "";
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > maxBytes) continue;
      src = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const specs = [
      ...src.matchAll(/from\s+["']([^"']+)["']/g),
      ...src.matchAll(/import\s*\(\s*["']([^"']+)["']\s*\)/g),
      ...src.matchAll(/require\s*\(\s*["']([^"']+)["']\s*\)/g),
    ].map((m) => m[1]);
    for (const spec of specs) {
      if (spec.startsWith(".")) {
        const target = resolveRelative(file, spec);
        if (target) stack.push(target);
        continue;
      }
      const name = packageNameOf(spec);
      if (!name) continue;
      if (!bare.has(name)) bare.set(name, new Set());
      bare.get(name).add(path.relative(repo, file));
    }
  }
  return { files: [...seen], bare: Object.fromEntries([...bare].map(([k, v]) => [k, [...v]])) };
}

/** 读一个已安装包声明了哪些依赖（用于传递闭包）。 */
export function declaredDeps(pkgDir) {
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  } catch {
    return [];
  }
  const names = new Set();
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    for (const name of Object.keys(pkg?.[field] || {})) names.add(name);
  }
  return [...names];
}

export function loadManifest(file) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (parsed?.schema !== "facet-image-prune/1") throw new Error(`不认识的 prune manifest：${file}`);
  const prune = Array.isArray(parsed.prune) ? parsed.prune : [];
  for (const entry of prune) {
    if (!entry?.package) throw new Error(`prune 条目缺 package：${JSON.stringify(entry)}`);
    if (!entry?.why) throw new Error(`prune 条目 ${entry.package} 缺 why（要说清 facet 为什么不需要它）`);
  }
  return { ...parsed, prune };
}

/** 离线检查：名单里的包不能出现在闭包的**直接**引用里。 */
export function check(manifest, closure) {
  const violations = [];
  for (const entry of manifest.prune) {
    const refs = closure.bare[entry.package];
    if (refs?.length) violations.push({ package: entry.package, referencedBy: refs.slice(0, 3) });
  }
  return { ok: violations.length === 0, violations, closureBareCount: Object.keys(closure.bare).length, pruneCount: manifest.prune.length };
}

/** 构建期执行：传递闭包保护下真删，并返回删了哪些、省了多少。 */
export function apply(manifest, closure, { app = "/app", dryRun = false, log = () => {} } = {}) {
  const modulesDir = path.join(app, "node_modules");
  const keep = new Set(Object.keys(closure.bare));
  // 传递闭包：被闭包直接引用的包，它们声明依赖的包也要留（只在 node_modules 里有的算）。
  const queue = [...keep];
  while (queue.length) {
    const name = queue.pop();
    const dir = path.join(modulesDir, name);
    for (const dep of declaredDeps(dir)) {
      if (keep.has(dep)) continue;
      if (!fs.existsSync(path.join(modulesDir, dep))) continue;
      keep.add(dep);
      queue.push(dep);
    }
  }

  const removed = [];
  const skipped = [];
  let freedKB = 0;
  for (const entry of manifest.prune) {
    const dir = path.join(modulesDir, entry.package);
    if (!fs.existsSync(dir)) {
      skipped.push({ package: entry.package, reason: "未安装（无需删）" });
      continue;
    }
    if (keep.has(entry.package)) {
      skipped.push({ package: entry.package, reason: "仍在闭包/传递闭包里，保留" });
      continue;
    }
    let sizeKB = 0;
    const walk = (p) => {
      let stat;
      try {
        stat = fs.lstatSync(p);
      } catch {
        return;
      }
      if (stat.isDirectory()) {
        for (const name of fs.readdirSync(p)) walk(path.join(p, name));
        return;
      }
      sizeKB += stat.size / 1024;
    };
    walk(dir);
    if (!dryRun) fs.rmSync(dir, { recursive: true, force: true });
    freedKB += sizeKB;
    removed.push({ package: entry.package, mb: Math.round(sizeKB / 1024) });
    log(`[prune] ${dryRun ? "(dry-run) " : ""}删 ${entry.package} 约 ${Math.round(sizeKB / 1024)}MB`);
  }
  for (const s of skipped) log(`[prune] 跳过 ${s.package}：${s.reason}`);
  return { removed, skipped, freedMB: Math.round(freedKB / 1024), keepCount: keep.size };
}

async function main(argv) {
  const args = new Set(argv);
  const get = (flag, fallback) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : fallback;
  };
  const repo = path.resolve(get("--repo", process.cwd()));
  const manifestPath = path.resolve(get("--manifest", path.join(repo, "facet-image-prune.json")));
  const entry = get("--entry", "facet/index.js");
  const manifest = loadManifest(manifestPath);
  const closure = analyzeClosure(entry, { repo });

  if (args.has("--apply")) {
    const app = get("--app", "/app");
    const result = apply(manifest, closure, { app, dryRun: args.has("--dry-run"), log: (line) => console.log(line) });
    console.log(JSON.stringify({ schema: "facet-image-prune-report/1", mode: "apply", app, closureBare: Object.keys(closure.bare).length, ...result }, null, 2));
    return 0;
  }

  const result = check(manifest, closure);
  if (!result.ok) {
    for (const v of result.violations) {
      console.error(`[prune] ✘ ${v.package} 在 pruning 名单里，但闭包直接引用了它：${v.referencedBy.join(", ")}`);
    }
    console.error("[prune] 名单与代码不一致：要么把它从名单里删掉，要么把引用它的路径从 facet 闭包里摘掉。");
    return 1;
  }
  console.log(`[prune] ✔ 名单 ${result.pruneCount} 项，闭包裸包 ${result.closureBareCount} 个，无冲突`);
  return 0;
}

if (process.argv[1] && process.argv[1].endsWith("facet-image-prune.mjs")) {
  process.exitCode = await main(process.argv.slice(2));
}
