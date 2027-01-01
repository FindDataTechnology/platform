// Fork / replay decisions — openspec: conversation-editor-replay 3.1 / 3.2.
//
//   node --test packages/chat-kit/test/fork-replay.test.mjs
//
// These are the DECISIONS the two components render: when the fork entry
// reveals, when it is enabled, when the version switch exists and which reply
// it points at. Proving them here (plain values, no React) is what lets the
// same rules serve a second shell — and it is the only proof this 8GB checkout
// can run without installing React.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  forkEntryState,
  forkLineage,
  forkRequestBody,
  isReplacementTurn,
  versionChoices,
  versionState,
} from "../src/fork-replay.ts";

// ── 3.1 the fork entry ──────────────────────────────────────────────────────

test("3.1 entry reveals on hover, and stays revealed while a child holds focus", () => {
  assert.deepEqual(forkEntryState({ turnId: "t1", hasHandler: true }), { revealed: false, enabled: true });
  assert.equal(forkEntryState({ turnId: "t1", hasHandler: true, hovered: true }).revealed, true);
  // Keyboard path: focus anywhere inside the turn reveals the same control.
  assert.equal(forkEntryState({ turnId: "t1", hasHandler: true, focused: true }).revealed, true);
  // Reveal is independent of enablement: a disabled turn still shows why.
  assert.equal(forkEntryState({ turnId: "t1", hasHandler: true, hovered: true, disabled: true }).revealed, true);
});

test("3.1 no handler and no turn id mean no working entry (never a dead control)", () => {
  assert.equal(forkEntryState({ turnId: "t1", hasHandler: false, hovered: true }).enabled, false);
  assert.equal(forkEntryState({ turnId: "   ", hasHandler: true, hovered: true }).enabled, false);
  assert.equal(forkEntryState({ turnId: null, hasHandler: true, hovered: true }).enabled, false);
  // A host that is mid-turn disables it; the entry must not fire.
  assert.equal(forkEntryState({ turnId: "t1", hasHandler: true, hovered: true, disabled: true }).enabled, false);
});

test("3.1 the request body carries only the turn; an empty turn refuses to post", () => {
  assert.deepEqual(forkRequestBody(" turn-3 "), { fromTurnId: "turn-3" });
  assert.throws(() => forkRequestBody(""), TypeError);
  assert.throws(() => forkRequestBody(undefined), TypeError);
});

test("3.1 lineage is agent-fork-lineage's two fields and refuses half a fork", () => {
  assert.deepEqual(forkLineage("s1", "t3"), { forkedFrom: { sessionId: "s1", turnId: "t3" } });
  assert.throws(() => forkLineage("", "t3"), TypeError);
  assert.throws(() => forkLineage("s1", "  "), TypeError);
  // No `official` bit rides along: forking never confers it.
  assert.deepEqual(Object.keys(forkLineage("s1", "t3").forkedFrom).sort(), ["sessionId", "turnId"]);
});

// ── 3.2 version switch ─────────────────────────────────────────────────────

test("3.2 the switch appears only after the re-run produced a second reply", () => {
  // Fork issued, re-run still streaming: one reply exists, so no switch.
  assert.deepEqual(versionState({ originalTurnId: "a1", replacementTurnId: null }, "replacement"), {
    visible: false,
    active: "replacement",
    turnId: null,
  });
  // Both replies: switch exists, pointing at the requested version.
  assert.deepEqual(versionState({ originalTurnId: "a1", replacementTurnId: "a2" }, "replacement"), {
    visible: true,
    active: "replacement",
    turnId: "a2",
  });
  assert.deepEqual(versionState({ originalTurnId: "a1", replacementTurnId: "a2" }, "original"), {
    visible: true,
    active: "original",
    turnId: "a1",
  });
});

test("3.2 a requested version that is missing clamps instead of rendering nothing", () => {
  // Host asks for the original before the fork captured one: show the reply
  // that exists rather than an empty bubble.
  const state = versionState({ originalTurnId: null, replacementTurnId: "a2" }, "original");
  assert.equal(state.visible, false);
  assert.equal(state.turnId, null);
});

test("3.2 choices list the original first and skip absent sides", () => {
  assert.deepEqual(versionChoices({ originalTurnId: "a1", replacementTurnId: "a2" }), [
    { value: "original", turnId: "a1" },
    { value: "replacement", turnId: "a2" },
  ]);
  assert.deepEqual(versionChoices({ originalTurnId: "a1" }), [{ value: "original", turnId: "a1" }]);
  assert.deepEqual(versionChoices({}), []);
});

test("3.2 the switch belongs to the replacement reply, not to the prefix", () => {
  const pair = { originalTurnId: "a1", replacementTurnId: "a2" };
  assert.equal(isReplacementTurn(pair, "a2"), true);
  assert.equal(isReplacementTurn(pair, "a1"), false);
  assert.equal(isReplacementTurn(pair, null), false);
  assert.equal(isReplacementTurn({ originalTurnId: "a1" }, "a1"), false);
});

// ── the components are shells, not stores ──────────────────────────────────

test("3.1/3.2 the components import no router, no store, no host module", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const path = await import("node:path");
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const file of ["ForkableTurn.tsx", "VersionToggle.tsx", "fork-replay.ts"]) {
    const body = readFileSync(path.join(here, "..", "src", file), "utf8");
    assert.doesNotMatch(body, /react-router|useNavigate|useChatStore|@platform\/core|zustand/, `${file} must stay host-free`);
  }
});
