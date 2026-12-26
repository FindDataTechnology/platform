// Facet Core surface consistency tests: the shared registry, the CLI usage,
// the facet-core skill, and the always-on pack prompt must not drift apart.
// Run: node --test facet/cli/core-alignment.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CORE_TOOL_NAMES } from "./core-tools.mjs";
import { CORE_USAGE } from "./core-commands.mjs";
import { FACET_CORE_BASE_PROMPT, buildPackSystemPrompt, packSkillBudget } from "./facet.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const FACET_CLI = path.join(HERE, "facet.js");
const CORE_SKILL = path.join(REPO, "packs", "facet-guide", "skills", "facet-core", "SKILL.md");
const read = (file) => fs.readFileSync(file, "utf8");

test("facet-core skill documents every registered Core tool and invents none", () => {
  const text = read(CORE_SKILL);
  const documented = new Set(text.match(/facet_core_[a-z0-9_]+/g) ?? []);
  assert.deepEqual(CORE_TOOL_NAMES.filter((name) => !documented.has(name)), [], "registered tools missing from facet-core/SKILL.md");
  assert.deepEqual([...documented].filter((name) => !CORE_TOOL_NAMES.includes(name)), [], "facet-core/SKILL.md names tools not in the registry");
});

test("facet core --help matches the shared usage and every declared subcommand", () => {
  const r = spawnSync(process.execPath, [FACET_CLI, "core", "--help"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), CORE_USAGE.trim());
  for (const sub of ["status", "tools", "call", "mcp", "install"]) {
    assert.match(CORE_USAGE, new RegExp(`\\b${sub}\\b`), `usage must mention ${sub}`);
  }
});

test("every pack prompt carries the Facet Core base entry unless facet-core skill is present", () => {
  const base = {
    pack: { id: "demo-pack", name: "演示包" },
    agent: { id: "tide-reviewer", name: "评审岗" },
    persona: { text: "你是评审岗。", source: "agents[reviewer].persona" },
    root: "/tmp/core-prompt-root",
  };
  const withoutCore = [{ name: "a-skill", description: "技能 A", body: "# A\n正文" }];
  const prompt = buildPackSystemPrompt({ ...base, skills: withoutCore, mcpTools: {}, mcpServers: [] });
  assert.ok(prompt.includes(FACET_CORE_BASE_PROMPT), "base entry should be injected into pack sessions");
  assert.match(prompt, /facet core status/, "base entry tells the agent how to self-check");
  assert.match(prompt, /facet core call <tool>/, "base entry tells the agent how to call Core via Bash");

  const withCore = [{ name: "facet-core", description: "Core skill", body: "# facet-core\nFULL BODY MARKER" }];
  const noDup = buildPackSystemPrompt({ ...base, skills: withCore, mcpTools: {}, mcpServers: [] });
  assert.ok(noDup.includes("FULL BODY MARKER"), "the skill body is still injected");
  assert.ok(!noDup.includes(FACET_CORE_BASE_PROMPT), "do not duplicate the compact entry when the full skill is present");
});

test("Facet Core base entry is counted in the pack skill budget", () => {
  const pack = { id: "budget-pack", name: "预算包" };
  const agent = { id: "reviewer", name: "评审岗" };
  const persona = { text: "你是评审岗。", source: "agents[reviewer].persona" };
  const skills = [
    { name: "a-skill", description: "技能 A", body: `# A\n${"a".repeat(500)}`, bodySource: "manifest" },
    { name: "b-skill", description: "技能 B", body: `# B\n${"b".repeat(500)}`, bodySource: "manifest" },
  ];
  const root = "/tmp/core-budget-root";
  const budget = packSkillBudget({ pack, agent, persona, skills, root });
  assert.ok(budget.introChars > FACET_CORE_BASE_PROMPT.length, "introChars must include the base entry");
  assert.equal(budget.usedChars, budget.introChars + skills[0].body.length + skills[1].body.length);
  assert.equal(budget.overflow, false);
});
