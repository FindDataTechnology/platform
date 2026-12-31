#!/usr/bin/env node
// ── Fleet post harness persistence (unify-harness-capability-domain D5) ─────
//
// The 壹座 fleet store records the post's execution harness as a nullable
// declaration. Placement stays `carrier`; this column is which runtime runs it.
//
//   node --test scripts/test-fleet-member-harness.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const { createFleetDatabase } = await import("../server/routes/fleets-db.js");

test("a post's harness declaration survives create → read → update → clear", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fleet-harness-"));
  try {
    const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
    db.createFleet({ id: "f1", name: "队", ownerEmail: "o@x" });
    db.createMember({ id: "m1", fleetId: "f1", title: "岗", targetKind: "persona", targetId: "p1", harness: "dsh" });
    assert.equal(db.getMember("m1").harness, "dsh");
    db.updateMember("m1", { harness: "acp-claude-code" });
    assert.equal(db.getMember("m1").harness, "acp-claude-code");
    db.updateMember("m1", { harness: null });
    assert.equal(db.getMember("m1").harness, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
