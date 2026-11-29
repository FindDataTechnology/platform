// Copilot cards for the two complex surfaces (openspec: copilot-per-surface):
// each has its own card with real read tools, and the invariant stays
// "propose only" (the fleet surface's single apply tool is the documented
// narrow exemption owned by agent-fleet-architect).

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw err;
    }
  },
});

const { COPILOT_SURFACES, resolveCopilotCard, surfaceMountsDock } = await import(
  "../packages/core/src/lib/copilot-card.ts"
);

test("fleets and zhiyu are copilot surfaces that may mount the dock", () => {
  assert.ok(COPILOT_SURFACES.includes("fleets"));
  assert.ok(COPILOT_SURFACES.includes("zhiyu"));
  assert.equal(surfaceMountsDock("fleets"), true);
  assert.equal(surfaceMountsDock("zhiyu"), true);
  assert.equal(surfaceMountsDock("chat"), false, "chat is the conversation itself");
});

test("fleet card reads the fleet and keeps proposeOnly", () => {
  const card = resolveCopilotCard("fleets");
  assert.deepEqual(card.tools.readTools, ["fleet_list", "fleet_spec_read", "fleet_turns_read"]);
  assert.equal(card.tools.proposeOnly, true, "the invariant is not configurable");
  assert.deepEqual(card.context, ["surface", "page", "fleetId", "selection"]);
});

test("zhiyu card reads rooms but proposes every write", () => {
  const card = resolveCopilotCard("zhiyu");
  assert.deepEqual(card.tools.readTools, ["zhiyu_rooms_read", "zhiyu_room_read", "zhiyu_notices_read"]);
  assert.equal(card.tools.proposeOnly, true);
  assert.ok(!card.tools.readTools.some((tool) => tool.includes("propose")), "proposal tools are not reads");
  assert.deepEqual(card.context, ["surface", "page", "roomId"]);
});

test("axes resolve independently per surface", () => {
  const zhiyu = resolveCopilotCard("zhiyu", { deployment: { zhiyu: { shell: { defaultOpen: true } } } });
  assert.equal(zhiyu.shell.defaultOpen, true);
  assert.deepEqual(zhiyu.tools.readTools, resolveCopilotCard("zhiyu").tools.readTools, "shell edits leave tools alone");
});
