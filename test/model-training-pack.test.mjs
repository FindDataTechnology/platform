import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validatePackManifest } from "../lib/pack-manifest.js";
import {
  satisfiesRange,
  validateAbilityManifest,
} from "../packages/facet-kernel/src/ability.js";
import { validateCapabilityDeclarations } from "../packages/facet-kernel/src/capability-assembly.js";
import { builtinByAnyName } from "../lib/builtin-capabilities.js";
import { packMcpPlan } from "../facet/cli/facet.js";
import {
  ALLOWED_CLI_COMMANDS,
  TOOLS,
  runTool,
  validateArtifactAgainstOntology,
} from "../server/model-training-mcp.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACK_DIR = path.join(ROOT, "packs", "model-training");
const ABILITY_DIR = path.join(ROOT, "abilities", "model-training");
const manifest = JSON.parse(fs.readFileSync(path.join(PACK_DIR, "manifest.json"), "utf8"));

const abilityFiles = fs
  .readdirSync(ABILITY_DIR)
  .filter((name) => name.endsWith(".json"))
  .sort();
const abilities = abilityFiles.map((name) =>
  JSON.parse(fs.readFileSync(path.join(ABILITY_DIR, name), "utf8"))
);

test("packs/model-training manifest passes shared pack validation", () => {
  assert.deepEqual(validatePackManifest(manifest), []);
  assert.equal(manifest.id, "model-training");
  assert.ok(Array.isArray(manifest.abilityRefs) && manifest.abilityRefs.length === 10);
  assert.deepEqual(validateCapabilityDeclarations(manifest.capabilities, manifest), []);
});

test("model-training skills embedded in manifest match disk files", () => {
  assert.ok(manifest.skills.length >= 2);
  for (const skill of manifest.skills) {
    const disk = fs.readFileSync(
      path.join(PACK_DIR, "skills", skill.name, "SKILL.md"),
      "utf8"
    );
    assert.equal(skill.content, disk, `${skill.name} embedded content must match disk`);
    assert.ok(skill.content.includes("护栏"), `${skill.name} must keep guardrails explicit`);
  }
});

