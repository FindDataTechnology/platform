#!/usr/bin/env node
// Anonymous page routing at the shard router (park-platform-cells-across-nodes).
//
//   node --test scripts/test-router-entry.mjs
//
// Regression 2026-12-04: with the edge pointed at the router, a logged-out
// visitor to "/" got {"error":"Authentication required"} instead of the login
// redirect, because only /healthz, /api/config and a few auth prefixes were
// forwarded unauthenticated. Page/static requests must reach shard 0; API
// requests stay 401 at the router.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createRouterServer } from "../gateway/router-entry.js";
import { shardFor } from "../gateway/shard.js";

const A = { host: "shard0", port: 3100 };
const B = { host: "shard1", port: 3100 };

function fakeRes() {
  return {
    status: null,
    writeHead(status) {
      this.status = status;
    },
    end() {},
  };
}

function harness() {
  const calls = [];
  const { handle } = createRouterServer({
    count: 2,
    executors: [A, B],
    overrides: null,
    resolveUser: (req) => (req.headers["x-test-email"] ? { email: req.headers["x-test-email"] } : null),
    forwardHttp: (_req, _res, target) => calls.push(target),
    forwardUpgrade: () => {},
  });
  return { handle, calls };
}

const anonReq = (url) => ({ url, headers: {} });

test("anonymous page requests are forwarded to shard 0", () => {
  const { handle, calls } = harness();
  for (const url of ["/", "/chat", "/inbox", "/assets/app.js", "/favicon.ico"]) {
    const res = fakeRes();
    handle(anonReq(url), res);
    assert.equal(res.status, null, `${url} must be forwarded, not answered`);
    assert.equal(calls.length > 0, true, `${url} must reach an executor`);
    assert.deepEqual([calls.at(-1).host, calls.at(-1).port], [A.host, A.port], `${url} must go to shard 0`);
  }
});

test("anonymous API requests still stop at the router with 401", () => {
  const { handle, calls } = harness();
  for (const url of ["/api/me", "/api/chat/send"]) {
    const res = fakeRes();
    handle(anonReq(url), res);
    assert.equal(res.status, 401, `${url} must be 401`);
    assert.equal(calls.length, 0, `${url} must not be forwarded`);
  }
});

test("public surface (healthz/config/auth) is forwarded even though it is not a page", () => {
  const { handle, calls } = harness();
  for (const url of ["/healthz", "/api/config", "/auth/login", "/api/auth/me"]) {
    const res = fakeRes();
    handle(anonReq(url), res);
    assert.equal(res.status, null, `${url} must be forwarded`);
    assert.deepEqual([calls.at(-1).host, calls.at(-1).port], [A.host, A.port], `${url} must go to shard 0`);
  }
});

test("authenticated requests are routed by shard, not by page/API shape", () => {
  const { handle, calls } = harness();
  const email = "some-user@example.com";
  const expected = shardFor(email, 2) === 0 ? A : B;
  for (const url of ["/", "/api/me"]) {
    const res = fakeRes();
    handle({ url, headers: { "x-test-email": email } }, res);
    assert.equal(res.status, null);
    assert.deepEqual([calls.at(-1).host, calls.at(-1).port], [expected.host, expected.port], `${url} must follow the shard decision`);
  }
});
