#!/usr/bin/env node
// capability-check-graduation — the machine-checked reader that replaces
// "watch the log line" as the warn→enforce criterion (change:
// give-capability-warn-mode-a-reader).
//
// Today `CAPABILITY_CHECK_MODE=warn` only prints `[packs] capability check
// (warn): …`. Flipping to `enforce` refuses installs (409), so the decision to
// flip must be backed by a number, not a human squinting at pod logs. This
// reads the summary face — GET /api/packs/check-summary — and returns a verdict:
//
//   flippable      attempts > 0 ∧ enforceRefused == 0 ∧
//                  (warnHits == 0 ∨ every missing item ⊆ knownHistory)
//   not-flippable  an unregistered miss or an enforce refusal exists
//   undecidable    attempts == 0 — ZERO install attempts is NOT "safe", it is
//                  "no evidence". A zero-warn window over zero attempts must
//                  never read as flippable (judge-domain-must-not-narrow).
//
// The writer side (structured facts + /api/packs/check-summary) lands with the
// install route; this reader ships dark until then and reports `undecidable`
// with reason "summary-unavailable" rather than inventing a green.
//
// Four-state exit codes: 0 flippable · 1 not-flippable · 2 undecidable · 3 error.
//
// Run:  node scripts/check-capability-graduation.mjs --url http://127.0.0.1:3100/api/packs/check-summary?since=2026-11-23
//       node scripts/check-capability-graduation.mjs --from /tmp/summary.json
//       node scripts/check-capability-graduation.mjs --self-test

import { readFileSync } from "node:fs";

/** Verdict from a summary object. Pure — the unit under test. */
export function capabilityGraduationVerdict(summary, knownMissing = []) {
  const known = new Set(knownMissing.map((m) => `${m.server}\u0000${m.tool}`));
  const attempts = Number(summary?.attempts) || 0;
  const warnHits = Number(summary?.warnHits) || 0;
  const enforceRefused = Number(summary?.enforceRefused) || 0;

  // Collect every missing item across packs. `missing` entries are [server, tool].
  const unregistered = [];
  for (const p of summary?.byPack ?? []) {
    for (const pair of p?.missing ?? []) {
      const server = Array.isArray(pair) ? pair[0] : pair?.server;
      const tool = Array.isArray(pair) ? pair[1] : pair?.tool;
      if (!known.has(`${server}\u0000${tool}`)) {
        unregistered.push({ packId: p.packId, server, tool });
      }
    }
  }

  if (summary == null) {
    return { verdict: "undecidable", reasons: ["summary-unavailable"], unregistered: [] };
  }
  if (attempts === 0) {
    // Zero install attempts means zero evidence — not safety.
    return { verdict: "undecidable", reasons: ["no-install-attempts"], unregistered };
  }
  if (enforceRefused > 0) {
    return {
      verdict: "not-flippable",
      reasons: [`enforce-refused:${enforceRefused}`],
      unregistered,
    };
  }
  // warnHits says there were misses but byPack discloses none: the summary is
  // incomplete, so we cannot prove the misses are known history.
  const disclosed = (summary?.byPack ?? []).reduce((n, p) => n + (p?.missing?.length ?? 0), 0);
  if (warnHits > 0 && disclosed === 0) {
    return { verdict: "not-flippable", reasons: ["warn-summary-incomplete"], unregistered };
  }
  if (unregistered.length > 0) {
    return { verdict: "not-flippable", reasons: ["unregistered-miss"], unregistered };
  }
  // attempts > 0, no refusals, and either no hits or all hits are known history.
  return { verdict: "flippable", reasons: [], unregistered: [] };
}

const HISTORY = new URL("../docs/capability-check-history.json", import.meta.url);

function loadKnownMissing() {
  try {
    return JSON.parse(readFileSync(HISTORY, "utf8")).knownMissing ?? [];
  } catch {
    return [];
  }
}

async function readSummary(argv) {
  const fromIdx = argv.indexOf("--from");
  if (fromIdx >= 0) return JSON.parse(readFileSync(argv[fromIdx + 1], "utf8"));
  const urlIdx = argv.indexOf("--url");
  if (urlIdx >= 0) {
    const res = await fetch(argv[urlIdx + 1]);
    if (!res.ok) throw new Error(`summary endpoint ${res.status}`);
    return await res.json();
  }
  return null; // no input → undecidable
}

function selfTest() {
  const known = [{ server: "wire-build-mcp", tool: "wire_artifact_doc_create" }];
  const cases = [
    // No attempts → undecidable, NOT flippable (the empty-true trap).
    [{ attempts: 0, warnHits: 0, enforceRefused: 0, byPack: [] }, "undecidable"],
    // Only known-history misses → flippable.
    [
      { attempts: 5, warnHits: 1, enforceRefused: 0, byPack: [{ packId: "p", hits: 1, missing: [["wire-build-mcp", "wire_artifact_doc_create"]] }] },
      "flippable",
    ],
    // NEGATIVE: an unregistered miss must go red.
    [
      { attempts: 5, warnHits: 1, enforceRefused: 0, byPack: [{ packId: "p", hits: 1, missing: [["wire-build-mcp", "wire_brand_new_tool"]] }] },
      "not-flippable",
    ],
    // An enforce refusal blocks regardless of window.
    [{ attempts: 5, warnHits: 0, enforceRefused: 1, byPack: [] }, "not-flippable"],
    // Clean window with attempts → flippable.
    [{ attempts: 3, warnHits: 0, enforceRefused: 0, byPack: [] }, "flippable"],
  ];
  let failed = 0;
  for (const [summary, want] of cases) {
    const got = capabilityGraduationVerdict(summary, known).verdict;
    const ok = got === want;
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"} want=${want} got=${got} ${JSON.stringify(summary).slice(0, 90)}`);
  }
  process.exit(failed === 0 ? 0 : 1);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--self-test")) return selfTest();
  let summary;
  try {
    summary = await readSummary(argv);
  } catch (e) {
    console.error(`error: ${e?.message || e}`);
    process.exit(3);
  }
  const verdict = capabilityGraduationVerdict(summary, loadKnownMissing());
  console.log(JSON.stringify(verdict, null, 2));
  process.exit({ flippable: 0, "not-flippable": 1, undecidable: 2 }[verdict.verdict] ?? 3);
}

// Only run the CLI when invoked directly (so the pure function is importable).
if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
