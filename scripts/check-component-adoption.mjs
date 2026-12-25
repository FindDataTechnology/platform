#!/usr/bin/env node
// 全系统接入清单校验（component-library-base-ui 5.1）。
//
//   node scripts/check-component-adoption.mjs --self-check
//   node scripts/check-component-adoption.mjs --root <workspace>
//   node scripts/check-component-adoption.mjs --root <dir> --inventory <json> --json
//
// 判据：
//   1) 清单形状：必填字段、类型、path 唯一、status/stack 枚举、adopted 不能只是 planned 哨兵；
//   2) 计数：18 系统 = react 13 + astro 5；status adopted 2 / pilot 2 / planned 14；
//   3) --root 对拍：磁盘上发现但清单未登记 → missing-on-inventory；
//      清单登记但磁盘没有 → missing-on-disk；栈不一致 → stack-mismatch。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..");
export const DEFAULT_INVENTORY = path.join(REPO_ROOT, "docs", "component-library-adoption.json");

const REQUIRED = ["repo", "path", "stack", "framework", "tailwind", "status", "owner", "sentinel"];
const STACKS = new Set(["react", "astro"]);
const STATUSES = new Set(["adopted", "pilot", "planned"]);
const EXPECTED = {
  total: 18,
  react: 13,
  astro: 5,
  status: { adopted: 2, pilot: 2, planned: 14 },
};
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".worktrees",
  "dist",
  "dist-opensource",
  "build",
  "coverage",
  ".next",
  ".astro",
]);

const violation = (code, subject, message) => ({ code, subject, message });

