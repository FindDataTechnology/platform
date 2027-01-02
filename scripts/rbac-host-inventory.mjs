#!/usr/bin/env node
// ── 宿主路由入清单盘点（facet / platform 自身 HTTP 路由 × 规范动作目录）─────────
//
// 解决「宿主 facet/platform 自身路由逐服务入清单」缺盘点基线的问题：
//   · 静态扫描 facet/ 与 server/ 的 Express 路由（不启服务、不碰 DB）；
//   · 解析同文件内的 app.use("<prefix>", routerVar) 挂载前缀；
//   · 按服务分组统计读/写数量，并对照 lib/rbac-wire.js 的规范业务动作目录，
//     标出哪些写路由已有 `api:<service>/<action>` 映射、哪些还缺。
//
// 用法：
//   node scripts/rbac-host-inventory.mjs
//   node scripts/rbac-host-inventory.mjs --json
//   node scripts/rbac-host-inventory.mjs --service /api/packs
//
// 说明：这是只读盘点，不修改清单/中间件，也不作为 CI 硬门；入清单按盘点结果
// 逐服务进行（写路由先入，读路由后入）。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { matchBusinessRoute } from "../lib/rbac-wire.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const SKIP_DIRS = new Set(["node_modules", "web", "dist", "test", "tests", "archive", ".git"]);

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(entry)) out.push(...walk(full));
    } else if (entry.endsWith(".js") && !entry.includes(".test.")) {
      out.push(full);
    }
  }
  return out;
}

function normPath(raw) {
  return String(raw ?? "")
    .replace(/:([A-Za-z_][A-Za-z0-9_]*)\([^)]*\)/g, "{$1}")
    .replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, "{$1}")
    .replace(/\*/g, "{wildcard}")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "") || "/";
}

function joinPrefix(prefix, p) {
  if (!prefix) return p;
  if (p === prefix || p.startsWith(`${prefix}/`)) return p;
  return `${prefix}${p.startsWith("/") ? p : `/${p}`}`;
}

/** 提取一个文件里的路由；同文件的 router 变量按 app.use 前缀补全。 */
export function extractFileRoutes(file) {
  const source = fs.readFileSync(file, "utf8");
  const mounts = new Map();
  // 同文件固定前缀挂载：app.use("/api/x", [guard,] routerVar)
  for (const m of source.matchAll(/\.use\(\s*["']([^"']+)["']\s*,\s*(?:[^,()]+,\s*)?([A-Za-z_$][\w$]*)\s*\)/g)) {
    mounts.set(m[2], normPath(m[1]));
  }
  // 工厂注册函数的默认挂载：function registerX(app, ctx, { mount = "/api/x" }) / createX(...)
  // 以及其函数体内的 app.use(mount, [guard,] routerVar)（server/routes/fleets.js 等）。
  const mountDefaults = [];
  for (const m of source.matchAll(/\{\s*mount\s*=\s*["']([^"']+)["']/g)) mountDefaults.push(normPath(m[1]));
  if (mountDefaults.length > 0) {
    for (const m of source.matchAll(/\.use\(\s*mount\s*,\s*(?:[^,()]+,\s*)?([A-Za-z_$][\w$]*)\s*\)/g)) {
      if (!mounts.has(m[1])) mounts.set(m[1], mountDefaults[0]);
    }
  }
  // 同文件字符串常量（bot-relay 的 RELAY_PREFIX 等）：展开 ${NAME} 再判定是否可解析。
  const consts = new Map();
  for (const m of source.matchAll(/(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*["']([^"']+)["']/g)) consts.set(m[1], m[2]);
  const expand = (text) => String(text).replace(/\$\{([A-Za-z_$][\w$]*)\}/g, (all, name) => (consts.has(name) ? consts.get(name) : all));
  // 简单 for-of 枚举：for (const gesture of ["accept","ignore"]) app.post(`...${gesture}`)
  const loopVars = new Map();
  for (const m of source.matchAll(/for\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\s*\[([^\]]+)\]\s*\)/g)) {
    const vals = [...m[2].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]);
    if (vals.length > 0) loopVars.set(m[1], vals);
  }
  const expandAll = (text) => {
    const names = [...new Set([...String(text).matchAll(/\$\{([A-Za-z_$][\w$]*)\}/g)].map((x) => x[1]))].filter((n) => loopVars.has(n));
    let out = [String(text)];
    for (const n of names) out = out.flatMap((t) => loopVars.get(n).map((v) => t.replaceAll(`\${${n}}`, v)));
    return out.map(expand);
  };
  const routes = [];
  const re = /\b([A-Za-z_$][\w$]*)\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/g;
  for (const m of source.matchAll(re)) {
    const [, target, method, rawRawPath] = m;
    if (!["app", "router"].includes(target) && !mounts.has(target)) continue;
    for (const rawPath of expandAll(rawRawPath)) {
      const prefix = target === "app" ? "" : (mounts.get(target) ?? "");
      const resolvedPath = normPath(joinPrefix(prefix, normPath(rawPath)));
      const unresolved = rawPath.includes("${") || resolvedPath.includes("${");
      routes.push({
        method: method.toUpperCase(),
        path: resolvedPath,
        file: path.relative(ROOT, file),
        mounted: Boolean(prefix) || rawPath.startsWith("/"),
        unresolved,
      });
    }
  }
  // 同文件的注册包装器：const route = (method, path, handler) => app[method](path, ...)
  // 调用形态 route("post", `${BASE}/x`, ...)；它确实注册到 app，只是不以 app.post 字面出现。
  const wrappedTargets = new Set();
  for (const m of source.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\(\s*method\s*,\s*path\b[^)]*\)\s*=>\s*app\[method\]\(\s*path\b/g)) {
    wrappedTargets.add(m[1]);
  }
  if (wrappedTargets.size > 0) {
    const wrappedRe = /\b([A-Za-z_$][\w$]*)\(\s*["'](get|post|put|patch|delete)["']\s*,\s*["'`]([^"'`]+)["'`]/g;
    for (const m of source.matchAll(wrappedRe)) {
      const [, target, method, rawRawPath] = m;
      if (!wrappedTargets.has(target)) continue;
      for (const rawPath of expandAll(rawRawPath)) {
        const resolvedPath = normPath(rawPath);
        routes.push({
          method: method.toUpperCase(),
          path: resolvedPath,
          file: path.relative(ROOT, file),
          mounted: true,
          unresolved: rawPath.includes("${") || resolvedPath.includes("${"),
        });
      }
    }
  }
  return routes;
}

