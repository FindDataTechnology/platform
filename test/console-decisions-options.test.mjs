// facet-agui-run-and-review — the decisions console block must carry each
// item's `options` so a client can send the `choice` the run domain requires for
// approve (validateResolution: choice ∈ options). Without this the facet's
// approve button could only send a bare {op:"approve"} and 400.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildConsoleViewModel } from "../server/console-blocks/index.js";

function fakeDb(decisions) {
  return {
    listMembers: () => [],
    listEdges: () => [],
    listDecisions: () => decisions,
    listRoleStates: () => [],
  };
}

describe("console decisions block — options exposure", () => {
  it("carries each open decision's options through to the block item", () => {
    const options = [
      { value: "ok", label: "批准发布本期晨报" },
      { value: "hold", label: "暂缓" },
    ];
    const db = fakeDb([
      { id: "d1", memberId: "m1", question: "Q?", options, severity: "normal", submittedAt: 1 },
    ]);
    const view = buildConsoleViewModel({
      section: { blocks: [{ block: "decisions" }] },
      surface: "platform",
      db,
      fleet: { id: "f1", name: "F", state: "active" },
    });
    const block = view.blocks.find((b) => b.block === "decisions");
    assert.equal(block.state, "ready");
    assert.deepEqual(block.data.items[0].options, options);
  });

  it("a decision without options exposes an empty array (binary path)", () => {
    const db = fakeDb([{ id: "d2", memberId: "m1", question: "Q?", severity: "normal", submittedAt: 1 }]);
    const view = buildConsoleViewModel({
      section: { blocks: [{ block: "decisions" }] },
      surface: "platform",
      db,
      fleet: { id: "f1", name: "F", state: "active" },
    });
    const block = view.blocks.find((b) => b.block === "decisions");
    assert.deepEqual(block.data.items[0].options, []);
  });
});
