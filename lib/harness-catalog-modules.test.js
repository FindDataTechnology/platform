// Tests for catalog module landing spots (openspec: harness-library-modules 2.3).
// Run: node --test lib/harness-catalog-modules.test.js

import test from "node:test";
import assert from "node:assert/strict";

const { HARNESS_CATALOG, validateHarnessCatalog, moduleTarget, getHarness } = await import("./harness-catalog.js");

test("every declared module dir is a ~/ or absolute path", () => {
  for (const h of HARNESS_CATALOG.harnesses) {
    for (const key of ["commandsDir", "rulesDir", "subagentsDir", "instructionsFile"]) {
      const v = h.install?.[key];
      if (v !== undefined) assert.match(v, /^(~\/|\/)/, `${h.id}.install.${key}`);
    }
  }
});

test("a non-path module value is refused, not crashed on", () => {
  const doc = { harnesses: [{ id: "x", install: { skillsDir: "~/x/skills", mcpFile: "~/x.json", mcpShape: { format: "json" }, commandsDir: "commands" } }] };
  const errs = validateHarnessCatalog(doc);
  assert.ok(errs.some((e) => e.includes("commandsDir")), errs.join("; "));
});

test("absent fields are not an error — absence means the harness lacks the module", () => {
  const doc = { harnesses: [{ id: "y", install: { skillsDir: "~/y/skills", mcpFile: "~/y.json", mcpShape: { format: "json" } } }] };
  assert.deepEqual(validateHarnessCatalog(doc), []);
});

test("moduleTarget maps each kind and returns null when undeclared", () => {
  assert.equal(moduleTarget("claude-code", "instructions"), "~/.claude/CLAUDE.md");
  assert.equal(moduleTarget("claude-code", "subagents"), "~/.claude/agents");
  assert.equal(moduleTarget("codex", "subagents"), null, "codex has no verified subagents dir");
  assert.equal(moduleTarget("gemini-cli", "rules"), null);
  assert.equal(moduleTarget("nope", "rules"), null);
  assert.equal(moduleTarget("claude-code", "hooks"), null);
});

// acp-harness-execute-rollout 3.3: module landing spots are an install-side
// commitment tied to the catalog's three pieces (declared install facet, an
// install verification record, and the execute gate). This is a rule-based
// invariant, not a brittle snapshot list: a household added to the catalog
// does not silently make its module dirs load-bearing, and an install=full
// record must carry a real rig/CI run record rather than an empty placeholder.

const KIND_FIELD = Object.freeze([
  ["commands", "commandsDir"],
  ["rules", "rulesDir"],
  ["subagents", "subagentsDir"],
  ["instructions", "instructionsFile"],
]);

test("every execute-facet household resolves back through the catalog", () => {
  for (const h of HARNESS_CATALOG.harnesses) {
    if (!h.execute) continue;
    assert.equal(getHarness(h.id)?.id, h.id, `${h.id} must resolve to its own record`);
    for (const name of h.execute.names ?? []) {
      assert.ok(getHarness(name), `runner name '${name}' must resolve to a catalog record`);
    }
  }
});

test("declared module targets resolve through moduleTarget; install=full cites a real run", () => {
  for (const h of HARNESS_CATALOG.harnesses) {
    for (const [kind, field] of KIND_FIELD) {
      const declared = h.install?.[field];
      if (declared === undefined || declared === null) continue;
      assert.equal(moduleTarget(h.id, kind), declared, `${h.id}.${field} must resolve through moduleTarget`);
    }
    if (h.verified?.install === "full") {
      const evidence = h.verified.evidence ?? "";
      assert.ok(typeof evidence === "string" && evidence.trim().length > 0, `${h.id}: install=full must carry a run record`);
      // A launcher/handshake claim is not a run: the record must cite a real
      // rig turn, a double reading, a direct reading, or a CI harness verify.
      assert.match(evidence, /rig|turn|双读数|direct=|CI|real turn/, `${h.id}: install=full evidence must cite a real rig/CI run, not a placeholder`);
    }
  }
});

test("an unverified install target stays absent from module dirs", () => {
  const workbuddy = getHarness("workbuddy");
  assert.equal(workbuddy.install.instructionsFile, undefined, "unverified harnesses stay absent");
  assert.equal(workbuddy.install.commandsDir, undefined, "unverified harnesses stay absent");
});
