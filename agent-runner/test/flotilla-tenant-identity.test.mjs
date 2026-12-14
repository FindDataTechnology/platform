// flotilla tenant identity: the boot notice for the silent `local` fallback.
// Run: node --test agent-runner/test/flotilla-tenant-identity.test.mjs
//
// Task 16.2: `tenantId=null` → `local` is a legitimate single-tenant fallback,
// but in a multi-cell deployment it means every customer shares one session
// partition. The failure must be OBSERVABLE at boot (a structured warn naming
// the missing keys), not discovered later by reading listSessions.

import assert from "node:assert/strict";
import { test } from "node:test";

import { flotillaIdentityBootNotice, sessionIdentityFor } from "../flotilla/index.mjs";

test("lane off → no identity notice (the legacy path has no partition to lose)", () => {
  assert.equal(flotillaIdentityBootNotice({}), null);
  assert.equal(flotillaIdentityBootNotice({ FLOTILLA_ENABLED: "0", FLOTILLA_TENANT_ID: "t" }), null);
});

test("lane on with both ids → no notice", () => {
  assert.equal(
    flotillaIdentityBootNotice({ FLOTILLA_ENABLED: "1", FLOTILLA_TENANT_ID: "t1", FLOTILLA_CELL_ID: "c1" }),
    null,
  );
});

test("lane on with missing ids → structured fallback notice names the missing keys", () => {
  const both = flotillaIdentityBootNotice({ FLOTILLA_ENABLED: "1" });
  assert.equal(both.event, "flotilla.tenant_fallback");
  assert.equal(both.tenantId, null);
  assert.equal(both.cellId, null);
  assert.deepEqual(both.missing, ["FLOTILLA_TENANT_ID", "FLOTILLA_CELL_ID"]);
  assert.match(both.message, /isolation is OFF/);

  const tenantOnly = flotillaIdentityBootNotice({ FLOTILLA_ENABLED: "1", FLOTILLA_TENANT_ID: "t1" });
  assert.equal(tenantOnly.tenantId, "t1");
  assert.equal(tenantOnly.cellId, null);
  assert.deepEqual(tenantOnly.missing, ["FLOTILLA_CELL_ID"]);

  const cellOnly = flotillaIdentityBootNotice({ FLOTILLA_ENABLED: "1", FLOTILLA_CELL_ID: "c1" });
  assert.deepEqual(cellOnly.missing, ["FLOTILLA_TENANT_ID"]);
});

test("a malformed switch is flotillaConfigFromEnv's error, not an identity claim", () => {
  assert.equal(flotillaIdentityBootNotice({ FLOTILLA_ENABLED: "maybe" }), null);
});

test("the state the notice reports: session identity really falls back to local", () => {
  const identity = sessionIdentityFor({ task: { source: "unknown" }, env: {} });
  assert.deepEqual(identity, { tenantId: "local", cellId: "local" });
});
