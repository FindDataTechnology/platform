#!/usr/bin/env node
// ── Test-debt inventory audit ───────────────────────────────────────────────
//
// Answers two questions the unit-shard coverage gate does NOT answer:
//   1. Are there test files on disk that no lane runs? (orphans)
//   2. Which production modules are never named by any test? (triage gaps)
//
// Question 2 is a deliberately cheap TRIAGE heuristic: it scans test sources
// for filename/stem mentions. It OVER-estimates gaps (a module exercised only
// through a route table or dynamic import looks unreferenced) and never claims
// line coverage. Use it to choose the next test-debt batch, then prove each
// batch with real tests / `node --test --experimental-test-coverage`.
//
// Usage:
//   node scripts/audit-test-debt.mjs                 # human summary
//   node scripts/audit-test-debt.mjs --json          # machine JSON
//   node scripts/audit-test-debt.mjs --markdown --out docs/quality/test-debt-inventory-2026-12-29.md
//   node scripts/audit-test-debt.mjs --top 12
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { unitFiles } from "./unit-shard.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

const EXCLUDED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  "openspec",
  "tmp",
  ".next",
  "out",
  "resources",
]);
const TEST_RE = /\.(test|spec)\.(mjs|cjs|js|ts|tsx)$/;
const SCRIPT_TEST_RE = /^scripts\/test-[^/]+\.mjs$/;
const isTestFile = (file) => TEST_RE.test(file) || SCRIPT_TEST_RE.test(file);
const SOURCE_EXTS = [".js", ".mjs", ".ts", ".tsx"];

export const AREAS = [
  { id: "facet", label: "FACET CLI/核心", roots: ["facet"], exclude: ["facet/web"] },
  { id: "facet-web", label: "FACET Web 前端", roots: ["facet/web/src"], exclude: [] },
  { id: "lib", label: "平台 lib", roots: ["lib"], exclude: [] },
  { id: "server", label: "平台 server", roots: ["server"], exclude: [] },
  { id: "packages", label: "共享 packages", roots: ["packages"], exclude: [] },
  { id: "web", label: "壹座 Web", roots: ["web/src"], exclude: [] },
  { id: "packs", label: "Packs", roots: ["packs", "fleet-packs"], exclude: [] },
  { id: "app", label: "App", roots: ["app/src"], exclude: [] },
  { id: "miniapp", label: "Miniapp", roots: ["miniapp/src"], exclude: [] },
  { id: "agent-runner", label: "Agent Runner", roots: ["agent-runner"], exclude: [] },
];

// Test files that live outside the node --test unit lane by design. Anything
// else is an orphan: authored, committed, never run per commit.
export const OTHER_LANES = [
  { prefix: "app/test/", lane: "app-build.yml / app-e2e.yml" },
  { prefix: "miniapp/", lane: "miniapp-ci.yml" },
  { prefix: "e2e/", lane: "Playwright (ci.yml gates job)" },
  { prefix: "packages/facet-components/test/", lane: "package CI (vitest/tsx)" },
  { prefix: "openspec/", lane: "archived change fixtures" },
  { prefix: "tmp/", lane: "scratch repro scripts" },
];

function walk(repo, base, out = []) {
  const dir = path.join(repo, base);
  if (!fs.existsSync(dir)) return out;
  if (!fs.statSync(dir).isDirectory()) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (EXCLUDED_DIRS.has(entry.name)) continue;
    const rel = path.relative(repo, path.join(dir, entry.name)).replace(/\\/g, "/");
    if (entry.isDirectory()) walk(repo, rel, out);
    else out.push(rel);
  }
  return out;
}

export function orphanLane(file) {
  const hit = OTHER_LANES.find(({ prefix }) => file.startsWith(prefix));
  return hit ? hit.lane : null;
}

export function classifyOrphans(testFiles, unitFileList) {
  const inLane = new Set(unitFileList);
  return testFiles
    .filter((f) => !inLane.has(f))
    .map((file) => ({ file, lane: orphanLane(file) }))
    .sort((a, b) => a.file.localeCompare(b.file));
}

function stemOf(file) {
  return path.basename(file).replace(/\.(?:d\.ts|tsx|ts|mjs|cjs|js)$/, "");
}

