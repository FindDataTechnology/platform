// ── ACP chat browser client: SSE frame parsing + stream wrapper ─────────────
//
// Run: node --test facet/web/src/lib/acp-chat-client.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSseBuffer, streamAcpTurn } from "./acp-chat-client.ts";

test("parseSseBuffer splits frames across arbitrary chunk boundaries", () => {
  const first = 'event: delta\ndata: {"text":"你';
  const second = '好","blockId":"text-1"}\n\nevent: tool\ndata: {"block":{"id":"call-1","ok":true}}\n\n';
  const a = parseSseBuffer(first);
  assert.equal(a.events.length, 0);
  assert.equal(a.rest, first);
  const b = parseSseBuffer(a.rest + second);
  assert.deepEqual(b.events, [
    { event: "delta", data: { text: "你好", blockId: "text-1" } },
    { event: "tool", data: { block: { id: "call-1", ok: true } } },
  ]);
  assert.equal(b.rest, "");
});

test("parseSseBuffer tolerates CRLF, multi-line data, non-JSON data and flush mode", () => {
  const body = 'event: done\r\ndata: {"status":"done"}\r\n\r\nevent: notice\ndata: line1\ndata: line2\n\nevent: tail\ndata: {"x":1}';
  const parsed = parseSseBuffer(body);
  assert.deepEqual(parsed.events, [
    { event: "done", data: { status: "done" } },
    { event: "notice", data: { value: "line1\nline2" } },
  ]);
  assert.equal(parsed.rest, 'event: tail\ndata: {"x":1}');
  const flushed = parseSseBuffer(parsed.rest, true);
  assert.deepEqual(flushed.events, [{ event: "tail", data: { x: 1 } }]);
  assert.equal(flushed.rest, "");
});

test("parseSseBuffer wraps non-object JSON payloads under value", () => {
  const parsed = parseSseBuffer('event: delta\ndata: "raw"\n\nevent: list\ndata: [1,2]\n\n');
  assert.deepEqual(parsed.events, [
    { event: "delta", data: { value: "raw" } },
    { event: "list", data: { value: [1, 2] } },
  ]);
});

test("streamAcpTurn yields parsed SSE events from a chunked response", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    const encoder = new TextEncoder();
    const chunks = [
      'event: thinking\ndata: {"text":"想","blockId":"thinking-1"}\n\n',
      'event: delta\ndata: {"text":"答案","blockId":"text-1"}\n\nevent: done\ndata: {"status":"done"}\n\n',
    ];
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  try {
    const events = [];
    for await (const ev of streamAcpTurn("acp-1", "hello", new AbortController().signal)) events.push(ev);
    assert.deepEqual(events, [
      { event: "thinking", data: { text: "想", blockId: "thinking-1" } },
      { event: "delta", data: { text: "答案", blockId: "text-1" } },
      { event: "done", data: { status: "done" } },
    ]);
    assert.equal(calls[0].url, "/api/acp-chat/sessions/acp-1/turn");
    assert.equal(calls[0].init.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].init.body), { text: "hello" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("streamAcpTurn surfaces structured HTTP errors", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: "session is busy", code: "BUSY" }), {
      status: 409,
      headers: { "content-type": "application/json" },
    });
  try {
    await assert.rejects(
      async () => {
        for await (const _event of streamAcpTurn("acp-1", "hi")) {
          /* no events */
        }
      },
      (err) => err.message === "session is busy" && err.status === 409 && err.code === "BUSY",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});