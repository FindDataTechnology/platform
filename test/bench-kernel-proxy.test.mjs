// bench kernel proxy — FACET session → trusted identity headers → local zhiyantai kernel
// Run: node --test test/bench-kernel-proxy.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";

import { createPluginHost } from "../facet/plugin-host.js";
import { buildUpstreamHeaders } from "../packs/bench/facet-plugin/kernel-proxy.mjs";

const PACK_DIR = path.join(fileURLToPath(new URL("..", import.meta.url)), "packs", "bench");
const SECRET = "kernel-test-secret";
const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), "bench-kernel-proxy-"));
process.on("exit", () => {
  try {
    fs.rmSync(tmpParent, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

function makeHost({ user = null } = {}) {
  const root = fs.mkdtempSync(path.join(tmpParent, "host-"));
  const host = createPluginHost({
    root,
    operator: () => "test",
    resolveUser: user ? () => user : undefined,
  });
  host.open();
  host.install({ source: PACK_DIR });
  return host;
}

function listen(app) {
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: async () => {
          server.closeAllConnections?.();
          await new Promise((done) => server.close(done));
        },
      });
    });
  });
}

async function startHostServer(host, { json = true } = {}) {
  if (json) {
    const app = express();
    app.use(express.json({ limit: "2mb" }));
    app.use(host.middleware());
    app.use((_req, res) => {
      res.statusCode = 404;
      res.end("not found");
    });
    return listen(app);
  }
  const mw = host.middleware();
  return listen((req, res) => mw(req, res, () => {
    res.statusCode = 404;
    res.end("not found");
  }));
}

async function startFakeKernel() {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: true, method: req.method, url: req.url, headers: req.headers, body }));
    });
  });
  const origin = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
  return {
    origin,
    seen,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((done) => server.close(done));
    },
  };
}

test("kernel proxy requires a FACET user (anonymous -> 401, kernel untouched)", async () => {
  const kernel = await startFakeKernel();
  const host = makeHost({ user: null });
  const server = await startHostServer(host);
  const saved = { url: process.env.BENCH_KERNEL_URL, secret: process.env.BENCH_KERNEL_SECRET };
  try {
    process.env.BENCH_KERNEL_URL = kernel.origin;
    process.env.BENCH_KERNEL_SECRET = SECRET;
    const res = await fetch(`${server.origin}/bench/kernel/healthz`);
    assert.equal(res.status, 401);
    assert.equal(kernel.seen.length, 0, "anonymous request must not reach the kernel");
  } finally {
    Object.assign(process.env, { BENCH_KERNEL_URL: saved.url, BENCH_KERNEL_SECRET: saved.secret });
    if (saved.url === undefined) delete process.env.BENCH_KERNEL_URL;
    if (saved.secret === undefined) delete process.env.BENCH_KERNEL_SECRET;
    await server.close();
    await host.close();
    await kernel.close();
  }
});

test("kernel proxy stamps FACET identity + gateway secret and strips spoofed headers", async () => {
  const kernel = await startFakeKernel();
  const host = makeHost({ user: { email: "owner@local", name: "Local Owner", groups: ["users"], isAdmin: true } });
  const server = await startHostServer(host);
  const saved = { url: process.env.BENCH_KERNEL_URL, secret: process.env.BENCH_KERNEL_SECRET };
  try {
    process.env.BENCH_KERNEL_URL = kernel.origin;
    process.env.BENCH_KERNEL_SECRET = SECRET;

    const res = await fetch(`${server.origin}/bench/kernel/v1/ping?q=1`, {
      headers: {
        "x-forwarded-email": "attacker@evil.test",
        "x-cloud-gateway-secret": "spoofed",
        "x-custom": "kept",
      },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.url, "/v1/ping?q=1", "prefix stripped, query preserved");
    const hit = kernel.seen[0];
    assert.equal(hit.headers["x-forwarded-email"], "owner@local");
    assert.equal(hit.headers["x-forwarded-groups"], "users");
    assert.equal(hit.headers["x-forwarded-name"], "Local Owner");
    assert.equal(hit.headers["x-forwarded-role-admin"], "1");
    assert.equal(hit.headers["x-cloud-gateway-secret"], SECRET);
    assert.equal(hit.headers["x-custom"], "kept");

    const posted = await fetch(`${server.origin}/bench/kernel/api/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hello: "world" }),
    });
    assert.equal(posted.status, 200);
    const echoed = await posted.json();
    assert.equal(echoed.method, "POST");
    assert.equal(echoed.body, JSON.stringify({ hello: "world" }), "express-parsed JSON body is re-serialized");
  } finally {
    if (saved.url === undefined) delete process.env.BENCH_KERNEL_URL;
    else process.env.BENCH_KERNEL_URL = saved.url;
    if (saved.secret === undefined) delete process.env.BENCH_KERNEL_SECRET;
    else process.env.BENCH_KERNEL_SECRET = saved.secret;
    await server.close();
    await host.close();
    await kernel.close();
  }
});

test("kernel proxy fails closed with 503 when unconfigured and 502 when unreachable", async () => {
  const host = makeHost({ user: { email: "owner@local", groups: ["users"] } });
  const server = await startHostServer(host);
  const saved = { url: process.env.BENCH_KERNEL_URL, secret: process.env.BENCH_KERNEL_SECRET };
  try {
    delete process.env.BENCH_KERNEL_URL;
    delete process.env.BENCH_KERNEL_SECRET;
    let res = await fetch(`${server.origin}/bench/kernel/healthz`);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "KERNEL_NOT_CONFIGURED");

    process.env.BENCH_KERNEL_URL = "http://127.0.0.1:1";
    process.env.BENCH_KERNEL_SECRET = SECRET;
    res = await fetch(`${server.origin}/bench/kernel/healthz`);
    assert.equal(res.status, 502);
    assert.equal((await res.json()).code, "KERNEL_UNREACHABLE");
  } finally {
    if (saved.url === undefined) delete process.env.BENCH_KERNEL_URL;
    else process.env.BENCH_KERNEL_URL = saved.url;
    if (saved.secret === undefined) delete process.env.BENCH_KERNEL_SECRET;
    else process.env.BENCH_KERNEL_SECRET = saved.secret;
    await server.close();
    await host.close();
  }
});

test("loopback local FACET owner is forwarded as kernel admin; hosted non-admin is not", () => {
  const local = buildUpstreamHeaders(
    { facetUser: { email: "owner@local", groups: [], via: "local" } },
    { secret: SECRET },
  );
  assert.equal(local["x-forwarded-role-admin"], "1");
  assert.equal(local["x-forwarded-email"], "owner@local");

  const hosted = buildUpstreamHeaders(
    { facetUser: { email: "member@example.com", groups: ["users"], isAdmin: false, via: "logto" } },
    { secret: SECRET },
  );
  assert.equal(hosted["x-forwarded-role-admin"], undefined);

  const hostedAdmin = buildUpstreamHeaders(
    { facetUser: { email: "admin@example.com", groups: ["admins"], isAdmin: true, via: "logto" } },
    { secret: SECRET },
  );
  assert.equal(hostedAdmin["x-forwarded-role-admin"], "1");
});