function testTokens(testFiles, repo) {
  const tokens = new Set();
  const imports = new Set();
  const re = /[A-Za-z0-9_$-]+/g;
  const importRe = /(?:import\s+(?:[^'"]*?\s+from\s+)?|export\s+[^'"]*?\s+from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;
  for (const file of testFiles) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(repo, file), "utf8");
    } catch {
      continue;
    }
    let match = re.exec(text);
    while (match) {
      const token = match[0];
      tokens.add(token);
      if (token.startsWith("test-")) tokens.add(token.slice(5));
      match = re.exec(text);
    }
    const dir = path.dirname(file);
    let imp = importRe.exec(text);
    while (imp) {
      const spec = imp[1];
      if (spec.startsWith(".")) {
        const base = path.posix.normalize(path.posix.join(dir, spec)).replace(/\\/g, "/");
        imports.add(base);
        for (const ext of ["", ".js", ".mjs", ".ts", ".tsx", "/index.js", "/index.mjs", "/index.ts", "/index.tsx"]) {
          imports.add(`${base}${ext}`);
        }
      }
      imp = importRe.exec(text);
    }
  }
  return { tokens, imports };
}

function lineCount(repo, file) {
  try {
    return fs.readFileSync(path.join(repo, file), "utf8").split("\n").length;
  } catch {
    return 0;
  }
}

export function auditRepo(repo = REPO, { top = 8 } = {}) {
  const allTests = walk(repo, ".").filter(isTestFile);
  const unit = unitFiles(repo);
  const orphans = classifyOrphans(allTests, unit);

  const sources = [];
  const seen = new Set();
  for (const area of AREAS) {
    for (const root of area.roots) {
      for (const file of walk(repo, root)) {
        if (seen.has(file)) continue;
        if (!SOURCE_EXTS.some((ext) => file.endsWith(ext))) continue;
        if (isTestFile(file) || file.endsWith(".d.ts")) continue;
        if (area.exclude.some((ex) => file === ex || file.startsWith(`${ex}/`))) continue;
        seen.add(file);
        sources.push({ area: area.id, file });
      }
    }
  }

  // An orphan test in another lane still counts as "named" (it just does not
  // gate the shared unit suite); this keeps the heuristic honest about intent.
  const { tokens, imports } = testTokens(allTests, repo);
  const areas = new Map(
    AREAS.map((area) => [
      area.id,
      {
        id: area.id,
        label: area.label,
        sourceFiles: 0,
        referencedFiles: 0,
        unreferencedFiles: 0,
        unreferencedLines: 0,
        topGaps: [],
      },
    ]),
  );
  const baseCount = new Map();
  for (const s of sources) {
    const base = path.basename(s.file);
    baseCount.set(base, (baseCount.get(base) ?? 0) + 1);
  }
  for (const s of sources) {
    const area = areas.get(s.area);
    area.sourceFiles += 1;
    const stem = stemOf(s.file);
    const unique = baseCount.get(path.basename(s.file)) === 1;
    // Direct relative imports are exact evidence. For the text fallback, only
    // trust unique basenames (index.*, types.ts would otherwise match every
    // test and hide real gaps).
    const hit = imports.has(s.file) || (unique && tokens.has(stem));
    if (hit) {
      area.referencedFiles += 1;
      continue;
    }
    area.unreferencedFiles += 1;
    const lines = lineCount(repo, s.file);
    area.unreferencedLines += lines;
    area.topGaps.push({ file: s.file, lines });
  }
  const areaList = [...areas.values()].map((a) => ({
    ...a,
    topGaps: a.topGaps.sort((x, y) => y.lines - x.lines || x.file.localeCompare(y.file)).slice(0, top),
  }));

  return {
    schema: "test-debt-audit/1",
    generatedAt: new Date().toISOString(),
    repo,
    summary: {
      unitTestFiles: unit.length,
      testFilesOnDisk: allTests.length,
      orphanTestFiles: orphans.length,
      orphanOutsideKnownLanes: orphans.filter((o) => !o.lane).length,
      sourceFiles: sources.length,
      referencedFiles: areaList.reduce((sum, a) => sum + a.referencedFiles, 0),
      unreferencedFiles: areaList.reduce((sum, a) => sum + a.unreferencedFiles, 0),
      unreferencedLines: areaList.reduce((sum, a) => sum + a.unreferencedLines, 0),
    },
    areas: areaList,
    orphans,
  };
}

