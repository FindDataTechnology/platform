// Gateway ⇄ cell transport: an upstream that dies AFTER sending headers must
// fail the client fast, not leave it waiting on a body that never ends
// (UND_ERR_BODY_TIMEOUT). A normal stream must still arrive whole.
//
//   node --test scripts/test-gateway-proxy-upstream-death.mjs

import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { proxyHttp } from "../gateway/proxy.js";

async function withServers(upstreamHandler, fn) {
  const upstream = http.createServer(upstreamHandler);
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const target = { host: "127.0.0.1", port: upstream.address().port, headers: {} };
  const front = http.createServer((req, res) => proxyHttp(req, res, target));
  await new Promise((r) => front.listen(0, "127.0.0.1", r));
  try {
    await fn({ frontPort: front.address().port });
  } finally {
    // closeAllConnections so a hung (pre-fix) response cannot block the run.
    front.closeAllConnections?.();
    upstream.closeAllConnections?.();
    await new Promise((r) => front.close(r));
    await new Promise((r) => upstream.close(r));
  }
}

// Resolve with how the client-side response actually ended, bounded — a hang
// yields the "timeout" outcome instead of blocking the suite.
function readClient(port) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (outcome, body) => {
      if (settled) return;
      settled = true;
      resolve({ outcome, body });
    };
    const timer = setTimeout(() => done("timeout", null), 1500);
    const req = http.request({ port, path: "/stream" }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        clearTimeout(timer);
        done("end", body);
      });
      res.on("aborted", () => {
        clearTimeout(timer);
        done("aborted", body);
      });
      res.on("error", () => {
        clearTimeout(timer);
        done("error", body);
      });
    });
    req.on("error", () => {
      clearTimeout(timer);
      done("error", null);
    });
    req.end();
  });
}

test("upstream death after headers never hangs the client", async () => {
  await withServers(
    (_req, res) => {
      // Promise a 100-byte body, deliver part, then drop the socket.
      res.writeHead(200, { "content-length": "100" });
      res.write("partial");
      setTimeout(() => res.socket.destroy(), 20);
    },
    async ({ frontPort }) => {
      const { outcome, body } = await readClient(frontPort);
      assert.notEqual(outcome, "timeout", "client must not hang on a dead upstream");
      assert.notEqual(outcome, "end", "a truncated body must not look complete");
      assert.equal(body, "partial", "already-received bytes are preserved");
    },
  );
});

test("a normal long stream is delivered in full, not truncated", async () => {
  const payload = "x".repeat(1000);
  await withServers(
    (_req, res) => {
      res.writeHead(200, { "content-length": String(payload.length) });
      res.write(payload.slice(0, 400));
      setTimeout(() => res.end(payload.slice(400)), 20);
    },
    async ({ frontPort }) => {
      const { outcome, body } = await readClient(frontPort);
      assert.equal(outcome, "end");
      assert.equal(body, payload);
    },
  );
});

test("idle timeout closes a silent stream when configured", async () => {
  const prev = process.env.GATEWAY_PROXY_IDLE_TIMEOUT_MS;
  process.env.GATEWAY_PROXY_IDLE_TIMEOUT_MS = "50";
  try {
    await withServers(
      // Headers, one chunk, then silence forever (no end, no close).
      (_req, res) => {
        res.writeHead(200, { "content-length": "1000" });
        res.write("start");
      },
      async ({ frontPort }) => {
        const { outcome, body } = await readClient(frontPort);
        assert.notEqual(outcome, "timeout", "idle timeout must terminate the client");
        assert.notEqual(outcome, "end");
        assert.equal(body, "start");
      },
    );
  } finally {
    if (prev === undefined) delete process.env.GATEWAY_PROXY_IDLE_TIMEOUT_MS;
    else process.env.GATEWAY_PROXY_IDLE_TIMEOUT_MS = prev;
  }
});
