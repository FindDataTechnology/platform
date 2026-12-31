// ── 内部系统构建/维护期合规扫描：真实路由 × 服务接入清单 ─────────────────────
//
// 目的：让「按规则构建维护内部系统」不靠自觉。CI / 提交前跑 rbac-onboarding check：
//   · 扫仓内 FastAPI / Express 路由；
//   · 任何写方法（POST/PUT/PATCH/DELETE）不在清单 actions 里 → 红；
//   · 清单声明了仓内不存在的路由 → 警告（漂移提醒）；
//   · GET 未声明只警告（读面可分批接入，但写面必须一步到位）。
//
// 纯函数读源码，不起服务、不碰 DB。

import fs from "node:fs";
import path from "node:path";
import { matchManifestRoute, normalizeManifestPath } from "./rbac-service-manifest.js";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function normPattern(p) {
  return normalizeManifestPath(String(p ?? ""));
}

function extractRouterPrefixes(source) {
  const prefixes = new Map();
  for (const m of source.matchAll(/(\w+)\s*=\s*APIRouter\(/g)) {
    let i = (m.index ?? 0) + m[0].length;
    let depth = 1;
    while (i < source.length && depth > 0) {
      const ch = source[i];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      i += 1;
    }
    const call = source.slice((m.index ?? 0) + m[0].length, i - 1);
    const pm = call.match(/prefix\s*=\s*["']([^"']+)["']/);
    if (pm) prefixes.set(m[1], normPattern(pm[1]));
  }
  return prefixes;
}

function withRouterPrefix(prefix, rawPath) {
  if (!prefix) return rawPath;
  const p = normPattern(rawPath);
  if (p === prefix || p.startsWith(`${prefix}/`)) return p;
  return normPattern(`${prefix}${p.startsWith("/") ? p : `/${p}`}`);
}

/** 从 FastAPI 源码提取 (METHOD, path) 列表；支持 @app/@router、APIRouter(prefix=...) 与 api_route(methods=[...])。 */
export function scanFastapiSource(source) {
  const src = String(source ?? "");
  const prefixes = extractRouterPrefixes(src);
  const out = [];
  const simple = /@(\w+)\.(get|post|put|patch|delete)\(\s*["']([^"']+)["']/g;
  for (const m of src.matchAll(simple)) {
    const prefix = m[1] === "app" ? null : prefixes.get(m[1]);
    out.push({ method: m[2].toUpperCase(), path: withRouterPrefix(prefix, m[3]) });
  }
  const multi = /@(\w+)\.api_route\(\s*["']([^"']+)["']\s*,([^)]*)\)/gs;
  for (const m of src.matchAll(multi)) {
    const prefix = m[1] === "app" ? null : prefixes.get(m[1]);
    const routePath = withRouterPrefix(prefix, m[2]);
    const methods = [...m[3].matchAll(/["'](GET|POST|PUT|PATCH|DELETE)["']/gi)].map((x) => x[1].toUpperCase());
    for (const method of methods) out.push({ method, path: routePath });
  }
  return dedupe(out);
}

function normalizeExpressRoutePath(raw) {
  return normPattern(
    String(raw ?? "")
      // Express 带正则/通配参数（如 :id(*)）不是清单合法路径，转成 {id}；
      // 普通 :id 保持原样，清单编译路由模板同时支持 :id 与 {id}。
      .replace(/:([A-Za-z_][A-Za-z0-9_]*)\([^)]*\)/g, "{$1}")
      .replace(/\*/g, "{wildcard}"),
  );
}

/** 从 Express 源码提取 (METHOD, path) 列表；忽略 app.use 中间件挂载。 */
export function scanExpressSource(source) {
  const out = [];
  const re = /(?:^|[^\w.])(?:app|router)\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/gm;
  for (const m of String(source ?? "").matchAll(re)) {
    out.push({ method: m[1].toUpperCase(), path: normalizeExpressRoutePath(m[2]) });
  }
  return dedupe(out);
}

function dedupe(routes) {
  const seen = new Set();
  const out = [];
  for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

function patternToRegex(pattern) {
  const escaped = String(pattern)
    .split("*")
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`);
}

function pathMatchesPattern(pathname, pattern) {
  if (pattern.includes("*")) return patternToRegex(pattern).test(pathname);
  return pathname === normPattern(pattern) || pathname.startsWith(`${normPattern(pattern)}/`);
}

/** 依 scan 配置读仓内源码并返回过滤后的路由清单。 */
export function scanRepoRoutes(repoRoot, scan = {}) {
  const files = Array.isArray(scan.files) ? scan.files : [];
  const framework = scan.framework;
  const prefix = scan.prefix ? normPattern(scan.prefix) : null;
  const prefixMode = scan.prefixMode ?? "framework";
  const excludes = Array.isArray(scan.exclude) ? scan.exclude.map(normPattern) : [];
  const routes = [];
  const missingFiles = [];
  for (const rel of files) {
    const file = path.resolve(repoRoot, rel);
    if (!file.startsWith(path.resolve(repoRoot))) {
      missingFiles.push(rel);
      continue;
    }
    if (!fs.existsSync(file)) {
      missingFiles.push(rel);
      continue;
    }
    const source = fs.readFileSync(file, "utf8");
    const found = framework === "fastapi" ? scanFastapiSource(source) : scanExpressSource(source);
    for (const r of found) {
      // FastAPI 装饰器路径通常已含完整前缀（app 根上的 /health 等探针不补前缀）；
      // Express 挂在 router 上的路径是相对的，此时把 scan.prefix 补到前面
      // （如 /outcomes/rule-review → /api/acp-chat/outcomes/rule-review）。
      const hasPrefix = prefix && (r.path === prefix || r.path.startsWith(`${prefix}/`));
      const needsPrefix =
        prefix && !hasPrefix && (framework !== "fastapi" || prefixMode === "all");
      const fullPath = needsPrefix
        ? normPattern(`${prefix}${r.path.startsWith("/") ? r.path : `/${r.path}`}`)
        : r.path;
      if (prefix && !pathMatchesPattern(fullPath, prefix)) continue;
      if (excludes.some((ex) => pathMatchesPattern(fullPath, ex) || pathMatchesPattern(r.path, ex))) continue;
      routes.push({ ...r, path: fullPath, file: rel });
    }
  }
  return { routes: dedupe(routes), missingFiles };
}

/**
 * 对照清单检查路由覆盖。
 * @returns {{ok:boolean, errors:string[], warnings:string[], covered:number, uncoveredWrites:Array, uncoveredReads:Array, staleActions:Array}}
 */
export function checkManifestCoverage(manifest, scannedRoutes) {
  const errors = [];
  const warnings = [];
  const routes = Array.isArray(scannedRoutes) ? scannedRoutes : [];
  const ignore = new Set((manifest.scan?.ignoreWrites ?? []).map((s) => s.replace(/\s+/g, " ").trim().toUpperCase()));
  const uncoveredWrites = [];
  const uncoveredReads = [];
  const matchedActionNames = new Set();

  for (const route of routes) {
    const key = `${route.method} ${normPattern(route.path)}`;
    const match = matchManifestRoute(manifest, route.method, route.path);
    if (match) {
      matchedActionNames.add(match.name);
      continue;
    }
    if (WRITE_METHODS.has(route.method)) {
      if (ignore.has(key)) {
        warnings.push(`写路由按 ignoreWrites 豁免：${key}`);
        continue;
      }
      uncoveredWrites.push(key);
      errors.push(`写路由未在清单声明：${key}${route.file ? `（${route.file}）` : ""}`);
    } else {
      uncoveredReads.push(key);
      warnings.push(`读路由未在清单声明：${key}`);
    }
  }

  const staleActions = [];
  for (const a of manifest.actions ?? []) {
    if (!matchedActionNames.has(a.name)) {
      staleActions.push(`${a.method} ${a.path} (${a.name})`);
      warnings.push(`清单动作在扫描源码里找不到对应路由：${a.method} ${a.path} (${a.name})`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    covered: matchedActionNames.size,
    uncoveredWrites,
    uncoveredReads,
    staleActions,
  };
}
