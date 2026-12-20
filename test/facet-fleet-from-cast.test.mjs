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
    visibleTo: () => true, // the route only reaches the pack gate when the pack is visible
    packRowPublic: (id) =>
      id === "pack_ok" ? { id } : id === "pack_nofleet" ? { id } : id === "pack_unlisted" ? { id, unlisted: true, author_email: "stranger@x" } : null,
    versions: (id) => (id === "pack_ok" || id === "pack_nofleet" || id === "pack_unlisted" ? [{ version: 1 }] : { error: "not_found" }),
    getVersion: (id, v) =>
      id === "pack_ok"
        ? { id, version: v, manifest }
        : id === "pack_unlisted"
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

  it("404s an unlisted pack authored by someone else (pack-visibility posture)", async () => {
    const before = rdb.listFleets({ ownerEmail: "owner@x" }).length;
    // pack_unlisted: unlisted, author is a stranger — visibleTo (absent in
    // this fake) would pass, so only the unlisted gate can refuse.
    const r = await post({ packId: "pack_unlisted" });
    assert.equal(r.status, 404);
    assert.equal(rdb.listFleets({ ownerEmail: "owner@x" }).length, before, "no fleet is created");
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
    visibleTo: () => true,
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

// ── facet-fleet-iteration-depth: merge keeps owner edits, dry-run, reverse lookup ──
import { mergeStructure } from "../facet/fleets-db.js";

describe("mergeStructure (pure)", () => {
  it("keeps owner edits on a ref present in both, flags kept-edits", () => {
    const oldMembers = [{ id: "m-b", ref: "b", title: "乙岗", cadence: { cron: "0 8 * * *" }, kpiSlots: [{ key: "k", label: "主人改" }], harness: null }];
    const newMembers = [{ ref: "b", title: "乙岗", cadence: { cron: "0 9 * * *" }, kpiSlots: [{ key: "k", label: "新版" }], harness: null }];
    const out = mergeStructure({ oldMembers, oldEdges: [], newMembers, newEdges: [] });
    const b = out.members.find((m) => m.ref === "b");
    assert.equal(b.id, "m-b"); // same identity row
    assert.deepEqual(b.cadence, { cron: "0 8 * * *" }); // owner's kept
    assert.equal(b.kpiSlots[0].label, "主人改");
    assert.deepEqual(out.diff.keptEdits, ["b"]);
    assert.equal(b.sourceRemoved, false);
  });

  it("adds new refs and flags old-only refs as sourceRemoved (never drops)", () => {
    const oldMembers = [{ id: "m-b", ref: "b", title: "乙岗" }];
    const newMembers = [{ ref: "a", title: "甲岗" }, { ref: "b", title: "乙岗" }];
    const out = mergeStructure({ oldMembers, oldEdges: [], newMembers, newEdges: [] });
    const a = out.members.find((m) => m.ref === "a");
    const b = out.members.find((m) => m.ref === "b");
    assert.equal(a.id, null); // fresh id assigned by caller
    assert.equal(b.id, "m-b");
    assert.deepEqual(out.diff.added, ["a"]);
    assert.deepEqual(out.diff.removed, []);
  });

  it("marks a dropped ref sourceRemoved and keeps its row", () => {
    const oldMembers = [{ id: "m-d", ref: "d", title: "丁岗", cadence: { cron: "1 1 * * *" } }];
    const newMembers = [{ ref: "a", title: "甲岗" }];
    const out = mergeStructure({ oldMembers, oldEdges: [], newMembers, newEdges: [] });
    const d = out.members.find((m) => m.ref === "d");
    assert.ok(d, "removed post row must still exist");
    assert.equal(d.sourceRemoved, true);
    assert.deepEqual(d.cadence, { cron: "1 1 * * *" }); // owner edit preserved
    assert.deepEqual(out.diff.removed, ["d"]);
  });

  it("anchorless old rows are kept untouched", () => {
    const oldMembers = [{ id: "m-x", ref: null, title: "旧岗无ref" }];
    const out = mergeStructure({ oldMembers, oldEdges: [], newMembers: [{ ref: "a", title: "甲岗" }], newEdges: [] });
    assert.ok(out.members.find((m) => m.id === "m-x"));
  });

  it("aligns edges by (kind,from,to), keeping live, adding new", () => {
    const oldEdges = [{ id: "e1", kind: "handoff", from: "a", to: "b" }];
    const newEdges = [{ kind: "handoff", from: "a", to: "b" }, { kind: "handoff", from: "a", to: "c" }];
    const oldMembers = [{ id: "m-a", ref: "a" }, { id: "m-b", ref: "b" }];
    const newMembers = [{ ref: "a" }, { ref: "b" }, { ref: "c" }];
    const out = mergeStructure({ oldMembers, oldEdges, newMembers, newEdges });
    assert.equal(out.edges.length, 2);
    assert.equal(out.edges.find((e) => e.to === "b").id, "e1"); // kept
    assert.equal(out.edges.find((e) => e.to === "c").id, null); // new
  });
});

describe("listFleetsBySourcePack", () => {
  it("returns all fleets one owner landed from a pack", () => {
    const tdb = createFleetDatabase({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "idb-")), "f.db") });
    tdb.createFleet({ id: "f1", name: "A", ownerEmail: "o@x", origin: "facet", sourcePackId: "p1" });
    tdb.createFleet({ id: "f2", name: "B", ownerEmail: "o@x", origin: "facet", sourcePackId: "p1" });
    tdb.createFleet({ id: "f3", name: "C", ownerEmail: "other@x", origin: "facet", sourcePackId: "p1" });
    const got = tdb.listFleetsBySourcePack({ ownerEmail: "o@x", packId: "p1" });
    assert.equal(got.length, 2);
    assert.deepEqual(got.map((f) => f.id).sort(), ["f1", "f2"]);
    tdb.close();
  });
});

