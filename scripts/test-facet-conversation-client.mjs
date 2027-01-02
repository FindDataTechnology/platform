// Conversation client pure-logic suite — openspec: facet-market-conversation-surface.
//
//   node --test scripts/test-facet-conversation-client.mjs
//
// The facet web app cannot be built on this 8GB machine, so the four decisions
// the window depends on live in a framework-free TS module and are proven here
// under node's type stripping — the same way scripts/test-warm-client.mjs
// reaches into web/src/lib/warm.ts. Nothing below imports React, Vite, or a
// browser: endpoint selection, BYOK passthrough, the SSE delta fold, and the
// three honest states are ordinary values.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  HOSTED_SESSION_PATH,
  classifyFailure,
  classifyStreamError,
  createConversationClient,
  createConversationFold,
  createSseParser,
  normalizeByokProvider,
  resolveConversationEndpoint,
  sessionStopUrl,
  sessionTurnUrl,
  startRequestBody,
} from "../facet/web/src/lib/conversation-client.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ── 1.1 endpoint selection ──────────────────────────────────────────────────

test("1.1 no config → the C3 hosted endpoint on this page's own origin", () => {
  const r = resolveConversationEndpoint({});
  assert.equal(r.ok, true);
  assert.deepEqual(r.endpoint, { kind: "hosted", url: HOSTED_SESSION_PATH });
});

