import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  buildVerificationAudit,
  renderVerificationAuditMarkdown,
} from "./tide-verification-audit.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "tide-verification-audit.mjs");

function mkFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-audit-"));
  fs.mkdirSync(path.join(tmp, "product-blueprints"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "verification"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "test"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "product-blueprints", "alpha.yaml"),
    [
      "schema: product-blueprint/v1",
      "name: alpha",
      "user_stories:",
      "  - id: us-alpha-one",
      "    title: Alpha one",
      "    status: ready",
      "    acceptance:",
      "      - id: A1",
      "        given: g",
      "        when: w",
      "        then: t",
      "      - id: A2",
      "        given: g2",
      "        when: w2",
      "        then: t2",
      "  - id: us-alpha-two",
      "    title: Alpha two",
      "    status: draft",
      "    acceptance:",
      "      - id: A1",
      "        given: g",
      "        when: w",
      "        then: t",
      "",
    ].join("\n")
  );
  fs.writeFileSync(
    path.join(tmp, "product-blueprints", "beta.yaml"),
    [
      "schema: product-blueprint/v1",
      "name: beta",
      "user_stories:",
      "  - id: us-beta-one",
      "    title: Beta one",
      "    status: ready",
      "    acceptance:",
      "      - id: B1",
      "        given: g",
      "        when: w",
      "        then: t",
      "",
    ].join("\n")
  );
  fs.writeFileSync(
    path.join(tmp, "verification", "verification.yaml"),
    [
      "schema: tide-verification-manifest/1",
      "version: 1",
      "bindings:",
      "  - id: alpha-one",
      "    blueprint: product-blueprints/alpha.yaml",
      "    story: us-alpha-one",
      "    scenario: A1",
      "    title: Alpha one test",
      "    evidenceMode: mock",
      "    note: fixture route mock",
      "    tests:",
      "      - kind: node",
      "        file: test/alpha.test.mjs",
      "  - id: beta-one",
      "    blueprint: product-blueprints/beta.yaml",
      "    story: us-beta-one",
      "    scenario: B1",
      "    title: Beta one visual test",
      "    evidenceMode: mock",
      "    note: fixture visual",
      "    visual: true",
      "    tests:",
      "      - kind: playwright",
      "        file: e2e/beta.spec.js",
      "        titleIncludes: Beta",
      "",
    ].join("\n")
  );
  fs.writeFileSync(path.join(tmp, "test", "alpha.test.mjs"), "// fixture\n");
  fs.writeFileSync(path.join(tmp, "test", "beta.test.mjs"), "// fixture\n");
  fs.writeFileSync(path.join(tmp, "test", "unbound.test.mjs"), "// fixture\n");
  return tmp;
}

test("audit stats: blueprint stories/scenarios, bound coverage, gaps, referenced and candidate tests", () => {
  const tmp = mkFixture();
  const audit = buildVerificationAudit({ workspace: tmp });
  assert.equal(audit.ok, true);
  assert.equal(audit.schema, "tide-verification-audit/1");
  assert.equal(audit.summary.blueprintFiles, 2);
  assert.equal(audit.summary.stories, 3);
  assert.equal(audit.summary.acceptanceScenarios, 4);
  assert.equal(audit.summary.bindings, 2);
  assert.equal(audit.summary.boundStories, 2);
  assert.equal(audit.summary.boundScenarios, 2);
  assert.equal(audit.summary.unboundStories, 1);
  assert.equal(audit.summary.unboundScenarios, 2);
  assert.equal(audit.summary.nodeBindings, 1);
  assert.equal(audit.summary.playwrightBindings, 1);
  assert.equal(audit.summary.visualBindings, 1);
  assert.equal(audit.summary.referencedTestFiles, 2);
  assert.equal(audit.summary.referencedTestFilesMissing, 1); // e2e/beta.spec.js fixture not written on disk
  assert.equal(audit.summary.candidateTestFiles, 3);
  assert.equal(audit.summary.unreferencedCandidateTestFiles, 2);

  const alpha = audit.blueprintGaps.find((g) => g.blueprint === "product-blueprints/alpha.yaml");
  assert.equal(alpha.stories, 2);
  assert.equal(alpha.boundStories, 1);
  assert.equal(alpha.boundScenarios, 1);
  assert.deepEqual(alpha.unboundStories.map((s) => s.id), ["us-alpha-two"]);
  const beta = audit.blueprintGaps.find((g) => g.blueprint === "product-blueprints/beta.yaml");
  assert.equal(beta.boundStories, 1);
  assert.equal(beta.unboundStoryCount, 0);

  const md = renderVerificationAuditMarkdown(audit);
  assert.match(md, /Alpha two/);
  assert.match(md, /product-blueprints\/alpha\.yaml/);
  assert.match(md, /test\/alpha\.test\.mjs/);
  assert.match(md, /尚未挂账 \| 2/);
});

test("missing manifest fails closed (library throws + CLI exits non-zero)", () => {
  const tmp = mkFixture();
  fs.rmSync(path.join(tmp, "verification", "verification.yaml"));
  assert.throws(
    () => buildVerificationAudit({ workspace: tmp }),
    (err) => err.code === "VERIFICATION_MANIFEST_MISSING"
  );
  const res = spawnSync(
    process.execPath,
    [CLI, "--workspace", tmp, "--manifest", "verification/verification.yaml", "--json"],
    { encoding: "utf8" }
  );
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /fail-closed VERIFICATION_MANIFEST_MISSING/);
});

