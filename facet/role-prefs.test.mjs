// ── role-prefs write face tests (2026-12-13) ────────────────────────────────
//
// The board's config tab writes the SAME file the dispatcher reads, so a bad
// save is a live mis-route: cross-family models are the exact shape that killed
// sessions in 1s twice this week. These pin the refusals and the round-trip.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { applyRolePrefUpdate, readRolePrefs, validateRolePrefUpdate } from "./role-prefs.js";

function withFile(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "role-prefs-"));
  const file = path.join(dir, ".facet", "harness.json");
  try {
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("refuses a cross-family model (fable on doubao = 1s death)", () => {
  const v = validateRolePrefUpdate({ role: "steward", harness: "doubao", model: "fable" });
  assert.equal(v.ok, false);
  assert.equal(v.code, "model_mismatch");
});

test("refuses an unknown harness and an unknown role", () => {
  assert.equal(validateRolePrefUpdate({ role: "steward", harness: "gpt99" }).code, "harness_unknown");
  assert.equal(validateRolePrefUpdate({ role: "wizard", harness: "claude" }).code, "role_unknown");
  assert.equal(validateRolePrefUpdate({ role: "steward", model: "fable" }).code, "model_needs_harness");
});

test("model omitted → the harness's smart tier is generated; explicit model kept", () => {
  // 2026-12-23 上游 smart/deepseek-flash 别名 502/503，codex smart 档改回可用实名档（d8ddde01df / harness-models.mjs）
  assert.deepEqual(validateRolePrefUpdate({ role: "planner", harness: "codex" }).pref, { harness: "codex", model: "deepseek-v4.1-flash" });
  assert.deepEqual(validateRolePrefUpdate({ role: "steward", harness: "claude", model: "opus" }).pref, { harness: "claude-code", model: "opus" }, "friendly name canonicalizes to the catalog id");
});

test("null harness clears the preference back to the default chain", () => {
  assert.equal(validateRolePrefUpdate({ role: "steward", harness: null }).pref, null);
});

test("write round-trips through the file, preserves other planes, 0600", () => {
  withFile((file) => {
    // Seed a foreign plane that MUST survive the read-modify-write.
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ schema: "facet-harness-config/v1", models: { claude: "fable" }, limits: { total: 20 } }));
    const out = applyRolePrefUpdate({ role: "implementer", harness: "doubao", model: "DeepSeek V4.1 Flash", file, available: ["doubao", "claude", "codex"] });
    assert.equal(out.ok, true);
    assert.equal(out.available, true);
    const doc = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(doc.models.claude, "fable", "other planes survive");
    assert.equal(doc.limits.total, 20);
    assert.deepEqual(doc.rolePrefs.implementer, { harness: "doubao", model: "DeepSeek V4.1 Flash" });
    assert.equal(statSync(file).mode & 0o777, 0o600);

    // A rejected update writes nothing.
    const bad = applyRolePrefUpdate({ role: "implementer", harness: "doubao", model: "fable", file });
    assert.equal(bad.ok, false);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).rolePrefs.implementer, { harness: "doubao", model: "DeepSeek V4.1 Flash" });
  });
});

test("read face: unavailable harness is surfaced, not hidden", () => {
  withFile((file) => {
    applyRolePrefUpdate({ role: "planner", harness: "codex", file, available: ["doubao", "claude"] });
    const face = readRolePrefs({ file, available: ["doubao", "claude"] });
    const planner = face.roles.find((r) => r.role === "planner");
    assert.equal(planner.harness, "codex");
    assert.equal(planner.available, false, "saved-but-not-installed must read yellow, not green");
    assert.ok(planner.harnesses.some((h) => h.id === "codex" && h.smart === "deepseek-v4.1-flash"), "dropdown carries codex + its smart tier");
  });
});
