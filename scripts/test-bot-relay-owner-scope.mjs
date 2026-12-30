// Regression: the owner-scoped relay only serves THIS cell's owner, from a
// request the gateway addressed to this cell (fix-cross-tenant-machine-
// credential-exposure task 3.2).
//
// Run: node --test scripts/test-bot-relay-owner-scope.mjs

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";

const TOKEN = "relay-scope-token";
process.env.BOTS_RELAY_TOKEN = TOKEN;
process.env.CELL_USER_EMAIL = "alice@example.com";
process.env.CELL_GATEWAY_SECRET = "alice-cell-credential";

const { registerBotRelayRoutes, RELAY_PREFIX } = await import("../server/routes/bot-relay.js");

let server;
let base;
before(() => {
  const app = express();
  registerBotRelayRoutes({ app });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());

const post = (body, headers = {}) =>
  fetch(`${base}${RELAY_PREFIX}owner`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, ...headers },
    body: JSON.stringify(body),
  });

test("another owner is refused before any send", async () => {
  const res = await post(
    { owner: "bob@example.com", text: "hi" },
    { "x-cloud-gateway-secret": "alice-cell-credential" },
  );
  assert.equal(res.status, 403);
});

test("own owner from a sibling cell credential is refused", async () => {
  const res = await post(
    { owner: "alice@example.com", text: "hi" },
    { "x-cloud-gateway-secret": "bob-cell-credential" },
  );
  assert.equal(res.status, 403);
});
