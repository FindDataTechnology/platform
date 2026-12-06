#!/usr/bin/env node
// ── A steward device token is not a user session on the cell ────────────────
//
// fix-steward-token-session-eligible. App/steward tokens share MP_TOKEN_SECRET
// with mini-program tokens. The gateway's sessionEligibleToken refuses
// kind:"steward"; the cell's mpUserFromToken did not, so a reporting-only
// device credential opened the full account surface.
//
// Run: node --test scripts/test-mp-token-kind.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { mpUserFromToken } from "../server/auth.js";

const req = () => ({ headers: { authorization: "Bearer whatever" } });
const ctx = (payload) => ({ mpAuth: { verifyToken: () => payload } });

test("a steward-kind token yields no session", () => {
  const identity = mpUserFromToken(ctx({ email: "owner@x", groups: [], did: "d1", kind: "steward" }), req());
  assert.equal(identity, null, "steward tokens are reporting-door only");
});

test("a mini-program token (no kind) still yields a session", () => {
  const identity = mpUserFromToken(ctx({ email: "owner@x", groups: ["g"] }), req());
  assert.deepEqual(identity, { email: "owner@x", groups: ["g"], mp: true });
});

test("an app-kind device token still yields a session", () => {
  const identity = mpUserFromToken(ctx({ email: "owner@x", groups: [], did: "d1", kind: "app" }), req());
  assert.deepEqual(identity, { email: "owner@x", groups: [], mp: true });
});

test("an invalid token still yields no session", () => {
  assert.equal(mpUserFromToken(ctx(null), req()), null);
});
