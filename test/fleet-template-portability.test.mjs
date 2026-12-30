// Whole-team export → import (us-yz-workspace-export):
//   A1 a team instantiated from a template exports members, role references
//      and cadence in an artifact the template parser accepts;
//   A2 importing that artifact in another workspace yields an isomorphic team
//      (same roster/parent links/targets/cadence/runtime tuning/orchestration,
//      rewired to the new post ids), and when the target lacks a member's
//      dependencies (source pack / declared model) the import is refused
//      atomically and names every missing item.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-portability-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const cron = await import("../cron.js");
const chatHistory = await import("../chat-history.js");
const dbModule = await import("../db.js");
const engine = await import("../task-engine.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");
const { parseFleetTemplate, checkFleetTemplateDependencies } = await import("../server/fleet-template.js");

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

let fleetDb;
let app;
let server;
let base;
let routeCtx;

const PACK_ID = "pack_portable";
const OWNER_A = { email: "owner-a@test", groups: [] }; // source workspace
const OWNER_B = { email: "owner-b@test", groups: [] }; // target workspace

function packManifest() {
  return {
    name: "portable-team-pack",
    description: "whole-team export fixture pack",
    agents: [
      { id: "tpl-ceo", name: "CEO" },
      { id: "tpl-shop", name: "电商部" },
    ],
    fleet: {
      name: "可搬迁舰队",
      members: [
        {
          ref: "ceo",
          title: "CEO",
          parentRef: null,
          target: { kind: "pack-preset", packId: PACK_ID, presetId: "tpl-ceo" },
          kpiSlots: [{ key: "patrol", label: "巡视要点" }],
          cadence: { cron: "0 * * * *", tz: "Asia/Shanghai", promptTemplate: "巡视 {{fleetContext}}" },
          model: "model-a",
          fallbackModel: "model-b",
          effort: "high",
          contextBudget: 120000,
          workbench: "auto",
        },
        {
          ref: "shop",
          title: "电商部",
          parentRef: "ceo",
          target: { kind: "pack-preset", packId: PACK_ID, presetId: "tpl-shop" },
          cadence: { cron: "0 9 * * *", tz: "Asia/Shanghai", promptTemplate: "报数" },
          model: "model-b",
        },
        {
          ref: "assist",
          title: "助理岗",
          parentRef: "ceo",
          target: { kind: "existing-persona", id: "user-assist" },
          cadence: null,
        },
      ],
      orchestration: { edges: [{ kind: "dispatch", from: "ceo", to: "shop" }] },
      requires: [{ kind: "a2a", name: "wanxing-cluster", optional: true }],
    },
  };
}

function seedPack() {
  dbModule.upsertInstalledPack({
    packId: PACK_ID,
    name: "可搬迁团队包",
    version: "1.0.0",
    manifest: packManifest(),
    report: {
      agents: [
        { id: "tpl-ceo", status: "installed" },
        { id: "tpl-shop", status: "installed" },
      ],
      skills: [],
    },
  });
}

async function call(method, p, { body, user = OWNER_A } = {}) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(user ? { "x-test-user": user.email } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, text, json };
}

// A1/A2 共用夹具：按模板实例化一支团队（含 owner 调优），经真实 HTTP 导出。
async function createTemplateTeamAndExport() {
  const created = await call("POST", "/api/fleets/from-template", { body: { packId: PACK_ID }, user: OWNER_A });
  assert.equal(created.status, 201, created.text);
  const fleetId = created.json.fleet.id;
  const sourceMembers = fleetDb.listMembers(fleetId);
  const srcCeo = sourceMembers.find((m) => m.title === "CEO");
  const srcShop = sourceMembers.find((m) => m.title === "电商部");
  const srcAssist = sourceMembers.find((m) => m.title === "助理岗");

  // Owner tuning on the live team must travel with the export (整体编制).
  fleetDb.updateMember(srcShop.id, { effort: "medium", workbench: "auto" });

  const exported = await call("GET", `/api/fleets/${fleetId}/export`, { user: OWNER_A });
  assert.equal(exported.status, 200, exported.text);
  return { fleetId, sourceMembers, srcCeo, srcShop, srcAssist, artifact: exported.json };
}

