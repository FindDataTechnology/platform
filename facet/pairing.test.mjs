// facet/pairing.js — withAppBearer device-token eligibility.
//
// The facet service is a phone target too: the 壹座 App pairs against it with
// kind="app" tokens and the mini-program's tokens (no kind claim) must be
// accepted with the gateway's exact standard (sessionEligibleToken: app + mp
// qualify, steward never does). This file pins the three outcomes and the
// base-resolution precedence so a future tightening cannot silently 401 the
// mini program again.
//
// Run: node --test facet/pairing.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withAppBearer } from "./pairing.js";
import { createAppAuth } from "../gateway/app-auth.js";
import { createMpBindings } from "../gateway/mp-bindings.js";
import { signMpJwt } from "../gateway/mp-auth.js";

const SECRET = "test-mp-token-secret";
const now = Math.floor(Date.now() / 1000);
const exp = now + 3600;

function makeAuth() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-pairing-"));
  const bindings = createMpBindings({ file: path.join(dir, "bindings.json") });
  return createAppAuth({ tokenSecret: SECRET, ttlHours: 12, bindings });
}

const req = (authorization) => ({ headers: authorization ? { authorization } : {} });

test("app token (kind=app, did) resolves to the paired account", () => {
  const resolve = withAppBearer(() => null, makeAuth());
  const token = signMpJwt(
    { sub: "device-1", did: "device-1", kind: "app", email: "app@example.com", groups: ["g1"], iat: now, exp },
    SECRET,
  );
  const user = resolve(req(`Bearer ${token}`));
  assert.equal(user.email, "app@example.com");
  assert.equal(user.did, "device-1");
});

test("mini-program token (no kind claim) is accepted, mirroring the gateway", () => {
  const resolve = withAppBearer(() => null, makeAuth());
  const token = signMpJwt(
    { sub: "openid-1", email: "mp@example.com", groups: ["g2"], iat: now, exp },
    SECRET,
  );
  const user = resolve(req(`Bearer ${token}`));
  assert.equal(user?.email, "mp@example.com");
  assert.deepEqual(user?.groups, ["g2"]);
});

test("steward token never speaks for the account on facet", () => {
  const resolve = withAppBearer(() => null, makeAuth());
  const token = signMpJwt(
    { sub: "steward-1", did: "steward-1", kind: "steward", email: "s@example.com", groups: [], iat: now, exp },
    SECRET,
  );
  assert.equal(resolve(req(`Bearer ${token}`)), null);
});

test("missing / malformed / forged bearer and base identity precedence", () => {
  const resolve = withAppBearer((r) => (r.headers["x-forwarded-user"] ? { email: r.headers["x-forwarded-user"] } : null), makeAuth());
  assert.equal(resolve({ headers: {} }), null);
  assert.equal(resolve(req("Basic abc")), null);
  assert.equal(resolve(req("Bearer not-a-jwt")), null);
  const forged = signMpJwt({ sub: "x", email: "x@example.com", iat: now, exp }, "wrong-secret");
  assert.equal(resolve(req(`Bearer ${forged}`)), null);
  // Base resolution (gateway proxy / Logto session) wins when present.
  const viaBase = resolve({ headers: { "x-forwarded-user": "base@example.com", authorization: "Bearer junk" } });
  assert.equal(viaBase.email, "base@example.com");
});