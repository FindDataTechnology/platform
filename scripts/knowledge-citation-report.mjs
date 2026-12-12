// ── Citation distribution report (openspec: knowledge-usage-evidence 5.3/5.4) ─────
//
// Reads the knowledge_citations table and produces a distribution report used to
// select review queue signals. The report is derived from per-concept citation
// rows (not aggregated counts), ensuring it can be recomputed from the raw data.

import * as db from "../db.js";

const PLATFORM_DATA_DIR = process.env.PLATFORM_DATA_DIR || ".";
const DB_PATH = process.env.DB_PATH || `${PLATFORM_DATA_DIR}/app.db`;

process.env.DB_PATH = DB_PATH;

await db.initDb();

const { rows, signals } = db.citationDistributionReport();

console.log("=== Citation Distribution Report ===");
console.log(`Total concepts: ${signals.totalConcepts}`);
console.log(`Concepts with citations: ${signals.conceptsWithCitations}`);
console.log(`Coverage: ${(signals.coveragePct * 100).toFixed(2)}%`);
console.log(`Zero-hit concepts: ${signals.zeroHitConcepts}`);
console.log(`Zero-cite concepts: ${signals.zeroCiteConcepts}`);
console.log("");
console.log("Hit count percentiles:");
console.log(`  P50: ${signals.hitCountP50}`);
console.log(`  P90: ${signals.hitCountP90}`);
console.log("");
console.log("Cite count percentiles:");
console.log(`  P50: ${signals.citeCountP50}`);
console.log(`  P90: ${signals.citeCountP90}`);
console.log("");

// Check signal discriminability
console.log("=== Signal Discriminability Analysis ===");

// hitCount: if P90 == P50, the signal is near-flat (not discriminative)
const hitDiscriminative = signals.hitCountP90 > signals.hitCountP50;
console.log(`hitCount discriminative: ${hitDiscriminative ? "YES" : "NO (near-flat)"} (P50=${signals.hitCountP50}, P90=${signals.hitCountP90})`);

// citeCount: if P90 == P50, the signal is near-flat
const citeDiscriminative = signals.citeCountP90 > signals.citeCountP50;
console.log(`citeCount discriminative: ${citeDiscriminative ? "YES" : "NO (near-flat)"} (P50=${signals.citeCountP50}, P90=${signals.citeCountP90})`);

// supersededBy: check from rows
const supersededCount = rows.filter((r) => r.supersededBy).length;
console.log(`superseded concepts: ${supersededCount} (terminal signal, always prioritized)`);

// un-reviewed duration: would need concept data, for now note it's orthogonal
console.log(`unreviewed duration: orthogonal to citation signals (requires concept trust tier)`);

// Recommendation
console.log("");
console.log("=== Signal Selection Recommendation ===");
const selected = [];
if (supersededCount > 0) selected.push("supersededBy (terminal, highest priority)");
if (hitDiscriminative) selected.push("hitCount");
if (citeDiscriminative) selected.push("citeCount");
selected.push("unreviewed duration (filter, not score)");
console.log("Selected signals for review queue ranking:");
for (let i = 0; i < selected.length; i++) {
  console.log(`  ${i + 1}. ${selected[i]}`);
}

const excluded = [];
if (!hitDiscriminative) excluded.push(`hitCount (P50=P90=${signals.hitCountP50}, near-flat)`);
if (!citeDiscriminative) excluded.push(`citeCount (P50=P90=${signals.citeCountP50}, near-flat)`);
if (excluded.length) {
  console.log("");
  console.log("Excluded signals (no discriminability):");
  for (const s of excluded) {
    console.log(`  - ${s}`);
  }
}

// Output JSON for programmatic use
const output = {
  signals,
  discriminability: {
    hitCount: hitDiscriminative,
    citeCount: citeDiscriminative,
    supersededBy: supersededCount > 0,
  },
  selectedSignals: selected,
  excludedSignals: excluded,
};

console.log("");
console.log("=== JSON Output ===");
console.log(JSON.stringify(output, null, 2));