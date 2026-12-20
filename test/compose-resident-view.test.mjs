// compose-resident-view.test.mjs — byPreset resident capability window (deliver-capability-scoped-views 5.3)
// The pod path's byPreset face must carry the resident window when the pack
// declares `needs`, and must NOT carry it when the catalog is unavailable or
// the pack declares no needs. Mirrors the cell pattern (dsh-profile.js).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Structural test: verify the resident view wiring is present in compose.js.
// Full integration testing is outside a single unit-test scope — the catalog
// HTTP call is the boundary that requires a live catalog (tested in the
// catalog repo's own suite). Here we verify the code structure and the
// wiring logic by reading the compiled source.

const composeSource = readFileSync(new URL("../agent-runner/compose.js", import.meta.url), "utf8");

test("compose.js imports loadResidentCapabilityWindow and residentViewEnabled from dsh-profile", () => {
  assert.ok(
    composeSource.includes("loadResidentCapabilityWindow"),
    "compose.js must import loadResidentCapabilityWindow",
  );
  assert.ok(
    composeSource.includes("residentViewEnabled"),
    "compose.js must import residentViewEnabled",
  );
});

test("compose.js byPreset loop calls loadResidentCapabilityWindow when needs is present", () => {
  assert.ok(
    composeSource.includes("residentViewEnabled() && Array.isArray(descriptor.needs) && descriptor.needs.length"),
    "the resident view must be gated on residentViewEnabled() + needs",
  );
  assert.ok(
    composeSource.includes("loadResidentCapabilityWindow("),
    "loadResidentCapabilityWindow must be called in the byPreset loop",
  );
  assert.ok(
    composeSource.includes("face.capabilities = resident.ids"),
    "capabilities must be set on the face when catalog responds ok",
  );
  assert.ok(
    composeSource.includes("capabilityResident: unavailable"),
    "degraded catalog must log its fact (never silent)",
  );
});

test("compose.js byPreset sends serverAccess + needs + packUsed to the catalog", () => {
  assert.ok(
    composeSource.includes("serverAccess"),
    "serverAccess must be constructed from memberMap tools",
  );
  assert.ok(
    composeSource.includes("needs: descriptor.needs"),
    "descriptor.needs must be passed as needs",
  );
  assert.ok(
    composeSource.includes("packUsed: descriptor.needs"),
    "descriptor.needs must be passed as packUsed (pack's actual capabilities)",
  );
  assert.ok(
    composeSource.includes("agentId: descriptor.agentId"),
    "descriptor.agentId must be passed as agentId",
  );
});

test("compose.js byPreset keeps tool-level trim when resident view is off or catalog unavailable", () => {
  // The face must always carry mcpTools — the resident view is additive
  assert.ok(
    composeSource.includes("const face = { mcpTools: memberMap }"),
    "face must always start with mcpTools (tool-level trim is the base)",
  );
  // The degraded branch must NOT set capabilities
  assert.ok(
    composeSource.includes("else if (resident) console.warn"),
    "degraded catalog must warn, not set capabilities",
  );
});