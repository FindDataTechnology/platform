#!/usr/bin/env node
// ── check-boot-selfheals-wired.mjs ──────────────────────────────────────────
//
// This script verifies that the boot self-heals are properly wired into server.js.
// It checks for:
//   1. Import of `runBootSelfHeals` from `./server/boot-selfheals.js`
//   2. Call to `runBootSelfHeals({...})` with expected arguments
//   3. Import of `bootReconcileFleets` (for the reconcileAllFleets onChange hook)
//   4. Call to `sweepInterruptedTurnEvents` (via the boot-selfheals module)
//
// Exit code: 0 = all checks pass, 1 = any check fails.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = join(__dirname, "..");
const serverPath = join(repoRoot, "server.js");

function check(pattern, label) {
  const content = readFileSync(serverPath, "utf8");
  const match = content.match(pattern);
  if (match) {
    console.log(`✓ ${label}`);
    return true;
  } else {
    console.error(`✗ ${label}`);
    return false;
  }
}

function checkImport(specifier, label) {
  // Check for dynamic import: await import("...")
  const pattern = new RegExp(`import\\(["']${specifier.replace(/\./g, "\\.")}["']\\)`);
  return check(pattern, label);
}

function checkCall(fnName, label) {
  // Check for function call: fnName(
  const pattern = new RegExp(`\\b${fnName.replace(/\./g, "\\.")}\\s*\\(`);
  return check(pattern, label);
}

function main() {
  console.log("Checking boot self-heals wiring in server.js...\n");

  let allPass = true;

  // 1. Import of runBootSelfHeals
  allPass &= checkImport("./server/boot-selfheals.js", "imports runBootSelfHeals from ./server/boot-selfheals.js");

  // 2. Call to runBootSelfHeals
  allPass &= checkCall("runBootSelfHeals", "calls runBootSelfHeals");

  // 3. boot-selfheals.js imports bootReconcileFleets
  const bootSelfHealsPath = join(repoRoot, "server/boot-selfheals.js");
  const bshContent = readFileSync(bootSelfHealsPath, "utf8");
  if (bshContent.includes("bootReconcileFleets") && bshContent.includes("from \"./fleet-boot-reconcile.js\"")) {
    console.log("✓ boot-selfheals.js imports bootReconcileFleets");
  } else {
    console.error("✗ boot-selfheals.js imports bootReconcileFleets");
    allPass = false;
  }

  // 4. boot-selfheals.js imports sweepInterruptedTurnEvents
  if (bshContent.includes("sweepInterruptedTurnEvents") && bshContent.includes("from \"../cron.js\"")) {
    console.log("✓ boot-selfheals.js imports sweepInterruptedTurnEvents");
  } else {
    console.error("✗ boot-selfheals.js imports sweepInterruptedTurnEvents");
    allPass = false;
  }

  // 5. runBootSelfHeals calls bootReconcileFleets
  if (bshContent.includes("await bootReconcileFleets")) {
    console.log("✓ runBootSelfHeals calls bootReconcileFleets");
  } else {
    console.error("✗ runBootSelfHeals calls bootReconcileFleets");
    allPass = false;
  }

  // 6. runBootSelfHeals calls sweepInterruptedTurnEvents
  if (bshContent.includes("sweepInterruptedTurnEvents(")) {
    console.log("✓ runBootSelfHeals calls sweepInterruptedTurnEvents");
  } else {
    console.error("✗ runBootSelfHeals calls sweepInterruptedTurnEvents");
    allPass = false;
  }

  // 7. runBootSelfHeals passes correct args (db, cronApi, resolveTarget, rosterPresetId, log)
  // The function uses destructuring with shorthand properties, so we check for the parameter names
  // in the function signature or in the call sites within the function.
  const paramChecks = [
    ["db,", "db parameter"],
    ["cronApi,", "cronApi parameter"],
    ["resolveTarget,", "resolveTarget parameter"],
    ["rosterPresetId", "rosterPresetId parameter"],
    ["log = console", "log parameter"],
  ];
  for (const [pattern, label] of paramChecks) {
    if (bshContent.includes(pattern)) {
      console.log(`✓ runBootSelfHeals has ${label}`);
    } else {
      console.error(`✗ runBootSelfHeals has ${label}`);
      allPass = false;
    }
  }

  // 8. server.js call passes getFleetDatabase(), cron, resolveFleetTarget, rosterPresetId
  const serverContent = readFileSync(serverPath, "utf8");
  const callChecks = [
    ["getFleetDatabase()", "getFleetDatabase() for db"],
    ["cron,", "cron for cronApi"],
    ["resolveFleetTarget", "resolveFleetTarget for resolveTarget"],
    ["rosterPresetId", "rosterPresetId"],
  ];
  for (const [pattern, label] of callChecks) {
    if (serverContent.includes(pattern)) {
      console.log(`✓ server.js call passes ${label}`);
    } else {
      console.error(`✗ server.js call passes ${label}`);
      allPass = false;
    }
  }

  console.log();
  if (allPass) {
    console.log("All checks passed.");
    process.exit(0);
  } else {
    console.error("Some checks failed.");
    process.exit(1);
  }
}

main();