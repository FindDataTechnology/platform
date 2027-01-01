import test from "node:test";
import assert from "node:assert/strict";
import { MEETING_TOOLS, MeetingToolkitError, createMeetingToolkit } from "./meeting-tools.mjs";

function fakeFetch(handler) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, init, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    const out = await handler(url, init);
    return {
      ok: out.status === undefined ? true : out.status >= 200 && out.status < 300,
      status: out.status ?? 200,
      async json() { return out.body; },
    };
  };
  return { fetch, calls };
}

test("meeting toolkit declares tool contracts with schema/permission/example/evaluation", () => {
  assert.ok(MEETING_TOOLS.length >= 6);
  for (const tool of MEETING_TOOLS) {
    assert.match(tool.name, /^meeting_/);
    assert.ok(tool.description);
    assert.ok(tool.input && tool.output);
    assert.match(tool.permission, /^meeting:/);
    assert.ok(tool.example);
    assert.ok(tool.evaluation);
  }
  assert.throws(() => createMeetingToolkit({}), (err) => err instanceof MeetingToolkitError && err.code === "MEETING_TOOLKIT_FETCH_REQUIRED");
});

test("meeting toolkit wraps the shared capture/minutes REST lane with host-injected fetch", async () => {
  const { fetch, calls } = fakeFetch((url) => {
    if (url.endsWith("/minutes")) return { body: { minutes: { markdown: "# 纪要" } } };
    if (url.includes("/zhiyu-room")) return { body: { ok: true, roomId: "zy_1", messages: 2 } };
    if (url.includes("/finish")) return { body: { capture: { id: "c1", status: "finished" }, segments: [], already: false } };
    if (url.includes("/api/zhiyu/meetings/")) return { body: { participant: { memberRef: "m1", captureId: "c1" } } };
    if (url.endsWith("/chunks")) return { body: {} };
    return { body: { capture: { id: "c1" }, captures: [] } };
  });
  const toolkit = createMeetingToolkit({ fetch, meetingId: "mtg_1" });
  assert.equal(toolkit.id, "meeting-capture-tools");

  await toolkit.invoke("meeting_capture_start", { title: "周会" });
  const start = calls.at(-1);
  assert.equal(start.url, "/api/voice/captures");
  assert.equal(start.init.method, "POST");
  assert.deepEqual(start.body, { title: "周会", speakerMode: "session", meetingId: "mtg_1" });

  await toolkit.invoke("meeting_capture_bind", { captureId: "c1" });
  const bind = calls.at(-1);
  assert.equal(bind.url, "/api/zhiyu/meetings/mtg_1/capture");
  assert.deepEqual(bind.body, { captureId: "c1" });

  await toolkit.invoke("meeting_capture_list");
  assert.equal(calls.at(-1).url, "/api/voice/captures");
  assert.equal(calls.at(-1).init.method, "GET");

  await toolkit.invoke("meeting_capture_get", { captureId: "c1" });
  assert.equal(calls.at(-1).url, "/api/voice/captures/c1");

  await toolkit.invoke("meeting_capture_finish", { captureId: "c1" });
  assert.equal(calls.at(-1).url, "/api/voice/captures/c1/finish");

  const minutes = await toolkit.invoke("meeting_minutes_generate", { captureId: "c1", language: "zh-CN" });
  assert.equal(minutes.minutes.markdown, "# 纪要");
  assert.deepEqual(calls.at(-1).body, { language: "zh-CN" });

  await toolkit.invoke("meeting_room_send", { captureId: "c1", roomId: "zy_1", minutesMarkdown: "# 纪要" });
  const send = calls.at(-1);
  assert.equal(send.url, "/api/voice/captures/c1/zhiyu-room");
  assert.deepEqual(send.body, { roomId: "zy_1", confirm: true, minutesMarkdown: "# 纪要" });
});

test("meeting toolkit fail-closes on HTTP error and malformed minutes", async () => {
  const { fetch } = fakeFetch((url) => {
    if (url.endsWith("/minutes")) return { body: { minutes: {} } };
    return { status: 409, body: { code: "not_joined", message: "not joined" } };
  });
  const toolkit = createMeetingToolkit({ fetch });
  await assert.rejects(
    toolkit.invoke("meeting_capture_bind", { meetingId: "m", captureId: "c" }),
    (err) => err instanceof MeetingToolkitError && err.code === "MEETING_TOOLKIT_HTTP_ERROR" && err.status === 409 && /not joined/.test(err.message),
  );
  await assert.rejects(
    toolkit.invoke("meeting_minutes_generate", { captureId: "c1" }),
    (err) => err instanceof MeetingToolkitError && err.code === "meeting_minutes_invalid",
  );
  await assert.rejects(
    toolkit.invoke("unknown_tool"),
    (err) => err instanceof MeetingToolkitError && err.code === "MEETING_TOOL_UNKNOWN",
  );
});

test("meeting toolkit path params are URL-encoded and required args fail closed", async () => {
  const { fetch, calls } = fakeFetch(() => ({ body: { capture: { id: "c1" } } }));
  const toolkit = createMeetingToolkit({ fetch });
  await toolkit.invoke("meeting_capture_get", { captureId: "a/b" });
  assert.equal(calls.at(-1).url, "/api/voice/captures/a%2Fb");
  await assert.rejects(
    toolkit.invoke("meeting_room_send", { captureId: "c1" }),
    (err) => err instanceof MeetingToolkitError && err.code === "MEETING_TOOL_ARG_REQUIRED",
  );
});
