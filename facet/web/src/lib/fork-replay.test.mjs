// Fork / replay wiring — openspec: conversation-editor-replay 4.2.
//
//   node --test facet/web/src/lib/fork-replay.test.mjs
//
// Two halves, both real:
//   1. the endpoint contract — `client.fork()` posts the cut point, swaps the
//      live session for the prefix, and keeps the edited wording as the
//      composer prefill (a fake fetch, but the real client code path);
//   2. the fold — the re-run's reply becomes the "new version", the switch
//      flips between it and the original, and the original is never rewritten.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createConversationClient,
  createConversationFold,
  idleConversationSnapshot,
  sessionForkUrl,
} from "./conversation-client.ts";
import {
  forkCutPoint,
  forkPrefill,
  forkedRoundNumber,
  transcriptRows,
  forkedSnapshot,
  parseForkResponse,
  turnReplayView,
  withReplacement,
  withVersion,
} from "./fork-replay.ts";

const ENDPOINT = { kind: "hosted", url: "/api/session" };

/** A Response-shaped stub: the client reads `ok`, `status`, `text()`. */
function jsonResponse(status, body) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/json" },
    text: async () => text,
  };
}

const FORK_BODY = {
  id: "fork-1",
  lineage: { forkedFrom: { sessionId: "source-1", turnId: "u2" } },
  turns: [
    { id: "u1", role: "user", text: "第一问" },
    { id: "a1", role: "assistant", blocks: [{ kind: "text", text: "第一答" }], streaming: false },
  ],
  forkedTurn: { turnId: "u2", text: "第二问" },
  original: { turnId: "a2", text: "第二答" },
};

// ── 4.1 the endpoint contract (parsing) ─────────────────────────────────────

test("parse: a complete fork body becomes the replay record", () => {
  const parsed = parseForkResponse(FORK_BODY);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.fork.id, "fork-1");
  assert.deepEqual(parsed.fork.lineage.forkedFrom, { sessionId: "source-1", turnId: "u2" });
  assert.equal(parsed.fork.turns.length, 2);
  assert.equal(parsed.fork.forkedTurn.text, "第二问");
  assert.deepEqual(parsed.fork.original, { turnId: "a2", text: "第二答" });
});

test("parse: a body without lineage, id or a well-formed turn is refused", () => {
  assert.equal(parseForkResponse(null).ok, false);
  assert.equal(parseForkResponse({ ...FORK_BODY, id: "" }).reason, "fork response carries no session id");
  assert.equal(parseForkResponse({ ...FORK_BODY, lineage: {} }).reason, "fork response carries no lineage");
  const brokenTurn = parseForkResponse({ ...FORK_BODY, turns: [{ id: "u1", role: "system", text: "x" }] });
  assert.equal(brokenTurn.ok, false);
  assert.match(brokenTurn.reason, /malformed prefix turn/);
});

test("4.2 the cut point is a USER turn; an assistant reply is not editable", () => {
  const turns = FORK_BODY.turns;
  assert.deepEqual(forkCutPoint(turns, "u1"), { ok: true, prefill: "第一问", index: 0 });
  assert.deepEqual(forkCutPoint(turns, "a1"), { ok: false, reason: "not_user_turn" });
  assert.deepEqual(forkCutPoint(turns, "nope"), { ok: false, reason: "turn_not_found" });
});

// ── 4.2 the fork replaces the session ──────────────────────────────────────

test("4.2 forkedSnapshot: new session, prefix turns, prefill, replacement pending", () => {
  const before = { ...idleConversationSnapshot(), sessionId: "source-1", phase: "done" };
  const after = forkedSnapshot(before, parseForkResponse(FORK_BODY).fork);

  assert.equal(after.sessionId, "fork-1");
  assert.deepEqual(after.turns.map((t) => t.id), ["u1", "a1"], "only the prefix — the edited turn is not in it");
  assert.equal(after.replay.prefill, "第二问", "the composer prefill is the forked turn's wording");
  assert.deepEqual(after.replay.original, { turnId: "a2", text: "第二答" });
  assert.equal(after.replay.replacementTurnId, null, "no replacement until the re-run lands");
  assert.equal(after.replay.active, "replacement");
  assert.equal(after.replay.roundNumber, 2, "the banner names the SOURCE round that was forked");
  assert.notEqual(after.phase, "streaming", "a fork never puts a turn on the wire by itself");
  assert.equal(forkPrefill(after), "第二问");
});

