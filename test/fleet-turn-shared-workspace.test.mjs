// land-fleet-workspace-on-run-domain 5.3 — the CELL turn-time claim client.
//
// These tests pin the contract the real turn path depends on: resolution
// (declaration / member allow-list / root boundary), fail-closed claim
// (200/409/401/unreachable), heartbeat renewal, and release.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resolveTurnFleetWorkspace,
  claimSharedWorkspaceForTurn,
  startWorkspaceHeartbeat,
  releaseSharedWorkspace,
  holderForMember,
} from "../server/fleet-shared-workspace.js";
import { deriveSharedWorkspaceUnit } from "../lib/agent-serving.js";

const ROOT_BASE = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-ws-root-"));
const ENV = { WORKSPACE_SERVICE_URL: "http://workspace.test", WORKSPACE_SERVICE_TOKEN: "wst_test", WORKSPACE_ROOT: ROOT_BASE, CELL_ID: "cellA" };
const JOB = { sourceTag: { fleetId: "fleet_1", memberId: "m_1" } };

function fakeDb(fleet) {
  return { getFleet: (id) => (id === fleet?.id ? fleet : null) };
}

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null, headers: init.headers || {} });
    const out = handler(String(url), init);
    return { status: out.status, ok: out.status >= 200 && out.status < 300, json: async () => out.body };
  };
  fn.calls = calls;
  return fn;
}

const FLEET = {
  id: "fleet_1",
  ownerEmail: "Owner@Example.com",
  workspace: { root: path.join(ROOT_BASE, "team"), members: ["m_1", "m_2"] },
};

test("no declaration → null (legacy path)", () => {
  assert.equal(resolveTurnFleetWorkspace(JOB, { db: fakeDb({ id: "fleet_1", ownerEmail: "o@x", workspace: null }), env: ENV }), null);
  assert.equal(resolveTurnFleetWorkspace({ sourceTag: {} }, { db: fakeDb(FLEET), env: ENV }), null);
});

test("declaration resolves to tenant=owner, unit=disk, root=declared", () => {
  const spec = resolveTurnFleetWorkspace(JOB, { db: fakeDb(FLEET), env: ENV });
  assert.equal(spec.tenant, "owner@example.com");
  // unit is the DISK (`deriveSharedWorkspaceUnit`), never the fleet id: the same
  // directory declared by another fleet, or by a desktop seat without a fleet id,
  // must claim the same lease — otherwise two writers hold "a lock" each.
  assert.equal(spec.unit, deriveSharedWorkspaceUnit(path.join(ROOT_BASE, "team")));
  assert.notEqual(spec.unit, "fleet_1", "租约键不得是舰队身份");
  assert.equal(spec.root, path.join(ROOT_BASE, "team"));
  assert.equal(spec.memberId, "m_1");
});

test("member outside the allowed list does not share", () => {
  const job = { sourceTag: { fleetId: "fleet_1", memberId: "m_3" } };
  assert.equal(resolveTurnFleetWorkspace(job, { db: fakeDb(FLEET), env: ENV }), null);
});

test("root outside WORKSPACE_ROOT is refused, not silently used", () => {
  const fleet = { ...FLEET, workspace: { root: "/etc/passwd", members: [] } };
  const spec = resolveTurnFleetWorkspace(JOB, { db: fakeDb(fleet), env: ENV });
  assert.equal(spec.code, "workspace_root_outside");
  assert.match(spec.error, /outside WORKSPACE_ROOT/);
});

test("claim 200 acquires, creates the root, holder names the cell+member", async () => {
  const doFetch = fakeFetch(() => ({ status: 200, body: { ok: true, reason: "acquired" } }));
  const spec = resolveTurnFleetWorkspace(JOB, { db: fakeDb(FLEET), env: ENV });
  assert.ok(!fs.existsSync(spec.root));
  const out = await claimSharedWorkspaceForTurn(spec, { env: ENV, doFetch });
  assert.equal(out.ok, true);
  assert.equal(out.holder, "cell:cellA:m_1");
  assert.ok(fs.existsSync(spec.root));
  const call = doFetch.calls[0];
  assert.equal(call.method, "POST");
  assert.equal(call.url, `http://workspace.test/v1/tenants/owner%40example.com/claim/${deriveSharedWorkspaceUnit(path.join(ROOT_BASE, "team"))}`);
  assert.deepEqual(call.body, { holder: "cell:cellA:m_1" });
  assert.equal(call.headers.authorization, "Bearer wst_test");
});

