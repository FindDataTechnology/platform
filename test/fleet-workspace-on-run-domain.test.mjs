// land-fleet-workspace-on-run-domain — the fleet's shared disk must be STORED
// in the run domain, carried by templates, and actually REACHED by the runtime
// composition (descriptor.workspace.shared → materialized dataDir), not only
// echoed from the facet.
//
// Red-before anchors:
//   · fleets table had no workspace column (deserializeFleet returned none)
//   · a fleet template could not declare fleet.workspace
//   · composeDescriptor dropped a fleet-level declaration entirely
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFleetDatabase } from "../server/routes/fleets-db.js";
import { parseFleetTemplate, normalizeFleetWorkspace } from "../server/fleet-template.js";
import { provisionFleetFromTemplate } from "../server/fleet-provisioner.js";
import { composeDescriptor } from "../lib/agent-serving.js";
import { materializeAgentHome } from "../agent-runner/compose.js";

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-ws-"));
const dbAt = (name) => createFleetDatabase({ file: path.join(ROOT, `${name}.db`) });

const agent = (servingWorkspace) => ({
  id: "analyst",
  name: "分析师",
  persona: "p",
  serving: { protocol: "a2a", ...(servingWorkspace ? { workspace: servingWorkspace } : {}) },
});

test("fleets.workspace round-trips; legacy NULL row reads null", () => {
  const db = dbAt("roundtrip");
  db.createFleet({ id: "f_old", name: "Legacy", ownerEmail: "o@x" });
  assert.equal(db.getFleet("f_old").workspace, null, "旧行必须是 null，不是 {}");

  db.createFleet({ id: "f_new", name: "Team", ownerEmail: "o@x", workspace: { root: "/srv/disk", members: ["m1"] } });
  assert.deepEqual(db.getFleet("f_new").workspace, { root: "/srv/disk", members: ["m1"] });

  db.updateFleet("f_new", { workspace: { root: "/srv/disk2", members: [] } });
  assert.equal(db.getFleet("f_new").workspace.root, "/srv/disk2");
  db.updateFleet("f_new", { workspace: null });
  assert.equal(db.getFleet("f_new").workspace, null, "null 清除声明");
});

test("template accepts fleet.workspace; malformed is refused, absent is byte-identical", () => {
  const base = { fleet: { name: "T", members: [{ ref: "a", title: "A", target: { kind: "existing-persona", id: "p1" } }] } };
  const withWs = parseFleetTemplate({ fleet: { ...base.fleet, workspace: { root: "/srv/t" } } });
  assert.equal(withWs.ok, true);
  assert.deepEqual(withWs.template.workspace, { root: "/srv/t", members: [] });

  const bad = parseFleetTemplate({ fleet: { ...base.fleet, workspace: { members: [] } } });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "fleet_workspace_invalid");

  const plain = parseFleetTemplate(base);
  assert.equal(plain.ok, true);
  assert.equal(Object.hasOwn(plain.template, "workspace"), false, "未声明 = 键缺席");

  assert.equal(normalizeFleetWorkspace({ root: 42 }), undefined);
  assert.equal(normalizeFleetWorkspace(null), null);
});

test("provisioning lands the template's workspace on the fleet row", async () => {
  let created = null;
  const db = {
    findFleetByTemplate: () => null,
    createFleet: (f) => {
      created = f;
      return { ...f, state: "paused" };
    },
    createMember: () => {},
    updateFleet: (id, updates) => ({ id, ...updates }),
    listMembers: () => [],
    findPostByTarget: () => null,
  };
  const out = await provisionFleetFromTemplate({
    packId: "pack-x",
    version: 1,
    manifest: {
      fleet: {
        name: "T",
        workspace: { root: "/srv/fleet" },
        members: [{ ref: "a", title: "A", target: { kind: "existing-persona", id: "p1" } }],
      },
    },
    ownerEmail: "o@x",
    deps: {
      db,
      resolveExisting: () => true,
      catalogAgentIds: () => new Set(),
      reconcile: async () => {},
      syncMemoryPolicy: async () => ({ ok: true }),
    },
  });
  assert.equal(out.ok, true);
  assert.deepEqual(created.workspace, { root: "/srv/fleet", members: [] });
});

test("convergence: fleet workspace → descriptor → materialized dataDir is the declared root", async () => {
  // Agent declares nothing: the fleet declaration turns the shared disk on.
  const d = composeDescriptor({
    packId: "p",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: agent(null),
    skillPaths: [],
    fleetWorkspace: { root: "/srv/shared" },
    fleetId: "fleet_1",
  });
  assert.equal(d.workspace.enabled, true);
  assert.equal(d.workspace.shared.root, "/srv/shared");
  assert.equal(d.workspace.shared.unit, "fleet_1", "同队成员必须落到同一 unit");
  assert.equal(d.workspace.sharedSource, "fleet");

  const home = path.join(ROOT, "home-1");
  const spec = await materializeAgentHome({
    homeRoot: home,
    agentKey: "p-analyst",
    entry: { metadata: d },
    skillContents: {},
    mcpServers: [],
  });
  assert.equal(spec.dataDir, "/srv/shared", "运行时落点必须是声明盘根，不是私有 <home>/data");
  assert.equal(spec.sharedWorkspace.unit, "fleet_1");

  // More specific declaration wins, and the descriptor says so.
  const over = composeDescriptor({
    packId: "p",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: agent({ enabled: true, shared: { root: "/srv/agent", tenant: "t" } }),
    skillPaths: [],
    fleetWorkspace: { root: "/srv/fleet" },
    fleetId: "fleet_1",
  });
  assert.equal(over.workspace.shared.root, "/srv/agent");
  assert.equal(over.workspace.sharedSource, "agent");

  // Negative: no declaration anywhere → descriptor unchanged (legacy shape).
  const none = composeDescriptor({ packId: "p", version: 1, manifest: { name: "pack", agents: [] }, agent: agent(null), skillPaths: [] });
  assert.equal(none.workspace, undefined);
});