test("4.2 forkedSnapshot: forking the FIRST round names round 1 (empty prefix)", () => {
  const before = { ...idleConversationSnapshot(), sessionId: "source-1", phase: "done" };
  const body = {
    ...FORK_BODY,
    turns: [],
    forkedTurn: { turnId: "u1", text: "第一问" },
    original: { turnId: "a1", text: "第一答" },
  };
  const after = forkedSnapshot(before, parseForkResponse(body).fork);
  assert.equal(after.replay.roundNumber, 1);
  assert.equal(forkedRoundNumber(after), 1);
});

test("4.2 client.fork(): posts the cut point, swaps the session, keeps the source in no field", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body });
    return jsonResponse(201, FORK_BODY);
  };
  const fold = createConversationFold({ idFactory: () => "t" });
  fold.beginSession("source-1");
  const client = createConversationClient({ endpoint: ENDPOINT, fetchImpl, fold });

  const result = await client.fork("u2");
  assert.equal(result.ok, true);
  assert.equal(result.sessionId, "fork-1");
  assert.equal(result.prefill, "第二问");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, sessionForkUrl(ENDPOINT, "source-1"));
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(JSON.parse(calls[0].body), { fromTurnId: "u2" });

  const snapshot = client.getSnapshot();
  assert.equal(snapshot.sessionId, "fork-1");
  assert.equal(snapshot.turns.length, 2);
  assert.deepEqual(snapshot.replay.forkedFrom, { sessionId: "source-1", turnId: "u2" });
});

test("4.2 client.fork(): an adapter refusal keeps the current session and says why", async () => {
  const fold = createConversationFold({ idFactory: () => "t" });
  fold.beginSession("source-1");
  const client = createConversationClient({
    endpoint: ENDPOINT,
    fold,
    fetchImpl: async () =>
      jsonResponse(400, {
        error: "fork not supported by the current harness adapter",
        code: "FORK_ADAPTER_UNSUPPORTED",
        reason: "history_injection_not_supported",
      }),
  });

  const result = await client.fork("u2");
  assert.equal(result.ok, false);
  assert.equal(result.failure.code, "FORK_ADAPTER_UNSUPPORTED");
  assert.equal(result.failure.kind, "endpoint-error");
  assert.match(result.failure.detail, /not supported/);
  // Fail-closed on the client too: the conversation did not become "forked".
  assert.equal(client.getSnapshot().sessionId, "source-1");
  assert.equal(client.getSnapshot().replay, null);
});

test("4.2 client.fork(): a malformed 201 body is refused instead of rendered", async () => {
  const fold = createConversationFold({ idFactory: () => "t" });
  fold.beginSession("source-1");
  const client = createConversationClient({
    endpoint: ENDPOINT,
    fold,
    fetchImpl: async () => jsonResponse(201, { id: "fork-1" }),
  });
  const result = await client.fork("u2");
  assert.equal(result.ok, false);
  assert.equal(result.failure.code, "FORK_MALFORMED");
  assert.equal(client.getSnapshot().sessionId, "source-1");
});

test("4.2 client.fork(): no live session refuses before any request", async () => {
  let called = 0;
  const client = createConversationClient({
    endpoint: ENDPOINT,
    fetchImpl: async () => {
      called += 1;
      return jsonResponse(201, FORK_BODY);
    },
  });
  const result = await client.fork("u2");
  assert.equal(result.ok, false);
  assert.equal(result.failure.code, "NO_SESSION");
  assert.equal(called, 0);
});

// ── 4.2 the re-run becomes the "new version" ───────────────────────────────

function forkedFold() {
  const fold = createConversationFold({ idFactory: (() => {
    let n = 0;
    return () => `n${++n}`;
  })() });
  fold.beginSession("source-1");
  fold.beginFork(parseForkResponse(FORK_BODY).fork);
  return fold;
}

