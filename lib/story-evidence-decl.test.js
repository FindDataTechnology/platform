// Tests for lib/story-evidence-decl.js (openspec: story-evidence-binding 1.x).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ACCEPTANCE_DECL_FILE, readAcceptanceDecl, validateAcceptanceDecl } from "./story-evidence-decl.js";
import { evidenceFromGate } from "./story-verdict.js";
import { buildTideTaskCard } from "../server/tide-task-card.js";
import { buildAcceptanceProbe } from "../server/tide-acceptance-probe.js";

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
    target: node --test test/x.test.mjs
    expect: "8 pass"
`,
  });
  const r = readAcceptanceDecl(dir);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.scenarios.length, 1);
  assert.equal(r.scenarios[0].id, "us-x.ac-1");
  assert.equal(r.scenarios[0].kind, "command-succeeds");
  // `target` is the field the card tier keeps (run-card-bridge criterionOf) —
  // a declaration that spells the command any other way loses it in transport.
  assert.equal(r.scenarios[0].target, "node --test test/x.test.mjs");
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

// The producer only mints an id; the story climbs on what the REAL gate probe
// hands the aggregator. That shape is a string description, not the object the
// older unit test invented — reading `.at` off it yields String.prototype.at and
// silently unbound every item (measured 2026-12-11 on this change's own card).
test("a passing card item, as the REAL gate probe reports it, becomes story evidence with a timestamp", async () => {
  const card = buildTideTaskCard({
    taskId: "bl-us-x",
    prompt: "preflight",
    waveId: "w",
    changeId: "my-change",
    repo: process.cwd(),
    baseSha: "0".repeat(40),
    branch: "test",
    fileWhitelist: ["./"],
    acceptance: [{ id: "us-x.ac-1", kind: "command-succeeds", target: "true" }],
    deadlineSeconds: 60,
  });
  const items = await buildAcceptanceProbe(card, { exitCode: 0, workspace: process.cwd() })();
  assert.equal(items.length, 1);
  assert.equal(items[0].status, "pass");
  assert.equal(typeof items[0].evidence, "string", "the probe describes evidence as text — the shape the aggregator must tolerate");

  const settledAt = "2026-12-11T09:00:00.000Z";
  const out = evidenceFromGate("my-change", {
    verdict: "pass",
    checks: [{ id: "acceptance", status: "pass", evidence: { items } }],
    settledAt,
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].storyId, "us-x");
  assert.equal(out[0].scenarioId, "ac-1");
  assert.equal(out[0].at, settledAt, "a string description must not swallow the gate's settledAt");
});

// ── regate merged-mode tree declarations (2026-12-11) ──────────────────────
// A declaration that postdates the card must still be readable when re-judging:
// equip-proposer-product-blueprint's ac-pb-1/2 were added hours after the card
// was built, and its change had already been archived. The regate path reads
// this function against the CURRENT tree (active dir, then archive).
test("readAcceptanceDecl emits card vocabulary usable by regate's tree-wins union", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "decl-"));
  try {
    fs.writeFileSync(path.join(dir, ACCEPTANCE_DECL_FILE), [
      "scenarios:",
      "  - story: us-demo",
      "    scenario: ac-1",
      "    kind: command-succeeds",
      "    command: node --test x.test.mjs",
      '    expect: "8 pass"',
    ].join("\n"));
    const { ok, scenarios } = readAcceptanceDecl(dir);
    assert.equal(ok, true);
    assert.deepEqual(scenarios, [
      { id: "us-demo.ac-1", story: "us-demo", scenario: "ac-1", kind: "command-succeeds", target: "node --test x.test.mjs", expect: "8 pass" },
    ]);
    // The union in tide-acceptance-probe dedupes by id: a tree scenario whose id
    // matches a frozen one must REPLACE it (tree wins), and a tree-only id is
    // appended. Assert the id is the dotted key the union relies on.
    assert.match(scenarios[0].id, /^us-demo\.ac-1$/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
