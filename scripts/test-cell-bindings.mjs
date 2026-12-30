#!/usr/bin/env node
// ── Cell-scoped bindings (add-multi-tenant-cloud, tasks 3.1 + 3.2) ───────────
//
// Proves the two halves of the bindings retirement against a real cell:
//
//   3.1 the surviving surface still works — WS `list_bindings` and the REST
//       binding endpoints answer, and the retired `apply_bindings` message has
//       no handler left to answer it.
//   3.2 bindings are cell-scoped startup state — a model saved through the REST
//       endpoint is what the runtime boots on after the cell restarts, rather
//       than something applied later by an inter-user coordinator.
//
// A dummy LLM key is set purely so the profile DECLARES models (the declared
// list is the model list); nothing here calls a model.
//
//   node scripts/test-cell-bindings.mjs

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import WebSocket from "ws";
import { signSession } from "../server/session.js";
import { spawnTestServer } from "./lib/test-server.mjs";
import { waitForHealthy } from "./lib/wait-for-health.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "bindings-test-secret";
const SESSION_SECRET = "bindings-session-secret";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = netServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const cookie = `paas_session=${signSession(
  { email: "dave@cell.test", groups: ["users"], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 },
  SESSION_SECRET,
)}`;

async function startStubOidc() {
  const port = await freePort();
  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${port}`;
    res.setHeader("content-type", "application/json");
    if (req.url.includes("openid-configuration")) {
      return res.end(JSON.stringify({
        issuer: base,
        authorization_endpoint: `${base}/oidc/auth`,
        token_endpoint: `${base}/oidc/token`,
        jwks_uri: `${base}/oidc/jwks`,
      }));
    }
    if (req.url.includes("jwks")) return res.end(JSON.stringify({ keys: [] }));
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return { port, close: () => new Promise((r) => server.close(r)) };
}

if (!(await import("./lib/dsh-available.mjs")).dshRuntimeAvailable()) {
  console.warn("[skip] shared dsh install unavailable — dsh runtime integration skipped (see scripts/lib/dsh-available.mjs)");
  process.exit(0);
}

test("cell-scoped bindings: surface intact, applied at cell start", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "cell-bindings-"));
  const oidc = await startStubOidc();
  const port = await freePort();
  let server;
  let proc;

  const logs = [];
  try {
    server = spawnTestServer({
      cwd: REPO,
      args: [path.join(REPO, "gateway/index.js")],
      storeRoot: root,
      env: {
        ...process.env,
        GATEWAY_PORT: String(port),
        GATEWAY_HOST: "127.0.0.1",
        CELL_DATA_ROOT: path.join(root, "cells"),
        // No cgroup on this host (unit lane): the memory gate is meaningless —
        // the production floor stays on (harden-cell-isolation 5.2 is fail-closed).
        CELL_MEMORY_ADMISSION_FLOOR: "0",
        CELL_GATEWAY_SECRET: SECRET,
        CELL_IDLE_REAP_SECS: "",
        CELL_START_TIMEOUT_MS: "90000",
        SESSION_SECRET,
        LOGTO_ENDPOINT: `http://127.0.0.1:${oidc.port}`,
        LOGTO_APP_ID: "test-app",
        LOGTO_APP_SECRET: "test-secret",
        PAAS_BASE_URL: "",
        AUTH_MODE: "none",
        CLOUD_MODE: "",
        // Declares the model list; never called.
        LLM_API_KEY: "dummy-key-for-model-declaration",
        LLM_BASE_URL: "http://127.0.0.1:1/v1",
        // This file asserts things the AGENT RUNTIME must have produced (the
        // model roster, and a restarted cell booting on the saved binding), so
        // the handshake budget is load-bearing state, not a detail to inherit.
        // The default 30s is below the reference box's measured cold start
        // (33.8s), so on a loaded machine `initialize` times out and the cell
        // degrades terminally — measured 2026-11-17 on an 8-core box at load
        // ~10: exactly `initialize timed out after 30000ms`, roster never
        // arrives, and the failure reads as "the cell must report its model
        // roster" (a product-looking red) instead of "the box was slow".
        DSH_INIT_TIMEOUT_MS: "120000",
      },
    });
    proc = server.child;
    proc.stdout.on("data", (b) => logs.push(`[out] ${b}`));
    proc.stderr.on("data", (b) => logs.push(`[err] ${b}`));

    const base = `http://127.0.0.1:${port}`;
    await waitForHealthy(base, {
      onDead: () => proc.exitCode !== null,
      failMessage: (waitedMs, { dead }) =>
        `${dead ? "gateway exited early" : "gateway never became healthy"} (waited ${waitedMs}ms):\n${logs.join("")}`,
    });

    const call = async (route, { method = "GET", body } = {}) => {
      const res = await fetch(base + route, {
        method,
        headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    };

    // First traffic starts the cell and syncs the model roster to the socket.
    const frames = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { cookie } });
    ws.on("message", (raw) => {
      try { frames.push(JSON.parse(raw.toString())); } catch { /* ignore */ }
    });
    await new Promise((resolve, reject) => { ws.on("open", resolve); ws.on("error", reject); });

    // 240 x 500ms = 120s: the roster only exists after the agent runtime is up,
    // and this machine's cold boot alone measured ~34s on a quiet box and >60s
    // under load (see DSH_INIT_TIMEOUT_MS above). The old 60s budget expired
    // before the roster could arrive, which reported as a broken cell.
    for (let i = 0; i < 240 && !frames.some((f) => f.type === "models"); i++) await sleep(500);
    const modelsFrame = frames.find((f) => f.type === "models");
    assert.ok(modelsFrame, `the cell must report its model roster:\n${logs.join("")}`);
    // The connect-time current_model carries a null id while the agent is still
    // booting; the ready sync sends the real one.
    const startingModel = frames.filter((f) => f.type === "current_model" && f.id).at(-1)?.id;
    assert.ok(startingModel, "the cell must report a starting model");

    const target = modelsFrame.models.find((m) => m.id !== startingModel);
    assert.ok(target, "the roster must declare more than one model for this test to be meaningful");

    // ── 3.1 The surviving surface ────────────────────────────────────────────
    const listed = await call("/api/users/me/bindings");
    assert.equal(listed.status, 200, "the REST bindings endpoint must still answer");
    assert.ok(Array.isArray(listed.json.mcp), "the snapshot must still carry the MCP availability list");

    const framesBefore = frames.length;
    ws.send(JSON.stringify({ type: "list_bindings" }));
    for (let i = 0; i < 20 && !frames.slice(framesBefore).some((f) => f.type === "user_bindings"); i++) await sleep(250);
    assert.ok(
      frames.slice(framesBefore).some((f) => f.type === "user_bindings"),
      "WS list_bindings must still answer with the user's snapshot",
    );

    // The retired message must have no handler left: sending it is inert.
    // Wait for the cell's connect-time state sync to drain first — it arrives
    // as a burst (ready / current_model / … / sessions) that can still be in
    // flight after the `models` frame this test waited for, and those frames
    // are not a reply to anything sent here (2026-12-30: a 12-frame late burst
    // made a plain `frames.length` check flake on a loaded machine).
    for (let i = 0; i < 20; i += 1) {
      const n = frames.length;
      await sleep(1500);
      if (frames.length === n) break; // one full idle window → the burst has drained
    }
    const beforeRetired = frames.length;
    ws.send(JSON.stringify({ type: "apply_bindings" }));
    await sleep(1200);
    assert.deepEqual(
      frames.slice(beforeRetired).map((f) => f.type),
      [],
      "the retired apply_bindings message must have no handler (no frame after the quiet window may be its reply)",
    );

    // ── 3.2 The binding is what the cell boots on ────────────────────────────
    const saved = await call("/api/users/me/model", {
      method: "PUT",
      body: { providerId: target.provider, modelId: target.id },
    });
    assert.equal(saved.status, 200, `saving a personal binding must succeed: ${JSON.stringify(saved.json)}`);
    assert.equal(saved.json.binding.id, target.id, "the binding must be persisted for the cell's user");

    // Restart the cell: the model must come from the binding at boot, not from
    // a coordinator applying it after the first request.
    const adminCookie = `paas_session=${signSession(
      { email: "root@cell.test", groups: ["admin"], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 },
      SESSION_SECRET,
    )}`;
    const cell = await (async () => {
      for (let i = 0; i < 60; i++) {
        const res = await fetch(`${base}/api/gateway/status`, { headers: { cookie: adminCookie } });
        const found = (await res.json()).cells.find((c) => c.user === "dave@cell.test");
        if (found?.state === "running") return found;
        await sleep(400);
      }
      throw new Error("cell never reached running");
    })();

    ws.close();
    process.kill(cell.pid, "SIGKILL");
    await sleep(1500);

    const resumedFrames = [];
    const resumedWs = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { cookie } });
    resumedWs.on("message", (raw) => {
      try { resumedFrames.push(JSON.parse(raw.toString())); } catch { /* ignore */ }
    });
    await new Promise((resolve, reject) => { resumedWs.on("open", resolve); resumedWs.on("error", reject); });

    // The restarted cell pays a full dsh boot again, so this needs the same
    // budget as the first one — 30s was shorter than a single cold start here.
    for (let i = 0; i < 240 && !resumedFrames.some((f) => f.type === "current_model" && f.id); i++) await sleep(500);
    // The FIRST model the restarted cell reports is the assertion: it must come
    // from the binding at boot, not from a coordinator applying it afterwards.
    const resumedModel = resumedFrames.find((f) => f.type === "current_model" && f.id);
    assert.equal(
      resumedModel?.id,
      target.id,
      `the restarted cell must boot on the saved binding (got ${resumedModel?.id}, expected ${target.id})`,
    );
    resumedWs.close();
  } finally {
    await server?.stop();
    await rm(root, { recursive: true, force: true }).catch(() => {});
    await oidc.close();
  }
});
