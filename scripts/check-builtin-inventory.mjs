#!/usr/bin/env node
// check-builtin-inventory.mjs — reconciliation gate for the builtin capability
// inventory (change: unify-builtin-capability-inventory).
//
// The five derived lists (core, shared, bundled, annotated, scripts) MUST
// agree with the single inventory (lib/builtin-capabilities.json). Any drift
// is a red.
//
// Four-state exit codes (openspec: chain-electrification):
//   0  PASS — inventory ↔ five lists ↔ scripts all consistent
//   1  FAIL — drift detected (missing entry, stale list, script missing)
//   2  UNDETERMINED — cannot judge (e.g., inventory file missing)
//   3  ERROR — runtime error (parse, I/O, etc.)
//
// Run:  node scripts/check-builtin-inventory.mjs
//       node scripts/check-builtin-inventory.mjs --self-test

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PAAS_ROOT = join(__dirname, "..");

function loadJSON(p) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    throw new Error(`load ${p}: ${e?.message || e}`);
  }
}

function diffSets(a, b, label, errors) {
  const inAnotB = [...a].filter(x => !b.has(x));
  const inBnotA = [...b].filter(x => !a.has(x));
  if (inAnotB.length) errors.push(`${label}: in inventory not in source — ${inAnotB.sort().join(", ")}`);
  if (inBnotA.length) errors.push(`${label}: in source not in inventory — ${inBnotA.sort().join(", ")}`);
}

function checkHostingReasons(entries, errors) {
  for (const e of entries) {
    if (!e.hosting) continue;
    if (typeof e.reason !== "string" || !e.reason.trim()) {
      errors.push(`hosting: "${e.name}" has no reason`);
    }
  }
}

// Self-test runs synchronously before any imports.
const argv = process.argv.slice(2);
if (argv.includes("--self-test")) {
  const cases = [
    { a: new Set(["a","b"]), b: new Set(["a"]), label: "x", wantError: true, desc: "a has extra b" },
    { a: new Set(["a"]), b: new Set(["a","b"]), label: "x", wantError: true, desc: "b missing in a" },
    { a: new Set(["a"]), b: new Set(["a"]), label: "x", wantError: false, desc: "equal" },
  ];
  let failed = 0;
  for (const c of cases) {
    const errors = [];
    diffSets(c.a, c.b, c.label, errors);
    const hasError = errors.length > 0;
    if (hasError !== c.wantError) {
      console.log(`FAIL ${c.desc}: wantError=${c.wantError} got=${hasError}`);
      failed++;
    } else {
      console.log(`PASS ${c.desc}`);
    }
  }
  const reasonCases = [
    { entries: [{ name: "ok", hosting: "platform-only", reason: "because" }], wantError: false, desc: "reason present" },
    { entries: [{ name: "bad", hosting: "portable" }], wantError: true, desc: "reason missing" },
    { entries: [{ name: "blank", hosting: "portable", reason: "   " }], wantError: true, desc: "reason blank" },
  ];
  for (const c of reasonCases) {
    const errors = [];
    checkHostingReasons(c.entries, errors);
    if ((errors.length > 0) !== c.wantError) {
      console.log(`FAIL ${c.desc}: wantError=${c.wantError} got=${errors.length > 0}`);
      failed++;
    } else {
      console.log(`PASS ${c.desc}`);
    }
  }
  process.exit(failed === 0 ? 0 : 1);
}

// Main async logic
(async () => {
  try {
    const mod = await import(join(PAAS_ROOT, "lib/builtin-capabilities.js"));
    const derived = {
      core: new Set(mod.startupCoreNames()),
      shared: new Set(mod.sharedSatelliteNames()),
      bundled: new Set(mod.bundledSeedNames()),
      annotated: new Set(mod.annotatedNames()),
      scripts: new Set(mod.scriptedNames()),
      platformOnly: new Set(mod.platformOnlyNames()),
      portable: new Set(mod.portableNames()),
      missingScripts: new Set(mod.checkScriptsExist()),
    };

    const bundleNames = new Set(Object.keys(loadJSON(join(PAAS_ROOT, "platform.bundle.json")).mcpServers ?? {}));
    const annotNames = new Set(Object.keys(loadJSON(join(PAAS_ROOT, "builtin-annotations.json")).entries ?? {}));
    const scriptNames = new Set(
      readdirSync(join(PAAS_ROOT, "server"))
        .filter(f => f.endsWith("-mcp.js"))
        .map(f => f.replace(/-mcp\.js$/, ""))
    );
    const inv = loadJSON(join(PAAS_ROOT, "lib/builtin-capabilities.json"));

    // Build inventory sets
    const invCore = new Set(inv.entries.filter(e => e.faces?.includes("core")).map(e => e.name));
    const invShared = new Set(inv.entries.filter(e => e.faces?.includes("shared")).map(e => e.name));
    const invBundled = new Set(inv.entries.filter(e => e.faces?.includes("bundled")).map(e => e.name));
    const invAnnotated = new Set(inv.entries.filter(e => e.faces?.includes("annotated")).map(e => e.name));
    const invScripted = new Set(inv.entries.filter(e => e.impl && e.impl !== "N/A").map(e => e.name));
    const invPlatformOnly = new Set(inv.entries.filter(e => e.hosting === "platform-only").map(e => e.name));

    const errors = [];
    diffSets(derived.core, invCore, "core", errors);
    diffSets(derived.shared, invShared, "shared", errors);
    diffSets(derived.bundled, invBundled, "bundled", errors);
    diffSets(derived.annotated, invAnnotated, "annotated", errors);
    diffSets(derived.scripts, invScripted, "scripts", errors);
    checkHostingReasons(inv.entries, errors);

    // Bundle: each inventory bundled entry must have name or alias in bundle
    for (const e of inv.entries.filter(e => e.faces?.includes("bundled"))) {
      const present = bundleNames.has(e.name) || e.aliases?.some(a => bundleNames.has(a));
      if (!present) errors.push(`bundled seed: inventory entry "${e.name}" (aliases: ${e.aliases?.join(",") || "none"}) not present in platform.bundle.json`);
    }

    // Annotations: bidirectional
    for (const n of invAnnotated) {
      if (!annotNames.has(n)) errors.push(`annotations: inventory annotated "${n}" missing from builtin-annotations.json`);
    }
    for (const n of annotNames) {
      if (!invAnnotated.has(n)) errors.push(`annotations: builtin-annotations.json key "${n}" not in inventory annotated face`);
    }

    // Scripts
    if (derived.missingScripts.size) {
      for (const m of derived.missingScripts) errors.push(`scripts: ${m} — server script missing`);
    }
    for (const n of scriptNames) {
      if (!invScripted.has(n)) errors.push(`scripts: ${n} exists but not marked scripted in inventory`);
    }

    if (errors.length) {
      console.log("FAIL");
      for (const e of errors) console.log("  - " + e);
      process.exit(1);
    }
    console.log("PASS");
    process.exit(0);
  } catch (e) {
    console.log("ERROR " + (e?.message || e));
    process.exit(3);
  }
})();
