// ── Declarative module materialization in the hosted ACP workspace (§6.3) ───
//
// The runner writes into its own private workspace, never a user's home, so
// these tests assert on the layout under `<workspace>/`. Two claims: a module
// the catalog declares a spot for lands in the harness's native form, and a
// module it declares no spot for is named rather than guessed.
//
//   node --test agent-runner/test/modules.test.mjs

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const { materializeAcpWorkspace } = await import("../compose-acp.js");

const quietLog = { warn() {}, log() {} };

function entryWith(modules) {
  return {
    name: "agent1",
    metadata: {
      packId: "p1", agentId: "agent1", persona: "You are a test agent.",
      harness: "acp-claude-code", skills: [],
      ...modules,
    },
  };
}

test("a command and a rule land where the catalog says, in native form", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fdm-mod-"));
  try {
    const entry = entryWith({
      commands: [{ name: "review", description: "审阅变更", prompt: "Review the diff carefully." }],
      rules: [{ name: "no-tabs", content: "Use spaces, never tabs." }],
    });
    const spec = materializeAcpWorkspace({
      homeRoot: dir, agentKey: "k1", entry, skillContents: {}, harnessName: "acp-claude-code", log: quietLog,
    });
    const command = path.join(spec.workspace, ".claude", "commands", "review.md");
    const rule = path.join(spec.workspace, ".claude", "rules", "no-tabs.md");
    assert.ok(existsSync(command), "command landed under the declared commands dir");
    assert.match(readFileSync(command, "utf8"), /Review the diff carefully/);
    assert.ok(existsSync(rule), "rule landed under the declared rules dir");
    assert.match(readFileSync(rule, "utf8"), /Use spaces, never tabs/);
    assert.deepEqual(spec.unmappedModules, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a module with no declared location on the harness degrades with a warning", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fdm-mod2-"));
  try {
    // cursor's catalog record declares a skills dir and none of the four module
    // spots, so every declared module must be named and skipped — the honest
    // degradation, not a guessed path.
    const entry = entryWith({
      subagents: [{ name: "checker", description: "审阅", prompt: "Check the output." }],
      commands: [{ name: "go", description: "执行", prompt: "Do it." }],
    });
    const warnings = [];
    const spec = materializeAcpWorkspace({
      homeRoot: dir, agentKey: "k2", entry, skillContents: {}, harnessName: "cursor-agent",
      log: { warn: (m) => warnings.push(m), log() {} },
    });
    assert.deepEqual(spec.unmappedModules.sort(), ["commands", "subagents"], "both named as unmapped");
    assert.equal(existsSync(path.join(spec.workspace, ".cursor", "agents")), false, "no guessed subagents dir");
    assert.equal(existsSync(path.join(spec.workspace, ".cursor", "commands")), false, "no guessed commands dir");
    assert.ok(warnings.some((w) => w.includes("subagents")), "a recorded warning names the module");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pack declaring no modules composes byte-identically to before", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fdm-mod3-"));
  try {
    const spec = materializeAcpWorkspace({
      homeRoot: dir, agentKey: "k3", entry: entryWith({}), skillContents: {}, harnessName: "acp-claude-code", log: quietLog,
    });
    // Only the persona file exists; nothing under commands/rules/agents.
    assert.equal(readFileSync(path.join(spec.workspace, "CLAUDE.md"), "utf8").startsWith("You are a test agent."), true);
    assert.equal(existsSync(path.join(spec.workspace, ".claude", "commands")), false);
    assert.equal(existsSync(path.join(spec.workspace, ".claude", "rules")), false);
    assert.deepEqual(spec.unmappedModules, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
