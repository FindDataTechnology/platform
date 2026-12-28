#!/usr/bin/env node
// ── 全领域解决方案接入同步：把真实业务路由合并进 rbac/services/<service>.json ─────
//
// 用法：
//   node scripts/rbac-domain-sweep.mjs --repos-root <repos-root>
//   node scripts/rbac-domain-sweep.mjs --service lex --repos-root <repos-root>
//   node scripts/rbac-domain-sweep.mjs --repos-root <repos-root> --allow-missing-repos
//   （默认 repos-root 取 RBAC_REPOS_ROOT 或仓库上级目录；--sources-file / --services-dir 可覆盖路径；
//     --allow-missing-repos：本机未检出的仓只告警跳过，保留其现有清单，不阻断其余仓合并）
//
// 规则：
//   · 扫描 rbac/onboarding-sources.json 里声明的仓/目录/路由文件；
//   · 已存在的动作（METHOD + path 相同）保留原 name/title/kind，不覆盖人工语义；
//   · 只补路由：既有动作不删除，已切 enforce 的 mode/rollout/identity/guard/upstream 原样保留，复跑幂等；
//   · 新路由补动作（默认 viewer=读、operator=非删除写、admin=*），写面默认 deny；
//   · 所有清单写完后立刻用 validateServiceManifest 校验，任何一条不合法即非零退出。

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { scanRepoRoutes } from "../lib/rbac-route-scan.js";
import { validateServiceManifest, normalizeManifestPath } from "../lib/rbac-service-manifest.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const WRITE_GLOBS = new Set([".py", ".js", ".mjs"]);

function parseArgs(argv) {
  const out = {
    reposRoot: process.env.RBAC_REPOS_ROOT || path.resolve(ROOT, ".."),
    service: null,
    dryRun: false,
    allowMissingRepos: false,
    sourcesFile: path.join(ROOT, "rbac", "onboarding-sources.json"),
    servicesDir: path.join(ROOT, "rbac", "services"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--repos-root") out.reposRoot = argv[++i];
    else if (a === "--service") out.service = argv[++i];
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--allow-missing-repos") out.allowMissingRepos = true;
    else if (a === "--sources-file") out.sourcesFile = path.resolve(argv[++i]);
    else if (a === "--services-dir") out.servicesDir = path.resolve(argv[++i]);
  }
  return out;
}

function discoverRouteFiles(repoRoot, roots, framework) {
  const files = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "__pycache__") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (["tests", "test", "scripts"].includes(entry.name)) continue;
        walk(full);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name);
        if (!WRITE_GLOBS.has(ext)) continue;
        if (framework === "fastapi" && ext !== ".py") continue;
        const source = fs.readFileSync(full, "utf8");
        const looksLikeRoutes =
          framework === "fastapi"
            ? /@\w+\.(get|post|put|patch|delete)\(/.test(source)
            : /\b(?:app|router)\.(get|post|put|patch|delete)\(\s*["'`]/.test(source);
        if (looksLikeRoutes) files.push(path.relative(repoRoot, full).split(path.sep).join("/"));
      }
    }
  };
  for (const r of roots) walk(path.resolve(repoRoot, r));
  return files.sort();
}

function kindForMethod(method) {
  switch (method) {
    case "GET":
      return "read";
    case "DELETE":
      return "delete";
    case "PUT":
    case "PATCH":
      return "update";
    default:
      return "create";
  }
}

function slugFor(method, routePath, used) {
  const raw = `${method}-${routePath}`
    .toLowerCase()
    .replace(/\{[^}]+\}/g, (m) => m.slice(1, -1))
    .replace(/:([a-z0-9_]+)/g, "$1")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let base = raw || "route";
  if (!/^[a-z]/.test(base)) base = `r-${base}`;
  if (base.length < 2) base = `${base}-x`;
  if (base.length > 39) {
    const hash = crypto.createHash("sha1").update(`${method} ${routePath}`).digest("hex").slice(0, 6);
    base = `${base.slice(0, 30).replace(/-+$/g, "")}-${hash}`;
  }
  let name = base;
  let i = 2;
  while (used.has(name)) {
    const hash = crypto.createHash("sha1").update(`${method} ${routePath} #${i}`).digest("hex").slice(0, 6);
    const prefix = base.slice(0, Math.min(base.length, 30)).replace(/-+$/g, "");
    name = `${prefix}-${hash}`;
    i += 1;
  }
  used.add(name);
  return name;
}

function isViewerRole(roleId) {
  return /viewer|reader|read-only|readonly|auditor|observer/i.test(roleId);
}

function routeKey(a) {
  // `{id}` 与 `:id` 是同一路径参数契约；合并时按同一路由识别，避免复跑把既有动作当成新路由
  // 追加后触发「只差参数名」校验错误。
  const p = normalizeManifestPath(a.path).replace(/\{([^}]+)\}/g, ":$1");
  return `${String(a.method ?? "").toUpperCase()} ${p}`;
}

