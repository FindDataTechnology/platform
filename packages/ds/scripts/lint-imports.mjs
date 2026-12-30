/**
 * Import gate — one implementation entry for every surface.
 *
 *   node packages/ds/scripts/lint-imports.mjs [--json] [--roots dir ...] [files...]
 *
 * Three violations, each with a concrete replacement:
 *   IMPORT_THIRD_PARTY_UI   a UI library outside FD components / @base-ui/react is imported
 *   IMPORT_CROSS_APP_SOURCE one front-end reaches into the other app's source tree
 *   COMPONENT_COPY          a file under components/ui/ carries an implementation body
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DS_ROOT = path.resolve(here, "..");
export const REPO_ROOT = path.resolve(DS_ROOT, "../..");

export const THIRD_PARTY_UI = [
  "antd",
  "@ant-design/icons",
  "@ant-design/icons-svg",
  "@mui/material",
  "@mui/icons-material",
  "@mui/system",
  "@mantine/core",
  "@chakra-ui/react",
  "react-bootstrap",
  "semantic-ui-react",
  "@radix-ui/react",
  "@headlessui/react",
  "primereact",
  "@nextui-org/react",
  "@heroui/react",
  "@base-ui/react",
];

const IMPORT_RE = /(?:^|[\s;}])(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\sfrom\s+)?["']([^"']+)["']/gm;
const DYNAMIC_IMPORT_RE = /\bimport\(\s*["']([^"']+)["']\s*\)/g;
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".git"]);

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  const stat = fs.statSync(dir);
  if (stat.isFile()) {
    if (SOURCE_EXT.test(dir) && !dir.endsWith(".d.ts") && !/\.(test|spec)\./.test(dir)) out.push(dir);
    return out;
  }
  for (const entry of fs.readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    walk(path.join(dir, entry), out);
  }
  return out;
}

function isThirdPartyUi(specifier) {
  return THIRD_PARTY_UI.some((name) => specifier === name || specifier.startsWith(`${name}/`));
}

/** Match `components/ui/` implementation body: JSX/return/logic beyond a pure re-export. */
export function isComponentCopy(source) {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .trim();
  if (!code) return false;
  const lines = code.split("\n").map((line) => line.trim()).filter(Boolean);
  const onlyReexports = lines.every(
    (line) =>
      /^export\s+(\*|\{[^}]*\})\s+from\s+["'][^"']+["'];?$/.test(line) ||
      /^export\s+type\s+/.test(line) ||
      /^["']use client["'];?$/.test(line) ||
      /^import\s+["'][^"']+["'];?$/.test(line)
  );
  return !onlyReexports;
}

function lineOf(source, index) {
  return source.slice(0, index).split("\n").length;
}

/** Lint one source string. `repoRelative` is POSIX path relative to repo root. */
export function lintImportsSource(source, { file, repoRelative }) {
  const errors = [];
  const rel = (repoRelative ?? file).replaceAll(path.sep, "/");
  const seen = new Set();
  for (const pattern of [IMPORT_RE, DYNAMIC_IMPORT_RE]) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (!specifier || seen.has(`${match.index}:${specifier}`)) continue;
      seen.add(`${match.index}:${specifier}`);
      const line = lineOf(source, match.index ?? 0);
      if (isThirdPartyUi(specifier)) {
        errors.push({
          code: "IMPORT_THIRD_PARTY_UI",
          file,
          line,
          specifier,
          message: `禁止直接导入第三方 UI 库 "${specifier}"；请改用 @finddatatechnology/facet-components（复杂控件走对应 adapters/* 子路径）`,
          fix: `import { ... } from "@finddatatechnology/facet-components";`,
        });
      }
      const relativeWebSrc = /(?:^|\/)web\/src(?:\/|$)/.test(specifier) && specifier.startsWith(".");
      const aliasIntoOtherApp = specifier.startsWith("@/") && rel.startsWith("facet/web/");
      if (relativeWebSrc || aliasIntoOtherApp) {
        errors.push({
          code: "IMPORT_CROSS_APP_SOURCE",
          file,
          line,
          specifier,
          message: `禁止跨应用引用业务源码 "${specifier}"；请改为依赖 @finddatatechnology/facet-components 或 @platform/core，并删除 facet/web 对 web/src 的路径别名`,
          fix: `import { ... } from "@finddatatechnology/facet-components"; // 或 "@platform/core"`,
        });
      }
    }
  }
  if (/(^|\/)components\/ui\/[^/]+$/.test(rel) && isComponentCopy(source)) {
    errors.push({
      code: "COMPONENT_COPY",
      file,
      line: 1,
      message: "components/ui/ 下只允许 re-export，不得新增实现体；组件实现应进入 packages/facet-components 或 packages/ds",
      fix: `export * from "@finddatatechnology/facet-components";`,
    });
  }
  return errors;
}

function parseArgs(argv) {
  const json = argv.includes("--json");
  const roots = [];
  const files = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") continue;
    if (arg === "--roots") {
      while (i + 1 < argv.length && !argv[i + 1].startsWith("--")) roots.push(argv[++i]);
      continue;
    }
    if (arg.startsWith("--")) continue;
    files.push(arg);
  }
  return { json, roots, files };
}

export function runImportLint(argv = [], { cwd = REPO_ROOT } = {}) {
  const { json, roots, files } = parseArgs(argv);
  const rootsToScan = roots.length ? roots : ["web/src", "facet/web/src"];
  const targets = files.length ? files.map((file) => path.resolve(cwd, file)) : rootsToScan.flatMap((root) => walk(path.resolve(cwd, root)));
  const errors = [];
  for (const file of targets) {
    const source = fs.readFileSync(file, "utf8");
    const repoRelative = path.relative(cwd, file);
    errors.push(...lintImportsSource(source, { file: repoRelative, repoRelative }));
  }
  if (json) return { exitCode: errors.length ? 1 : 0, output: JSON.stringify({ ok: errors.length === 0, scanned: targets.length, errors }, null, 2) };
  if (!errors.length) return { exitCode: 0, output: `✓ ds lint:imports: ${targets.length} files, 0 violation(s)` };
  const out = errors
    .map((error) => `${error.file}:${error.line} ${error.code} ${error.message}\n    fix: ${error.fix}`)
    .join("\n");
  // 分组计数用原地累加：`reduce` 里展开上一轮对象是 noAccumulatingSpread（每个
  // 错误码都复制一遍前一轮结果，O(n²) 且在大清单上真的慢）。
  const byCode = {};
  for (const error of errors) byCode[error.code] = (byCode[error.code] ?? 0) + 1;
  return {
    exitCode: 1,
    output: `✗ ds lint:imports: ${errors.length} violation(s) across ${targets.length} files (${Object.entries(byCode).map(([code, n]) => `${code}=${n}`).join(", ")})\n${out}`,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { exitCode, output } = runImportLint(process.argv.slice(2));
  console.log(output);
  process.exit(exitCode);
}
