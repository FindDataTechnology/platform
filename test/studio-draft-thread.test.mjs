// studio-draft-thread — client draft state (task 1.3). The drafting bridge is
// stateless, so each turn's body must carry the previous turn's produced draft
// inside the prompt. Two-turn assertion on the request bodies, pure node, no DOM.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { draftThreadBody, withDraftTurn } from "../web/src/lib/studio-draft-thread.ts";

describe("client draft state across turns", () => {
  it("turn 2 request body carries turn 1's produced draft", () => {
    const draft1 = { name: "scout", persona: "You are a scout.", skills: [] };
    const kind = "agent-doc";
    let state = { turns: [] };

    const body1 = draftThreadBody(state, "Draft a scout agent", kind);
    assert.equal(body1.kind, kind);
    assert.equal(body1.prompt, "Draft a scout agent");
    assert.ok(!body1.prompt.includes("上一版草稿"), "turn 1 has no previous draft to carry");

    // The bridge returns a draft; the client folds it into state.
    state = withDraftTurn(state, "Draft a scout agent", draft1, 1);
    assert.equal(state.turns.length, 1);

    const body2 = draftThreadBody(state, "Make it concise", kind);
    assert.equal(body2.kind, kind);
    assert.ok(body2.prompt.includes("Make it concise"), "turn 2 keeps the new instruction");
    assert.ok(body2.prompt.includes('"name":"scout"'), "turn 2 carries turn 1's draft");
    assert.ok(body2.prompt.includes("You are a scout."), "turn 2 carries the produced persona");
    assert.ok(body2.prompt.includes("上一版草稿"), "carried draft is marked as machine state, not user words");
  });

  it("accumulates the latest draft and never mutates prior state", () => {
    const first = { turns: [] };
    const second = withDraftTurn(first, "one", { name: "a" }, 1);
    const third = withDraftTurn(second, "two", { name: "b" }, 2);

    assert.equal(first.turns.length, 0, "input state is untouched");
    assert.equal(second.turns.length, 1, "intermediate state is untouched");
    const body3 = draftThreadBody(third, "three", "blueprint");
    assert.ok(body3.prompt.includes('"name":"b"'), "latest draft wins");
    assert.ok(!body3.prompt.includes('"name":"a"'), "only the current draft is carried");
  });
});
