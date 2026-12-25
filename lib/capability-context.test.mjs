// Unit tests: lib/capability-context.js — build the focused harness context
// from a capability-set/1 snapshot. Selected skill bodies are injected, the
// unselected catalog stays out, missing packs degrade with honest notes, and
// the budget bounds skill-body size.
//
// Run: node --test lib/capability-context.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CAPABILITY_CONTEXT_SCHEMA,
  buildCapabilityContext,
  loadCapabilitySkill,
  resolveCapabilityContextPacksDir,
  stripSkillFrontmatter,
} from "./capability-context.js";
import { catalogFromPacksDir } from "./capability-catalog.js";
import {
  capabilityAtomsFromManifest,
  resolveCapabilitySet,
} from "../packages/facet-kernel/src/capability-assembly.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_PACKS = path.resolve(HERE, "..", "packs");

function writeTempPacks() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-capability-context-"));
  const packsDir = path.join(root, "packs");
  const packDir = path.join(packsDir, "demo-pack");
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(packDir, "skills", "beta"), { recursive: true });
  fs.writeFileSync(
    path.join(packDir, "skills", "alpha", "SKILL.md"),
    "---\nname: alpha\ndescription: 甲技能\nallowed-tools: Bash(demo:*)\n---\n\n# Alpha\nALPHA-BODY-MARKER " + "甲".repeat(180) + "\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(packDir, "skills", "beta", "SKILL.md"),
    "---\nname: beta\n---\n\n# Beta\nBETA-UNSELECTED-MARKER\n",
    "utf8",
  );
  const manifest = {
    id: "demo-pack",
    name: "演示包",
    version: "1.0.0",
    skills: [
      { name: "alpha", description: "甲技能" },
      { name: "beta", description: "乙技能" },
    ],
    capabilities: [
      { id: "alpha", kind: "skill", ref: "alpha", summary: "甲能力", triggers: ["新需求"], cost: 300 },
      { id: "beta", kind: "skill", ref: "beta", summary: "乙能力", triggers: ["派任务"], cost: 200 },
    ],
  };
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  const snapshot = resolveCapabilitySet({
    goal: "来了一个新需求",
    catalog: capabilityAtomsFromManifest(manifest),
    permissions: [],
    budget: {},
  });
  return { root, packsDir, manifest, snapshot };
}

test("buildCapabilityContext: injects selected skill body, excludes unselected catalog", () => {
  const { packsDir, snapshot } = writeTempPacks();
  assert.deepEqual(snapshot.selected.map((s) => s.id), ["demo-pack:alpha"]);
  const built = buildCapabilityContext({ capabilitySet: snapshot, packsDir, env: {} });
  assert.equal(built.schema, CAPABILITY_CONTEXT_SCHEMA);
  assert.equal(built.mounted.schema, CAPABILITY_CONTEXT_SCHEMA);
  assert.equal(built.mounted.digest, snapshot.digest);
  assert.deepEqual(built.mounted.selected, ["demo-pack:alpha"]);
  assert.ok(built.systemPrompt.includes(snapshot.digest));
  assert.ok(built.systemPrompt.includes("来了一个新需求"));
  assert.ok(built.systemPrompt.includes("demo-pack:alpha"));
  assert.ok(built.systemPrompt.includes("甲能力"));
  assert.ok(built.systemPrompt.includes("ALPHA-BODY-MARKER"));
  assert.ok(!built.systemPrompt.includes("allowed-tools:"), "frontmatter stripped");
  assert.ok(!built.systemPrompt.includes("BETA-UNSELECTED-MARKER"), "unselected skill body never injected");
  assert.ok(!built.systemPrompt.includes("demo-pack:beta"), "unselected capability not listed");
  assert.equal(built.mounted.skills.length, 1);
  assert.equal(built.mounted.skills[0].injected, true);
  assert.equal(built.mounted.skills[0].truncated, false);
  assert.equal(built.mounted.skills[0].capabilityId, "demo-pack:alpha");
  assert.ok(built.mounted.usedChars > 0);
  assert.deepEqual(built.mounted.missingSkills, []);
  assert.equal(built.mounted.promptChars, built.systemPrompt.length);
});

