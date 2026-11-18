// Outbound-capability contract (make-im-lane-outbound-capable 1.1).
// Run: node --test scripts/test-bot-outbound-capabilities.mjs
//
// The point of this test is the TABLE, not the plumbing: every platform app
// declares its outbound shape next to its own sending code, and the binding
// face reads that declaration instead of guessing. A wrong table entry is a
// "bound but silently undeliverable" bug in production — exactly the 2026-11-18
// shape — so the assertions are literal per platform.

import test from "node:test";
import assert from "node:assert/strict";

import { outboundCapabilityFor, outboundCapabilityOfBot, OUTBOUND_MODES } from "../server/bots/adapter.js";

test("each platform declares its outbound shape", () => {
  // url-keyed: credentials travel in the URL/body, no caller-IP allowlist.
  assert.equal(outboundCapabilityFor("telegram").mode, "url-keyed");
  assert.equal(outboundCapabilityFor("feishu").mode, "url-keyed");
  // Proactive but IP-gated: an egress change breaks sending while credentials stay valid.
  assert.equal(outboundCapabilityFor("wecom").mode, "proactive-ip-gated");
  assert.equal(outboundCapabilityFor("wechat-oa").mode, "proactive-ip-gated");
  // Passive only: no unprompted send path exists at all.
  assert.equal(outboundCapabilityFor("wecom-bot").mode, "passive-window");
});

test("every declared mode is in the closed set", () => {
  for (const type of ["telegram", "feishu", "wecom", "wechat-oa", "wecom-bot"]) {
    const { mode } = outboundCapabilityFor(type);
    assert.ok(OUTBOUND_MODES.includes(mode), `${type}: ${mode} is not a known mode`);
    assert.notEqual(mode, "none", `${type} must declare a real outbound shape`);
  }
});

test("inbound is true for every platform that can receive, and only for those", () => {
  for (const type of ["telegram", "feishu", "wecom", "wechat-oa", "wecom-bot"]) {
    assert.equal(outboundCapabilityFor(type).inbound, true, `${type} receives messages`);
  }
});

test("an unknown type has no outbound path (never a guessed one)", () => {
  assert.deepEqual(outboundCapabilityFor("nope-not-a-platform"), { mode: "none", inbound: false });
  assert.deepEqual(outboundCapabilityFor(undefined), { mode: "none", inbound: false });
});

test("a generic channel row answers for the platform it was bound to", () => {
  // The row's own type says nothing about sending; the binding does.
  assert.equal(
    outboundCapabilityOfBot({ type: "channel", credentials: { platform: "wecom" } }).mode,
    "proactive-ip-gated",
  );
  assert.equal(
    outboundCapabilityOfBot({ type: "channel", credentials: { platform: "wecom-bot" } }).mode,
    "passive-window",
  );
  // Unbound channel row: awaiting-connection, so no outbound story yet.
  assert.equal(outboundCapabilityOfBot({ type: "channel", credentials: {} }).mode, "none");
  // A plain row defers to its own type.
  assert.equal(outboundCapabilityOfBot({ type: "telegram" }).mode, "url-keyed");
});
