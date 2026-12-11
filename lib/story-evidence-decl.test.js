// Tests for lib/story-evidence-decl.js (openspec: story-evidence-binding 1.x).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ACCEPTANCE_DECL_FILE, readAcceptanceDecl, validateAcceptanceDecl } from "./story-evidence-decl.js";

function tmpChange(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "decl-"));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}

const blueprints = () => [
  {
    product: "p",
    doc: {
      user_stories: [
        {
          id: "us-x",
          acceptance: [{ id: "ac-1" }, { id: "ac-2" }],
          links: { changes: ["my-change"] },
        },
      ],
    },
  },
];

test("missing file is ok with zero scenarios (most changes declare none)", () => {
  const dir = tmpChange();
  const r = readAcceptanceDecl(dir);
  assert.equal(r.ok, true);
  assert.deepEqual(r.scenarios, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a valid declaration mints dotted ids with payload carried", () => {
  const dir = tmpChange({
    [ACCEPTANCE_DECL_FILE]: `scenarios:
  - story: us-x
    scenario: ac-1
    kind: command-succeeds
    command: node --test test/x.test.mjs
    expect: "8 pass"
`,
  });
  const r = readAcceptanceDecl(dir);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.scenarios.length, 1);
  assert.equal(r.scenarios[0].id, "us-x.ac-1");
  assert.equal(r.scenarios[0].kind, "command-succeeds");
  assert.equal(r.scenarios[0].command, "node --test test/x.test.mjs");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("bad ids and missing kind are each named", () => {
  const dir = tmpChange({
    [ACCEPTANCE_DECL_FILE]: `scenarios:
  - story: "bad id!"
    scenario: ac-1
    kind: file-contains
  - story: us-x
    scenario: ac-2
`,
  });
  const r = readAcceptanceDecl(dir);
  assert.equal(r.ok, false);
  const codes = r.errors.map((e) => e.code);
  assert.ok(codes.includes("ACCEPTANCE_STORY_INVALID"), JSON.stringify(codes));
  assert.ok(codes.includes("ACCEPTANCE_KIND_MISSING"), JSON.stringify(codes));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("unparseable YAML is red, never silently empty", () => {
  const dir = tmpChange({ [ACCEPTANCE_DECL_FILE]: "scenarios: [unclosed" });
  const r = readAcceptanceDecl(dir);
  assert.equal(r.ok, false);
  assert.equal(r.errors[0].code, "ACCEPTANCE_YAML_INVALID");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("validation: known story+scenario+registered relation passes", () => {
  const r = validateAcceptanceDecl({ changeId: "my-change", scenarios: [{ id: "us-x.ac-1", story: "us-x", scenario: "ac-1" }], blueprints: blueprints() });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test("validation: unknown story / unknown scenario / unregistered relation each red and named", () => {
  const unknownStory = validateAcceptanceDecl({ changeId: "my-change", scenarios: [{ id: "us-ghost.ac-1", story: "us-ghost", scenario: "ac-1" }], blueprints: blueprints() });
  assert.equal(unknownStory.ok, false);
  assert.equal(unknownStory.errors[0].code, "ACCEPTANCE_STORY_UNKNOWN");

  const unknownScenario = validateAcceptanceDecl({ changeId: "my-change", scenarios: [{ id: "us-x.ac-999", story: "us-x", scenario: "ac-999" }], blueprints: blueprints() });
  assert.equal(unknownScenario.ok, false);
  assert.equal(unknownScenario.errors[0].code, "ACCEPTANCE_SCENARIO_UNKNOWN");
  assert.match(unknownScenario.errors[0].message, /ac-1/, "names the scenarios that DO exist");

  const unregistered = validateAcceptanceDecl({ changeId: "another-change", scenarios: [{ id: "us-x.ac-1", story: "us-x", scenario: "ac-1" }], blueprints: blueprints() });
  assert.equal(unregistered.ok, false);
  assert.equal(unregistered.errors[0].code, "ACCEPTANCE_RELATION_UNREGISTERED");
});
