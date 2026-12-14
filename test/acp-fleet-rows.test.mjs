// give-acp-members-fleet-tools 2.1: ACP http-shaped fleet rows are the SAME
// data as dsh rows (same endpoint, same owner, same identity), only the wire
// shape differs (headers array vs record). Red before: no test for the ACP
// variant, so a drift in url/headers between the two shapes was undetectable.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fleetBridgeEndpoint, fleetBridgeAcpRows, fleetBridgeMcpRows, FLEET_BRIDGE_SERVERS } from "../agent-runner/fleet-bridge-rows.js";

const ORIGIN = "http://127.0.0.1:12345";
const MOUNT = "http://platform.example:3100/api/runner-fleet";
const TOKEN = "tok-abc";
const HOST_TOKEN = "host-secret";
const OWNER = " Owner-A@Example.COM ";
const IDENTITY = { fleetId: "flt-1", memberId: "mem-1", persona: "pm" };

test("fleetBridgeEndpoint: single source of truth for both shapes", () => {
  const endpoint = fleetBridgeEndpoint(ORIGIN, { token: TOKEN, bridgeBase: MOUNT, hostToken: HOST_TOKEN, owner: OWNER, identity: IDENTITY });
  assert.ok(endpoint, "has endpoint");
  assert.deepEqual(endpoint.servers.map(s => s.serverName), [...FLEET_BRIDGE_SERVERS]);
  for (const s of endpoint.servers) {
    assert.equal(s.url, `${ORIGIN}/${s.serverName}/mcp`);
    // Headers is a RECORD (dsh shape)
    assert.equal(s.headers["x-fleet-bridge-base"], MOUNT);
    assert.equal(s.headers["x-fleet-bridge-token"], TOKEN);
    assert.equal(s.headers["x-fleet-host-token"], HOST_TOKEN);
    assert.equal(s.headers["x-fleet-bridge-owner"], "owner-a@example.com");
    assert.equal(s.headers["x-fleet-fleet-id"], "flt-1");
    assert.equal(s.headers["x-fleet-member-id"], "mem-1");
    assert.equal(s.headers["x-fleet-persona"], "pm");
  }
});

test("fleetBridgeAcpRows: same endpoint, http shape (headers ARRAY of {name,value})", () => {
  const acpRows = fleetBridgeAcpRows(ORIGIN, { token: TOKEN, bridgeBase: MOUNT, hostToken: HOST_TOKEN, owner: OWNER, identity: IDENTITY });
  assert.equal(acpRows.length, FLEET_BRIDGE_SERVERS.length);
  for (const row of acpRows) {
    assert.equal(row.type, "http");
    assert.ok(FLEET_BRIDGE_SERVERS.includes(row.name));
    assert.equal(row.url, `${ORIGIN}/${row.name}/mcp`);
    // headers is an ARRAY of {name,value} — the installed SDK McpServerHttp shape
    const hdr = Object.fromEntries(row.headers.map(({name,value}) => [name, value]));
    assert.equal(hdr["x-fleet-bridge-base"], MOUNT);
    assert.equal(hdr["x-fleet-bridge-token"], TOKEN);
    assert.equal(hdr["x-fleet-host-token"], HOST_TOKEN);
    assert.equal(hdr["x-fleet-bridge-owner"], "owner-a@example.com");
    assert.equal(hdr["x-fleet-fleet-id"], "flt-1");
    assert.equal(hdr["x-fleet-member-id"], "mem-1");
    assert.equal(hdr["x-fleet-persona"], "pm");
  }
});

