// Import-coverage gate (v1.3.29 lesson): a relative import from runtime code
// into a top-level directory that the installer does not pack ships a crash.
// Four releases in a row shipped this way (lib/, services/, agent-runner/,
// facet/) because the existing gate only checked supervisor spawn paths.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RUNTIME_DIRS, importCoverageProblems } from "./lib/runtime-dirs.mjs";

function fixture({ importer, targetDir }) {
  const root = mkdtempSync(path.join(tmpdir(), "rt-"));
  mkdirSync(path.join(root, "server"), { recursive: true });
  writeFileSync(path.join(root, "server", "x.js"), `import { a } from "../${importer}";\n`);
  if (targetDir) {
    mkdirSync(path.join(root, targetDir), { recursive: true });
    writeFileSync(path.join(root, targetDir, "m.js"), "export const a = 1;\n");
  }
  return root;
}

test("a ../<dir>/ import whose directory is not packed is reported", () => {
  const root = fixture({ importer: "unpacked-thing/m.js", targetDir: "unpacked-thing" });
  const problems = importCoverageProblems({ root });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /unpacked-thing\/.*ERR_MODULE_NOT_FOUND/);
});

test("every packed runtime dir is accepted", () => {
  for (const dir of RUNTIME_DIRS) {
    const root = fixture({ importer: `${dir}/m.js`, targetDir: dir });
    assert.deepEqual(importCoverageProblems({ root }), [], `${dir} should be covered`);
  }
});

test("facet/ specifically is packed (it was the v1.3.29 crash)", () => {
  assert.ok(RUNTIME_DIRS.includes("facet"), "server/plugin-catalog.js imports ../facet/supply-catalog.js");
});
