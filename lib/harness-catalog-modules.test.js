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

test("only verified harnesses carry module dirs", () => {
  const withDirs = HARNESS_CATALOG.harnesses.filter((h) => h.install && (h.install.commandsDir || h.install.instructionsFile)).map((h) => h.id).sort();
  assert.deepEqual(withDirs, ["claude-code", "codex", "gemini-cli", "opencode"]);
  assert.equal(getHarness("workbuddy").install.instructionsFile, undefined, "unverified harnesses stay absent");
});
