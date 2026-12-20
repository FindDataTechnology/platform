// Steward seed gate (optimize-steward-default-agent 1.4).
//
// The failure this pins: the resident steward must be a PROPOSER, never a
// writer. If a future edit slips `fleet_apply` (or any install/publish/pause
// tool) into its face "for convenience", a default persona could change the
// user's team or market subscriptions without a human approval — exactly the
// thing the steward spec forbids. This test is the structural floor for that
// rule; it runs against the real authored seed, not a copy.
//
// Run: node --test scripts/test-team-steward.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validatePackManifest } from "../lib/pack-manifest.js";
import { toolFaceErrors, toolClosureErrors } from "../lib/publish-tool-gate.js";

const ROOT = new URL("../", import.meta.url);
const SEED = JSON.parse(readFileSync(new URL("docs/team-steward.seed.json", ROOT), "utf8"));

// The ONLY tools the steward may touch: read/roster, draft (dry-run), and the
// human-confirmation proposal channel. No apply, no install, no publish.
const ALLOWED = new Set([
  "fleet_list",
  "fleet_spec_read",
  "fleet_draft",
  "fleet_turns_read",
  "steward_profile_read",
  "steward_remember",
  "steward_market_search",
  "propose_action",
]);

// Write/effect surfaces a steward must never hold (fleet-meta-line write-face
// ban + the team-steward spec's "proposes only, never writes").
const FORBIDDEN = [
  "fleet_apply",
  "fleet_apply_all",
  "facet_market_pack_publish",
  "facet_market_pack_visibility",
  "facet_market_pack_install",
  "pack_install",
  "fleet_pause",
  "fleet_resume",
];

const declaredTools = (manifest) =>
  (manifest.mcpServers ?? []).flatMap((m) => (Array.isArray(m.allowTools) ? m.allowTools : []));

test("seed: docs/team-steward.seed.json passes pack manifest validation", () => {
  const errors = validatePackManifest(SEED);
  assert.deepEqual(errors, [], `seed must stay valid: ${JSON.stringify(errors)}`);
});

test("seed: declares a narrow, gate-clean tool face", () => {
  assert.ok(Array.isArray(SEED.mcpServers) && SEED.mcpServers.length > 0, "must declare its servers");
  const fleet = SEED.mcpServers.find((m) => m.registryName === "fleet-architect");
  assert.ok(fleet, "must reference the fleet-architect face for read/draft");
  assert.ok(Array.isArray(fleet.allowTools) && fleet.allowTools.length > 0, "face must be narrow, not empty");
  assert.equal(toolFaceErrors(SEED).length, 0, "the publish face gate must accept it");
  assert.equal(toolClosureErrors(SEED).length, 0, "skills must not name undeclared tools");
});

test("seed: holds no write/effect tool", () => {
  const declared = declaredTools(SEED);
  for (const tool of FORBIDDEN) {
    assert.ok(!declared.includes(tool), `steward must not declare '${tool}'`);
  }
});

test("seed: declares nothing outside the read/draft/propose whitelist", () => {
  for (const tool of declaredTools(SEED)) {
    assert.ok(ALLOWED.has(tool), `unexpected tool on the steward face: '${tool}'`);
  }
});

test("seed: persona never instructs a direct apply", () => {
  const text = JSON.stringify(SEED);
  // The steward talks about drafting and approval, never about calling apply.
  assert.ok(!/\bfleet_apply\b/.test(text), "persona/skills must not name fleet_apply");
});

test("seed: is a real showcase asset — two skills and the five locale slots", () => {
  assert.ok(Array.isArray(SEED.skills) && SEED.skills.length >= 2, "at least two executable skill cards");
  for (const s of SEED.skills) {
    assert.ok(typeof s.content === "string" && s.content.length >= 200, `skill '${s.name}' body too thin`);
  }
  for (const loc of ["en", "ja", "es", "fr"]) {
    assert.ok(SEED.i18n?.[loc]?.name, `missing i18n locale: ${loc}`);
    assert.ok(SEED.i18n[loc].agents?.["team-steward"]?.name, `missing localized agent name: ${loc}`);
  }
});
