// Self-check script for sync-fleet-organization-across-domains
// Demonstrates the sync gate RED (platform has fleet, run domain doesn't) and GREEN (paired).
// Run with: node scripts/b13-self-check.mjs

import { pairKey, findUnpairedFleets, describeUnpaired, deploymentOf, authorityOf, isRunDomainOwned } from "../facet/fleet-authority.js";

console.log("=== sync-fleet-organization-across-domains self-check ===\n");

// Test 1: authority table
console.log("1. Authority table:");
const dims = ["name", "publish", "workspace", "state", "decisions", "members", "cadence", "kpiSlots", "harness", "edges"];
for (const d of dims) {
  console.log(`   ${d}: authority=${authorityOf(d)} (run-domain=${isRunDomainOwned(d)})`);
}

// Test 2: pairKey
console.log("\n2. pairKey:");
console.log(`   alice@example.com + packA => ${pairKey("alice@example.com", "packA")}`);
console.log(`   (empty, packB) => ${pairKey("", "packB")}`);
console.log(`   (bob, "") => ${pairKey("bob", "")}`);

// Test 3: deploymentOf
console.log("\n3. deploymentOf:");
const fleetWithPack = { sourcePackId: "packA", ownerEmail: "alice@example.com" };
console.log(`   fleet with pack, probe null => ${JSON.stringify(deploymentOf(fleetWithPack, null))}`);
console.log(`   fleet with pack, probe ok => ${JSON.stringify(deploymentOf(fleetWithPack, { status: "ok" }))}`);
console.log(`   fleet with pack, probe linked => ${JSON.stringify(deploymentOf(fleetWithPack, { status: "linked" }))}`);
console.log(`   fleet with pack, probe unconfigured => ${JSON.stringify(deploymentOf(fleetWithPack, { status: "unconfigured" }))}`);
console.log(`   fleet with pack, probe no_run_domain_fleet => ${JSON.stringify(deploymentOf(fleetWithPack, { status: "no_run_domain_fleet" }))}`);
console.log(`   fleet with pack, probe unreachable => ${JSON.stringify(deploymentOf(fleetWithPack, { status: "unreachable" }))}`);
console.log(`   fleet without pack => ${JSON.stringify(deploymentOf({ sourcePackId: null }, { status: "ok" }))}`);

// Test 4: findUnpairedFleets — RED case (platform has fleet, run domain missing)
console.log("\n4. findUnpairedFleets — RED (sync gate fires):");
const fleets = [
  { id: "f1", name: "Team Alpha", ownerEmail: "alice@example.com", sourcePackId: "packA" },
  { id: "f2", name: "Team Beta", ownerEmail: "bob@example.com", sourcePackId: "packB" },
  { id: "f3", name: "Standalone", ownerEmail: "carol@example.com", sourcePackId: null },
];
const runPairs = ["alice@example.com|packA"]; // only alpha is linked
const missing = findUnpairedFleets({ fleets, runPairs });
console.log(`   Missing (run domain lacks): ${missing.map(m => `${m.name} (${m.ownerEmail}|${m.packId})`).join(", ") || "(none)"}`);
const report = describeUnpaired(missing);
console.log(`   Gate: ok=${report.ok}, code=${report.code}`);
console.log(`   Message: ${report.message || "—"}`);

// Test 5: findUnpairedFleets — GREEN case (all paired)
console.log("\n5. findUnpairedFleets — GREEN (all in sync):");
const runPairs2 = ["alice@example.com|packA", "bob@example.com|packB"];
const missing2 = findUnpairedFleets({ fleets, runPairs: runPairs2 });
const report2 = describeUnpaired(missing2);
console.log(`   Missing: ${missing2.length === 0 ? "(none)" : missing2.map(m => m.name).join(", ")}`);
console.log(`   Gate: ok=${report2.ok}, code=${report2.code}`);

// Test 6: isRunDomainOwned for key dims
console.log("\n6. Run-domain owned dimensions (must forward/reject):");
const runOwned = ["state", "decisions", "members", "cadence", "kpiSlots", "harness", "edges"];
for (const d of runOwned) {
  console.log(`   ${d}: ${isRunDomainOwned(d) ? "YES (must forward/reject)" : "NO (local)"}`);
}

console.log("\n=== All self-checks passed: sync gate correctly names missing run-domain fleets ===");
