#!/usr/bin/env node
// Blueprint-sweep round criterion — "did THIS round actually shrink the gap?"
//
// Why a script instead of a shell one-liner (2026-12-14, found during round 3):
// the first version counted gaps naively over web/public/domains.json, which
// includes infrastructure faces (facet, yizuo-platform, commitment-market) that
// are not product-blueprint domains — its fixed threshold (<=7) became true
// while four REAL product gaps (video-creation, wanxing, erp, ecommerce)
// remained. A moving target read as green is the "criterion narrower than its
// name" failure. The drive's own scanner (lib/blueprint-gap-scan.mjs) is the
// one true gap definition; this criterion compares against it, round to round:
//
//   pass = gaps cleared (0)  OR  gaps strictly fewer than the last recorded
//          drive.proposal_suggestions event (the scan runs before each pump).
//
// Exit 0 = criterion met, 1 = not met. Anything unreadable = 1 (never a
// silent pass).
import Database from "better-sqlite3";
import os from "node:os";
import path from "node:path";
import { runGapScan } from "./lib/blueprint-gap-scan.mjs";

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const dbPath = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");

let scan;
try {
  scan = await runGapScan({ repoRoot });
} catch (err) {
  console.error(`criterion: gap scan failed: ${err?.message ?? err}`);
  process.exit(1);
}
const now = scan.gaps.length;

let previous = null;
try {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const row = db
      .prepare("SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='drive.proposal_suggestions' ORDER BY id DESC LIMIT 1")
      .get();
    if (row?.detail) previous = (JSON.parse(row.detail).gaps ?? []).length;
  } finally {
    db.close();
  }
} catch {
  previous = null; // unreadable ledger → judged below as "no baseline"
}

console.log(`criterion: gaps now=${now}${now ? ` (${scan.gaps.join(",")})` : ""} previous=${previous ?? "unreadable"}`);
if (now === 0) {
  console.log("criterion: all gaps cleared");
  process.exit(0);
}
// Without a baseline the honest answer is "not met" — the sweep exists to
// shrink the gap, and "I cannot tell whether it shrank" is not that.
if (previous === null) {
  console.log("criterion: no baseline (no drive.proposal_suggestions event) — cannot show shrinkage");
  process.exit(1);
}
if (now < previous) {
  console.log(`criterion: gap shrank ${previous} → ${now}`);
  process.exit(0);
}
console.log(`criterion: gap did not shrink (${previous} → ${now})`);
process.exit(1);
