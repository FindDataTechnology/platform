// Pack manifest `capabilities[]` section (capability-set/1) — the publish/install
// gate shares one validator with the kernel module. Run:
//   node --test lib/pack-manifest-capabilities.test.js

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validatePackManifest } from "../lib/pack-manifest.js";

function load(pack) {
  return JSON.parse(readFileSync(new URL(`../packs/${pack}/manifest.json`, import.meta.url), "utf8"));
}

// validatePackManifest is the publish/install gate: it validates a manifest
// whose skills already carry their body. Hydrate from disk the same way the
// publisher does so the real tide-guide manifest is checked end-to-end.
function loadHydrated(pack) {
  const manifest = load(pack);
  manifest.skills = manifest.skills.map((s) => ({
    ...s,
    content: readFileSync(new URL(`../packs/${pack}/skills/${s.name}/SKILL.md`, import.meta.url), "utf8"),
  }));
  return manifest;
}

function manifestWith(capabilities) {
  // Start from the real tide-guide pack (a manifest the validator already
  // accepts) and swap only the capabilities section under test.
  const manifest = loadHydrated("tide-guide");
  if (capabilities === undefined) delete manifest.capabilities;
  else manifest.capabilities = capabilities;
  return manifest;
}

test("the real tide-guide pack declares capabilities and still passes the manifest validator", () => {
  const manifest = loadHydrated("tide-guide");
  assert.ok(Array.isArray(manifest.capabilities) && manifest.capabilities.length >= 10, "tide-guide should declare its skills as capabilities");
  const errors = validatePackManifest(manifest);
  assert.deepEqual(errors, [], JSON.stringify(errors));
});

test("a valid capabilities section is accepted", () => {
  const errors = validatePackManifest(
    manifestWith([
      {
        id: "alpha",
        kind: "skill",
        ref: "tide-goal",
        summary: "目标对齐",
        provides: ["目标对齐", "alpha"],
        triggers: ["做甲事"],
        cost: 400,
        permissions: ["cap.alpha"],
        roles: ["planner"],
        verifiers: ["alpha-smoke"],
      },
    ]),
  );
  assert.deepEqual(errors, []);
});

test("a valid capabilities section accepts local requires and declared skill/mcp refs through validatePackManifest", () => {
  const manifest = JSON.parse(readFileSync(new URL("../packs/facet-steward-team/manifest.json", import.meta.url), "utf8"));
  manifest.capabilities = [
    { id: "duty", kind: "skill", ref: "steward-duty", summary: "主理人值守", requires: ["memory"], roles: ["steward"], verifiers: ["duty-smoke"] },
    { id: "memory", kind: "mcp", ref: "fd-memory", summary: "永忆 MCP", triggers: ["记住"], cost: 300 },
  ];
  assert.deepEqual(validatePackManifest(manifest), []);
});

test("a manifest without capabilities is byte-identical to before (no new errors)", () => {
  const errors = validatePackManifest(manifestWith(undefined));
  assert.deepEqual(errors, []);
});

test("bad capabilities surface through validatePackManifest with the same codes", () => {
  const errors = validatePackManifest(
    manifestWith([
      { id: "alpha", kind: "magic", ref: "tide-goal" },
      { id: "alpha", kind: "skill", ref: "tide-goal" },
      { id: "beta", kind: "skill", ref: "not-declared" },
      { id: "gamma", kind: "skill", ref: "tide-goal", requires: ["ghost"] },
      { id: "delta", kind: "skill", ref: "tide-goal", oops: true },
    ]),
  );
  const codes = new Set(errors.map((e) => e.code));
  for (const code of [
    "capability_kind_invalid",
    "capability_id_duplicate",
    "capability_ref_unresolved",
    "capability_requires_unresolved",
    "capability_decl_unknown_key",
  ]) {
    assert.ok(codes.has(code), `expected code ${code} in ${JSON.stringify(errors.map((e) => e.code))}`);
  }
  assert.ok(errors.every((e) => typeof e.entry === "string" && e.entry.startsWith("capabilities[")));
  assert.ok(errors.some((e) => e.entry === "capabilities[4].oops" && e.error.includes("'oops'")), "unknown key is named");
  assert.ok(errors.some((e) => e.entry === "capabilities[2].ref" && e.error.includes("'not-declared'")), "undeclared skill ref is named");
  assert.ok(errors.some((e) => e.entry === "capabilities[3].requires" && e.error.includes("'ghost'")), "unresolved requires target is named");
});

test("non-array capabilities is rejected", () => {
  const errors = validatePackManifest(manifestWith({ id: "alpha" }));
  assert.ok(errors.some((e) => e.code === "capability_section_invalid"));
});