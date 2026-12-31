// /external/:appId proxy auth posture (reconcile-external-proxy-auth-posture).
//
// The file header promises "strips any client-supplied Authorization" and
// "the browser never sees ... its credentials". These tests pin that promise:
// the server-held token is authoritative and a same-origin page script cannot
// replace it. The only escape hatch is an explicit per-app allow-list
// (EXTERNAL_AUTH_PASSTHROUGH, ids, default empty).
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { registerExternalServiceRoutes } from "../server/routes/external-services.js";

// Upstream echo: records the Authorization header it actually received.
async function startUpstream() {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ url: req.url, authorization: req.headers.authorization ?? null });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, seen, base: `http://127.0.0.1:${server.address().port}` };
}

async function startProxy(apps) {
  const app = express();
  app.use(express.json());
  registerExternalServiceRoutes({
    app,
    catalog: { getExternalServices: () => apps },
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test("client Authorization cannot replace the server-held token", async (t) => {
  const upstream = await startUpstream();
  const proxy = await startProxy([
    { id: "tokened", kind: "external-service", url: upstream.base, apiKey: "server-secret" },
  ]);
  t.after(() => {
    proxy.server.close();
    upstream.server.close();
  });

  const res = await fetch(`${proxy.base}/external/tokened/api/me`, {
    headers: { authorization: "Bearer evil" },
  });
  assert.equal(res.status, 200);
  assert.equal(upstream.seen.at(-1).authorization, "Bearer server-secret");
});

test("server-held token is injected when the client sends none", async (t) => {
  const upstream = await startUpstream();
  const proxy = await startProxy([
    { id: "tokened2", kind: "external-service", url: upstream.base, apiKey: "server-secret" },
  ]);
  t.after(() => {
    proxy.server.close();
    upstream.server.close();
  });

  await fetch(`${proxy.base}/external/tokened2/api/me`);
  assert.equal(upstream.seen.at(-1).authorization, "Bearer server-secret");
});

test("client Authorization is stripped when no server token exists", async (t) => {
  const upstream = await startUpstream();
  const proxy = await startProxy([
    { id: "public", kind: "external-service", url: upstream.base },
  ]);
  t.after(() => {
    proxy.server.close();
    upstream.server.close();
  });

  await fetch(`${proxy.base}/external/public/api/me`, {
    headers: { authorization: "Bearer evil" },
  });
  assert.equal(upstream.seen.at(-1).authorization, null);
});

test("EXTERNAL_AUTH_PASSTHROUGH opts only the listed app into client auth", async (t) => {
  process.env.EXTERNAL_AUTH_PASSTHROUGH = "session-app";
  t.after(() => {
    delete process.env.EXTERNAL_AUTH_PASSTHROUGH;
  });

  const upstream = await startUpstream();
  const proxy = await startProxy([
    { id: "session-app", kind: "external-service", url: upstream.base },
    { id: "other-app", kind: "external-service", url: upstream.base },
  ]);
  t.after(() => {
    proxy.server.close();
    upstream.server.close();
  });

  await fetch(`${proxy.base}/external/session-app/api/me`, {
    headers: { authorization: "Bearer caller-token" },
  });
  assert.equal(upstream.seen.at(-1).authorization, "Bearer caller-token");

  await fetch(`${proxy.base}/external/other-app/api/me`, {
    headers: { authorization: "Bearer caller-token" },
  });
  assert.equal(upstream.seen.at(-1).authorization, null);
});
