import test from "node:test";
import assert from "node:assert/strict";
import { loadContract, validateContract, lintSurfaceSource, runSurfaceLint } from "../scripts/lint-ast.mjs";
import { classifyContractChange, runContract } from "../scripts/contract.mjs";
import fs from "node:fs";
import path from "node:path";
import { DS_ROOT } from "../scripts/lint-ast.mjs";

const contract = loadContract();
const conventions = JSON.parse(fs.readFileSync(path.join(DS_ROOT, "contract/conventions.json"), "utf8"));

test("contract declares workbench/dashboard/entry/object with title/allowed/maxRung/antiPatterns", () => {
  for (const name of ["workbench", "dashboard", "entry", "object"]) {
    const surface = contract.surfaces[name];
    assert.ok(surface, `${name} missing`);
    assert.equal(typeof surface.title, "string");
    assert.ok(Array.isArray(surface.allowed) && surface.allowed.length > 0);
    assert.equal(typeof surface.maxRung, "string");
    assert.ok(Array.isArray(surface.antiPatterns) && surface.antiPatterns.length > 0);
  }
  assert.equal(contract.surfaces.detail.deprecated, true);
  assert.equal(contract.surfaces.detail.supersededBy, "object");
  assert.equal(conventions.priorAliases.board, "dashboard");
  assert.deepEqual(validateContract(contract), []);
});

test("out-of-contract component is rejected with alternatives (dashboard + FormDialog)", () => {
  const errors = lintSurfaceSource('// @ds-surface dashboard\nexport const X = () => <FormDialog />;\n', { contract, conventions });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "SURFACE_COMPONENT_NOT_ALLOWED");
  assert.equal(errors[0].component, "FormDialog");
  assert.match(errors[0].message, /DashboardGrid/);
});

test("unknown surface fails closed with SURFACE_UNKNOWN", () => {
  const errors = lintSurfaceSource('// @ds-surface console\nexport const X = () => <Card />;\n', { contract, conventions });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "SURFACE_UNKNOWN");
  const missing = lintSurfaceSource('export const X = () => <Card />;\n', { contract, conventions });
  assert.equal(missing[0].code, "SURFACE_UNKNOWN");
});

test("allowed component passes", () => {
  const errors = lintSurfaceSource('// @ds-surface dashboard\nexport const X = () => <><DashboardGrid /><KPIRow /></>;\n', { contract, conventions });
  assert.deepEqual(errors, []);
});

test("ds contract classifies added surfaces as minor, not major", () => {
  const baseline = JSON.parse(fs.readFileSync(path.join(DS_ROOT, "contract/baseline.json"), "utf8"));
  const change = classifyContractChange(baseline, contract);
  assert.equal(change.level, "minor");
  assert.deepEqual(change.added.sort(), ["dashboard", "entry", "object", "workbench"]);
  const result = runContract(["--json"]);
  assert.equal(result.exitCode, 0);
  assert.equal(JSON.parse(result.output).change.level, "minor");
});

test("ds lint CLI exit codes: contract 0, violation 1", () => {
  const ok = runSurfaceLint(["--contract"]);
  assert.equal(ok.exitCode, 0);
  const bad = runSurfaceLint(["--surface", "dashboard", "packages/facet-components/src/dashboard-grid/index.tsx"]);
  assert.equal(bad.exitCode, 1);
  assert.match(bad.output, /SURFACE_COMPONENT_NOT_ALLOWED/);
});