test("1.1 hosted lane follows the page origin and drops its trailing slash", () => {
  const r = resolveConversationEndpoint({ origin: "https://facet.example.com/" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.endpoint, { kind: "hosted", url: "https://facet.example.com/api/session" });
});

test("1.1 a configured C2 gateway wins, bare origin gets the session path", () => {
  const r = resolveConversationEndpoint({ gateway: "  http://127.0.0.1:4600  " });
  assert.equal(r.ok, true);
  assert.deepEqual(r.endpoint, { kind: "gateway", url: "http://127.0.0.1:4600/api/session" });
});

test("1.1 an explicit gateway path is kept (trailing slash removed, query/hash dropped)", () => {
  const r = resolveConversationEndpoint({ gateway: "http://127.0.0.1:4600/v1/session/?token=x#frag" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.endpoint, { kind: "gateway", url: "http://127.0.0.1:4600/v1/session" });
});

test("1.1 an unusable gateway REFUSES — it never falls back to the hosted endpoint", () => {
  // The refusal has to be loud: a silent fallback would post the visitor's BYOK
  // key to a host they never configured.
  for (const gateway of ["not a url", "ftp://127.0.0.1:4600", "http://user:secret@127.0.0.1:4600"]) {
    const r = resolveConversationEndpoint({ gateway });
    assert.equal(r.ok, false, `${gateway} is refused`);
    assert.equal(r.failure.kind, "endpoint-config");
    assert.equal(r.failure.code, "INVALID_GATEWAY");
    assert.deepEqual(r.failure.nextSteps, ["fix-endpoint"]);
    // Nothing was resolved to the hosted lane behind the visitor's back.
    assert.equal(r.endpoint, undefined);
  }
});

test("1.1 turn/stop URLs address the same collection for either lane", () => {
  const hosted = { kind: "hosted", url: "/api/session" };
  const gateway = { kind: "gateway", url: "http://127.0.0.1:4600/api/session" };
  assert.equal(sessionTurnUrl(hosted, "abc"), "/api/session/abc/turn");
  assert.equal(sessionStopUrl(hosted, "abc"), "/api/session/abc");
  assert.equal(sessionTurnUrl(gateway, "a/b"), "http://127.0.0.1:4600/api/session/a%2Fb/turn");
  assert.equal(sessionStopUrl(gateway, "a/b"), "http://127.0.0.1:4600/api/session/a%2Fb");
});

// ── 1.1 BYOK passthrough ────────────────────────────────────────────────────

test("1.1 a complete provider passes through with only the four fields the endpoint reads", () => {
  const r = normalizeByokProvider({
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-live-123",
    model: "claude-x",
    api: "anthropic",
    // anything the endpoint does not read must be dropped, not forwarded
    organization: "org-1",
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.provider, {
    baseUrl: "https://api.example.com/v1",
    apiKey: "sk-live-123",
    model: "claude-x",
    api: "anthropic",
  });
  assert.deepEqual(startRequestBody({ provider: r.provider }), {
    provider: { baseUrl: "https://api.example.com/v1", apiKey: "sk-live-123", model: "claude-x", api: "anthropic" },
  });
});

test("1.1 an omitted wire stays omitted so the endpoint default applies", () => {
  const r = normalizeByokProvider({ baseUrl: "https://api.example.com", apiKey: "sk-1", model: "m" });
  assert.equal(r.ok, true);
  assert.equal("api" in r.provider, false);
});

test("1.1 no provider is NO_PROVIDER with the two ways out, never a validation crash", () => {
  const r = normalizeByokProvider(undefined);
  assert.equal(r.ok, false);
  assert.equal(r.failure.kind, "no-provider");
  assert.equal(r.failure.code, "NO_PROVIDER");
  assert.deepEqual(r.failure.nextSteps, ["configure-provider", "login"]);
  assert.equal(r.failure.loginUrl, "/auth/login");
});

test("1.1 an incomplete provider names exactly what is missing", () => {
  const r = normalizeByokProvider({ baseUrl: "https://api.example.com", model: "m" });
  assert.equal(r.ok, false);
  assert.equal(r.failure.kind, "invalid-provider");
  assert.deepEqual(r.failure.missing, ["apiKey"]);
  assert.match(r.failure.detail, /apiKey/);
});

test("1.1 a wgk- caller key is refused as a model key and never echoed", () => {
  const KEY = "wgk-SECRET-TOOL-KEY";
  const r = normalizeByokProvider({ baseUrl: "https://api.example.com", apiKey: KEY, model: "m" });
  assert.equal(r.ok, false);
  assert.equal(r.failure.code, "TOOL_KEY_AS_MODEL_KEY");
  assert.equal(JSON.stringify(r.failure).includes(KEY), false, "the credential never lands in an error");
});

test("1.1 provider.baseUrl must be an absolute http(s) URL and api must be known", () => {
  const relative = normalizeByokProvider({ baseUrl: "/v1", apiKey: "sk-1", model: "m" });
  assert.equal(relative.ok, false);
  assert.equal(relative.failure.code, "INVALID_PROVIDER");

  const ftp = normalizeByokProvider({ baseUrl: "ftp://x", apiKey: "sk-1", model: "m" });
  assert.equal(ftp.ok, false);

  const unknownApi = normalizeByokProvider({ baseUrl: "https://x", apiKey: "sk-1", model: "m", api: "gemini" });
  assert.equal(unknownApi.ok, false);
  assert.equal(unknownApi.failure.code, "UNKNOWN_PROVIDER_API");
});

test("1.1 the start body carries nothing extra; harness is trimmed or omitted", () => {
  assert.deepEqual(startRequestBody({}), {});
  assert.deepEqual(startRequestBody({ harness: "  dsh " }), { harness: "dsh" });
  assert.deepEqual(startRequestBody({ harness: "   " }), {});
});

// ── 1.2 SSE parsing ─────────────────────────────────────────────────────────

const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

test("1.2 a framed event parses into {event, data} with the JSON kept verbatim", () => {
  const parser = createSseParser();
  const events = parser.push(frame("delta", { text: "hi" }));
  assert.deepEqual(events, [{ event: "delta", data: '{"text":"hi"}' }]);
});

test("1.2 no event: line → default name 'message'; multi-line data joined with \\n", () => {
  const parser = createSseParser();
  const events = parser.push('data: line one\ndata: line two\n\n');
  assert.deepEqual(events, [{ event: "message", data: "line one\nline two" }]);
});

test("1.2 comments and id:/retry: fields are ignored, CRLF tolerated", () => {
  const parser = createSseParser();
  const events = parser.push(": keep-alive\r\nid: 7\r\nretry: 1000\r\nevent: done\r\ndata: {}\r\n\r\n");
  assert.deepEqual(events, [{ event: "done", data: "{}" }]);
});

test("1.2 frames split across chunks complete only when the blank line lands", () => {
  const parser = createSseParser();
  assert.deepEqual(parser.push('event: del'), []);
  assert.deepEqual(parser.push('ta\ndata: {"text":"a"'), []);
  assert.deepEqual(parser.push("}\n"), []);
  assert.deepEqual(parser.push("\n"), [{ event: "delta", data: '{"text":"a"}' }]);
});

test("1.2 an unterminated frame at EOF is discarded (SSE spec), a terminated one is not", () => {
  const parser = createSseParser();
  assert.deepEqual(parser.push("event: done\ndata: {}"), [], "no blank line yet");
  assert.deepEqual(parser.flush(), [], "incomplete events at EOF are dropped");

  const other = createSseParser();
  assert.deepEqual(other.push("event: done\ndata: {}\n\n"), [{ event: "done", data: "{}" }]);
  assert.deepEqual(other.flush(), []);
});

test("1.2 a frame with no data line (event: only) dispatches nothing", () => {
  const parser = createSseParser();
  assert.deepEqual(parser.push("event: ping\n\n"), []);
});

// ── 1.2 delta fold ─────────────────────────────────────────────────────────

const makeFold = () => createConversationFold({ idFactory: () => `id-${seq++}` });
let seq = 0;

test("1.2 a user turn opens exactly one empty assistant turn (the kit's Thinking…)", () => {
  const fold = makeFold();
  fold.pushUserTurn("hello");
  const snap = fold.getSnapshot();
  assert.equal(snap.phase, "streaming");
  assert.equal(snap.turns.length, 2);
  assert.deepEqual(snap.turns[0], { id: "id-0", role: "user", text: "hello" });
  assert.equal(snap.turns[1].role, "assistant");
  assert.equal(snap.turns[1].streaming, true);
  assert.deepEqual(snap.turns[1].blocks, []);
});

test("1.2 text deltas accumulate into ONE text block; the snapshot is replaced, not mutated", () => {
  const fold = makeFold();
  fold.pushUserTurn("hello");
  const before = fold.getSnapshot();
  const a = fold.getSnapshot().turns[1];
  fold.applyEvent({ event: "delta", data: '{"text":"Hel"}' });
  const b = fold.getSnapshot().turns[1];
  fold.applyEvent({ event: "delta", data: '{"text":"lo"}' });
  const snap = fold.getSnapshot();
  assert.notEqual(snap, before, "a new snapshot object per commit (useSyncExternalStore)");
  assert.notEqual(b, a, "a new turn object per delta (memoized AssistantTurn)");
  assert.deepEqual(snap.turns[1].blocks, [{ kind: "text", text: "Hello" }]);
});

test("1.2 reasoning deltas never become answer text", () => {
  const fold = makeFold();
  fold.pushUserTurn("q");
  fold.applyEvent({ event: "delta", data: '{"text":"weighing options","reasoning":true}' });
  fold.applyEvent({ event: "delta", data: '{"text":"answer"}' });
  const snap = fold.getSnapshot();
  assert.equal(snap.reasoning, "weighing options");
  assert.deepEqual(snap.turns[1].blocks, [{ kind: "text", text: "answer" }]);
});

test("1.2 done finalises: streaming off, the authoritative text adopted once, stopReason/usage kept", () => {
  const fold = makeFold();
  fold.pushUserTurn("q");
  fold.applyEvent({ event: "delta", data: '{"text":"Hello "}' });
  fold.applyEvent({ event: "delta", data: '{"text":"world"}' });
  fold.applyEvent({
    event: "done",
    data: JSON.stringify({ text: "Hello world!", stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 3 } }),
  });
  const snap = fold.getSnapshot();
  assert.equal(snap.phase, "done");
  assert.equal(snap.stopReason, "end_turn");
  assert.deepEqual(snap.usage, { inputTokens: 12, outputTokens: 3 });
  const turn = snap.turns[1];
  assert.equal(turn.streaming, false);
  assert.deepEqual(turn.blocks, [{ kind: "text", text: "Hello world!" }], "not doubled");
  assert.deepEqual(turn.usage, { inputTokens: 12, outputTokens: 3 });
});

test("1.2 a divergent done text does not double or replace the streamed answer", () => {
  const fold = makeFold();
  fold.pushUserTurn("q");
  fold.applyEvent({ event: "delta", data: '{"text":"Hello"}' });
  fold.applyEvent({ event: "done", data: JSON.stringify({ text: "Hi", stopReason: "stop" }) });
  assert.deepEqual(fold.getSnapshot().turns[1].blocks, [{ kind: "text", text: "Hello" }]);
});

test("1.2 done with no deltas takes the payload text; a late delta cannot resurrect the turn", () => {
  const fold = makeFold();
  fold.pushUserTurn("q");
  fold.applyEvent({ event: "done", data: JSON.stringify({ text: "whole answer" }) });
  const snap = fold.getSnapshot();
  assert.deepEqual(snap.turns[1].blocks, [{ kind: "text", text: "whole answer" }]);
  assert.equal(snap.turns[1].streaming, false);
  fold.applyEvent({ event: "delta", data: '{"text":" ghost"}' });
  assert.equal(fold.getSnapshot().turns[1].blocks[0].text, "whole answer", "the terminal frame closed the stream");
});

test("1.2 an error frame closes honestly: a visible error block, no fake spinner", () => {
  const fold = makeFold();
  fold.pushUserTurn("q");
  fold.applyEvent({ event: "delta", data: '{"text":"partial"}' });
  fold.applyEvent({ event: "error", data: JSON.stringify({ code: "TURN_FAILED", message: "harness exited" }) });
  const snap = fold.getSnapshot();
  assert.equal(snap.phase, "error");
  assert.equal(snap.failure.kind, "turn-failed");
  assert.equal(snap.failure.detail, "harness exited");
  const turn = snap.turns[1];
  assert.equal(turn.streaming, false);
  assert.equal(turn.interrupted, true);
  assert.equal(turn.blocks.at(-1).kind, "error");
  assert.equal(turn.blocks.at(-1).message, "harness exited");
});

test("1.2 a stream that closes without done/error is a failure, not a silent finish", () => {
  const fold = makeFold();
  fold.pushUserTurn("q");
  fold.applyEvent({ event: "delta", data: '{"text":"half"}' });
  fold.finishTransport();
  const snap = fold.getSnapshot();
  assert.equal(snap.phase, "error");
  assert.equal(snap.failure.kind, "stream-closed");
  assert.equal(snap.failure.code, "STREAM_CLOSED");
  assert.deepEqual(snap.failure.nextSteps, ["retry"]);
  assert.equal(snap.turns[1].interrupted, true);
});

test("1.2 finishTransport after a done frame is a no-op", () => {
  const fold = makeFold();
  fold.pushUserTurn("q");
  fold.applyEvent({ event: "done", data: JSON.stringify({ text: "ok" }) });
  fold.finishTransport();
  assert.equal(fold.getSnapshot().phase, "done");
  assert.equal(fold.getSnapshot().failure, null);
});

test("1.2 a visitor stop closes the turn as interrupted, not as an answer or an error", () => {
  const fold = makeFold();
  fold.pushUserTurn("q");
  fold.applyEvent({ event: "delta", data: '{"text":"par"}' });
  fold.cancel();
  const snap = fold.getSnapshot();
  assert.equal(snap.phase, "done");
  assert.equal(snap.failure, null);
  assert.equal(snap.turns[1].interrupted, true);
  assert.equal(snap.turns[1].streaming, false);
});

test("1.2 a failed start never fabricates an assistant turn", () => {
  const fold = makeFold();
  fold.pushUserTurn("q");
  fold.fail({ kind: "unreachable", code: "ENDPOINT_UNREACHABLE", detail: "", nextSteps: ["retry"] });
  const snap = fold.getSnapshot();
  assert.equal(snap.turns.length, 1, "only the visitor's own turn remains");
  assert.equal(snap.turns[0].role, "user");
});

// ── 3.1 the honest states ───────────────────────────────────────────────────

test("3.1 signed-out is unauthenticated, and the endpoint's login url rides along", () => {
  const f = classifyFailure({ status: 401, body: { error: "Authentication required", loginUrl: "/auth/login?rd=/" } });
  assert.equal(f.kind, "unauthenticated");
  assert.deepEqual(f.nextSteps, ["login"]);
  assert.equal(f.loginUrl, "/auth/login?rd=/");
  assert.equal(f.status, 401);

  const forbidden = classifyFailure({ status: 403 });
  assert.equal(forbidden.kind, "unauthenticated");
});

test("3.1 no provider shows BOTH ways out (bring your own · sign in to the platform)", () => {
  const f = classifyFailure({ status: 400, body: { error: "no model provider configured", code: "NO_PROVIDER" } });
  assert.equal(f.kind, "no-provider");
  assert.deepEqual(f.nextSteps, ["configure-provider", "login"]);
  assert.match(f.detail, /provider/);
});

test("3.1 endpoint unreachable: transport failure, proxy 5xx, and never a green", () => {
  const thrown = classifyFailure({ networkError: new TypeError("fetch failed") });
  assert.equal(thrown.kind, "unreachable");
  assert.deepEqual(thrown.nextSteps, ["retry"]);
  assert.equal(thrown.status, undefined);

  for (const status of [500, 502, 503, 504]) {
    const f = classifyFailure({ status, body: { error: "session service unavailable" } });
    assert.equal(f.kind, "unreachable", `${status} is not a conversation`);
    assert.deepEqual(f.nextSteps, ["retry"]);
  }
});

test("3.1 invalid provider, limit, busy and a gone session each keep their own next step", () => {
  assert.equal(classifyFailure({ status: 400, body: { code: "INVALID_PROVIDER" } }).kind, "invalid-provider");
  assert.deepEqual(classifyFailure({ status: 400, body: { code: "INVALID_PROVIDER" } }).nextSteps, ["configure-provider"]);

  assert.equal(classifyFailure({ status: 429, body: { code: "SESSION_LIMIT_EXCEEDED" } }).kind, "limit");
  assert.equal(classifyFailure({ status: 409, body: { code: "TURN_BUSY" } }).kind, "busy");
  const gone = classifyFailure({ status: 404, body: { code: "NO_SESSION" } });
  assert.equal(gone.kind, "session-gone");
  assert.deepEqual(gone.nextSteps, ["new-session"]);
});

test("3.1 a provider credential failure inside a turn points at the provider, not at platform login", () => {
  const f = classifyStreamError({ code: 401, message: "invalid api key" });
  assert.equal(f.kind, "provider-auth");
  assert.deepEqual(f.nextSteps, ["configure-provider"]);
  // The platform's own 401 is a different state (classifyFailure above).
  const plain = classifyStreamError({ code: "TURN_FAILED", message: "process exited" });
  assert.equal(plain.kind, "turn-failed");
  assert.deepEqual(plain.nextSteps, ["retry"]);
});

// ── the request client (start · SSE turn · stop) ─────────────────────────────

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function sseResponse(chunks) {
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const HOSTED = { kind: "hosted", url: "/api/session" };

test("start posts the provider to the session collection and adopts the returned id", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(201, { id: "s-1", provider: { kind: "request", api: "anthropic", model: "m" }, capabilities: {} });
  };
  const client = createConversationClient({ endpoint: HOSTED, fetchImpl });
  const r = await client.start({ provider: { baseUrl: "https://api.example.com", apiKey: "sk-KEY", model: "m" } });
  assert.equal(r.ok, true);
  assert.equal(calls[0].url, "/api/session");
  assert.equal(calls[0].init.method, "POST");
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.provider, { baseUrl: "https://api.example.com", apiKey: "sk-KEY", model: "m" });
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(client.getSnapshot().sessionId, "s-1");
  assert.equal(client.getSnapshot().phase, "ready");
});

