// check-kernel-consumption on fixture trees: own-implementation routes are
// red and name the impl file; consumed local-source routes are green.
//
// Negative case (criterion-must-fire): an own-implementation route must exit
// non-zero AND name the host-side file.
//
// Form coverage (converge-kernel-consumption task 2.2): the per-route gate owns
// the closed three-form judgement — an unknown/absent form and a `published`
// route without the dependency declared are red too, so neither can pass by
// declaring nothing.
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

function writeHostManifest(fixture, pkg) {
  fs.writeFileSync(path.join(fixture, "package.json"), JSON.stringify(pkg));
}

function writeConsumer(fixture, rel, body) {
  const file = path.join(fixture, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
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

test("form outside the closed three-form set is red, not silently green", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kc-neg-form-"));
  writeConsumer(fixture, "server/memory-refs.js", `export * from "../packages/facet-kernel/src/memory.js";\n`);
  writeTable(fixture, [
    // Same shape the old judge would have printed green because a consumer
    // imported the kernel; the form itself is not one of the three.
    { name: "memory", impl: "packages/facet-kernel/src/memory.js", consumers: ["server/memory-refs.js"], form: "own-impl" },
  ]);
  const res = runChecker(fixture);
  assert.notEqual(res.status, 0, "an unknown form must not be judged green");
  assert.match(res.stdout + res.stderr, /memory/);
  assert.match(res.stdout + res.stderr, /own-impl/);
});

test("missing form is red", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kc-neg-noform-"));
  writeConsumer(fixture, "server/memory-refs.js", `export * from "../packages/facet-kernel/src/memory.js";\n`);
  writeTable(fixture, [{ name: "memory", impl: "packages/facet-kernel/src/memory.js", consumers: ["server/memory-refs.js"] }]);
  const res = runChecker(fixture);
  assert.notEqual(res.status, 0, "a route without a form cannot be green");
  assert.match(res.stdout + res.stderr, /✗ memory/);
});

test("published without the dependency declared is red", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kc-neg-pubdep-"));
  writeConsumer(fixture, "lib/pack-identity.js", `export { readPack } from "@finddatatechnology/facet-kernel/capability";\n`);
  writeHostManifest(fixture, { name: "host", dependencies: {} });
  writeTable(fixture, [
    { name: "capability", impl: "@finddatatechnology/facet-kernel/capability", consumers: ["lib/pack-identity.js"], form: "published" },
  ]);
  const res = runChecker(fixture);
  assert.notEqual(res.status, 0, "published without the package in package.json must be red");
  assert.match(res.stdout + res.stderr, /published/);
  assert.match(res.stdout + res.stderr, /@finddatatechnology\/facet-kernel/);
});

test("published with the dependency declared and imported is green", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kc-pos-pub-"));
  writeConsumer(fixture, "lib/pack-identity.js", `export { readPack } from "@finddatatechnology/facet-kernel/capability";\n`);
  writeHostManifest(fixture, { name: "host", dependencies: { "@finddatatechnology/facet-kernel": "0.1.2" } });
  writeTable(fixture, [
    { name: "capability", impl: "@finddatatechnology/facet-kernel/capability", consumers: ["lib/pack-identity.js"], form: "published" },
  ]);
  const res = runChecker(fixture);
  assert.equal(res.status, 0, "declared + imported package must exit 0");
  assert.match(res.stdout, /✓ capability: published/);
});

test("published with the dependency declared but no importer is red", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kc-neg-pubimp-"));
  writeConsumer(fixture, "lib/pack-identity.js", `export const readPack = () => null;\n`);
  writeHostManifest(fixture, { name: "host", dependencies: { "@finddatatechnology/facet-kernel": "0.1.2" } });
  writeTable(fixture, [
    { name: "capability", impl: "@finddatatechnology/facet-kernel/capability", consumers: ["lib/pack-identity.js"], form: "published" },
  ]);
  const res = runChecker(fixture);
  assert.notEqual(res.status, 0, "declared dependency without an importer must be red");
  assert.match(res.stdout + res.stderr, /no consumer imports/);
});

// Spec «第二份等价路由仍判红» + «注释提到包名不算消费»: a host-side economic
// duplicate whose only kernel reference is a comment stays own-implementation,
// and the verdict names BOTH files (host duplicate + kernel original).
test("own-implementation names both the host file and the kernel original", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "kc-neg-both-"));
  writeConsumer(
    fixture,
    "lib/economic-host.js",
    "// mirrors @finddatatechnology/facet-kernel — see packages/facet-kernel/src/economic.js\n" +
      'import { helper } from "./helper.js";\nexport const resolve = helper;\n',
  );
  writeConsumer(fixture, "packages/facet-kernel/src/economic.js", `export function createEconomicRoute() {}\n`);
  writeTable(fixture, [
    { name: "economic", impl: "lib/economic-host.js", consumers: ["lib/economic-host.js"], form: "own-implementation" },
  ]);
  const res = runChecker(fixture);
  assert.notEqual(res.status, 0, "a comment mentioning the kernel is not consumption");
  assert.match(res.stdout + res.stderr, /lib\/economic-host\.js/, "names the host duplicate");
  assert.match(
    res.stdout + res.stderr,
    /packages\/facet-kernel\/src\/economic\.js/,
    "names the kernel original too",
  );
});
