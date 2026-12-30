#!/usr/bin/env node
// ── Facet mobile work plane tests (multi-machine project control) ───────────
//
// Pins the phone-facing control plane over the facet work kernel:
//   · every route refuses an anonymous caller (401, same body as dispatch)
//   · GET machines / projects reflect the shared node registry (projects,
//     harness, status) and recent tasks
//   · POST work declares a project-routed card that only the hosting node can
//     claim; unhosted / offline / harness-mismatch requests are structured 4xx
//   · GET work list/detail expose state, verdict and the harness output;
//     cancel is terminal
//
//   node --test scripts/test-facet-mobile-work.mjs

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { registerMobileWorkRoutes } from "../facet/mobile-work-routes.js";
import { approveCapabilityRevision, applyCapabilityRevision } from "../lib/capability-revisions.js";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

const OWNER = "owner@x";
const headerIdentity = (req) => {
  const email = req.headers["x-test-user"];
  return typeof email === "string" && email ? { email, groups: [] } : null;
};

const servers = [];
after(async () => {
  for (const s of servers) await new Promise((r) => s.close(r));
});

async function mount({ openWork } = {}) {
  const app = express();
  registerMobileWorkRoutes(app, { resolveUser: headerIdentity, openWork });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}

async function call(url, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, body: json };
}
const as = { "x-test-user": OWNER };

function harnessExecutor(name, seen, output) {
  return {
    name,
    kind: "harness",
    capabilities: [],
    async execute() {
      seen[name] = (seen[name] ?? 0) + 1;
      return { success: true, output, facts: { harness: name } };
    },
  };
}

function world() {
  const store = createWorkStore({ backend: "memory" });
  const control = createWorkEngine({ store, space: "tide" });
  const seen = {};
  const xinru2 = createWorkEngine({
    store,
    space: "tide",
    node: "xinru2",
    capabilities: ["windows", "doubao-cdp"],
    projects: { facet: "C:\\\\facet\\\\ws\\\\facet" },
    harness: "doubao-cdp",
    executors: [harnessExecutor("doubao-cdp", seen, "facet output")],
  });
  const chengsi = createWorkEngine({
    store,
    space: "tide",
    node: "chengsi",
    capabilities: ["windows", "marvis-cdp"],
    projects: { "fd-wire": "C:\\\\facet\\\\ws\\\\fd-wire" },
    harness: "marvis-cdp",
    executors: [harnessExecutor("marvis-cdp", seen, "fd-wire output")],
  });
  return { store, control, xinru2, chengsi, seen };
}

test("mobile work: every route is anonymous without an identity", async () => {
  const w = world();
  const base = await mount({ openWork: () => ({ engine: w.control, store: w.store, space: "tide", close() {} }) });
  for (const [method, url, body] of [
    ["GET", "/api/facet/mobile/machines"],
    ["GET", "/api/facet/mobile/projects"],
    ["GET", "/api/facet/mobile/work"],
    ["POST", "/api/facet/mobile/work", { project: "facet", prompt: "hi" }],
    ["GET", "/api/facet/mobile/work/nope"],
    ["POST", "/api/facet/mobile/work/nope/cancel", {}],
  ]) {
    const r = await call(`${base}${url}`, { method, body });
    assert.equal(r.status, 401, `${method} ${url} must be 401`);
    assert.equal(r.body.error, "Authentication required");
  }
});

