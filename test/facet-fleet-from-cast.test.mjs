// facet-fleet-from-cast — data layer + from-pack landing contract.
//
// Pins the three things the route/UI depend on:
//   1. source_pack_id is stored and read back (idempotency anchor);
//   2. getFleetBySourcePack finds the same (owner, pack) and nothing else;
//   3. a fleet landed from a template's members+orchestration carries every
//      post and edge, all paused — and a second landing is idempotent.
//
// Uses the real fleet db on a temp file; the route's registry is faked with the
// same method surface (packRowPublic/versions/getVersion) the studio uses.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../facet/fleets-db.js";
import { parseFleetTemplate } from "../server/fleet-template.js";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-fleet-from-cast-"));
const dbFile = path.join(tmpDir, "fleets.db");
let db;

// A minimal valid team manifest: two posts, one handoff edge, one cadence.
const manifest = {
  name: "board-watch",
  fleet: {
    name: "董事会盯梢",
    members: [
      {
        ref: "lead",
        title: "组长",
        target: { kind: "existing-persona", id: "p-lead" },
        kpiSlots: [{ key: "found", label: "发现" }],
        cadence: { cron: "0 9 * * *", promptTemplate: "run" },
      },
      { ref: "clerk", title: "记录", target: { kind: "existing-persona", id: "p-clerk" } },
    ],
    orchestration: {
      edges: [{ kind: "handoff", from: "lead", to: "clerk" }],
    },
  },
};

