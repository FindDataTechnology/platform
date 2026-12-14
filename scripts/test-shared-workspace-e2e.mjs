// 5.1 end-to-end: a machine's desired set carries a shared workspace; a pseudo
// runner claims a unit through a REAL fd-workspace-service; the machine reports
// the claim snapshot; the cloud derives health from it. One test, the whole
// chain: desired → claim → report → health. No UI, API-driven.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "ws-e2e-"));
const PY = process.env.FD_WS_PYTHON || "python3";
const havePy = spawnSync(PY, ["-c", "import fd_workspace_mcp.service"], { stdio: "ignore" }).status === 0;

const { registerFleetMachineRoutes, deriveMachineHealth } = await import("../gateway/fleet-machines-routes.js");
const { createAppAuth } = await import("../gateway/app-auth.js");
const { createMpBindings } = await import("../gateway/mp-bindings.js");
const { createFleetMachinesStore } = await import("../gateway/fleet-machines-store.js");
const { createCellReportDoor, createDesiredFleetDoor } = await import("../gateway/cell-report.js");
const express = (await import("express")).default;
const _fetch = globalThis.fetch;
const safeFetch = (url, init = {}) => _fetch(url, { ...init, signal: AbortSignal.timeout(8000) });

async function startService(root, port) {
  const p = spawn(PY, ["-m", "fd_workspace_mcp.service", "--listen", `127.0.0.1:${port}`, "--single", root], { stdio: "ignore" });
  for (let i = 0; i < 40; i++) {
    try { if ((await safeFetch(`http://127.0.0.1:${port}/healthz`)).ok) return p; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("service did not come up");
}

test("5.1 end-to-end: desired workspace → claim → report → cloud health", { skip: !havePy && "fd_workspace_mcp not importable" }, async () => {
  const root = path.join(TMP, "disk");
  fs.mkdirSync(root, { recursive: true });
  const PORT = 15981;
  const svc = await startService(root, PORT);
  try {
    // ── cloud side: appAuth + machines store + doors + routes ──────────────
    const bindings = createMpBindings({ file: path.join(TMP, "mp.json") });
    const appAuth = createAppAuth({ tokenSecret: "s", ttlHours: 1, bindings: bindings.load ? bindings : null });
    const now = Date.now;
    const store = createFleetMachinesStore({ file: path.join(TMP, "store.json"), now });
    await store.load();

    // Operator declares, on this machine, a desired set that carries a workspace.
    store.recordDesired("dev-x", [{ packId: "p1", agentId: "a1", enabled: true }], {
      ownerEmail: "op@test",
      workspace: { root, members: ["a1", "a2"] },
    });

    const app = express();
    app.use(express.json());
    const reportDoor = createCellReportDoor({ appAuth, machines: store, env: {} });
    const desiredDoor = createDesiredFleetDoor({ appAuth, machines: store });
    app.post("/api/gateway/cell-report", (req, res) => void reportDoor.handle(req, res));
    app.get("/api/gateway/desired-fleet", (req, res) => void desiredDoor.handle(req, res));
    registerFleetMachineRoutes({ app, appAuth, machines: store, bindings });
    const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;

    // Pair the machine, get its token.
    const code = bindings.issueBindCode("op@test", ["admin"]).code;
    const pair = await appAuth.pair({ code, deviceId: "dev-x", pubkey: crypto.randomBytes(32).toString("base64url"), label: "x", kind: "steward" });
    assert.equal(pair.ok, true, pair.error);
    const auth = { authorization: `Bearer ${pair.token}`, "content-type": "application/json" };

    // ── STEP 1: machine pulls desired → sees the workspace ─────────────────
    const desired = await (await safeFetch(`${base}/api/gateway/desired-fleet`, { headers: auth })).json();
    assert.deepEqual(desired.workspace, { root, members: ["a1", "a2"] }, "machine sees the desired workspace");

    // ── STEP 2: a pseudo-runner claims a unit on that disk (real service) ───
    const claim = await safeFetch(`http://127.0.0.1:${PORT}/v1/claim/u1`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ holder: "a1" }) });
    assert.equal(claim.status, 200, "runner claimed the unit on the shared disk");
    // A second member is denied — real mutual exclusion on the disk.
    const denied = await safeFetch(`http://127.0.0.1:${PORT}/v1/claim/u1`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ holder: "a2" }) });
    assert.equal(denied.status, 409, "second member denied");

    // ── STEP 3: machine reports the claim snapshot (cell_detail) ───────────
    const claims = (await (await safeFetch(`http://127.0.0.1:${PORT}/v1/claims`)).json()).map((c) => ({ unit: c.unit, holder: c.holder?.owner, state: c.state, age: c.age }));
    await safeFetch(`${base}/api/gateway/cell-report`, { method: "POST", headers: auth, body: JSON.stringify({ kind: "detail", payload: { at: Date.now(), workspace: desired.workspace, workspace_claims: claims } }) });

    // ── STEP 4: cloud sees the claim + the effective workspace ─────────────
    const row = store.get("dev-x");
    assert.equal(row.detail.workspace_claims[0].unit, "u1");
    assert.equal(row.detail.workspace_claims[0].holder, "a1");
    assert.equal(row.detail.workspace_claims[0].state, "running");
    assert.deepEqual(row.detail.workspace, { root, members: ["a1", "a2"] });
    const health = deriveMachineHealth(row, { now });
    assert.equal(health.alerts.some((a) => a.kind === "workspace_claim"), false, "running claim is healthy");

    // ── STEP 5: release → report shows the claim gone; a stalled report alerts
    await safeFetch(`http://127.0.0.1:${PORT}/v1/release/u1`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ holder: "a1" }) });
    await safeFetch(`${base}/api/gateway/cell-report`, { method: "POST", headers: auth, body: JSON.stringify({ kind: "detail", payload: { at: Date.now(), workspace_claims: [{ unit: "u1", holder: "a1", state: "dead", age: 900 }] } }) });
    const health2 = deriveMachineHealth(store.get("dev-x"), { now });
    assert.ok(health2.alerts.some((a) => a.kind === "workspace_claim"), "dead claim raises a health alert");

    server.close();
  } finally {
    svc.kill("SIGKILL");
  }
});
