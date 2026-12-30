// sync-fleet-organization-across-domains — the cross-domain org authority.
//
// Red-before anchors:
//   · origin='platform' had no writer (FLEET_ORIGINS included it, nothing produced it)
//   · member/edge writes only wrote the local facet DB (run domain unchanged)
//   · from-pack never cast a paired run-domain fleet (deployment state absent)
//   · no field-level authority declaration existed
//
// Green-after: the sync gate fires when the platform has a fleet the run domain
// lacks, the authority table declares every dimension, and from-pack reports
// deployment state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorityOf, isRunDomainOwned, pairKey, deploymentOf, findUnpairedFleets, describeUnpaired } from "../facet/fleet-authority.js";

// ── 1. Authority table ──────────────────────────────────────────────────────

test("every org dimension has an authority declaration, and run-domain dims are marked", () => {
  const dims = ["name", "publish", "workspace", "state", "decisions", "members", "cadence", "kpiSlots", "harness", "edges"];
  for (const d of dims) {
    const a = authorityOf(d);
    assert.ok(a === "local" || a === "run-domain", `${d} has a valid authority`);
  }
  // Local authority — writes here ARE the real write.
  assert.equal(authorityOf("name"), "local");
  assert.equal(authorityOf("workspace"), "local");
  // Run-domain authority — must forward or refuse.
  assert.equal(isRunDomainOwned("members"), true);
  assert.equal(isRunDomainOwned("edges"), true);
  assert.equal(isRunDomainOwned("cadence"), true);
  assert.equal(isRunDomainOwned("kpiSlots"), true);
  assert.equal(isRunDomainOwned("harness"), true);
  assert.equal(isRunDomainOwned("state"), true);
  assert.equal(isRunDomainOwned("decisions"), true);
});

// ── 2. Pair key ─────────────────────────────────────────────────────────────

test("pairKey is stable and null for empty components", () => {
  assert.equal(pairKey("alice@example.com", "packA"), "alice@example.com|packA");
  assert.equal(pairKey("Alice@Example.com", "PACKA"), "alice@example.com|PACKA", "lowercases owner (pack ids are case-sensitive)");
  assert.equal(pairKey("", "packA"), null);
  assert.equal(pairKey("alice", ""), null);
  assert.equal(pairKey(null, "packA"), null);
});

// ── 3. Deployment state ─────────────────────────────────────────────────────

test("deploymentOf distinguishes standalone/linked/not-deployed", () => {
  const linked = { sourcePackId: "packA", ownerEmail: "alice@example.com" };
  // No pack = standalone, not a run-domain candidate.
  assert.deepEqual(deploymentOf({ sourcePackId: null }, { status: "ok" }), { state: "standalone", reason: null });
  // Never probed = unknown.
  assert.deepEqual(deploymentOf(linked, null), { state: "unknown", reason: null });
  // Probe ok = linked.
  assert.deepEqual(deploymentOf(linked, { status: "ok" }), { state: "linked", reason: null });
  assert.deepEqual(deploymentOf(linked, { status: "linked" }), { state: "linked", reason: null });
  // Probe unconfigured = not-deployed (the deployment is local-only).
  assert.deepEqual(deploymentOf(linked, { status: "unconfigured" }), { state: "not-deployed", reason: "run_domain_unconfigured" });
  // Probe no_run_domain_fleet = not-deployed (honest: "not deployed").
  assert.deepEqual(deploymentOf(linked, { status: "no_run_domain_fleet" }), { state: "not-deployed", reason: "no_run_domain_fleet" });
  // Probe unreachable = unknown (network, not a fact).
  assert.deepEqual(deploymentOf(linked, { status: "unreachable" }), { state: "unknown", reason: "run_domain_unreachable" });
  // Probe resolution_unavailable = unknown (endpoint missing, not a fact).
  assert.deepEqual(deploymentOf(linked, { status: "resolution_unavailable" }), { state: "unknown", reason: "run_domain_resolution_unavailable" });
});

// ── 4. Sync gate — RED case (platform has fleet, run domain lacks) ─────────

test("sync gate fires RED when platform has a fleet the run domain lacks", () => {
  const fleets = [
    { id: "f1", name: "Team Alpha", ownerEmail: "alice@example.com", sourcePackId: "packA" },
    { id: "f2", name: "Team Beta", ownerEmail: "bob@example.com", sourcePackId: "packB" },
    { id: "f3", name: "Standalone", ownerEmail: "carol@example.com", sourcePackId: null },
  ];
  // Only Alpha is linked to the run domain; Beta has no counterpart.
  const runPairs = ["alice@example.com|packA"];
  const missing = findUnpairedFleets({ fleets, runPairs });
  assert.equal(missing.length, 1, "exactly one unpaired fleet");
  assert.equal(missing[0].name, "Team Beta");
  assert.equal(missing[0].packId, "packB");

  const report = describeUnpaired(missing);
  assert.equal(report.ok, false, "sync gate is red");
  assert.equal(report.code, "run_domain_missing_fleet");
  assert.ok(report.message.includes("Team Beta"), "names the missing fleet");
  assert.ok(report.message.includes("bob@example.com|packB"), "names the pair key");
});

// ── 5. Sync gate — GREEN case (all paired) ──────────────────────────────────

test("sync gate is GREEN when every source-pack fleet has a run-domain pair", () => {
  const fleets = [
    { id: "f1", name: "Alpha", ownerEmail: "alice@example.com", sourcePackId: "packA" },
    { id: "f2", name: "Beta", ownerEmail: "bob@example.com", sourcePackId: "packB" },
  ];
  const runPairs = ["alice@example.com|packA", "bob@example.com|packB"];
  const missing = findUnpairedFleets({ fleets, runPairs });
  assert.equal(missing.length, 0, "no unpaired fleets");
  const report = describeUnpaired(missing);
  assert.equal(report.ok, true, "sync gate green");
  assert.equal(report.code, "in_sync");
});

// ── 6. Standalone fleets are never "missing" ────────────────────────────────

test("a fleet with no source pack is not counted as missing", () => {
  const fleets = [{ id: "f1", name: "Manual", ownerEmail: "dave@example.com", sourcePackId: null }];
  const runPairs = [];
  const missing = findUnpairedFleets({ fleets, runPairs });
  assert.equal(missing.length, 0, "manual fleets are not run-domain candidates");
});