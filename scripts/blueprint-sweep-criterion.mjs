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
// Depth judging (user 2026-12-14 「按领域深度优化蓝图」): a round that leaves
// all domains COVERED passes the old criterion even when every one of them is
// shallow — the judge's domain was narrower than its name. Alongside the
// missing-gap count, compare a depth proxy against the last event's reading:
// the number of stories carrying registered domains (strictly growing = the
// sweep is deepening somewhere) AND the worst gap not worsening.
const depthNow = (scan.depthGaps ?? []).length;
const worstNow = (scan.depthGaps ?? [])[0]?.depthGap ?? 0;
let depthPrev = null;
let worstPrev = null;
try {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    // BASELINE = the OLDEST event in the 24h window, not the newest (2026-12-15
    // fix). The drive writes a new proposal_suggestions event whenever the
    // depth readings change — so by the time this criterion runs, the NEWEST
    // event already contains the improvement it is supposed to prove, and
    // "now vs newest" could never shrink (structurally unfireable). The day's
    // oldest event is the starting point the sweeps are measured against —
    // which is exactly the user's 「依靠经验持续迭代」: today vs where today
    // started. No event in the window → no baseline → coverage-only judgement.
    const since = Date.now() - 24 * 3600 * 1000;
    // Oldest event in the window THAT CARRIES depthGaps: events written before
    // the field existed (pre-2026-12-15) have no depth face and cannot serve
    // as a depth baseline.
    const rows = db
      .prepare("SELECT detail FROM wave_events WHERE wave_id='drive' AND kind='drive.proposal_suggestions' AND at >= ? ORDER BY id ASC")
      .all(since);
    for (const row of rows) {
      try {
        const d = JSON.parse(row.detail);
        if (Array.isArray(d.depthGaps)) {
          depthPrev = d.depthGaps.length;
          worstPrev = d.depthGaps[0]?.depthGap ?? 0;
          break;
        }
      } catch { /* malformed row → skip */ }
    }
  } finally {
    db.close();
  }
} catch { /* unreadable → judged as no depth baseline */ }

if (now === 0) {
  // Missing gaps cleared. Depth still governs when a depth baseline exists.
  if (depthPrev !== null) {
    if (depthNow === 0) {
      console.log("criterion: all gaps cleared and all domains at depth target");
      process.exit(0);
    }
    if (worstNow < worstPrev) {
      console.log(`criterion: gaps cleared; worst depth gap shrank ${worstPrev} → ${worstNow} (shallow domains: ${depthNow})`);
      process.exit(0);
    }
    console.log(`criterion: gaps cleared but depth did not improve (worst ${worstPrev} → ${worstNow}, shallow ${depthNow}) — a coverage-only pass is not a sweep`);
    process.exit(1);
  }
  console.log("criterion: all gaps cleared (no depth baseline recorded — coverage-only judgement)");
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