// ── facet-fleet-iteration-depth: route-level dry-run + merge write + by-source ──
describe("from-pack merge rebuild (route)", () => {
  let server, base, rdb;
  const v1 = { name: "mt", fleet: { name: "合并团队", members: [
    { ref: "a", title: "甲岗", target: { kind: "existing-persona", id: "p-a" } },
    { ref: "b", title: "乙岗", target: { kind: "existing-persona", id: "p-b" }, cadence: { cron: "0 9 * * *", promptTemplate: "x" } },
  ], orchestration: { edges: [{ kind: "handoff", from: "a", to: "b" }] } } };
  const v2 = { name: "mt", fleet: { name: "合并团队", members: [
    { ref: "a", title: "甲岗", target: { kind: "existing-persona", id: "p-a" } },
    { ref: "b", title: "乙岗", target: { kind: "existing-persona", id: "p-b" }, cadence: { cron: "0 10 * * *", promptTemplate: "x" } },
    { ref: "c", title: "丙岗", target: { kind: "existing-persona", id: "p-c" } },
  ], orchestration: { edges: [{ kind: "handoff", from: "a", to: "b" }] } } };
  const v3 = { name: "mt", fleet: { name: "合并团队", members: [
    { ref: "a", title: "甲岗", target: { kind: "existing-persona", id: "p-a" } },
    { ref: "c", title: "丙岗", target: { kind: "existing-persona", id: "p-c" } },
  ], orchestration: { edges: [] } } }; // drops b, keeps a,c
  const st = { latest: 1, m: { 1: v1, 2: v2, 3: v3 } };
  const reg = {
    packRowPublic: (id) => (id === "pack_m" ? { id } : null),
    versions: (id) => (id === "pack_m" ? [{ version: st.latest }] : { error: "nf" }),
    getVersion: (id, v) => (id === "pack_m" && st.m[v] ? { id, version: v, manifest: st.m[v] } : null),
    visibleTo: () => true,
  };
  before(async () => {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), "merge-route-"));
    rdb = createFleetDatabase({ file: path.join(rt, "fleets.db") });
    const app = express(); app.use(express.json());
    registerFleetRoutes(app, { resolveUser: () => ({ email: "mo@x", groups: [] }), dataRoot: rt, fleetDb: rdb, registry: reg });
    await new Promise((r) => { server = app.listen(0, r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => { server?.close(); rdb.close(); });
  const post = (b) => fetch(`${base}/api/fleets/from-pack`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  const get = (qs) => fetch(`${base}/api/fleets/by-source?${qs}`);

  it("land v1, owner edits b's cadence, upgrade to v2", async () => {
    const r = await post({ packId: "pack_m" });
    assert.equal(r.status, 201);
    const fid = rdb.getFleetBySourcePack({ ownerEmail: "mo@x", packId: "pack_m" }).id;
    const b = rdb.listMembers(fid).find((m) => m.ref === "b");
    rdb.updateMember(b.id, { cadence: { cron: "30 7 * * *", promptTemplate: "OWNER" } });
    st.latest = 2;
  });

  it("dry-run preview reports added/removed/kept-edits WITHOUT writing", async () => {
    const fid = rdb.getFleetBySourcePack({ ownerEmail: "mo@x", packId: "pack_m" }).id;
    const before = rdb.listMembers(fid).length;
    const r = await post({ packId: "pack_m", rebuild: true, dryRun: true });
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.ok(b.preview, "preview present");
    assert.deepEqual(b.preview.added, ["c"]);
    assert.deepEqual(b.preview.keptEdits, ["b"]);
    assert.equal(rdb.listMembers(fid).length, before); // NOT written
  });

  it("confirmed merge keeps owner cadence, adds c, identity preserved", async () => {
    const fid = rdb.getFleetBySourcePack({ ownerEmail: "mo@x", packId: "pack_m" }).id;
    const r = await post({ packId: "pack_m", rebuild: true });
    assert.equal(r.status, 200);
    const members = rdb.listMembers(fid);
    const b = members.find((m) => m.ref === "b");
    const c = members.find((m) => m.ref === "c");
    assert.equal(b.cadence.cron, "30 7 * * *"); // OWNER value survived v2's 0 10
    assert.equal(b.cadence.promptTemplate, "OWNER");
    assert.ok(c, "new post c added");
    assert.equal(rdb.getFleet(fid).id, fid); // identity
  });

  it("upgrade to v3 drops b: b marked sourceRemoved, not deleted", async () => {
    st.latest = 3;
    const fid = rdb.getFleetBySourcePack({ ownerEmail: "mo@x", packId: "pack_m" }).id;
    await post({ packId: "pack_m", rebuild: true });
    const b = rdb.listMembers(fid).find((m) => m.ref === "b");
    assert.ok(b, "dropped post still exists");
    assert.equal(b.sourceRemoved, true);
  });

  it("by-source reverse lookup returns the owner's fleets for the pack", async () => {
    const r = await get("packId=pack_m");
    assert.equal(r.status, 200);
    const b = await r.json();
    assert.ok(b.fleets.length >= 1);
    assert.ok(b.fleets.every((f) => f.id));
  });
});

// ── facet-fleet-staffing: owner posts survive merge; staffing CRUD routes ──
describe("mergeStructure keeps owner posts (origin=owner)", () => {
  it("owner post is never sourceRemoved even when source drops its ref", () => {
    const oldMembers = [
      { id: "m-src", ref: "s", title: "源岗", origin: "source" },
      { id: "m-own", ref: null, title: "本地岗", origin: "owner", cadence: { cron: "9 9 * * *" } },
    ];
    // new source drops ref "s"
    const newMembers = [{ ref: "t", title: "新源岗" }];
    const out = mergeStructure({ oldMembers, oldEdges: [], newMembers, newEdges: [] });
    const own = out.members.find((m) => m.id === "m-own");
    assert.ok(own, "owner post kept");
    assert.equal(own.origin, "owner");
    assert.equal(own.sourceRemoved, false);
    assert.deepEqual(own.cadence, { cron: "9 9 * * *" }); // owner edit intact
    // the source post that dropped is flagged removed
    assert.ok(out.members.find((m) => m.id === "m-src" && m.sourceRemoved));
  });
});

describe("staffing routes: add/delete post, add/delete edge", () => {
  let server, base, rdb;
  const manifest = { name: "st", fleet: { name: "编队团队", members: [
    { ref: "a", title: "甲岗", target: { kind: "existing-persona", id: "p-a" } },
    { ref: "b", title: "乙岗", target: { kind: "existing-persona", id: "p-b" } },
  ], orchestration: { edges: [{ kind: "handoff", from: "a", to: "b" }] } } };
  const reg = { packRowPublic: (id) => ({ id }), versions: () => [{ version: 1 }], getVersion: () => ({ manifest }), visibleTo: () => true };
  before(async () => {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), "staff-"));
    rdb = createFleetDatabase({ file: path.join(rt, "fleets.db") });
    const app = express(); app.use(express.json());
    registerFleetRoutes(app, { resolveUser: () => ({ email: "so@x", groups: [] }), dataRoot: rt, fleetDb: rdb, registry: reg });
    await new Promise((r) => { server = app.listen(0, r); });
    base = `http://127.0.0.1:${server.address().port}`;
    // land a fleet
    await fetch(`${base}/api/fleets/from-pack`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packId: "p_st" }) });
  });
  after(() => { server?.close(); rdb.close(); });
  const fid = () => rdb.getFleetBySourcePack({ ownerEmail: "so@x", packId: "p_st" }).id;
  const j = (m, u, b) => fetch(`${base}/api/fleets/${fid()}${u}`, { method: m, headers: { "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });

  it("adds an owner post (origin=owner)", async () => {
    const r = await j("POST", "/members", { title: "本地岗" });
    assert.equal(r.status, 201);
    const b = await r.json();
    assert.equal(b.member.origin, "owner");
    assert.ok(rdb.listMembers(fid()).find((m) => m.id === b.member.id && m.origin === "owner"));
  });

  it("deletes a post and cascades its edges", async () => {
    const members = rdb.listMembers(fid());
    const a = members.find((m) => m.ref === "a");
    const beforeEdges = rdb.listEdges(fid()).length; // 1 handoff a->b
    const r = await j("DELETE", `/members/${a.id}`);
    assert.equal(r.status, 200);
    assert.equal(rdb.listMembers(fid()).length, members.length - 1);
    assert.equal(rdb.listEdges(fid()).length, 0); // a->b edge gone, no dangling
    assert.equal(beforeEdges, 1);
  });

  it("adds a handoff edge between existing posts", async () => {
    // re-land a fresh fleet for clean state
    const r0 = await fetch(`${base}/api/fleets/from-pack`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packId: "p_st2" }) });
    assert.equal(r0.status, 201);
    const fid2 = rdb.getFleetBySourcePack({ ownerEmail: "so@x", packId: "p_st2" }).id;
    const ms = rdb.listMembers(fid2);
    const a = ms[0], b = ms[1];
    // the template already declares a→b; add the reverse b→a so this is a NEW edge (not deduped)
    const r = await fetch(`${base}/api/fleets/${fid2}/edges`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "handoff", from: b.id, to: a.id }) });
    assert.equal(r.status, 201);
    assert.equal((await r.json()).edge.kind, "handoff");
  });

  it("refuses trigger/fanout/event kinds honestly", async () => {
    const ms = rdb.listMembers(fid());
    const r = await j("POST", "/edges", { kind: "trigger", from: ms[0]?.id, to: ms[1]?.id });
    assert.equal(r.status, 400);
    const b = await r.json();
    assert.equal(b.code, "EDGE_KIND_RUN_DOMAIN");
  });

  it("rejects an edge with a nonexistent endpoint", async () => {
    const ms = rdb.listMembers(fid());
    const r = await j("POST", "/edges", { kind: "handoff", from: ms[0]?.id ?? "nope", to: "ghost" });
    assert.equal(r.status, 400);
  });
});