test("start with no provider spends no request on a doomed call? No — it sends {}, and maps the refusal", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(400, { error: "no model provider configured", code: "NO_PROVIDER", paths: [] });
  };
  const client = createConversationClient({ endpoint: HOSTED, fetchImpl });
  const r = await client.start();
  assert.equal(r.ok, false);
  assert.equal(r.failure.kind, "no-provider");
  assert.deepEqual(JSON.parse(calls[0].init.body), {});
  assert.equal(client.getSnapshot().sessionId, null);
});

test("start refuses an invalid provider LOCALLY — no request leaves the page", async () => {
  let called = 0;
  const fetchImpl = async () => {
    called += 1;
    return jsonResponse(500, {});
  };
  const client = createConversationClient({ endpoint: HOSTED, fetchImpl });
  const r = await client.start({ provider: { baseUrl: "https://api.example.com", apiKey: "sk-KEY" } });
  assert.equal(r.ok, false);
  assert.equal(r.failure.kind, "invalid-provider");
  assert.equal(called, 0);
});

test("start maps a refused connection to unreachable", async () => {
  const client = createConversationClient({
    endpoint: HOSTED,
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
  });
  const r = await client.start({ provider: { baseUrl: "https://x", apiKey: "sk-1", model: "m" } });
  assert.equal(r.ok, false);
  assert.equal(r.failure.kind, "unreachable");
  assert.deepEqual(r.failure.nextSteps, ["retry"]);
});

