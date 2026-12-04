#!/usr/bin/env node
// ── Stateless shard router (openspec: park-platform-cells-across-nodes 1.2/1.3) ─
//
//   node --test scripts/test-cell-router.mjs
//
// The router owns no cell state, so every arm here is about the *decision*, not
// the transfer: an unauthenticated request never leaves the front door, the same
// identity always resolves to the same shard, and a shard with no healthy
// executor is a 503 + Retry-After that names only its own index — never a
// reroute, which would serve an empty directory as if it were the user's data.

import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { proxyBufferedBody, proxyHttp, proxyUpgrade, upstreamTimeoutMs } from "../gateway/proxy.js";
import { createRouter } from "../gateway/router.js";
import { createMigrationFlags, createShardOverrides, shardFor } from "../gateway/shard.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const A = { host: "10.0.0.1", port: 8000 }; // shard 0
const B = { host: "10.0.0.2", port: 8001 }; // shard 1

// Resolve identity from a test header; production injects the real resolver.
const userFrom = (req) => {
  const email = req.headers["x-test-email"];
  return email ? { email } : null;
};

function fakeReq(email) {
  return { headers: email ? { "x-test-email": email, cookie: "c" } : { cookie: "c" }, path: "/api/x", url: "/api/x" };
}

function fakeRes() {
  const out = { status: null, headers: null, body: null, ended: false };
  out.writeHead = (status, headers) => {
    out.status = status;
    out.headers = headers || {};
  };
  out.end = (body) => {
    out.body = body == null ? "" : String(body);
    out.ended = true;
  };
  return out;
}

function fakeSocket() {
  const out = { written: "", destroyed: false };
  out.write = (chunk) => {
    out.written += chunk;
  };
  out.destroy = () => {
    out.destroyed = true;
  };
  return out;
}