test("claim 409 is contention — refused with the current holder", async () => {
  const doFetch = fakeFetch(() => ({ status: 409, body: { ok: false, reason: "claimed", holder: { owner: "cell:cellB:m_2" } } }));
  const spec = resolveTurnFleetWorkspace(JOB, { db: fakeDb(FLEET), env: ENV });
  const out = await claimSharedWorkspaceForTurn(spec, { env: ENV, doFetch });
  assert.equal(out.ok, false);
  assert.equal(out.code, "workspace_unit_claimed");
  assert.equal(out.holder, "cell:cellB:m_2");
});

test("claim 401 and unreachable are distinct fail-closed codes", async () => {
  const spec = resolveTurnFleetWorkspace(JOB, { db: fakeDb(FLEET), env: ENV });
  const unauth = await claimSharedWorkspaceForTurn(spec, { env: ENV, doFetch: fakeFetch(() => ({ status: 401, body: { error: "unauthorized" } })) });
  assert.equal(unauth.code, "workspace_unauthorized");
  const down = await claimSharedWorkspaceForTurn(spec, {
    env: ENV,
    doFetch: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(down.code, "workspace_unreachable");
});

test("no service configured refuses a declared workspace", async () => {
  const spec = resolveTurnFleetWorkspace(JOB, { db: fakeDb(FLEET), env: ENV });
  const out = await claimSharedWorkspaceForTurn(spec, { env: {}, doFetch: fakeFetch(() => ({ status: 200, body: { ok: true } })) });
  assert.equal(out.ok, false);
  assert.equal(out.code, "workspace_service_unconfigured");
});

test("heartbeat renews with the same holder and stops cleanly", async () => {
  const doFetch = fakeFetch(() => ({ status: 200, body: { ok: true } }));
  const hb = startWorkspaceHeartbeat({ tenant: "owner@example.com", unit: "fleet_1", holder: "cell:cellA:m_1", env: ENV, doFetch, intervalMs: 30 });
  await new Promise((r) => setTimeout(r, 80));
  hb.stop();
  assert.ok(doFetch.calls.length >= 2);
  assert.equal(doFetch.calls[0].url, "http://workspace.test/v1/tenants/owner%40example.com/renew/fleet_1");
  assert.deepEqual(doFetch.calls[0].body, { holder: "cell:cellA:m_1" });
});

test("release posts the holder and reports ok", async () => {
  const doFetch = fakeFetch(() => ({ status: 200, body: { ok: true } }));
  const out = await releaseSharedWorkspace({ tenant: "owner@example.com", unit: "fleet_1", holder: "cell:cellA:m_1", env: ENV, doFetch });
  assert.equal(out.ok, true);
  assert.equal(doFetch.calls[0].url, "http://workspace.test/v1/tenants/owner%40example.com/release/fleet_1");
});

test("holderForMember names cell and member", () => {
  assert.equal(holderForMember("m_9", { CELL_ID: "abc" }), "cell:abc:m_9");
  assert.equal(holderForMember("m_9", {}), "cell:local:m_9");
});

test("worker-pool lane is a first-class claimant (5.3 regression guard)", () => {
  // The live 2026-12-08 drill found this gap: runOnWorker is a PARALLEL path
  // beside runCronJobTurn and never enters it, so the serial claim was
  // invisible to worker-carried member turns. The pool must resolve/claim/
  // heartbeat/release and land the child cwd on the declared root.
  const src = fs.readFileSync(new URL("../server/worker-slots.js", import.meta.url), "utf8");
  const start = src.indexOf("async function runOnWorker");
  const end = src.indexOf("const exec = engine.beginExecution", start);
  assert.ok(start > 0 && end > start, "runOnWorker section not found");
  const lane = src.slice(start, end);
  assert.match(lane, /resolveTurnFleetWorkspace\(task\)/);
  assert.match(lane, /claimSharedWorkspaceForTurn/);
  assert.match(lane, /startWorkspaceHeartbeat/);
  assert.match(lane, /releaseSharedWorkspace/);
  assert.match(lane, /共享盘 cwd 未切换/);
});
