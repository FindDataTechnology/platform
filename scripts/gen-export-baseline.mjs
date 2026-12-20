#!/usr/bin/env node
/**
 * Generator for scripts/export-surface-baseline.json
 *
 * Two tiers (see BRIEF and coordinator 2026-12-07):
 *   档 ① backend contract files (the original 12) — preserved verbatim.
 *   档 ② frontend: lib modules imported by >=3 OTHER files, plus every
 *       web/src/components/domain/*.tsx (red line — DomainSolutionView once
 *       white-screened unreachably, O392).
 *
 * "imported by >=3 files" is computed by resolving every import specifier
 * (relative, `@/`, `@platform/core`) against real files, not by naive
 * `from "<stem>"` grep — the latter misses `../lib/X` and nested forms.
 *
 * Usage: node scripts/gen-export-baseline.mjs [--out scripts/export-surface-baseline.json]
 */

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'fs';
import { resolve, dirname, relative, join } from 'path';
import { execSync } from 'child_process';

const ROOT = process.cwd();
const ROOTS = ['web/src', 'facet/web/src', 'packages/core/src'];
const EXT = ['.ts', '.tsx', '.js', '.jsx'];
const OUT = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1]
  : resolve(ROOT, 'scripts/export-surface-baseline.json');
const IMPORT_MIN = 3;

const EXP = /^export\s+(?:async\s+)?(?:abstract\s+)?(?:function|const|class|let|type|interface)\s+([A-Za-z_$][A-Za-z0-9_$]*)/;

function walk(dir, out) {
  let ents; try { ents = readdirSync(dir); } catch { return; }
  for (const e of ents) {
    const p = join(dir, e); const st = statSync(p);
    if (st.isDirectory()) walk(p, out); else if (EXT.some((x) => p.endsWith(x))) out.push(p);
  }
}

const exportsOf = (src) => {
  const s = new Set();
  for (const line of src.split('\n')) { const m = line.match(EXP); if (m) s.add(m[1]); }
  return [...s].sort();
};

function resolveSpec(fromFile, spec) {
  let base;
  if (spec.startsWith('@/')) base = resolve(ROOT, 'web/src', spec.slice(2));
  else if (spec.startsWith('@platform/core')) base = resolve(ROOT, 'packages/core/src', spec.slice('@platform/core'.length).replace(/^\//, ''));
  else if (spec.startsWith('.')) base = resolve(dirname(fromFile), spec);
  else return null;
  base = base.replace(/\.(tsx?|jsx?)$/, '');
  for (const cand of [base, ...EXT.map((e) => base + e), ...EXT.map((e) => join(base, 'index' + e))]) {
    try { if (statSync(cand).isFile()) return cand; } catch {}
  }
  return null;
}

const files = [];
for (const r of ROOTS) walk(resolve(ROOT, r), files);

const importers = new Map();
const importRe = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g;
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  importRe.lastIndex = 0;
  let m = importRe.exec(src);
  while (m) {
    const target = resolveSpec(f, m[1]);
    if (target) {
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target).add(f);
    }
    m = importRe.exec(src);
  }
}

const out = {};
const added = [];
for (const f of files) {
  const rel = relative(ROOT, f);
  const isLib = /(^|\/)lib\//.test(rel) || rel.startsWith('packages/core/src/');
  const isDomain = /^web\/src\/components\/domain\/.*\.tsx$/.test(rel);
  if (!isLib && !isDomain) continue;
  const exps = exportsOf(readFileSync(f, 'utf8'));
  if (exps.length === 0) continue;
  const n = (importers.get(f) || new Set()).size;
  if (isDomain) { out[rel] = exps; added.push(`${rel} (domain, ${n} consumers)`); continue; }
  if (n >= IMPORT_MIN) { out[rel] = exps; added.push(`${rel} (${n} consumers)`); }
}

// Merge existing baseline — never lose the backend tier.
if (existsSync(OUT)) {
  const prev = JSON.parse(readFileSync(OUT, 'utf8'));
  for (const [k, v] of Object.entries(prev.files || {})) if (!(k in out)) out[k] = v;
}

let sha = 'unknown';
try { sha = execSync('git rev-parse --short HEAD', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch {}

const json = { generated_from: `backend pinned e34ccbe19^ (9c3627702); frontend generated from ${sha} — lib >=3 importers + components/domain`, files: out };
writeFileSync(OUT, JSON.stringify(json, null, 2) + '\n');

console.log(`baseline written: ${OUT}`);
console.log(`total files: ${Object.keys(out).length} (newly added ${added.length})`);
for (const a of added) console.log('  + ' + a);