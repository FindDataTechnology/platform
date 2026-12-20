// conversational-build-and-trial 6.3 (pause negative case): a paused agent's A2A
// refuses with an EXPLICIT reason (-32010 "agent paused"), never a timeout, never
// a cold start, never a fabricated turn. Proves the honest-degradation contract
// on the serving edge, now reachable because pause is writable (agent-pause-put-fallback).
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { createAgentApp } from "../agent-runner/a2a.js";

function listen(app) {
  return new Promise((res) => { const s = app.listen(0, () => res(s)); });
}

describe("paused agent A2A honesty", () => {
  let server, base;
  before(async () => {
    const entry = { path: "/chatlaw", name: "ChatLaw", description: "x", version: "1" };
    const app = createAgentApp({
      entry,
      getEntry: () => entry,
      // Only isPaused matters on the paused short-circuit; a spawn would throw if reached.
      manager: { isPaused: () => true, pausedKeys: new Set() },
      config: {}, // no backendToken -> dev mode, no auth gate
      log: { warn() {}, log() {} },
    });
    server = await listen(app);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  it("message/send to a paused agent returns -32010 'agent paused' (no turn)", async () => {
    const r = await fetch(`${base}/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 7, method: "message/send",
        params: { message: { role: "user", parts: [{ kind: "text", text: "hi" }] } },
      }),
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.id, 7);
    assert.ok(body.error, "must be a JSON-RPC error, not a result/turn");
    assert.equal(body.error.code, -32010);
    assert.equal(body.error.message, "agent paused");
    server.close();
  });
});
