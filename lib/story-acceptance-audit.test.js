// Pure BDD acceptance audit + coverage gate tests (story-acceptance-audit/1).
// Run: node --test lib/story-acceptance-audit.test.js
import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCEPTANCE_AUDIT_SCHEMA,
  acceptanceGateForChange,
  buildAcceptanceAudit,
  storyScenarioIds,
  summarizeBoardAcceptance,
} from "./story-acceptance-audit.js";

const bp = (stories, id = "demo") => ({
  id,
  file: `product-blueprints/${id}.yaml`,
  doc: { user_stories: stories },
});
const story = (id, scenarios, extra = {}) => ({
  id,
  title: `title ${id}`,
  status: "ready",
  links: { changes: ["c1"] },
  acceptance: scenarios.map((sid) => ({ id: sid })),
  ...extra,
});
const decl = (...pairs) => ({
  ok: true,
  scenarios: pairs.map(([s, a]) => ({ id: `${s}.${a}`, story: s, scenario: a, kind: "command-succeeds" })),
});

test("storyScenarioIds: authored ids preserved, missing ids default A1..An", () => {
  assert.deepEqual(storyScenarioIds({ acceptance: [{ id: "ac-x" }, {}, { id: "ac-z" }] }), ["ac-x", "A2", "ac-z"]);
  assert.deepEqual(storyScenarioIds({}), []);
});

test("coverage gate: open missing/partial is red; complete is green; archived is warning only", () => {
  const blueprints = [bp([story("s1", ["A1", "A2"])])];
  const missing = acceptanceGateForChange({ changeId: "c1", proposalStories: ["s1"], acceptanceDecl: null, blueprints });
  assert.equal(missing.ok, false);
  assert.equal(missing.errors.length, 2);
  assert.equal(missing.errors[0].code, "SCENARIO_NOT_DECLARED");
  assert.equal(missing.coverage.ratio, 0);

  const partial = acceptanceGateForChange({
    changeId: "c1",
    proposalStories: ["s1"],
    acceptanceDecl: decl(["s1", "A1"]),
    blueprints,
  });
  assert.equal(partial.ok, false);
  assert.deepEqual(partial.coverage.missing, [{ story: "s1", scenario: "A2" }]);
  assert.equal(partial.coverage.ratio, 0.5);

  const complete = acceptanceGateForChange({
    changeId: "c1",
    proposalStories: ["s1"],
    acceptanceDecl: decl(["s1", "A1"], ["s1", "A2"]),
    blueprints,
  });
  assert.equal(complete.ok, true);
  assert.equal(complete.coverage.ratio, 1);

  const archived = acceptanceGateForChange({
    changeId: "old",
    archived: true,
    proposalStories: ["s1"],
    acceptanceDecl: null,
    blueprints,
  });
  assert.equal(archived.ok, true);
  assert.equal(archived.warnings.length, 2);
  assert.equal(archived.warnings[0].code, "SCENARIO_NOT_DECLARED");
  assert.equal(archived.warnings[0].legacy, true);
});

test("coverage gate: story:none, no proposal stories, unknown story, invalid decl do not double-report", () => {
  const blueprints = [bp([story("s1", ["A1"])])];
  assert.equal(acceptanceGateForChange({ changeId: "c", storyNone: true, blueprints }).ok, true);
  assert.equal(acceptanceGateForChange({ changeId: "c", proposalStories: [], blueprints }).ok, true);
  assert.equal(acceptanceGateForChange({ changeId: "c", proposalStories: ["unknown"], blueprints }).ok, true);
  assert.equal(
    acceptanceGateForChange({ changeId: "c", proposalStories: ["s1"], acceptanceDecl: { ok: false, errors: [{ message: "bad" }] }, blueprints }).ok,
    true,
  );
});

test("buildAcceptanceAudit: per-story / per-blueprint coverage and change debt split", () => {
  const blueprints = [
    bp([story("s1", ["A1", "A2"]), story("s2", ["A1"])], "alpha"),
    bp([story("s3", ["A1"])], "beta"),
  ];
  const changes = [
    { changeId: "c1", archived: false, stories: ["s1"], acceptanceDecl: decl(["s1", "A1"]) },
    { changeId: "c2", archived: true, stories: ["s3"], acceptanceDecl: { ok: true, scenarios: [] } },
    { changeId: "c3", archived: false, storyNone: true, stories: [], acceptanceDecl: { ok: true, scenarios: [] } },
  ];
  const audit = buildAcceptanceAudit({ blueprints, changes });
  assert.equal(audit.schema, ACCEPTANCE_AUDIT_SCHEMA);
  assert.equal(audit.summary.blueprints, 2);
  assert.equal(audit.summary.stories, 3);
  assert.equal(audit.summary.scenarios, 4);
  assert.equal(audit.summary.declared, 1);
  assert.equal(audit.summary.missing, 3);
  assert.equal(audit.summary.storiesFullyDeclared, 0);
  assert.equal(audit.summary.changes.total, 3);
  assert.equal(audit.summary.changes.withDeclarations, 1);
  assert.equal(audit.summary.changes.withoutDeclarations, 2);
  assert.equal(audit.summary.changes.openGateFailures, 1);
  assert.equal(audit.summary.changes.archivedWithStoriesMissingDeclarations, 1);
  assert.equal(audit.byBlueprint.find((b) => b.blueprint === "alpha").declared, 1);
  assert.equal(audit.byBlueprint.find((b) => b.blueprint === "alpha").scenarios, 3);
  assert.equal(audit.byBlueprint.find((b) => b.blueprint === "beta").missing, 1);
  const s1 = audit.stories.find((s) => s.storyId === "s1");
  assert.deepEqual(s1.missingScenarios, ["A2"]);
  assert.deepEqual(s1.declaredByChanges, ["c1"]);

  const scoped = buildAcceptanceAudit({ blueprints, changes, blueprintId: "beta" });
  assert.equal(scoped.summary.blueprints, 1);
  assert.equal(scoped.summary.stories, 1);
  assert.equal(scoped.summary.scenarios, 1);
  assert.equal(scoped.summary.changes.openGateFailures, 1); // gate still sees all blueprints
});

test("summarizeBoardAcceptance: available:false without coverage; aggregates coverage otherwise", () => {
  assert.equal(summarizeBoardAcceptance([{ id: "x" }]).available, false);
  const s = summarizeBoardAcceptance([
    { scenarioCoverage: { total: 2, declared: 1, missing: ["A2"] } },
    { scenarioCoverage: { total: 1, declared: 1, missing: [] } },
    { scenarioCoverage: { total: 0, declared: 0, missing: [] } },
  ]);
  assert.equal(s.available, true);
  assert.equal(s.stories, 3);
  assert.equal(s.scenarios, 3);
  assert.equal(s.declared, 2);
  assert.equal(s.missing, 1);
  assert.equal(s.storiesFullyDeclared, 1);
  assert.equal(s.coverageRatio, 0.667);
});