test("a turn streams deltas through the real SSE reader and closes structured", async () => {
  const client = createConversationClient({
    endpoint: HOSTED,
    fetchImpl: async (url, init) => {
      if (url === "/api/session") return jsonResponse(201, { id: "s-1" });
      assert.equal(url, "/api/session/s-1/turn");
      assert.equal(JSON.parse(init.body).text, "hi");
      return sseResponse([
        'event: delta\ndata: {"text":"Hel',
        'lo"}\n\nevent: delta\ndata: {"text":"!"}\n\n',
        'event: done\ndata: {"text":"Hello!","stopReason":"end_turn","usage":{"inputTokens":5,"outputTokens":2}}\n\n',
      ]);
    },
  });
  const start = await client.start({ provider: { baseUrl: "https://x", apiKey: "sk-1", model: "m" } });
  assert.equal(start.ok, true);
  const turn = await client.sendTurn("hi");
  assert.equal(turn.ok, true);
  const snap = client.getSnapshot();
  assert.equal(snap.phase, "done");
  assert.equal(snap.turns[0].role, "user");
  assert.equal(snap.turns[1].blocks[0].text, "Hello!");
  assert.deepEqual(snap.usage, { inputTokens: 5, outputTokens: 2 });
});

test("a turn refused by the endpoint renders the user's words only — never a fake assistant turn", async () => {
  const client = createConversationClient({
    endpoint: HOSTED,
    fetchImpl: async (url) =>
      url.endsWith("/turn") ? jsonResponse(409, { error: "a turn is already running", code: "TURN_BUSY" }) : jsonResponse(201, { id: "s-1" }),
  });
  await client.start({ provider: { baseUrl: "https://x", apiKey: "sk-1", model: "m" } });
  const turn = await client.sendTurn("hi");
  assert.equal(turn.ok, false);
  assert.equal(turn.failure.kind, "busy");
  const snap = client.getSnapshot();
  assert.equal(snap.phase, "error");
  assert.deepEqual(snap.turns, [{ id: snap.turns[0].id, role: "user", text: "hi" }]);
});

