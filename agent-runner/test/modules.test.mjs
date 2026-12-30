// ── Declarative module materialization in the hosted ACP workspace (§6.3) ───
//
// The runner writes into its own private workspace, never a user's home, so
// these tests assert on the layout under `<workspace>/`. Two claims: a module
// the catalog declares a spot for lands in the harness's native form, and a
// module it declares no spot for is named rather than guessed.
//
//   node --test agent-runner/test/modules.test.mjs

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    // cursor-agent also has no native spot for persona, so the context-landing
    // gate (harden-acp-runtime-boundary D4, covered by
    // test/runtime-boundary-closure.test.mjs) refuses this deployment unless we
    // opt into its recorded degrade mode. Here the subject is the MODULE
    // degradation, so the deployment-level degrade is the premise.
    const prevLanding = process.env.FACET_CONTEXT_LANDING;
    process.env.FACET_CONTEXT_LANDING = "degrade";
    let spec;
    try {
      spec = materializeAcpWorkspace({
        homeRoot: dir, agentKey: "k2", entry, skillContents: {}, harnessName: "cursor-agent",
        log: { warn: (m) => warnings.push(m), log() {} },
      });
    } finally {
      if (prevLanding === undefined) delete process.env.FACET_CONTEXT_LANDING;
      else process.env.FACET_CONTEXT_LANDING = prevLanding;
    }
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
    const claudeMd = readFileSync(spec.workspace + "/CLAUDE.md", "utf8");
    assert.match(claudeMd, /<!-- facet:instructions:p1:begin -->/, "persona lives in a managed block");
    assert.match(claudeMd, /You are a test agent\./, "persona text present");
    assert.equal(existsSync(spec.workspace + "/.claude/commands"), false);
    assert.equal(existsSync(path.join(spec.workspace, ".claude", "rules")), false);
    assert.deepEqual(spec.unmappedModules, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agent-written CLAUDE.md content outside the managed block survives re-materialize", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fdm-preserve-"));
  try {
    const entry = entryWith({});
    const spec1 = materializeAcpWorkspace({
      homeRoot: dir, agentKey: "k1", entry, skillContents: {}, harnessName: "acp-claude-code", log: quietLog,
    });
    // Simulate agent writing notes into CLAUDE.md (after the managed block)
    const claudeMd = path.join(spec1.workspace, "CLAUDE.md");
    let content = readFileSync(claudeMd, "utf8");
    content = content + "\n# My notes\n\nI like tea.\n";
    writeFileSync(claudeMd, content);
    // Re-materialize: persona should update, agent notes preserved
    const spec2 = materializeAcpWorkspace({
      homeRoot: dir, agentKey: "k1", entry, skillContents: {}, harnessName: "acp-claude-code", log: quietLog,
    });
    const after = readFileSync(path.join(spec2.workspace, "CLAUDE.md"), "utf8");
    assert.match(after, /I like tea\./, "agent-authored notes survive re-materialize");
    assert.match(after, /You are a test agent\./, "persona block still present");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("agent-authored skill in .claude/skills/ survives re-materialize", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fdm-skill-preserve-"));
  try {
    const entry = entryWith({});
    const spec1 = materializeAcpWorkspace({
      homeRoot: dir, agentKey: "k1", entry, skillContents: {}, harnessName: "acp-claude-code", log: quietLog,
    });
    // Agent puts a skill in .claude/skills/ that platform never wrote
    const agentSkillDir = path.join(spec1.workspace, ".claude", "skills", "my-custom-skill");
    mkdirSync(agentSkillDir, { recursive: true });
    writeFileSync(path.join(agentSkillDir, "SKILL.md"), "# My custom skill");
    // Re-materialize: agent skill must survive
    const spec2 = materializeAcpWorkspace({
      homeRoot: dir, agentKey: "k1", entry, skillContents: {}, harnessName: "acp-claude-code", log: quietLog,
    });
    const agentSkillFile = path.join(spec2.workspace, ".claude", "skills", "my-custom-skill", "SKILL.md");
    assert.ok(existsSync(agentSkillFile), "agent-authored skill survives");
    assert.match(readFileSync(agentSkillFile, "utf8"), /My custom skill/, "content intact");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("re-materialize deletes only platform-listed skill dirs; agent-owned dir survives and manifest stays platform-only", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fdm-skill-reverse-"));
  try {
    const entry1 = entryWith({ skills: ["pack-shared/SKILL.md"] });
    const spec1 = materializeAcpWorkspace({
      homeRoot: dir, agentKey: "k1", entry: entry1,
      skillContents: { "pack-shared/SKILL.md": "# Pack skill" },
      harnessName: "acp-claude-code", log: quietLog,
    });
    // Agent-authored skill: never listed in the platform manifest.
    const agentDir = path.join(spec1.workspace, ".claude", "skills", "my-custom-skill");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(path.join(agentDir, "SKILL.md"), "# Mine");

    // Re-materialize with the platform skill dropped from the descriptor.
    const entry2 = entryWith({ skills: [] });
    const spec2 = materializeAcpWorkspace({
      homeRoot: dir, agentKey: "k1", entry: entry2, skillContents: {},
      harnessName: "acp-claude-code", log: quietLog,
    });
    const packDir = path.join(spec2.workspace, ".claude", "skills", "pack-shared");
    assert.equal(existsSync(packDir), false, "platform-listed dir removed on re-materialize");
    assert.ok(existsSync(path.join(agentDir, "SKILL.md")), "agent-owned non-listed dir survives");
    const manifestPath = path.join(spec2.workspace, ".claude", "skills", ".facet-skills.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    assert.deepEqual(manifest, [], "manifest lists only platform dirs, now empty");
    assert.ok(!manifest.includes("my-custom-skill"), "agent dir is never registered in the manifest");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("old-shape CLAUDE.md (no marker) migrates to block form on first materialize", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fdm-migrate-"));
  try {
    // Pre-create CLAUDE.md in old shape (whole file = persona, no marker)
    const workspace = path.join(dir, "ws", "k1");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(path.join(workspace, "CLAUDE.md"), "You are a test agent.\n\nYou are serving as a standing A2A agent service; answer in text.");
    // Materialize: should detect old shape and convert to block form
    const entry = entryWith({});
    const spec = materializeAcpWorkspace({
      homeRoot: dir, agentKey: "k1", entry, skillContents: {}, harnessName: "acp-claude-code", log: quietLog,
    });
    const claudeMd = readFileSync(path.join(spec.workspace, "CLAUDE.md"), "utf8");
    assert.match(claudeMd, /<!-- facet:instructions:p1:begin -->/, "migrated to block form");
    assert.match(claudeMd, /You are a test agent\./, "persona content preserved");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