test("fleetBridgeAcpRows vs fleetBridgeMcpRows: SAME url & header SET from SAME input", () => {
  const acp = fleetBridgeAcpRows(ORIGIN, { token: TOKEN, bridgeBase: MOUNT, hostToken: HOST_TOKEN, owner: OWNER, identity: IDENTITY });
  const dsh = fleetBridgeMcpRows(ORIGIN, { token: TOKEN, bridgeBase: MOUNT, hostToken: HOST_TOKEN, owner: OWNER, identity: IDENTITY });
  // Sort by serverName to compare
  const byName = (r) => r.name ?? r.config.serverName;
  acp.sort((a,b) => byName(a).localeCompare(byName(b)));
  dsh.sort((a,b) => byName(a).localeCompare(byName(b)));
  for (let i = 0; i < acp.length; i++) {
    assert.equal(acp[i].url, dsh[i].config.url, `url matches for ${FLEET_BRIDGE_SERVERS[i]}`);
    const acpHdr = Object.fromEntries(acp[i].headers.map(({name,value}) => [name, value]));
    assert.deepEqual(acpHdr, dsh[i].config.headers, `headers match for ${FLEET_BRIDGE_SERVERS[i]}`);
  }
});

test("fleetBridgeAcpRows: empty when origin missing", () => {
  assert.deepEqual(fleetBridgeAcpRows(null, { bridgeBase: MOUNT }), []);
  assert.deepEqual(fleetBridgeAcpRows("", { bridgeBase: MOUNT }), []);
});

test("fleetBridgeAcpRows: empty when bridgeBase missing (no gateway mount = no honest row)", () => {
  assert.deepEqual(fleetBridgeAcpRows(ORIGIN, { token: TOKEN }), [], "missing base ⇒ no row (never a dead one that 404s)");
  assert.deepEqual(fleetBridgeAcpRows(ORIGIN, { bridgeBase: "   " }), [], "blank base ⇒ no row");
});

test("fleetBridgeAcpRows: owner header only when owner known (no default)", () => {
  const withOwner = fleetBridgeAcpRows(ORIGIN, { bridgeBase: MOUNT, owner: OWNER });
  const noOwner = fleetBridgeAcpRows(ORIGIN, { bridgeBase: MOUNT, owner: "" });
  const nullOwner = fleetBridgeAcpRows(ORIGIN, { bridgeBase: MOUNT, owner: null });
  const undefOwner = fleetBridgeAcpRows(ORIGIN, { bridgeBase: MOUNT, owner: undefined });
  for (const row of withOwner) {
    const hdr = Object.fromEntries(row.headers.map(({name,value}) => [name, value]));
    assert.equal(hdr["x-fleet-bridge-owner"], "owner-a@example.com");
  }
  for (const row of noOwner) {
    const hdr = Object.fromEntries(row.headers.map(({name,value}) => [name, value]));
    assert.equal(hdr["x-fleet-bridge-owner"], undefined, "empty string owner ⇒ no header");
  }
  for (const row of nullOwner) {
    const hdr = Object.fromEntries(row.headers.map(({name,value}) => [name, value]));
    assert.equal(hdr["x-fleet-bridge-owner"], undefined, "null owner ⇒ no header");
  }
  for (const row of undefOwner) {
    const hdr = Object.fromEntries(row.headers.map(({name,value}) => [name, value]));
    assert.equal(hdr["x-fleet-bridge-owner"], undefined, "undefined owner ⇒ no header");
  }
});

