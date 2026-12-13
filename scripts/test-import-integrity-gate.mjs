#!/usr/bin/env node
// Self-test for check-import-integrity (the 2026-12-07 CI gate): prove the gate
// actually REFUSES an extensionless relative import — the v14 image died at
// module-link with ERR_MODULE_NOT_FOUND (run 47790375156) — and accepts the
// identical import once the .js is explicit. Drives the REAL gate against a
// synthetic root, so a silently-dead gate cannot pass CI.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(HERE, "check-import-integrity.mjs");
const tmp = mkdtempSync(path.join(os.tmpdir(), "import-integrity-"));

function run() {
  try {
    const out = execFileSync(process.execPath, [GATE, "--root", tmp], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (err) {
    return { status: err.status ?? 1, out: `${err.stdout || ""}${err.stderr || ""}` };
  }
}

let passed = 0;
let failed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL ${name}`);
    console.log(`       ${String(err?.message || err).split("\n").join("\n       ")}`);
  }
};

try {
  mkdirSync(path.join(tmp, "server"), { recursive: true });
  writeFileSync(path.join(tmp, "server", "dep.js"), "export default 1;\n");

  // Negative: "./dep" resolves on disk, but Node ESM will not append .js.
  writeFileSync(path.join(tmp, "server", "entry.js"), 'import dep from "./dep";\n');
  check("extensionless relative import is refused with 缺扩展名", () => {
    const r = run();
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /缺扩展名/);
  });

  // Positive: the same import with the explicit extension clears the gate.
  writeFileSync(path.join(tmp, "server", "entry.js"), 'import dep from "./dep.js";\n');
  check("explicit .js extension passes", () => {
    const r = run();
    assert.equal(r.status, 0, r.out);
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nimport integrity gate: ${passed}/${passed + failed} cases passed`);
if (failed) process.exit(1);
