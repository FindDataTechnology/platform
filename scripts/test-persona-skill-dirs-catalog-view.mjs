// Boot-loop catalog caching (cut-cold-wake-latency, persona-scoped skills).
//
// The boot roster derivation used to call getChatAgentEntries() per preset,
// re-merging registry + installed packs + user presets every time (O(n²) and
// the dominant profile cost). resolvePersona now accepts ONE merged catalog
// view for the whole loop. These tests pin both properties:
//   1. the caller-supplied view is actually consulted (an empty view resolves
//      nothing, the real view resolves the pack persona);
//   2. the view path produces byte-identical dirs to the per-call path.
//
// Temp DB + DSH_HOME; real user data is never touched.

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "persona-catalog-view-"));
process.env.DSH_HOME = home;
process.env.DB_PATH = path.join(home, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(home, "data");
process.env.PERSONA_SCOPED_SKILLS = "1";

const PACK_ID = "pack-view";
const AGENT_ID = "persona-view";
const SKILL = "view-skill";
fs.writeFileSync(
  path.join(home, ".agent-presets.defs.json"),
  JSON.stringify([{ id: AGENT_ID, entryId: AGENT_ID, name: "View Persona", description: "probe", order: 50, persona: "You are a probe." }]),
);

const db = await import("../db.js");
await db.initDb();
db.upsertInstalledPack({
  packId: PACK_ID,
  name: "View Pack",
  version: 1,
  manifest: {
    agents: [{ id: AGENT_ID, name: "View Persona", persona: "You are a probe.", resources: { skills: [SKILL] } }],
  },
  report: { agents: [{ id: AGENT_ID, status: "installed" }], skills: [{ name: SKILL, status: "installed" }] },
});
db.addCustomSkill({ name: SKILL, description: "probe", content: "probe", originPackId: PACK_ID });

const catalog = await import("../catalog.js");
const dshProfile = await import("../dsh-profile.js");

test("an empty catalog view resolves nothing; the real view resolves the persona", async () => {
  assert.equal(await dshProfile.resolvePersona(AGENT_ID, { catalogView: { chatAgentEntries: [] } }), null);
  const real = await dshProfile.resolvePersona(AGENT_ID, { catalogView: catalog.mergedView() });
  assert.equal(real?.source, "pack");
  assert.equal(real?.packId, PACK_ID);
});

test("the view path produces the same dirs as the per-call path", async () => {
  const perCall = await dshProfile.personaSkillDirs(AGENT_ID);
  const viaView = await dshProfile.personaSkillDirs(AGENT_ID, { catalogView: catalog.mergedView() });
  assert.ok(perCall.length >= 1, "the pack persona composes a scoped root");
  assert.deepEqual(viaView, perCall);
});
