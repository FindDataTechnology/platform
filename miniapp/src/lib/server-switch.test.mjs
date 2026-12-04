// History drawer server switch (openspec: fix-mobile-auth-refresh-and-server-switch
// task 3.1): a CHANGED origin must go through switchBase (token reset + fresh
// auth probe); only an unchanged origin may reuse the identity via reconnectNow.

import test from "node:test";
import assert from "node:assert/strict";
import { serverChangeAction } from "./server-switch.ts";

test("changed origin → switch (switchBase), never a bare reconnect", () => {
  assert.equal(serverChangeAction("https://b.example.com", "https://a.example.com"), "switch");
});

test("unchanged origin → reconnect (identity still valid)", () => {
  assert.equal(serverChangeAction("https://a.example.com", "https://a.example.com"), "reconnect");
});
