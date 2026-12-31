// FACET dispatch kernel visible surface tests.
//   node --test facet/dispatch-kernel-routes.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
// FACET product composition root loads the Tide coding pack adapter.
import { tideDispatchPack } from "../server/tide-pack.js";
import { contentPack } from "../server/content-pack.js";
import {
  DISPATCH_KERNEL_PACKS_ROUTE,
  DISPATCH_KERNEL_SLOTS_ROUTE,
  registerDispatchKernelRoutes,
} from "./dispatch-kernel-routes.js";
import { clearDispatchPacks, registerDispatchPack } from "../packages/facet-runtime/src/dispatch.js";

const tempDirs = [];
const servers = [];
const headerIdentity = (req) => {
  const email = req.headers["x-test-user"];
  return typeof email === "string" && email ? { email, groups: [] } : null;
};

async function startApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-dispatch-routes-"));
  tempDirs.push(dir);
  const app = express();
  registerDispatchKernelRoutes(app, { resolveUser: headerIdentity, env: { FACET_DISPATCH_DIR: dir } });
  const server = http.createServer(app);
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, dir };
}

after(async () => {
  for (const s of servers) await new Promise((resolve) => s.close(resolve));
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

test("dispatch kernel routes require identity", async () => {
  const { base } = await startApp();
  for (const route of [DISPATCH_KERNEL_PACKS_ROUTE, DISPATCH_KERNEL_SLOTS_ROUTE]) {
    const res = await fetch(base + route);
    assert.equal(res.status, 401);
  }
});

test("packs route lists Tide as a registered coding adapter (not the owner of dispatch)", async () => {
  const { base } = await startApp();
  const res = await fetch(base + DISPATCH_KERNEL_PACKS_ROUTE, { headers: { "x-test-user": "owner@x" } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  const tide = body.packs.find((p) => p.id === "tide");
  assert.ok(tide, "tide is registered by the FACET composition root loading its adapter");
  assert.ok(tide.aliases.includes("coding"));
  assert.equal(tide.defaultAgent, "tide-worker");
  assert.equal(tide.gate, true);
  assert.equal(tide.hooks.buildPrompt, true);
  assert.equal(tide.hooks.runGate, true);
  assert.equal(tide.envGatedPending, "env_gated_pending");
  assert.deepEqual(tide.gateChecks, ["file-whitelist", "ci", "acceptance", "openspec"]);

  const content = body.packs.find((p) => p.id === "content");
  assert.ok(content, "the content/video pack adapter is registered by the FACET composition root");
  assert.ok(content.aliases.includes("video"));
  assert.equal(content.defaultAgent, "content-producer");
  assert.equal(content.gate, true);
  assert.deepEqual(content.gateChecks, ["artifact-exists", "video-job-completed"]);
  assert.equal(content.hooks.buildPrompt, true);
  assert.equal(content.hooks.runGate, true);
});

test("packs route lists every registered adapter (tide + non-Tide) from the same kernel", async () => {
  const { base } = await startApp();
  registerDispatchPack({ id: "content-demo", aliases: ["content"], defaultAgent: "content-worker" });
  try {
    const res = await fetch(base + DISPATCH_KERNEL_PACKS_ROUTE, { headers: { "x-test-user": "owner@x" } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.packs.map((p) => p.id).sort(), ["content", "content-demo", "tide"]);
    const demo = body.packs.find((p) => p.id === "content-demo");
    assert.equal(demo.defaultAgent, "content-worker");
    assert.equal(demo.gate, false);
    assert.ok(demo.aliases.includes("content"));
  } finally {
    clearDispatchPacks();
    registerDispatchPack(tideDispatchPack);
    registerDispatchPack(contentPack);
  }
});

test("slots route exposes the shared 18-slot pool and landing lock status", async () => {
  const { base, dir } = await startApp();
  const res = await fetch(base + DISPATCH_KERNEL_SLOTS_ROUTE, { headers: { "x-test-user": "owner@x" } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.slots.limit, 18);
  assert.equal(body.slots.active, 0);
  assert.equal(body.slots.free, 18);
  assert.equal(body.slots.limit - body.slots.active, body.slots.free);
  assert.deepEqual(body.landLock, []);
  assert.ok(dir);
});