export function renderMarkdown(report) {
  const s = report.summary;
  const lines = [];
  lines.push("# 测试债盘点（自动基线）", "");
  lines.push(`生成时间：${report.generatedAt}`, "");
  lines.push("> 口径：**孤儿测试**（磁盘存在但不在 unit 车道）是精确事实；**未被测试命名模块**是源码引用启发式 triage（通过路由表/动态导入间接覆盖的模块会被误报），不替代逐行覆盖率。", "");
  lines.push("## 汇总", "");
  lines.push("| 指标 | 数值 |", "| --- | ---: |");
  lines.push(`| unit 车道测试文件 | ${s.unitTestFiles} |`);
  lines.push(`| 磁盘测试文件（含 app/miniapp/e2e/package） | ${s.testFilesOnDisk} |`);
  lines.push(`| 孤儿测试（不在 unit 车道） | ${s.orphanTestFiles} |`);
  lines.push(`| 其中不在已知其它车道 | ${s.orphanOutsideKnownLanes} |`);
  lines.push(`| 扫描生产模块 | ${s.sourceFiles} |`);
  lines.push(`| 测试文本未命名模块 | ${s.unreferencedFiles}（${s.unreferencedLines} 行） |`, "");
  lines.push("## 按区域", "");
  lines.push("| 区域 | 生产模块 | 未被测试命名 | 占比 | 未命名行数 | 最大缺口（行数） |", "| --- | ---: | ---: | ---: | ---: | --- |");
  for (const a of report.areas) {
    const pct = a.sourceFiles ? `${Math.round((a.unreferencedFiles / a.sourceFiles) * 100)}%` : "0%";
    const top = a.topGaps.slice(0, 3).map((g) => `\`${g.file}\`（${g.lines}）`).join("<br>");
    lines.push(`| ${a.label} | ${a.sourceFiles} | ${a.unreferencedFiles} | ${pct} | ${a.unreferencedLines} | ${top} |`);
  }
  lines.push("", "## 孤儿测试", "");
  const known = report.orphans.filter((o) => o.lane);
  const unknown = report.orphans.filter((o) => !o.lane);
  lines.push(`- 已知其它车道：${known.length} 个（app / miniapp / e2e / facet-components package CI 等）`);
  lines.push(`- **未归属任何车道：${unknown.length} 个**`);
  for (const o of unknown.slice(0, 40)) lines.push(`  - \`${o.file}\``);
  if (unknown.length > 40) lines.push(`  - …其余 ${unknown.length - 40} 个见 JSON 输出`);
  lines.push("", "## 重点候选（去重后按行数）", "");
  const allGaps = report.areas
    .flatMap((a) => a.topGaps.map((g) => ({ ...g, area: a.label })))
    .sort((x, y) => y.lines - x.lines || x.file.localeCompare(y.file))
    .slice(0, 25);
  lines.push("| 模块 | 行数 | 区域 |", "| --- | ---: | --- |");
  for (const g of allGaps) lines.push(`| \`${g.file}\` | ${g.lines} | ${g.area} |`);
  lines.push("");
  return lines.join("\n");
}

function parseArgs(argv) {
  const flags = { json: false, markdown: false, out: null, top: 8 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") flags.json = true;
    else if (a === "--markdown") flags.markdown = true;
    else if (a === "--out") flags.out = path.resolve(String(argv[++i]));
    else if (a === "--top") flags.top = Math.max(1, Number(argv[++i]) || 8);
    else if (a === "--help" || a === "-h") flags.help = true;
  }
  return flags;
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log("usage: node scripts/audit-test-debt.mjs [--json] [--markdown] [--out FILE] [--top N]");
    return 0;
  }
  const report = auditRepo(REPO, { top: flags.top });
  const output = flags.json ? JSON.stringify(report, null, 2) : flags.markdown ? renderMarkdown(report) : renderSummary(report);
  if (flags.out) {
    fs.mkdirSync(path.dirname(flags.out), { recursive: true });
    fs.writeFileSync(flags.out, `${output}\n`);
    console.log(`wrote ${path.relative(REPO, flags.out)}`);
  } else {
    console.log(output);
  }
  return 0;
}

function renderSummary(report) {
  const s = report.summary;
  const lines = [
    `test-debt-audit: unit=${s.unitTestFiles} onDisk=${s.testFilesOnDisk} orphans=${s.orphanTestFiles} (outsideKnownLanes=${s.orphanOutsideKnownLanes})`,
    `sources=${s.sourceFiles} unreferenced=${s.unreferencedFiles} (${s.unreferencedLines} lines) — heuristic triage, not line coverage`,
    "",
  ];
  for (const a of report.areas) {
    const pct = a.sourceFiles ? Math.round((a.unreferencedFiles / a.sourceFiles) * 100) : 0;
    lines.push(`${a.id.padEnd(12)} ${String(a.unreferencedFiles).padStart(3)}/${String(a.sourceFiles).padEnd(3)} (${String(pct).padStart(2)}%) top=${a.topGaps[0]?.file ?? "-"}`);
  }
  return lines.join("\n");
}

if (isEntrypoint(import.meta.url)) {
  process.exitCode = main();
}