test("4.2 the first closed reply is the replacement; the switch appears only then", () => {
  const fold = forkedFold();

  // Before the re-run: no switch anywhere.
  let snapshot = fold.getSnapshot();
  assert.equal(turnReplayView(snapshot, { id: "a1", role: "assistant", blocks: [], streaming: false }).toggle, null);

  fold.pushUserTurn("改过的问法");
  snapshot = fold.getSnapshot();
  const replacementId = snapshot.turns.at(-1).id;
  // Still streaming → the pair is incomplete → no switch.
  assert.equal(turnReplayView(snapshot, { id: replacementId, role: "assistant", blocks: [], streaming: true }).toggle, null);

  fold.applyEvent({ event: "delta", data: JSON.stringify({ text: "新回答" }) });
  fold.applyEvent({ event: "done", data: JSON.stringify({ text: "新回答", stopReason: "complete" }) });
  snapshot = fold.getSnapshot();
  assert.equal(snapshot.replay.replacementTurnId, replacementId);

  const replacement = snapshot.turns.find((t) => t.id === replacementId);
  const view = turnReplayView(snapshot, replacement);
  assert.deepEqual(view.toggle, { originalTurnId: "a2", replacementTurnId: replacementId, active: "replacement" });
  assert.equal(view.textOverride, null, "the new reply renders as stored");

  // The prefix's own assistant turn never grows a switch.
  assert.equal(turnReplayView(snapshot, snapshot.turns[1]).toggle, null);
});

test("4.2 switching to the original restores it verbatim, without rewriting the turn", () => {
  const fold = forkedFold();
  fold.pushUserTurn("改过的问法");
  fold.applyEvent({ event: "done", data: JSON.stringify({ text: "新回答", stopReason: "complete" }) });

  const before = fold.getSnapshot();
  const originalText = before.turns.find((t) => t.id === "a1") && before.replay.original.text;

  fold.showVersion("original");
  const switched = fold.getSnapshot();
  const replacement = switched.turns.find((t) => t.id === switched.replay.replacementTurnId);
  const view = turnReplayView(switched, replacement);
  assert.equal(view.toggle.active, "original");
  assert.equal(view.textOverride, "第二答");
  assert.equal(originalText, "第二答");
  // The stored turn still holds the new answer: the switch is a view, not a write.
  assert.match(JSON.stringify(replacement.blocks), /新回答/);

  fold.showVersion("replacement");
  assert.equal(turnReplayView(fold.getSnapshot(), replacement).textOverride, null);
});

test("4.2 only the FIRST reply after a fork binds as the replacement", () => {
  const fold = forkedFold();
  fold.pushUserTurn("改过的问法");
  fold.applyEvent({ event: "done", data: JSON.stringify({ text: "新回答", stopReason: "complete" }) });
  const firstId = fold.getSnapshot().replay.replacementTurnId;

  // A second, ordinary round must not steal the switch.
  fold.pushUserTurn("再问一句");
  fold.applyEvent({ event: "done", data: JSON.stringify({ text: "再答", stopReason: "complete" }) });
  assert.equal(fold.getSnapshot().replay.replacementTurnId, firstId);
});

test("4.2 withVersion/withReplacement refuse when the pair is incomplete", () => {
  const idle = idleConversationSnapshot();
  assert.equal(withVersion(idle, "original"), idle, "no replay record → no change");
  const one = { ...idle, replay: { forkedFrom: { sessionId: "s", turnId: "u" }, prefill: "", original: null, replacementTurnId: null, active: "replacement" } };
  assert.equal(withVersion(one, "original"), one, "nothing to switch to");
  const bound = withReplacement(one, "a9");
  assert.equal(bound.replay.replacementTurnId, "a9");
  // An original that never landed leaves no switch, only the new reply.
  assert.equal(turnReplayView(bound, { id: "a9", role: "assistant", blocks: [], streaming: false }).toggle, null);
  // And binding twice is idempotent (the first reply keeps the switch).
  assert.equal(withReplacement(bound, "a10").replay.replacementTurnId, "a9");
});

// ── 4.2 the transcript's rows (what the component renders, decided here) ────

test("4.2 transcriptRows: user turns are forkable only when the host injected the capability", () => {
  const fold = forkedFold();
  fold.pushUserTurn("改过的问法");
  fold.applyEvent({ event: "done", data: JSON.stringify({ text: "新回答", stopReason: "complete" }) });
  const snapshot = fold.getSnapshot();

  const withHandler = transcriptRows(snapshot, { canFork: true });
  const userRows = withHandler.filter((row) => row.kind === "user");
  assert.equal(userRows.length, 2, "the prefix round plus the re-asked round");
  for (const row of userRows) assert.equal(row.forkable, true);

  // No handler (a deployment without fork) → the turns render, no dead control.
  const without = transcriptRows(snapshot, { canFork: false });
  for (const row of without.filter((r) => r.kind === "user")) assert.equal(row.forkable, false);
});

