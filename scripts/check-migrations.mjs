#!/usr/bin/env node
// 迁移单调性闸：防「整块回退删掉迁移」。db.js 的 MIGRATIONS 被整块回退时，
// 每行语法仍合法、grep 每行都对，node --check 也绿——只有版本号连续性能发现。
//
//   node scripts/check-migrations.mjs            # 校验仓库根 db.js
//   node scripts/check-migrations.mjs --self-test
//
// rc：0 绿 / 1 违约 / 2 解析失败（找不到 MIGRATIONS 或抓到 0 个版本，防闸自己静默失效）
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 从源码提取 MIGRATIONS 数组区间（跳过模板字符串与注释，避免 SQL 里的括号/斜杠误判）
function extractBlock(src) {
  const lines = src.split("\n");
  const start = lines.findIndex((l) => /MIGRATIONS\s*=\s*\[/.test(l));
  if (start < 0) return null;
  let depth = 0;
  let inTemplate = false;
  let inBlockComment = false;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    for (let j = 0; j < line.length; j++) {
      const c = line[j];
      if (inBlockComment) {
        if (c === "*" && line[j + 1] === "/") { inBlockComment = false; j++; }
        continue;
      }
      if (inTemplate) {
        if (c === "\\") { j++; continue; }
        if (c === "`") inTemplate = false;
        continue;
      }
      if (c === "/" && line[j + 1] === "/") break; // 行尾注释
      if (c === "/" && line[j + 1] === "*") { inBlockComment = true; j++; continue; }
      if (c === "`") { inTemplate = true; continue; }
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) depth--;
    }
    if (i > start && depth <= 0) return lines.slice(start, i + 1).join("\n");
  }
  return null;
}

function parseVersions(src) {
  const block = extractBlock(src);
  if (block === null) return { error: "db.js 里找不到 MIGRATIONS 数组" };
  const versions = [...block.matchAll(/version:\s*(\d+)/g)].map((m) => Number(m[1]));
  if (versions.length === 0) return { error: "MIGRATIONS 区间里没抓到任何 version:（解析区可能选错）" };
  return { versions };
}

function evaluate(versions, allowlist, minHead) {
  const errors = [];
  for (const o of allowlist.order ?? []) {
    if (!versions.includes(o.version)) errors.push(`豁免条目 v${o.version} 指向不存在的迁移（allowlist 陈旧）`);
  }
  // 断言 1 单调（严格递增）
  for (let i = 1; i < versions.length; i++) {
    if (versions[i] <= versions[i - 1]) {
      const allowed = (allowlist.order ?? []).some((o) => o.version === versions[i] && o.after === versions[i - 1]);
      if (!allowed) errors.push(`v${versions[i - 1]} → v${versions[i]}：版本非递增`);
    }
  }
  // 断言 2 连续（无洞；renumber 区间与乱序重插豁免）
  for (let i = 1; i < versions.length; i++) {
    const prev = versions[i - 1];
    const cur = versions[i];
    for (let v = prev + 1; v < cur; v++) {
      const renumbered = (allowlist.renumber ?? []).some((r) => v > r.from && v < r.to);
      // 洞 = 版本在整个序列里不存在；出现在序列别处只是乱序，由断言 1 + order 豁免管
      if (!renumbered && !versions.includes(v)) errors.push(`v${prev} → v${cur}：缺 v${v}（洞）`);
    }
  }
  // 断言 3 基线（head 不得低于有意前进的 minHead）
  const head = versions[versions.length - 1];
  if (head < minHead) errors.push(`迁移 head v${head} < 基线 minHead ${minHead}（整块回退或丢迁移）`);
  return errors;
}

function readJson(file, fallback) {
  const p = path.join(repoRoot, file);
  if (!existsSync(p)) return fallback;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return { __bad: true };
  }
}

function selfTest() {
  const ok = (name, cond) => {
    if (!cond) { console.error(`SELF-TEST FAIL: ${name}`); process.exitCode = 1; }
    else console.log(`ok - ${name}`);
  };
  // 合法序列
  ok("合法序列 rc=0", evaluate([1, 2, 3], {}, 3).length === 0);
  // 有洞
  const hole = evaluate([1, 3], {}, 3);
  ok("有洞报红", hole.length === 1 && hole[0].includes("缺 v2"));
  // 倒退到旧 head
  const regress = evaluate([1, 2, 3], {}, 5);
  ok("head 低于基线报红", regress.length === 1 && regress[0].includes("minHead 5"));
  // 非递增
  const nonMono = evaluate([1, 3, 2], {}, 2);
  ok("非递增报红", nonMono.length === 1 && nonMono[0].includes("非递增"));
  // 豁免生效
  ok("renumber 豁免洞", evaluate([1, 100], { renumber: [{ from: 1, to: 100 }] }, 100).length === 0);
  ok("order 豁免乱序", evaluate([1, 3, 2], { order: [{ version: 2, after: 3 }] }, 2).length === 0);
  ok("allowlist 陈旧报红", evaluate([1, 2], { order: [{ version: 9, after: 8 }] }, 2).length === 1);
  // 解析三态
  ok("无 MIGRATIONS rc=2", parseVersions("const X = 1;").error !== undefined);
  ok("空区间 rc=2", parseVersions("const MIGRATIONS = [\n  { x: 1 },\n];").error !== undefined);
  ok("正常解析", parseVersions("const MIGRATIONS = [\n  { version: 1 },\n  { version: 2 },\n];").versions.join() === "1,2");
  console.log(process.exitCode ? "SELF-TEST FAILED" : "SELF-TEST PASSED");
}

const argv = process.argv.slice(2);
if (argv.includes("--self-test")) {
  selfTest();
} else {
  const dbPath = repoRoot;
  const src = readFileSync(path.join(dbPath, "db.js"), "utf8");
  const parsed = parseVersions(src);
  if (parsed.error) {
    console.error(`解析失败：${parsed.error}`);
    process.exit(2);
  }
  const baseline = readJson("scripts/migration-baseline.json", null);
  if (!baseline || baseline.__bad || typeof baseline.minHead !== "number") {
    console.error("缺 scripts/migration-baseline.json（应含 minHead）——闸无法判基线");
    process.exit(2);
  }
  const allowlist = readJson("scripts/migration-gaps-allowlist.json", {});
  if (allowlist.__bad) {
    console.error("scripts/migration-gaps-allowlist.json 不是合法 JSON");
    process.exit(2);
  }
  const errors = evaluate(parsed.versions, allowlist, baseline.minHead);
  if (errors.length) {
    for (const e of errors) console.error(`迁移单调性违约：${e}`);
    process.exit(1);
  }
  console.log(`[scan] migrations: ${parsed.versions.length} versions in db.js MIGRATIONS block`);
  console.log(`迁移链健康：v1 → v${parsed.versions[parsed.versions.length - 1]}，${parsed.versions.length} 条，无洞、无倒退、>= 基线 ${baseline.minHead}`);
}