test("buildCapabilityContext: missing packs/skill body degrades with an explicit note", () => {
  const { snapshot } = writeTempPacks();
  const built = buildCapabilityContext({ capabilitySet: snapshot, packsDir: path.join(os.tmpdir(), "no-such-packs-dir-xyz"), env: {} });
  assert.ok(built);
  assert.ok(built.systemPrompt.includes("demo-pack:alpha"));
  assert.ok(built.systemPrompt.includes("正文不可得"));
  assert.equal(built.mounted.skills[0].injected, false);
  assert.ok(built.mounted.missingSkills.some((m) => m.capabilityId === "demo-pack:alpha"));
});

test("buildCapabilityContext: skill bodies respect budget and mark truncation/skip", () => {
  const { packsDir, snapshot } = writeTempPacks();
  const truncated = buildCapabilityContext({ capabilitySet: snapshot, packsDir, env: {}, budgetChars: 60 });
  assert.ok(truncated.mounted.usedChars <= 60);
  assert.ok(truncated.mounted.usedChars > 0);
  assert.equal(truncated.mounted.skills[0].injected, true);
  assert.equal(truncated.mounted.skills[0].truncated, true);
  assert.ok(truncated.mounted.truncatedSkills.includes("demo-pack:alpha"));
  assert.ok(truncated.systemPrompt.includes("正文已截断"));
  assert.ok(truncated.systemPrompt.includes("ALPHA-BODY-MARKER"));

  const skipped = buildCapabilityContext({ capabilitySet: snapshot, packsDir, env: {}, budgetChars: 0 });
  assert.equal(skipped.mounted.skills[0].injected, false);
  assert.ok(skipped.systemPrompt.includes("正文超出本次上下文预算"));
  assert.ok(skipped.mounted.missingSkills.some((m) => m.reason === "budget-exhausted"));
});

test("buildCapabilityContext: MCP capabilities are declared honestly; malformed/missing snapshots return null", () => {
  const mcpSnapshot = {
    schema: "capability-set/1",
    goal: "调用演示 MCP",
    role: null,
    selected: [{ id: "demo-pack:mcp.demo", pack: "demo-pack", kind: "mcp", ref: "demo", summary: "演示 MCP 服务", cost: 600 }],
    deferred: [],
    excluded: [],
    budget: { maxTokens: 8000, usedTokens: 600 },
  };
  const built = buildCapabilityContext({ capabilitySet: mcpSnapshot, packsDir: path.join(os.tmpdir(), "nope"), env: {} });
  assert.ok(built.systemPrompt.includes("MCP 能力"));
  assert.ok(built.systemPrompt.includes("demo-pack:mcp.demo"));
  assert.ok(built.systemPrompt.includes("不要假装调用"));
  assert.deepEqual(built.mounted.mcp, ["demo-pack:mcp.demo"]);
  assert.equal(built.mounted.skills.length, 0);

  assert.equal(buildCapabilityContext({ capabilitySet: null, packsDir: REPO_PACKS, env: {} }), null);
  assert.equal(buildCapabilityContext({ capabilitySet: { schema: "capability-set/0", selected: [] }, packsDir: REPO_PACKS, env: {} }), null);
});