test("mobile work: machines/projects reflect node registry; a phone-posted card runs only on the hosting node", async () => {
  const w = world();
  const base = await mount({ openWork: () => ({ engine: w.control, store: w.store, space: "tide", close() {} }) });
  const now = Date.now();
  await w.xinru2.tick(now);
  await w.chengsi.tick(now);

  const machines = await call(`${base}/api/facet/mobile/machines`, { headers: as });
  assert.equal(machines.status, 200);
  assert.equal(machines.body.space, "tide");
  assert.deepEqual(machines.body.machines.map((m) => [m.node, m.status, m.harness, m.projects]), [
    ["chengsi", "online", "marvis-cdp", ["fd-wire"]],
    ["xinru2", "online", "doubao-cdp", ["facet"]],
  ]);

  const projects = await call(`${base}/api/facet/mobile/projects`, { headers: as });
  assert.equal(projects.status, 200);
  assert.deepEqual(projects.body.projects.map((p) => [p.project, p.hosted, p.online, p.machines.map((m) => m.node)]), [
    ["facet", true, true, ["xinru2"]],
    ["fd-wire", true, true, ["chengsi"]],
  ]);

  // validation
  assert.equal((await call(`${base}/api/facet/mobile/work`, { method: "POST", headers: as, body: { project: "fd-wire" } })).status, 400);
  const unhosted = await call(`${base}/api/facet/mobile/work`, { method: "POST", headers: as, body: { project: "nope", prompt: "x" } });
  assert.equal(unhosted.status, 409);
  assert.equal(unhosted.body.code, "project_unhosted");
  assert.deepEqual(unhosted.body.hostedProjects, ["facet", "fd-wire"]);
  const mismatch = await call(`${base}/api/facet/mobile/work`, {
    method: "POST",
    headers: as,
    body: { project: "fd-wire", prompt: "x", harness: "doubao-cdp" },
  });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.body.code, "harness_mismatch");

  // dispatch to fd-wire: routed to chengsi, harness filled from the heartbeat
  const posted = await call(`${base}/api/facet/mobile/work`, {
    method: "POST",
    headers: as,
    body: { project: "fd-wire", prompt: "fix the failing widget" },
  });
  assert.equal(posted.status, 201, JSON.stringify(posted.body));
  assert.equal(posted.body.node, "chengsi");
  assert.equal(posted.body.harness, "marvis-cdp");
  const taskId = posted.body.taskId;
  const stored = w.store.getTask(taskId);
  assert.deepEqual(stored.card.requires, { capabilities: [], kinds: ["harness"], project: "fd-wire" });
  assert.equal(stored.card.input.harness, "marvis-cdp");
  assert.equal(stored.card.input.requestedBy, OWNER);
  assert.deepEqual(stored.card.allowed_harnesses, ["marvis-cdp"]);
  assert.equal(stored.state, "pending");

  // tick at the card's due instant: xinru2 must skip, chengsi commits
  const due = Date.parse(stored.nextAt);
  assert.ok(due > now, "card is scheduled slightly in the future so a poller can pick it up");
  const tickX = await w.xinru2.tick(due);
  assert.equal(tickX.settled.length, 0);
  assert.ok(tickX.skipped.some((s) => s.taskId === taskId && s.reason === "capability_mismatch"));
  assert.equal(w.seen["doubao-cdp"] ?? 0, 0, "the non-hosting node never ran the card");
  const tickC = await w.chengsi.tick(due);
  assert.deepEqual(tickC.settled.map((s) => [s.taskId, s.state]), [[taskId, "committed"]]);
  assert.equal(w.seen["marvis-cdp"], 1);
  assert.equal(w.seen["doubao-cdp"] ?? 0, 0);

  const list = await call(`${base}/api/facet/mobile/work?project=fd-wire`, { headers: as });
  assert.equal(list.status, 200);
  assert.equal(list.body.tasks.length, 1);
  assert.equal(list.body.tasks[0].state, "committed");
  assert.equal(list.body.tasks[0].project, "fd-wire");
  const otherProject = await call(`${base}/api/facet/mobile/work?project=facet`, { headers: as });
  assert.deepEqual(otherProject.body.tasks, []);

  const detail = await call(`${base}/api/facet/mobile/work/${taskId}`, { headers: as });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.task.state, "committed");
  assert.equal(detail.body.task.verdict.outcome, "pass");
  assert.equal(detail.body.output, "fd-wire output");
  assert.equal(detail.body.runs.length, 1);
  assert.equal((await call(`${base}/api/facet/mobile/work/ghost`, { headers: as })).status, 404);
});

