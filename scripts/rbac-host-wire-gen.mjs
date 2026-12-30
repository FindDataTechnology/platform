#!/usr/bin/env node
// ── 宿主写路由 → 规范动作生成器（facet-host）────────────────────────────────
//
// 把 facet/server 的 `/api/*` 写路由批量补进 `lib/rbac-host-routes.js` 与
// `rbac/services/facet-host.json`，让 `rbacMiddleware` 能把它们记成稳定的
// `api:facet-host/<action>`（不再回退带实例 id 的 raw path）。
//
// 规则：
//   · 只收已解析挂载前缀的 `/api/*` 路由；非 /api 相对路由无法确定前缀，仍走
//     raw path 回退（由宿主路由盘点报告列出，不猜）；
//   · 控制面 `/api/rbac/*` 不进宿主写路由表（rbacMiddleware 显式豁免）；
//   · 已在 `lib/rbac-wire.js` EXPLICIT_WRITE_ROUTE_TABLE 手写映射的路由
//     （packs / acp-chat）不重复收编，保持原动作名；
//   · 动作名 = `/api/` 之后的路径段（参数段用参数名）小写连字符拼接，同一动作名
//     冲突时（同路径多方法 / 归一后碰撞）补方法后缀，超长按 39 字符预算加稳定短哈希；
//   · 生成物完全确定：同一份源码重复跑输出一致；`--check` 只校验不写盘。
//
// 用法：
//   node scripts/rbac-host-wire-gen.mjs
//   node scripts/rbac-host-wire-gen.mjs --check

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanHost } from "./rbac-host-inventory.mjs";
import { EXPLICIT_WRITE_ROUTE_TABLE } from "../lib/rbac-wire.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVICE = "facet-host";
const MAX_SLUG = 39;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const KIND_BY_METHOD = { GET: "read", POST: "create", PUT: "update", PATCH: "update", DELETE: "delete" };

function compile(pattern) {
  const parts = pattern.split("/").filter(Boolean);
  const source = parts
    .map((seg) => (seg.startsWith(":") ? `(?<${seg.slice(1)}>[^/]+)` : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return new RegExp(`^/${source}/?$`);
}

const EXPLICIT_COMPILED = EXPLICIT_WRITE_ROUTE_TABLE.map((r) => ({
  ...r,
  segments: r.pattern.split("/").filter(Boolean).length,
  regex: compile(r.pattern),
}));

/** 路由是否已被显式表收编（用具体占位值探测，与 rbac-wire.matchBusinessRoute 同口径）。 */
function matchesExplicit(method, routePath) {
  const concrete = routePath.replace(/\{[^}]+\}/g, "x");
  const segs = concrete.split("/").filter(Boolean);
  return EXPLICIT_COMPILED.some((r) => r.method === method && r.segments === segs.length && r.regex.test(concrete));
}

function normSeg(seg) {
  const raw = seg.startsWith("{") && seg.endsWith("}") ? seg.slice(1, -1) : seg;
  return String(raw)
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function shortHash(key) {
  return crypto.createHash("sha1").update(key).digest("hex").slice(0, 6);
}

/** 原始动作 slug：去掉 /api/ 前缀后各段拼接（参数段取参数名）。 */
export function baseActionSlug(routePath) {
  let slug = routePath
    .replace(/^\/api\/?/, "")
    .split("/")
    .filter(Boolean)
    .map(normSeg)
    .filter(Boolean)
    .join("-");
  if (!/^[a-z]/.test(slug)) slug = `r-${slug}`;
  return slug;
}

function fitSlug(slug, key) {
  if (slug.length <= MAX_SLUG) return slug;
  const h = shortHash(key);
  return `${slug.slice(0, MAX_SLUG - h.length - 1).replace(/-+$/g, "")}-${h}`;
}

/** 从宿主扫描结果生成确定性动作表与清单。 */
export function buildHostWire() {
  const filtered = scanHost().filter(
    (r) =>
      r.path.startsWith("/api/") &&
      !r.path.startsWith("/api/rbac") &&
      !r.unresolved &&
      !r.path.includes("${") &&
      !r.path.includes("{wildcard}") &&
      !matchesExplicit(r.method, r.path),
  );

  // 同一方法 + 同一路由形状（仅参数名不同，如 {memberId} 与 {mid}）只保留一条：
  // 规范参数名取最长的（更具描述性），保证清单校验不报「只差参数名」。
  const routeShape = (p) => p.replace(/\{[^}]+\}/g, "{}");
  const byShape = new Map();
  for (const r of filtered) {
    const key = `${r.method} ${routeShape(r.path)}`;
    if (!byShape.has(key)) byShape.set(key, []);
    byShape.get(key).push(r);
  }
  const routes = [...byShape.values()].map((group) =>
    group.sort((a, b) => b.path.length - a.path.length || a.path.localeCompare(b.path))[0],
  );

  // 1) 先按原始 slug 分组，冲突组补方法后缀（同路径多方法 / 归一碰撞）。
  const withSlug = routes.map((r) => ({ route: r, base: baseActionSlug(r.path) }));
  const byBase = new Map();
  for (const item of withSlug) {
    if (!byBase.has(item.base)) byBase.set(item.base, []);
    byBase.get(item.base).push(item);
  }
  const named = [];
  for (const item of withSlug) {
    const group = byBase.get(item.base);
    let slug = item.base;
    if (group.length > 1) slug = `${item.base}-${item.route.method.toLowerCase()}`;
    const key = `${item.route.method} ${item.route.path}`;
    // 极少数不同路径归一成同一 slug 且同方法：追加稳定短哈希，保证动作名唯一。
    if (named.some((n) => n.action === fitSlug(slug, key))) slug = `${slug}-${shortHash(key)}`;
    named.push({ ...item.route, action: fitSlug(slug, key) });
  }
  named.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));

  const actions = named.map((r) => ({
    name: r.action,
    title: `${r.method} ${r.path}`,
    kind: KIND_BY_METHOD[r.method],
    method: r.method,
    path: r.path,
  }));

  const writeRoutes = named
    .filter((r) => WRITE_METHODS.has(r.method))
    .map((r) => ({
      method: r.method,
      pattern: r.path.replace(/\{([^}]+)\}/g, ":$1"),
      service: SERVICE,
      action: r.action,
      kind: KIND_BY_METHOD[r.method],
      rbacAction: KIND_BY_METHOD[r.method],
    }));

  const readNames = actions.filter((a) => a.kind === "read").map((a) => a.name);
  const allNames = actions.map((a) => a.name);
  const manifest = {
    schema: "rbac-service/v1",
    service: SERVICE,
    title: "Facet / 壹座宿主 API（/api/* 写路由自动收编）",
    description: `宿主 facet/platform 的 /api/* 业务面：${writeRoutes.length} 条写 + ${readNames.length} 条读（写路由不含 /api/rbac 控制面与已手写映射的 acp-chat/packs，读路由含 /api/* 只读路径）；由 scripts/rbac-host-wire-gen.mjs 从源码路由确定生成，资源为 api:facet-host/<action>。`,
    domain: "facet",
    kind: "internal",
    owner: "platform",
    mode: "enforce",
    rollout: { stage: "enforce", since: "2026-12-26", target: "enforce" },
    identity: { require: true, audience: "facet" },
    upstream: { repo: "paas-tide" },
    guard: { unmatched: "deny" },
    actions,
    roles: [
      { id: "viewer", title: "只读", actions: readNames },
      { id: "operator", title: "操作员", actions: allNames },
      { id: "admin", title: "管理员", actions: ["*"] },
    ],
  };

  return { writeRoutes, manifest };
}

