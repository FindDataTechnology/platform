/**
 * Surface contract validator + JSX surface lint.
 *
 *   node packages/ds/scripts/lint-ast.mjs [--json] [--contract] [--surface <name>] <files...>
 *
 * Every file declares its surface with `// @ds-surface <name>` (or the
 * `--surface` flag). An undeclared or unknown surface fails closed with
 * `SURFACE_UNKNOWN`; a component outside the surface allow-list fails with
 * `SURFACE_COMPONENT_NOT_ALLOWED` and the message names the allowed alternatives.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DS_ROOT = path.resolve(here, "..");
export const REQUIRED_SURFACES = ["workbench", "dashboard", "entry", "object"];

export function loadContract(dsRoot = DS_ROOT) {
  const file = path.join(dsRoot, "contract/surfaces.json");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Structural completeness of the contract itself. */
export function validateContract(contract, { required = REQUIRED_SURFACES } = {}) {
  const errors = [];
  const surfaces = contract?.surfaces ?? {};
  for (const name of required) {
    const surface = surfaces[name];
    if (!surface) {
      errors.push({ code: "SURFACE_UNKNOWN", surface: name, message: `contract is missing required surface "${name}"` });
      continue;
    }
    for (const field of ["title", "allowed", "maxRung", "antiPatterns"]) {
      const value = surface[field];
      const empty = value === undefined || value === null || (Array.isArray(value) && value.length === 0) || value === "";
      if (empty) errors.push({ code: "SURFACE_CONTRACT_INCOMPLETE", surface: name, field, message: `surface "${name}" is missing "${field}"` });
    }
    if (Array.isArray(surface.allowed) && new Set(surface.allowed).size !== surface.allowed.length) {
      errors.push({ code: "SURFACE_CONTRACT_INCOMPLETE", surface: name, field: "allowed", message: `surface "${name}" has duplicate allowed components` });
    }
  }
  const detail = surfaces.detail;
  if (detail && (!detail.deprecated || detail.supersededBy !== "object")) {
    errors.push({ code: "SURFACE_CONTRACT_INCOMPLETE", surface: "detail", field: "deprecated", message: 'surface "detail" must be deprecated and point to "object"' });
  }
  return errors;
}

/** Canonical surface name, resolving only documented prior aliases. */
export function resolveSurface(name, contract, conventions) {
  if (!name) return null;
  if (contract?.surfaces?.[name]) return name;
  const alias = conventions?.priorAliases?.[name];
  if (alias && contract?.surfaces?.[alias]) return alias;
  return null;
}

const PRAGMA_RE = /@ds-surface\s+([A-Za-z0-9_-]+)/;
const JSX_TAG_RE = /<([A-Z][A-Za-z0-9_]*)(?=[\s/>])/g;

/** Lint one source string for a declared surface. */
export function lintSurfaceSource(source, { file = "<source>", surface, contract, conventions } = {}) {
  const errors = [];
  const declared = surface ?? source.match(PRAGMA_RE)?.[1] ?? null;
  const canonical = resolveSurface(declared, contract, conventions);
  if (!canonical) {
    errors.push({
      code: "SURFACE_UNKNOWN",
      file,
      line: 1,
      surface: declared ?? "",
      message: declared
        ? `未知表面 "${declared}"；已声明表面：${Object.keys(contract?.surfaces ?? {}).join(", ")}（fail-closed，不按默认表面放行）`
        : `缺少表面声明（在文件首行写 // @ds-surface <name> 或传 --surface）；已声明表面：${Object.keys(contract?.surfaces ?? {}).join(", ")}`,
    });
    return errors;
  }
  const allowed = new Set(contract.surfaces[canonical].allowed ?? []);
  const lines = source.split("\n");
  lines.forEach((text, index) => {
    for (const match of text.matchAll(JSX_TAG_RE)) {
      const component = match[1];
      if (allowed.has(component)) continue;
      errors.push({
        code: "SURFACE_COMPONENT_NOT_ALLOWED",
        file,
        line: index + 1,
        surface: canonical,
        component,
        allowed: [...allowed],
        message: `surface "${canonical}" 不允许组件 <${component}>；允许的替代组件：${[...allowed].join(", ")}`,
      });
    }
  });
  return errors;
}

export function lintSurfaceFile(file, options = {}) {
  const source = fs.readFileSync(file, "utf8");
  return lintSurfaceSource(source, { ...options, file });
}

function defaultRepoCwd() {
  return fs.existsSync(path.join(process.cwd(), "packages/ds/contract/surfaces.json"))
    ? process.cwd()
    : path.resolve(DS_ROOT, "../..");
}

export function runSurfaceLint(argv = [], { cwd = defaultRepoCwd() } = {}) {
  const json = argv.includes("--json");
  const checkContract = argv.includes("--contract");
  const surfaceFlag = argv.indexOf("--surface");
  const forcedSurface = surfaceFlag !== -1 ? argv[surfaceFlag + 1] : undefined;
  const skip = new Set(surfaceFlag !== -1 ? [surfaceFlag, surfaceFlag + 1] : []);
  const targets = argv.filter((arg, index) => !arg.startsWith("--") && !skip.has(index));
  const dsRoot = fs.existsSync(path.join(cwd, "packages/ds/contract/surfaces.json"))
    ? path.join(cwd, "packages/ds")
    : DS_ROOT;
  const contract = loadContract(dsRoot);
  const conventions = JSON.parse(fs.readFileSync(path.join(dsRoot, "contract/conventions.json"), "utf8"));
  const contractErrors = validateContract(contract);
  let errors = checkContract || targets.length === 0 ? [...contractErrors] : [];
  for (const target of targets) {
    const resolved = path.resolve(cwd, target);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      for (const entry of fs.readdirSync(resolved)) {
        if (/\.(tsx|jsx|ts|js)$/.test(entry) && !entry.endsWith(".d.ts")) {
          errors = errors.concat(lintSurfaceFile(path.join(resolved, entry), { surface: forcedSurface, contract, conventions }));
        }
      }
    } else {
      errors = errors.concat(lintSurfaceFile(resolved, { surface: forcedSurface, contract, conventions }));
    }
  }
  if (json) return { exitCode: errors.length ? 1 : 0, output: JSON.stringify({ ok: errors.length === 0, errors }, null, 2) };
  if (!errors.length) return { exitCode: 0, output: `✓ ds lint: ${targets.length || "contract"} target(s), 0 violation(s)` };
  const out = errors.map((error) => `${error.file}:${error.line ?? 1} ${error.code} ${error.message}`).join("\n");
  return { exitCode: 1, output: `✗ ds lint: ${errors.length} violation(s)\n${out}` };
}

export function lintAstCli(argv) {
  const { exitCode, output } = runSurfaceLint(argv);
  if (output) console.log(output);
  return exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(lintAstCli(process.argv.slice(2)));
}