beforeEach(async () => {
  if (server) await new Promise((r) => server.close(r));
  fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
  try {
    dbModule.deleteInstalledPack(PACK_ID);
  } catch {
    /* not present */
  }
  seedPack();
  routeCtx = {
    authEnabled: true,
    cellUserEmail: OWNER_A.email,
    dshModels: [{ id: "model-a" }, { id: "model-b" }],
    fleetTargetResolver: (m) => ({
      alive: !!m?.targetId && m.targetId !== "ghost",
      label: m?.targetId ?? null,
      clusterName: null,
    }),
  };
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const email = req.headers["x-test-user"];
    req.user = email ? { email: String(email), groups: [] } : null;
    next();
  });
  createFleetRoutes(app, routeCtx);
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test("parser accepts member packId dependency (and rejects malformed ones)", () => {
  const ok = parseFleetTemplate({
    fleet: {
      name: "P",
      members: [{ ref: "a", title: "A", target: { kind: "existing-persona", id: "p1" }, packId: "pack_x" }],
    },
  });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.template.members[0].packId, "pack_x");

  const tooLong = parseFleetTemplate({
    fleet: {
      name: "P",
      members: [{ ref: "a", title: "A", target: { kind: "existing-persona", id: "p1" }, packId: "x".repeat(65) }],
    },
  });
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, "fleet_member_packId_invalid");

  const empty = parseFleetTemplate({
    fleet: {
      name: "P",
      members: [{ ref: "a", title: "A", target: { kind: "existing-persona", id: "p1" }, packId: "   " }],
    },
  });
  assert.equal(empty.ok, false);
});

test("A1: 按模板实例化的团队导出产物含成员、角色引用与 cadence，可被模板解析器接受", async () => {
  const { srcCeo, srcShop, srcAssist, artifact } = await createTemplateTeamAndExport();
  assert.ok(Array.isArray(artifact.fleet.members));
  assert.equal(artifact.fleet.members.length, 3);

  const outCeo = artifact.fleet.members.find((m) => m.ref === srcCeo.id);
  const outShop = artifact.fleet.members.find((m) => m.ref === srcShop.id);
  const outAssist = artifact.fleet.members.find((m) => m.ref === srcAssist.id);
  // members, role references, cadence
  assert.equal(outCeo.title, "CEO");
  assert.deepEqual(outCeo.target, { kind: "existing-persona", id: "tpl-ceo" });
  assert.equal(outCeo.packId, PACK_ID);
  assert.deepEqual(outCeo.kpiSlots, [{ key: "patrol", label: "巡视要点" }]);
  assert.equal(outCeo.cadence.cron, "0 * * * *");
  assert.equal(outCeo.cadence.tz, "Asia/Shanghai");
  assert.equal(outCeo.cadence.promptTemplate, "巡视 {{fleetContext}}");
  assert.equal(outShop.parentRef, srcCeo.id);
  assert.equal(outShop.packId, PACK_ID);
  // live runtime tuning
  assert.equal(outCeo.model, "model-a");
  assert.equal(outCeo.fallbackModel, "model-b");
  assert.equal(outCeo.effort, "high");
  assert.equal(outCeo.contextBudget, 120000);
  assert.equal(outCeo.workbench, "auto");
  assert.equal(outShop.effort, "medium");
  assert.equal(outShop.workbench, "auto");
  // non-pack member carries no fabricated pack dependency
  assert.equal(outAssist.packId, undefined);
  assert.equal(outAssist.cadence, undefined);

  // A1: accepted by the template parser.
  const reparsed = parseFleetTemplate(artifact);
  assert.equal(reparsed.ok, true, reparsed.error);
  assert.equal(reparsed.template.members.length, 3);
});

