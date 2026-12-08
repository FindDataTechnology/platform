#!/usr/bin/env node
// pack-skill-provenance 1.1 / 2.1: provenance validation + publish preflight.
//   node --test scripts/test-skill-provenance.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { validatePackManifest, preflightSkillProvenance } from "../lib/pack-manifest.js";

function manifest(skill) {
  return { name: "p", title: "P", description: "d", version: "1.0.0", skills: [{ name: "s1", description: "d", content: "# S\n", ...skill }] };
}
const vendorOK = { kind: "vendor", origin: "https://github.com/x/y", revision: "a1b2c3d", license: "MIT" };

test("absent provenance = inline, valid", () => {
  assert.deepEqual(validatePackManifest(manifest({})), []);
});
test("valid vendor passes", () => {
  assert.deepEqual(validatePackManifest(manifest({ provenance: vendorOK })), []);
});
test("vendor missing license is red, names the skill+field", () => {
  const errs = validatePackManifest(manifest({ provenance: { kind: "vendor", origin: "https://x/y", revision: "abc" } }));
  assert.ok(errs.some((e) => /license/.test(e.error) && /s1/.test(e.error)), JSON.stringify(errs));
});
test("revision=main (moving branch) is red", () => {
  const errs = validatePackManifest(manifest({ provenance: { ...vendorOK, revision: "main" } }));
  assert.ok(errs.some((e) => /moving branch|immutable commit/.test(e.error)), JSON.stringify(errs));
});
test("bad kind is red", () => {
  const errs = validatePackManifest(manifest({ provenance: { ...vendorOK, kind: "remote" } }));
  assert.ok(errs.some((e) => /provenance.kind/.test(e.error)), JSON.stringify(errs));
});
test("preflight: vendor without origin fails; inline free", () => {
  const bad = preflightSkillProvenance({ skills: [{ name: "v", provenance: { kind: "vendor", revision: "abc", license: "MIT" } }] });
  assert.ok(bad.length > 0 && /origin/.test(bad[0].error));
  const inline = preflightSkillProvenance({ skills: [{ name: "i" }] });
  assert.deepEqual(inline, []);
});
test("preflight: stripped SPDX header vs declared license_text is red", () => {
  const m = { skills: [{ name: "v", provenance: { kind: "vendor", origin: "https://x/y", revision: "abc", license: "MIT", license_text: "Apache-2.0 License" }, files: { "a.py": "# SPDX-License-Identifier: MIT\nprint(1)\n" } }] };
  const out = preflightSkillProvenance(m);
  assert.ok(out.some((o) => /SPDX/.test(o.error)), JSON.stringify(out));
});
