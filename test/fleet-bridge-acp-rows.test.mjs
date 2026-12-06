// give-acp-members-fleet-tools 1.2 / 2.1 / 5.2: ACP's http-shaped fleet rows share
// the same endpoint source as dsh's rows. Same origin + opts → same URL + header
// set. Absence (no origin / no bridgeBase) → [].
import { test } from "node:test";
import assert from "node:assert/strict";
import { fleetBridgeAcpRows, fleetBridgeMcpRows, fleetBridgeEndpoint } from "../agent-runner/fleet-bridge-rows.js";

const OPTS = { token: "t", owner: "owner@example.com", bridgeBase: "http://gw/api/runner-fleet", hostToken: "h" };

test("fleetBridgeAcpRows returns both fleet servers as http rows", () => {
  const rows = fleetBridgeAcpRows("http://origin", OPTS);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.name), ["fleet", "fleet-architect"]);
  for (const row of rows) {
    assert.equal(row.type, "http");
    assert.equal(row.url, `http://origin/${row.name}/mcp`);
  }
});

test("ACP and dsh rows share the same endpoint source", () => {
  const acp = fleetBridgeAcpRows("http://origin", OPTS);
  const endpoint = fleetBridgeEndpoint("http://origin", OPTS);
  assert.equal(acp.length, endpoint.servers.length);
  for (let i = 0; i < acp.length; i++) {
    assert.equal(acp[i].url, endpoint.servers[i].url);
    const acpHeaders = new Map(acp[i].headers.map((h) => [h.name, h.value]));
    for (const [k, v] of Object.entries(endpoint.servers[i].headers)) {
      assert.equal(acpHeaders.get(k), v, `header ${k} differs`);
    }
  }
});

test("ACP rows carry the owner header", () => {
  const rows = fleetBridgeAcpRows("http://origin", OPTS);
  for (const row of rows) {
    const owner = row.headers.find((h) => h.name === "x-fleet-bridge-owner");
    assert.equal(owner?.value, "owner@example.com");
  }
});

test("ACP rows empty when origin missing", () => {
  assert.deepEqual(fleetBridgeAcpRows("", OPTS), []);
  assert.deepEqual(fleetBridgeAcpRows(null, OPTS), []);
});

test("ACP rows empty when bridgeBase missing", () => {
  assert.deepEqual(fleetBridgeAcpRows("http://origin", { ...OPTS, bridgeBase: "" }), []);
});

test("fleetBridgeEndpoint is the single source", () => {
  const e = fleetBridgeEndpoint("http://origin", OPTS);
  assert.equal(e.servers.length, 2);
  assert.equal(e.servers[0].serverName, "fleet");
  assert.equal(e.servers[1].serverName, "fleet-architect");
  assert.ok(e.servers[0].headers["x-fleet-bridge-base"]);
});