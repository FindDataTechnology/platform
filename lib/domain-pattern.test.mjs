import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyDomainPattern,
  insertBlueprintPatternPin,
  parsePatternPin,
  planDomainPattern,
  validateDomainPatterns,
  verifyDomainPattern,
} from "./domain-pattern.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function fixtureRoot({ blueprintText = null, blueprintDomain = "education" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "domain-pattern-"));
  fs.cpSync(path.join(REPO_ROOT, "docs/domain-patterns"), path.join(root, "docs/domain-patterns"), { recursive: true });
  fs.mkdirSync(path.join(root, "web/public"), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, "web/public/domains.json"), path.join(root, "web/public/domains.json"));
  fs.mkdirSync(path.join(root, "product-blueprints"), { recursive: true });
  for (const domain of ["education", "investment-research"]) {
    fs.copyFileSync(
      path.join(REPO_ROOT, "product-blueprints", `${domain}.yaml`),
      path.join(root, "product-blueprints", `${domain}.yaml`),
    );
  }
  if (blueprintText !== null) {
    fs.writeFileSync(path.join(root, "product-blueprints", `${blueprintDomain}.yaml`), blueprintText, "utf8");
  }
  return root;
}

test("parsePatternPin parses id@x.y.z and rejects malformed pins", () => {
  assert.deepEqual(parsePatternPin("retrieval-catalog@0.1.0"), { id: "retrieval-catalog", version: "0.1.0" });
  assert.equal(parsePatternPin("retrieval-catalog"), null);
  assert.equal(parsePatternPin("retrieval-catalog@1.0"), null);
  assert.equal(parsePatternPin(null), null);
});

test("real repo: 5 patterns, 17 domains, pilot pins for education and investment-research", () => {
  const res = validateDomainPatterns({ root: REPO_ROOT });
  assert.equal(res.ok, true, res.errors.map((e) => `${e.code} ${e.message}`).join("\n"));
  assert.equal(res.counts.patterns, 5);
  assert.equal(res.counts.domains, 17);
  assert.equal(res.counts.pinned, 2);
  assert.deepEqual(res.pinned.sort(), ["education", "investment-research"]);
  assert.equal(res.unpinned.length, 15);
  assert.ok(res.warnings.some((w) => w.code === "BLUEPRINT_PATTERN_MISSING"));
});

test("validate detects blueprint pin drift and unknown map pattern", () => {
  const root = fixtureRoot();
  try {
    const bp = path.join(root, "product-blueprints/education.yaml");
    fs.writeFileSync(bp, fs.readFileSync(bp, "utf8").replace(/^pattern:\s*\S+$/m, "pattern: surface-entry@0.1.0"));
    const drift = validateDomainPatterns({ root });
    assert.equal(drift.ok, false);
    assert.ok(drift.errors.some((e) => e.code === "BLUEPRINT_PATTERN_DRIFT"));

    const mapFile = path.join(root, "docs/domain-patterns/domain-pattern-map.yaml");
    fs.writeFileSync(mapFile, fs.readFileSync(mapFile, "utf8").replace("retrieval-catalog@0.1.0", "retrieval-catalog@9.9.9"));
    const unknown = validateDomainPatterns({ root });
    assert.ok(unknown.errors.some((e) => e.code === "MAP_PATTERN_UNKNOWN"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("verify education (retrieval-catalog): structural modules ok, draft-only gate reported as gap", () => {
  const report = verifyDomainPattern({ root: REPO_ROOT, domain: "education" });
  assert.equal(report.schema, "domain-pattern-report/v1");
  assert.deepEqual(report.pattern, { id: "retrieval-catalog", version: "0.1.0", status: "draft" });
  assert.ok(report.modules.every((m) => m.status === "ok"), JSON.stringify(report.modules));
  const byId = Object.fromEntries(report.gates.map((g) => [g.id, g]));
  assert.equal(byId["sample-queries"].status, "pass");
  assert.equal(byId.provenance.status, "pass");
  assert.equal(byId["empty-vs-error"].status, "gap");
  assert.match(byId["empty-vs-error"].detail, /draft/);
  assert.equal(byId.freshness.status, "pass");
  assert.equal(report.ok, false);
  assert.equal(report.stories.ready, 2);
});

test("verify investment-research (analysis-workbench): calibration gap honestly reported", () => {
  const report = verifyDomainPattern({ root: REPO_ROOT, domain: "investment-research" });
  assert.deepEqual(report.pattern, { id: "analysis-workbench", version: "0.1.0", status: "draft" });
  assert.ok(report.modules.every((m) => m.status === "ok"), JSON.stringify(report.modules));
  const byId = Object.fromEntries(report.gates.map((g) => [g.id, g]));
  assert.equal(byId["reproducible-sample"].status, "pass");
  assert.equal(byId["evidence-chain"].status, "pass");
  assert.equal(byId.calibration.status, "gap");
  assert.equal(byId.freshness.status, "pass");
  assert.equal(report.ok, false);
});

test("plan/apply fills a missing blueprint pattern pin only with write=true", () => {
  const blueprintText = "schema: product-blueprint/v1\nversion: 1\nupdated: 2026-12-31\nvision: x\n";
  const root = fixtureRoot({ blueprintText });
  try {
    const plan = planDomainPattern({ root, domain: "education" });
    assert.equal(plan.pin, null);
    assert.ok(plan.actions.some((a) => a.action === "insert-blueprint-pin" && a.pin === "retrieval-catalog@0.1.0"));

    const dry = applyDomainPattern({ root, domain: "education", write: false });
    assert.equal(dry.written.length, 0);
    assert.equal(fs.readFileSync(path.join(root, "product-blueprints/education.yaml"), "utf8"), blueprintText);

    const applied = applyDomainPattern({ root, domain: "education", write: true });
    assert.equal(applied.written.length, 1);
    const after = fs.readFileSync(path.join(root, "product-blueprints/education.yaml"), "utf8");
    assert.match(after, /updated: 2026-12-31\npattern: retrieval-catalog@0\.1\.0\nvision: x/);

    const replan = planDomainPattern({ root, domain: "education" });
    assert.equal(replan.pin, "retrieval-catalog@0.1.0");
    assert.equal(replan.actions.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("insertBlueprintPatternPin refuses a blueprint that already declares pattern", () => {
  assert.throws(
    () => insertBlueprintPatternPin("version: 1\nupdated: 2026-12-31\npattern: retrieval-catalog@0.1.0\n", "surface-entry@0.1.0"),
    /已有 pattern/,
  );
});