function mergeManifest(spec, existing, scannedRoutes) {
  const existingActions = Array.isArray(existing?.actions) ? existing.actions : [];
  const existingByRoute = new Map();
  const usedNames = new Set();
  for (const a of existingActions) {
    const key = routeKey(a);
    if (!existingByRoute.has(key)) existingByRoute.set(key, a);
    if (typeof a.name === "string") usedNames.add(a.name);
  }
  const actions = [];
  const scannedKeys = new Set();
  for (const route of scannedRoutes) {
    const key = routeKey(route);
    if (scannedKeys.has(key)) continue;
    scannedKeys.add(key);
    const prev = existingByRoute.get(key);
    if (prev) {
      actions.push(prev);
      continue;
    }
    actions.push({
      name: slugFor(route.method, route.path, usedNames),
      title: `${route.method} ${route.path}`,
      kind: kindForMethod(route.method),
      method: route.method,
      path: normalizeManifestPath(route.path),
    });
  }
  // 「只补路由」：源码里这次没扫到的既有动作也不丢弃，保留人工语义（check 会以 stale 警告提示漂移）。
  for (const a of existingActions) {
    if (!scannedKeys.has(routeKey(a))) actions.push(a);
  }
  const actionByName = new Map(actions.map((a) => [a.name, a]));
  const generated = actions.filter((a) => !existingByRoute.has(routeKey(a)));
  const existingRoles = existing?.roles ?? [];
  const roles = [];
  if (existingRoles.length > 0) {
    for (const role of existingRoles) {
      if (role.actions.includes("*")) {
        roles.push({ ...role, actions: ["*"] });
        continue;
      }
      const kept = [];
      const seen = new Set();
      for (const n of role.actions) {
        if (actionByName.has(n) && !seen.has(n)) {
          kept.push(n);
          seen.add(n);
        }
      }
      for (const a of generated) {
        const allow = isViewerRole(role.id) ? a.kind === "read" : a.kind !== "delete";
        if (allow && !seen.has(a.name)) {
          kept.push(a.name);
          seen.add(a.name);
        }
      }
      roles.push({ ...role, actions: kept });
    }
  } else {
    const reads = actions.filter((a) => a.kind === "read").map((a) => a.name);
    const nonDelete = actions.filter((a) => a.kind !== "delete").map((a) => a.name);
    roles.push(
      { id: "viewer", title: "只读", actions: reads },
      { id: "operator", title: "操作员（不可删除）", actions: nonDelete },
      { id: "admin", title: "管理员", actions: ["*"] },
    );
  }

  const scan = {
    repo: spec.repo,
    files: spec._files,
    framework: spec.framework,
  };
  if (spec.prefix) scan.prefix = spec.prefix;
  if (spec.prefixMode) scan.prefixMode = spec.prefixMode;
  if (Array.isArray(spec.exclude) && spec.exclude.length > 0) scan.exclude = spec.exclude;
  if (Array.isArray(existing?.scan?.ignoreWrites) && existing.scan.ignoreWrites.length > 0) {
    scan.ignoreWrites = existing.scan.ignoreWrites;
  }

  // 复跑不能把已切 enforce 的清单降级回 shadow，也不能丢人工设置的 rollout/identity/guard/upstream。
  const mode = existing?.mode ?? "shadow";
  const rollout = existing?.rollout ?? { stage: mode, since: "2026-12-25", target: "enforce" };
  const identity = existing?.identity ?? { require: false, audience: spec.service };
  const kind = existing?.kind ?? "external";
  const guard = existing?.guard ?? { unmatched: "deny" };
  const upstream = existing?.upstream ?? { baseUrlEnv: spec.baseUrlEnv, repo: spec.repo };

  return {
    schema: "rbac-service/v1",
    service: spec.service,
    title: spec.title,
    description: spec.description,
    domain: spec.domain,
    kind,
    owner: spec.owner,
    mode,
    rollout,
    identity,
    upstream,
    guard,
    scan,
    actions,
    roles,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = JSON.parse(fs.readFileSync(args.sourcesFile, "utf8"));
  const specs = config.services.filter((s) => !args.service || s.service === args.service);
  let failed = 0;
  for (const spec of specs) {
    const repoRoot = path.resolve(args.reposRoot, spec.repo);
    const manifestPath = path.join(args.servicesDir, `${spec.service}.json`);
    if (!fs.existsSync(repoRoot)) {
      if (args.allowMissingRepos && fs.existsSync(manifestPath)) {
        console.warn(`[${spec.service}] 跳过：仓不存在 ${repoRoot}（保留现有清单）`);
        continue;
      }
      console.error(`[${spec.service}] 跳过：仓不存在 ${repoRoot}`);
      failed += 1;
      continue;
    }
    const files = Array.isArray(spec.files) && spec.files.length > 0 ? spec.files : discoverRouteFiles(repoRoot, spec.roots ?? ["."], spec.framework);
    if (files.length === 0) {
      console.error(`[${spec.service}] 跳过：未发现路由文件（${spec.repo}）`);
      failed += 1;
      continue;
    }
    const withFiles = { ...spec, _files: files };
    const { routes, missingFiles } = scanRepoRoutes(repoRoot, {
      repo: spec.repo,
      files,
      framework: spec.framework,
      prefix: spec.prefix,
      prefixMode: spec.prefixMode,
      exclude: spec.exclude,
    });
    if (missingFiles.length > 0) {
      console.error(`[${spec.service}] 缺少源码文件：${missingFiles.join(", ")}`);
      failed += 1;
      continue;
    }
    const existing = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : null;
    const manifest = mergeManifest(withFiles, existing, routes);
    const check = validateServiceManifest(manifest);
    if (!check.ok) {
      console.error(`[${spec.service}] 清单校验失败：\n  - ${check.errors.join("\n  - ")}`);
      failed += 1;
      continue;
    }
    if (!args.dryRun) {
      fs.mkdirSync(args.servicesDir, { recursive: true });
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    }
    console.log(
      `[${spec.service}] routes=${routes.length} actions=${manifest.actions.length} writes=${manifest.actions.filter((a) => a.kind !== "read").length} files=${files.length}${args.dryRun ? " (dry-run)" : ""}`,
    );
  }
  if (failed > 0) process.exit(1);
}

main();