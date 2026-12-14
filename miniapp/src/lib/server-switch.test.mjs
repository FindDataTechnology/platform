// Server-address change policy (openspec: fix-mobile-login-switch-clear-token):
// a CHANGED origin must clear the old instance's token/email and switch;
// unchanged keeps identity; empty input is not an address change at all.
// The negative case is built in: if a change stopped calling clearToken(),
// the asserted call count drops to 0 and this test goes red.

import test from "node:test";
import assert from "node:assert/strict";
import { applyServerChange, serverChange } from "./server-switch.ts";

function deps() {
  const calls = [];
  return {
    calls,
    deps: {
      setBaseUrl: (u) => calls.push(["setBaseUrl", u]),
      clearToken: () => calls.push(["clearToken"]),
      recordEmail: (e) => calls.push(["recordEmail", e]),
    },
  };
}

test("changed origin → clears token + email, then switch", () => {
  const h = deps();
  const action = applyServerChange(" https://b.example.com/ ", "https://a.example.com", h.deps);
  assert.deepEqual(action, { kind: "switch", clearIdentity: true });
  assert.deepEqual(h.calls, [
    ["setBaseUrl", "https://b.example.com"],
    ["clearToken"],
    ["recordEmail", ""],
  ], "old-origin identity MUST be cleared before the new-origin probe");
});

test("unchanged origin → keeps identity and reconnects", () => {
  const h = deps();
  const action = applyServerChange("https://a.example.com", "https://a.example.com", h.deps);
  assert.deepEqual(action, { kind: "reconnect", clearIdentity: false });
  assert.deepEqual(h.calls, [], "no token/email touched when the origin is the same");
});

test("empty input → no change, nothing cleared", () => {
  const h = deps();
  assert.equal(applyServerChange("   ", "https://a.example.com", h.deps), null);
  assert.deepEqual(h.calls, []);
});

test("serverChange flags identity clearing only on a real change", () => {
  assert.deepEqual(serverChange("b", "a"), { kind: "switch", clearIdentity: true });
  assert.deepEqual(serverChange("a", "a"), { kind: "reconnect", clearIdentity: false });
});
