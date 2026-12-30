// Default-model changes must reach the runtime, not just the ctx.defaultModel
// pointer (fix-default-model-applies-to-runtime). These pin the two halves of
// that contract: idle applies immediately; a legacy runtime that refuses mid-turn
// parks the id and applies it when the turn closes.

import test from "node:test";
import assert from "node:assert/strict";
import { attachRuntimeBindings } from "./runtime-bindings.js";

function fakeCtx() {
  const calls = [];
  let nextResult = { ok: true };
  const ctx = {
    broadcast() {},
    send() {},
    clients: new Set(),
    // real finishTurn is defined earlier in the composition root; here we only
    // need something for the wrapper to wrap.
    finishTurn() {},
    isStreaming: false,
    cellUserEmail: "",
    runtimeOwnerEmail: null,
    pendingBindings: new Map(),
    switchModelTo: async (id) => {
      calls.push(id);
      return nextResult;
    },
    _calls: calls,
    _setResult(r) {
      nextResult = r;
    },
  };
  attachRuntimeBindings(ctx);
  return ctx;
}

test("idle: a default change switches the runtime immediately", async () => {
  const ctx = fakeCtx();
  const r = await ctx.applyDefaultModelToRuntime("model-b");
  assert.equal(r.ok, true);
  assert.deepEqual(ctx._calls, ["model-b"]);
  assert.equal(ctx.pendingDefaultModelId ?? null, null);
});

test("streaming + legacy refusal: parks the id, applies when the turn closes", async () => {
  const ctx = fakeCtx();
  ctx.isStreaming = true;
  ctx._setResult({ ok: false, error: "Cannot switch model while the agent is responding" });

  await ctx.applyDefaultModelToRuntime("model-c");
  assert.equal(ctx.pendingDefaultModelId, "model-c");
  assert.deepEqual(ctx._calls, ["model-c"]); // attempted, refused

  // Still streaming: the flush must not retry yet.
  await ctx.flushPendingDefaultModel();
  assert.equal(ctx.pendingDefaultModelId, "model-c");
  assert.deepEqual(ctx._calls, ["model-c"]);

  // Turn closed: the parked default lands.
  ctx.isStreaming = false;
  ctx._setResult({ ok: true });
  await ctx.flushPendingDefaultModel();
  assert.deepEqual(ctx._calls, ["model-c", "model-c"]);
  assert.equal(ctx.pendingDefaultModelId ?? null, null);
});

test("cell user with no binding row: the deployment default still applies", async () => {
  const ctx = fakeCtx();
  // dbReady is false in a unit process, so getUserModelBinding returns null —
  // the gate only blocks a real binding, not a cell user with none.
  ctx.cellUserEmail = "cell@example.com";
  await ctx.applyDefaultModelToRuntime("model-d");
  assert.deepEqual(ctx._calls, ["model-d"]);
});

test("closing the turn flushes a parked default", async () => {
  const ctx = fakeCtx();
  ctx.pendingDefaultModelId = "model-e";
  ctx._setResult({ ok: true });
  ctx.finishTurn(undefined, "sid-1"); // wrapped: queues the flush
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(ctx._calls, ["model-e"]);
  assert.equal(ctx.pendingDefaultModelId ?? null, null);
});
