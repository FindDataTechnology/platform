// Tests for the brownfield adoption audit/plan/bootstrap (lib/tide-adopt.js + scripts/tide-adopt.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  bootstrapAdoption,
  buildAdoptionAudit,
  buildAdoptionPlan,
  renderAdoptionAuditMarkdown,
  renderAdoptionPlanMarkdown,
} from "../lib/tide-adopt.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "tide-adopt-"));
}

function put(root, rel, content = "") {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

function writeLegacyBlueprint(root) {
  put(
    root,
    "product-blueprints/app.yaml",
    [
      "name: app",
      "user_stories:",
      "  - id: us-app-core",
      "    title: legacy core capability",
      "    status: ready",
      "    acceptance:",
      "      - id: A1",
      "        given: legacy app exists",
      "        when: a unit test runs",
      "        then: the core behavior holds",
      "      - id: A2",
      "        given: legacy UI exists",
      "        when: the page renders",
      "        then: the visible behavior holds",
      "",
    ].join("\n"),
  );
}

test("empty legacy project audits as L0 with baseline gaps, not a crash", () => {
  const root = tmp();
  put(root, "package.json", JSON.stringify({ name: "legacy-app", scripts: { test: "node test.js" } }));
  put(root, "src/index.js", "export const x = 1;\n");
  put(root, "test/legacy.test.js", "console.log('legacy test');\n");
  const audit = buildAdoptionAudit({ workspace: root, now: new Date("2026-12-31T00:00:00Z") });
  assert.equal(audit.schema, "tide-adoption-audit/1");
  assert.equal(audit.ok, true);
  assert.equal(audit.level, "L0-traditional");
  assert.ok(audit.gates.some((g) => g.id === "blueprints" && g.status === "gap"));
  assert.ok(audit.gates.some((g) => g.id === "verification-manifest" && g.status === "gap"));
  assert.equal(audit.gates.find((g) => g.id === "visual-evidence").status, "not_applicable");
  assert.equal(audit.inventory.tests.count, 1);
  assert.equal(audit.inventory.package.name, "legacy-app");
  const plan = buildAdoptionPlan(audit);
  assert.ok(plan.tasks.length > 0);
  assert.equal(plan.tasks[0].priority, "P0");
  assert.ok(plan.tasks.some((t) => t.id === "verification-manifest" && t.phase === "baseline"));
  assert.match(renderAdoptionAuditMarkdown(audit), /L0-traditional/);
  assert.match(renderAdoptionPlanMarkdown(plan), /验证绑定清单|存量项目 Tide 化/);
});

test("blueprint without manifest/CI stops at L1", () => {
  const root = tmp();
  writeLegacyBlueprint(root);
  put(root, "test/app.test.js", "console.log('test');\n");
  const audit = buildAdoptionAudit({ workspace: root });
  assert.equal(audit.level, "L1-blueprinted");
  assert.equal(audit.verification.stories, 1);
  assert.equal(audit.verification.scenarios, 2);
  assert.equal(audit.gates.find((g) => g.id === "blueprints").status, "pass");
  assert.equal(audit.gates.find((g) => g.id === "verification-manifest").status, "gap");
  const plan = buildAdoptionPlan(audit);
  const p0 = plan.tasks.filter((t) => t.priority === "P0").map((t) => t.id);
  assert.ok(p0.includes("verification-manifest"), JSON.stringify(p0));
  assert.ok(p0.includes("ci-verification"), JSON.stringify(p0));
});

test("fully wired project audits as L4-tide-native with zero gaps", () => {
  const root = tmp();
  writeLegacyBlueprint(root);
  put(root, "test/app.test.js", "console.log('test');\n");
  put(root, "e2e/app.spec.js", "console.log('e2e');\n");
  put(root, "web/src/App.tsx", "export function App() { return null; }\n");
  put(root, "scripts/check-verifiability.mjs", "// gate\n");
  put(
    root,
    "verification/verification.yaml",
    [
      "schema: tide-verification-manifest/1",
      "version: 1",
      "bindings:",
      "  - id: app-core",
      "    blueprint: product-blueprints/app.yaml",
      "    story: us-app-core",
      "    scenario: A1",
      "    title: core",
      "    evidenceMode: mock",
      "    note: fixture",
      "    tests:",
      "      - kind: node",
      "        file: test/app.test.js",
      "  - id: app-visual",
      "    blueprint: product-blueprints/app.yaml",
      "    story: us-app-core",
      "    scenario: A2",
      "    title: visual",
      "    evidenceMode: mixed",
      "    note: fixture",
      "    visual: true",
      "    tests:",
      "      - kind: playwright",
      "        file: e2e/app.spec.js",
      "",
    ].join("\n"),
  );
  put(
    root,
    ".github/workflows/ci.yml",
    [
      "jobs:",
      "  gates:",
      "    steps:",
      "      - run: node scripts/tide-verification.mjs validate --manifest verification/verification.yaml",
      "      - run: node scripts/tide-verification.mjs run-node",
      "      - run: node scripts/check-verifiability.mjs --base origin/main --head HEAD",
      "  verification-evidence:",
      "    steps:",
      "      - run: PW_VERIFY_EVIDENCE_DIR=verification-artifacts/browser npx playwright test",
      "",
    ].join("\n"),
  );
  put(root, "openspec/specs/app/spec.md", "# app spec\n");
  put(root, "verification/iterations/index.json", JSON.stringify({ iterations: [] }));
  put(root, "verification/iterations/local-1/iteration.json", "{}");
  put(root, "docs/tide/development-philosophy.md", "# philosophy\n");
  const audit = buildAdoptionAudit({ workspace: root });
  assert.equal(audit.level, "L4-tide-native");
  assert.equal(audit.score, 100);
  assert.equal(audit.gaps.length, 0, JSON.stringify(audit.gaps));
  assert.equal(audit.verification.bindings, 2);
  assert.equal(audit.verification.visualBindings, 1);
  assert.equal(audit.verification.playwrightBindings, 1);
  assert.equal(buildAdoptionPlan(audit).totalTasks, 0);
});

test("bootstrap is idempotent, never overwrites an existing manifest, and writes report+plan", () => {
  const root = tmp();
  writeLegacyBlueprint(root);
  const first = bootstrapAdoption({ workspace: root, now: new Date("2026-12-31T00:00:00Z") });
  assert.deepEqual(first.written.sort(), [
    "docs/tide-adoption-plan.md",
    "docs/tide-adoption-report.md",
    "verification/verification.yaml",
  ]);
  const manifest = fs.readFileSync(path.join(root, "verification/verification.yaml"), "utf8");
  assert.match(manifest, /schema: tide-verification-manifest\/1/);
  assert.match(manifest, /bindings: \[\]/);
  assert.match(fs.readFileSync(path.join(root, "docs/tide-adoption-report.md"), "utf8"), /存量项目 Tide 化审计报告/);
  assert.match(fs.readFileSync(path.join(root, "docs/tide-adoption-plan.md"), "utf8"), /存量项目 Tide 化迁移计划/);

  fs.writeFileSync(path.join(root, "verification/verification.yaml"), "custom: keep-me\n");
  const second = bootstrapAdoption({ workspace: root });
  assert.deepEqual(second.written, []);
  assert.ok(second.skipped.includes("verification/verification.yaml"));
  assert.equal(fs.readFileSync(path.join(root, "verification/verification.yaml"), "utf8"), "custom: keep-me\n");
});

test("CLI audit --json works on a legacy workspace", () => {
  const root = tmp();
  put(root, "package.json", JSON.stringify({ name: "cli-legacy" }));
  const out = execFileSync(process.execPath, [path.join(ROOT, "scripts/tide-adopt.mjs"), "audit", "--workspace", root, "--json"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  const audit = JSON.parse(out);
  assert.equal(audit.schema, "tide-adoption-audit/1");
  assert.equal(audit.level, "L0-traditional");
});

test("this repository audits at least L3 with blueprints and CI verification wired", () => {
  const audit = buildAdoptionAudit({ workspace: ROOT });
  assert.ok(audit.verification.stories > 0);
  assert.ok(audit.verification.bindings > 0);
  assert.equal(audit.inventory.workflows.hasValidate, true);
  assert.equal(audit.inventory.workflows.hasRunNode, true);
  assert.ok(["L3-evidenced", "L4-tide-native"].includes(audit.level), audit.level);
  const plan = buildAdoptionPlan(audit);
  assert.ok(plan.tasks.some((t) => t.id === "coverage-backfill"), JSON.stringify(plan.tasks.map((t) => t.id)));
});
