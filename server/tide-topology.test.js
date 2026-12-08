import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TIDE_PERMISSION_ROLES,
  TIDE_RUNTIME_PRESETS,
  validateTideTopology,
} from "./tide-topology.js";

// workspace-only: reads the sibling ../fleet-packs tree, which exists only in
// the workspace checkout, not in the public CI tree — skipped there, run here.
const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PACKS = path.join(REPO, "..", "fleet-packs", "tide");
const ROLES = path.join(PACKS, "tide-coding-roles", "manifest.json");
const FLEET = path.join(PACKS, "tide-coding-fleet", "manifest.json");

function load() {
  return {
    rolesManifest: JSON.parse(fs.readFileSync(ROLES, "utf8")),
    fleetManifest: JSON.parse(fs.readFileSync(FLEET, "utf8")),
  };
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const codes = (r) => r.errors.map((e) => e.code);

test("real tide packs validate: 6 roles, 3 runtime presets, supervisor, 0 handoffs", () => {
  const { rolesManifest, fleetManifest } = load();
  const res = validateTideTopology({ rolesManifest, fleetManifest });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  assert.equal(TIDE_PERMISSION_ROLES.length, 6);
  assert.equal(Object.keys(TIDE_RUNTIME_PRESETS).length, 3);
  assert.deepEqual(TIDE_RUNTIME_PRESETS.worker, ["tide-implementer"]);
  assert.equal(fleetManifest.fleet.orchestration.mode, "supervisor");
  assert.equal((fleetManifest.fleet.orchestration.edges ?? []).filter((e) => e.kind === "handoff").length, 0);
  for (const a of rolesManifest.agents) {
    assert.deepEqual(a.resources.skills, ["tide-openspec-workflow"], a.id);
    assert.ok(a.resources.mcpTools["fd-memory"].length > 0, a.id);
  }
  assert.deepEqual(rolesManifest.agents.find((a) => a.id === "tide-implementer").serving, {
    protocol: "a2a",
    harness: "claude-code",
  });
});

test("red: re-adding one handoff edge is rejected", () => {
  const { rolesManifest, fleetManifest } = load();
  const f = clone(fleetManifest);
  f.fleet.orchestration.edges = [{ from: "tide-dispatch", to: "tide-proposer", kind: "handoff" }];
  const res = validateTideTopology({ rolesManifest, fleetManifest: f });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_FLEET_HANDOFF_FORBIDDEN"), JSON.stringify(res.errors));
});

test("red: dropping the workflow skill from a role is rejected", () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-reviewer").resources.skills = [];
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_ROLE_SKILL_MISSING"));
});

test("red: widening a tool outside the pack allowlist is rejected", () => {
  const { rolesManifest, fleetManifest } = load();
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-verifier").resources.mcpTools["fd-memory"].push("memory_handoff_begin");
  const res = validateTideTopology({ rolesManifest: r, fleetManifest });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_ROLE_MCP_TOOLS_WIDEN"));
});

test("red: pipeline mode and undeclared harness are rejected", () => {
  const { rolesManifest, fleetManifest } = load();
  const f = clone(fleetManifest);
  f.fleet.orchestration.mode = "pipeline";
  const r = clone(rolesManifest);
  r.agents.find((a) => a.id === "tide-implementer").serving.harness = "codex";
  const res = validateTideTopology({ rolesManifest: r, fleetManifest: f });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_FLEET_MODE"));
  assert.ok(codes(res).includes("TIDE_HARNESS_NOT_DECLARED"));
});

test("red: a role mapped into two runtime presets breaks the collapse", () => {
  const { rolesManifest, fleetManifest } = load();
  const presets = clone(TIDE_RUNTIME_PRESETS);
  presets.gate.push("tide-implementer");
  const res = validateTideTopology({ rolesManifest, fleetManifest, runtimePresets: presets });
  assert.equal(res.ok, false);
  assert.ok(codes(res).includes("TIDE_RUNTIME_PRESETS"));
});
