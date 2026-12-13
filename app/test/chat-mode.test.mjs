// Chat/work mode core tests (openspec: split-mobile-chat-and-work-modes 4.1
// / 4.2). Plain node — the pure modules take injected storage/fetch/logger,
// exactly the shape direct-llm.ts binds to SecureStore + RN fetch.
//
// Pinned here:
// - the chat call goes to <wanxing>/v1/chat/completions with the sk- key in
//   the x-api-key header only (never URL/body/logs);
// - missing key / wrong-domain key / known-offline degrade honestly (no
//   network, no fake assistant text);
// - chat mode never builds a dispatch, work mode never does a local
//   single-turn (modeRoute + a shared fetch spy);
// - work mode is dispatch-capable only with pairing AND the control plane;
// - the tab redirect has no pairing wall on the chat default;
// - dispatch success is defined by a fleetId, and an unready client refuses
//   without touching the network.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CHAT_KEY_STORE_KEY,
  CHAT_MODEL_DEFAULT,
  ChatKeyError,
  buildChatRequest,
  canEnterWorkMode,
  chatFailMessageKey,
  chatModeFailReason,
  createChatClient,
  isUserSkKey,
  modeRoute,
  parseChatCompletion,
  redactKey,
  tabsRedirect,
  workEntryState,
} from "../src/lib/chat-mode.ts";
import {
  DISPATCH_READY,
  FACET_DISPATCH_PATH,
  buildDispatchRequest,
  createDispatchClient,
  dispatchFailMessageKey,
} from "../src/lib/dispatch-client.ts";

const KEY = "sk-" + "Ab3_x-9".repeat(3);
const TOOL_KEY = "wgk-" + "T0".repeat(12);
const APP_TOKEN = "eyJhbGciOiJIUzI1NiJ9.fake.payload";

function memoryStore(initial) {
  const map = new Map();
  if (initial) map.set(CHAT_KEY_STORE_KEY, initial);
  return {
    get: async (k) => map.get(k) ?? null,
    set: async (k, v) => void map.set(k, v),
    remove: async (k) => void map.delete(k),
    _map: map,
  };
}

function spyFetch(handler) {
  const calls = [];
  return {
    calls,
    fn: async (url, init) => {
      calls.push({ url, init });
      return handler(url, init, calls.length);
    },
  };
}