test("mobile work: node pin, cancel, and offline project refuse honestly", async () => {
  const w = world();
  const base = await mount({ openWork: () => ({ engine: w.control, store: w.store, space: "tide", close() {} }) });
  const now = Date.now();
  await w.xinru2.tick(now);
  await w.chengsi.tick(now);

  const pinned = await call(`${base}/api/facet/mobile/work`, {
    method: "POST",
    headers: as,
    body: { project: "facet", prompt: "pinned job", node: "xinru2", timeoutSec: 120 },
  });
  assert.equal(pinned.status, 201);
  assert.equal(pinned.body.task.harness, "doubao-cdp");
  const stored = w.store.getTask(pinned.body.taskId);
  assert.deepEqual(stored.card.requires, { capabilities: [], kinds: ["harness"], project: "facet", node: "xinru2" });
  assert.equal(stored.card.deadline.seconds_max, 120);

  const wrongPin = await call(`${base}/api/facet/mobile/work`, {
    method: "POST",
    headers: as,
    body: { project: "fd-wire", prompt: "x", node: "xinru2" },
  });
  assert.equal(wrongPin.status, 409);
  assert.equal(wrongPin.body.code, "node_unavailable");

  // cancel is terminal and visible in detail
  const cancelled = await call(`${base}/api/facet/mobile/work/${pinned.body.taskId}/cancel`, { method: "POST", headers: as, body: {} });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.task.state, "abandoned");
  const detail = await call(`${base}/api/facet/mobile/work/${pinned.body.taskId}`, { headers: as });
  assert.equal(detail.body.task.state, "abandoned");
  assert.equal((await call(`${base}/api/facet/mobile/work/ghost/cancel`, { method: "POST", headers: as, body: {} })).status, 404);

  // stale (offline) node: heartbeat is old → project reported offline, POST refuses
  const later = now + 10 * 60_000;
  const stale = await call(`${base}/api/facet/mobile/projects`, { headers: as });
  assert.equal(stale.status, 200, "projects still answers with fresh heartbeats present");
  const store2 = createWorkStore({ backend: "memory" });
  const control2 = createWorkEngine({ store: store2, space: "tide" });
  const old = createWorkEngine({ store: store2, space: "tide", node: "oldbox", projects: { facet: "/ws/facet" }, harness: "doubao-cdp" });
  await old.heartbeat(later);
  const base2 = await mount({ openWork: () => ({ engine: control2, store: store2, space: "tide", close() {} }) });
  // control2's nodes() uses Date.now(); craft a node record already stale
  store2.putNode({ ...store2.getNode("oldbox"), heartbeatAt: Date.now() - 3_600_000 });
  const offline = await call(`${base2}/api/facet/mobile/work`, { method: "POST", headers: as, body: { project: "facet", prompt: "x" } });
  assert.equal(offline.status, 409);
  assert.equal(offline.body.code, "project_node_offline");
});
test("mobile work: auto-assembles capabilitySet (goal/role/profile), fail-closed permissions, consumes calibration", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mobile-capset-"));
  const packsDir = path.join(tmp, "packs");
  const packDir = path.join(packsDir, "demo-pack");
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(packDir, "skills", "gated"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "skills", "alpha", "SKILL.md"), "alpha skill body ".repeat(40));
  fs.writeFileSync(path.join(packDir, "skills", "gated", "SKILL.md"), "gated skill body ".repeat(40));
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify({
    id: "demo-pack",
    name: "demo-pack",
    skills: [{ name: "alpha", description: "alpha" }, { name: "gated", description: "gated" }],
    capabilities: [
      { id: "alpha", kind: "skill", ref: "alpha", summary: "组件修复能力", triggers: ["widget", "组件"], cost: 300 },
      { id: "gated", kind: "skill", ref: "gated", summary: "受控能力", triggers: ["widget", "组件"], cost: 100, permissions: ["rbac.admin"] },
    ],
  }, null, 2));
  const profilesDir = path.join(tmp, "capability-profiles");
  fs.mkdirSync(profilesDir, { recursive: true });
  fs.writeFileSync(path.join(profilesDir, "demo.yaml"), [
    "schema: capability-profile/1",
    "id: demo",
    "name: demo team",
    "roles:",
    "  - id: builder",
    "    goals:",
    "      - 修复组件",
    "    required:",
    "      - demo-pack:alpha",
    "    permissions: []",
    "    budget:",
    "      maxTokens: 2000",
    "  - id: reviewer",
    "    goals:",
    "      - 审查组件",
    "    required:",
    "      - demo-pack:alpha",
    "    permissions: []",
    "    budget:",
    "      maxTokens: 2000",
    "",
  ].join("\n"));

  // Applied verification-system calibration in <root>/capability-revisions.json.
  const root = path.join(tmp, "root");
  fs.mkdirSync(root, { recursive: true });
  const revisionsFile = path.join(root, "capability-revisions.json");
  const verifyProposal = {
    id: "prop:verification-system:global:calibrate-acceptance",
    target: "verification-system",
    action: "calibrate-acceptance",
    capabilityId: null,
    title: "验收判定 unknown 占比偏高",
    requiresIndependentReview: true,
    proposedChange: "补机判断言",
  };
  approveCapabilityRevision({ file: revisionsFile, proposal: verifyProposal, by: "owner@x", reviewBy: "reviewer@x" });
  applyCapabilityRevision({
    file: revisionsFile,
    proposal: verifyProposal,
    by: "owner@x",
    patch: { acceptanceGuide: "新增验收必须含可机判的 exit-code 断言" },
  });

  const w = world();
  await w.xinru2.tick(Date.now());
  await w.chengsi.tick(Date.now());
  const openWork = () => ({ engine: w.control, store: w.store, space: "tide", root, packsDir, profilesDir, close() {} });
  const base = await mount({ openWork });

  // prompt itself is the goal; role path selects the matching declared atom and excludes the gated one.
  const posted = await call(`${base}/api/facet/mobile/work`, {
    method: "POST",
    headers: as,
    body: { project: "facet", prompt: "请修复组件 widget", role: "builder" },
  });
  assert.equal(posted.status, 201, JSON.stringify(posted.body));
  assert.equal(posted.body.capabilitySet.goal, "请修复组件 widget");
  assert.deepEqual(posted.body.capabilitySet.selected, ["demo-pack:alpha"]);
  assert.equal(posted.body.capabilitySet.excludedCount, 1);
  assert.deepEqual(posted.body.verificationCalibrations, ["prop:verification-system:global:calibrate-acceptance"]);
  assert.equal(posted.body.task.capabilitySet.digest, posted.body.capabilitySet.digest);
  assert.deepEqual(posted.body.task.verificationCalibrations, ["prop:verification-system:global:calibrate-acceptance"]);
  const stored = w.store.getTask(posted.body.taskId);
  assert.equal(stored.card.capabilitySet.digest, posted.body.capabilitySet.digest);
  assert.equal(stored.card.verificationCalibrations[0].acceptanceGuide, "新增验收必须含可机判的 exit-code 断言");

  // tick settles and copies the snapshot + calibration into evidence/ledger
  const due = Date.parse(stored.nextAt);
  const tick = await w.xinru2.tick(due);
  assert.deepEqual(tick.settled.map((s) => s.taskId), [posted.body.taskId]);
  const evidence = w.store.listRecords("evidence", { taskId: posted.body.taskId });
  const ledger = w.store.listRecords("ledger", { taskId: posted.body.taskId });
  assert.equal(evidence.at(-1).capabilitySet.digest, posted.body.capabilitySet.digest);
  assert.deepEqual(evidence.at(-1).capabilitySet.selected, ["demo-pack:alpha"]);
  assert.equal(evidence.at(-1).verificationCalibrations.calibrations[0].acceptanceGuide, "新增验收必须含可机判的 exit-code 断言");
  assert.equal(ledger.at(-1).verificationCalibrations.calibrations[0].revisionId, "prop:verification-system:global:calibrate-acceptance");

  // profile path: id + role resolves from capability-profiles; multi-role without role is a structured 400.
  const profiled = await call(`${base}/api/facet/mobile/work`, {
    method: "POST",
    headers: as,
    body: { project: "facet", prompt: "不管提示词", profile: "demo", role: "builder" },
  });
  assert.equal(profiled.status, 201, JSON.stringify(profiled.body));
  assert.deepEqual(profiled.body.capabilitySet.selected, ["demo-pack:alpha"]);
  assert.equal(profiled.body.profile.id, "demo");
  assert.equal(profiled.body.profile.role, "builder");
  const missingRole = await call(`${base}/api/facet/mobile/work`, {
    method: "POST",
    headers: as,
    body: { project: "facet", prompt: "不管提示词", profile: "demo" },
  });
  assert.equal(missingRole.status, 400);
  assert.equal(missingRole.body.code, "PROFILE_ROLE_REQUIRED");
  const missingProfile = await call(`${base}/api/facet/mobile/work`, {
    method: "POST",
    headers: as,
    body: { project: "facet", prompt: "x", profile: "nope" },
  });
  assert.equal(missingProfile.status, 400);
  assert.equal(missingProfile.body.code, "PROFILE_NOT_FOUND");

  // invalid catalog fails closed before declare (no silent unassembled card).
  const before = w.store.listTasks("tide").length;
  const badBase = await mount({ openWork: () => ({ engine: w.control, store: w.store, space: "tide", root, packsDir: path.join(tmp, "missing-packs"), profilesDir, close() {} }) });
  const bad = await call(`${badBase}/api/facet/mobile/work`, {
    method: "POST",
    headers: as,
    body: { project: "facet", prompt: "hi" },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "INVALID_CATALOG");
  assert.equal(w.store.listTasks("tide").length, before);
});