before(() => {
  db = createFleetDatabase({ file: dbFile });
});
after(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("source_pack_id anchor", () => {
  it("stores and reads back sourcePackId", () => {
    const f = db.createFleet({ id: "f1", name: "T", ownerEmail: "a@x", state: "paused", origin: "facet", sourcePackId: "pack_1" });
    assert.equal(f.sourcePackId, "pack_1");
    assert.equal(db.getFleetBySourcePack({ ownerEmail: "a@x", packId: "pack_1" }).id, "f1");
  });

  it("does not match a different owner or pack", () => {
    db.createFleet({ id: "f2", name: "T2", ownerEmail: "b@x", state: "paused", origin: "facet", sourcePackId: "pack_1" });
    assert.equal(db.getFleetBySourcePack({ ownerEmail: "a@x", packId: "pack_2" }), null);
  });

  it("legacy fleet (no source pack) reads null and never matches", () => {
    const f = db.createFleet({ id: "f3", name: "T3", ownerEmail: "a@x", state: "paused", origin: "facet" });
    assert.equal(f.sourcePackId, null);
    assert.equal(db.getFleetBySourcePack({ ownerEmail: "a@x", packId: null }), null);
  });
});

describe("parseFleetTemplate → landable shape", () => {
  it("validates a real fleet section and yields members + orchestration", () => {
    const parsed = parseFleetTemplate(manifest);
    assert.equal(parsed.ok, true, parsed.error);
    assert.equal(parsed.template.members.length, 2);
    assert.equal(parsed.template.orchestration.edges.length, 1);
    assert.equal(parsed.template.members[0].cadence.cron, "0 9 * * *");
  });

  it("rejects a manifest with no fleet section", () => {
    const parsed = parseFleetTemplate({ name: "no-fleet" });
    assert.equal(parsed.ok, false);
  });
});

describe("landing members + edges (mirrors the route's landFleet)", () => {
  it("writes every post and edge, all paused, and is idempotent by pack", () => {
    const parsed = parseFleetTemplate(manifest);
    assert.equal(parsed.ok, true);
    const t = parsed.template;

    // Replicate the route's landing. (The route wraps this in HTTP; the write
    // shape is what we pin here.)
    const fleet = db.createFleet({ id: "fl_land", name: t.name, ownerEmail: "c@x", state: "paused", origin: "facet", sourcePackId: "pack_land" });
    const idByRef = new Map();
    for (const [i, m] of t.members.entries()) {
      const id = `fm_${i}`;
      idByRef.set(m.ref, id);
      db.createMember({
        id,
        fleetId: fleet.id,
        title: m.title,
        parentId: m.parentRef ? idByRef.get(m.parentRef) ?? null : null,
        cadence: m.cadence ?? null,
        kpiSlots: m.kpiSlots ?? [],
        harness: m.harness ?? null,
        sortKey: i,
      });
    }
    const memberIds = new Set(db.listMembers(fleet.id).map((m) => m.id));
    for (const [i, e] of (t.orchestration?.edges ?? []).entries()) {
      const from = idByRef.get(e.from) ?? e.from;
      const to = idByRef.get(e.to) ?? e.to;
      if (!memberIds.has(from) || !memberIds.has(to)) continue;
      db.createEdge({ id: `fe_${i}`, fleetId: fleet.id, kind: e.kind, from, to, sortKey: i });
    }

    assert.equal(db.listMembers(fleet.id).length, 2);
    assert.equal(db.listEdges(fleet.id).length, 1);
    assert.equal(db.getFleet(fleet.id).state, "paused");

    // Idempotency: the same (owner, pack) returns the existing fleet.
    const again = db.getFleetBySourcePack({ ownerEmail: "c@x", packId: "pack_land" });
    assert.equal(again.id, fleet.id);
    assert.equal(db.listFleets({ ownerEmail: "c@x" }).length, 1);
  });
});

// ── route-level: from-pack lands via the real router ────────────────────────
import express from "express";
import { registerFleetRoutes } from "../facet/fleets-routes.js";

describe("POST /api/fleets/from-pack", () => {
  let server, base, rdb;
  const fakeRegistry = {
    packRowPublic: (id) => (id === "pack_ok" ? { id } : id === "pack_nofleet" ? { id } : null),
    versions: (id) => (id === "pack_ok" || id === "pack_nofleet" ? [{ version: 1 }] : { error: "not_found" }),
    getVersion: (id, v) =>
      id === "pack_ok"
        ? { id, version: v, manifest }
        : id === "pack_nofleet"
          ? { id, version: v, manifest: { name: "x" } }
          : null,
  };

  before(async () => {
    const rtmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-fleet-route-"));
    rdb = createFleetDatabase({ file: path.join(rtmp, "fleets.db") });
    const app = express();
    app.use(express.json());
    // resolveUser: a fixed signed-in identity; other routes untouched.
    registerFleetRoutes(app, {
      resolveUser: () => ({ email: "owner@x", groups: [] }),
      dataRoot: rtmp,
      fleetDb: rdb,
      registry: fakeRegistry,
    });
    await new Promise((res) => {
      server = app.listen(0, res);
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server?.close();
    rdb.close();
  });

  const post = (body) =>
    fetch(`${base}/api/fleets/from-pack`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("lands members + edges from a real fleet manifest", async () => {
    const r = await post({ packId: "pack_ok" });
    assert.equal(r.status, 201);
    const body = await r.json();
    assert.equal(body.members.length, 2);
    assert.equal(body.edges.length, 1);
    assert.equal(body.fleet.state, "paused");
    assert.equal(body.fleet.sourcePackId, "pack_ok");
    assert.equal(body.executor, null);
  });

  it("is idempotent: same owner + pack returns the existing fleet", async () => {
    const r = await post({ packId: "pack_ok" });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.deduped, true);
  });

  it("rejects a pack with no fleet section, leaving no residue", async () => {
    const before = rdb.listFleets({ ownerEmail: "owner@x" }).length;
    const r = await post({ packId: "pack_nofleet" });
    assert.equal(r.status, 400);
    const after = rdb.listFleets({ ownerEmail: "owner@x" }).length;
    assert.equal(after, before);
  });

  it("404s an unknown pack", async () => {
    const r = await post({ packId: "pack_missing" });
    assert.equal(r.status, 404);
  });
});

// ── facet-fleet-source-tracking: drift + rebuild ────────────────────────────
import { staleSourceOf } from "../facet/fleets-db.js";

describe("staleSourceOf (pure)", () => {
  it("null when either side unknown", () => {
    assert.equal(staleSourceOf({ fleetPackVersion: null, latestPackVersion: 2 }), null);
    assert.equal(staleSourceOf({ fleetPackVersion: 1, latestPackVersion: null }), null);
    assert.equal(staleSourceOf({}), null);
  });
  it("null when equal or fleet ahead", () => {
    assert.equal(staleSourceOf({ fleetPackVersion: 2, latestPackVersion: 2 }), null);
    assert.equal(staleSourceOf({ fleetPackVersion: 3, latestPackVersion: 2 }), null);
  });
  it("stale when latest > fleet", () => {
    assert.deepEqual(staleSourceOf({ fleetPackVersion: 1, latestPackVersion: 2 }), { fleetPackVersion: 1, latestPackVersion: 2 });
  });
});

describe("POST /api/fleets/from-pack — drift + rebuild", () => {
  let server, base, rdb;
  // A mutable registry: bump `latest` and mutate the manifest between calls.
  const v1 = {
    name: "drift-team",
    fleet: {
      name: "漂移团队",
      members: [
        { ref: "a", title: "甲岗", target: { kind: "existing-persona", id: "p-a" }, kpiSlots: [{ key: "k1", label: "指标一" }] },
        { ref: "b", title: "乙岗", target: { kind: "existing-persona", id: "p-b" } },
      ],
      orchestration: { edges: [{ kind: "handoff", from: "a", to: "b" }] },
    },
  };
  const v2 = {
    name: "drift-team",
    fleet: {
      name: "漂移团队",
      members: [
        { ref: "a", title: "甲岗(新)", target: { kind: "existing-persona", id: "p-a" } },
        { ref: "b", title: "乙岗", target: { kind: "existing-persona", id: "p-b" } },
        { ref: "c", title: "丙岗", target: { kind: "existing-persona", id: "p-c" } },
      ],
      orchestration: { edges: [{ kind: "handoff", from: "a", to: "c" }] },
    },
  };
  const state = { latest: 1, manifests: { 1: v1, 2: v2 } };
  const reg = {
    packRowPublic: (id) => (id === "pack_drift" ? { id } : null),
    versions: (id) => (id === "pack_drift" ? [{ version: state.latest }] : { error: "not_found" }),
    getVersion: (id, v) => (id === "pack_drift" && state.manifests[v] ? { id, version: v, manifest: state.manifests[v] } : null),
  };

  before(async () => {
    const rtmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-drift-route-"));
    rdb = createFleetDatabase({ file: path.join(rtmp, "fleets.db") });
    const app = express();
    app.use(express.json());
    registerFleetRoutes(app, { resolveUser: () => ({ email: "owner2@x", groups: [] }), dataRoot: rtmp, fleetDb: rdb, registry: reg });
    await new Promise((res) => { server = app.listen(0, res); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => { server?.close(); rdb.close(); });

  const post = (body) =>
    fetch(`${base}/api/fleets/from-pack`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("records source version on first land", async () => {
    const r = await post({ packId: "pack_drift" });
    assert.equal(r.status, 201);
    const b = await r.json();
    assert.equal(b.fleet.sourcePackVersion, 1);
    assert.equal(b.members.length, 2);
  });

  it("after re-cast to v2, a non-rebuild re-land reports staleSource and does NOT change structure", async () => {
    state.latest = 2;
    const r = await post({ packId: "pack_drift" });
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.equal(b.deduped, true);
    assert.deepEqual(b.staleSource, { fleetPackVersion: 1, latestPackVersion: 2 });
    assert.equal(b.members.length, 2); // still v1 structure
    assert.equal(b.fleet.sourcePackVersion, 1);
  });

  it("explicit rebuild replaces structure with v2, keeps identity/state", async () => {
    const beforeId = rdb.getFleetBySourcePack({ ownerEmail: "owner2@x", packId: "pack_drift" }).id;
    const r = await post({ packId: "pack_drift", rebuild: true });
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.equal(b.rebuilt, true);
    assert.equal(b.members.length, 3); // v2 has 3 members
    assert.equal(b.edges.length, 1);
    assert.equal(b.fleet.id, beforeId); // identity kept
    assert.equal(b.fleet.sourcePackVersion, 2);
  });

  it("rebuild without staleness is a no-op (same version)", async () => {
    const r = await post({ packId: "pack_drift", rebuild: true });
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.equal(b.deduped, true); // not stale now (fleet=v2=latest)
    assert.equal(b.members.length, 3);
  });
});
