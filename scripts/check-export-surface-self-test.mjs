#!/usr/bin/env node
/**
 * Self-test for export surface gate
 */

import { writeFileSync, rmSync, mkdirSync, existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { spawnSync } from 'child_process';

const SCRIPT = resolve('scripts/check-export-surface.mjs');
const BASELINE = resolve('scripts/export-surface-baseline.json');
const TMP_DIR = resolve('test/fixtures/export-surface-gate');

function runScript(cwd, env = {}) {
  const result = spawnSync('node', [SCRIPT], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8'
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, output: (result.stdout || '') + (result.stderr || '') };
}

function main() {
  console.log('=== Self-test: Export Surface Gate ===\n');

  // Setup test fixture directory
  if (existsSync(TMP_DIR)) rmSync(TMP_DIR, { recursive: true });
  mkdirSync(TMP_DIR, { recursive: true });

  // Load original baseline
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));

  // Test 1: Current tree should pass
  console.log('Test 1: Current worktree (should PASS)');
  const r1 = runScript(resolve('.'));
  console.log(`  Exit: ${r1.code} (expected 0)`);
  console.log(`  Output: ${r1.stdout.trim()}`);
  if (r1.code !== 0) {
    console.error('  FAIL: Expected pass on clean tree');
    return 1;
  }
  console.log('  PASS\n');

  // Test 2: Missing file should fail with rc=2 (file not found)
  console.log('Test 2: Missing source file (should FAIL rc=2)');
  const missingDir = resolve(TMP_DIR, 'missing-file');
  mkdirSync(resolve(missingDir, 'scripts'), { recursive: true });
  writeFileSync(resolve(missingDir, 'scripts/export-surface-baseline.json'), JSON.stringify(baseline));
  // Only db.js exists; the rest are missing -> rc=2
  const dbDir = resolve(missingDir);
  mkdirSync(dbDir, { recursive: true });
  writeFileSync(resolve(dbDir, 'db.js'), 'export function initDb() {}');
  const r2 = runScript(missingDir);
  console.log(`  Exit: ${r2.code} (expected 2)`);
  if (r2.code !== 2) {
    console.error('  FAIL: Expected rc=2 for missing source files');
    return 1;
  }
  console.log('  PASS\n');

  // Test 3: Missing export should fail with rc=1
  console.log('Test 3: Missing export (should FAIL rc=1)');
  const missingExportDir = resolve(TMP_DIR, 'missing-export');
  mkdirSync(resolve(missingExportDir, 'scripts'), { recursive: true });
  writeFileSync(resolve(missingExportDir, 'scripts/export-surface-baseline.json'), JSON.stringify(baseline));
  // Create a stripped-down db.js missing 'releaseBotEvent'
  const dbContent = `
export function initDb() {}
export function isDbReady() {}
export function getDb() {}
// releaseBotEvent is MISSING
export function claimBotEvent() {}
`;
  mkdirSync(resolve(missingExportDir, 'db'), { recursive: true });
  writeFileSync(resolve(missingExportDir, 'db.js'), dbContent);
  // Create other required files with minimal exports
  for (const [file, exports] of Object.entries(baseline.files)) {
    if (file === 'db.js') continue;
    const content = exports.map(e => `export function ${e} {}`).join('\n');
    const dir = resolve(missingExportDir, file.split('/').slice(0, -1).join('/'));
    if (dir !== missingExportDir) mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(missingExportDir, file), content);
  }
  const r3 = runScript(missingExportDir);
  console.log(`  Exit: ${r3.code} (expected 1)`);
  console.log(`  Output: ${r3.output.trim().split('\n').slice(-5).join(' | ')}`);
  if (r3.code !== 1) {
    console.error('  FAIL: Expected rc=1 for missing export');
    return 1;
  }
  if (!r3.output.includes('releaseBotEvent')) {
    console.error('  FAIL: Missing export not reported');
    console.error('  Output:', r3.output);
    return 1;
  }
  console.log('  PASS\n');

  // Test 4: New exports allowed (should PASS)
  console.log('Test 4: Extra exports allowed (should PASS)');
  const extraDir = resolve(TMP_DIR, 'extra-exports');
  mkdirSync(resolve(extraDir, 'scripts'), { recursive: true });
  writeFileSync(resolve(extraDir, 'scripts/export-surface-baseline.json'), JSON.stringify(baseline));
  for (const [file, exports] of Object.entries(baseline.files)) {
    const content = exports.map(e => `export function ${e} {}`).join('\n') + '\nexport function newFunction() {}';
    const dir = resolve(extraDir, file.split('/').slice(0, -1).join('/'));
    if (dir !== extraDir) mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(extraDir, file), content);
  }
  const r4 = runScript(extraDir);
  console.log(`  Exit: ${r4.code} (expected 0)`);
  if (r4.code !== 0) {
    console.error('  FAIL: Extra exports should be allowed');
    return 1;
  }
  console.log('  PASS\n');

  // Test 5: Real baseline negative control — inject a missing export into the
  // REAL baseline file web/src/lib/domainsRender.ts (the packLabels accident),
  // expect rc=1 naming packLabels, then restore. Only the temp copy is mutated.
  console.log('Test 5: Real baseline file — dropped export (packLabels), then restore');
  const srcFile = resolve('web/src/lib/domainsRender.ts');
  if (!existsSync(srcFile)) {
    console.error('  FAIL: web/src/lib/domainsRender.ts not found — cannot run real negative control');
    return 1;
  }
  const original = readFileSync(srcFile, 'utf8');
  const mutated = original.replace(/^export function packLabels\(/m, 'function packLabels(');
  if (mutated === original) {
    console.error('  FAIL: could not strip "export " from packLabels — pattern not found');
    return 1;
  }
  writeFileSync(srcFile, mutated);
  const r5 = runScript(resolve('.'));
  writeFileSync(srcFile, original);
  const restored = readFileSync(srcFile, 'utf8') === original;
  if (!restored) {
    console.error('  FAIL: failed to restore web/src/lib/domainsRender.ts after mutation');
    return 1;
  }
  console.log(`  Exit: ${r5.code} (expected 1)`);
  if (r5.code !== 1) {
    console.error('  FAIL: Expected rc=1 for dropped packLabels');
    return 1;
  }
  if (!r5.output.includes('packLabels')) {
    console.error('  FAIL: Gate did not report packLabels as missing');
    console.error('  Output:', r5.output);
    return 1;
  }
  console.log('  PASS (restored verified)\n');

  // Test 6: restored tree passes again
  console.log('Test 6: restored baseline file (should PASS)');
  const r6 = runScript(resolve('.'));
  console.log(`  Exit: ${r6.code} (expected 0)`);
  if (r6.code !== 0) {
    console.error('  FAIL: Expected pass after restore');
    return 1;
  }
  console.log('  PASS\n');

  // Cleanup
  rmSync(TMP_DIR, { recursive: true });

  console.log('=== All self-tests PASSED ===');
  return 0;
}

process.exit(main());