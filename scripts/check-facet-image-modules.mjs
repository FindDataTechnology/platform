#!/usr/bin/env node
// ── facet Dockerfile COPY list covers every facet module index.js imports ────
//
//   node scripts/check-facet-image-modules.mjs [--dockerfile <path>]
//
// 2026-11-21 实祸：`facet/plaza-export-schedule.js` 被 index.js import，却没进
// Dockerfile 那条**逐文件列举**的 COPY 行。镜像构建成功、平台 role 的冒烟门也绿
// ——它压根不启 facet role——而 facet 是 Recreate 策略，卷上去就地 0/1 Error：
//   ERR_MODULE_NOT_FOUND: /app/facet/plaza-export-schedule.js
// 生产因此中断数分钟。
//
// Dockerfile 那一行自己在注释里就写着这个坑（「import NOT on this list
// crashloops the facet role only」）——写下来了，但没有东西会检查它。本闸补的就是
// 那一句「没有东西会检查」。
//
// 判据：从 index.js 出发求相对 import 的闭包（facet/ 内 + 它引到的 ../gateway 等
// **不进镜像**的路径要显式列在 EXTERNAL_ALLOW 里），每一个落在 facet/ 下的模块都
// 必须在 Dockerfile 的 facet COPY 行出现。缺一个即红并点名。
//
// 退出码：0 齐全 / 1 有缺 / 2 判不出（Dockerfile 或源文件读不到）。
import fs from "node:fs";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

/** Static relative imports of a file (ESM `import ... from "..."`). */
export function relativeImports(file) {
  const src = fs.readFileSync(file, "utf8");
  const out = new Set();
  const re = /^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm;
  for (const m of src.matchAll(re)) {
    const spec = m[1];
    if (spec.startsWith(".")) out.add(spec);
  }
  return [...out];
}

/** The set of facet/ modules reachable from entry (facet-relative, posix). */
export function facetModuleClosure(entry, { repo = REPO, seen = new Set() } = {}) {
  const abs = path.resolve(repo, entry);
  if (seen.has(abs)) return seen;
  seen.add(abs);
  let imports;
  try {
    imports = relativeImports(abs);
  } catch {
    return seen;
  }
  for (const spec of imports) {
    const target = path.resolve(path.dirname(abs), spec);
    // Only follow files that live under facet/ — anything else is a dependency
    // shipped by another COPY line (gateway/, lib/, registry-bridge.js).
    const rel = path.relative(path.join(repo, "facet"), target);
    if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
      facetModuleClosure(path.relative(repo, target), { repo, seen });
    }
  }
  return seen;
}

/**
 * 整目录 COPY：`COPY --from=builder /app/facet ./facet`。
 * Dockerfile.facet（2026-12-21，facet 独立瘦身片）就是这么装的 —— 它装的是
 * **整棵 facet 树**（构建期只裁掉构建输入：web/src、web/node_modules、web/public），
 * 所以「逐文件白名单」的判据在这里不适用：没有清单可漏，目录里有什么就发什么。
 * 但整目录 COPY 并不等于「闭包一定在」：builder 里 `rm -rf` 掉的子目录同样不在片里，
 * 所以下面还要扣掉 `prunedPaths()` 覆盖到的模块。
 */
export function shipsFacetWholesale(dockerfile) {
  const src = fs.readFileSync(dockerfile, "utf8");
  return src.split("\n").some((l) => /^COPY\s.*\/app\/facet\s+\.\/facet\/?\s*$/.test(l.trim()));
}

/**
 * Build-stage deletions that can remove facet modules from the image.
 *
 * 2026-12-21 首片实测的缺陷形状：Dockerfile.facet 把 `facet/cli` 当「npm 包源码」
 * `rm -rf` 掉了，而 `facet/board-dispatch.js` 静态 import `./cli/harness-config.mjs`
 * —— 构建成功、整目录 COPY 判据也绿，直到冒烟才 ERR_MODULE_NOT_FOUND。GHA 那一步
 * 要 20 分钟才跑到，所以这条规则在本地闸里补上。
 *
 * 返回 repo 相对路径（`facet/cli` 这类）；不做 glob，只认 rm -rf 的裸参数。
 */
