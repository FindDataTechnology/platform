// ── tiering boundary pin (2026-12-13) ───────────────────────────────────────
//
// tierHarnessForCard returns an OBJECT {harness, via}; facetChatArgs expects the
// STRING harness name. A collector merge dropped the `.harness` at both call
// sites and every turn died `facet: 未起会话 ... --harness [object Object]`
// (4 cards failed before anyone read the error closely). This test pins the
// boundary: tiering's result must feed facetChatArgs as a string.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tierHarnessForCard } from "./lib/harness-tiering.mjs";
import { facetChatArgs } from "./tide.mjs";

test("tiering result feeds facetChatArgs as a string (never [object Object])", () => {
  const t = tierHarnessForCard({ acceptance: [], files: [], declared: null });
  assert.equal(typeof t.harness, "string");
  const { args } = facetChatArgs({ prompt: "p", work: "/tmp/w", harness: t.harness, json: true });
  const i = args.indexOf("--harness");
  assert.ok(i >= 0, "argv must carry --harness");
  assert.equal(args[i + 1], t.harness);
  assert.ok(!String(args.join(" ")).includes("[object Object]"));
});

test("a declared card harness wins and still travels as a string (别名归一 claude-acp)", () => {
  const t = tierHarnessForCard({ acceptance: [], files: [], declared: "claude" });
  assert.deepEqual(t, { harness: "claude-acp", via: "declared" });
});