// ── regression: merge preserves origin=owner through the route write path ──
describe("merge keeps origin=owner (route write path)", () => {
  let server, base, rdb;
  const v1 = { name: "om", fleet: { name: "origin团队", members: [
    { ref: "a", title: "甲", target: { kind: "existing-persona", id: "p-a" } },
    { ref: "b", title: "乙", target: { kind: "existing-persona", id: "p-b" } },
  ], orchestration: { edges: [] } } };
  const v2 = { name: "om", fleet: { name: "origin团队", members: [
    { ref: "a", title: "甲", target: { kind: "existing-persona", id: "p-a" } },
  ], orchestration: { edges: [] } } }; // drops b
  const st = { latest: 1, m: { 1: v1, 2: v2 } };
  const reg = { packRowPublic: (id) => ({ id }), versions: () => [{ version: st.latest }], getVersion: (_id, v) => ({ manifest: st.m[v] }), visibleTo: () => true };
  before(async () => {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), "om-"));
    rdb = createFleetDatabase({ file: path.join(rt, "fleets.db") });
    const app = express(); app.use(express.json());
    registerFleetRoutes(app, { resolveUser: () => ({ email: "om@x", groups: [] }), dataRoot: rt, fleetDb: rdb, registry: reg });
    await new Promise((r) => { server = app.listen(0, r); });
    base = `http://127.0.0.1:${server.address().port}`;
    await fetch(`${base}/api/fleets/from-pack`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packId: "p_om" }) });
  });
  after(() => { server?.close(); rdb.close(); });
  const fid = () => rdb.getFleetBySourcePack({ ownerEmail: "om@x", packId: "p_om" }).id;

  it("owner post keeps origin=owner and is not removed after a source version drops a ref", async () => {
    // add an owner post
    const add = await fetch(`${base}/api/fleets/${fid()}/members`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "本地" }) });
    const ownId = (await add.json()).member.id;
    assert.equal(rdb.getMember(ownId).origin, "owner");
    // bump source to v2 (drops b)
    st.latest = 2;
    const r = await fetch(`${base}/api/fleets/from-pack`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packId: "p_om", rebuild: true }) });
    assert.equal(r.status, 200);
    const own = rdb.getMember(ownId);
    assert.ok(own, "owner post survived merge");
    assert.equal(own.origin, "owner", "origin preserved through replaceStructure");
    assert.equal(own.sourceRemoved, false);
  });
});

