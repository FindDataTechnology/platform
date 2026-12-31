// Regression tests for multi-role conversation turns (conversation-multi-agent-ux D6):
// role_turn_start appends an assistant turn with speaker/roleTurnId;
// deltas/done/error with roleTurnId route to the correct role card without crosstalk;
// done stores usageDetail; legacy path (no roleTurnId) remains unchanged;
// cancel_role_turn emits to server and finalizes only that card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const installRoot = path.dirname(realpathSync(path.join(root, "node_modules")));
const esbuildBin = [
  path.join(installRoot, "web/node_modules/.bin/esbuild"),
  path.join(installRoot, "node_modules/.bin/esbuild"),
].find(existsSync);
const dir = mkdtempSync(path.join(tmpdir(), "chat-store-role-turns-"));
const entry = path.join(dir, "entry.ts");
const out = path.join(dir, "store.mjs");

writeFileSync(
  entry,
  `export { useChatStore, setChatErrorSink, setChatSendSink } from ${JSON.stringify(path.join(root, "packages/core/src/store/chat-store.ts"))};\n`,
);
execFileSync(esbuildBin, [entry, "--bundle", "--platform=node", "--format=esm", "--log-level=error", `--outfile=${out}`], {
  cwd: root,
  stdio: "pipe",
});

const { useChatStore, setChatSendSink } = await import(pathToFileURL(out).href);

function freshStore() {
  const store = useChatStore;
  store.setState({
    status: "connected",
    currentSessionId: "s1",
    pendingSession: null,
    pendingNewSession: false,
    turns: [],
    isStreaming: false,
    suppressed: false,
    queuedTurn: null,
    sessionCache: new Map(),
    sessionWindowMeta: new Map(),
    transcriptTotal: 0,
    transcriptHasMore: false,
    transcriptOldestSeq: null,
    todos: [],
    todoCounts: { pending: 0, inProgress: 0, completed: 0 },
    pendingQuestion: null,
    pendingInputRequests: {},
    settledInputRequests: {},
    websearchEnabled: false,
    composerDraft: null,
    awaitingRuntimeSince: null,
    demoExhausted: null,
    demoBudgetLeft: null,
    boundCluster: null,
    clusterTerminatedNotice: null,
    pendingConfig: null,
    configErrorSeq: 0,
    liveControl: { modelSet: false, cancel: false, toolGate: false },
    promptInFlight: false,
    currentModel: null,
    currentEffort: null,
    agents: [],
    currentAgent: null,
    catalogVersion: 0,
    skills: [],
    presets: [],
    currentPreset: null,
    permissionOptions: [],
    currentPermission: null,
    pluginBundles: [],
    pluginsAvailable: false,
    userBindings: null,
    runtimeBinding: null,
    runtimePending: null,
    currentWorkspace: null,
    workspaceRecents: [],
    sessionSwitchBackup: null,
    optimisticSessions: false,
  });
  return store;
}

test("role_turn_start appends assistant turn with roleTurnId and speaker", () => {
  const store = freshStore();
  const speaker = { kind: "preset", id: "p1", name: "Coder", model: "gpt-4", harness: "dsh" };
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "t1:preset:p1",
    speaker,
    sessionId: "s1",
  });
  const turns = store.getState().turns;
  assert.equal(turns.length, 1);
  const turn = turns[0];
  assert.equal(turn.role, "assistant");
  assert.equal(turn.roleTurnId, "t1:preset:p1");
  assert.equal(turn.speaker, speaker);
  assert.equal(turn.streaming, true);
  assert.deepEqual(turn.blocks, []);
  assert.equal(store.getState().isStreaming, true);
});

test("agent_start with roleTurnId routes to existing role turn", () => {
  const store = freshStore();
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "t1:preset:p1",
    speaker: { kind: "preset", id: "p1", name: "Coder" },
    sessionId: "s1",
  });
  store.getState().apply({
    type: "agent_start",
    roleTurnId: "t1:preset:p1",
    sessionId: "s1",
  });
  const turns = store.getState().turns;
  assert.equal(turns.length, 1); // no new turn created
  assert.equal(turns[0].roleTurnId, "t1:preset:p1");
});

