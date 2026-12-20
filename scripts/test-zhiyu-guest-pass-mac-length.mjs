// fix-zhiyu-guest-pass-mac-length: a malformed visitor pass must fail
// verification, never throw. The old code passed an attacker-length MAC
// straight into crypto.timingSafeEqual, which raises RangeError on a length
// mismatch; an async route turns that into an unhandled rejection and
// process-guards exits the whole gateway (all cells drop).
//
// Run: node --test scripts/test-zhiyu-guest-pass-mac-length.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { signGuestPass, verifyGuestPass } from "../gateway/zhiyu/guest-auth.js";

const SECRET = "guest-secret";

test("malformed MAC length returns null instead of throwing RangeError", () => {
  // `?tty=a.b` / Cookie `zy_guest=a.b` — the public routes feed this straight in.
  for (const raw of ["a.b", "x.abc", "body.", ".mac", "a".repeat(20) + ".b", "a.b.c", "%2E"]) {
    assert.doesNotThrow(() => verifyGuestPass(SECRET, raw), `raw=${raw}`);
    assert.equal(verifyGuestPass(SECRET, raw), null, `raw=${raw} must not verify`);
  }
});

test("async route shape: a malformed pass settles without a rejection", async () => {
  // Mirrors guestSeat(): the helper is awaited inside an async handler. A
  // synchronous throw here becomes an unhandled rejection under Express 4.
  await assert.doesNotReject(async () => {
    const pass = verifyGuestPass(SECRET, "a.b");
    assert.equal(pass, null);
  });
});

test("negative: a correctly signed pass still verifies", () => {
  const exp = Math.floor(Date.now() / 1000) + 60;
  const tty = signGuestPass(SECRET, { roomId: "room-1", ref: "g_ref1", expSec: exp });
  const pass = verifyGuestPass(SECRET, tty);
  assert.equal(pass?.roomId, "room-1");
  assert.equal(pass?.ref, "g_ref1");
  // Wrong secret is the other half of the same check.
  assert.equal(verifyGuestPass("wrong-secret", tty), null);
});
