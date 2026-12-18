import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validatePackManifest } from "../lib/pack-manifest.js";

const PRESETS = new Set(["agent-work", "knowledge-curation", "episodic-trace", "graph-rag", "vector-only"]);
const PROFILES = new Set(["standard", "curator", "operator", "silent", "realtime"]);

function load(pack) {
  return JSON.parse(readFileSync(new URL(`../packs/${pack}/manifest.json`, import.meta.url), "utf8"));
}

test("memory and knowledge pack manifests declare the preset sections", () => {
  for (const pack of ["memory", "knowledge"]) {
    const manifest = load(pack);
    // `memory` is the existing five-axis declaration block (store/read/write/
    // process/schema); the preset selection rides `memoryPreset` so both can
    // coexist without one冒充 the other.
    assert.ok(PRESETS.has(manifest.memoryPreset.defaultMode), `${pack}: bad defaultMode`);
    for (const mode of manifest.memoryPreset.allowedModes) assert.ok(PRESETS.has(mode), `${pack}: bad allowedMode ${mode}`);
    assert.ok(PROFILES.has(manifest.notification.defaultProfile), `${pack}: bad notification profile`);
    assert.ok(Array.isArray(manifest.notification.channels) && manifest.notification.channels.length > 0);
    assert.equal(typeof manifest.knowledge.defaultProfile, "string");
    assert.ok(Array.isArray(manifest.knowledge.types) && manifest.knowledge.types.length > 0);
  }
});

test("extended manifests still pass the pack manifest validator", () => {
  for (const pack of ["memory", "knowledge"]) {
    const manifest = load(pack);
    const errors = validatePackManifest(manifest);
    assert.deepEqual(errors, [], `${pack}: ${JSON.stringify(errors)}`);
  }
});

test("memory pack stays on the conservative preset; knowledge pack curates", () => {
  assert.equal(load("memory").memoryPreset.defaultMode, "agent-work");
  assert.equal(load("memory").notification.defaultProfile, "standard");
  assert.equal(load("knowledge").memoryPreset.defaultMode, "knowledge-curation");
  assert.equal(load("knowledge").knowledge.reviewQueue.enabled, true);
});
