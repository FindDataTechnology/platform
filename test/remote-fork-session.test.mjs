// A remote fork must replay the session it was dispatched for, even if the
// live chat moved to another session after the prompt was accepted
// (concurrent-chat-sessions D6). Regression for remoteForkMessages() reading
// currentSessionId() instead of the resolved target id.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("remote fork replays the target session, not the live one", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fork-ctx-"));
  process.env.DB_PATH = path.join(root, "app.db");

  const db = await import("../db.js");
  const chatHistory = await import("../chat-history.js");
  await db.initDb();

  chatHistory.createSession("sess-target");
  chatHistory.recordMessage("sess-target", "user", "TARGET-HISTORY");
  chatHistory.createSession("sess-live");
  chatHistory.recordMessage("sess-live", "user", "LIVE-HISTORY");
  // The user switches away after the prompt is accepted.
  chatHistory.setSessionManager({ getSessionId: () => "sess-live" });

  const { attachAgentSession } = await import("../server/agent-session.js");

  let sent = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body);
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\ndata: [DONE]\n\n', {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };

  const ctx = {
    setStreaming() {},
    sendToViewers() {},
    finishTurn() {},
    isStreamingFor: () => true,
    turnStateFor: () => ({ origin: null }),
    db,
  };
  attachAgentSession(ctx);
  try {
    await ctx.streamRemoteChat({ id: "r1", name: "R", baseUrl: "http://x", model: "m" }, "hello", "sess-target");
  } finally {
    globalThis.fetch = originalFetch;
  }

  const texts = (sent?.messages || []).map((m) => m.content);
  assert.ok(texts.some((t) => t.includes("TARGET-HISTORY")), "fork replays target history");
  assert.ok(!texts.some((t) => t.includes("LIVE-HISTORY")), "fork never replays the live session");
});

// Regression: agent-catalog requires the system message unconditionally — a
// descriptionless fork must still carry the artifact contract.
test("descriptionless fork still sends the system message", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fork-sys-"));
  process.env.DB_PATH = path.join(root, "app.db");

  const db = await import("../db.js");
  const chatHistory = await import("../chat-history.js");
  await db.initDb();
  chatHistory.createSession("sess-sys");
  chatHistory.setSessionManager({ getSessionId: () => "sess-sys" });

  const { attachAgentSession } = await import("../server/agent-session.js");

  let sent = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body);
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\ndata: [DONE]\n\n', {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };

  const ctx = {
    setStreaming() {},
    sendToViewers() {},
    finishTurn() {},
    isStreamingFor: () => true,
    turnStateFor: () => ({ origin: null }),
    db,
  };
  attachAgentSession(ctx);
  try {
    await ctx.streamRemoteChat({ id: "r2", name: "R2", baseUrl: "http://x", model: "m" }, "hello", "sess-sys");
  } finally {
    globalThis.fetch = originalFetch;
  }

  const system = (sent?.messages || []).find((m) => m.role === "system");
  assert.ok(system, "fork with no description still carries a system message");
  assert.ok(system.content.includes("平台产物契约"), "system message is the artifact contract");
  assert.ok(system.content.includes("回答用中文"), "system message is the full contract, not an empty identity");
});
