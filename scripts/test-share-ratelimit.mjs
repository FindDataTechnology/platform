// ── Share rate limiter: bucket on the real client, aggregate IPv6 /64 ───────
//
// Behind Caddy every reader shares the proxy's socket address, so the old
// limiter let one anonymous attacker 429 all readers; a direct IPv6 reader
// could rotate /128 addresses to escape. These are the unit-level pins; the
// HTTP 429 + Retry-After path stays in scripts/test-session-share.mjs.
//
// Run: node --test scripts/test-share-ratelimit.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter } from "../gateway/share.js";

const req = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers });
const proxy = "127.0.0.1";

test("two real clients behind one proxy do not share a bucket", () => {
  const allow = createRateLimiter({ max: 2 });
  // Attacker exhausts their own bucket through the proxy.
  assert.equal(allow(req(proxy, { "x-forwarded-for": "203.0.113.9" })), true);
  assert.equal(allow(req(proxy, { "x-forwarded-for": "203.0.113.9" })), true);
  assert.equal(allow(req(proxy, { "x-forwarded-for": "203.0.113.9" })), false);
  // A different client through the same proxy still has its full allowance.
  assert.equal(allow(req(proxy, { "x-forwarded-for": "198.51.100.7" })), true);
});

test("the rightmost XFF hop is the client (earlier hops are caller-supplied)", () => {
  const allow = createRateLimiter({ max: 1 });
  assert.equal(allow(req(proxy, { "x-forwarded-for": "1.1.1.1, 198.51.100.7" })), true);
  assert.equal(allow(req(proxy, { "x-forwarded-for": "2.2.2.2, 198.51.100.7" })), false, "same real client");
  assert.equal(allow(req(proxy, { "x-forwarded-for": "198.51.100.7" })), false);
});

test("an untrusted direct peer cannot spoof XFF", () => {
  const allow = createRateLimiter({ max: 1 });
  assert.equal(allow(req("203.0.113.50", { "x-forwarded-for": "1.1.1.1" })), true);
  assert.equal(allow(req("203.0.113.50", { "x-forwarded-for": "2.2.2.2" })), false, "same socket = same bucket");
});

test("IPv6 rotates within a /64 but stays in one bucket", () => {
  const allow = createRateLimiter({ max: 2 });
  assert.equal(allow(req("2001:db8:1:2::1")), true);
  assert.equal(allow(req("2001:db8:1:2::abcd")), true);
  assert.equal(allow(req("2001:db8:1:2::ffff")), false, "same /64 must not mint a fresh bucket");
  // A different /64 is a different client.
  assert.equal(allow(req("2001:db8:1:3::1")), true);
});

test("direct sources with different socket addresses stay independent", () => {
  const allow = createRateLimiter({ max: 1 });
  assert.equal(allow(req("198.51.100.1")), true);
  assert.equal(allow(req("198.51.100.1")), false);
  assert.equal(allow(req("198.51.100.2")), true);
});
