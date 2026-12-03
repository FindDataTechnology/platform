#!/usr/bin/env node
// ── Shard router entry wiring (openspec: park-platform-cells-across-nodes 4.1) ─
//
//   node --test scripts/test-cell-router-entry.mjs
//
// Proves the tested router module is actually BOUND to a listener: an
// authenticated request reaches the executor of its resolved shard, and an
// unauthenticated request never leaves the front door. Identity is injected
// here; production uses gateway/identity.js (the executor's own resolver).

import assert from "node:assert/strict";
import { test } from "node:test";
import { createRouterServer, parseExecutors } from "../gateway/router-entry.js";
import { createShardOverrides, shardFor } from "../gateway/shard.js";

const A = { host: "10.0.0.1", port: 8000 };
const B = { host: "10.0.0.2", port: 8001 };
const userFrom = (req) => (req.headers["x-test-email"] ? { email: req.headers["x-test-email"] } : null);

async function withServer(opts, fn) {
  const { server } = createRouterServer({ resolveUser: userFrom, ...opts });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("parseExecutors maps one host:port per shard and rejects drift", () => {
  assert.deepEqual(parseExecutors("a:3100, b:3101", 2), [
    { host: "a", port: 3100 },
    { host: "b", port: 3101 },
  ]);
  assert.throws(() => parseExecutors("a:3100", 2), /exactly SHARD_COUNT/);
  assert.throws(() => parseExecutors("a:3100,b", 2), /invalid SHARD_EXECUTORS/);
});

test("authenticated request forwards to the resolved shard", async () => {
  const email = "shard-entry@example.com";
  const expected = shardFor(email, 2);
  const forwards = [];
  await withServer(
    {
      count: 2,
      executors: [A, B],
      forwardHttp: (_req, res, target) => {
        forwards.push(target);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      },
    },
    async (base) => {
      const r = await fetch(base + "/api/x", { headers: { "x-test-email": email } });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { ok: true });
    },
  );
  assert.equal(forwards.length, 1);
  assert.deepEqual({ host: forwards[0].host, port: forwards[0].port }, expected === 0 ? A : B);
});

test("unauthenticated request gets 401 and is not forwarded", async () => {
  let forwarded = 0;
  await withServer(
    {
      count: 2,
      executors: [A, B],
      forwardHttp: (_req, res) => {
        forwarded += 1;
        res.end();
      },
    },
    async (base) => {
      const r = await fetch(base + "/api/x");
      assert.equal(r.status, 401);
    },
  );
  assert.equal(forwarded, 0);
});

test("unauthenticated login/config surface goes to shard 0, not 401", async () => {
  const forwards = [];
  await withServer(
    {
      count: 2,
      executors: [A, B],
      forwardHttp: (_req, res, target) => {
        forwards.push({ url: _req.url, target });
        res.writeHead(200);
        res.end("ok");
      },
    },
    async (base) => {
      for (const url of ["/api/config", "/auth/login", "/healthz"]) {
        const r = await fetch(base + url);
        assert.equal(r.status, 200, url);
      }
    },
  );
  assert.equal(forwards.length, 3);
  assert.deepEqual(
    forwards.map((f) => f.target.port),
    [A.port, A.port, A.port],
  );
});

test("override pins a user to its recorded shard", async () => {
  const dir = `/tmp/shard-override-test-${process.pid}`;
  const file = `${dir}/overrides.json`;
  const overrides = createShardOverrides({ file });
  const email = "pinned@example.com";
  overrides.set(email, 1);
  const forwards = [];
  await withServer(
    {
      count: 2,
      executors: [A, B],
      overrides,
      forwardHttp: (_req, res, target) => {
        forwards.push(target);
        res.end("ok");
      },
    },
    async (base) => {
      await fetch(base + "/api/x", { headers: { "x-test-email": email } });
    },
  );
  assert.deepEqual({ host: forwards[0].host, port: forwards[0].port }, B);
});
