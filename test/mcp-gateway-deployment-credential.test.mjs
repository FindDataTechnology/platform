#!/usr/bin/env node
// ── First-party gateway servers: deployment-credential fallback ─────────────
//
// `mcp.finddatatech.cloud` is this deployment's own gateway. A server behind
// it is served by the platform itself, and the deployment holds a token that
// speaks for it — but until now a user who had not connected the market
// credential got NOTHING: the install gate refused every such entry
// (`credential-required`) and the profile writer omitted rows already
// installed against the gateway. Measured 2026-12-07/08 on fd-prod: a
// 承诺市场 pack declaring six `fd-commitment-registry` tools installed with
// all five MCP refs refused, extension_configs had no row, the cell's
// mcp.patch.yml had no server, and the chat tool face had no `get_commitment`.
//
// The rule pinned here:
//   1. gateway URL + no user credential + deployment token ⇒ row kept, token
//      injected (install gate says installable);
//   2. gate is URL-scoped: a DIRECT url never inherits the deployment token —
//      without a user credential that row is omitted (fail closed);
//   3. no deployment token + no user credential ⇒ omitted (fail closed, the
//      pre-change behaviour);
//   4. the user's own credential WINS when present (attribution is not
//      silently replaced by the deployment identity).
//
//   node --test test/mcp-gateway-deployment-credential.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-deploy-cred-"));
process.env.DB_PATH = path.join(TMP, "platform.db");
process.env.PLATFORM_DATA_DIR = TMP;
process.env.DSH_HOME = path.join(TMP, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });
delete process.env.MCP_GATEWAY_DEPLOY_TOKEN;
delete process.env.AGENT_SERVING_REGISTRY_TOKEN;

const db = await import("../db.js");
await db.initDb();
const creds = await import("../credential-refs.js");
const registry = await import("../registry-credentials.js");

const EMAIL = "gateway-deploy@example.test";
const GATEWAY_URL = "https://mcp.finddatatech.cloud/fd-commitment-registry/mcp";
const DIRECT_URL = "http://cheap6.mesh.finddata.cn:31897/mcp";

function userToken(token = "user-market-token") {
  db.setRegistryCredential({
    email: registry.ownerKey(EMAIL),
    token,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  });
}

function clearUserToken() {
  db.deleteRegistryCredential(registry.ownerKey(EMAIL));
}

test("gateway URL + deployment token + no user credential => row kept, deployment token injected", () => {
  clearUserToken();
  process.env.MCP_GATEWAY_DEPLOY_TOKEN = "deploy-gateway-token";
  const servers = { "fd-commitment-registry": { url: GATEWAY_URL, credentialRef: "registry" } };
  const { servers: out, omitted } = creds.resolveCredentials(servers, EMAIL);
  assert.deepEqual(omitted, []);
  assert.equal(out["fd-commitment-registry"].headers.Authorization, "Bearer deploy-gateway-token");
});

test("the deployment fallback also accepts AGENT_SERVING_REGISTRY_TOKEN (already in every cell env)", () => {
  clearUserToken();
  delete process.env.MCP_GATEWAY_DEPLOY_TOKEN;
  process.env.AGENT_SERVING_REGISTRY_TOKEN = "serving-registry-token";
  const servers = { "fd-commitment-registry": { url: GATEWAY_URL, credentialRef: "registry" } };
  const { servers: out } = creds.resolveCredentials(servers, EMAIL);
  assert.equal(out["fd-commitment-registry"].headers.Authorization, "Bearer serving-registry-token");
  delete process.env.AGENT_SERVING_REGISTRY_TOKEN;
});

test("direct URL never inherits the deployment token => omitted (fail closed)", () => {
  clearUserToken();
  process.env.MCP_GATEWAY_DEPLOY_TOKEN = "deploy-gateway-token";
  const servers = { "fd-lex-direct": { url: DIRECT_URL, credentialRef: "registry" } };
  const { servers: out, omitted } = creds.resolveCredentials(servers, EMAIL);
  assert.deepEqual(omitted, [{ ref: "registry", names: ["fd-lex-direct"] }]);
  assert.equal(out["fd-lex-direct"], undefined);
});

test("no deployment token and no user credential => omitted (pre-change behaviour)", () => {
  clearUserToken();
  delete process.env.MCP_GATEWAY_DEPLOY_TOKEN;
  delete process.env.AGENT_SERVING_REGISTRY_TOKEN;
  const servers = { "fd-commitment-registry": { url: GATEWAY_URL, credentialRef: "registry" } };
  const { servers: out, omitted } = creds.resolveCredentials(servers, EMAIL);
  assert.deepEqual(omitted, [{ ref: "registry", names: ["fd-commitment-registry"] }]);
  assert.equal(out["fd-commitment-registry"], undefined);
});

test("the user's own credential wins over the deployment token", () => {
  clearUserToken();
  userToken("user-market-token");
  process.env.MCP_GATEWAY_DEPLOY_TOKEN = "deploy-gateway-token";
  const servers = { "fd-commitment-registry": { url: GATEWAY_URL, credentialRef: "registry" } };
  const { servers: out } = creds.resolveCredentials(servers, EMAIL);
  assert.equal(out["fd-commitment-registry"].headers.Authorization, "Bearer user-market-token");
  clearUserToken();
});

test("install gate: gateway entry is installable on the deployment token alone", () => {
  clearUserToken();
  process.env.MCP_GATEWAY_DEPLOY_TOKEN = "deploy-gateway-token";
  assert.equal(creds.credentialInstallable("registry", EMAIL, { url: GATEWAY_URL }), true);
  // The user-level status is untouched: the connection card still reads
  // "not connected" so the UI keeps offering the attribution-carrying path.
  assert.equal(creds.credentialConnected("registry", EMAIL), false);
  // URL-scoped: a direct entry keeps the old refusal.
  assert.equal(creds.credentialInstallable("registry", EMAIL, { url: DIRECT_URL }), false);
  delete process.env.MCP_GATEWAY_DEPLOY_TOKEN;
  assert.equal(creds.credentialInstallable("registry", EMAIL, { url: GATEWAY_URL }), false);
});

test("deploymentGatewayToken() is null off the gateway host", () => {
  process.env.MCP_GATEWAY_DEPLOY_TOKEN = "deploy-gateway-token";
  assert.equal(creds.deploymentGatewayToken({ url: GATEWAY_URL }), "deploy-gateway-token");
  assert.equal(creds.deploymentGatewayToken({ url: DIRECT_URL }), null);
  assert.equal(creds.deploymentGatewayToken(null), null);
  delete process.env.MCP_GATEWAY_DEPLOY_TOKEN;
});

test("the pack install gate accepts the gateway entry and names the same ref", async () => {
  // The exact decision `installMcpRef` makes for this entry (one function, so
  // the test cannot drift from the install path).
  clearUserToken();
  process.env.MCP_GATEWAY_DEPLOY_TOKEN = "deploy-gateway-token";
  const packStore = await import("../pack-store.js");
  const entry = {
    name: "fd-commitment-registry",
    configTemplate: { url: GATEWAY_URL, headers: { Authorization: "Bearer <your_token>" } },
    groups: [],
  };
  const gate = packStore.credentialGateForEntry(entry, EMAIL);
  assert.deepEqual(gate, { refName: "registry", ok: true });
  // Feature-off shape: the same entry is refused, so the fallback is the only
  // thing that changed.
  delete process.env.MCP_GATEWAY_DEPLOY_TOKEN;
  assert.deepEqual(packStore.credentialGateForEntry(entry, EMAIL), { refName: "registry", ok: false });
});