export function prunedPaths(dockerfile) {
  const src = fs.readFileSync(dockerfile, "utf8");
  const joined = src.replace(/\\\r?\n/g, " ");
  const out = new Set();
  for (const line of joined.split("\n")) {
    const body = line.trim();
    if (!body.startsWith("RUN ") && !body.startsWith("RUN\t")) continue;
    for (const m of body.matchAll(/\brm\s+-[a-zA-Z]*r[a-zA-Z]*f\s+([^&|;]+)/g)) {
      for (const tok of m[1].trim().split(/\s+/)) {
        if (!tok || tok.startsWith("-")) continue;
        const rel = tok.replace(/^\.\//, "").replace(/^\/app\//, "").replace(/\/+$/, "");
        if (rel && rel !== ".") out.add(rel);
      }
    }
  }
  return out;
}

/** Modules named on the Dockerfile's facet COPY line. */
export function dockerfileFacetModules(dockerfile) {
  const src = fs.readFileSync(dockerfile, "utf8");
  // The facet COPY line is the one ending in `./facet/`.
  const line = src.split("\n").find((l) => /COPY .*\/app\/facet\/.*\.\/facet\/\s*$/.test(l));
  if (!line) return null;
  return new Set(
    // .mjs counts too: facet/harness-config.mjs is a facet/index.js import, and
    // an extension-blind regex silently exempted it from the whole gate.
    [...line.matchAll(/\/app\/facet\/([A-Za-z0-9_.-]+\.m?js)/g)].map((m) => m[1]),
  );
}

const missingFrom = (repo = REPO, dockerfile = path.join(repo, "Dockerfile")) => {
  const closure = facetModuleClosure("facet/index.js", { repo });
  // 整目录 COPY 的片子（Dockerfile.facet）：闭包必然是子集，不存在「漏一个
  // 模块只在 facet role crashloop」这一类缺陷。仍然返回 closure 数字，好让
  // 日志说清楚这次判的是什么。
  if (shipsFacetWholesale(dockerfile)) {
    // 整目录 COPY 只是「不在 COPY 行漏」，builder 里 rm -rf 掉的目录同样不在片里。
    const pruned = [...prunedPaths(dockerfile)];
    const missing = [];
    for (const abs of closure) {
      const rel = path.relative(repo, abs).split(path.sep).join("/");
      if (pruned.some((p) => rel === p || rel.startsWith(`${p}/`))) missing.push(rel);
    }
    return { missing, shipped: closure.size - missing.length, closure: closure.size, wholesale: true };
  }
  const shipped = dockerfileFacetModules(dockerfile);
  if (!shipped) return null;
  // Subdirectory modules ship via a directory COPY (e.g. facet/browser-domain).
  // Only modules DIRECTLY under facet/ are named on the file-list COPY line —
  // comparing a nested module's basename against that line is a false positive
  // (basename("facet/browser-domain/broker.js") = "broker.js", which the line
  // never names).
  const dockerSrc = fs.readFileSync(dockerfile, "utf8");
  const dirShipped = (sub) => new RegExp(`COPY .*\\/app\\/facet\\/${sub}(/[A-Za-z0-9_.-]+)?\\.?w*[\\s/]`).test(dockerSrc);
  const missing = [];
  for (const abs of closure) {
    const rel = path.relative(path.join(repo, "facet"), abs).split(path.sep);
    if (rel.length > 1) {
      if (!dirShipped(rel[0])) missing.push(`facet/${rel.join("/")}`);
      continue;
    }
    if (!shipped.has(rel[0])) missing.push(rel[0]);
  }
  return { missing, shipped: shipped.size, closure: closure.size };
};

// node --test 也把本文件当入口（argv[1] 指向它），若不排除，CLI 分支会先 process.exit，
// 下面 5 条自测永远不跑（2026-12-21 实测：`node --test` 只报 1 个 pass）。
if (isEntrypoint(import.meta.url) && !process.env.NODE_TEST_CONTEXT) {
  const repo = (() => {
    const i = process.argv.indexOf("--repo");
    return i > 0 ? path.resolve(process.argv[i + 1]) : REPO;
  })();
  const dockerfile = (() => {
    const i = process.argv.indexOf("--dockerfile");
    return i > 0 ? path.resolve(process.argv[i + 1]) : path.join(repo, "Dockerfile");
  })();
  if (!fs.existsSync(dockerfile)) {
    console.log(`UNDETERMINED: ${dockerfile} not found`);
    process.exit(2);
  }
  const r = missingFrom(repo, dockerfile);
  if (!r) {
    console.log("UNDETERMINED: no facet COPY line in Dockerfile");
    process.exit(2);
  }
  if (r.missing.length) {
    console.log(`FAIL: ${r.missing.length} module(s) imported by facet/index.js are not in the image:`);
    for (const m of r.missing) console.log(`  - facet/${m}`);
    console.log("  → add them to the Dockerfile facet COPY line, or the facet role crashloops on boot");
    process.exit(1);
  }
  if (r.wholesale) {
    console.log(`OK: ${dockerfile} copies the whole facet tree (${r.closure} modules reachable from index.js, all shipped)`);
    process.exit(0);
  }
  console.log(`OK: all ${r.closure} facet modules reachable from index.js are shipped (${r.shipped} on the COPY line)`);
  process.exit(0);
}

// ── self-tests (fixtures, no repo state) ────────────────────────────────────
test("relativeImports finds only relative specifiers", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facetchk-"));
  const f = path.join(dir, "a.js");
  fs.writeFileSync(f, 'import x from "./b.js";\nimport y from "node:fs";\nimport {z} from "../gateway/z.js";\n');
  const got = relativeImports(f);
  assert.deepEqual(got.sort(), ["../gateway/z.js", "./b.js"]);
});

