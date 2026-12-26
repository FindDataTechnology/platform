#!/usr/bin/env node
// Writer-side self-check for give-capability-warn-mode-a-reader.
//
// The graduation READER (scripts/check-capability-graduation.mjs) was useless
// without structured facts behind it. This proves the writer feeds it what it
// needs AND that the criterion actually fires on a bad window:
//
//   1. a warn hit with an UNREGISTERED (server, tool) → reader says not-flippable
//   2. the same hit registered in known history        → reader says flippable
//   3. attempts with no hits (all passed)              → flippable
//   4. zero attempts                                   → undecidable (not safe)
//   5. an enforce refusal                              → not-flippable
//   6. pass writes no *hit* row (only the attempt denominator)
//   7. rows past 90 days prune away
//
// Run: node scripts/check-capability-check-writer.mjs   (exit 0 = all pass)

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "cap-check-writer-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");
// This self-check owns a throwaway SQLite fixture; declare test fixture mode
// and ignore any developer/CI PG URL so it can never touch a real database.
process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
for (const key of [
  "PLATFORM_PG_URI",
  "PLATFORM_PG_URL",
  "PG_URL",
  "DAAS_DATABASE_URL",
  "PG_DATABASE_URL",
  "FD_OPEN_DATA_MCP_DATABASE_URL",
  "FACET_PG_URI",
  "FACET_PG_URL",
]) {
  delete process.env[key];
}

const db = await import("../db.js");
await db.initDb();
const t = await import("../server/usage-telemetry.js");
const { capabilityGraduationVerdict } = await import("./check-capability-graduation.mjs");

const sinceMs = () => Date.now() - 86_400_000;
const know = (server, tool) => [{ server, tool }];

let failed = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e?.message || e}`);
  }
};

check("warn hit on an unregistered miss reads not-flippable", () => {
  t.recordPackInstallCheckAttempt({ mode: "warn" });
  t.recordPackInstallCheck({
    packId: "pack-bad",
    version: 3,
    mode: "warn",
    verdict: "warn_hit",
    missing: [["wire-build-mcp", "wire_brand_new_tool"]],
  });
  const s = t.packInstallCheckSummary({ sinceMs: sinceMs() });
  assert.equal(s.attempts, 1);
  assert.equal(s.warnHits, 1);
  const v = capabilityGraduationVerdict(s, []);
  assert.equal(v.verdict, "not-flippable");
  assert.deepEqual(
    v.unregistered.map((u) => [u.server, u.tool]),
    [["wire-build-mcp", "wire_brand_new_tool"]],
  );
});

check("the same hit registered as known history reads flippable", () => {
  const s = t.packInstallCheckSummary({ sinceMs: sinceMs() });
  const v = capabilityGraduationVerdict(s, know("wire-build-mcp", "wire_brand_new_tool"));
  assert.equal(v.verdict, "flippable");
});

check("a pass-only window (attempts, no hits) reads flippable and wrote no fact row", () => {
  t.recordPackInstallCheckAttempt({ mode: "warn" });
  const s = t.packInstallCheckSummary({ sinceMs: sinceMs() });
  assert.equal(s.attempts, 2);
  assert.equal(s.warnHits, 1); // still just the earlier hit
  const rows = db.getDb().prepare("SELECT COUNT(*) AS n FROM pack_install_checks").get();
  assert.equal(rows.n, 1); // pass wrote no fact row
});

check("zero attempts reads undecidable, never flippable", () => {
  const v = capabilityGraduationVerdict(t.summarizeCheckFacts({ attempts: 0, factRows: [] }), []);
  assert.equal(v.verdict, "undecidable");
});

check("an enforce refusal reads not-flippable regardless of history", () => {
  t.recordPackInstallCheckAttempt({ mode: "enforce" });
  t.recordPackInstallCheck({
    packId: "pack-bad",
    version: 4,
    mode: "enforce",
    verdict: "enforce_refused",
    missing: [["wire-build-mcp", "wire_brand_new_tool"]],
  });
  const s = t.packInstallCheckSummary({ sinceMs: sinceMs() });
  assert.equal(s.enforceRefused, 1);
  const v = capabilityGraduationVerdict(s, know("wire-build-mcp", "wire_brand_new_tool"));
  assert.equal(v.verdict, "not-flippable");
});

check("90-day prune removes aged check rows", () => {
  const old = Date.now() - 91 * 86_400_000;
  db.getDb().prepare("INSERT INTO pack_install_checks (at, pack_id, version, mode, verdict, missing_json) VALUES (?,?,?,?,?,?)")
    .run(old, "pack-old", 1, "warn", "warn_hit", "[]");
  db.getDb().prepare("INSERT INTO pack_install_check_attempts (at, mode) VALUES (?,?)").run(old, "warn");
  assert.ok(t.prunePackInstallChecks() >= 2);
  const left = db.getDb().prepare("SELECT COUNT(*) AS n FROM pack_install_checks WHERE pack_id = ?").get("pack-old");
  assert.equal(left.n, 0);
});

rmSync(tmpRoot, { recursive: true, force: true });
process.exit(failed === 0 ? 0 : 1);
