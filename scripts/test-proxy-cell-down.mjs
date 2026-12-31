#!/usr/bin/env node
// ── Cell-down error response must not leak the executor address ─────────────
//
//   node --test scripts/test-proxy-cell-down.mjs
//
// respondCellDown is the one place every forwarding failure is serialized. The
// upstream error message carries the executor's loopback host:port
// ("connect ECONNREFUSED 127.0.0.1:3123") — infrastructure detail a client must
// never learn. The client gets a generic message; the sanitized detail is
// logged for operators.

import assert from "node:assert/strict";
import { test } from "node:test";
import { respondCellDown } from "../gateway/proxy.js";

function fakeReq() {
  return { method: "GET", url: "/api/x", headers: {} };
}

function fakeRes() {
  const out = { status: null, headers: null, body: null };
  out.writeHead = (status, headers) => {
    out.status = status;
    out.headers = headers || {};
  };
  out.end = (body) => {
    out.body = body == null ? "" : String(body);
  };
  return out;
}

test("cell-down JSON error is generic and leaks no executor host:port", () => {
  const err = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:41234"), { code: "ECONNREFUSED" });
  const res = fakeRes();
  respondCellDown(fakeReq(), res, err);
  assert.equal(res.status, 502);
  assert.deepEqual(JSON.parse(res.body), { error: "Cell unavailable" });
  assert.doesNotMatch(res.body, /127\.0\.0\.1:41234/);
});

test("cell-down logs the sanitized error for operators", () => {
  const err = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:41234"), { code: "ECONNREFUSED" });
  const original = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args.join(" "));
  try {
    respondCellDown(fakeReq(), fakeRes(), err);
  } finally {
    console.error = original;
  }
  const logged = lines.join("\n");
  assert.match(logged, /ECONNREFUSED/, "the failure kind is still diagnosable");
  assert.doesNotMatch(logged, /127\.0\.0\.1:41234/, "the log redacts the executor address");
});