test("model-training dashboard is embedded, disk-synced as workbench-spec/1 with a static preview", () => {
  assert.ok(Array.isArray(manifest.dashboards) && manifest.dashboards.length > 0);
  const board = manifest.dashboards[0];
  assert.equal(board.id, "pack-overview");
  const html = board.files[board.entry];
  const disk = fs.readFileSync(
    path.join(PACK_DIR, "dashboard", board.entry),
    "utf8"
  );
  assert.equal(html, disk);
  assert.ok(html.includes("模型训练"));
  assert.ok(html.includes("全局 Ability"));
  assert.ok(html.includes("model-training-lineage"));
  // add-dashboard-spec-migration: the board moved from a hand-written HTML page with a
  // live bridge script to a generated workbench-spec/1; index.html is a static preview only.
  assert.ok(html.includes("facet:static-preview"), "preview must declare itself static");
  assert.ok(!/<script|fetch\(|XMLHttpRequest/i.test(html), "preview must not carry script or data requests");
  const specText = board.files["web/spec.json"];
  assert.ok(typeof specText === "string" && specText.length > 0, "manifest must embed web/spec.json");
  assert.equal(specText, fs.readFileSync(path.join(PACK_DIR, "dashboard", "web", "spec.json"), "utf8"));
  const spec = JSON.parse(specText);
  assert.equal(spec.schema, "workbench-spec/1");
  assert.equal(spec.id, "pack-overview");
  assert.ok(JSON.stringify(spec).includes("model-training-lineage"), "spec must list the ability ref");
});

test("global model-training ability manifests validate and satisfy every pack abilityRef", () => {
  assert.equal(abilities.length, 10);
  const byId = new Map(abilities.map((a) => [a.id, a]));
  assert.equal(byId.size, 10, "ability ids must be unique");

  for (const ability of abilities) {
    const result = validateAbilityManifest(ability);
    assert.deepEqual(result, { ok: true, errors: [] }, `${ability.id} must validate`);
    assert.equal(ability.schema, "ability/1");
    assert.match(ability.version, /^1\.1\.\d+$/); // 1.1.x: manifest bump in 9b46db9f6a (ability presentation)
    assert.equal(ability.domain, "model-training");
    assert.ok(ability.skills.length > 0, `${ability.id} must carry skill instructions`);
    assert.ok(ability.contract.boundary.length > 0, `${ability.id} must state a boundary`);
  }

  for (const ref of manifest.abilityRefs) {
    const ability = byId.get(ref.id);
    assert.ok(ability, `abilityRef ${ref.id} has no manifest in abilities/model-training`);
    assert.ok(
      satisfiesRange(ability.version, ref.range || "*"),
      `ability ${ref.id}@${ability.version} must satisfy range ${ref.range}`
    );
  }
});

test("model-training pack declares toolkit, memory, ontology assets and synced skills", () => {
  assert.equal(manifest.skills.length, 4);
  assert.deepEqual(manifest.skills.map((s) => s.name), [
    "model-training-workflow",
    "model-training-admin",
    "model-training-memory",
    "model-training-ontology",
  ]);
  assert.equal(manifest.mcpServers.length, 2);
  const servers = new Map(manifest.mcpServers.map((s) => [s.registryName, s]));
  assert.equal(servers.get("fd-memory").allowTools.length, 8);
  assert.equal(servers.get("model-training").allowTools.length, 5);
  assert.equal(manifest.toolkits.length, 3);
  assert.deepEqual(manifest.toolkits.map((t) => t.id), ["training-loop", "training-memory", "training-ontology"]);
  for (const tk of manifest.toolkits) {
    assert.ok(tk.mcpServers.length > 0, `${tk.id} must bind MCP servers`);
    const refs = new Set(manifest.mcpServers.map((s) => s.registryName));
    for (const ref of tk.mcpServers) assert.ok(refs.has(ref.registryName), `${tk.id} references declared server`);
  }
  assert.equal(manifest.memory.store.home, "member");
  assert.equal(manifest.memory.read.scope, "own+shared");
  assert.equal(manifest.memory.read.budget, 1200);
  assert.equal(manifest.memory.write.authority, "private");
  assert.equal(manifest.memory.process.distill, "on");

  const ontology = JSON.parse(fs.readFileSync(path.join(PACK_DIR, "ontology", "model-training-ontology.json"), "utf8"));
  assert.equal(ontology.schema, "model-training-ontology/1");
  assert.equal(ontology.version, "1.0.0");
  assert.equal(ontology.entities.length, 8);
  assert.equal(ontology.relations.length, 11);
  assert.equal(ontology.events.length, 10);
  assert.equal(ontology.event_contract.write_gate, "validate_event");

  const recipe = JSON.parse(fs.readFileSync(path.join(PACK_DIR, "memory", "memory-recipe.json"), "utf8"));
  assert.equal(recipe.schema, "model-training-memory-recipe/1");
  assert.deepEqual(recipe.types.map((t) => t.type), [
    "run_memory",
    "decision_memory",
    "evidence_memory",
    "preference_memory",
    "artifact_index",
  ]);
  assert.deepEqual(Object.keys(recipe.recipes), [
    "continue_training_task",
    "audit_gate_decision",
    "prepare_eval_gate",
    "resolve_runtime_adapter",
  ]);
});

test("model-training builtin MCP server is registered and annotated consistently", () => {
  const rec = builtinByAnyName("model-training");
  assert.ok(rec, "model-training must be in builtin-capabilities.json");
  assert.equal(rec.impl, "server/model-training-mcp.js");
  assert.equal(rec.hosting, "platform-only");
  assert.ok(rec.faces.includes("annotated"));
  const annotations = JSON.parse(fs.readFileSync(path.join(ROOT, "builtin-annotations.json"), "utf8"));
  const entry = annotations.entries["model-training"];
  assert.ok(entry, "builtin-annotations.json must annotate model-training");
  for (const tool of TOOLS) {
    assert.ok(entry.annotation.tools[tool.name], `annotation missing tool ${tool.name}`);
  }
});

test("model-training ontology validates artifacts and event contract without fabricating values", () => {
  const validJob = {
    schema: "bench-observation-training-job.v1",
    job_id: "job-1",
    package_id: "pkg-1",
    dataset_id: "ds-1",
    config: {},
    seed: 7,
  };
  const ok = validateArtifactAgainstOntology(validJob);
  assert.equal(ok.ok, true);
  assert.equal(ok.entity_kind, "training_job");
  assert.deepEqual(ok.errors, []);

  const missing = validateArtifactAgainstOntology({ schema: "bench-observation-training-job.v1", job_id: "job-1" });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((e) => e.field === "package_id" && e.reason === "required"));
  assert.ok(missing.errors.some((e) => e.field === "seed" && e.reason === "required"));

  const goodEvent = {
    event_type: "dataset_exported",
    occurred_at: "2026-12-30T10:00:00Z",
    external_key: "event:dataset_exported:ds-1",
    payload: { dataset_id: "ds-1", manifest_digest: "abc", counts: { train: 1 } },
  };
  assert.equal(validateArtifactAgainstOntology(goodEvent).ok, true);

  const badEvent = validateArtifactAgainstOntology({
    event_type: "not_an_event",
    occurred_at: "yesterday",
    external_key: "wrong-prefix",
    payload: {},
  });
  assert.equal(badEvent.ok, false);
  assert.ok(badEvent.errors.some((e) => e.field === "event_type" && e.reason === "not_in_closed_set"));
  assert.ok(badEvent.errors.some((e) => e.field === "occurred_at" && e.reason === "invalid_iso8601"));
  assert.ok(badEvent.errors.some((e) => e.field === "external_key" && e.reason === "bad_prefix"));
});