function completion(text) {
  return { choices: [{ message: { content: text } }] };
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

// ── key domain ──────────────────────────────────────────────────────────────

test("key domain: sk- accepted; wgk-/skh_/short/empty are not user sk- keys", () => {
  assert.equal(isUserSkKey(KEY), true);
  assert.equal(isUserSkKey(`  ${KEY}  `), true, "surrounding whitespace is trimmed");
  assert.equal(isUserSkKey(TOOL_KEY), false, "wgk- is the tool face, not a model key");
  assert.equal(isUserSkKey("skh_" + "A".repeat(24)), false);
  assert.equal(isUserSkKey("sk-" + "a".repeat(15)), false, "too short to be a key");
  assert.equal(isUserSkKey("sk-"), false);
  assert.equal(isUserSkKey(""), false);
  assert.equal(isUserSkKey(null), false);
  assert.equal(isUserSkKey(undefined), false);
});

test("degradation ladder: no key → no-key; wgk- → bad-key; known offline → offline", () => {
  assert.equal(chatModeFailReason({ key: null }), "no-key");
  assert.equal(chatModeFailReason({ key: "" }), "no-key");
  assert.equal(chatModeFailReason({ key: TOOL_KEY }), "bad-key");
  assert.equal(chatModeFailReason({ key: "sk-not-a-real-key" }), "bad-key");
  assert.equal(chatModeFailReason({ key: KEY, online: false }), "offline");
  assert.equal(chatModeFailReason({ key: KEY, online: true }), null);
  assert.equal(chatModeFailReason({ key: KEY }), null);
});

// ── chat request + call ─────────────────────────────────────────────────────

test("request shape: POST <wanxing>/v1/chat/completions, key only in x-api-key", () => {
  const req = buildChatRequest({
    baseUrl: "https://wanxing.example///",
    key: ` ${KEY} `,
    message: "hello",
  });
  assert.equal(req.url, "https://wanxing.example/v1/chat/completions");
  assert.equal(req.headers["x-api-key"], KEY);
  assert.equal(req.headers.authorization, undefined, "no Bearer duplicate");
  assert.equal(req.headers["content-type"], "application/json");
  assert.equal(req.body.model, CHAT_MODEL_DEFAULT);
  assert.equal(req.body.stream, false, "single-turn, non-streaming");
  assert.deepEqual(req.body.messages, [{ role: "user", content: "hello" }]);
  assert.equal(req.url.includes(KEY), false, "key never rides the URL");
  assert.equal(JSON.stringify(req.body).includes(KEY), false, "key never rides the body");
});

test("request builder refuses a wgk- key (no request object, no transport)", () => {
  assert.throws(
    () => buildChatRequest({ key: TOOL_KEY, message: "hi" }),
    (err) => err instanceof ChatKeyError && err.domain === "tool",
  );
});

test("send: one POST to the right endpoint, reply rendered, key absent from every log line", async () => {
  const store = memoryStore();
  const logs = [];
  const spy = spyFetch(async () => jsonResponse(completion("  rewritten text  ")));
  const client = createChatClient({
    keyStore: store,
    fetchImpl: spy.fn,
    baseUrl: "https://wanxing.example/",
    logger: (line) => logs.push(line),
  });
  await client.saveKey(KEY);

  const result = await client.send("rewrite this");
  assert.equal(result.ok, true);
  assert.equal(result.text, "rewritten text");
  assert.equal(result.model, CHAT_MODEL_DEFAULT);
  assert.equal(spy.calls.length, 1);
  assert.equal(spy.calls[0].url, "https://wanxing.example/v1/chat/completions");
  assert.equal(spy.calls[0].init.method, "POST");
  assert.equal(spy.calls[0].init.headers["x-api-key"], KEY);
  assert.equal(spy.calls[0].init.headers.authorization, undefined);
  assert.equal(spy.calls[0].url.includes(KEY), false);
  assert.equal(spy.calls[0].init.body.includes(KEY), false);

  assert.ok(logs.length >= 1, "diagnostics exist");
  for (const line of logs) {
    assert.equal(line.includes(KEY), false, "full key in a log line");
    assert.equal(line.includes(KEY.slice(3)), false, "key tail in a log line");
    assert.equal(line.includes(TOOL_KEY), false);
  }
  assert.deepEqual(Object.keys(result).sort(), ["model", "ok", "text"]);
  assert.equal(JSON.stringify(result).includes(KEY), false, "result carries no key");
});

test("degradation is real: no key / wgk- / known-offline never touch the network and never fake a reply", async () => {
  const spy = spyFetch(async () => jsonResponse(completion("should not happen")));

  const noKey = createChatClient({ keyStore: memoryStore(), fetchImpl: spy.fn });
  const noKeyResult = await noKey.send("hi");
  assert.deepEqual(noKeyResult, { ok: false, reason: "no-key" });
  assert.equal(spy.calls.length, 0, "no key → zero requests");

  const wrongKey = createChatClient({ keyStore: memoryStore(TOOL_KEY), fetchImpl: spy.fn });
  const wrongKeyResult = await wrongKey.send("hi");
  assert.deepEqual(wrongKeyResult, { ok: false, reason: "bad-key" });
  assert.equal(spy.calls.length, 0, "wgk- never reaches the gateway");

  const offline = createChatClient({ keyStore: memoryStore(KEY), fetchImpl: spy.fn });
  const offlineResult = await offline.send("hi", { online: false });
  assert.deepEqual(offlineResult, { ok: false, reason: "offline" });
  assert.equal(spy.calls.length, 0, "known offline → zero requests");

  const unreachableSpy = spyFetch(async () => {
    throw new TypeError("Network request failed");
  });
  const unreachable = createChatClient({ keyStore: memoryStore(KEY), fetchImpl: unreachableSpy.fn });
  const unreachableResult = await unreachable.send("hi");
  assert.deepEqual(unreachableResult, { ok: false, reason: "offline" });
  assert.equal("text" in unreachableResult, false, "no fake assistant text");
});

// ── negative cases (4.2) ─────────────────────────────────────────────────────

test("negative: wgk- cannot be saved as an sk- key — rejected before storage, nothing logged", async () => {
  const store = memoryStore();
  const logs = [];
  const client = createChatClient({ keyStore: store, fetchImpl: async () => jsonResponse({}), logger: (l) => logs.push(l) });
  await assert.rejects(
    client.saveKey(TOOL_KEY),
    (err) => err instanceof ChatKeyError && err.domain === "tool",
  );
  assert.equal(store._map.get(CHAT_KEY_STORE_KEY), undefined, "the wgk- was never written");
  assert.deepEqual(logs, []);
  assert.equal(await client.keyStatus(), "missing");
});

test("negative: a wgk- planted in storage out-of-band is classified wrong-domain and never called", async () => {
  const spy = spyFetch(async () => jsonResponse(completion("nope")));
  const client = createChatClient({ keyStore: memoryStore(TOOL_KEY), fetchImpl: spy.fn });
  assert.equal(await client.keyStatus(), "wrong-domain");
  const result = await client.send("hi");
  assert.deepEqual(result, { ok: false, reason: "bad-key" });
  assert.equal(spy.calls.length, 0);
});

test("negative: HTTP 401 is unauthorized (no body echo) and an empty completion is not a bubble", async () => {
  const unauthorizedSpy = spyFetch(async () => jsonResponse({ error: `bad key ${KEY}` }, 401));
  const unauthorized = createChatClient({ keyStore: memoryStore(KEY), fetchImpl: unauthorizedSpy.fn });
  const unauthorizedResult = await unauthorized.send("hi");
  assert.deepEqual(unauthorizedResult, { ok: false, reason: "unauthorized" });
  assert.equal(JSON.stringify(unauthorizedResult).includes(KEY), false, "server body never leaks into the result");

  const emptySpy = spyFetch(async () => jsonResponse({ choices: [{ message: { content: "   " } }] }));
  const empty = createChatClient({ keyStore: memoryStore(KEY), fetchImpl: emptySpy.fn });
  const emptyResult = await empty.send("hi");
  assert.deepEqual(emptyResult, { ok: false, reason: "empty" });
});

test("parse: malformed completion shapes are null, not empty bubbles", () => {
  assert.equal(parseChatCompletion(null), null);
  assert.equal(parseChatCompletion({}), null);
  assert.equal(parseChatCompletion({ choices: [] }), null);
  assert.equal(parseChatCompletion({ choices: [{ message: {} }] }), null);
  assert.equal(parseChatCompletion({ choices: [{ message: { content: 42 } }] }), null);
  assert.equal(parseChatCompletion({ choices: [{ message: { content: "ok" } }] }), "ok");
  assert.equal(
    parseChatCompletion({ choices: [{ message: { content: [{ text: "a" }, { text: "b" }] } }] }),
    "ab",
  );
});

test("redactKey: prefix survives, the body never does", () => {
  assert.equal(redactKey(KEY), "sk-****");
  assert.equal(redactKey(TOOL_KEY), "wgk-****");
  assert.equal(redactKey(""), "(none)");
  assert.equal(redactKey(KEY).includes(KEY.slice(3)), false);
});

// ── mode guard: no impersonation ─────────────────────────────────────────────

test("mode guard: canEnterWorkMode requires pairing AND a ready control plane", () => {
  assert.equal(canEnterWorkMode(false, false), false);
  assert.equal(canEnterWorkMode(false, true), false);
  assert.equal(canEnterWorkMode(true, false), false);
  assert.equal(canEnterWorkMode(true, true), true);
  assert.equal(canEnterWorkMode(Boolean(1), Boolean(1)), true);

  assert.equal(workEntryState(false, false), "needs-pairing");
  assert.equal(workEntryState(false, true), "needs-pairing");
  assert.equal(workEntryState(true, false), "needs-dispatch");
  assert.equal(workEntryState(true, true), "ok");
  assert.equal(DISPATCH_READY, false, "this change ships before facet-mobile-dispatch");
});

test("mode route: chat → local single-turn, work → dispatch (never the other way)", () => {
  assert.equal(modeRoute("chat"), "local-chat");
  assert.equal(modeRoute("work"), "dispatch");
});

test("tabs redirect: chat is the unpaired default (no pairing wall); work needs pairing", () => {
  assert.equal(tabsRedirect("chat", false, "/"), null, "unpaired launch lands on usable chat");
  assert.equal(tabsRedirect("chat", false, "/inbox"), "/", "chat mode does not host instance tabs");
  assert.equal(tabsRedirect("chat", true, "/work"), "/", "work screen cannot render in chat mode");
  assert.equal(tabsRedirect("work", false, "/"), "/pair", "work mode is the on-demand pairing gate");
  assert.equal(tabsRedirect("work", false, "/inbox"), "/pair");
  assert.equal(tabsRedirect("work", true, "/"), "/work", "work mode lands on the work screen");
  assert.equal(tabsRedirect("work", true, "/inbox"), null);
  assert.equal(tabsRedirect("work", true, "/work"), null);
});

test("cross-mode traffic: chat sends only chat completions; unready work dispatch sends nothing", async () => {
  const spy = spyFetch(async (url) =>
    url.endsWith("/v1/chat/completions")
      ? jsonResponse(completion("hello"))
      : jsonResponse({ fleetId: "fleet-1", streamUrl: "/stream/1" }),
  );
  const chat = createChatClient({ keyStore: memoryStore(KEY), fetchImpl: spy.fn, baseUrl: "https://wanxing.example" });
  const chatResult = await chat.send("hello");
  assert.equal(chatResult.ok, true);
  assert.equal(spy.calls.length, 1);
  assert.match(spy.calls[0].url, /\/v1\/chat\/completions$/);
  assert.equal(spy.calls[0].url.includes(FACET_DISPATCH_PATH), false, "chat never builds a dispatch");

  const dispatch = createDispatchClient({
    fetchImpl: spy.fn,
    baseUrl: "https://qianmian.example",
    token: APP_TOKEN,
    ready: false,
  });
  const dispatchResult = await dispatch.dispatch({ packId: "pack-x", task: "do a thing" });
  assert.deepEqual(dispatchResult, { ok: false, reason: "not-ready" });
  assert.equal(spy.calls.length, 1, "unready work mode never touches the network");
});

// ── dispatch contract ───────────────────────────────────────────────────────

test("dispatch request: POST /api/facet/mobile/dispatch with Bearer app token, task in params", () => {
  const req = buildDispatchRequest({
    baseUrl: "https://qianmian.example/",
    token: APP_TOKEN,
    payload: { packId: " pack-x ", task: "do a thing", version: "v1" },
  });
  assert.equal(req.url, `https://qianmian.example${FACET_DISPATCH_PATH}`);
  assert.equal(req.headers.authorization, `Bearer ${APP_TOKEN}`);
  assert.equal(req.headers["x-api-key"], undefined, "the model key never rides dispatch");
  assert.equal(req.body.packId, "pack-x");
  assert.equal(req.body.params.task, "do a thing");
  assert.equal(req.body.version, "v1");
  assert.equal(JSON.stringify(req.body).includes(APP_TOKEN), false, "token only in the header");
});

test("dispatch: unready refuses locally; ready success requires a non-empty fleetId", async () => {
  const spy = spyFetch(async () => jsonResponse({ fleetId: "fleet-7", streamUrl: "/stream/7" }));
  const unready = createDispatchClient({ fetchImpl: spy.fn, baseUrl: "https://qm.example", token: APP_TOKEN, ready: false });
  const refused = await unready.dispatch({ packId: "p", task: "t" });
  assert.deepEqual(refused, { ok: false, reason: "not-ready" });
  assert.equal(spy.calls.length, 0);

  const ready = createDispatchClient({ fetchImpl: spy.fn, baseUrl: "https://qm.example", token: APP_TOKEN, ready: true });
  const ok = await ready.dispatch({ packId: "p", task: "t" });
  assert.deepEqual(ok, { ok: true, fleetId: "fleet-7", streamUrl: "/stream/7" });
  assert.equal(spy.calls.length, 1);
  assert.equal(spy.calls[0].url, `https://qm.example${FACET_DISPATCH_PATH}`);
  assert.equal(spy.calls[0].init.headers.authorization, `Bearer ${APP_TOKEN}`);
});

test("dispatch: HTTP 200 without a fleetId is not a dispatch; statuses pass through verbatim", async () => {
  const badShapeSpy = spyFetch(async () => jsonResponse({ status: "ok" }));
  const badShape = createDispatchClient({ fetchImpl: badShapeSpy.fn, baseUrl: "https://qm.example", token: APP_TOKEN, ready: true });
  const badShapeResult = await badShape.dispatch({ packId: "p", task: "t" });
  assert.deepEqual(badShapeResult, { ok: false, reason: "bad-response", status: 200 });

  const missingPackSpy = spyFetch(async () => jsonResponse({ reason: "not-deployed", detail: "no such pack" }, 409));
  const missingPack = createDispatchClient({ fetchImpl: missingPackSpy.fn, baseUrl: "https://qm.example", token: APP_TOKEN, ready: true });
  const missingPackResult = await missingPack.dispatch({ packId: "p", task: "t" });
  assert.deepEqual(missingPackResult, { ok: false, reason: "not-deployed", status: 409 });

  const unauthorizedSpy = spyFetch(async () => jsonResponse({}, 401));
  const unauthorized = createDispatchClient({ fetchImpl: unauthorizedSpy.fn, baseUrl: "https://qm.example", token: APP_TOKEN, ready: true });
  const unauthorizedResult = await unauthorized.dispatch({ packId: "p", task: "t" });
  assert.deepEqual(unauthorizedResult, { ok: false, reason: "unauthorized", status: 401 });

  const unreachable = createDispatchClient({
    fetchImpl: async () => {
      throw new TypeError("down");
    },
    baseUrl: "https://qm.example",
    token: APP_TOKEN,
    ready: true,
  });
  assert.deepEqual(await unreachable.dispatch({ packId: "p", task: "t" }), { ok: false, reason: "unreachable" });
});

test("dispatch: missing token / invalid request are refused before the network", async () => {
  const spy = spyFetch(async () => jsonResponse({ fleetId: "fleet-1" }));
  const noToken = createDispatchClient({ fetchImpl: spy.fn, baseUrl: "https://qm.example", token: null, ready: true });
  assert.deepEqual(await noToken.dispatch({ packId: "p", task: "t" }), { ok: false, reason: "needs-pairing" });
  assert.equal(spy.calls.length, 0);

  const invalid = createDispatchClient({ fetchImpl: spy.fn, baseUrl: "https://qm.example", token: APP_TOKEN, ready: true });
  assert.deepEqual(await invalid.dispatch({ packId: "", task: "t" }), { ok: false, reason: "invalid-request" });
  assert.deepEqual(await invalid.dispatch({ packId: "p", task: "   " }), { ok: false, reason: "invalid-request" });
  assert.equal(spy.calls.length, 0);
});

// ── i18n honesty strings ────────────────────────────────────────────────────

function flattenKeys(node, prefix = "", out = new Set()) {
  for (const [key, value] of Object.entries(node)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object") flattenKeys(value, full, out);
    else out.add(full);
  }
  return out;
}

test("i18n: every degradation/dispatch message key exists in both bundles", () => {
  const root = path.resolve(import.meta.dirname, "../src/i18n");
  const en = flattenKeys(JSON.parse(readFileSync(path.join(root, "en.json"), "utf8")));
  const zh = flattenKeys(JSON.parse(readFileSync(path.join(root, "zh-CN.json"), "utf8")));

  const chatReasons = ["no-key", "bad-key", "offline", "unauthorized", "http", "empty", "empty-input"];
  const dispatchReasons = [
    "not-ready",
    "needs-pairing",
    "unauthorized",
    "unreachable",
    "not-deployed",
    "pack_missing",
    "bad-response",
    "invalid-request",
    "http",
  ];
  const keys = [
    ...chatReasons.map((reason) => chatFailMessageKey(reason)),
    ...dispatchReasons.map((reason) => dispatchFailMessageKey(reason)),
  ];
  for (const key of keys) {
    assert.equal(en.has(key), true, `missing en i18n key: ${key}`);
    assert.equal(zh.has(key), true, `missing zh-CN i18n key: ${key}`);
  }
  assert.equal(new Set(keys).size, keys.length, "each reason maps to one distinct message key");
});