test("A2: 导出产物在另一 workspace 导入成立同构团队（引用、cadence、调优与编导段随新岗位 id 重连）", async () => {
  const { fleetId, srcCeo, srcShop, artifact } = await createTemplateTeamAndExport();

  // A2: import into another workspace (its own fleet store).
  const sourceDb = fleetDb;
  fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-target-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
  const imported = await call("POST", "/api/fleets/import", { body: artifact, user: OWNER_B });
  assert.equal(imported.status, 201, imported.text);
  const landed = imported.json;
  assert.equal(landed.ok, true);
  assert.notEqual(landed.fleet.id, fleetId);
  assert.equal(landed.fleet.ownerEmail, OWNER_B.email);
  assert.equal(landed.fleet.state, "paused");
  assert.equal(landed.fleet.sourceTemplate.imported, true);

  const imembers = fleetDb.listMembers(landed.fleet.id);
  assert.equal(imembers.length, 3);
  const iCeo = imembers.find((m) => m.title === "CEO");
  const iShop = imembers.find((m) => m.title === "电商部");
  const iAssist = imembers.find((m) => m.title === "助理岗");
  // Isomorphic roster: same refs, targets, runtime tuning, cadence (paused).
  assert.equal(iCeo.ref, srcCeo.id);
  assert.equal(iShop.ref, srcShop.id);
  assert.equal(iCeo.targetKind, "persona");
  assert.equal(iCeo.targetId, "tpl-ceo");
  assert.equal(iShop.targetId, "tpl-shop");
  assert.equal(iCeo.packId, PACK_ID);
  assert.equal(iShop.packId, PACK_ID);
  assert.equal(iAssist.packId, null);
  assert.equal(iCeo.parentId, null);
  assert.equal(iShop.parentId, iCeo.id);
  assert.equal(iAssist.parentId, iCeo.id);
  assert.equal(iCeo.model, "model-a");
  assert.equal(iCeo.fallbackModel, "model-b");
  assert.equal(iCeo.effort, "high");
  assert.equal(iCeo.contextBudget, 120000);
  assert.equal(iCeo.workbench, "auto");
  assert.equal(iShop.effort, "medium");
  assert.equal(iShop.model, "model-b");
  assert.equal(iCeo.cadence.cron, "0 * * * *");
  assert.equal(iCeo.cadence.tz, "Asia/Shanghai");
  assert.equal(iCeo.cadence.promptTemplate, "巡视 {{fleetContext}}");
  assert.equal(iCeo.cadence.enabled, false, "born paused like any instantiation");
  assert.equal(iShop.cadence.cron, "0 9 * * *");
  assert.equal(iAssist.cadence, null);
  // Fresh post ids, orchestration rewired onto them.
  assert.notEqual(iCeo.id, srcCeo.id);
  assert.notEqual(iShop.id, srcShop.id);
  const landedFleet = fleetDb.getFleet(landed.fleet.id);
  assert.equal(landedFleet.orchestration.edges[0].from, iCeo.id);
  assert.equal(landedFleet.orchestration.edges[0].to, iShop.id);

  // Workspace isolation: source workspace roster unchanged, import landed in B.
  assert.equal(sourceDb.listFleets({ ownerEmail: OWNER_A.email }).length, 1);
  assert.equal(sourceDb.listMembers(fleetId).length, 3);
  assert.equal(fleetDb.listFleets({ ownerEmail: OWNER_A.email }).length, 0);
  assert.equal(fleetDb.listFleets({ ownerEmail: OWNER_B.email }).length, 1);

  // Re-exporting the imported team stays parser-accepted and keeps the pack dep.
  const reExport = await call("GET", `/api/fleets/${landed.fleet.id}/export`, { user: OWNER_B });
  assert.equal(reExport.status, 200, reExport.text);
  assert.equal(parseFleetTemplate(reExport.json).ok, true);
  assert.ok(reExport.json.fleet.members.some((m) => m.title === "CEO" && m.packId === PACK_ID));
  assert.ok(reExport.json.fleet.members.some((m) => m.title === "CEO" && m.cadence?.cron === "0 * * * *"));
});

test("A2: import into another workspace in the same cell keeps role references (conflicts reported, not blanked)", async () => {
  const created = await call("POST", "/api/fleets/from-template", { body: { packId: PACK_ID }, user: OWNER_A });
  assert.equal(created.status, 201, created.text);
  const sourceId = created.json.fleet.id;
  const artifact = (await call("GET", `/api/fleets/${sourceId}/export`, { user: OWNER_A })).json;

  // Same fleet store (another workspace/team in the same cell).
  const imported = await call("POST", "/api/fleets/import", { body: artifact, user: OWNER_B });
  assert.equal(imported.status, 201, imported.text);
  assert.equal(imported.json.fleet.ownerEmail, OWNER_B.email);
  const imembers = fleetDb.listMembers(imported.json.fleet.id);
  const iCeo = imembers.find((m) => m.title === "CEO");
  assert.equal(iCeo.targetId, "tpl-ceo", "role reference preserved for an isomorphic team");
  assert.equal(fleetDb.listMembers(sourceId).length, 3, "source workspace roster untouched");
  // Occupied targets are surfaced, not silently swallowed.
  assert.ok(Array.isArray(imported.json.conflicts) && imported.json.conflicts.length >= 1);
  assert.ok(imported.json.conflicts.some((c) => c.title === "CEO" && c.occupiedBy?.fleetId === sourceId));
});

