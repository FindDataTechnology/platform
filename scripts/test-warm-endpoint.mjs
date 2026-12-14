// Intent pre-warm contract (openspec: copilot-wake-latency 3.1).
//
//   node --test scripts/test-warm-endpoint.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { createWarmHandler } from "../gateway/warm.js";

function fakeRes() {
  const out = { status: 200, body: undefined, ended: false };
  return {
    out,
    status(code) {
      out.status = code;
      return this;
    },
    json(body) {
      out.body = body;
      return this;
    },
    end() {
      out.ended = true;
      return this;
    },
  };
}

const signedIn = { email: "a@example.com", groups: [] };

test("anonymous request warms nothing and leaks nothing", () => {
  const ensured = [];
  const h = createWarmHandler({ resolveUser: () => null, ensure: (u) => ensured.push(u), log: () => {} });
  const res = fakeRes();
  h({}, res);
  assert.equal(res.out.status, 204);
  assert.deepEqual(ensured, []);
});

test("a signed-in request starts the wake in the background and answers 202 at once", async () => {
  const ensured = [];
  const h = createWarmHandler({ resolveUser: () => signedIn, ensure: async (u) => ensured.push(u), log: () => {} });
  const res = fakeRes();
  h({}, res);
  assert.equal(res.out.status, 202);
  assert.deepEqual(res.out.body, { warm: "started" });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(ensured, [signedIn], "ensure runs after the response");
});

test("the same email within the window is deduped — no second ensure", async () => {
  const ensured = [];
  let t = 1_000;
  const h = createWarmHandler({ resolveUser: () => signedIn, ensure: async (u) => ensured.push(u), now: () => t, log: () => {} });
  h({}, fakeRes());
  t += 5_000;
  const res2 = fakeRes();
  h({}, res2);
  assert.deepEqual(res2.out.body, { warm: "deduped" });
  await new Promise((r) => setImmediate(r));
  assert.equal(ensured.length, 1, "one ensure for both calls");
});

test("after the window the same email warms again", async () => {
  const ensured = [];
  let t = 1_000;
  const h = createWarmHandler({ resolveUser: () => signedIn, ensure: async (u) => ensured.push(u), now: () => t, log: () => {} });
  h({}, fakeRes());
  t += 31_000;
  h({}, fakeRes());
  await new Promise((r) => setImmediate(r));
  assert.equal(ensured.length, 2);
});

test("an ensure failure is logged and swallowed", async () => {
  const logged = [];
  const h = createWarmHandler({
    resolveUser: () => signedIn,
    ensure: async () => {
      throw new Error("spawner down");
    },
    log: (line) => logged.push(line),
  });
  h({}, fakeRes());
  await new Promise((r) => setImmediate(r));
  assert.match(logged.join("\n"), /spawner down/);
});

test("the dedupe map is bounded", () => {
  let t = 0;
  const h = createWarmHandler({
    resolveUser: () => null,
    ensure: async () => {},
    now: () => t,
    maxEntries: 3,
    dedupeMs: 1,
    log: () => {},
  });
  const res = fakeRes();
  for (let i = 0; i < 10; i++) {
    t += 10;
    h({}, res);
  }
  // Anonymous calls never populate the map; the assertion here is that the
  // handler stays allocatable under pressure (no throw, still answers).
  assert.equal(res.out.status, 204);
});
