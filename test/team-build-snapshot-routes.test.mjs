// Team-builder build snapshot route E2E (us-tb-build-snapshot-prefetch A1):
// from-template → GET build-snapshot by team id → snapshot is complete and valid;
// a change (rename) appends a new revision and revision=1 remains readable.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "team-build-snapshot-routes-"));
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

await dbModule.initDb();
await chatHistory.initChatHistory();
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");
await engine.initTaskEngine({
  broadcast: () => {},
  runTurn: async () => ({ ok: true }),
  isBusy: () => false,
});

test.after(async () => {
  cron.shutdown?.();
  await engine.idle();
  await new Promise((r) => setTimeout(r, 50));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

let fleetDb;
beforeEach(() => {
  fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
});

const ALIVE = (m) => ({ alive: m?.targetId !== "ghost", label: m?.targetId ?? "?", clusterName: null });

const BENCH_DIGEST = "d".repeat(64);

function snapshotManifest() {
  return {
    domain: ["ops"],
    memory: { store: { home: "member" }, read: { scope: "own+shared" } },
    knowledge: { memory: { scope: "own+shared" } },
    bench: {
      mode: "use",
      assets: ["ontology", "eval-suite"],
      source: { tier: "pack", name: "route-bench", version: 2, digest: BENCH_DIGEST },
      store: { home: "platform" },
      domain: "route-domain",
    },
    agents: [{ id: "tpl-lead", name: "Lead" }],
    mcpServers: [{ registryName: "fd-memory", allowTools: ["memory_query"] }],
    fleet: {
      name: "快照路由队",
      members: [
        {
          ref: "lead",
          title: "Lead",
          target: { kind: "pack-preset", packId: "pack_snapshot_route", presetId: "tpl-lead" },
          cadence: { cron: "0 9 * * *", tz: "Asia/Shanghai", promptTemplate: "daily check" },
          memory: { guidance: "记得团队目标" },
          rbac: [{ action: "call", resource: "tool:memory_query" }],
        },
      ],
      rbac: {
        userPreferences: [{ action: "call", resource: "tool:memory_query" }],
        teamGrants: [{ action: "call", resource: "tool:*" }],
      },
    },
  };
}

test("routes: build-snapshot readable by team id after from-template; change appends revision", async () => {
  const manifest = snapshotManifest();
  dbModule.upsertInstalledPack({
    packId: "pack_snapshot_route",
    name: manifest.fleet.name,
    version: 1,
    manifest,
    report: { agents: [{ id: "tpl-lead", status: "installed" }], skills: [] },
  });

  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { authEnabled: false, cellUserEmail: "owner@test", fleetTargetResolver: ALIVE });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body) =>
    fetch(`${base}${p}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

  try {
    const created = await call("POST", "/api/fleets/from-template", { packId: "pack_snapshot_route" });
    assert.equal(created.status, 201);
    assert.equal(created.body.ok, true);
    const fleetId = created.body.fleet.id;

    const read = await call("GET", `/api/fleets/${fleetId}/build-snapshot`);
    assert.equal(read.status, 200);
    const { snapshot, validation } = read.body;
    assert.ok(snapshot);
    assert.equal(snapshot.teamId, fleetId);
    assert.equal(snapshot.trigger, "provision");
    assert.equal(snapshot.revision, 1);
    assert.equal(snapshot.members.length, 1);
    assert.equal(snapshot.members[0].declarations.memory.guidance, "记得团队目标");
    assert.equal(snapshot.members[0].declarations.rbac.permissions.length, 1);
    assert.deepEqual(snapshot.capabilityDomains, ["ops", "route-domain"]);
    assert.equal(snapshot.references.pack.id, "pack_snapshot_route");
    assert.equal(snapshot.references.pack.version, 1, "installed_packs.version is an integer");
    assert.match(snapshot.references.pack.digest, /^[0-9a-f]{64}$/);
    assert.equal(snapshot.references.bench.version, 2);
    assert.equal(snapshot.references.bench.digest, BENCH_DIGEST);
    assert.equal(validation.ok, true, JSON.stringify(validation.errors));

    const list1 = await call("GET", `/api/fleets/${fleetId}/build-snapshots`);
    assert.equal(list1.status, 200);
    assert.equal(list1.body.snapshots.length, 1);

    const renamed = await call("PATCH", `/api/fleets/${fleetId}`, { name: "快照路由队 v2" });
    assert.equal(renamed.status, 200);

    const latest = await call("GET", `/api/fleets/${fleetId}/build-snapshot`);
    assert.equal(latest.status, 200);
    assert.equal(latest.body.snapshot.revision, 2);
    assert.equal(latest.body.snapshot.trigger, "change");
    assert.equal(latest.body.snapshot.teamName, "快照路由队 v2");
    assert.equal(latest.body.validation.ok, true);

    const first = await call("GET", `/api/fleets/${fleetId}/build-snapshot?revision=1`);
    assert.equal(first.status, 200);
    assert.equal(first.body.snapshot.revision, 1);
    assert.equal(first.body.snapshot.teamName, "快照路由队");

    const list2 = await call("GET", `/api/fleets/${fleetId}/build-snapshots`);
    assert.equal(list2.body.snapshots.length, 2);

    const paused = await call("POST", `/api/fleets/${fleetId}/members/${latest.body.snapshot.members[0].id}/pause`);
    assert.equal(paused.status, 200);
    const afterPause = await call("GET", `/api/fleets/${fleetId}/build-snapshot`);
    assert.equal(afterPause.status, 200);
    assert.equal(afterPause.body.snapshot.revision, 3);
    assert.equal(afterPause.body.snapshot.trigger, "change");
    assert.equal(afterPause.body.snapshot.members[0].cadence.enabled, false);
    assert.equal(afterPause.body.validation.ok, true);
  } finally {
    server.close();
  }
});