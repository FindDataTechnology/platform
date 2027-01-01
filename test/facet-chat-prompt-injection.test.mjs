// Regression: harnesses that ignore `_meta.systemPrompt.append` (e.g. doubao)
// get the coordinator/persona prompt prepended to prompt TEXT once, on the
// first turn of a NEW session. A resumed session already carries it in its
// history, so `--resume` / "继续" must NOT prepend it again.
//   node --test test/facet-chat-prompt-injection.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { promptForHarness } from "../facet/cli/facet.js";
import { buildSprintChatArgs } from "../facet/cli/sprint-commands.mjs";

const SYS = "# Facet 协调者（coordinator mode）\n只挂控制面工具。";

test("new doubao session gets the system prompt prepended once", () => {
  const out = promptForHarness("做任务", SYS, "doubao", { inject: true });
  assert.equal(out, `${SYS}\n\n---\n\n做任务`);
});

test("resumed doubao turn keeps the prompt verbatim (no duplicate coordinator text)", () => {
  const out = promptForHarness("继续", SYS, "doubao", { inject: false });
  assert.equal(out, "继续");
});

test("harness honoring _meta.systemPrompt.append never gets text prepended", () => {
  assert.equal(promptForHarness("继续", SYS, "claude", { inject: true }), "继续");
  assert.equal(promptForHarness("做任务", SYS, "acp", { inject: true }), "做任务");
});

test("no system prompt is a no-op", () => {
  assert.equal(promptForHarness("继续", null, "doubao", { inject: true }), "继续");
});

test("sprint packet turns run in explicit solo mode (never coordinator)", () => {
  const args = buildSprintChatArgs({ harness: "doubao", worktree: "/tmp/wt", prompt: "继续", resume: "sid-1" });
  const mi = args.indexOf("--mode");
  assert.ok(mi >= 0, "argv carries --mode");
  assert.equal(args[mi + 1], "solo");
  assert.equal(args[args.indexOf("--resume") + 1], "sid-1");
  assert.equal(args[args.indexOf("--work") + 1], "/tmp/wt");
  assert.equal(args[args.length - 2], "--prompt");
  assert.equal(args[args.length - 1], "继续");
});