test("A2: missing member dependencies refuse the whole import and itemize every gap", async () => {
  const created = await call("POST", "/api/fleets/from-template", { body: { packId: PACK_ID }, user: OWNER_A });
  assert.equal(created.status, 201, created.text);
  const artifact = (await call("GET", `/api/fleets/${created.json.fleet.id}/export`, { user: OWNER_A })).json;

  // Import targets another workspace (its own fleet store).
  fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-target-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);

  // Target workspace lacks the source pack AND one of the declared models.
  dbModule.deleteInstalledPack(PACK_ID);
  routeCtx.dshModels = [{ id: "model-a" }];

  const refused = await call("POST", "/api/fleets/import", { body: artifact, user: OWNER_B });
  assert.equal(refused.status, 422, refused.text);
  assert.equal(refused.json.code, "dependencies-missing");
  assert.deepEqual(refused.json.missingPacks, [PACK_ID]);
  assert.deepEqual(refused.json.missingModels, ["model-b"]);
  assert.equal(refused.json.missing.length, 2, "every missing dependency listed at once");

  const packGap = refused.json.missing.find((m) => m.kind === "pack");
  assert.equal(packGap.packId, PACK_ID);
  assert.ok(packGap.refs.length >= 2, "names the posts that depend on the pack");
  assert.match(packGap.error, /not installed/);
  const modelGap = refused.json.missing.find((m) => m.kind === "model");
  assert.equal(modelGap.model, "model-b");
  assert.ok(modelGap.refs.length >= 1, "names the posts that declare the missing model");
  assert.match(modelGap.error, /not available/);

  // Atomic refusal: nothing was written for the target workspace.
  assert.equal(fleetDb.listFleets({ ownerEmail: OWNER_B.email }).length, 0);

  // Once the target environment has the dependencies, the same artifact lands.
  seedPack();
  routeCtx.dshModels = [{ id: "model-a" }, { id: "model-b" }];
  const retried = await call("POST", "/api/fleets/import", { body: artifact, user: OWNER_B });
  assert.equal(retried.status, 201, retried.text);
  assert.equal(fleetDb.listFleets({ ownerEmail: OWNER_B.email }).length, 1);
  assert.equal(fleetDb.listMembers(retried.json.fleet.id).length, 3);
});

test("import rejects a malformed artifact and requires authentication; no rows written", async () => {
  const bad = {
    fleet: {
      name: "坏模板",
      members: [
        { ref: "a", title: "A", parentRef: "b", target: { kind: "existing-persona", id: "p1" } },
        { ref: "b", title: "B", parentRef: "a", target: { kind: "existing-persona", id: "p2" } },
      ],
    },
  };
  const anon = await call("POST", "/api/fleets/import", { body: bad, user: null });
  assert.equal(anon.status, 401);
  const refused = await call("POST", "/api/fleets/import", { body: bad, user: OWNER_B });
  assert.equal(refused.status, 400, refused.text);
  assert.match(refused.json.error, /cycle/);
  assert.equal(fleetDb.listFleets({ ownerEmail: OWNER_B.email }).length, 0);
});

test("dependency check is degrade-open on an unknowable model roster and pack-only when asked", () => {
  const template = parseFleetTemplate(packManifest()).template;
  const allModelsKnown = checkFleetTemplateDependencies(template, {
    getInstalledPack: () => null,
    modelRoster: ["model-a", "model-b"],
  });
  assert.equal(allModelsKnown.ok, false);
  assert.deepEqual(allModelsKnown.missing.map((m) => m.kind), ["pack"]);

  const rosterUnknown = checkFleetTemplateDependencies(template, {
    getInstalledPack: () => ({ packId: PACK_ID }),
    modelRoster: null,
  });
  assert.equal(rosterUnknown.ok, true);

  const knownEmpty = checkFleetTemplateDependencies(template, {
    getInstalledPack: () => ({ packId: PACK_ID }),
    modelRoster: [],
  });
  assert.equal(knownEmpty.ok, false);
  assert.deepEqual(
    knownEmpty.missing.map((m) => `${m.kind}:${m.model}`).sort(),
    ["model:model-a", "model:model-b"],
  );
});