test("fleetBridgeAcpRows: identity headers only when fleetId AND memberId both present", () => {
  const complete = fleetBridgeAcpRows(ORIGIN, { bridgeBase: MOUNT, identity: IDENTITY });
  const noFleetId = fleetBridgeAcpRows(ORIGIN, { bridgeBase: MOUNT, identity: { memberId: "m", persona: "x" } });
  const noMemberId = fleetBridgeAcpRows(ORIGIN, { bridgeBase: MOUNT, identity: { fleetId: "f", persona: "x" } });
  const noPersona = fleetBridgeAcpRows(ORIGIN, { bridgeBase: MOUNT, identity: { fleetId: "f", memberId: "m" } });
  for (const row of complete) {
    const hdr = Object.fromEntries(row.headers.map(({name,value}) => [name, value]));
    assert.equal(hdr["x-fleet-fleet-id"], "flt-1");
    assert.equal(hdr["x-fleet-member-id"], "mem-1");
    assert.equal(hdr["x-fleet-persona"], "pm");
  }
  for (const row of noFleetId) {
    const hdr = Object.fromEntries(row.headers.map(({name,value}) => [name, value]));
    assert.equal(hdr["x-fleet-fleet-id"], undefined, "missing fleetId ⇒ no identity headers");
    assert.equal(hdr["x-fleet-member-id"], undefined);
    assert.equal(hdr["x-fleet-persona"], undefined);
  }
  for (const row of noMemberId) {
    const hdr = Object.fromEntries(row.headers.map(({name,value}) => [name, value]));
    assert.equal(hdr["x-fleet-fleet-id"], undefined, "missing memberId ⇒ no identity headers");
    assert.equal(hdr["x-fleet-member-id"], undefined);
  }
  for (const row of noPersona) {
    const hdr = Object.fromEntries(row.headers.map(({name,value}) => [name, value]));
    assert.equal(hdr["x-fleet-fleet-id"], "f");
    assert.equal(hdr["x-fleet-member-id"], "m");
    assert.equal(hdr["x-fleet-persona"], undefined, "no persona ⇒ no persona header");
  }
});

test("source-level: #spawnAcpChild gates fleet rows on public_facing !== true && inputRequestOwner", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { dirname, join } = await import("node:path");
  const __filename = fileURLToPath(import.meta.url);
  const src = readFileSync(join(dirname(__filename), "..", "agent-runner", "manager.js"), "utf8");
  // Gate: public_facing !== true && inputRequestOwner — expressed either as a
  // single condition or as an if/else chain that records the skip reason
  // (give-acp-members-fleet-tools 3.1).
  assert.match(
    src,
    /descriptor\.public_facing !== true && inputRequestOwner|if \(descriptor\.public_facing === true\) \{\s*recordAcpBridgeSkip\([^)]*\)/,
    "ACP fleet rows guarded by public-facing + owner gate",
  );
  // Calls fleetBridgeAcpRows via #fleetBridgeAcpRows
  assert.match(src, /#fleetBridgeAcpRows\(inputRequestOwner.*descriptor\.fleet_post/, "calls fleetBridgeAcpRows with owner + fleet_post identity");
  // Does NOT CALL #withFleetBridge in ACP path DEFINITION (the first #spawnAcpChild is a call site, the definition is async #spawnAcpChild)
  const defStart = src.indexOf("async #spawnAcpChild");
  assert.ok(defStart >= 0, "async #spawnAcpChild definition not found");
  const acpRegion = src.slice(defStart, defStart + 8000);
  // Look for call pattern (#withFleetBridge with parens), not comment
  const callMatches = acpRegion.match(/#withFleetBridge\(/g) ?? [];
  assert.equal(callMatches.length, 0, "ACP path DEFINITION does not CALL dsh #withFleetBridge (comments excluded)");
});

test("fleetBridgeLastStatus: skip reason wins state on a warm process", async () => {
  const bridge = await import("../agent-runner/fleet-bridge.js");
  const rows = await import("../agent-runner/fleet-bridge-rows.js");
  bridge.recordFleetBridgeStatus("/tmp/o517-warm", { state: "ok", origin: "http://gw.test" }, { log() {}, warn() {} });
  rows.recordAcpBridgeSkip("public-facing agent excluded");
  const st = bridge.fleetBridgeLastStatus();
  assert.equal(st.state, "skipped", "hot process: skip must surface as state");
  assert.equal(st.acpSkip, "public-facing agent excluded");
  assert.equal(st.origin, "http://gw.test", "probe verdict preserved");
  rows.recordAcpBridgeSkip("");
  assert.equal(bridge.fleetBridgeLastStatus().state, "ok");
});