test("model-training MCP tools expose toolkit/ontology/memory and enforce allowlist and CLI command set", async () => {
  assert.equal(TOOLS.length, 5);
  assert.equal(ALLOWED_CLI_COMMANDS.length, 19);
  const parse = (r) => JSON.parse(r.content[0].text);

  const info = await runTool({ name: "model_training_toolkit_info", args: {}, env: {} });
  assert.equal(info.isError, undefined);
  const infoPayload = parse(info);
  assert.equal(infoPayload.ok, true);
  assert.deepEqual(infoPayload.toolkits.map((t) => t.id), ["training-loop", "training-memory", "training-ontology"]);
  assert.equal(infoPayload.ontology.entities, 8);
  assert.equal(infoPayload.ontology.relations, 11);
  assert.equal(infoPayload.ontology.events, 10);

  const ontology = parse(await runTool({ name: "model_training_ontology", args: { section: "event_contract" }, env: {} }));
  assert.equal(ontology.ok, true);
  assert.equal(ontology.section, "event_contract");
  assert.equal(ontology.value.write_gate, "validate_event");

  const recipe = parse(await runTool({ name: "model_training_memory_recipe", args: { type: "decision_memory" }, env: {} }));
  assert.equal(recipe.ok, true);
  assert.equal(recipe.type.type, "decision_memory");

  const denied = await runTool({ name: "model_training_cli", args: { command: "adapter-status" }, env: { FACET_PACK_ALLOW_TOOLS: "model_training_ontology" } });
  assert.equal(denied.isError, true);
  assert.equal(parse(denied).error, "TOOL_NOT_ALLOWED");

  const badCli = await runTool({ name: "model_training_cli", args: { command: "rm -rf /" }, env: {} });
  assert.equal(badCli.isError, true);
  assert.equal(parse(badCli).error, "CLI_COMMAND_NOT_ALLOWED");
});

test("packMcpPlan mounts the model-training builtin stdio row with its declared allowlist", () => {
  const plan = packMcpPlan({
    harness: "doubao",
    mcpServers: manifest.mcpServers,
    obligations: { wired: [], skipped: [], httpRows: [], stdioRows: [] },
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    cwd: ROOT,
  });
  const row = plan.rows.find((r) => r.name === "model-training");
  assert.ok(row, "model-training stdio row must be mounted");
  assert.equal(row.type, "stdio");
  assert.ok(row.args[0].endsWith("server/model-training-mcp.js"));
  const allow = row.env.find((e) => e.name === "FACET_PACK_ALLOW_TOOLS");
  assert.ok(allow, "row must carry FACET_PACK_ALLOW_TOOLS");
  assert.equal(allow.value.split(",").length, 5);
  assert.ok(plan.rows.every((r) => r.name !== "fd-memory"), "fd-memory is not a local script");
  // With obligations disabled, fd-memory has no local script and is honestly
  // counted unresolved; the model-training row itself is on the wire.
  assert.equal(plan.unresolved, 1);
});