test("dockerfileFacetModules parses the facet COPY line", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facetchk-"));
  const df = path.join(dir, "Dockerfile");
  fs.writeFileSync(df, "COPY --from=builder /app/facet/index.js /app/facet/a.js ./facet/\n");
  const got = dockerfileFacetModules(df);
  assert.deepEqual([...got].sort(), ["a.js", "index.js"]);
});

test("a module missing from the COPY line is reported", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "facetrepo-"));
  fs.mkdirSync(path.join(repo, "facet"));
  fs.writeFileSync(path.join(repo, "facet", "index.js"), 'import a from "./a.js";\nimport f from "./forgotten.js";\n');
  fs.writeFileSync(path.join(repo, "facet", "a.js"), "\n");
  fs.writeFileSync(path.join(repo, "facet", "forgotten.js"), "\n");
  fs.writeFileSync(
    path.join(repo, "Dockerfile"),
    "COPY --from=builder /app/facet/index.js /app/facet/a.js ./facet/\n",
  );
  const r = missingFrom(repo, path.join(repo, "Dockerfile"));
  assert.deepEqual(r.missing, ["forgotten.js"]);
});

test("a whole-directory COPY ships every module (Dockerfile.facet)", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "facetrepo-"));
  fs.mkdirSync(path.join(repo, "facet"));
  fs.writeFileSync(path.join(repo, "facet", "index.js"), 'import a from "./a.js";\nimport b from "./nested/b.js";\n');
  fs.writeFileSync(path.join(repo, "facet", "a.js"), "\n");
  fs.mkdirSync(path.join(repo, "facet", "nested"));
  fs.writeFileSync(path.join(repo, "facet", "nested", "b.js"), "\n");
  fs.writeFileSync(
    path.join(repo, "Dockerfile.facet"),
    "COPY --chown=node:node --from=builder /app/facet ./facet\n",
  );
  const df = path.join(repo, "Dockerfile.facet");
  assert.equal(shipsFacetWholesale(df), true);
  const r = missingFrom(repo, df);
  assert.deepEqual(r.missing, []);
  assert.equal(r.wholesale, true);
});

test("wholesale COPY still loses modules that the builder rm -rf's", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "facetrepo-"));
  fs.mkdirSync(path.join(repo, "facet", "cli"), { recursive: true });
  fs.writeFileSync(path.join(repo, "facet", "index.js"), 'import hc from "./cli/harness-config.mjs";\n');
  fs.writeFileSync(path.join(repo, "facet", "cli", "harness-config.mjs"), "\n");
  const df = path.join(repo, "Dockerfile.facet");
  fs.writeFileSync(
    df,
    [
      "COPY --chown=node:node --from=builder /app/facet ./facet",
      "RUN rm -rf facet/cli facet/web/src \\",
      "           web .git",
    ].join("\n"),
  );
  assert.deepEqual([...prunedPaths(df)].sort(), [".git", "facet/cli", "facet/web/src", "web"]);
  const r = missingFrom(repo, df);
  assert.deepEqual(r.missing, ["facet/cli/harness-config.mjs"]);
});
