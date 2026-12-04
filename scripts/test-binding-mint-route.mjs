#!/usr/bin/env node
// ── The gateway door on the credential-owner routes is fail-closed ──────────
//
// fix-cell-gateway-secret-fail-open. Before this, `!secret ||` let an
// unconfigured CELL_GATEWAY_SECRET admit every caller, and the identity came
// from body.email — a request could mint bindings for any address it named.
//
// Pins:
//   · no secret configured ⇒ 401, even with forged headers/body;
//   · wrong secret ⇒ 401; right secret but no identity header ⇒ 401;
//   · right secret + x-forwarded-email ⇒ the HEADER identity is used (body
//     email naming a different, account-less user does not become the subject).
//
// Run: node --test scripts/test-binding-mint-route.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "binding-route-"));
process.env.PLATFORM_DATA_DIR = TMP;
process.env.DB_PATH = path.join(TMP, "platform.db");
process.env.DSH_HOME = path.join(TMP, "dsh");
process.env.MCP_CONFIG_PATH = path.join(TMP, "mcp.json");
delete process.env.CELL_GATEWAY_SECRET;

const db = await import("../db.js");
const connectorCredentials = await import("../connector-credentials.js");
const { registerBindingMintRoutes } = await import("../server/routes/binding-mint.js");

const OWNER = "owner@example.test";
const VICTIM = "victim@example.test";

await db.initDb();
connectorCredentials.store({ email: OWNER, slot: "default", token: "oct_parent" });
db.setConnectorCredentialActive(OWNER, "default");

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

async function startServer() {
  const app = express();
  registerBindingMintRoutes(app);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (body, headers = {}) =>
    fetch(`${base}/api/gateway/binding-mint-batch`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  return { server, call };
}

test("no secret configured ⇒ 401 even with forged headers and body", async () => {
  const { server, call } = await startServer();
  try {
    const r = await call(
      { email: VICTIM, packId: "p", agentIds: ["a"] },
      { "x-forwarded-email": VICTIM, "x-cloud-gateway-secret": "anything" },
    );
    assert.equal(r.status, 401, "an unconfigured secret must refuse, not admit");
  } finally {
    server.close();
  }
});

test("wrong secret and missing identity header ⇒ 401", async () => {
  process.env.CELL_GATEWAY_SECRET = "s3cret";
  const { server, call } = await startServer();
  try {
    const wrong = await call(
      { email: OWNER, packId: "p", agentIds: ["a"] },
      { "x-forwarded-email": OWNER, "x-cloud-gateway-secret": "nope" },
    );
    assert.equal(wrong.status, 401);
    const noIdentity = await call(
      { email: OWNER, packId: "p", agentIds: ["a"] },
      { "x-cloud-gateway-secret": "s3cret" },
    );
    assert.equal(noIdentity.status, 401, "the secret alone is not an identity");
  } finally {
    delete process.env.CELL_GATEWAY_SECRET;
    server.close();
  }
});

test("identity comes from the gateway header, never body.email", async () => {
  process.env.CELL_GATEWAY_SECRET = "s3cret";
  const { server, call } = await startServer();
  try {
    // The header names the account holder; the body names someone with no
    // account. If the body were believed, this would be 409 no_account.
    const r = await call(
      { email: VICTIM, packId: "p", agentIds: ["a"] },
      { "x-forwarded-email": OWNER, "x-cloud-gateway-secret": "s3cret" },
    );
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.deepEqual(r.body.granted, []);
  } finally {
    delete process.env.CELL_GATEWAY_SECRET;
    server.close();
  }
});
