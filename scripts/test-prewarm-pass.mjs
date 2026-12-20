// Post-roll pre-warm selection (openspec: copilot-wake-latency 5.1).
//
//   node --test scripts/test-prewarm-pass.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrewarmPass } from "../gateway/prewarm.js";

const now0 = 1_000_000;
const row = (over = {}) => ({ cellId: "c1", state: "suspended", policy: "on_demand", ownerEmail: "a@example.com", lastUserTrafficAt: now0 - 60_000, ...over });

test("only suspended + on_demand + owned + recently-active cells are warmed", async () => {
  const ensured = [];
  const p = createPrewarmPass({
    list: () => [
      row({ cellId: "ok" }),
      row({ cellId: "running", state: "running" }),
      row({ cellId: "always", policy: "always" }),
      row({ cellId: "anon", ownerEmail: null }),
      row({ cellId: "stale", lastUserTrafficAt: now0 - 48 * 3600_000 }),
    ],
    ensure: async (u) => ensured.push(u.email),
    now: () => now0,
    jitterMs: 0,
    log: () => {},
  });
  const out = await p.run();
  assert.deepEqual(ensured, ["a@example.com"]);
  assert.equal(out.warmed, 1);
});

test("in-flight wakes respect the concurrency cap", async () => {
  let inFlight = 0;
  let peak = 0;
  const p = createPrewarmPass({
    list: () => Array.from({ length: 9 }, (_, i) => row({ cellId: `c${i}`, ownerEmail: `u${i}@x.com` })),
    ensure: async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight -= 1;
    },
    now: () => now0,
    concurrency: 3,
    jitterMs: 0,
    log: () => {},
  });
  const out = await p.run();
  assert.equal(out.warmed, 9);
  assert.ok(peak <= 3, `cap respected (peak ${peak})`);
});

test("a second pass inside the cooldown skips the same cells", async () => {
  const ensured = [];
  let t = now0;
  const p = createPrewarmPass({
    list: () => [row({ cellId: "c1" })],
    ensure: async (u) => ensured.push(u.email),
    now: () => t,
    jitterMs: 0,
    log: () => {},
  });
  await p.run();
  t += 60_000;
  const second = await p.run();
  assert.equal(second.considered, 0, "cooldown holds");
  assert.equal(ensured.length, 1);
});

test("one failing wake does not stop the rest", async () => {
  const ok = [];
  const p = createPrewarmPass({
    list: () => [row({ cellId: "bad", ownerEmail: "bad@x.com" }), row({ cellId: "good", ownerEmail: "good@x.com" })],
    ensure: async (u) => {
      if (u.email.startsWith("bad")) throw new Error("nope");
      ok.push(u.email);
    },
    now: () => now0,
    jitterMs: 0,
    log: () => {},
  });
  const out = await p.run();
  assert.deepEqual(ok, ["good@x.com"]);
  assert.equal(out.failed, 1);
});

test("cold heavy work is serial by default (one pod, one wake at a time)", async () => {
  let inFlight = 0;
  let peak = 0;
  const p = createPrewarmPass({
    list: () => Array.from({ length: 4 }, (_, i) => row({ cellId: `s${i}`, ownerEmail: `s${i}@x.com` })),
    ensure: async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
    },
    now: () => now0,
    jitterMs: 0,
    log: () => {},
  });
  const out = await p.run();
  assert.equal(out.warmed, 4);
  assert.equal(peak, 1, `serial default (peak ${peak})`);
});

test("a roll's pass sleeps one random jitter before warming", async () => {
  const order = [];
  const p = createPrewarmPass({
    list: () => [row({ cellId: "j1" })],
    ensure: async () => order.push("ensure"),
    now: () => now0,
    jitterMs: 100,
    random: () => 0.5,
    sleep: async (ms) => order.push(`sleep:${ms}`),
    log: () => {},
  });
  await p.run();
  assert.deepEqual(order, ["sleep:50", "ensure"]);
});

test("an empty pass does not sleep", async () => {
  const sleeps = [];
  const p = createPrewarmPass({
    list: () => [],
    ensure: async () => {},
    now: () => now0,
    jitterMs: 100,
    sleep: async (ms) => sleeps.push(ms),
    log: () => {},
  });
  await p.run();
  assert.equal(sleeps.length, 0);
});
