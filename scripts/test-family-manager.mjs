import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureFamilyManager, familyManagerCopilot, familyManagerPresetId, MANAGER_TAG } from "../server/family-manager.js";

function fakeDb() {
  const rows = [];
  return {
    rows,
    listUserPresets: () => rows,
    createUserPreset: (p) => {
      const row = { id: `user.${rows.length + 1}`, ...p };
      rows.push(row);
      return row;
    },
  };
}

test("seeds once and is idempotent", () => {
  const db = fakeDb();
  const a = ensureFamilyManager(db);
  const b = ensureFamilyManager(db);
  assert.ok(a && a.tags.includes(MANAGER_TAG));
  assert.equal(a.id, b.id);
  assert.equal(db.rows.length, 1);
});

test("fallback resolves the seeded manager, and can be disabled", () => {
  const db = fakeDb();
  const prev = process.env.COPILOT_MANAGER_FALLBACK;
  delete process.env.COPILOT_MANAGER_FALLBACK;
  ensureFamilyManager(db);
  const c = familyManagerCopilot(db, "lex");
  assert.equal(c?.line, "lex");
  assert.equal(c?.agentId, familyManagerPresetId(db));
  process.env.COPILOT_MANAGER_FALLBACK = "0";
  assert.equal(familyManagerCopilot(db, "lex"), null);
  if (prev === undefined) delete process.env.COPILOT_MANAGER_FALLBACK;
  else process.env.COPILOT_MANAGER_FALLBACK = prev;
});