function renderRoutesModule(writeRoutes) {
  const lines = writeRoutes.map(
    (r) =>
      `  { method: ${JSON.stringify(r.method)}, pattern: ${JSON.stringify(r.pattern)}, service: ${JSON.stringify(r.service)}, action: ${JSON.stringify(r.action)}, kind: ${JSON.stringify(r.kind)}, rbacAction: ${JSON.stringify(r.rbacAction)} },`,
  );
  return `// AUTO-GENERATED by scripts/rbac-host-wire-gen.mjs — do not edit by hand.
// 宿主 facet/platform /api/* 写路由 → 规范动作（已排除显式映射的 acp-chat/packs、
// 控制面 /api/rbac 与无法确定前缀的非 /api 相对路由）。
// 重新生成：node scripts/rbac-host-wire-gen.mjs

export const HOST_WRITE_ROUTE_TABLE = [
${lines.join("\n")}
];
`;
}

function main() {
  const check = process.argv.includes("--check");
  const { writeRoutes, manifest } = buildHostWire();
  const files = {
    [path.join(ROOT, "lib", "rbac-host-routes.js")]: renderRoutesModule(writeRoutes),
    [path.join(ROOT, "rbac", "services", "facet-host.json")]: `${JSON.stringify(manifest, null, 2)}\n`,
  };
  let stale = 0;
  for (const [file, content] of Object.entries(files)) {
    const cur = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    if (check) {
      if (cur !== content) {
        stale += 1;
        console.error(`STALE ${path.relative(ROOT, file)}`);
      }
      continue;
    }
    fs.writeFileSync(file, content);
    console.log(`wrote ${path.relative(ROOT, file)}`);
  }
  const summary = `HOST_WIRE actions=${manifest.actions.length} writes=${writeRoutes.length} reads=${manifest.roles[0].actions.length}`;
  if (check) {
    if (stale > 0) {
      console.error(`HOST_WIRE_CHECK FAILED (${stale} stale)`);
      process.exit(1);
    }
    console.log(`HOST_WIRE_CHECK OK ${summary}`);
    return;
  }
  console.log(summary);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();