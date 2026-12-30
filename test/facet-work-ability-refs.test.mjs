// Work kernel × abilityRefs: a run card may bind abilities; declare must carry
// the refs into the stored card (so the work-session spawn runtime can resolve
// them and record the execution snapshot) and reject malformed refs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine, validateRunCard } from "../packages/facet-kernel/src/work.js";

const T0 = Date.parse("2026-12-29T00:00:00.000Z");

function card(extra = {}) {
  return {
    schema: "run-card/1",
    id: "ability-card",
    input: { prompt: "do the thing" },
    requires: { kinds: ["harness"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    ...extra,
  };
}

test("declare carries abilityRefs verbatim on the task card", () => {
  const engine = createWorkEngine({ store: createWorkStore({ backend: "memory" }), holder: "A" });
  const refs = [{ id: "commercial-analysis-research", range: "1.0.0" }];
  const task = engine.declare(card({ abilityRefs: refs }), { now: T0 });
  assert.deepEqual(task.card.abilityRefs, refs);
});

test("validateRunCard rejects malformed abilityRefs fail-closed", () => {
  assert.throws(
    () => validateRunCard(card({ abilityRefs: "not-an-array" })),
    (err) => err.code === "INVALID_CARD" && /abilityRefs/.test(err.message),
  );
  assert.throws(
    () => validateRunCard(card({ abilityRefs: [{ id: "Bad Id!" }] })),
    (err) => err.code === "INVALID_CARD" && /abilityRefs/.test(err.message),
  );
});

test("cards without abilityRefs keep the stored shape unchanged", () => {
  const stored = validateRunCard(card());
  assert.equal(Object.hasOwn(stored, "abilityRefs"), false);
});