test("4.2 transcriptRows: the switch belongs to the re-run's reply, never to the prefix", () => {
  const fold = forkedFold();
  fold.pushUserTurn("改过的问法");
  fold.applyEvent({ event: "done", data: JSON.stringify({ text: "新回答", stopReason: "complete" }) });
  const snapshot = fold.getSnapshot();

  const assistantRows = transcriptRows(snapshot).filter((row) => row.kind === "assistant");
  const prefixRow = assistantRows.find((row) => row.turnId === "a1");
  const replacementRow = assistantRows.find((row) => row.turnId === snapshot.replay.replacementTurnId);
  assert.equal(prefixRow.toggle, null, "a prefix reply has nothing to compare");
  assert.ok(replacementRow.toggle, "the re-run's reply carries the switch");
  assert.equal(replacementRow.toggle.originalTurnId, "a2");
  assert.equal(replacementRow.textOverride, null, "the new answer renders as stored");

  // Showing the original swaps the TEXT the row renders, not the stored turn.
  fold.showVersion("original");
  const switched = transcriptRows(fold.getSnapshot()).filter((row) => row.kind === "assistant");
  const originalRow = switched.find((row) => row.turnId === snapshot.replay.replacementTurnId);
  assert.equal(originalRow.textOverride, "第二答");
  assert.match(JSON.stringify(originalRow.turn.blocks), /新回答/, "the new answer is still stored");
});

test("4.2 the composer prefill survives the fork and is never auto-sent", () => {
  const fold = forkedFold();
  assert.equal(forkPrefill(fold.getSnapshot()), "第二问");
  // Nothing was pushed as a turn: the text waits in the composer.
  assert.equal(fold.getSnapshot().turns.length, 2);
  assert.notEqual(fold.getSnapshot().phase, "streaming");

  // The lineage banner names the SOURCE round that was forked (the 2nd), not
  // the prefix's length — and the number is frozen when the fork lands.
  assert.equal(forkedRoundNumber(fold.getSnapshot()), 2);
  fold.pushUserTurn("改过的问法");
  fold.applyEvent({ event: "done", data: JSON.stringify({ text: "新回答", stopReason: "complete" }) });
  assert.equal(forkedRoundNumber(fold.getSnapshot()), 2, "the re-run does not renumber the source round");
});

// ── the cut must name the SERVER's turn id ───────────────────────────────────
test("4.1 the done frame's turnId becomes the fork cut (our optimistic id never reaches the kernel)", async () => {
  const fold = createConversationFold({ idFactory: () => "local-1" });
  fold.applyEvent({ event: "started", data: JSON.stringify({ id: "sess-1" }) });
  fold.pushUserTurn("第一问");
  fold.applyEvent({
    event: "done",
    data: JSON.stringify({ text: "第一答", stopReason: "complete", turnId: "server-u1" }),
  });
  const snapshot = fold.getSnapshot();
  const user = snapshot.turns.find((t) => t.role === "user");
  assert.equal(user.id, "local-1");
  assert.equal(user.serverTurnId, "server-u1");
  assert.equal(transcriptRows(snapshot)[0].turnId, "server-u1", "the button names the server's turn");

  // The route only knows `server-u1`; a cut by the local id is refused here.
  assert.deepEqual(forkCutPoint(snapshot.turns, "local-1").ok, false);
  assert.equal(forkCutPoint(snapshot.turns, "server-u1").ok, true);

  // A forked prefix keeps the server's ids as its own, so a second cut works
  // too: the transcript of a fork is forkable without any id translation.
  const forked = forkedSnapshot(snapshot, {
    id: "sess-2",
    lineage: { forkedFrom: { sessionId: "sess-1", turnId: "server-u1" } },
    turns: [{ id: "server-u1", role: "user", text: "第一问" }],
    forkedTurn: { turnId: "server-u1", text: "第一问" },
    original: { turnId: "server-a1", text: "第一答" },
    prefill: "第一问",
  });
  assert.equal(transcriptRows(forked)[0].turnId, "server-u1");
  assert.equal(forkCutPoint(forked.turns, "server-u1").ok, true);
});

