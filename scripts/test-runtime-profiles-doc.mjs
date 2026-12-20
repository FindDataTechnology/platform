#!/usr/bin/env node
// ── Runtime profile docs calibration tests (runtime-profile 8.1) ──
//
// Pins docs/runtime-profiles.md against the tier table and the harness catalog:
//   - every tier's four axes + subagent cap match lib/runtime-profiles.json;
//   - every execute harness's knob column matches catalog `runtimeKnobs`;
//   - install-only harnesses carry no knob row;
//   - the benefit section honestly marks unmeasured tiers 未测.
//
// Run: node --test scripts/test-runtime-profiles-doc.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const profiles = JSON.parse(readFileSync(join(REPO_ROOT, "lib/runtime-profiles.json"), "utf8"));
const doc = readFileSync(join(REPO_ROOT, "docs/runtime-profiles.md"), "utf8");

const { runtimeKnobsFor, executeHarnessIds, HARNESSES } = await import(
  "../lib/harness-catalog.js"
);
const installOnlyIds = HARNESSES.filter((h) => !h.execute).map((h) => h.id);

function tableRows(headerLabel) {
  const lines = doc.split("\n");
  const head = lines.findIndex((l) => l.trim().startsWith("|") && l.includes(headerLabel));
  assert.ok(head >= 0, `doc table headed by ${headerLabel} not found`);
  const rows = [];
  for (let i = head + 2; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim().startsWith("|")) break;
    rows.push(line.split("|").slice(1, -1).map((c) => c.trim().replace(/`/g, "")));
  }
  return rows;
}

function splitKnobs(cell) {
  return cell
    .replace(/`/g, "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

test("8.1 tier axes in the doc match the runtime-profiles table", () => {
  const rows = tableRows("Tier").map((r) => ({
    id: r[0],
    composition: r[1],
    toolFace: r[2],
    mcpStartup: r[3],
    max: Number(r[4]),
    models: r[5],
  }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.equal(rows.length, profiles.tiers.length, "doc lists every tier once");
  for (const tier of profiles.tiers) {
    const row = byId.get(tier.id);
    assert.ok(row, `doc row for ${tier.id}`);
    assert.equal(row.composition, tier.composition);
    assert.equal(row.toolFace, tier.toolFace);
    assert.equal(row.mcpStartup, tier.mcpStartup);
    const expectedMax = typeof tier.subagents === "number" ? tier.subagents : tier.subagents.max;
    assert.equal(row.max, expectedMax);
    const expectedModels = typeof tier.subagents === "number" ? [] : tier.subagents.models ?? [];
    assert.equal(row.models, expectedModels.length === 0 ? "[] (follow parent)" : JSON.stringify(expectedModels));
  }
});

test("8.1 harness knob columns match the catalog runtimeKnobs", () => {
  const rows = tableRows("Harness").map((r) => ({ id: r[0], knobs: splitKnobs(r[1]) }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of executeHarnessIds()) {
    const row = byId.get(id);
    assert.ok(row, `doc knob row for execute harness ${id}`);
    assert.deepEqual([...row.knobs].sort(), [...runtimeKnobsFor(id)].sort());
  }
  for (const id of installOnlyIds) {
    assert.ok(!byId.has(id), `install-only ${id} must not carry a knob row`);
  }
});

test("8.1 unmeasured benefit is marked 未测, not invented", () => {
  const benefit = doc.split("## Measured benefit")[1] ?? "";
  assert.match(benefit, /未测/);
});
