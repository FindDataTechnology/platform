import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyProjectPattern, auditProjectPattern } from "./domain-pattern-rollout.js";
import { scanDomainPatternGaps } from "./domain-pattern-gap-scanner.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tmpDir(prefix = "pattern-gap-scan-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function adoptedProject() {
  const project = tmpDir();
  fs.writeFileSync(path.join(project, "README.md"), "# demo\n", "utf8");
  const applied = applyProjectPattern({ root: REPO_ROOT, project, domain: "serious-text", write: true });
  assert.equal(applied.ok, true, JSON.stringify(applied).slice(0, 400));
  return project;
}

function implementModule(project, audit, moduleId, { withBindings = [] } = {}) {
  const mod = audit.modules.find((m) => m.moduleId === moduleId);
  assert.ok(mod, `module ${moduleId} must exist`);
  const impl = {
    schema: "domain-pattern-module-implementation/v1",
    status: "implemented",
    domain: audit.domain,
    pattern: audit.pattern.id,
    module: moduleId,
    summary: "test evidence",
    evidence: ["path:README.md"],
    updated: "2026-12-31",
    ...(withBindings.length ? { platform_bindings: withBindings.map((capability) => ({ capability, evidence: ["path:README.md"] })) } : {}),
  };
  fs.writeFileSync(path.join(project, mod.dir, "implementation.json"), JSON.stringify(impl, null, 2), "utf8");
}

test("scanDomainPatternGaps: project without domain-pattern.yaml is not applicable", () => {
  const project = tmpDir();
  const scan = scanDomainPatternGaps({ repoRoot: project, root: REPO_ROOT });
  assert.equal(scan.schema, "domain-pattern-gap-scan/v1");
  assert.equal(scan.stats.applicable, false);
  assert.deepEqual(scan.candidates, []);
});

test("scanDomainPatternGaps: one candidate per pending module, actionable evidence", () => {
  const project = adoptedProject();
  const audit = auditProjectPattern({ root: REPO_ROOT, project, domain: "serious-text" });
  const scan = scanDomainPatternGaps({ repoRoot: project, root: REPO_ROOT });
  assert.equal(scan.stats.applicable, true);
  assert.equal(scan.stats.domain, "serious-text");
  assert.equal(scan.stats.modulesTotal, audit.counts.modulesTotal);
  assert.equal(scan.stats.modulesPending, audit.counts.modulesPending);
  assert.equal(scan.candidates.length, audit.counts.modulesPending);
  const ids = new Set(scan.candidates.map((c) => c.id));
  for (const m of audit.modules) {
    assert.ok(ids.has(`domain-pattern:serious-text:${m.moduleId}`), `candidate for ${m.moduleId}`);
  }
  const first = scan.candidates[0];
  assert.equal(first.metadata.source, "domain_pattern");
  assert.equal(first.metadata.domain, "serious-text");
  assert.ok(first.scope[0].startsWith("domains/serious-text/pattern-modules/"));
  assert.ok(first.evidence.some((e) => e.includes("domain-pattern-rollout.mjs audit")), "evidence carries the audit command");
  assert.ok(first.evidence.some((e) => e.includes("implementation.json")), "evidence names the evidence file to write");
  assert.ok(Array.isArray(first.acceptance) && first.acceptance.length >= 2, "candidate carries acceptance criteria");
  assert.ok(first.acceptance.some((a) => a.includes("implementation.state=implemented")), "acceptance names the audit proof");
  // No leftover-bindings packet while modules are still pending (one owner per module dir).
  assert.equal(scan.candidates.some((c) => c.id === "domain-pattern:serious-text:bindings"), false);
});

test("scanDomainPatternGaps: excludes ids and honours limit", () => {
  const project = adoptedProject();
  const all = scanDomainPatternGaps({ repoRoot: project, root: REPO_ROOT });
  const excluded = [all.candidates[0].id];
  const rest = scanDomainPatternGaps({ repoRoot: project, root: REPO_ROOT, excludeIds: excluded });
  assert.equal(rest.candidates.length, all.candidates.length - 1);
  assert.equal(rest.stats.skippedExisting, 1);
  const limited = scanDomainPatternGaps({ repoRoot: project, root: REPO_ROOT, limit: 2 });
  assert.equal(limited.candidates.length, 2);
});

test("scanDomainPatternGaps: all modules implemented but bindings missing → bindings candidate", () => {
  const project = adoptedProject();
  let audit = auditProjectPattern({ root: REPO_ROOT, project, domain: "serious-text" });
  for (const m of audit.modules) implementModule(project, audit, m.moduleId);
  audit = auditProjectPattern({ root: REPO_ROOT, project, domain: "serious-text" });
  assert.equal(audit.counts.modulesPending, 0);
  assert.ok(audit.counts.platformBindingsMissing > 0);
  const scan = scanDomainPatternGaps({ repoRoot: project, root: REPO_ROOT });
  assert.equal(scan.stats.modulesPending, 0);
  assert.equal(scan.candidates.length, 1);
  assert.equal(scan.candidates[0].id, "domain-pattern:serious-text:bindings");
  assert.equal(scan.candidates[0].metadata.kind, "bindings");
  assert.ok(scan.candidates[0].evidence.some((e) => e.includes("缺平台绑定")));
});

test("scanDomainPatternGaps: modules implemented + bindings covered → no candidates", () => {
  const project = adoptedProject();
  let audit = auditProjectPattern({ root: REPO_ROOT, project, domain: "serious-text" });
  const required = audit.platformBindings.required;
  const [first, ...rest] = audit.modules;
  implementModule(project, audit, first.moduleId, { withBindings: required });
  for (const m of rest) implementModule(project, audit, m.moduleId);
  audit = auditProjectPattern({ root: REPO_ROOT, project, domain: "serious-text" });
  assert.equal(audit.counts.modulesPending, 0);
  assert.equal(audit.counts.platformBindingsMissing, 0);
  const scan = scanDomainPatternGaps({ repoRoot: project, root: REPO_ROOT });
  assert.deepEqual(scan.candidates, []);
});
