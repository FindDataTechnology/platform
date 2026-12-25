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
import { createHash, createHmac } from "node:crypto";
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
      for (const url of ["/api/config", "/auth/login", "/healthz", "/api/health"]) {
        const r = await fetch(base + url);
        assert.equal(r.status, 200, url);
      }
    },
  );
  assert.equal(forwards.length, 4);
  assert.deepEqual(
    forwards.map((f) => f.target.port),
    [A.port, A.port, A.port, A.port],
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

// ── Shard decision observation (SHARD_DECISION_LOG=1) ───────────────────────
// The event must name the shard and how it was chosen for every decision,
// including the 503 arm, without ever printing the email.

async function captureConsoleLog(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    await fn();
  } finally {
    console.log = original;
  }
  return lines;
}

function shardDecisionEvents(lines) {
  const prefix = "[shard-decision] ";
  return lines.filter((line) => line.startsWith(prefix)).map((line) => JSON.parse(line.slice(prefix.length)));
}

const hashEmailForShard1 = (() => {
  for (let i = 0; i < 1000; i += 1) {
    const email = `hash-${i}@example.com`;
    if (shardFor(email, 2) === 1) return email;
  }
  throw new Error("no test email hashed to shard 1");
})();

const SHARD_LOG_KEY = "test-shard-log-key";
const hmacPrefix = (email) =>
  createHmac("sha256", SHARD_LOG_KEY).update(email.trim().toLowerCase()).digest("hex").slice(0, 12);
const sha256Prefix = (email) =>
  createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 12);

test("shard decision log names override, hash and 503 events without the email", async () => {
  const overrides = createShardOverrides({ file: `/tmp/shard-decision-log-${process.pid}/overrides.json` });
  const pinned = "pinned-log@example.com";
  overrides.set(pinned, 1);
  const hashEmail = hashEmailForShard1.replace("hash-", "hash-other-");
  process.env.SHARD_DECISION_LOG = "1";
  process.env.SHARD_LOG_HMAC_KEY = SHARD_LOG_KEY;
  let lines;
  try {
    lines = await captureConsoleLog(async () => {
      const forwardHttp = (_req, res) => res.end("ok");
      // 1) override hit → shard 1
      await withServer({ count: 2, executors: [A, B], overrides, forwardHttp }, (base) =>
        fetch(base + "/api/x", { headers: { "x-test-email": pinned } }),
      );
      // 2) hash placement → shard 0
      await withServer({ count: 2, executors: [A, B], forwardHttp }, (base) =>
        fetch(base + "/api/x", { headers: { "x-test-email": hashEmail } }),
      );
      // 3) hash-resolved shard with no executor → 503 shard_unavailable
      await withServer({ count: 2, executors: [A, {}], forwardHttp }, (base) =>
        fetch(base + "/api/x", { headers: { "x-test-email": hashEmailForShard1 } }),
      );
    });
  } finally {
    delete process.env.SHARD_DECISION_LOG;
    delete process.env.SHARD_LOG_HMAC_KEY;
  }

  const events = shardDecisionEvents(lines);
  assert.equal(events.length, 3, JSON.stringify(events));
  assert.deepEqual(events[0], { emailHashPrefix: events[0].emailHashPrefix, shard: 1, via: "override" });
  assert.equal(events[1].via, "hash");
  assert.ok(events[1].shard === 0 || events[1].shard === 1);
  assert.equal(events[2].via, "hash");
  assert.equal(events[2].shard, 1);
  assert.equal(events[2].status, 503);
  for (const event of events) assert.match(event.emailHashPrefix, /^[0-9a-f]{12}$/);
  assert.equal(events[0].emailHashPrefix, hmacPrefix(pinned));
  assert.equal(events[1].emailHashPrefix, hmacPrefix(hashEmail));
  assert.notEqual(events[0].emailHashPrefix, sha256Prefix(pinned), "prefix must be keyed, not bare sha256");
  const raw = lines.join("\n");
  for (const email of [pinned, hashEmailForShard1]) assert.ok(!raw.includes(email), `log leaked ${email}`);
});

test("shard decision log fails closed without a key and recovers with explicit opt-in", async () => {
  const forwardHttp = (_req, res) => res.end("ok");
  const hit = () =>
    withServer({ count: 2, executors: [A, B], forwardHttp }, (base) =>
      fetch(base + "/api/x", { headers: { "x-test-email": "fail-closed@example.com" } }),
    );
  const saved = { SHARD_LOG_HMAC_KEY: process.env.SHARD_LOG_HMAC_KEY, SESSION_SECRET: process.env.SESSION_SECRET };
  process.env.SHARD_DECISION_LOG = "1";
  delete process.env.SHARD_LOG_HMAC_KEY;
  delete process.env.SESSION_SECRET;
  delete process.env.SHARD_DECISION_LOG_ALLOW_UNKEYED;
  try {
    const closed = await captureConsoleLog(() => Promise.all([hit(), hit()]));
    assert.deepEqual(shardDecisionEvents(closed), [], "no key must emit no decision line");

    process.env.SHARD_DECISION_LOG_ALLOW_UNKEYED = "1";
    const opened = await captureConsoleLog(() => Promise.all([hit(), hit()]));
    const events = shardDecisionEvents(opened);
    assert.equal(events.length, 2);
    assert.equal(events[0].emailHashPrefix, sha256Prefix("fail-closed@example.com"));
    assert.equal(events[0].emailHashPrefix, events[1].emailHashPrefix, "prefix must be stable");
  } finally {
    delete process.env.SHARD_DECISION_LOG;
    delete process.env.SHARD_DECISION_LOG_ALLOW_UNKEYED;
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("shard decision log is silent when SHARD_DECISION_LOG is off", async () => {
  delete process.env.SHARD_DECISION_LOG;
  const lines = await captureConsoleLog(() =>
    withServer({ count: 2, executors: [A, B], forwardHttp: (_req, res) => res.end("ok") }, (base) =>
      fetch(base + "/api/x", { headers: { "x-test-email": "silent@example.com" } }),
    ),
  );
  assert.deepEqual(shardDecisionEvents(lines), []);
});

// ── Anonymous shard-0 forwarding shares the passive health signal ───────────
// The anonymous surface (pages, /api/config, /healthz) is forwarded to shard 0
// without a router decision, so it must pass the same onError the authenticated
// path does. Otherwise shard 0 dies and anonymous requests keep paying a failed
// connection instead of failing fast with 503 + Retry-After.

test("anonymous forward failure marks shard 0 unhealthy", async () => {
  const forwards = [];
  let fail = true;
  await withServer(
    {
      count: 2,
      executors: [A, B],
      forwardHttp: (_req, res, target) => {
        forwards.push(target);
        if (fail) target.onError?.(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
        res.writeHead(fail ? 502 : 200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: !fail }));
      },
    },
    async (base) => {
      const first = await fetch(base + "/api/config");
      assert.equal(first.status, 502, "the failing request is answered by the proxy");
      fail = false;
      const second = await fetch(base + "/api/config");
      assert.equal(second.status, 503, "shard 0 is refused at the router during cooldown");
      assert.equal((await second.json()).shard, 0);
    },
  );
  assert.equal(forwards.length, 1, "the down shard is not retried during cooldown");
});