export function scanHost({ dirs = ["facet", "server"], root = ROOT } = {}) {
  const seen = new Map();
  for (const dir of dirs) {
    for (const file of walk(path.join(root, dir))) {
      for (const r of extractFileRoutes(file)) {
        const key = `${r.method} ${r.path}`;
        if (!seen.has(key)) seen.set(key, r);
      }
    }
  }
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

export function serviceOf(route) {
  const segs = route.path.split("/").filter(Boolean);
  if (segs[0] === "api") return segs[1] ? `/api/${segs[1]}` : "/api";
  return "(非 /api 相对路由)";
}

function isMappedWrite(route) {
  return Boolean(matchBusinessRoute(route.method, route.path.replace(/\{[^}]+\}/g, "x")));
}

export function groupRoutes(routes) {
  const groups = new Map();
  for (const r of routes) {
    const key = serviceOf(r);
    if (!groups.has(key)) groups.set(key, { service: key, reads: 0, writes: 0, mappedWrites: 0, unmappedWrites: 0, sample: [] });
    const g = groups.get(key);
    if (WRITE_METHODS.has(r.method)) {
      g.writes += 1;
      if (isMappedWrite(r)) g.mappedWrites += 1;
      else {
        g.unmappedWrites += 1;
        if (g.sample.length < 3) g.sample.push(`${r.method} ${r.path}`);
      }
    } else g.reads += 1;
  }
  return [...groups.values()].sort((a, b) => (b.unmappedWrites - a.unmappedWrites) || (b.writes - a.writes) || (b.reads - a.reads));
}

/** 汇总扫描结果（与 groupRoutes 同口径）：total = reads + writes，writes = mappedWrites + unmappedWrites。 */
export function summarizeRoutes(routes) {
  return routes.reduce(
    (acc, r) => {
      if (WRITE_METHODS.has(r.method)) {
        acc.writes += 1;
        if (isMappedWrite(r)) acc.mappedWrites += 1;
        else acc.unmappedWrites += 1;
      } else acc.reads += 1;
      return acc;
    },
    { total: routes.length, reads: 0, writes: 0, mappedWrites: 0, unmappedWrites: 0 },
  );
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const i = args.indexOf("--service");
  const filter = i >= 0 ? args[i + 1] : null;
  let routes = scanHost();
  if (filter) routes = routes.filter((r) => serviceOf(r) === filter || r.path.startsWith(`${filter}/`) || r.path === filter);
  const groups = groupRoutes(routes);
  const totals = summarizeRoutes(routes);
  if (json) {
    console.log(JSON.stringify({ totals, groups, routes }, null, 2));
    return;
  }
  console.log(`HOST_INVENTORY total=${totals.total} reads=${totals.reads} writes=${totals.writes} mappedWrites=${totals.mappedWrites} unmappedWrites=${totals.unmappedWrites}`);
  for (const g of groups.slice(0, 30)) {
    console.log(`${g.service.padEnd(34)} read=${String(g.reads).padStart(3)} write=${String(g.writes).padStart(3)} mapped=${String(g.mappedWrites).padStart(2)} unmapped=${String(g.unmappedWrites).padStart(3)}  ${g.sample.join(" ; ")}`);
  }
  if (groups.length > 30) console.log(`… 其余 ${groups.length - 30} 组用 --json 查看`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();