function harness({
  executors = [A, B],
  overrides = null,
  count = 2,
  migrationFlags = null,
  now = () => 0,
  shouldFail = () => false,
} = {}) {
  const calls = { http: [], upgrade: [] };
  const router = createRouter({
    count,
    executors,
    overrides,
    migrationFlags,
    resolveUser: userFrom,
    now,
    forwardHttp: (_req, res, target) => {
      calls.http.push(target);
      if (shouldFail()) {
        // The real proxy reports a transport error to the router, then answers.
        target.onError?.(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
        res.writeHead(502, {});
        res.end("down");
        return;
      }
      res.writeHead(200, {});
      res.end("ok");
    },
    forwardUpgrade: (_req, socket, _head, target) => {
      calls.upgrade.push(target);
      socket.write("HTTP/1.1 101 Switching Protocols\r\n\r\n");
    },
  });
  return { router, calls };
}

test("an unauthenticated request never reaches an executor", () => {
  const { router, calls } = harness();
  const res = fakeRes();
  router.handleRequest(fakeReq(null), res);
  assert.equal(res.status, 401);
  assert.equal(calls.http.length, 0);
});

test("the same identity always resolves to the same shard", () => {
  const { router, calls } = harness();
  for (let i = 0; i < 5; i++) router.handleRequest(fakeReq("aloadtree@gmail.com"), fakeRes());
  assert.equal(calls.http.length, 5);
  assert.ok(calls.http.every((t) => t.port === B.port), "every request landed on shard 1");
});

test("different hashes split across shards", () => {
  const { router, calls } = harness();
  router.handleRequest(fakeReq("aloadtree@gmail.com"), fakeRes()); // shard 1
  router.handleRequest(fakeReq("platform-test@findmail.com"), fakeRes()); // shard 0
  assert.deepEqual(calls.http.map((t) => t.port), [B.port, A.port]);
});

test("count=1 puts every user on the single executor", () => {
  const { router, calls } = harness({ count: 1, executors: [A] });
  router.handleRequest(fakeReq("aloadtree@gmail.com"), fakeRes());
  router.handleRequest(fakeReq("platform-test@findmail.com"), fakeRes());
  assert.deepEqual(calls.http.map((t) => t.port), [A.port, A.port]);
});

test("a shard with no healthy executor is 503 + Retry-After, and does not reroute", () => {
  const { router, calls } = harness({ executors: [A, undefined] });
  const res = fakeRes();
  router.handleRequest(fakeReq("aloadtree@gmail.com"), res); // shard 1, unhealthy
  assert.equal(res.status, 503);
  assert.equal(res.headers["retry-after"], "30");
  assert.equal(calls.http.length, 0);
  const body = JSON.parse(res.body);
  assert.equal(body.error, "shard_unavailable");
  assert.equal(body.shard, 1);
  // The refusal must not leak another shard's address — that would invite a reroute.
  assert.doesNotMatch(res.body, new RegExp(String(A.port)));
  assert.doesNotMatch(res.body, /10\.0\.0\.1/);
});

test("an override pins a user off their hashed shard", async () => {
  const dir = path.join(HERE, ".tmp-router-ovr");
  const { mkdirSync, rmSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  try {
    const overrides = createShardOverrides({ file: path.join(dir, "overrides.json") });
    overrides.set("a@b.c", 1); // hash says shard 0
    const { router, calls } = harness({ overrides });
    router.handleRequest(fakeReq("a@b.c"), fakeRes());
    assert.equal(calls.http[0].port, B.port);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an override naming a missing shard is 503, not a silent reroute", () => {
  const overrides = { get: () => 5 };
  const { router, calls } = harness({ overrides });
  const res = fakeRes();
  router.handleRequest(fakeReq("a@b.c"), res);
  assert.equal(res.status, 503);
  assert.equal(JSON.parse(res.body).reason, "shard_missing");
  assert.equal(calls.http.length, 0);
});

test("WebSocket upgrades route to the same shard as HTTP", () => {
  const { router, calls } = harness();
  const socket = fakeSocket();
  router.handleUpgrade(fakeReq("aloadtree@gmail.com"), socket, Buffer.alloc(0));
  assert.equal(calls.upgrade[0].port, B.port);
  assert.match(socket.written, /101/);
});

test("a WebSocket upgrade to an unhealthy shard gets 503, not another shard", () => {
  const { router, calls } = harness({ executors: [A, undefined] });
  const socket = fakeSocket();
  router.handleUpgrade(fakeReq("aloadtree@gmail.com"), socket, Buffer.alloc(0));
  assert.match(socket.written, /503/);
  assert.match(socket.written, /Retry-After: 30/);
  assert.ok(socket.destroyed);
  assert.equal(calls.upgrade.length, 0);
});

test("router.js holds no cell data root or filesystem write path", () => {
  const src = readFileSync(path.join(HERE, "..", "gateway", "router.js"), "utf8");
  // It must not own a data root, a registry, or any file I/O: all cell state is
  // the executor's (design D2/D5). A hit here means the split regressed.
  assert.doesNotMatch(src, /from "node:fs"/);
  assert.doesNotMatch(src, /\bdataRoot\b/);
  assert.doesNotMatch(src, /readFileSync|writeFileSync/);
  assert.doesNotMatch(src, /createCellRegistry/);
});

test("a cell marked migrating is 503 + Retry-After and is not forwarded", async () => {
  const dir = path.join(HERE, ".tmp-router-migrating");
  const { mkdirSync, rmSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  try {
    const migrationFlags = createMigrationFlags({ file: path.join(dir, "migrating.json") });
    const { router, calls } = harness({ migrationFlags });
    migrationFlags.set("aloadtree@gmail.com");
    const res = fakeRes();
    router.handleRequest(fakeReq("ALOADTREE@gmail.com"), res); // case/space must not evade
    assert.equal(res.status, 503);
    assert.equal(res.headers["retry-after"], "30");
    assert.equal(calls.http.length, 0);
    assert.equal(JSON.parse(res.body).error, "cell_migrating");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("clearing the migrating flag restores normal routing", async () => {
  const dir = path.join(HERE, ".tmp-router-migrating-clear");
  const { mkdirSync, rmSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  try {
    const migrationFlags = createMigrationFlags({ file: path.join(dir, "migrating.json") });
    const { router, calls } = harness({ migrationFlags });
    migrationFlags.set("aloadtree@gmail.com");
    router.handleRequest(fakeReq("aloadtree@gmail.com"), fakeRes());
    assert.equal(calls.http.length, 0);

    migrationFlags.clear("aloadtree@gmail.com");
    const res = fakeRes();
    router.handleRequest(fakeReq("aloadtree@gmail.com"), res);
    assert.equal(res.status, 200);
    assert.equal(calls.http.length, 1);
    assert.equal(calls.http[0].port, B.port);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an in-flight WebSocket upgrade to a migrating cell gets 503", async () => {
  const dir = path.join(HERE, ".tmp-router-migrating-ws");
  const { mkdirSync, rmSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  try {
    const migrationFlags = createMigrationFlags({ file: path.join(dir, "migrating.json") });
    const { router, calls } = harness({ migrationFlags });
    migrationFlags.set("aloadtree@gmail.com");
    const socket = fakeSocket();
    router.handleUpgrade(fakeReq("aloadtree@gmail.com"), socket, Buffer.alloc(0));
    assert.match(socket.written, /503/);
    assert.match(socket.written, /Retry-After: 30/);
    assert.ok(socket.destroyed);
    assert.equal(calls.upgrade.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Passive executor health (openspec: add-router-executor-health) ───────────
// A shard whose executor process died still has a port in the address table;
// the old `healthy` check therefore kept forwarding into the void. These three
// arms pin the fix: a transport failure takes the shard out for a cooldown, the
// refusal stays 503 + Retry-After and names no other shard, and once the
// cooldown expires the next request is the probe that restores forwarding.

const EMAIL = "aloadtree@gmail.com";

function failOnce(harnessOpts = {}) {
  const clock = { t: 0 };
  let fail = true;
  const h = harness({ now: () => clock.t, shouldFail: () => fail, ...harnessOpts });
  const shard = shardFor(EMAIL, 2);
  const first = fakeRes();
  h.router.handleRequest(fakeReq(EMAIL), first); // forward fails
  return { ...h, clock, shard, setFail: (v) => (fail = v), first };
}

test("a forward connection failure marks the shard unhealthy", () => {
  const { router, calls, shard, first } = failOnce();
  assert.equal(calls.http.length, 1);
  assert.equal(first.status, 502, "the failing request is answered by the proxy");
  const second = fakeRes();
  router.handleRequest(fakeReq(EMAIL), second);
  assert.equal(calls.http.length, 1, "the down shard is not retried during cooldown");
  assert.equal(second.status, 503, "the second request is refused at the router");
  assert.ok(shard === 0 || shard === 1);
});

test("a cooldown refusal is 503 + Retry-After and leaks no other shard address", () => {
  const { router, calls, shard } = failOnce();
  const res = fakeRes();
  router.handleRequest(fakeReq(EMAIL), res);
  assert.equal(res.status, 503);
  assert.equal(res.headers["retry-after"], "30");
  const body = JSON.parse(res.body);
  assert.equal(body.error, "shard_unavailable");
  assert.equal(body.shard, shard);
  const other = shard === 0 ? B : A;
  assert.doesNotMatch(res.body, new RegExp(String(other.port)));
  assert.doesNotMatch(res.body, new RegExp(other.host.replace(/\./g, "\\.")));
  assert.equal(calls.http.length, 1);
});

test("after the cooldown the next request is the probe and forwarding resumes", () => {
  const { router, calls, clock, setFail, first } = failOnce();
  assert.equal(first.status, 502);
  clock.t = 1000;
  const during = fakeRes();
  router.handleRequest(fakeReq(EMAIL), during);
  assert.equal(during.status, 503);
  assert.equal(calls.http.length, 1);

  setFail(false); // the executor came back
  clock.t = 30_001; // past the 30s cooldown
  const after = fakeRes();
  router.handleRequest(fakeReq(EMAIL), after);
  assert.equal(after.status, 200, "the probe request is forwarded again");
  assert.equal(calls.http.length, 2);
});

test("a corrupt migrating-flag file fails closed: routing refused and a warning is emitted", async () => {
  const dir = path.join(HERE, ".tmp-router-migrating-corrupt");
  const { mkdirSync, rmSync, writeFileSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "migrating.json");
  writeFileSync(file, "{ this is not json");
  const realWarn = console.warn;
  let logged = "";
  console.warn = (msg) => { logged += String(msg); };
  try {
    const migrationFlags = createMigrationFlags({ file });
    const { router, calls } = harness({ migrationFlags });
    const res = fakeRes();
    router.handleRequest(fakeReq("aloadtree@gmail.com"), res);
    assert.equal(res.status, 503, "unreadable flags must not be read as 'nobody migrating'");
    assert.equal(calls.http.length, 0);
    assert.equal(JSON.parse(res.body).error, "cell_migrating");
    assert.match(logged, /failing closed/);
  } finally {
    console.warn = realWarn;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("set/clear preserve unknown keys and refuse to clobber a corrupt file", async () => {
  const dir = path.join(HERE, ".tmp-router-migrating-rmw");
  const { mkdirSync, rmSync, writeFileSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "migrating.json");
  try {
    writeFileSync(file, JSON.stringify({ "other@example.com": true }));
    const flags = createMigrationFlags({ file });
    flags.set("aloadtree@gmail.com");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
      "other@example.com": true,
      "aloadtree@gmail.com": true,
    });
    flags.clear("aloadtree@gmail.com");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { "other@example.com": true });

    writeFileSync(file, "garbage");
    assert.throws(() => flags.set("a@b.c"), "an unparseable file must abort, not be rewritten");
    assert.equal(readFileSync(file, "utf8"), "garbage", "unknown content must be left untouched");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Upstream deadline (openspec: add-router-upstream-timeout) ────────────────
// A shard that accepts the TCP connection but never answers used to hang the
// request forever. These arms use real servers — a silent upstream, the real
// proxy and a real listener — because the bug lives in the transfer, not the
// decision. The deadline is the production knob `SHARD_UPSTREAM_TIMEOUT_MS`.

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const close = (server, sockets = []) =>
  new Promise((resolve) => {
    for (const s of sockets) s.destroy();
    server.close(resolve);
  });
const trackSockets = (server) => {
  const sockets = [];
  server.on("connection", (s) => sockets.push(s));
  return sockets;
};

function useUpstreamTimeout(ms) {
  const prev = process.env.SHARD_UPSTREAM_TIMEOUT_MS;
  process.env.SHARD_UPSTREAM_TIMEOUT_MS = String(ms);
  return () => {
    if (prev === undefined) delete process.env.SHARD_UPSTREAM_TIMEOUT_MS;
    else process.env.SHARD_UPSTREAM_TIMEOUT_MS = prev;
  };
}

test("SHARD_UPSTREAM_TIMEOUT_MS sets the deadline, defaults to 30s, 0 disables", () => {
  const prev = process.env.SHARD_UPSTREAM_TIMEOUT_MS;
  delete process.env.SHARD_UPSTREAM_TIMEOUT_MS;
  try {
    assert.equal(upstreamTimeoutMs(undefined), 30_000);
    assert.equal(upstreamTimeoutMs(""), 30_000);
    assert.equal(upstreamTimeoutMs("   "), 30_000);
    assert.equal(upstreamTimeoutMs("2500"), 2500);
    assert.equal(upstreamTimeoutMs("0"), 0);
    assert.equal(upstreamTimeoutMs("nope"), 30_000);
    assert.equal(upstreamTimeoutMs("-1"), 30_000);
    // setTimeout clamps overflow to 1ms: such values must fall back, not fire instantly.
    assert.equal(upstreamTimeoutMs("2147483648"), 30_000);
    assert.equal(upstreamTimeoutMs("1e10"), 30_000);
    assert.equal(upstreamTimeoutMs(String(2 ** 31 - 1)), 2 ** 31 - 1);
    process.env.SHARD_UPSTREAM_TIMEOUT_MS = "1234";
    assert.equal(upstreamTimeoutMs(), 1234);
  } finally {
    if (prev === undefined) delete process.env.SHARD_UPSTREAM_TIMEOUT_MS;
    else process.env.SHARD_UPSTREAM_TIMEOUT_MS = prev;
  }
});

test("an executor that accepts and never answers: 503 + Retry-After, then 503 at the router", async () => {
  const restoreTimeout = useUpstreamTimeout(100);
  let hits = 0;
  const silent = http.createServer(() => {
    hits += 1; // accept and never respond
  });
  const silentSockets = trackSockets(silent);
  const silentPort = await listen(silent);
  const router = createRouter({
    count: 1,
    executors: [{ host: "127.0.0.1", port: silentPort }],
    resolveUser: userFrom,
    forwardHttp: proxyHttp,
  });
  const front = http.createServer((req, res) => router.handleRequest(req, res));
  const frontPort = await listen(front);
  const call = () => fetch(`http://127.0.0.1:${frontPort}/api/x`, { headers: { "x-test-email": EMAIL } });
  try {
    const first = await call();
    assert.equal(first.status, 503);
    assert.equal(first.headers.get("retry-after"), "30");
    assert.equal((await first.json()).error, "upstream_timeout");

    const second = await call();
    assert.equal(second.status, 503);
    assert.equal(second.headers.get("retry-after"), "30");
    assert.equal((await second.json()).error, "shard_unavailable");
    assert.equal(hits, 1, "the second request is refused at the router, not forwarded");
  } finally {
    restoreTimeout();
    await close(front);
    await close(silent, silentSockets);
  }
});

test("a response inside the deadline is forwarded unchanged and leaves the shard healthy", async () => {
  const restoreTimeout = useUpstreamTimeout(1000);
  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"ok":true}');
  });
  const upstreamPort = await listen(upstream);
  const router = createRouter({
    count: 1,
    executors: [{ host: "127.0.0.1", port: upstreamPort }],
    resolveUser: userFrom,
    forwardHttp: proxyHttp,
  });
  const front = http.createServer((req, res) => router.handleRequest(req, res));
  const frontPort = await listen(front);
  try {
    const r = await fetch(`http://127.0.0.1:${frontPort}/api/x`, { headers: { "x-test-email": EMAIL } });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true });
  } finally {
    restoreTimeout();
    await close(front);
    await close(upstream);
  }
});

test("a client that disconnects first does not mark the shard down", async () => {
  const restoreTimeout = useUpstreamTimeout(100);
  let hits = 0;
  let accepted;
  const acceptedOnce = new Promise((resolve) => {
    accepted = resolve;
  });
  const silent = http.createServer(() => {
    hits += 1;
    accepted();
  });
  const silentSockets = trackSockets(silent);
  const silentPort = await listen(silent);
  const router = createRouter({
    count: 1,
    executors: [{ host: "127.0.0.1", port: silentPort }],
    resolveUser: userFrom,
    forwardHttp: proxyHttp,
  });
  const front = http.createServer((req, res) => router.handleRequest(req, res));
  const frontPort = await listen(front);
  try {
    const client = net.connect(frontPort, "127.0.0.1");
    client.on("error", () => {});
    await new Promise((resolve) => client.once("connect", resolve));
    client.write(`GET /api/x HTTP/1.1\r\nHost: x\r\nx-test-email: ${EMAIL}\r\n\r\n`);
    await acceptedOnce;
    client.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100)); // let the gateway observe the close
    assert.equal(router.health.isDown(0), false, "the disconnect did not take the shard down");

    const r = await fetch(`http://127.0.0.1:${frontPort}/api/x`, { headers: { "x-test-email": EMAIL } });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, "upstream_timeout");
    assert.equal(hits, 2, "the shard was still forwarded to: the disconnect did not mark it down");
  } finally {
    restoreTimeout();
    await close(front);
    await close(silent, silentSockets);
  }
});

function rawUpgrade(port, email) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const sock = net.connect(port, "127.0.0.1");
    sock.on("connect", () =>
      sock.write(
        `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nx-test-email: ${email}\r\n\r\n`,
      ),
    );
    sock.on("data", (chunk) => chunks.push(chunk));
    sock.on("close", () => resolve(Buffer.concat(chunks).toString()));
    sock.on("error", reject);
  });
}

test("a WebSocket upstream that never completes the handshake times out to 503 and marks the shard down", async () => {
  const restoreTimeout = useUpstreamTimeout(100);
  let connections = 0;
  const upstreamSockets = [];
  const silent = net.createServer((s) => {
    connections += 1; // accept the TCP connection, never answer the handshake
    upstreamSockets.push(s);
    s.on("error", () => {});
  });
  const silentPort = await listen(silent);
  const router = createRouter({
    count: 1,
    executors: [{ host: "127.0.0.1", port: silentPort }],
    resolveUser: userFrom,
    forwardUpgrade: proxyUpgrade,
  });
  const front = http.createServer();
  front.on("upgrade", (req, socket, head) => router.handleUpgrade(req, socket, head));
  const frontPort = await listen(front);
  try {
    const first = await rawUpgrade(frontPort, EMAIL);
    assert.match(first, /503/);
    assert.match(first, /Retry-After: 30/);

    const second = await rawUpgrade(frontPort, EMAIL);
    assert.match(second, /503/);
    assert.equal(connections, 1, "the down shard is not dialled again during the cooldown");
  } finally {
    restoreTimeout();
    await close(front);
    await close(silent, upstreamSockets);
  }
});

test("proxyBufferedBody applies the same deadline (bot/envelope forwarding)", async () => {
  const restoreTimeout = useUpstreamTimeout(100);
  let hits = 0;
  const silent = http.createServer(() => {
    hits += 1; // accept and never respond
  });
  const silentSockets = trackSockets(silent);
  const silentPort = await listen(silent);
  const front = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () =>
      proxyBufferedBody(req, res, Buffer.concat(chunks), {
        host: "127.0.0.1",
        port: silentPort,
        headers: { "content-type": "application/json" },
      }),
    );
  });
  const frontPort = await listen(front);
  try {
    const r = await fetch(`http://127.0.0.1:${frontPort}/api/bots/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("retry-after"), "30");
    assert.equal((await r.json()).error, "upstream_timeout");
    assert.equal(hits, 1, "the silent upstream was contacted once");
  } finally {
    restoreTimeout();
    await close(front);
    await close(silent, silentSockets);
  }
});