test("a stream cut before done reports stream-closed, not a half answer", async () => {
  const client = createConversationClient({
    endpoint: HOSTED,
    fetchImpl: async (url) =>
      url === "/api/session" ? jsonResponse(201, { id: "s-1" }) : sseResponse(['event: delta\ndata: {"text":"par"}\n\n']),
  });
  await client.start({ provider: { baseUrl: "https://x", apiKey: "sk-1", model: "m" } });
  const turn = await client.sendTurn("hi");
  assert.equal(turn.ok, false);
  assert.equal(turn.failure.kind, "stream-closed");
  assert.equal(client.getSnapshot().turns[1].blocks[0].text, "par");
  assert.equal(client.getSnapshot().turns[1].interrupted, true);
});

test("a turn answered as JSON instead of SSE is an endpoint error, not an empty success", async () => {
  const client = createConversationClient({
    endpoint: HOSTED,
    fetchImpl: async (url) =>
      url === "/api/session" ? jsonResponse(201, { id: "s-1" }) : jsonResponse(200, { text: "not on the stream lane" }),
  });
  await client.start({ provider: { baseUrl: "https://x", apiKey: "sk-1", model: "m" } });
  const turn = await client.sendTurn("hi");
  assert.equal(turn.ok, false);
  assert.equal(turn.failure.kind, "endpoint-error");
  assert.equal(turn.failure.code, "NON_SSE_RESPONSE");
});