test("text delta with roleTurnId routes to correct role turn", () => {
  const store = freshStore();
  // Create two role turns
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-a",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-b",
    speaker: { kind: "preset", id: "p2", name: "B" },
    sessionId: "s1",
  });
  // Send text to turn-a
  store.getState().apply({
    type: "text",
    delta: "Hello from A",
    roleTurnId: "turn-a",
    sessionId: "s1",
  });
  // Send text to turn-b
  store.getState().apply({
    type: "text",
    delta: "Hello from B",
    roleTurnId: "turn-b",
    sessionId: "s1",
  });
  // Flush pending deltas
  store.getState().apply({ type: "done", roleTurnId: "turn-a", sessionId: "s1" });
  store.getState().apply({ type: "done", roleTurnId: "turn-b", sessionId: "s1" });

  const turns = store.getState().turns;
  assert.equal(turns.length, 2);
  const turnA = turns.find((t) => t.roleTurnId === "turn-a");
  const turnB = turns.find((t) => t.roleTurnId === "turn-b");
  assert.ok(turnA);
  assert.ok(turnB);
  // Check text blocks
  const textBlocksA = turnA.blocks.filter((b) => b.kind === "text");
  const textBlocksB = turnB.blocks.filter((b) => b.kind === "text");
  assert.equal(textBlocksA.length, 1);
  assert.equal(textBlocksB.length, 1);
  assert.equal(textBlocksA[0].text, "Hello from A");
  assert.equal(textBlocksB[0].text, "Hello from B");
});

test("thinking delta with roleTurnId routes to correct role turn", () => {
  const store = freshStore();
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-a",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-b",
    speaker: { kind: "preset", id: "p2", name: "B" },
    sessionId: "s1",
  });
  store.getState().apply({
    type: "thinking",
    delta: "thinking A",
    roleTurnId: "turn-a",
    sessionId: "s1",
  });
  store.getState().apply({
    type: "thinking",
    delta: "thinking B",
    roleTurnId: "turn-b",
    sessionId: "s1",
  });
  store.getState().apply({ type: "done", roleTurnId: "turn-a", sessionId: "s1" });
  store.getState().apply({ type: "done", roleTurnId: "turn-b", sessionId: "s1" });

  const turns = store.getState().turns;
  const turnA = turns.find((t) => t.roleTurnId === "turn-a");
  const turnB = turns.find((t) => t.roleTurnId === "turn-b");
  const thinkingA = turnA.blocks.filter((b) => b.kind === "thinking");
  const thinkingB = turnB.blocks.filter((b) => b.kind === "thinking");
  assert.equal(thinkingA.length, 1);
  assert.equal(thinkingB.length, 1);
  assert.equal(thinkingA[0].text, "thinking A");
  assert.equal(thinkingB[0].text, "thinking B");
});

test("tool_start/tool_end with roleTurnId route to correct role turn", () => {
  const store = freshStore();
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-a",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });
  store.getState().apply({
    type: "tool_start",
    toolCallId: "tc1",
    name: "read_file",
    args: { path: "a.txt" },
    roleTurnId: "turn-a",
    sessionId: "s1",
  });
  store.getState().apply({
    type: "tool_end",
    toolCallId: "tc1",
    name: "read_file",
    result: "content A",
    roleTurnId: "turn-a",
    sessionId: "s1",
  });
  store.getState().apply({ type: "done", roleTurnId: "turn-a", sessionId: "s1" });

  const turns = store.getState().turns;
  const turnA = turns.find((t) => t.roleTurnId === "turn-a");
  const toolBlocks = turnA.blocks.filter((b) => b.kind === "tool");
  assert.equal(toolBlocks.length, 1);
  assert.equal(toolBlocks[0].id, "tc1");
  assert.equal(toolBlocks[0].name, "read_file");
  assert.equal(toolBlocks[0].result, "content A");
});

test("done with roleTurnId finalizes that turn with speaker and usageDetail", () => {
  const store = freshStore();
  const speaker = { kind: "member", id: "m1", name: "Reviewer", model: "claude", harness: "dsh" };
  const usageDetail = {
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 10,
    cacheWriteTokens: 5,
    reasoningTokens: 20,
    subagentTokens: 30,
    steps: 2,
  };
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-1",
    speaker,
    sessionId: "s1",
  });
  store.getState().apply({
    type: "done",
    roleTurnId: "turn-1",
    speaker,
    usage: { inputTokens: 80, outputTokens: 40 },
    usageDetail,
    sessionId: "s1",
  });

  const turns = store.getState().turns;
  assert.equal(turns.length, 1);
  const turn = turns[0];
  assert.equal(turn.streaming, false);
  assert.equal(turn.roleTurnId, "turn-1");
  assert.deepEqual(turn.speaker, speaker);
  assert.deepEqual(turn.usage, { inputTokens: 80, outputTokens: 40 });
  assert.deepEqual(turn.usageDetail, usageDetail);
  assert.equal(turn.retry, undefined);
  assert.equal(turn.connectionLost, undefined);
});

