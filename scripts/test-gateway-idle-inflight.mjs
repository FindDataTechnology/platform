#!/usr/bin/env node
// ── In-flight HTTP/SSE keeps a cell alive (fix-idle-reap-http-inflight) ─────
//
// The reaper used to see only WebSockets. A streaming turn longer than
// CELL_IDLE_REAP_SECS was SIGTERMed mid-response. This boots the real gateway
// against a stub cell whose /slow endpoint holds the response open, with a 2s
// idle window, and asserts the cell survives past the reap and is reaped once
// the request is done.

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { signSession } from "../server/session.js";
import { spawnTestServer } from "./lib/test-server.mjs";
import { waitForHealthy } from "./lib/wait-for-health.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SESSION_SECRET = "inflight-session-secret";
const IDLE_REAP_SECS = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = netServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function cookieFor(email, groups = ["users"]) {
  const now = Math.floor(Date.now() / 1000);
  const payload = { email, groups, iat: now, exp: now + 3600 };
  return `paas_session=${signSession(payload, SESSION_SECRET)}`;
}

async function startStubOidc() {
  const port = await freePort();
  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${port}`;
    res.setHeader("content-type", "application/json");
    if (req.url.includes("openid-configuration")) {
      return res.end(JSON.stringify({
        issuer: base,
        authorization_endpoint: `${base}/oidc/auth`,
        token_endpoint: `${base}/oidc/token`,
        jwks_uri: `${base}/oidc/jwks`,
        end_session_endpoint: `${base}/oidc/session/end`,
      }));
    }
    if (req.url.includes("jwks")) return res.end(JSON.stringify({ keys: [] }));
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { port, close: () => new Promise((r) => server.close(r)) };
}

async function startGateway(oidcPort, dataRoot, root) {
  const port = await freePort();
  const stub = path.join(root, "stub-cell.mjs");
  await writeFile(stub, `
import http from "node:http";
const server = http.createServer((req, res) => {
  if (req.url.startsWith("/api/slow")) {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const timer = setInterval(() => res.write("data: tick\\n\\n"), 1000);
    req.on("close", () => clearInterval(timer));
    res.write("data: open\\n\\n");
    return;
  }
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ pid: process.pid }));
});
server.listen(Number(process.env.PORT), "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
`);
  const server = spawnTestServer({
    cwd: REPO,
    args: [path.join(REPO, "gateway/index.js")],
    storeRoot: root,
    env: {
      ...process.env,
      GATEWAY_PORT: String(port),
      GATEWAY_HOST: "127.0.0.1",
      CELL_DATA_ROOT: dataRoot,
      CELL_SERVER_ENTRY: stub,
      CELL_MEMORY_ADMISSION_FLOOR: "0",
      CELL_GATEWAY_SECRET: "inflight-gateway-secret",
      CELL_IDLE_REAP_SECS: String(IDLE_REAP_SECS),
      CELL_START_TIMEOUT_MS: "30000",
      SESSION_SECRET,
      LOGTO_ENDPOINT: `http://127.0.0.1:${oidcPort}`,
      LOGTO_APP_ID: "test-app",
      LOGTO_APP_SECRET: "test-secret",
      LOGTO_CLIENT_TYPE: "confidential",
      PAAS_BASE_URL: "",
      AUTH_MODE: "none",
      CLOUD_MODE: "",
      LLM_API_KEY: "",
    },
  });
  const logs = [];
  server.child.stdout.on("data", (b) => logs.push(`[out] ${b}`));
  server.child.stderr.on("data", (b) => logs.push(`[err] ${b}`));
  const base = `http://127.0.0.1:${port}`;
  await waitForHealthy(base, {
    onDead: () => server.child.exitCode !== null,
    failMessage: (waitedMs, { dead }) => `gateway ${dead ? "died" : "never healthy"} (${waitedMs}ms):\n${logs.join("")}`,
  });
  return { port, base, logs, stop: server.stop };
}

test("a long in-flight SSE survives the idle window and is reaped after it ends", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "gateway-inflight-"));
  const oidc = await startStubOidc();
  const alice = cookieFor("alice@inflight.test");
  const admin = cookieFor("root@inflight.test", ["admin"]);
  let gw;
  try {
    gw = await startGateway(oidc.port, path.join(root, "cells"), root);
    const cellFor = async () => {
      const res = await fetch(`${gw.base}/api/gateway/status`, { headers: { cookie: admin } });
      assert.equal(res.status, 200);
      const json = await res.json();
      return (json.cells || []).find((c) => c.user === "alice@inflight.test") ?? null;
    };

    // Start the streaming turn and keep it open in the background.
    const controller = new AbortController();
    const slow = await fetch(`${gw.base}/api/slow`, { headers: { cookie: alice }, signal: controller.signal });
    assert.equal(slow.status, 200, "the streaming request must reach the cell");
    const reader = slow.body.getReader();
    void (async () => { try { while (!(await reader.read()).done) {} } catch { /* aborted */ } })();

    let cell = null;
    for (let i = 0; i < 60 && !cell; i++) {
      cell = await cellFor();
      if (cell?.state !== "running") cell = null;
      else break;
      await sleep(200);
    }
    assert.ok(cell && cell.pid > 0, "the cell must be running with a pid");

    // Past the idle cutoff AND at least one reaper tick: still running.
    await sleep(7_000);
    const during = await cellFor();
    assert.ok(during && during.state === "running", "an in-flight SSE must protect the cell from the reaper");
    assert.equal(during.pid, cell.pid, "the same process must still be serving the stream");

    // End the stream, let the cell sit idle past the window: now it is reaped.
    controller.abort();
    const deadline = Date.now() + 20_000;
    let after = during;
    while (Date.now() < deadline) {
      after = await cellFor();
      if (!after || after.state !== "running") break;
      await sleep(500);
    }
    assert.ok(!after || after.state !== "running", "once the request ends and the window lapses the cell is reaped");
  } finally {
    await gw?.stop();
    await oidc.close();
    await rm(root, { recursive: true, force: true });
  }
});
