// Unit tests — atomic pack install (openspec: atomic-pack-install).
// Run: node --test scripts/test-pack-install-atomicity.mjs
//
// installPack used to write skills, bots, and the installed_packs row in
// separate stages with no transaction or compensation: a mid-install throw
// left callable skill/bot rows (and materialized files) that no installed
// pack owned, so uninstall — which reads the installed manifest — could never
// find them. These tests inject a failure at the skill stage and at the bot
// stage and assert the pack-owned writes roll back together, then that a retry
// installs cleanly.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pack-install-atomic-"));
process.env.DB_PATH = path.join(TMP, "platform.db");
process.env.PLATFORM_DATA_DIR = TMP;
process.env.DSH_HOME = path.join(TMP, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const db = await import("../db.js");
await db.initDb();
const packStore = await import("../pack-store.js");
const skillMaterialize = await import("../skill-materialize.js");

function manifest(overrides = {}) {
  return {
    name: "Atomic Demo",
    description: "atomic install fixture",
    tags: ["demo"],
    skills: [
      { name: "atomic-good", description: "good skill", content: "# good\n" },
    ],
    agents: [],
    bots: [],
    ...overrides,
  };
}

function skillFile(packId, name) {
  return path.join(skillMaterialize.packSkillsRoot(packId), name, "SKILL.md");
}

test("skill-stage failure leaves no skill row, no file, and no installed row", async () => {
  const packId = "atomic-skill-fail";
  const badName = "atomic-bad";
  const m = manifest({
    skills: [
      { name: "atomic-good", description: "good skill", content: "# good\n" },
      { name: badName, description: "bad skill", content: "# bad\n" },
    ],
  });

  // Block the second skill's SKILL.md path with a directory: the DB row is
  // written first, then writeSkill's rename fails — the exact mid-install
  // throw this change must survive.
  const blocked = skillFile(packId, badName);
  fs.mkdirSync(blocked, { recursive: true });

  const err = await packStore.installPack({ packId, version: 1, manifest: m }).then(
    () => null,
    (e) => e,
  );
  assert.ok(err, "the injected failure must surface");
  assert.deepEqual(err.details?.notApplied, ["pack-owned rows: rolled back", "installed_packs: not written"]);

  assert.equal(db.getCustomSkill("atomic-good"), null, "first skill row must roll back");
  assert.equal(db.getCustomSkill(badName), null, "second skill row must roll back");
  assert.equal(db.getInstalledPack(packId), null, "no installed row after a failed install");
  assert.equal(fs.existsSync(skillFile(packId, "atomic-good")), false, "first skill file must be removed");
});

test("bot-stage failure rolls back skill rows/files and the installed row, and a retry is clean", async () => {
  const packId = "atomic-bot-fail";
  const m = manifest({
    bots: [{ id: "atomic-bot", name: "Atomic Bot", generic: "channel", description: "atomic bot fixture" }],
  });

  // A DB trigger that aborts every bot insert fails the install at the bot
  // stage — after the skill row and file have already been written.
  db.getDb().exec("CREATE TRIGGER atomic_fail_bot BEFORE INSERT ON bots BEGIN SELECT RAISE(ABORT, 'injected'); END;");

  const err = await packStore.installPack({ packId, version: 1, manifest: m }).then(
    () => null,
    (e) => e,
  );
  assert.ok(err, "the injected bot failure must surface");
  assert.deepEqual(err.details?.notApplied, ["pack-owned rows: rolled back", "installed_packs: not written"]);

  assert.equal(db.getCustomSkill("atomic-good"), null, "skill row must roll back with the bot failure");
  assert.equal(fs.existsSync(skillFile(packId, "atomic-good")), false, "skill file must be removed");
  assert.equal(db.getBot("atomic-bot"), null, "no bot row");
  assert.equal(db.getInstalledPack(packId), null, "no installed row");

  // Remove the fault: the retry must install exactly as a first install would.
  db.getDb().exec("DROP TRIGGER atomic_fail_bot;");
  const { report, installed } = await packStore.installPack({ packId, version: 1, manifest: m });

  assert.equal(installed.packId, packId);
  assert.equal(installed.version, 1);
  assert.equal(report.skills[0].status, "installed");
  assert.equal(report.bots[0].status, "installed");
  assert.equal(db.listCustomSkillsByPack(packId).length, 1, "exactly one skill row, no duplicate");
  assert.ok(db.getBot("atomic-bot"), "bot row exists after retry");
  assert.ok(fs.existsSync(skillFile(packId, "atomic-good")), "skill file materialized after retry");
  assert.deepEqual(db.getInstalledPack(packId).report.bots.map((b) => b.id), ["atomic-bot"]);
});