/** 清单本体校验（不读磁盘），返回 { violations, counts }。 */
export function validateInventory(data) {
  const violations = [];
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { violations: [violation("bad-inventory", "inventory", "清单必须是 JSON 对象")], counts: null };
  }
  if (!Array.isArray(data.systems)) {
    return { violations: [violation("bad-inventory", "systems", "systems 必须是数组")], counts: null };
  }

  const seenPaths = new Set();
  const stack = { react: 0, astro: 0 };
  const status = { adopted: 0, pilot: 0, planned: 0 };

  for (const [i, item] of data.systems.entries()) {
    const subject = item && typeof item.path === "string" && item.path ? item.path : `systems[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      violations.push(violation("bad-entry", subject, "条目必须是对象"));
      continue;
    }
    for (const key of REQUIRED) {
      if (!(key in item)) violations.push(violation("missing-field", subject, `缺字段 ${key}`));
    }
    if (typeof item.repo !== "string" || !item.repo.trim()) {
      violations.push(violation("bad-field", subject, "repo 必须是非空字符串"));
    }
    if (typeof item.path !== "string" || !item.path.trim()) {
      violations.push(violation("bad-field", subject, "path 必须是非空字符串"));
    } else {
      const normalized = item.path.replace(/\\/g, "/").replace(/\/+$/, "");
      if (normalized.startsWith("/") || normalized.includes("..")) {
        violations.push(violation("bad-path", subject, "path 必须是 finddata 下的相对路径（不得绝对路径或 ..）"));
      }
      if (normalized !== item.path) {
        violations.push(violation("bad-path", subject, `path 不得带尾部斜杠：${item.path}`));
      }
      if (seenPaths.has(item.path)) {
        violations.push(violation("duplicate-path", subject, "同一系统路径重复登记"));
      }
      seenPaths.add(item.path);
      if (typeof item.repo === "string" && item.path && !item.path.startsWith(`${item.repo}/`) && item.path !== item.repo) {
        violations.push(violation("repo-path-mismatch", subject, `repo=${item.repo} 不是 path 的第一段`));
      }
    }
    if (typeof item.stack === "string") {
      if (!STACKS.has(item.stack)) {
        violations.push(violation("bad-stack", subject, `stack=${item.stack} 不在允许值 react/astro`));
      } else {
        stack[item.stack]++;
      }
    }
    if (typeof item.status === "string") {
      if (!STATUSES.has(item.status)) {
        violations.push(violation("bad-status", subject, `status=${item.status} 不在允许值 adopted/pilot/planned`));
      } else {
        status[item.status]++;
        if (item.status === "adopted") {
          if (typeof item.sentinel !== "string" || !item.sentinel.trim() || item.sentinel.startsWith("planned:")) {
            violations.push(violation("adopted-without-real-sentinel", subject, "adopted 条目必须有已落地哨兵，不能是 planned/空"));
          }
        }
      }
    }
    if (typeof item.tailwind !== "boolean") {
      violations.push(violation("bad-field", subject, "tailwind 必须是 boolean"));
    }
    for (const key of ["framework", "owner", "sentinel"]) {
      if (typeof item[key] !== "string" || !item[key].trim()) {
        violations.push(violation("bad-field", subject, `${key} 必须是非空字符串`));
      }
    }
  }

  const total = data.systems.length;
  if (total !== EXPECTED.total) {
    violations.push(violation("count-drift", "systems", `系统总数 ${total} ≠ ${EXPECTED.total}`));
  }
  if (stack.react !== EXPECTED.react) {
    violations.push(violation("count-drift", "react", `React 系统数 ${stack.react} ≠ ${EXPECTED.react}`));
  }
  if (stack.astro !== EXPECTED.astro) {
    violations.push(violation("count-drift", "astro", `Astro 系统数 ${stack.astro} ≠ ${EXPECTED.astro}`));
  }
  for (const key of Object.keys(EXPECTED.status)) {
    if (status[key] !== EXPECTED.status[key]) {
      violations.push(violation("count-drift", `status.${key}`, `${key} 数 ${status[key]} ≠ ${EXPECTED.status[key]}`));
    }
  }
  return { violations, counts: { total, react: stack.react, astro: stack.astro, status } };
}

function readDeps(pkgFile) {
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"));
    return { pkg, deps: { ...pkg.dependencies, ...pkg.devDependencies } };
  } catch {
    return null;
  }
}

/**
 * 从工作区根发现内部 React/Astro 系统：
 *   - Astro：package.json 依赖 astro（5 个站点仓为仓根 package.json）；
 *   - React：依赖 react，且应用目录名为 web / frontend / *-web（Depth ≤ 2，排除工作树/副本/构建目录）。
 */
export function discoverSystems(root) {
  const found = [];
  const classify = (absDir, relPath) => {
    const pkgFile = path.join(absDir, "package.json");
    if (!fs.existsSync(pkgFile)) return;
    const info = readDeps(pkgFile);
    if (!info) return;
    const deps = info.deps ?? {};
    const base = path.basename(absDir);
    let stack = null;
    if (deps.astro) stack = "astro";
    else if (deps.react && (base === "web" || base === "frontend" || base.endsWith("-web"))) stack = "react";
    if (!stack) return;
    if (relPath === "paas/facet/web") stack = "react";
    found.push({ path: relPath, stack, repo: relPath.split("/")[0] });
  };

  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const name = ent.name;
    if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
    if (/^(paas-|morning-brief)/.test(name) || /-wt($|-)/.test(name)) continue;
    const repoAbs = path.join(root, name);
    classify(repoAbs, name);
    const stack = [{ dir: repoAbs, rel: name, depth: 0 }];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (cur.depth >= 2) continue;
      let kids = [];
      try {
        kids = fs.readdirSync(cur.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const kid of kids) {
        if (!kid.isDirectory()) continue;
        if (kid.name.startsWith(".") || SKIP_DIRS.has(kid.name)) continue;
        const childRel = `${cur.rel}/${kid.name}`;
        const childAbs = path.join(cur.dir, kid.name);
        classify(childAbs, childRel);
        stack.push({ dir: childAbs, rel: childRel, depth: cur.depth + 1 });
      }
    }
  }
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

/** 清单与真实工作区对拍。 */
export function checkRoot(data, root) {
  const violations = [];
  if (!fs.existsSync(root)) {
    return [violation("root-missing", root, "工作区根不存在")];
  }
  const disk = discoverSystems(root);
  const diskByPath = new Map(disk.map((s) => [s.path, s]));
  const inventory = new Map((data.systems ?? []).map((s) => [s.path, s]));
  for (const ds of disk) {
    if (!inventory.has(ds.path)) {
      violations.push(
        violation("missing-on-inventory", ds.path, `磁盘上有系统 ${ds.path}，清单未登记`)
      );
    }
  }
  for (const [p, item] of inventory) {
    const ds = diskByPath.get(p);
    if (!ds) {
      violations.push(violation("missing-on-disk", p, `清单登记的系统在磁盘找不到：${p}`));
      continue;
    }
    if (ds.stack !== item.stack) {
      violations.push(
        violation("stack-mismatch", p, `清单登记 ${item.stack}，磁盘实际 ${ds.stack}`)
      );
    }
  }
  return violations;
}

function render(code, subject, message) {
  return `  ✗ [${code}] ${subject} — ${message}`;
}

function main() {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : null;
  };
  const inventoryPath = flag("inventory") ?? DEFAULT_INVENTORY;
  const root = flag("root");
  const json = args.includes("--json");

  let data;
  try {
    data = JSON.parse(fs.readFileSync(inventoryPath, "utf8"));
  } catch (err) {
    console.error(`adoption 红：读不到清单 ${inventoryPath}：${err.message}`);
    process.exit(1);
  }
  const self = validateInventory(data);
  const violations = [...self.violations];
  if (root) violations.push(...checkRoot(data, root));

  if (json) {
    console.log(JSON.stringify({ ok: violations.length === 0, counts: self.counts, violations }, null, 2));
    process.exit(violations.length === 0 ? 0 : 1);
  }
  if (violations.length > 0) {
    console.error(violations.map((v) => render(v.code, v.subject, v.message)).join("\n"));
    console.error(`\nadoption 红：${violations.length} 条违规（清单 ${inventoryPath}${root ? `，对拍根 ${root}` : ""}）`);
    process.exit(1);
  }
  const c = self.counts;
  console.log(
    `adoption 绿：systems ${c.total} = react ${c.react} + astro ${c.astro}，` +
      `status adopted ${c.status.adopted} / pilot ${c.status.pilot} / planned ${c.status.planned}` +
      (root ? `；与磁盘对拍一致（${root}）` : "")
  );
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();