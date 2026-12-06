#!/usr/bin/env node
// ── Pack upgrade reconciliation (openspec: prune-pack-rows-on-upgrade) ──────
//
// installPack only upserts the new manifest's entries; rows a previous version
// owned but the new one dropped stayed behind (still in custom_skills / on
// disk / callable). These tests pin the prune: after an upgrade the pack's
// owned set equals the new manifest's, user-modified drops are kept unless
// `force` (the uninstall semantics), and a same-version reinstall deletes
// nothing.
//
//   node --test scripts/test-pack-upgrade-prune.mjs

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "pack-upgrade-prune-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");

const db = await import("../db.js");
await db.initDb();
const packStore = await import("../pack-store.js");
const { storeDir } = await import("../paths.js");

const hooks = {};
const ledgerPath = path.join(storeDir("data"), "kept-bot-credentials.json");
const readLedger = () => (existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : {});

const skill = (name, content = `# ${name}`) => ({ name, description: `${name} desc`, content });
const bot = (id, name = id) => ({ id, name, generic: "channel", description: `${name} desc` });
const manifest = ({ name = "升级测试包", skills = [], bots = [] } = {}) => ({
  name,
  description: "d",
  skills,
  mcpServers: [],
  agents: [],
  bots,
});

const packRoot = (packId, name) => path.join(tmpRoot, "data", "custom-skills", "packs", packId, name);