test("dangling binding is reported as structural error (fail-closed)", () => {
  const tmp = mkFixture();
  fs.appendFileSync(
    path.join(tmp, "verification", "verification.yaml"),
    [
      "  - id: dangling",
      "    blueprint: product-blueprints/beta.yaml",
      "    story: us-beta-one",
      "    scenario: B404",
      "    evidenceMode: real",
      "    tests:",
      "      - kind: node",
      "        file: test/alpha.test.mjs",
      "",
    ].join("\n")
  );
  const audit = buildVerificationAudit({ workspace: tmp });
  assert.equal(audit.ok, false);
  assert.equal(audit.danglingBindings.length, 1);
  assert.equal(audit.danglingBindings[0].reason, "scenario_not_found");
});

test("real manifest keeps the historical backfill baseline (>=26 bindings across >=8 blueprints) and validates", () => {
  const audit = buildVerificationAudit({ workspace: ROOT });
  assert.equal(audit.ok, true);
  assert.ok(audit.summary.bindings >= 26, `bindings=${audit.summary.bindings}`);
  const blueprintsBound = audit.blueprintGaps.filter((g) => g.boundScenarios > 0);
  assert.ok(blueprintsBound.length >= 8, `blueprints=${blueprintsBound.length}`);
  assert.equal(audit.danglingBindings.length, 0);
  const res = spawnSync(process.execPath, [path.join(ROOT, "scripts", "tide-verification.mjs"), "validate"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.bindings, audit.summary.bindings);
});

test("historical backfill ledger stays wired into CI as non-blocking audit with docs", () => {
  const workflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  const stepIdx = workflow.indexOf("Verification backfill audit (non-blocking ledger)");
  assert.ok(stepIdx > -1, "CI must keep the verification backfill audit step");
  const step = workflow.slice(stepIdx, stepIdx + 700);
  assert.match(step, /continue-on-error:\s*true/);
  assert.match(step, /scripts\/tide-verification-audit\.mjs/);
  assert.match(step, /verification-backfill\/backfill-report\.md/);
  const doc = fs.readFileSync(path.join(ROOT, "docs", "tide", "verification-backfill.md"), "utf8");
  assert.match(doc, /tide-verification-audit\.mjs/);
  assert.ok(doc.trim().length > 500);
});

test("manifest fragments: verification/bindings/*.yaml are merged for audit and validate, and duplicate bindings still fail", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-audit-frag-"));
  fs.mkdirSync(path.join(tmp, "product-blueprints"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "verification", "bindings"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "test"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "test", "alpha.test.mjs"), "export {};\n");
  fs.writeFileSync(
    path.join(tmp, "product-blueprints", "alpha.yaml"),
    [
      "schema: product-blueprint/v1",
      "name: alpha",
      "user_stories:",
      "  - id: us-alpha-one",
      "    title: Alpha one",
      "    status: ready",
      "    acceptance:",
      "      - id: A1",
      "        given: g",
      "        when: w",
      "        then: t",
      "      - id: A2",
      "        given: g2",
      "        when: w2",
      "        then: t2",
      "",
    ].join("\n")
  );
  fs.writeFileSync(
    path.join(tmp, "verification", "verification.yaml"),
    [
      "schema: tide-verification-manifest/1",
      "version: 1",
      "bindings:",
      "  - id: alpha-one",
      "    blueprint: product-blueprints/alpha.yaml",
      "    story: us-alpha-one",
      "    scenario: A1",
      "    title: Alpha one test",
      "    evidenceMode: mock",
      "    note: fixture route mock",
      "    tests:",
      "      - kind: node",
      "        file: test/alpha.test.mjs",
      "",
    ].join("\n")
  );
  fs.writeFileSync(
    path.join(tmp, "verification", "bindings", "alpha-one.yaml"),
    [
      "schema: tide-verification-bindings/1",
      "bindings:",
      "  - id: alpha-two",
      "    blueprint: product-blueprints/alpha.yaml",
      "    story: us-alpha-one",
      "    scenario: A2",
      "    title: Alpha two test",
      "    evidenceMode: mock",
      "    note: fixture route mock",
      "    tests:",
      "      - kind: node",
      "        file: test/alpha.test.mjs",
      "",
    ].join("\n")
  );
  const audit = buildVerificationAudit({ workspace: tmp });
  assert.equal(audit.ok, true);
  assert.equal(audit.summary.bindings, 2);
  assert.equal(audit.blueprintGaps.find((g) => g.blueprint === "product-blueprints/alpha.yaml").boundScenarios, 2);
  const res = spawnSync(process.execPath, [path.join(ROOT, "scripts", "tide-verification.mjs"), "validate"], {
    cwd: tmp,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(JSON.parse(res.stdout).bindings, 2);

  fs.writeFileSync(
    path.join(tmp, "verification", "bindings", "alpha-duplicate.yaml"),
    [
      "schema: tide-verification-bindings/1",
      "bindings:",
      "  - id: alpha-one",
      "    blueprint: product-blueprints/alpha.yaml",
      "    story: us-alpha-one",
      "    scenario: A1",
      "    title: Duplicate test",
      "    evidenceMode: mock",
      "    note: duplicate",
      "    tests:",
      "      - kind: node",
      "        file: test/alpha.test.mjs",
      "",
    ].join("\n")
  );
  const bad = spawnSync(process.execPath, [path.join(ROOT, "scripts", "tide-verification.mjs"), "validate"], {
    cwd: tmp,
    encoding: "utf8",
  });
  assert.notEqual(bad.status, 0);
});
