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

test("model-training dashboard is embedded, disk-synced and exposes live runtime bridge", () => {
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
  for (const marker of [
    'id="facet-live-status"',
    'id="facet-live-panel"',
    "facet:pack-runtime-v1",
    'data-live-action="refresh-runtime"',
    'data-live-action="open-runtime"',
    "facet:workbench-action",
  ]) {
    assert.ok(html.includes(marker), `dashboard missing live bridge marker: ${marker}`);
  }
});

test("global model-training ability manifests validate and satisfy every pack abilityRef", () => {
  assert.equal(abilities.length, 10);
  const byId = new Map(abilities.map((a) => [a.id, a]));
  assert.equal(byId.size, 10, "ability ids must be unique");

  for (const ability of abilities) {
    const result = validateAbilityManifest(ability);
    assert.deepEqual(result, { ok: true, errors: [] }, `${ability.id} must validate`);
    assert.equal(ability.schema, "ability/1");
    assert.equal(ability.version, "1.0.0");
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