test.after(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

test("upgrade prunes rows the new manifest dropped: skills + bots", async () => {
  await packStore.installPack({
    packId: "pack-prune",
    version: 1,
    manifest: manifest({ skills: [skill("a"), skill("b")], bots: [bot("x")] }),
    user: null,
    hooks,
  });
  assert.ok(db.getCustomSkill("b"), "v1 installed b");
  assert.ok(db.getBot("x"), "v1 installed bot x");
  assert.ok(existsSync(packRoot("pack-prune", "b")), "b materialized");
  // The operator configured a channel on x — the prune must keep it in the
  // detach ledger, exactly as uninstall does.
  db.updateBot("x", { credentials: { _pack: db.getBot("x").credentials._pack, platform: "telegram", token: "OP-TOKEN" } });

  const { report } = await packStore.installPack({
    packId: "pack-prune",
    version: 2,
    manifest: manifest({ skills: [skill("a")], bots: [] }),
    user: null,
    hooks,
  });

  assert.equal(db.getCustomSkill("b"), null, "b's row is gone");
  assert.ok(!existsSync(packRoot("pack-prune", "b")), "b's materialized dir is gone");
  assert.equal(db.getBot("x"), null, "bot x's row is gone");
  assert.deepEqual(report.pruned.skills, ["b"]);
  assert.deepEqual(report.pruned.bots, ["x"]);
  assert.deepEqual(readLedger()["x"], { platform: "telegram", token: "OP-TOKEN" }, "operator credentials kept in the detach ledger");

  const a = db.getCustomSkill("a");
  assert.equal(a?.originPackId, "pack-prune", "a stays owned by the pack");
  assert.deepEqual(report.skills.map((s) => [s.name, s.status]), [["a", "replaced"]]);
});

test("a user-modified dropped skill is kept unless force (uninstall semantics)", async () => {
  await packStore.installPack({
    packId: "pack-mod",
    version: 1,
    manifest: manifest({ skills: [skill("keep"), skill("m")] }),
    user: null,
    hooks,
  });
  db.updateCustomSkill("m", { content: "# 用户改过的正文" });

  const { report } = await packStore.installPack({
    packId: "pack-mod",
    version: 2,
    manifest: manifest({ skills: [skill("keep")] }),
    user: null,
    hooks,
  });
  assert.ok(db.getCustomSkill("m"), "modified m survives without force");
  assert.deepEqual(report.pruned.skills, []);
  assert.deepEqual(report.pruned.keptModified, ["m"]);

  await packStore.installPack({
    packId: "pack-mod",
    version: 3,
    manifest: manifest({ skills: [skill("keep")] }),
    user: null,
    hooks,
    force: true,
  });
  assert.equal(db.getCustomSkill("m"), null, "force removes the modified m");
});

test("reinstalling the same version prunes nothing", async () => {
  await packStore.installPack({
    packId: "pack-same",
    version: 1,
    manifest: manifest({ skills: [skill("only")], bots: [bot("b1")] }),
    user: null,
    hooks,
  });
  const { report } = await packStore.installPack({
    packId: "pack-same",
    version: 1,
    manifest: manifest({ skills: [skill("only")], bots: [bot("b1")] }),
    user: null,
    hooks,
  });
  assert.deepEqual(report.pruned, { skills: [], bots: [], keptModified: [] });
  assert.ok(db.getCustomSkill("only"));
  assert.ok(db.getBot("b1"));
});

test("a dropped tree skill (files/frontmatter) is pruned, not mistaken for a user edit", async () => {
  const tree = {
    name: "tree-drop",
    description: "d",
    content: "# body",
    files: { "references/x.md": "# x" },
    frontmatter: { whenToUse: "t" },
  };
  await packStore.installPack({
    packId: "pack-tree",
    version: 1,
    manifest: manifest({ skills: [tree, skill("stay")] }),
    user: null,
    hooks,
  });
  const { report } = await packStore.installPack({
    packId: "pack-tree",
    version: 2,
    manifest: manifest({ skills: [skill("stay")] }),
    user: null,
    hooks,
  });
  assert.deepEqual(report.pruned.skills, ["tree-drop"], "matching snapshot is not a user edit");
  assert.deepEqual(report.pruned.keptModified, []);
  assert.equal(db.getCustomSkill("tree-drop"), null);
});

test("another pack's and the user's rows are never pruned", async () => {
  db.addCustomSkill({ name: "user-own", description: "d", content: "# u" });
  await packStore.installPack({
    packId: "pack-other",
    version: 1,
    manifest: manifest({ skills: [skill("other-skill")] }),
    user: null,
    hooks,
  });
  await packStore.installPack({
    packId: "pack-scope",
    version: 1,
    manifest: manifest({ skills: [skill("scope-skill")] }),
    user: null,
    hooks,
  });
  await packStore.installPack({
    packId: "pack-scope",
    version: 2,
    manifest: manifest({ skills: [], bots: [bot("scope-bot")] }),
    user: null,
    hooks,
  });
  assert.equal(db.getCustomSkill("scope-skill"), null, "own dropped skill pruned");
  assert.ok(db.getCustomSkill("other-skill"), "another pack's skill untouched");
  assert.ok(db.getCustomSkill("user-own"), "the user's skill untouched");
});

// ── downgrade refusal (pack-install-downgrade) ──────────────────────────────
test("installing an older version is refused unless force, and prunes nothing", async () => {
  await packStore.installPack({
    packId: "pack-down",
    version: 5,
    manifest: manifest({ skills: [skill("v5-only"), skill("shared")] }),
    user: null,
    hooks,
  });
  assert.ok(db.getCustomSkill("v5-only"));

  const err = await packStore.installPack({
    packId: "pack-down",
    version: 1,
    manifest: manifest({ skills: [skill("shared")] }),
    user: null,
    hooks,
  }).then(() => null, (e) => e);
  assert.ok(err, "a downgrade must be refused");
  assert.equal(err.status, 409);
  assert.equal(err.code, "pack-downgrade-refused");
  assert.deepEqual(err.details, { installed: 5, requested: 1 });
  assert.ok(db.getCustomSkill("v5-only"), "nothing was pruned by the refused downgrade");
  assert.equal(db.getInstalledPack("pack-down").version, 5);

  // Explicit force overrides the gate (and then the ordinary prune applies).
  const { report } = await packStore.installPack({
    packId: "pack-down",
    version: 1,
    manifest: manifest({ skills: [skill("shared")] }),
    user: null,
    hooks,
    force: true,
  });
  assert.equal(db.getInstalledPack("pack-down").version, 1);
  assert.equal(db.getCustomSkill("v5-only"), null);
  assert.deepEqual(report.pruned.skills, ["v5-only"]);
});
