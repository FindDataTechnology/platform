// Round-trip rules for pillar declarations in the pack draft editor.
// Run: node --test scripts/test-pack-draft-pillar-roundtrip.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  withPillarEntries,
  setAgentToolLeaves,
  toggleAgentTool,
} from "../web/src/lib/packDraftPillars.ts";

const consoleDecl = { blocks: [{ block: "kpi" }], headline: "kpi.hit_rate" };
const memoryDecl = { store: { home: "fleet" }, read: { scope: "own+shared" } };

test("declarations survive a save", () => {
  const saved = withPillarEntries({ skills: [], agents: [] }, { memory: memoryDecl, console: consoleDecl });
  assert.deepEqual(saved.memory, memoryDecl);
  assert.deepEqual(saved.console, consoleDecl);
});

test("editor value wins over the previous declaration", () => {
  const saved = withPillarEntries({ console: consoleDecl }, { memory: memoryDecl, console: { blocks: [{ block: "team" }] } });
  assert.deepEqual(saved.console, { blocks: [{ block: "team" }] });
});

test("absent stays absent — no empty keys", () => {
  const saved = withPillarEntries({ skills: [] }, { memory: {}, console: undefined, fleet: {} });
  assert.deepEqual(saved, { skills: [] });
  assert.equal("memory" in saved, false);
  assert.equal("console" in saved, false);
  assert.equal("fleet" in saved, false);
});

test("a fleet declaration round-trips untouched", () => {
  const fleet = { members: [{ ref: "w-1" }] };
  const saved = withPillarEntries({}, { memory: undefined, console: undefined, fleet });
  assert.deepEqual(saved.fleet, fleet);
});

test("per-role tool leaves: inherit, narrow, explicit none", () => {
  // absent = inherit the pack-level face
  assert.equal(setAgentToolLeaves(undefined, "srv", undefined), undefined);
  // narrowing writes only that server, keeping the other dimensions
  const narrowed = setAgentToolLeaves({ skills: ["a"] }, "srv", ["t1", "t2"]);
  assert.deepEqual(narrowed, { skills: ["a"], mcpTools: { srv: ["t1", "t2"] } });
  // explicit empty = no tools from that server
  assert.deepEqual(setAgentToolLeaves({ mcpTools: { srv: ["t1"] } }, "srv", []), { mcpTools: { srv: [] } });
  // removing the last server removes the dimension entirely (= inherit)
  assert.equal(setAgentToolLeaves({ mcpTools: { srv: ["t1"] } }, "srv", undefined), undefined);
});

test("toggleAgentTool starts from the fallback and toggles both ways", () => {
  const on = toggleAgentTool(undefined, "srv", "t2", ["t1"]);
  assert.deepEqual(on?.mcpTools, { srv: ["t1", "t2"] });
  const off = toggleAgentTool(on, "srv", "t1", ["t1"]);
  assert.deepEqual(off?.mcpTools, { srv: ["t2"] });
});
