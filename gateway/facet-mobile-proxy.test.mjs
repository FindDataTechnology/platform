// gateway/facet-proxy.js — /api/facet/mobile/* forwarding (mobile-clients).
//
// The mini-program talks to the 壹座 origin only; its multi-machine pages call
// /api/facet/mobile/{machines,projects,work} there and the gateway proxies the
// prefix onto FACET carrying the verified mp identity under the internal
// credential. Pins: (1) the request reaches FACET's exact path/method/body,
// (2) the gateway-built identity headers ride along (never the caller's own
// x-facet-user), (3) an anonymous caller is forwarded without identity so
// FACET answers 401 as usual.
//
// Run: node --test gateway/facet-mobile-proxy.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerFacetProxy, facetForwardHeaders } from "./facet-proxy.js";

async function boot({ resolveUser, fetchImpl }) {
  const app = express();
  registerFacetProxy(app, {
    base: "http://facet.internal",
    token: "facet-internal-token",
    resolveUser,
    fetchImpl,
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test("forwarded identity headers are gateway-built and never copied from the caller", () => {
  const h = facetForwardHeaders({
    user: { email: "mp@example.com", groups: ["g"] },
    token: "t",
    authorization: "Bearer mp-token",
    contentType: "application/json",
  });
  assert.equal(h["x-facet-token"], "t");
  assert.equal(h.Authorization, "Bearer mp-token");
  assert.deepEqual(JSON.parse(Buffer.from(h["x-facet-user"], "base64url").toString()), {
    email: "mp@example.com",
    groups: ["g"],
  });
});

test("GET /api/facet/mobile/machines reaches FACET with the verified user", async () => {
  const calls = [];
  const seen = await boot({
    resolveUser: (req) => (req.headers.authorization === "Bearer mp-token" ? { email: "mp@example.com", groups: ["g"] } : null),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true, machines: [{ id: "win-xinru2", online: true }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  try {
    const res = await fetch(`${seen.base}/api/facet/mobile/machines`, { headers: { authorization: "Bearer mp-token" } });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, machines: [{ id: "win-xinru2", online: true }] });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://facet.internal/api/facet/mobile/machines");
    assert.equal(calls[0].init.method, "GET");
    assert.equal(calls[0].init.headers["x-facet-token"], "facet-internal-token");
    const forwarded = JSON.parse(Buffer.from(calls[0].init.headers["x-facet-user"], "base64url").toString());
    assert.equal(forwarded.email, "mp@example.com");
  } finally {
    await seen.close();
  }
});

test("POST /api/facet/mobile/work forwards method + JSON body; anonymous loses identity", async () => {
  const calls = [];
  const seen = await boot({
    resolveUser: () => null,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: false, error: "Authentication required" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    },
  });
  try {
    const res = await fetch(`${seen.base}/api/facet/mobile/work`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-facet-user": Buffer.from(JSON.stringify({ email: "attacker@example.com" })).toString("base64url") },
      body: JSON.stringify({ project: "facet", prompt: "status" }),
    });
    assert.equal(res.status, 401);
    assert.equal(calls[0].url, "http://facet.internal/api/facet/mobile/work");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers["x-facet-user"], undefined, "caller-supplied identity must never be forwarded");
    assert.equal(calls[0].init.headers["x-facet-token"], undefined);
    assert.equal(Buffer.from(calls[0].init.body).toString(), JSON.stringify({ project: "facet", prompt: "status" }));
  } finally {
    await seen.close();
  }
});