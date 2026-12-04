#!/usr/bin/env node
// ── A2A forward failure must not leak the executor address ──────────────────
//
//   node --test scripts/test-team-directory-a2a-leak.mjs
//
// Same leak class as respondCellDown: the team-directory `forward` hop builds
// its own http.request to the cell's loopback port, and a transport failure
// ("connect ECONNREFUSED 127.0.0.1:3123") was serialized straight into the
// client body. The caller gets a generic message; the redacted detail is logged.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:net";
import { PassThrough } from "node:stream";
import { registerTeamDirectoryRoutes } from "../gateway/team-directory.js";

// Bind then release a port so a connect to it is refused deterministically.
function closedPort() {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function fakeApp() {
  const routes = new Map();
  const record = (method) => (path, handler) => routes.set(`${method} ${path}`, handler);
  return {
    routes,
    get: record("GET"),
    post: record("POST"),
    all: record("ALL"),
  };
}

function fakeRes() {
  const out = { headersSent: false, status: null, body: null };
  out.status = (code) => {
    out.status = code;
    return out;
  };
  out.json = (payload) => {
    out.body = payload;
    out.headersSent = true;
    return out;
  };
  out.writeHead = () => {
    out.headersSent = true;
  };
  out.end = () => {};
  return out;
}

async function drive(port) {
  const app = fakeApp();
  registerTeamDirectoryRoutes(app, {
    directory: { snapshot: async () => ({ cards: [] }) },
    resolveUser: () => ({ email: "caller@example.com" }),
    rejectUnauthenticated: () => {},
    findCell: (id) => (id === "cell-1" ? { cellId: "cell-1", port } : null),
    secret: "s3cret",
    forwardedFor: () => ({}),
  });
  const handler = app.routes.get("POST /api/teams/:cellId/:handle/a2a");
  assert.ok(handler, "a2a route registered");
  const req = new PassThrough();
  req.method = "POST";
  req.url = "/api/teams/cell-1/team/a2a";
  req.headers = {};
  req.params = { cellId: "cell-1", handle: "team" };
  const res = fakeRes();
  handler(req, res);
  req.end("{}");
  for (let i = 0; i < 100 && !res.headersSent; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  return res;
}

test("a2a forward failure body is generic and leaks no executor host:port", async () => {
  const port = await closedPort();
  const res = await drive(port);
  assert.equal(res.status, 502);
  assert.equal(res.body?.error?.code, "internal_error");
  assert.ok(res.body?.error?.message, "keeps the error.message key");
  assert.doesNotMatch(JSON.stringify(res.body), new RegExp(`127\\.0\\.0\\.1:${port}`));
});

test("a2a forward failure is logged with the address redacted", async () => {
  const port = await closedPort();
  const original = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args.join(" "));
  try {
    await drive(port);
  } finally {
    console.error = original;
  }
  const logged = lines.join("\n");
  assert.match(logged, /ECONNREFUSED/, "the failure kind is still diagnosable");
  assert.doesNotMatch(logged, new RegExp(`127\\.0\\.0\\.1:${port}`), "log redacts the executor address");
});
