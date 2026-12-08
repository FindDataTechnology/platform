import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { composeDraftPrompt, condenseDraft } from "../web/src/lib/studio-draft-thread.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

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

// Anti-regression: d202c3daa (a "tsc fix" commit) silently reverted the whole
// multi-turn drafting feature — composeDraftPrompt lost every caller and
// AiDraftOverlay kept a bare `history.length` with no `history` prop (won't
// compile). Pin the wiring so a future mechanical revert of these files fails
// loudly instead of shipping half-removed.
test("AgentStudioPage wires multi-turn drafting (composeDraftPrompt alive via helper)", () => {
  const page = read("web/src/pages/AgentStudioPage.tsx");
  // 1.3: the page builds the turn body through the pure helper (draftThreadBody),
  // which is where composeDraftPrompt's live caller now lives. Pin BOTH so a
  // mechanical revert of either half still fails loudly.
  assert.match(page, /draftThreadBody\(/, "the page must build the turn body via the pure helper");
  const helper = read("web/src/lib/studio-draft-thread.ts");
  assert.match(helper, /composeDraftPrompt\(/, "composeDraftPrompt must have a live caller (in the helper)");
  assert.match(helper, /prompt:\s*composeDraftPrompt\(/, "the helper composes the prompt, not just imports it");
});

test("AiDraftOverlay declares the history prop it renders", () => {
  const overlay = read("web/src/components/studio/AiDraftOverlay.tsx");
  assert.match(overlay, /history\?\s*:\s*DraftHistoryTurn\[\]/, "history prop must be declared");
  if (/history\.length/.test(overlay)) {
    assert.match(overlay, /history\s*=/, "a draft that reads history.length must default it (history = [])");
  }
});