test("buildCapabilityContext: real repo packs resolve proposer role and inject all 3 selected guides", () => {
  const { atoms } = catalogFromPacksDir(REPO_PACKS);
  const snapshot = resolveCapabilitySet({
    goal: "来了一个新需求，想对齐目标判断该走 deep 还是 demo，然后走全流程",
    role: "proposer",
    catalog: atoms,
    permissions: [],
    budget: {},
  });
  assert.deepEqual(snapshot.selected.map((s) => s.id).sort(), [
    "tide-guide:tide-explore",
    "tide-guide:tide-flow",
    "tide-guide:tide-goal",
  ]);
  const built = buildCapabilityContext({ capabilitySet: snapshot, packsDir: REPO_PACKS, env: {} });
  assert.equal(built.mounted.skills.length, 3);
  assert.ok(built.mounted.skills.every((s) => s.injected && !s.truncated));
  assert.ok(built.mounted.usedChars > 10_000);
  assert.ok(built.systemPrompt.includes("tide-guide:tide-flow"));
  assert.ok(built.systemPrompt.includes(snapshot.digest));
});

test("buildCapabilityContext: carries verificationCalibrations into prompt and mounted context; absent → no block", () => {
  const { packsDir, snapshot } = writeTempPacks();
  const calibrations = [
    { revisionId: "prop:verification-system:global:calibrate-acceptance", acceptanceGuide: "交付前必须附真实 curl 输出与退出码；禁止只写“已通过”。" },
    { acceptanceGuide: "缺少证据时明确说明缺口。" },
  ];
  const built = buildCapabilityContext({ capabilitySet: snapshot, packsDir, env: {}, verificationCalibrations: calibrations });
  assert.ok(built.systemPrompt.includes("### 验收校准（验证体系已应用）"));
  assert.ok(built.systemPrompt.includes("[验收校准 prop:verification-system:global:calibrate-acceptance] 交付前必须附真实 curl 输出与退出码"));
  assert.ok(built.systemPrompt.includes("缺少证据时明确说明缺口"));
  assert.ok(built.systemPrompt.includes("确定性验收项仍照常执行"));
  assert.deepEqual(built.mounted.calibrations, [
    { revisionId: "prop:verification-system:global:calibrate-acceptance", acceptanceGuide: "交付前必须附真实 curl 输出与退出码；禁止只写“已通过”。" },
    { revisionId: null, acceptanceGuide: "缺少证据时明确说明缺口。" },
  ]);
  assert.equal(built.mounted.promptChars, built.systemPrompt.length);

  const plain = buildCapabilityContext({ capabilitySet: snapshot, packsDir, env: {} });
  assert.equal(plain.systemPrompt.includes("验收校准"), false);
  assert.equal(Object.hasOwn(plain.mounted, "calibrations"), false);

  const onlyBad = buildCapabilityContext({ capabilitySet: snapshot, packsDir, env: {}, verificationCalibrations: [{ revisionId: "x" }, null, { acceptanceGuide: "  " }] });
  assert.equal(onlyBad.systemPrompt.includes("验收校准"), false);
});

test("loaders: frontmatter strip, manifest content fallback, path segment validation", () => {
  assert.equal(stripSkillFrontmatter("---\nname: x\n---\nbody\n"), "body");
  assert.equal(stripSkillFrontmatter("no frontmatter"), "no frontmatter");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-capability-context-load-"));
  const packsDir = path.join(root, "packs");
  fs.mkdirSync(path.join(packsDir, "p"), { recursive: true });
  fs.writeFileSync(path.join(packsDir, "p", "manifest.json"), JSON.stringify({
    id: "p",
    skills: [{ name: "inline", content: "---\nname: inline\n---\nINLINE-BODY" }],
  }), "utf8");
  assert.equal(loadCapabilitySkill({ packsDir, pack: "p", ref: "inline" }).bodySource, "manifest.skills[].content");
  assert.match(loadCapabilitySkill({ packsDir, pack: "p", ref: "inline" }).body, /INLINE-BODY/);
  assert.equal(loadCapabilitySkill({ packsDir, pack: "../escape", ref: "x" }).body, null);
  assert.equal(resolveCapabilityContextPacksDir({ packsDir, env: {}, cwd: root }), path.resolve(packsDir));
});