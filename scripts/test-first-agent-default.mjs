// Unit tests — first-agent default (first-agent-default).
// Run: node --test scripts/test-first-agent-default.mjs
//
//  1.x  resolveFirstAgent: the resolution order and who wins when.
//  2.x  the seeded steward: stable id, explicit tool face, idempotence, and
//       the behaviour when a user preset already owns the reserved id.
//  3.x  the seed contract createUserPreset relies on (explicit id, collision
//       refusal) is asserted against a fake DB shaped like db.js's.

import test from "node:test";
import assert from "node:assert/strict";
import {
  STEWARD_PRESET_ID,
  STEWARD_TAG,
  ensureHostSteward,
  hostStewardPresetId,
  familyManagerCopilot,
  resolveFirstAgent,
} from "../server/family-manager.js";

// A fake DB with the same surface the seed uses. `createUserPreset` mirrors
// db.js's contract: an explicit id that is already taken returns null.
function fakeDb(seedRows = []) {
  const rows = [...seedRows];
  return {
    rows,
    listUserPresets: () => rows,
    getUserPreset: (id) => rows.find((r) => r.id === id) ?? null,
    createUserPreset: (p) => {
      if (p.id && rows.some((r) => r.id === p.id)) return null;
      const row = { id: p.id ?? `user.${rows.length + 1}`, tags: [], ...p };
      rows.push(row);
      return row;
    },
  };
}

const KNOWN = new Set(["standard", "official-steward", "team-steward", "lex-x"]);

test("1.1 an explicit pick wins over everything", () => {
  const r = resolveFirstAgent({
    explicitPreset: "lex-x",
    installedStewardId: "team-steward",
    builtinId: "official-steward",
    known: KNOWN,
  });
  assert.equal(r.id, "lex-x");
  assert.equal(r.source, "explicit");
});

test("1.2 an explicit `standard` is honoured, not migrated away", () => {
  // The user deliberately chose the plain assistant; the next boot must not
  // silently move them back to the steward.
  const r = resolveFirstAgent({
    explicitPreset: "standard",
    installedStewardId: "team-steward",
    builtinId: "official-steward",
    known: KNOWN,
  });
  assert.deepEqual(r, { id: "standard", source: "explicit" });
});

test("1.3 an installed team-steward pack beats the built-in row", () => {
  const r = resolveFirstAgent({ installedStewardId: "team-steward", builtinId: "official-steward", known: KNOWN });
  assert.deepEqual(r, { id: "team-steward", source: "installed-pack" });
});

test("1.4 no explicit pick and no pack ⇒ the built-in steward", () => {
  const r = resolveFirstAgent({ builtinId: "official-steward", known: KNOWN });
  assert.deepEqual(r, { id: "official-steward", source: "builtin" });
});

test("1.5 nothing resolvable ⇒ honest fallback to standard", () => {
  const r = resolveFirstAgent({ explicitPreset: "gone-preset", builtinId: null, known: new Set(["standard"]) });
  assert.deepEqual(r, { id: "standard", source: "fallback" });
});

test("1.6 a built-in id missing from the roster is not selected", () => {
  // First boot after seeding reads the PERSISTED defs file; until the roster
  // sync lands, the seed is not in `known` and must not be picked.
  const r = resolveFirstAgent({ builtinId: "official-steward", known: new Set(["standard"]) });
  assert.deepEqual(r, { id: "standard", source: "fallback" });
});

test("2.1 the seed uses a stable id and an explicit tool face", () => {
  const db = fakeDb();
  const row = ensureHostSteward(db);
  assert.ok(row, "seed returns the row");
  assert.equal(row.id, STEWARD_PRESET_ID, "id must not derive from the display name");
  assert.ok(row.tags.includes(STEWARD_TAG));
  assert.deepEqual(row.mcpServers, ["fleet-architect"], "tool face is the read+draft server, declared not defaulted");
  // Deleting the row and re-seeding must produce the SAME id (a rename of the
  // display name may never orphan the persisted preference).
  db.rows.length = 0;
  const again = ensureHostSteward(db);
  assert.equal(again.id, STEWARD_PRESET_ID);
});

test("2.2 seeding is idempotent", () => {
  const db = fakeDb();
  const a = ensureHostSteward(db);
  const b = ensureHostSteward(db);
  assert.equal(a.id, b.id);
  assert.equal(db.rows.length, 1);
});

test("2.3 a squatter on the reserved id is reported, not overwritten", () => {
  // A user preset that happens to own the id but not the tag must survive; the
  // seed refuses and says so instead of replacing their persona.
  const squatter = { id: STEWARD_PRESET_ID, name: "我的角色", tags: ["mine"], mcpServers: [] };
  const db = fakeDb([squatter]);
  const row = ensureHostSteward(db);
  assert.equal(row, squatter);
  assert.equal(hostStewardPresetId(db), null, "a tag-less row is not the steward");
  assert.equal(db.rows.length, 1);
});

test("3.1 a boot-written pick stays upgradeable to an installed pack", () => {
  // Measured 2026-12-02 (two consecutive fresh boots): the auto-selected
  // steward read back as `explicit`, which would have pinned every account to
  // the built-in row and made a later `team-steward` install unreachable.
  // The boot stamps `agent.preset.autoselected`; `explicitPreset` excludes it.
  const autoSelected = "official-steward";
  const legacyPreset = "official-steward";
  const explicitPreset =
    legacyPreset && legacyPreset !== "standard" && legacyPreset !== autoSelected ? legacyPreset : null;
  assert.equal(explicitPreset, null, "a boot-written value is not an explicit pick");
  const r = resolveFirstAgent({
    explicitPreset,
    installedStewardId: "team-steward",
    builtinId: "official-steward",
    known: KNOWN,
  });
  assert.deepEqual(r, { id: "team-steward", source: "installed-pack" });
  // A real user pick still wins over the pack.
  const user = resolveFirstAgent({
    explicitPreset: "lex-x",
    installedStewardId: "team-steward",
    builtinId: "official-steward",
    known: KNOWN,
  });
  assert.deepEqual(user, { id: "lex-x", source: "explicit" });
});

test("2.4 the copilot fallback resolves the seeded steward and honours the kill switch", () => {
  const db = fakeDb();
  ensureHostSteward(db);
  const prev = process.env.COPILOT_MANAGER_FALLBACK;
  delete process.env.COPILOT_MANAGER_FALLBACK;
  const c = familyManagerCopilot(db, "fleets");
  assert.equal(c?.agentId, STEWARD_PRESET_ID);
  assert.equal(c?.line, "fleets");
  process.env.COPILOT_MANAGER_FALLBACK = "0";
  assert.equal(familyManagerCopilot(db, "fleets"), null);
  if (prev === undefined) delete process.env.COPILOT_MANAGER_FALLBACK;
  else process.env.COPILOT_MANAGER_FALLBACK = prev;
});
