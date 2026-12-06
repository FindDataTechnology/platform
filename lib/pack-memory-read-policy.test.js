// honor-pack-memory-read-policy: the effective read policy resolves per sub-key
// through the runtime chain — explicit fleet override > pack manifest
// `memory.read` > cell default. Pure module, no IO.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EXECUTED_MEMORY_SUBKEYS,
  applyReadPolicy,
  declarationFor,
  readDeclarationFromProfile,
  resolveReadPolicy,
} from "./pack-memory.js";

test("read.scope/read.budget are marked executed; store.home and the process counters stay inert", () => {
  assert.equal(EXECUTED_MEMORY_SUBKEYS.has("read.scope"), true);
  assert.equal(EXECUTED_MEMORY_SUBKEYS.has("read.budget"), true);
  assert.equal(EXECUTED_MEMORY_SUBKEYS.has("store.home"), false);
  assert.equal(EXECUTED_MEMORY_SUBKEYS.has("write.authority"), false);
  assert.equal(EXECUTED_MEMORY_SUBKEYS.has("process.promote_after"), false);
  assert.equal(EXECUTED_MEMORY_SUBKEYS.has("process.cold_after_days"), false);
});

test("priority matrix: each level wins only where it declares, per sub-key", () => {
  const cases = [
    {
      name: "nobody declares -> platform defaults",
      input: {},
      scope: "own+shared",
      budget: 1200,
      from: { scope: "platform", budget: "platform" },
    },
    {
      name: "pack declares off, no override",
      input: { packManifest: { memory: { read: { scope: "off" } } } },
      scope: "off",
      budget: 1200,
      from: { scope: "pack", budget: "platform" },
    },
    {
      name: "fleet override beats pack",
      input: {
        fleetOverride: { memory: { scope: "shared" } },
        packManifest: { memory: { read: { scope: "off" } } },
      },
      scope: "shared",
      budget: 1200,
      from: { scope: "fleet", budget: "platform" },
    },
    {
      name: "cell default applies when pack and override are silent",
      input: { cellDefault: { memory: { scope: "shared" } } },
      scope: "shared",
      budget: 1200,
      from: { scope: "deployment", budget: "platform" },
    },
    {
      name: "override scope + pack budget (per-sub-key)",
      input: {
        fleetOverride: { memory: { scope: "shared" } },
        packManifest: { memory: { read: { scope: "off", budget: 800 } } },
      },
      scope: "shared",
      budget: 800,
      from: { scope: "fleet", budget: "pack" },
    },
    {
      name: "override budget only keeps pack scope",
      input: {
        fleetOverride: { memory: { budget: 900 } },
        packManifest: { memory: { read: { scope: "off" } } },
      },
      scope: "off",
      budget: 900,
      from: { scope: "pack", budget: "fleet" },
    },
    {
      name: "cell budget applies when both other layers are silent",
      input: { cellDefault: { memory: { budget: 700 } } },
      scope: "own+shared",
      budget: 700,
      from: { scope: "platform", budget: "deployment" },
    },
    {
      name: "legacy knowledge.memory folds onto the read axis",
      input: { packManifest: { knowledge: { memory: { enabled: false, budget: 640 } } } },
      scope: "off",
      budget: 640,
      from: { scope: "pack", budget: "pack" },
    },
  ];
  for (const c of cases) {
    const read = resolveReadPolicy(c.input);
    assert.equal(read.scope, c.scope, `${c.name}: scope`);
    assert.equal(read.budget, c.budget, `${c.name}: budget`);
    assert.equal(read.inherited_from.scope, c.from.scope, `${c.name}: inherited scope`);
    assert.equal(read.inherited_from.budget, c.from.budget, `${c.name}: inherited budget`);
    assert.deepEqual(read.executed, { scope: true, budget: true }, `${c.name}: executed`);
  }
});

test("an empty fleet override does not shadow the pack declaration", () => {
  const read = resolveReadPolicy({
    fleetOverride: {},
    packManifest: { memory: { read: { scope: "off" } } },
  });
  assert.equal(read.scope, "off");
  assert.equal(read.inherited_from.scope, "pack");
});

test("readDeclarationFromProfile folds both spellings and enabled:false", () => {
  assert.deepEqual(readDeclarationFromProfile({ memory: { scope: "shared", budget: 800 } }), {
    read: { scope: "shared", budget: 800 },
  });
  assert.deepEqual(readDeclarationFromProfile({ read: { scope: "off" } }), { read: { scope: "off" } });
  assert.deepEqual(readDeclarationFromProfile({ memory: { enabled: false } }), { read: { scope: "off" } });
  assert.deepEqual(readDeclarationFromProfile(null), {});
});

test("declarationFor folds the legacy knowledge.memory only when memory.read is absent", () => {
  assert.deepEqual(declarationFor({ knowledge: { memory: { enabled: false } } }), { read: { scope: "off" } });
  assert.deepEqual(
    declarationFor({ memory: { read: { scope: "shared" } }, knowledge: { memory: { scope: "off" } } }),
    { read: { scope: "shared" } },
  );
});

test("applyReadPolicy reconciles memory and preserves other profile segments", () => {
  const read = resolveReadPolicy({ packManifest: { memory: { read: { scope: "off", budget: 800 } } } });
  const profile = applyReadPolicy(
    { memory: { enabled: true, scope: "own+shared", budget: 1200 }, collections: ["library:x"], project: "p" },
    read,
  );
  assert.deepEqual(profile.memory, { enabled: false, scope: "off", budget: 800 });
  assert.deepEqual(profile.read.rows, read.rows);
  assert.deepEqual(profile.collections, ["library:x"]);
  assert.equal(profile.project, "p");
});
