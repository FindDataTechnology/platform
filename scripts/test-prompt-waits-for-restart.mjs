// A prompt that lands while the runtime is restarting must WAIT, not fail.
//
// Measured 2026-11-30: a planned restart (pack install / preset switch /
// catalog roster sync) clears ctx.ready.dsh for the ~17–37s the child takes to
// come back. The prompt handler bailed on that flag FIRST, so the bounded
// wait + single retry further down (fix-external-team-chat-lane B6) never ran
// and the user saw "Agent is still initializing" instead — eight times inside
// one long autonomous round. This test drives the real handler with a fake ctx
// whose runtime becomes ready shortly after the prompt arrives.
//
//   node --test scripts/test-prompt-waits-for-restart.mjs

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter } from "node:events";
import { attachTurnStateModule } from "../server/context.js";
import { attachWebSocket } from "../server/ws.js";

function fakeCtx({ prompts, replies, broadcasts, readyAfterMs }) {
  const ctx = {
    server: new EventEmitter(),
    wss: new EventEmitter(),
    clients: new Set(),
    authMode: "forward_auth",
    ready: { dsh: false },
    currentAgentId: "local",
    dshSessionId: null,
    runtimeModel: null,
    // beginTurnFor's no-live-session path adopts a session as this
    // connection's view before prompting into it (add-session-ownership).
    session: {
      prompt: async () => { prompts.push(1); },
      sessionManager: { setSessionId: () => {} },
    },
    startNewSession: async (ws) => { const id = "restart-test"; if (ws) ws.viewedSession = id; return id; },
    getPermissionPresets: async () => ({ options: [], current: null }),
    switchableAgents: () => [],
    sessionScopeFor: () => undefined,
    planMessage: () => ({ type: "plan", steps: [] }),
    remoteChatEntryFor: () => null,
    broadcast: (m) => broadcasts.push(m),
    sendToViewers: (_sid, m) => broadcasts.push(m),
    finishTurn: () => {},
    planMessage: () => ({ type: "plan", steps: [] }),
    isStreamingFor: () => false,
    setStreaming: () => {},
    dshBridge: { isReady: () => Date.now() >= startedAt + readyAfterMs },
  };
  attachTurnStateModule(ctx);
  attachWebSocket(ctx);
  return ctx;
}

let startedAt = Date.now();

test("a prompt during a restart waits for readiness instead of erroring", async () => {
  process.env.CHAT_FIRST_USE_WAIT_MS = "5000";
  const prompts = [];
  const replies = [];
  const broadcasts = [];
  startedAt = Date.now();
  const ctx = fakeCtx({ prompts, replies, broadcasts, readyAfterMs: 1200 });

  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.OPEN = 1;
  ws.send = (raw) => replies.push(JSON.parse(raw));
  ctx.wss.emit("connection", ws, { headers: { "x-forwarded-email": "u@corp.com", "x-forwarded-groups": "acme" } });

  ws.emit("message", Buffer.from(JSON.stringify({ type: "prompt", text: "hello while restarting" })));
  await new Promise((r) => setTimeout(r, 4000));

  assert.equal(
    replies.filter((m) => /still initializing/i.test(m.message ?? "")).length,
    0,
    "no 'still initializing' error while the restart is inside the wait budget",
  );
  assert.equal(prompts.length, 1, "the turn ran once readiness returned");
});
