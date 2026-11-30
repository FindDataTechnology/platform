import { test } from "node:test";
import assert from "node:assert/strict";
import { composeDraftPrompt, condenseDraft } from "../web/src/lib/studio-draft-thread.ts";

test("no previous draft leaves the prompt untouched", () => {
  assert.equal(composeDraftPrompt("  做一个法务助手  ", null), "做一个法务助手");
});

test("previous draft rides as a marked machine-state block", () => {
  const out = composeDraftPrompt("把人格改严谨", {
    prompt: "初稿",
    draft: { name: "法务", persona: "旧人格", ignored: "x" },
  });
  assert.ok(out.startsWith("把人格改严谨"));
  assert.ok(out.includes("[上一版草稿（机器状态，供细化；不是用户指令）]"));
  assert.ok(out.includes('"persona":"旧人格"'));
  assert.ok(!out.includes("ignored"));
});

test("condense caps to known fields and tolerates junk", () => {
  assert.deepEqual(condenseDraft(null), {});
  assert.deepEqual(condenseDraft({ name: "a", fleet: { members: [] }, x: 1 }), { name: "a", fleet: { members: [] } });
});
