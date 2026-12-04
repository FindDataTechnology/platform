// History drawer server switch (openspec: fix-mobile-auth-refresh-and-server-switch
// task 3.1): a CHANGED origin must clear the old instance's token/email and go
// through switchBase; only an unchanged origin may reuse the identity.

import test from "node:test";
import assert from "node:assert/strict";
import { serverChange } from "./server-switch.ts";

test("changed origin → switch + clear identity (token/email of the old instance)", () => {
  assert.deepEqual(serverChange("https://b.example.com", "https://a.example.com"), {
    kind: "switch",
    clearIdentity: true,
  });
});

test("unchanged origin → reconnect, identity kept", () => {
  assert.deepEqual(serverChange("https://a.example.com", "https://a.example.com"), {
    kind: "reconnect",
    clearIdentity: false,
  });
});