test("error with roleTurnId marks only that role card as error", () => {
  const store = freshStore();
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-a",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-b",
    speaker: { kind: "preset", id: "p2", name: "B" },
    sessionId: "s1",
  });
  store.getState().apply({
    type: "error",
    message: "model overloaded",
    roleTurnId: "turn-a",
    sessionId: "s1",
  });

  const turns = store.getState().turns;
  const turnA = turns.find((t) => t.roleTurnId === "turn-a");
  const turnB = turns.find((t) => t.roleTurnId === "turn-b");
  assert.ok(turnA.streaming === false);
  const errorBlocksA = turnA.blocks.filter((b) => b.kind === "error");
  assert.equal(errorBlocksA.length, 1);
  assert.equal(errorBlocksA[0].message, "model overloaded");
  // turn-b should still be streaming
  assert.equal(turnB.streaming, true);
  const errorBlocksB = turnB.blocks.filter((b) => b.kind === "error");
  assert.equal(errorBlocksB.length, 0);
});

test("legacy path (no roleTurnId) remains unchanged", () => {
  const store = freshStore();
  // Legacy user turn
  store.getState().apply({
    type: "user",
    text: "Hello",
    sessionId: "s1",
  });
  // Legacy agent_start (no roleTurnId)
  store.getState().apply({
    type: "agent_start",
    sessionId: "s1",
  });
  store.getState().apply({
    type: "text",
    delta: "Hi there",
    sessionId: "s1",
  });
  store.getState().apply({
    type: "done",
    usage: { inputTokens: 10, outputTokens: 5 },
    sessionId: "s1",
  });

  const turns = store.getState().turns;
  assert.equal(turns.length, 2); // user + assistant
  const userTurn = turns[0];
  const assistantTurn = turns[1];
  assert.equal(userTurn.role, "user");
  assert.equal(userTurn.text, "Hello");
  assert.equal(assistantTurn.role, "assistant");
  assert.equal(assistantTurn.roleTurnId, undefined);
  assert.equal(assistantTurn.streaming, false);
  const textBlocks = assistantTurn.blocks.filter((b) => b.kind === "text");
  assert.equal(textBlocks.length, 1);
  assert.equal(textBlocks[0].text, "Hi there");
  assert.deepEqual(assistantTurn.usage, { inputTokens: 10, outputTokens: 5 });
  assert.equal(assistantTurn.usageDetail, undefined);
  assert.equal(assistantTurn.speaker, undefined);
});

test("cancelRoleTurn finalizes only that card and emits cancel_role_turn", () => {
  const store = freshStore();
  const sentMessages = [];
  setChatSendSink((msg) => sentMessages.push(msg));

  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-a",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-b",
    speaker: { kind: "preset", id: "p2", name: "B" },
    sessionId: "s1",
  });

  store.getState().cancelRoleTurn("turn-a");

  const turns = store.getState().turns;
  const turnA = turns.find((t) => t.roleTurnId === "turn-a");
  const turnB = turns.find((t) => t.roleTurnId === "turn-b");
  assert.equal(turnA.streaming, false);
  assert.equal(turnA.interrupted, true);
  assert.equal(turnA.retry, undefined);
  assert.equal(turnA.connectionLost, undefined);
  // turn-b should still be streaming
  assert.equal(turnB.streaming, true);
  // Verify cancel_role_turn was sent
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].type, "cancel_role_turn");
  assert.equal(sentMessages[0].roleTurnId, "turn-a");
  // isStreaming should be true because turn-b is still streaming
  assert.equal(store.getState().isStreaming, true);
});

test("cancelRoleTurn on non-existent roleTurnId is no-op", () => {
  const store = freshStore();
  const sentMessages = [];
  setChatSendSink((msg) => sentMessages.push(msg));

  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-a",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });

  store.getState().cancelRoleTurn("non-existent");

  const turns = store.getState().turns;
  assert.equal(turns.length, 1);
  assert.equal(turns[0].streaming, true);
  assert.equal(sentMessages.length, 0);
});

test("cancelRoleTurn on already finalized turn is no-op", () => {
  const store = freshStore();
  const sentMessages = [];
  setChatSendSink((msg) => sentMessages.push(msg));

  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-a",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });
  store.getState().apply({
    type: "done",
    roleTurnId: "turn-a",
    sessionId: "s1",
  });

  store.getState().cancelRoleTurn("turn-a");

  const turns = store.getState().turns;
  assert.equal(turns.length, 1);
  assert.equal(turns[0].streaming, false);
  assert.equal(sentMessages.length, 0);
});

