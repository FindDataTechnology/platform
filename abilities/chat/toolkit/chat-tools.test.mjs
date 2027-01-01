import test from "node:test";
import assert from "node:assert/strict";
import { CHAT_TOOLS, ChatToolkitError, createChatToolkit } from "./chat-tools.mjs";

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() {
      return body;
    },
  };
}

test("chat toolkit exposes the 7 session tools with contract fields", () => {
  assert.equal(CHAT_TOOLS.length, 7);
  const names = CHAT_TOOLS.map((tool) => tool.name);
  for (const expected of [
    "chat_sessions_list",
    "chat_session_get",
    "chat_session_create",
    "chat_session_rename",
    "chat_session_pin",
    "chat_session_delete",
    "chat_session_export",
  ]) {
    assert.ok(names.includes(expected), `missing ${expected}`);
  }
  for (const tool of CHAT_TOOLS) {
    for (const field of ["name", "description", "input", "output", "permission", "example", "evaluation"]) {
      assert.ok(tool[field], `${tool.name} missing ${field}`);
    }
  }
});

test("chat toolkit list/get/create/rename/pin/delete hit the shared chat-history REST lane", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/export?window=all")) {
      return jsonResponse({ sessionId: "s 1", messages: [{ role: "user", content: "hi" }] });
    }
    if (init.method === "GET" && url.includes("/api/chat-history/sessions/s%201")) {
      return jsonResponse({ id: "s 1", title: "Hello" });
    }
    if (init.method === "POST") return jsonResponse({ id: "s_new" });
    if (init.method === "PATCH") {
      const body = JSON.parse(init.body);
      return jsonResponse("pinned" in body ? { id: "s 1", pinned: body.pinned } : { id: "s 1", title: body.title });
    }
    if (init.method === "DELETE") return jsonResponse({ ok: true });
    return jsonResponse({ sessions: [{ id: "s 1", title: "Hello" }], current: "s 1" });
  };
  const toolkit = createChatToolkit({ fetch: fetchImpl, baseUrl: "https://host.test/" });

  const list = await toolkit.listSessions();
  assert.equal(list.current, "s 1");
  assert.equal(calls[0].url, "https://host.test/api/chat-history/sessions");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.credentials, "same-origin");

  await toolkit.listSessions({ includeAutomated: true });
  assert.equal(calls[1].url, "https://host.test/api/chat-history/sessions?includeAutomated=1");

  const got = await toolkit.getSession({ sessionId: "s 1" });
  assert.equal(got.id, "s 1");
  assert.match(calls[2].url, /\/api\/chat-history\/sessions\/s%201$/);

  assert.deepEqual(await toolkit.createSession(), { id: "s_new" });
  assert.equal(calls[3].init.method, "POST");
  assert.equal(calls[3].init.body, undefined);

  assert.deepEqual(await toolkit.renameSession({ sessionId: "s 1", title: "周会纪要" }), { id: "s 1", title: "周会纪要" });
  assert.deepEqual(JSON.parse(calls[4].init.body), { title: "周会纪要" });

  assert.deepEqual(await toolkit.pinSession({ sessionId: "s 1", pinned: true }), { id: "s 1", pinned: true });
  assert.deepEqual(JSON.parse(calls[5].init.body), { pinned: true });

  assert.deepEqual(await toolkit.deleteSession({ sessionId: "s 1" }), { ok: true });
  assert.equal(calls[6].init.method, "DELETE");

  const exported = await toolkit.exportSession({ sessionId: "s 1", window: "all" });
  assert.equal(exported.sessionId, "s 1");
  assert.match(calls[7].url, /\/export\?window=all$/);
});

test("chat toolkit validates args, export windows and surfaces HTTP/network failures", async () => {
  const kit = createChatToolkit({ fetch: async () => jsonResponse({ error: "boom", code: "not_found" }, { ok: false, status: 404 }) });
  await assert.rejects(() => kit.getSession({}), (error) => {
    assert.ok(error instanceof ChatToolkitError);
    assert.equal(error.code, "CHAT_TOOL_ARG_REQUIRED");
    return true;
  });
  await assert.rejects(() => kit.pinSession({ sessionId: "s1", pinned: "yes" }), (error) => {
    assert.equal(error.code, "CHAT_TOOL_ARG_INVALID");
    return true;
  });
  await assert.rejects(() => kit.exportSession({ sessionId: "s1", window: "last:0" }), (error) => {
    assert.equal(error.code, "CHAT_TOOL_ARG_INVALID");
    return true;
  });
  await assert.rejects(() => kit.exportSession({ sessionId: "s1", window: "last:1001" }), (error) => {
    assert.equal(error.code, "CHAT_TOOL_ARG_INVALID");
    return true;
  });
  await assert.rejects(() => kit.getSession({ sessionId: "s1" }), (error) => {
    assert.equal(error.code, "not_found");
    assert.equal(error.status, 404);
    assert.match(error.message, /boom/);
    return true;
  });
  await assert.rejects(() => kit.invoke("chat_nope"), (error) => {
    assert.equal(error.code, "CHAT_TOOL_UNKNOWN");
    return true;
  });
  await assert.rejects(async () => createChatToolkit({}), (error) => {
    assert.equal(error.code, "CHAT_TOOLKIT_FETCH_REQUIRED");
    return true;
  });
  const networkKit = createChatToolkit({ fetch: async () => { throw new Error("offline"); } });
  await assert.rejects(() => networkKit.listSessions(), (error) => {
    assert.equal(error.code, "CHAT_TOOLKIT_NETWORK");
    return true;
  });
  const badBodyKit = createChatToolkit({ fetch: async () => jsonResponse({ ok: true }) });
  await assert.rejects(() => badBodyKit.listSessions(), (error) => {
    assert.equal(error.code, "CHAT_TOOLKIT_RESPONSE_INVALID");
    return true;
  });
});