test("stop DELETEs the session; a 404 (already gone) is success", async () => {
  const seen = [];
  const client = createConversationClient({
    endpoint: HOSTED,
    fetchImpl: async (url, init) => {
      seen.push({ url, method: init?.method });
      if (init?.method === "DELETE") return jsonResponse(404, { code: "NO_SESSION" });
      return jsonResponse(201, { id: "s-9" });
    },
  });
  await client.start({ provider: { baseUrl: "https://x", apiKey: "sk-1", model: "m" } });
  const stopped = await client.stop();
  assert.equal(stopped.ok, true);
  assert.deepEqual(seen.at(-1), { url: "/api/session/s-9", method: "DELETE" });
});

test("the BYOK key never lands in a snapshot or an error string", async () => {
  const KEY = "sk-ULTRA-SECRET-999";
  const client = createConversationClient({
    endpoint: HOSTED,
    fetchImpl: async (url) => {
      if (url.endsWith("/turn")) return sseResponse(['event: error\ndata: {"code":"TURN_FAILED","message":"boom"}\n\n']);
      return jsonResponse(201, { id: "s-1" });
    },
  });
  await client.start({ provider: { baseUrl: "https://x", apiKey: KEY, model: "m" } });
  await client.sendTurn("hi");
  const payload = JSON.stringify(client.getSnapshot());
  assert.equal(payload.includes(KEY), false);
  assert.equal(JSON.stringify(client.getSnapshot().failure).includes(KEY), false);
});

// ── surface-shape guards (what task 2.1/2.2 remove) ─────────────────────────

test("2.1 ConversationTranscript no longer reads the 壹座 store", () => {
  const source = fs.readFileSync(path.join(ROOT, "facet/web/src/ConversationTranscript.tsx"), "utf8");
  assert.equal(/useChatStore|@platform\/core\/.*store/.test(source), false);
  assert.match(source, /conversation-client/);
});

test("2.2 App.tsx pack detail opens the window in-page; the 壹座 link survives as secondary", () => {
  const source = fs.readFileSync(path.join(ROOT, "facet/web/src/App.tsx"), "utf8");
  const openChat = /onOpenChat=\{\(target\)[\s\S]{0,200}\}/.exec(source);
  assert.ok(openChat, "the pack detail still wires onOpenChat");
  assert.equal(openChat[0].includes("window.open"), false, "no more jumping out of FACET");
  assert.equal(openChat[0].includes("platform.finddatatech.cloud"), false);
  assert.match(source, /去壹座|gotoPlatform/);
});
