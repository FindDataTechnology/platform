// Optimistic prompt lane (openspec: copilot-wake-latency 1.1–1.3 / 2.2).
//
// The lived problem: a cold cell takes 12–50s to accept the first prompt, and
// the transcript only ever renders the server's `user` echo — so the message
// the user just sent did not exist on screen. This pins the lane that fixes it:
//   * submit renders a pending bubble at once, before any echo;
//   * the echo retires that bubble and creates exactly ONE turn;
//   * a failure keeps the bubble and marks it failed (never deletes it);
//   * a submit while disconnected queues, and flush hands the texts back;
//   * a queued entry past its TTL is marked failed, not dropped;
//   * the "waking" signal clears on the first runtime signal.
//
//   node --test scripts/test-chat-optimistic-prompt.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw err;
    }
  },
});

const { useChatStore, setChatErrorSink } = await import("../packages/core/src/store/chat-store.ts");
setChatErrorSink(() => {});

const state = () => useChatStore.getState();
const apply = (m) => state().apply(m);

function reset() {
  useChatStore.setState({
    status: "connected",
    sessions: [],
    currentSessionId: null,
    turns: [],
    pendingSession: null,
    pendingNewSession: false,
    optimisticSessions: false,
    sessionSwitchBackup: null,
    sessionCache: new Map(),
    sessionWindowMeta: new Map(),
    transcriptTotal: 0,
    transcriptHasMore: false,
    transcriptOldestSeq: null,
    isStreaming: false,
    todos: [],
    todoCounts: { pending: 0, inProgress: 0, completed: 0 },
    suppressed: false,
    promptInFlight: false,
    pendingPrompts: [],
    awaitingRuntimeSince: null,
  });
}

test("submit renders at once; the echo retires it and creates exactly one turn", () => {
  reset();
  state().submitPrompt("你好", true);
  assert.equal(state().pendingPrompts.length, 1, "pending bubble before any echo");
  assert.equal(state().pendingPrompts[0].state, "sent");
  assert.equal(state().turns.length, 0, "the transcript waits for the echo");
  assert.ok(state().awaitingRuntimeSince !== null, "the wake timer is armed");

  apply({ type: "user", text: "你好" });
  assert.equal(state().pendingPrompts.length, 0, "the echo retires the pending bubble");
  assert.equal(state().turns.filter((t) => t.role === "user").length, 1, "exactly one user turn");
  assert.equal(state().awaitingRuntimeSince, null, "the echo is a runtime signal");
});

test("a failure keeps the bubble and marks it failed", () => {
  reset();
  state().submitPrompt("巡检一下", true);
  apply({ type: "error", message: "quota exceeded — 额度用尽" });
  assert.equal(state().pendingPrompts.length, 1, "the message is not deleted");
  assert.equal(state().pendingPrompts[0].state, "failed");
  assert.equal(state().awaitingRuntimeSince, null);
});

test("a second echo with no pending entry is server truth, not a duplicate bubble", () => {
  reset();
  state().submitPrompt("再试", true);
  apply({ type: "user", text: "再试" });
  apply({ type: "user", text: "再试" });
  assert.equal(state().pendingPrompts.length, 0);
  // The optimistic lane never adds anything of its own here; both turns come
  // from the server's own echoes.
  assert.equal(state().turns.filter((t) => t.role === "user").length, 2);
});

test("a submit while disconnected queues; flush hands the text back", () => {
  reset();
  state().submitPrompt("先排队", false);
  assert.equal(state().pendingPrompts[0].state, "queued");
  const texts = state().flushQueuedPrompts();
  assert.deepEqual(texts, ["先排队"], "the page gets the texts to send");
  assert.equal(state().pendingPrompts[0].state, "sent");
  assert.deepEqual(state().flushQueuedPrompts(), [], "flush is idempotent");
});

test("a queued entry past its TTL is marked failed, not dropped", () => {
  reset();
  state().submitPrompt("过期了", false);
  const at = state().pendingPrompts[0].at;
  state().expireQueuedPrompts(at + 11 * 60_000, 10 * 60_000);
  assert.equal(state().pendingPrompts.length, 1);
  assert.equal(state().pendingPrompts[0].state, "failed");
});

test("the first streamed signal folds the waking strip into the turn", () => {
  reset();
  state().submitPrompt("说话", true);
  assert.ok(state().awaitingRuntimeSince !== null);
  apply({ type: "agent_start" });
  assert.equal(state().awaitingRuntimeSince, null);
});

// The welcome branch renders instead of <Chat> while the chat is empty — the
// exact state a first (coldest) message is sent from. The lane must be there
// too, or the bubble is invisible precisely when the wait is longest.
import fs from "node:fs";
import path from "node:path";
test("ChatPage renders the optimistic lane in the welcome branch", () => {
  const page = fs.readFileSync(path.resolve(import.meta.dirname, "..", "web/src/pages/ChatPage.tsx"), "utf8");
  const welcome = page.slice(page.indexOf("<ChatWelcome"), page.indexOf("<Composer", page.indexOf("<ChatWelcome")));
  assert.match(welcome, /<PendingLane/, "pending lane sits under the welcome");
  assert.match(welcome, /<WakeStrip/, "wake strip sits under the welcome");
});

test("ChatPage imports the lane identifiers it renders (a silent replace once left them unimported)", () => {
  const page = fs.readFileSync(path.resolve(import.meta.dirname, "..", "web/src/pages/ChatPage.tsx"), "utf8");
  const importLine = page.split("\n").find((l) => /from "(\.\.\/|@\/)components\/chat-kit(\/index)?"/.test(l)) || "";
  for (const name of ["PendingLane", "WakeStrip"]) {
    assert.ok(importLine.includes(name), `${name} is imported from the barrel`);
  }
  const barrel = fs.readFileSync(path.resolve(import.meta.dirname, "..", "web/src/components/chat-kit/index.ts"), "utf8");
  assert.match(barrel, /export \{ Chat, PendingLane, WakeStrip \} from "\.\/Chat"/);
});

test("a still-initializing error requeues instead of failing the prompt", () => {
  reset();
  state().submitPrompt("冷启动那句话", true);
  apply({ type: "error", message: "Agent is still initializing" });
  assert.equal(state().pendingPrompts.length, 1, "the message stays");
  assert.equal(state().pendingPrompts[0].state, "queued", "it goes back to the queue for retry");
});

test("a real error still fails the prompt", () => {
  reset();
  state().submitPrompt("真失败", true);
  apply({ type: "error", message: "quota exceeded" });
  assert.equal(state().pendingPrompts[0].state, "failed");
});

test("an unrecognized error requeues rather than declaring the prompt undeliverable", () => {
  reset();
  state().submitPrompt("未知错误", true);
  apply({ type: "error", message: "something odd from the cell" });
  assert.equal(state().pendingPrompts[0].state, "queued", "retry bounded by the TTL, not a false 未送达");
});

test("cold-start sequence settles exactly once: queue → flush → initializing → requeue → flush → echo", () => {
  reset();
  state().submitPrompt("冷启动", false); // socket up but runtime not ready
  state().flushQueuedPrompts();
  apply({ type: "error", message: "Agent is still initializing" });
  assert.equal(state().pendingPrompts[0].state, "queued", "requeued, not failed");
  assert.deepEqual(state().flushQueuedPrompts(), ["冷启动"], "retry sends the same text");
  apply({ type: "user", text: "冷启动" });
  assert.equal(state().pendingPrompts.length, 0, "the echo retires it");
  assert.equal(state().turns.filter((t) => t.role === "user").length, 1, "one turn, no duplicate");
});
