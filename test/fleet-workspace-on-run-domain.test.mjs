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
import { materializeAgentHome, sharedClaimPlan } from "../agent-runner/compose.js";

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
  // The contract name the delta pins (S1): `workspaceSource`. `sharedSource`
  // is only the same-value compatibility alias.
  assert.equal(d.workspace.workspaceSource, "fleet", "契约名 workspaceSource 必须为 fleet");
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
  assert.equal(over.workspace.workspaceSource, "agent", "更高优先级的 agent 级声明必须留痕");
  assert.equal(over.workspace.sharedSource, "agent");

  // Negative: no declaration anywhere → descriptor unchanged (legacy shape).
  const none = composeDescriptor({ packId: "p", version: 1, manifest: { name: "pack", agents: [] }, agent: agent(null), skillPaths: [] });
  assert.equal(none.workspace, undefined);
});

// land-fleet-workspace-on-run-domain 3.1/3.2：跨域铸队时供给域请求体携带的
// workspace 必须落到运行域舰队行（覆盖模板声明）；未携带回落模板；null 显式清空。
test("cross-domain cast: request-body workspace overrides; absent falls back; null clears", async () => {
  const fakeDb = () => {
    const created = [];
    return {
      created,
      db: {
        findFleetByTemplate: () => null,
        createFleet: (f) => { created.push(f); return { ...f, state: "paused" }; },
        createMember: () => {},
        updateFleet: (id, updates) => ({ id, ...updates }),
        listMembers: () => [],
        findPostByTarget: () => null,
      },
    };
  };
  const manifest = { fleet: { name: "T", workspace: { root: "/srv/tpl" }, members: [{ ref: "a", title: "A", target: { kind: "existing-persona", id: "p1" } }] } };
  const deps = (db) => ({ db, resolveExisting: () => true, catalogAgentIds: () => new Set(), reconcile: async () => {}, syncMemoryPolicy: async () => ({ ok: true }) });

  const a = fakeDb();
  const outA = await provisionFleetFromTemplate({ packId: "p1", version: 1, manifest, ownerEmail: "o@x", workspace: { root: "/srv/body", members: [] }, deps: deps(a.db) });
  assert.equal(outA.ok, true);
  assert.deepEqual(a.created[0].workspace, { root: "/srv/body", members: [] }, "请求体 workspace 覆盖模板");

  const b = fakeDb();
  await provisionFleetFromTemplate({ packId: "p2", version: 1, manifest, ownerEmail: "o@x", deps: deps(b.db) });
  assert.deepEqual(b.created[0].workspace, { root: "/srv/tpl", members: [] }, "未携带 → 回落模板");

  const c = fakeDb();
  await provisionFleetFromTemplate({ packId: "p3", version: 1, manifest, ownerEmail: "o@x", workspace: null, deps: deps(c.db) });
  assert.equal(c.created[0].workspace, null, "显式 null → 清空");
});

// 接线到达路由环：from-template 处理器必须读请求体 workspace 并传给装台器。
// 路由依赖全局 db.js 的 getInstalledPack，端到端 HTTP 交 CI；这里钉住接线。
test("from-template handler wires req.body.workspace into provisionFleetFromTemplate", () => {
  const src = fs.readFileSync(new URL("../server/routes/fleets.js", import.meta.url), "utf8");
  const start = src.indexOf('router.post("/from-template"');
  assert.ok(start > 0, "from-template 路由存在");
  const next = src.indexOf("router.", start + 10);
  const block = src.slice(start, next > 0 ? next : src.length);
  assert.match(block, /normalizeFleetWorkspace\(req\.body\.workspace\)/, "读请求体 workspace 并归一化");
  assert.match(block, /workspace:\s*workspaceOverride/, "把归一化结果传给装台器");
});

// ── 租约键：tenant 是组合期派生，不是声明的一部分 ───────────────────────────
// 同一份舰队声明，「turn 路径」（server/fleet-shared-workspace.js，tenant =
// fleet.ownerEmail 归一化、缺失即 fail-closed）与「runner 路径」（本函数 →
// compose.js → manager 认领）必须给出同一个 tenant，否则同一块盘上会出现两个
// 租约命名空间（= 各自都以为自己持锁）。声明本身只有 `{root, members}`，所以
// 任何写进声明里的旧 tenant 都不能盖过当前 owner。
test("fleet tenant derives from the fleet owner, same derivation as the turn path", () => {
  const base = {
    packId: "p",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: agent(null),
    skillPaths: [],
    fleetWorkspace: { root: "/srv/shared" },
    fleetId: "fleet_1",
  };
  const derived = composeDescriptor({ ...base, fleetTenant: "  Owner@Example.COM " });
  assert.equal(derived.workspace.shared.tenant, "owner@example.com", "trim+lower，与 turn 路径同一派生");
  assert.equal(derived.workspace.workspaceSource, "fleet");

  const stale = composeDescriptor({
    ...base,
    fleetWorkspace: { root: "/srv/shared", tenant: "stale@old-owner" },
    fleetTenant: "owner@example.com",
  });
  assert.equal(stale.workspace.shared.tenant, "owner@example.com", "声明不存 tenant；旧 tenant 不得盖过 fleet owner");

  // 没有 owner 的时刻（自建、无 cell 身份）：不发明 tenant，留给 runner 拒写。
  const noOwner = composeDescriptor({ ...base, fleetTenant: null });
  assert.equal(noOwner.workspace.shared.tenant, "", "缺 owner 时 tenant 为空，绝不凭空补");
});

// S2：舰队未声明 workspace 时，成员自带的 agent 级声明照旧生效。
test("agent-level declaration alone still drives the disk (no fleet declaration)", () => {
  const solo = composeDescriptor({
    packId: "p",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: agent({ enabled: true, shared: { root: "/srv/solo" } }),
    skillPaths: [],
  });
  assert.equal(solo.workspace.shared.root, "/srv/solo");
  assert.equal(solo.workspace.workspaceSource, "agent");
});

// B1：声明了共享盘但租约键缺失时，runner 不得静默跳过认领继续写盘——
// 「配了 workspace 服务」= 认领是写的前提（shared-agent-workspace「写入以
// 认领租约为前提」），此时必须在 child 上记录拒写；未配服务 = 老行为（整台
// 部署本就没有认领能力，保持 no-op）。
test("shared claim plan: tenant → claim; missing tenant fails closed when a service is configured", () => {
  assert.equal(sharedClaimPlan(null, {}), null, "无声明 = 无认领");
  assert.deepEqual(sharedClaimPlan({ root: "/s", tenant: "t", unit: "u" }, {}), { mode: "claim", tenant: "t", unit: "u" });
  assert.equal(
    sharedClaimPlan({ root: "/s", tenant: "", unit: "u" }, { WORKSPACE_SERVICE_URL: "http://ws" }).mode,
    "refuse",
    "有服务但无 tenant：拒写，不跳过",
  );
  assert.equal(
    sharedClaimPlan({ root: "/s", tenant: "  ", unit: "u" }, { FD_WORKSPACE_SERVICE: "http://ws" }).mode,
    "refuse",
    "空白 tenant 视为缺失",
  );
  assert.equal(sharedClaimPlan({ root: "/s", tenant: "", unit: "u" }, {}).mode, "off", "无服务：认领整体禁用（老行为）");
});
