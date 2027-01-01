// Kernel economic provider (openspec: converge-kernel-consumption-and-attribution).
//
// The host's cascade behind createEconomicRoute MUST answer exactly like the
// direct credential resolver on the same fixture: tool > server > user > none.
// Each test asserts route result === direct result, so the adapter can never
// drift into a second cascade.

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kernel-economic-"));
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.CREDENTIAL_SECRET = "test-credential-material";

const db = await import("../db.js");
await db.initDb();
const { encryptCredential } = await import("../lib/credential-crypto.js");
const { resolveCredentialField } = await import("../lib/credential-resolve.js");
const { economicRoute, credentialProvider, resolveCredentialViaKernel } = await import(
  "../lib/kernel-economic-provider.js"
);

test.after(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {} });

// The full-lookup shape (server + tool), so every fixture exercises the cascade.
const request = (owner) => ({
  owner, scope: "mcp:default", field: "api_key", server: "srv", tool: "tool1",
});

test("route is the kernel seam with the host provider plugged in", async () => {
  assert.equal(economicRoute.available, true);
  assert.equal(typeof credentialProvider.resolve, "function");
  assert.equal(credentialProvider.meter({ tokens: 1 }, "mcp:default"), null);
  const envelope = await credentialProvider.resolve({ owner: null });
  assert.deepEqual(envelope, { model: null, provider: null, credential: null });
});

test("tool hit: route matches the direct cascade", async () => {
  const owner = "tool@x.io";
  db.setUserCredential(owner, "mcp:default", "api_key", await encryptCredential("user-key"));
  db.setServerCredentialOverride(owner, "srv", "api_key", await encryptCredential("server-key"));
  db.setToolCredentialOverride(owner, "srv", "tool1", "api_key", await encryptCredential("tool-key"));

  const viaRoute = await resolveCredentialViaKernel(request(owner));
  assert.deepEqual(viaRoute, await resolveCredentialField(request(owner)));
  assert.deepEqual(viaRoute, { value: "tool-key", layer: "tool" });
});

test("server hit: route matches the direct cascade", async () => {
  const owner = "server@x.io";
  db.setUserCredential(owner, "mcp:default", "api_key", await encryptCredential("user-key"));
  db.setServerCredentialOverride(owner, "srv", "api_key", await encryptCredential("server-key"));

  const viaRoute = await resolveCredentialViaKernel(request(owner));
  assert.deepEqual(viaRoute, await resolveCredentialField(request(owner)));
  assert.deepEqual(viaRoute, { value: "server-key", layer: "server" });
});

test("user hit: route matches the direct cascade", async () => {
  const owner = "user@x.io";
  db.setUserCredential(owner, "mcp:default", "api_key", await encryptCredential("user-key"));

  const viaRoute = await resolveCredentialViaKernel(request(owner));
  assert.deepEqual(viaRoute, await resolveCredentialField(request(owner)));
  assert.deepEqual(viaRoute, { value: "user-key", layer: "user" });
});

test("none: route matches the direct cascade and never borrows", async () => {
  const owner = "none@x.io";
  const viaRoute = await resolveCredentialViaKernel(request(owner));
  assert.deepEqual(viaRoute, await resolveCredentialField(request(owner)));
  assert.deepEqual(viaRoute, { value: null, layer: "none" });

  const machine = await resolveCredentialViaKernel({ owner: null, scope: "mcp:default", field: "api_key" });
  assert.deepEqual(machine, { value: null, layer: "none" });
});