test("multiple role turns: isStreaming true while any streaming", () => {
  const store = freshStore();
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-a",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-b",
    speaker: { kind: "preset", id: "p2", name: "B" },
    sessionId: "s1",
  });
  assert.equal(store.getState().isStreaming, true);

  store.getState().apply({ type: "done", roleTurnId: "turn-a", sessionId: "s1" });
  assert.equal(store.getState().isStreaming, true); // turn-b still streaming

  store.getState().apply({ type: "done", roleTurnId: "turn-b", sessionId: "s1" });
  assert.equal(store.getState().isStreaming, false); // all done
});

test("role turn gets sentAt stamped from latest user turn (honest-wait-timing)", () => {
  const store = freshStore();
  const now = 1798840000123;
  store.getState().apply({
    type: "user",
    text: "Hello",
    sentAt: now,
    sessionId: "s1",
  });
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-1",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });

  const turns = store.getState().turns;
  const roleTurn = turns.find((t) => t.roleTurnId === "turn-1");
  assert.equal(roleTurn.sentAt, now, "user echo 自带的 sentAt 必须原样钉到角色回合（不被 Date.now() 覆盖）");
});

test("user echo without sentAt falls back to local receive time (honest-wait-timing)", () => {
  const store = freshStore();
  const before = Date.now();
  store.getState().apply({ type: "user", text: "Hello", sessionId: "s1" });
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-1",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });
  const after = Date.now();
  const roleTurn = store.getState().turns.find((t) => t.roleTurnId === "turn-1");
  assert.equal(typeof roleTurn.sentAt, "number");
  assert.ok(roleTurn.sentAt >= before && roleTurn.sentAt <= after, "无 sentAt 时退回本地接收时间");
});

test("role_turn_start clears awaitingRuntimeSince", () => {
  const store = freshStore();
  store.setState({ awaitingRuntimeSince: 12345 });
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-1",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });
  assert.equal(store.getState().awaitingRuntimeSince, null);
});

test("done with roleTurnId clears queuedTurn and suppressed", () => {
  const store = freshStore();
  store.setState({
    queuedTurn: { text: "waiting", position: 1, waitingOn: null },
    suppressed: true,
  });
  store.getState().apply({
    type: "role_turn_start",
    roleTurnId: "turn-1",
    speaker: { kind: "preset", id: "p1", name: "A" },
    sessionId: "s1",
  });
  store.getState().apply({
    type: "done",
    roleTurnId: "turn-1",
    sessionId: "s1",
  });
  assert.equal(store.getState().queuedTurn, null);
  assert.equal(store.getState().suppressed, false);
});

test("session_loaded with role turns in history restores them", () => {
  const store = freshStore();
  const messages = [
    {
      role: "user",
      content: "Hello",
      seq: 1,
    },
    {
      role: "assistant",
      content: "Hi from A",
      blocks: [{ kind: "text", text: "Hi from A" }],
      seq: 2,
      speaker: { kind: "preset", id: "p1", name: "Coder" },
      usage: { inputTokens: 10, outputTokens: 5 },
      usageDetail: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        subagentTokens: 0,
        steps: 1,
      },
      mentionTarget: { kind: "preset", id: "p1", title: "Coder" },
    },
    {
      role: "assistant",
      content: "Hi from B",
      blocks: [{ kind: "text", text: "Hi from B" }],
      seq: 3,
      speaker: { kind: "member", id: "m1", name: "Reviewer" },
      usage: { inputTokens: 8, outputTokens: 4 },
      usageDetail: {
        inputTokens: 8,
        outputTokens: 4,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        reasoningTokens: null,
        subagentTokens: null,
        steps: 1,
      },
      mentionTarget: { kind: "member", id: "m1", title: "Reviewer" },
    },
  ];
  store.getState().apply({
    type: "session_loaded",
    id: "s1",
    messages,
    totalTurns: 3,
    hasMore: false,
    sessionId: "s1",
  });

  const turns = store.getState().turns;
  assert.equal(turns.length, 3);
  const assistantTurns = turns.filter((t) => t.role === "assistant");
  assert.equal(assistantTurns.length, 2);
  // First assistant turn (from preset)
  assert.ok(assistantTurns[0].speaker);
  assert.equal(assistantTurns[0].speaker?.kind, "preset");
  assert.equal(assistantTurns[0].speaker?.name, "Coder");
  assert.ok(assistantTurns[0].usageDetail);
  assert.equal(assistantTurns[0].mentionTarget?.kind, "preset");
  // Second assistant turn (from member)
  assert.ok(assistantTurns[1].speaker);
  assert.equal(assistantTurns[1].speaker?.kind, "member");
  assert.equal(assistantTurns[1].speaker?.name, "Reviewer");
  assert.ok(assistantTurns[1].usageDetail);
  assert.equal(assistantTurns[1].mentionTarget?.kind, "member");
});

test.after(() => rmSync(dir, { recursive: true, force: true }));