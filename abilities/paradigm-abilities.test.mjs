import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateAbilityManifest } from "../packages/facet-kernel/src/ability.js";
import { validateAbilityComposition } from "../lib/ability-composition.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

const CASES = {
  "fleet-forging": {
    servers: {
      "fleet-architect": ["fleet_list", "fleet_spec_read", "fleet_turns_read", "fleet_draft"],
      actions: ["propose_action"],
    },
    skills: ["harness-constructor", "skill-authoring-discipline", "assembler-discipline", "blueprint-brainstorm"],
  },
  "warehouse-count": {
    servers: {
      "fd-info": ["stream_health", "list_since", "search_info", "get_item"],
    },
    skills: [],
  },
};

for (const [id, expected] of Object.entries(CASES)) {
  test(`${id}@1.0.0 passes kernel and composition validation`, () => {
    const file = path.join(here, id, "ability.json");
    assert.ok(fs.existsSync(file), `missing ${file}`);
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(manifest.id, id);
    assert.equal(manifest.version, "1.0.0");
    const kernel = validateAbilityManifest(manifest);
    assert.equal(kernel.ok, true, JSON.stringify(kernel.errors));
    const composition = validateAbilityComposition(manifest, { root });
    assert.equal(composition.ok, true, JSON.stringify(composition.errors));

    const servers = Object.fromEntries((manifest.mcpServers || []).map((s) => [s.registryName, s.allowTools || []]));
    assert.deepEqual(servers, expected.servers);
    if (expected.skills.length) {
      assert.deepEqual((manifest.skills || []).map((s) => s.name).sort(), [...expected.skills].sort());
      for (const skill of manifest.skills || []) {
        assert.ok(typeof skill.content === "string" && skill.content.trim().length > 0, `${id}/${skill.name} content`);
      }
    }
  });
}
