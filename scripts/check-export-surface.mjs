#!/usr/bin/env node
/**
 * Export Surface Gate
 *
 * Fails when any exported symbol present in the baseline disappears from the
 * current tree. `node --check` cannot catch a dropped `export` keyword or a
 * whole function silently deleted; only a runtime import would. This gate
 * catches it statically.
 *
 * Baseline is pinned to e34ccbe19^ (9c3627702) — the last clean, fully-migrated
 * reference point — NOT to HEAD, so that damage already present on HEAD is not
 * baked in as "expected".
 *
 * New exports are allowed; baseline exports disappearing is forbidden.
 *
 * Exit codes:
 *   0 = every baseline export still present
 *   1 = one or more baseline exports missing
 *   2 = a baseline file does not exist (cannot judge), or baseline unreadable
 */

import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';

const BASELINE_PATH = resolve('scripts/export-surface-baseline.json');
const ROOT = process.cwd();

function extractExports(content) {
  const names = new Set();
  for (const line of content.split('\n')) {
    const m = line.match(
      /^export\s+(?:async\s+)?(?:abstract\s+)?(?:function|const|class|let|type|interface)\s+([A-Za-z_$][A-Za-z0-9_$]*)/
    );
    if (m) names.add(m[1]);
  }
  return names;
}

function main() {
  if (!existsSync(BASELINE_PATH)) {
    console.error(`[FAIL] Baseline not found: ${BASELINE_PATH}`);
    return 2;
  }

  let baseline;
  try {
    baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  } catch (e) {
    console.error(`[FAIL] Failed to parse baseline: ${e.message}`);
    return 2;
  }

  const files = baseline.files || {};
  const scanned = Object.values(files).reduce((n, list) => n + (Array.isArray(list) ? list.length : 0), 0);
  console.log(`[scan] export-surface: ${scanned} baseline exports across ${Object.keys(files).length} files`);
  if (scanned === 0) {
    console.error('[FAIL] 0 baseline exports scanned — cannot judge (rc=2)');
    return 2;
  }
  const missingFiles = [];
  const missingExports = [];

  for (const [filePath, expected] of Object.entries(files)) {
    const fullPath = resolve(ROOT, filePath);
    if (!existsSync(fullPath)) {
      missingFiles.push(filePath);
      continue;
    }
    const actual = extractExports(readFileSync(fullPath, 'utf8'));
    const gone = expected.filter((name) => !actual.has(name));
    if (gone.length > 0) missingExports.push({ file: filePath, gone });
  }

  if (missingFiles.length > 0) {
    console.error('[FAIL] Baseline files missing from tree (cannot judge):');
    for (const f of missingFiles) console.error(`  ${f}`);
    return 2;
  }

  if (missingExports.length > 0) {
    console.error('[FAIL] Export surface regression — baseline exports disappeared:');
    for (const { file, gone } of missingExports) {
      console.error(`  ${file}: ${gone.join(', ')}`);
    }
    console.error(`\nBaseline: ${baseline.generated_from}`);
    return 1;
  }

  console.log(`[OK] All ${Object.keys(files).length} files keep their baseline exports`);
  return 0;
}

process.exit(main());