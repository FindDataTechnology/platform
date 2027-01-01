#!/usr/bin/env node
// ── Verification report pin (unify-harness-capability-domain D6) ────────────
//
// The catalog's `verified` facet must agree with the last real --run report.
// Probe entries are availability information only and never pin a tier; when
// the report is absent or carries no run entries, this test skips (the rig has
// not been executed with credentials on this host) instead of inventing green.
//
//   node --test scripts/test-harness-verification-pin.mjs

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPORT = path.join(REPO_ROOT, "evidence", "harness-verification.json");
const { getHarness } = await import("../lib/harness-catalog.js");
const { GUI_CLIENTS, HEADLESS, turnArgs } = await import("./verify-harness-matrix.mjs");

test("GUI-only registry matches the catalog's execute-less install targets", () => {
  const guiIds = Object.keys(GUI_CLIENTS).sort();
  assert.deepEqual(guiIds, ["cursor", "workbuddy", "zcode"]);
  for (const id of guiIds) {
    const rec = getHarness(id);
    assert.ok(rec?.install, `${id}: GUI client must have an install facet`);
    assert.ok(GUI_CLIENTS[id].url, `${id}: ego session needs a login surface`);
  }
  assert.equal(turnArgs("zcode", "p") != null, true, "zcode has a headless CLI turn");
  assert.equal(HEADLESS.workbuddy == null, true, "workbuddy has no headless entry — its blocker is named");
});

test("catalog verified tiers agree with the rig's run report", { skip: !existsSync(REPORT) && "no verification report — run scripts/verify-harness-matrix.mjs --run on a provisioned host" }, () => {
  const report = JSON.parse(readFileSync(REPORT, "utf8"));
  const runEntries = (report.entries ?? []).filter((e) => e.mode === "run" && e.blocker == null);
  if (runEntries.length === 0) {
    // Nothing passed end-to-end; blocked entries never pin a catalog tier.
    return;
  }
  for (const entry of runEntries) {
    const rec = getHarness(entry.id);
    assert.ok(rec, `${entry.id}: report names an id absent from the catalog`);
    if (entry.install != null) {
      assert.equal(rec.verified.install, entry.install, `${entry.id}: catalog install tier '${rec.verified.install}' disagrees with report '${entry.install}'`);
    }
    if (entry.execute != null) {
      assert.equal(rec.verified.execute, entry.execute, `${entry.id}: catalog execute tier '${rec.verified.execute}' disagrees with report '${entry.execute}'`);
    }
  }
});