// ── facet-fleet-integrity: reparent on delete, cycle guard, edge dedupe, lock ──
import { parentChainHasCycle } from "../facet/fleets-db.js";

describe("parentChainHasCycle (pure)", () => {
  const M = (id, parentId) => ({ id, parentId });
  it("self-parent is a cycle", () => {
    assert.equal(parentChainHasCycle({ members: [M("a", null)], memberId: "a", proposedParentId: "a" }), true);
  });
  it("A→B→A is a cycle", () => {
    // setting a.parent = b, while b.parent = a? here members: b.parent=a; we set a.parent=b
    const members = [M("a", null), M("b", "a")];
    assert.equal(parentChainHasCycle({ members, memberId: "a", proposedParentId: "b" }), true);
  });
  it("a valid chain is not a cycle", () => {
    const members = [M("a", null), M("b", null)];
    assert.equal(parentChainHasCycle({ members, memberId: "a", proposedParentId: "b" }), false);
  });
  it("null parent is never a cycle", () => {
    assert.equal(parentChainHasCycle({ members: [M("a", null)], memberId: "a", proposedParentId: null }), false);
  });
});

describe("integrity routes: reparent-on-delete, cycle, dedupe, optimistic lock", () => {
  let server, base, rdb;
  const manifest = { name: "ig", fleet: { name: "完整性团队", members: [
    { ref: "a", title: "甲", target: { kind: "existing-persona", id: "p-a" } },
    { ref: "b", title: "乙", target: { kind: "existing-persona", id: "p-b" }, parentRef: "a" },
  ], orchestration: { edges: [{ kind: "handoff", from: "a", to: "b" }] } } };
  const reg = { packRowPublic: (id) => ({ id }), versions: () => [{ version: 1 }], getVersion: () => ({ manifest }), visibleTo: () => true };
  before(async () => {
    const rt = fs.mkdtempSync(path.join(os.tmpdir(), "ig-"));
    rdb = createFleetDatabase({ file: path.join(rt, "fleets.db") });
    const app = express(); app.use(express.json());
    registerFleetRoutes(app, { resolveUser: () => ({ email: "ig@x", groups: [] }), dataRoot: rt, fleetDb: rdb, registry: reg });
    await new Promise((r) => { server = app.listen(0, r); });
    base = `http://127.0.0.1:${server.address().port}`;
    await fetch(`${base}/api/fleets/from-pack`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packId: "p_ig" }) });
  });
  after(() => { server?.close(); rdb.close(); });
  const fid = () => rdb.getFleetBySourcePack({ ownerEmail: "ig@x", packId: "p_ig" }).id;
  const j = (m, u, b) => fetch(`${base}/api/fleets/${fid()}${u}`, { method: m, headers: { "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });

  it("deleting a parent re-parents children to root (kept, not dangling)", async () => {
    const ms = rdb.listMembers(fid());
    const a = ms.find((m) => m.ref === "a");
    const b = ms.find((m) => m.ref === "b");
    assert.equal(b.parentId, a.id); // b is under a
    const r = await j("DELETE", `/members/${a.id}`);
    assert.equal(r.status, 200);
    const bAfter = rdb.getMember(b.id);
    assert.ok(bAfter, "child survived");
    assert.equal(bAfter.parentId, null, "child re-parented to root, not dangling");
  });

  it("rejects a parent that would form a cycle", async () => {
    // re-land clean
    await fetch(`${base}/api/fleets/from-pack`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packId: "p_ig2" }) });
    const f2 = rdb.getFleetBySourcePack({ ownerEmail: "ig@x", packId: "p_ig2" }).id;
    const ms = rdb.listMembers(f2);
    const a = ms.find((m) => m.ref === "a"); // a is parent of b
    const b = ms.find((m) => m.ref === "b");
    // set a.parent = b  → would be cycle (a→b? no; b.parent=a). Setting a.parent=b makes a child of b, b child of a → cycle
    const r = await fetch(`${base}/api/fleets/${f2}/members/${a.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ parentId: b.id }) });
    assert.equal(r.status, 400);
    assert.equal(rdb.getMember(a.id).parentId, null, "a's parent unchanged");
  });

  it("dedupes an identical edge", async () => {
    await fetch(`${base}/api/fleets/from-pack`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packId: "p_ig_d" }) });
    const f = rdb.getFleetBySourcePack({ ownerEmail: "ig@x", packId: "p_ig_d" }).id;
    const ms = rdb.listMembers(f);
    const a = ms.find((m) => m.ref === "a"), b = ms.find((m) => m.ref === "b");
    // template already has a→b handoff; adding again should dedupe
    const r = await fetch(`${base}/api/fleets/${f}/edges`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "handoff", from: a.id, to: b.id }) });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).deduped, true);
    const sameKind = rdb.listEdges(f).filter((e) => e.kind === "handoff" && e.from === a.id && e.to === b.id);
    assert.equal(sameKind.length, 1);
  });

  it("optimistic lock: wrong expectUpdatedAt → 409", async () => {
    await fetch(`${base}/api/fleets/from-pack`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packId: "p_ig_l" }) });
    const f = rdb.getFleetBySourcePack({ ownerEmail: "ig@x", packId: "p_ig_l" }).id;
    const a = rdb.listMembers(f).find((m) => m.ref === "a");
    const r = await fetch(`${base}/api/fleets/${f}/members/${a.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "新名", expectUpdatedAt: 1 }) });
    assert.equal(r.status, 409);
    assert.notEqual(rdb.getMember(a.id).title, "新名");
  });

  it("optimistic lock: correct expectUpdatedAt → allowed", async () => {
    await fetch(`${base}/api/fleets/from-pack`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packId: "p_ig_ok" }) });
    const f = rdb.getFleetBySourcePack({ ownerEmail: "ig@x", packId: "p_ig_ok" }).id;
    const a = rdb.getMember(rdb.listMembers(f).find((m) => m.ref === "a").id);
    const r = await fetch(`${base}/api/fleets/${f}/members/${a.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "改过的名", expectUpdatedAt: a.updatedAt }) });
    assert.equal(r.status, 200);
    assert.equal(rdb.getMember(a.id).title, "改过的名");
  });
});

// ── §5.4 对照：手动舰队（sourcePackId 为空）归档只本地生效 ─────────────────────
describe("PATCH /api/fleets/:id state — manual fleet (no sourcePackId)", () => {
  let server, base, mdb, runCalls;
  const runClient = {
    setState: async () => {
      runCalls.push("setState");
      return { status: "ok" };
    },
    deleteFleet: async () => {
      runCalls.push("deleteFleet");
      return { status: "ok" };
    },
  };

  before(async () => {
    runCalls = [];
    const mtmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-fleet-manual-"));
    mdb = createFleetDatabase({ file: path.join(mtmp, "fleets.db") });
    const app = express();
    app.use(express.json());
    registerFleetRoutes(app, {
      resolveUser: () => ({ email: "owner@x", groups: [] }),
      dataRoot: mtmp,
      fleetDb: mdb,
      registry: null,
      runClient,
    });
    await new Promise((res) => { server = app.listen(0, res); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server?.close();
    mdb.close();
  });

  it("archives locally only: no runClient call, 200, state archived", async () => {
    const fleet = mdb.createFleet({ id: "fl_manual", name: "Manual", ownerEmail: "owner@x", state: "paused", origin: "facet" });
    assert.equal(fleet.sourcePackId, null);
    const r = await fetch(`${base}/api/fleets/${fleet.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "archived" }),
    });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).fleet.state, "archived");
    assert.equal(runCalls.length, 0, "manual fleet archive must not touch the run domain");
    assert.equal(mdb.getFleet(fleet.id).state, "archived");
  });
});
