// check-kernel-consumption on fixture trees: own-implementation routes are
// red and name the impl file; consumed local-source routes are green.
//
// Negative case (criterion-must-fire): an own-implementation route must exit
// non-zero AND name the host-side file.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/check-kernel-consumption.mjs", import.meta.url));

function runChecker(root) {
  return spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
}

function writeTable(fixture, routes) {
  const tablePath = path.join(fixture, "packages/facet-kernel/source-of-truth.json");
  fs.mkdirSync(path.dirname(tablePath), { recursive: true });
  fs.writeFileSync(tablePath, JSON.stringify({ source: "local", publishedVersion: "0.1.2", routes }));
}

test("own-implementation route is red and names the host file", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kc-neg-"));
  writeTable(fixture, [
    { name: "memory", impl: "server/memory-refs.js", consumers: ["server/memory-refs.js"], form: "own-implementation" },
  ]);
  const res = runChecker(fixture);
  assert.notEqual(res.status, 0, "own-implementation must exit non-zero");
  assert.match(res.stdout + res.stderr, /memory/);
  assert.match(res.stdout + res.stderr, /server\/memory-refs\.js/);
});

test("local-source route consumed by an importer is green", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kc-pos-"));
  const libDir = path.join(fixture, "agent-runner/harness");
  fs.mkdirSync(libDir, { recursive: true });
  fs.writeFileSync(path.join(libDir, "adapter.js"), `export * from "../../packages/facet-kernel/src/harness.js";\n`);
  writeTable(fixture, [
    { name: "harness", impl: "packages/facet-kernel/src/harness.js", consumers: ["agent-runner/harness/adapter.js"], form: "local-source" },
  ]);
  const res = runChecker(fixture);
  assert.equal(res.status, 0, "consumed local-source route must exit 0");
  assert.match(res.stdout, /✓ harness/);
});

test("local-source route with no importer is red", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kc-neg2-"));
  writeTable(fixture, [
    { name: "capability", impl: "packages/facet-kernel/src/capability.js", consumers: ["lib/pack-identity.js"], form: "local-source" },
  ]);
  const res = runChecker(fixture);
  assert.notEqual(res.status, 0, "unconsumed local-source route must exit non-zero");
  assert.match(res.stdout + res.stderr, /✗ capability/);
});