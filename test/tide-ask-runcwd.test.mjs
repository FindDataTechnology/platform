// tide-chat-session-continuity 2.1–2.2 — runCwd rides the task card (persisted
// with the ledger record) and `tide ask` resolves its landing directory from
// the task, never from the tide repo.
//   node --test test/tide-ask-runcwd.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { buildTideTaskCard, readTideTaskCard, runCwdOf, RUN_CWD_FIELD } from "../server/tide-task-card.js";
import { facetChatArgs, resolveAskWork } from "../scripts/tide.mjs";

const BASE_SHA = "1".repeat(40);

function cardFor({ runCwd = null, taskId = "bl-demo" } = {}) {
  return buildTideTaskCard({
    taskId,
    prompt: "implement the change",
    waveId: "w1",
    changeId: "demo-change",
    repo: "/repo/root",
    baseSha: BASE_SHA,
    branch: "tide/demo",
    fileWhitelist: ["server/demo.js"],
    acceptance: [{ id: "ticks", kind: "file-contains", target: "openspec/changes/demo/tasks.md", expect: "- [x]" }],
    deadlineSeconds: 1800,
    runCwd,
  });
}

test("runCwd is recorded on the card and read back (ledger task shape too)", () => {
  const work = path.join("/tmp", "worker-trees", "demo");
  const card = cardFor({ runCwd: work });
  assert.equal(card.source.tide[RUN_CWD_FIELD], path.resolve(work));
  assert.equal(runCwdOf(card), path.resolve(work));

  const reread = readTideTaskCard(card);
  assert.equal(reread[RUN_CWD_FIELD], path.resolve(work));

  // A ledger task projects the card as `task.card` (rowToTask), which is the
  // shape `tide ask`/`tide show` actually hold.
  const ledgerTask = { taskId: "bl-demo", status: "done", card };
  assert.equal(runCwdOf(ledgerTask), path.resolve(work));
});

test("a pre-change card simply has no runCwd — not an empty string, not a default", () => {
  const card = cardFor();
  assert.equal(card.source.tide[RUN_CWD_FIELD], undefined);
  assert.equal(runCwdOf(card), null);
  assert.equal(runCwdOf({ taskId: "bl-old", card }), null);
  assert.equal(runCwdOf(null), null);
  assert.doesNotMatch(JSON.stringify(card.source.tide), /runCwd/);
});

test("the card still carries no session / agent address", () => {
  const card = cardFor({ runCwd: "/tmp/worker-trees/demo" });
  const wire = JSON.stringify(card);
  assert.doesNotMatch(wire, /sessionId|facetSessionId|agentId/);
});

test("ask lands in the task's runCwd without --cwd", () => {
  const work = path.join("/tmp", "worker-trees", "demo");
  const task = { taskId: "bl-demo", card: cardFor({ runCwd: work }) };
  const resolved = resolveAskWork({ task });
  assert.equal(resolved.error, null);
  assert.equal(resolved.source, "task");
  assert.equal(resolved.work, path.resolve(work));
});

test("an old task with no runCwd is refused, not silently sent to the repo", () => {
  const task = { taskId: "bl-old", card: cardFor() };
  const resolved = resolveAskWork({ task });
  assert.equal(resolved.work, null);
  assert.equal(resolved.error, "TASK_RUN_CWD_MISSING");
  assert.match(resolved.message, /--cwd/);
  assert.match(resolved.message, /runCwd/);
  // A bare task with no card at all fails the same way.
  assert.equal(resolveAskWork({ task: { taskId: "bl-old" } }).error, "TASK_RUN_CWD_MISSING");
});

test("an explicit --cwd wins over the recorded runCwd", () => {
  const task = { taskId: "bl-demo", card: cardFor({ runCwd: "/tmp/worker-trees/demo" }) };
  const resolved = resolveAskWork({ task, explicitCwd: "/tmp/other-tree" });
  assert.equal(resolved.error, null);
  assert.equal(resolved.source, "flag");
  assert.equal(resolved.work, path.resolve("/tmp/other-tree"));
});

test("tide → facet keeps one argv shape: --work the runCwd, --resume the worker session", () => {
  const { args } = facetChatArgs({
    prompt: "why blocked?",
    work: "/tmp/worker-trees/demo",
    harness: "acp",
    resume: "facet-acp-abc",
    json: false,
  });
  assert.deepEqual(args.slice(0, 2), ["chat", "--harness"]);
  assert.equal(args[args.indexOf("--work") + 1], "/tmp/worker-trees/demo");
  assert.equal(args[args.indexOf("--resume") + 1], "facet-acp-abc");
  assert.equal(args[args.indexOf("--prompt") + 1], "why blocked?");
});
