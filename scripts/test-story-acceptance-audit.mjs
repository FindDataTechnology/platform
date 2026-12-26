#!/usr/bin/env node
// CLI integration test for scripts/tide-audit-acceptance.mjs on the real repo.
// Run: node --test scripts/test-story-acceptance-audit.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "tide-audit-acceptance.mjs");

function runJson(...args) {
  const out = execFileSync(process.execPath, [SCRIPT, "--root", ROOT, "--json", ...args], { encoding: "utf8", maxBuffer: 32 << 20 });
  return JSON.parse(out);
}

test("audit CLI: O11 acceptance.yaml closes the long-term-collaboration regression story", () => {
  const audit = runJson("--blueprint", "long-term-collaboration");
  assert.equal(audit.schema, "story-acceptance-audit/1");
  assert.equal(audit.summary.blueprints, 1);
  // The blueprint grows as new stories land; pin the floor plus the two named
  // stories below rather than the exact count (which drifts every iteration).
  assert.ok(audit.summary.stories >= 12, `expected at least the original 12 stories, got ${audit.summary.stories}`);
  assert.ok(audit.summary.declared >= 5, "O11 (2) + BDD acceptance story (3) contribute declared scenarios");
  const o11 = audit.stories.find((s) => s.storyId === "us-collab-metrics-regression");
  assert.ok(o11, "us-collab-metrics-regression story row present");
  assert.equal(o11.fullyDeclared, true, `O11 should be fully declared, missing=${JSON.stringify(o11?.missingScenarios)}`);
  assert.deepEqual(o11.missingScenarios, []);
  assert.ok(audit.missingStories.every((s) => s.storyId !== "us-collab-metrics-regression"));
  const bddStory = audit.stories.find((s) => s.storyId === "us-collab-bdd-acceptance-coverage");
  assert.ok(bddStory, "new BDD acceptance coverage story present");
  assert.equal(bddStory.fullyDeclared, true, `BDD story should declare all scenarios, missing=${JSON.stringify(bddStory?.missingScenarios)}`);
  assert.deepEqual(bddStory.missingScenarios, []);
});

test("audit CLI: repo-wide summary is internally consistent and reports archived debt", () => {
  const audit = runJson();
  const s = audit.summary;
  assert.equal(s.stories, audit.stories.length);
  assert.equal(s.scenarios, s.declared + s.missing);
  assert.equal(s.storiesFullyDeclared + s.storiesWithMissing, s.stories);
  assert.equal(s.changes.total, s.changes.withDeclarations + s.changes.withoutDeclarations);
  assert.ok(s.changes.archivedWithStoriesMissingDeclarations > 0, "historical archived debt should be visible, not hidden");
  assert.equal(audit.byBlueprint.reduce((n, b) => n + b.stories, 0), s.stories);
  assert.equal(audit.byBlueprint.reduce((n, b) => n + b.missing, 0), s.missing);
});