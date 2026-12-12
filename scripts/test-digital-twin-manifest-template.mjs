#!/usr/bin/env node
// ── digital-twin manifest template: platform pack schema ───────────────────
//
// The 数智分身导师 mentor's acceptance run produced a `metadata/corpus/reception`
// manifest that the platform publish gate rejects. The template skill it reads
// must emit the real platform pack manifest schema. This test pins that: it
// extracts the JSON example from the skill body and runs the SAME validator the
// publish path uses (lib/pack-manifest.js::validatePackManifest), then asserts
// the emitted example uses the platform top-level keys and never the old
// metadata/corpus/reception schema.
//
//   node --test scripts/test-digital-twin-manifest-template.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validatePackManifest } from "../lib/pack-manifest.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const packPath = path.join(here, "..", "packs", "digital-twin", "manifest.json");
const pack = JSON.parse(fs.readFileSync(packPath, "utf8"));

const templateSkill = pack.skills.find((s) => s.name === "digital-twin-manifest-template");
assert.ok(templateSkill, "pack must carry the digital-twin-manifest-template skill");

function extractExample(content) {
  const mm = content.match(/```json\n([\s\S]*?)\n```/);
  assert.ok(mm, "template skill body must carry a ```json example block");
  return JSON.parse(mm[1]);
}

test("template skill emits a manifest that passes the real validator", () => {
  const example = extractExample(templateSkill.content);
  assert.deepEqual(validatePackManifest(example), []);
});

test("the whole digital-twin pack still passes the real validator", () => {
  assert.deepEqual(validatePackManifest(pack), []);
});

test("the emitted example uses the platform top-level keys", () => {
  const example = extractExample(templateSkill.content);
  const topKeys = Object.keys(example);
  // Platform pack manifest schema — name/id/version/tags/guide/skills/agents/facade.
  for (const key of ["name", "id", "version", "tags", "guide", "skills", "agents", "facade"]) {
    assert.ok(topKeys.includes(key), `example must carry top-level key '${key}'`);
  }
});

test("the emitted example never uses the old metadata/corpus/reception schema", () => {
  const example = extractExample(templateSkill.content);
  const topKeys = Object.keys(example);
  // corpus/reception are facade-block INTERNAL fields, never top-level keys;
  // metadata is not a platform manifest field at all.
  for (const forbidden of ["metadata", "corpus", "reception"]) {
    assert.ok(!topKeys.includes(forbidden), `example must NOT carry top-level key '${forbidden}'`);
  }
  // And the skill body states the prohibition explicitly (the tokens appear
  // only as the forbidden schema, never as the structure to emit).
  const plain = templateSkill.content.replace(/`/g, "");
  assert.ok(plain.includes("metadata / corpus / reception"), "skill must name the forbidden schema explicitly");
});
