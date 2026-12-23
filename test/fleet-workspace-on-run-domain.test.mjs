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
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import Database from "better-sqlite3";
import { createFleetDatabase, setFleetDatabase, parseWorkspaceColumn } from "../server/routes/fleets-db.js";
import { createFleetRoutes } from "../server/routes/fleets.js";
import { parseFleetTemplate, normalizeFleetWorkspace, workspaceError, castWorkspaceUpdate } from "../server/fleet-template.js";
import { provisionFleetFromTemplate } from "../server/fleet-provisioner.js";
import { composeDescriptor, normalizeWorkspaceTenant, deriveSharedWorkspaceUnit } from "../lib/agent-serving.js";
import { materializeAgentHome, materializePackHome, podKeyFor, sharedClaimPlan, claimUnitFromDescriptor, workspaceChildEnv } from "../agent-runner/compose.js";
import { resolveTurnFleetWorkspace } from "../server/fleet-shared-workspace.js";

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

test("模板坏声明必须报出具体原因（不是放之四海皆准的形状提示）", () => {
  const template = (workspace) =>
    parseFleetTemplate({
      fleet: {
        name: "T",
        members: [{ ref: "a", title: "A", target: { kind: "existing-persona", id: "p1" } }],
        workspace,
      },
    });
  const overRoot = `/srv/${"a".repeat(500)}`;
  const overMembers = Array.from({ length: 51 }, (_, i) => `m${i}`);
  for (const [workspace, reason] of [
    [{ root: "   " }, "workspace.root must be a non-empty string"],
    [{ root: overRoot }, "workspace.root exceeds 500 characters"],
    [{ root: "/srv/x", members: "m1" }, "workspace.members must be an array"],
    [{ root: "/srv/x", members: overMembers }, "workspace.members exceeds 50 entries"],
  ]) {
    // 每个坏形状都先证明它真的被归一器拒收（判据在真实数据上触发），
    // 再证明模板解析把拒收原因带到调用者，而不是一句通用形状提示。
    assert.equal(normalizeFleetWorkspace(workspace), undefined, `前提：${reason} 必须被拒收`);
    assert.equal(workspaceError(workspace), reason);
    const out = template(workspace);
    assert.equal(out.ok, false, `前提：模板必须拒收 ${reason}`);
    assert.equal(out.code, "fleet_workspace_invalid");
    assert.equal(out.error, `fleet.workspace: ${reason}`);
  }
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
  assert.equal(d.workspace.shared.unit, deriveSharedWorkspaceUnit("/srv/shared"), "同队成员必须落到同一 unit（且该键由盘根派生，不由队名）");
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
  assert.equal(spec.sharedWorkspace.unit, deriveSharedWorkspaceUnit("/srv/shared"));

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

// 重铸（re-cast）收敛：装台器的 dedup anchor 只回既有行，不再看请求体
// （server/fleet-provisioner.js：`if (existing) return { ok: true, fleet: existing,
// deduped: true }`）。于是「供给域把盘挪了/清了 → 再铸一次」在运行域拿到 200，
// 行里还是旧盘，成员的 turn 继续往主人已经搬走的那块盘写——声明停在了供给域
// 库里，正是 delta 第一条要求禁的那件事。本条判据两半：
//   ① 真装台器 + 真库上证明 dedup 确实吞掉覆盖（缺陷本体，不是设想）；
//   ② `castWorkspaceUpdate` 的决定 + 落库后读回，证明重新铸队能收敛。
// 接线（路由真的用它）由本项目既有的源码断言方式钉住（end-to-end HTTP 交 CI）。
test("重铸带 workspace：dedup 不再吞掉声明，既有行收敛到新盘（含显式清空）", async () => {
  const db = dbAt("recast");
  // ① 真装台器在既有舰队上返回 deduped，请求体的 workspace 被吞掉。
  const manifest = {
    fleet: {
      name: "T",
      workspace: { root: "/srv/tpl" },
      members: [{ ref: "a", title: "A", target: { kind: "existing-persona", id: "p1" } }],
    },
  };
  const deps = {
    db,
    resolveExisting: () => true,
    catalogAgentIds: () => new Set(),
    reconcile: async () => {},
    syncMemoryPolicy: async () => ({ ok: true }),
  };
  const first = await provisionFleetFromTemplate({ packId: "pack_recast", version: 1, manifest, ownerEmail: "o@x", workspace: { root: "/srv/old" }, deps });
  assert.equal(first.ok, true);
  const again = await provisionFleetFromTemplate({ packId: "pack_recast", version: 1, manifest, ownerEmail: "o@x", workspace: { root: "/srv/new" }, deps });
  assert.equal(again.deduped, true, "前提：同 pack 同 owner 走 dedup");
  assert.equal(
    db.getFleet(again.fleet.id).workspace.root,
    "/srv/old",
    "前提：装台器的 dedup 通道不看请求体——这一半必须由路由补上，否则声明留在旧盘",
  );

  // ② 路由用的决定函数：把供给域的新声明收敛到既有行。
  const plan = castWorkspaceUpdate(db.getFleet(again.fleet.id).workspace, { root: "/srv/new" });
  assert.equal(plan.write, true, "盘根变了必须写");
  assert.deepEqual(plan.workspace, { root: "/srv/new", members: [] });
  db.updateFleet(again.fleet.id, { workspace: plan.workspace });
  assert.equal(db.getFleet(again.fleet.id).workspace.root, "/srv/new", "收敛后运行域读回新盘");

  // 未携带（undefined）= 不动既有行：重装不能变成重新声明（逐字节老行为）。
  assert.deepEqual(castWorkspaceUpdate(db.getFleet(again.fleet.id).workspace, undefined), { write: false });
  assert.equal(db.getFleet(again.fleet.id).workspace.root, "/srv/new");

  // 同一份声明再来一次（members 顺序不算声明的一部分）→ 不写。
  assert.deepEqual(castWorkspaceUpdate({ root: "/srv/new", members: ["m1", "m2"] }, { root: "/srv/new", members: ["m2", "m1"] }), { write: false });
  // members 变了 = 允许清单变了，必须写（少写一个就把受限盘还给全队）。
  assert.deepEqual(castWorkspaceUpdate({ root: "/srv/new", members: ["m1"] }, { root: "/srv/new", members: ["m1", "m2"] }), {
    write: true,
    workspace: { root: "/srv/new", members: ["m1", "m2"] },
  });

  // 显式 null（供给域清空共享盘）必须清到运行域，而不是留着旧盘继续被写。
  const cleared = castWorkspaceUpdate(db.getFleet(again.fleet.id).workspace, null);
  assert.equal(cleared.write, true);
  assert.equal(cleared.workspace, null);
  db.updateFleet(again.fleet.id, { workspace: cleared.workspace });
  assert.equal(db.getFleet(again.fleet.id).workspace, null, "清空后读回 null（不是 {}）");
  // 本来就没声明 + 再次 null：无写的必要。
  assert.deepEqual(castWorkspaceUpdate(null, null), { write: false });

  // 库里的形状读不懂（手改行）→ 以供给域声明为准收敛，不把它当成「已一致」。
  assert.deepEqual(castWorkspaceUpdate({ root: "   " }, { root: "/srv/fixed" }), { write: true, workspace: { root: "/srv/fixed", members: [] } });
  // 坏的下发（写面已 400，这里兜底）→ 不写，绝不清掉别人的盘。
  assert.deepEqual(castWorkspaceUpdate({ root: "/srv/keep", members: [] }, { root: "   " }), { write: false, malformed: true });

  // 接线：from-template 在 deduped 分支上用 castWorkspaceUpdate 并回报结果。
  const src = fs.readFileSync(new URL("../server/routes/fleets.js", import.meta.url), "utf8");
  const start = src.indexOf('router.post("/from-template"');
  const nextRoute = src.indexOf("router.", start + 10);
  const block = src.slice(start, nextRoute > 0 ? nextRoute : src.length);
  assert.match(block, /out\.deduped && workspaceOverride !== undefined/, "只在 deduped 且显式携带时收敛");
  assert.match(block, /castWorkspaceUpdate\(out\.fleet\?\.workspace \?\? null, workspaceOverride\)/s, "用同一决定函数");
  assert.match(block, /updateFleet\(out\.fleet\.id, \{ workspace: plan\.workspace \}/, "把结果写回既有行");
  assert.match(block, /out\.workspaceSynced = true/, "回报真的写了，不静默");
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

// 租约键（agent 级）：同一块盘上 tenant 只能有一个命名空间。turn 路径从
// `fleet.ownerEmail` 派生（trim+lower，server/fleet-shared-workspace.js），
// 派生规则只有一处（`normalizeWorkspaceTenant`）。agent 级声明里的 tenant 是
// 部署者手写的字符串——「Owner@Example.COM」是最常见的写法（邮箱按名片打）。
// 若原样下发，runner 会去 `/v1/tenants/Owner@Example.COM/claim/...` 认领，而同一
// owner 的 cell turn 在 `/v1/tenants/owner@example.com/claim/...`——同一块盘上
// 两个租约命名空间，各自都以为自己持锁，恰好踩「并发认领只有一个成功」。
test("租约键：agent 级 tenant 与 turn 路径同一归一（trim+lower），同盘同键", () => {
  const declared = "  Owner@Example.COM ";
  const d = composeDescriptor({
    packId: "p",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: agent({ enabled: true, shared: { root: "/srv/shared", tenant: declared } }),
    skillPaths: [],
  });
  assert.equal(d.workspace.workspaceSource, "agent");
  assert.equal(d.workspace.shared.root, "/srv/shared");
  assert.equal(
    d.workspace.shared.tenant,
    normalizeWorkspaceTenant(declared),
    "agent 级 tenant 必须走同一归一（trim+lower），不得把名片写法原样下发",
  );
  const plan = sharedClaimPlan(d.workspace.shared, {});
  assert.equal(plan.mode, "claim");
  assert.equal(plan.tenant, "owner@example.com", "认领键里的 tenant 与 turn 路径同值");

  // 同一 owner、同一块盘：舰队级派生的 tenant 与 agent 级同值声明必须给出
  // 同一个认领键，否则两个成员在同一 root 上互不看见对方的锁。
  const fleetDriven = composeDescriptor({
    packId: "p",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: agent(null),
    skillPaths: [],
    fleetWorkspace: { root: "/srv/shared" },
    fleetId: "fleet_1",
    fleetTenant: declared,
  });
  assert.equal(fleetDriven.workspace.workspaceSource, "fleet");
  assert.equal(
    sharedClaimPlan(fleetDriven.workspace.shared, {}).tenant,
    plan.tenant,
    "同盘同 owner 只能是同一个租约命名空间（两条消费路径同一派生）",
  );

  // 纯空白 tenant 仍是「缺失」：归一不能把它变成可用租约，只能是空白。
  const blank = composeDescriptor({
    packId: "p",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: agent({ enabled: true, shared: { root: "/srv/shared", tenant: "   " } }),
    skillPaths: [],
  });
  assert.equal(
    sharedClaimPlan(blank.workspace.shared, { WORKSPACE_SERVICE_URL: "http://ws" }).mode,
    "refuse",
    "空白 tenant 归一后仍判缺失，配了服务即拒写",
  );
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

// S1（读面同形）：delta「舰队级共享盘声明在运行域同形可读」要求声明在**读面**
// 透传、且读回与声明同形。detail 读面（GET /api/fleets/:id）带 workspace，但
// 列表读面（GET /api/fleets）是逐字段拼行——整列漏掉，舰队声明在列表上静默
// 消失。只看列表的宿主于是把「声明过的队」看成「没声明」。
test("HTTP 列表读面：workspace 与声明同形（root 原样、members 不丢；未声明为 null）", async () => {
  const db = createFleetDatabase({ file: path.join(ROOT, "list-face.db") });
  db.createFleet({ id: "f_decl", name: "Declared", ownerEmail: "owner@local", workspace: { root: "/srv/disk", members: ["m1", "m2"] } });
  db.createFleet({ id: "f_legacy", name: "Legacy", ownerEmail: "owner@local" });
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/fleets`);
    assert.equal(res.status, 200);
    const byId = Object.fromEntries((await res.json()).fleets.map((f) => [f.id, f]));
    assert.deepEqual(
      byId.f_decl.workspace,
      { root: "/srv/disk", members: ["m1", "m2"] },
      "列表读面必须透传与声明同形的 workspace（root 原样、members 不丢）",
    );
    assert.equal(Object.hasOwn(byId.f_decl.workspace, "tenant"), false, "读面不得凭空补 tenant");
    assert.equal(Object.hasOwn(byId.f_decl.workspace, "unit"), false, "读面不得凭空补 unit");
    assert.equal(byId.f_legacy.workspace, null, "未声明的旧行必须是 null，不是 {}");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// 判据：只有形状完整的声明才配开盘——也就是 `resolveSharedWorkspace` 自己写的
// 那段契约（agent-serving.js「only a well-formed object with a non-empty string
// root is a declaration, so the runner never materializes a disk nobody named」）。
// 真实形状的坏声明：空白 root 曾被当成声明原样下发，而 compose.js 的
// `if (root)` 只看真值——`"   "` 通过，dataDir 落成一块名为三个空格的盘。
test("坏声明不得开盘：空白/非字符串 root 在舰队级与 agent 级都被丢弃", () => {
  const badFleet = [{ root: "" }, { root: "   " }, { root: "\t\n" }, { root: 42 }, { root: null }, {}, "not-an-object", null];
  for (const fleetWorkspace of badFleet) {
    const d = composeDescriptor({
      packId: "p",
      version: 1,
      manifest: { name: "pack", agents: [] },
      agent: agent(null),
      skillPaths: [],
      fleetWorkspace,
      fleetId: "f1",
      fleetTenant: "o@x",
    });
    assert.equal(d.workspace, undefined, `坏声明 ${JSON.stringify(fleetWorkspace)} 不得开盘`);
  }

  for (const shared of [{ root: "" }, { root: "   " }, { root: 42 }, {}, null]) {
    const d = composeDescriptor({
      packId: "p",
      version: 1,
      manifest: { name: "pack", agents: [] },
      agent: agent({ enabled: true, shared }),
      skillPaths: [],
    });
    assert.equal(d.workspace?.shared, undefined, `agent 坏声明 ${JSON.stringify(shared)} 不得开盘`);
  }

  // 去空白不能把好盘判死：合法盘根夹空白照旧生效（写入面已经 trim，读面同判据）。
  const kept = composeDescriptor({
    packId: "p",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: agent(null),
    skillPaths: [],
    fleetWorkspace: { root: "  /srv/disk  " },
    fleetId: "f1",
    fleetTenant: "o@x",
  });
  assert.equal(kept.workspace.shared.root, "/srv/disk", "合法盘根去空白后照旧生效");
  const agentKept = composeDescriptor({
    packId: "p",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: agent({ enabled: true, shared: { root: " /srv/solo " } }),
    skillPaths: [],
  });
  assert.equal(agentKept.workspace.shared.root, "/srv/solo", "agent 合法盘根去空白后照旧生效");
});

// 读回同形的边界：`normalizeFleetWorkspace` 曾对超长 root 做 `slice(0, 500)`、
// 对 members 做 `slice(0, 50)` —— 都不是拒收，而是**静默截断**。后果不是「少存
// 一点」：root 是盘的**身份**（unit 由盘根派生），两条不同的超长声明会被截成
// 同一个 root，于是两块互不相干的盘拿到同一个认领键；members 被砍掉的人则
// 永远不会共享，部署者却拿到了 201。delta 的第一条要求是「读回的 workspace
// 与声明同形——root 原样、members 不丢」，所以超限必须拒收，边界内必须原样。
test("超长声明不得静默截断：root/members 超上限即拒收，边界内读回原样", async () => {
  const longRoot = "/srv/" + "a".repeat(600);
  const otherLongRoot = "/srv/" + "a".repeat(495) + "-different-tail";
  assert.equal(normalizeFleetWorkspace({ root: longRoot }), undefined, "超长 root 必须拒收，不得截断成另一块盘");
  assert.equal(
    normalizeFleetWorkspace({ root: otherLongRoot }),
    undefined,
    "另一条不同的超长声明同样拒收——不得与上一条塌成同一个 root",
  );

  const overMembers = Array.from({ length: 51 }, (_, i) => `m${i}`);
  assert.equal(
    normalizeFleetWorkspace({ root: "/srv/x", members: overMembers }),
    undefined,
    "members 超上限必须拒收，不得静默丢掉名单里的人",
  );

  // 边界值（root 恰好 500、members 恰好 50）仍可落库并原样读回。
  const maxRoot = "/srv/" + "a".repeat(495);
  assert.equal(maxRoot.length, 500);
  const maxMembers = Array.from({ length: 50 }, (_, i) => `m${i}`);
  const exact = normalizeFleetWorkspace({ root: maxRoot, members: maxMembers });
  assert.equal(exact.root, maxRoot, "边界内 root 必须原样");
  assert.equal(exact.members.length, 50, "边界内 members 一个都不能丢");

  // 真 HTTP 建队写入口：超长声明必须 400（不是 201 + 截断落库）。
  const db = createFleetDatabase({ file: path.join(ROOT, "overlong-face.db") });
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}/api/fleets`;
    const post = (body) => fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    const bad = await post({ name: "TooLong", workspace: { root: longRoot } });
    assert.equal(bad.status, 400, "超长 root 建队必须 400，不得静默截断落库");
    assert.equal(
      db.listFleets({ ownerEmail: "owner@local" }).filter((f) => f.name === "TooLong").length,
      0,
      "被拒的声明不得留下半截舰队行",
    );

    const ok = await post({ name: "Exact", workspace: { root: maxRoot, members: ["m1", "m2"] } });
    assert.equal(ok.status, 201);
    assert.deepEqual(
      (await ok.json()).fleet.workspace,
      { root: maxRoot, members: ["m1", "m2"] },
      "边界内声明读回必须与声明同形（root 原样、members 不丢）",
    );

    // PATCH 同一道闸：超限声明不得改掉已有声明。
    const id = (await (await post({ name: "Patch", workspace: { root: "/srv/keep" } })).json()).fleet.id;
    const patch = await fetch(`${base}/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace: { root: longRoot } }),
    });
    assert.equal(patch.status, 400, "超长 root PATCH 必须 400");
    assert.deepEqual(db.getFleet(id).workspace, { root: "/srv/keep", members: [] }, "被拒的 PATCH 不得改动已有声明");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// 读面同形的**写入口**：delta 第一条场景说的是「一支舰队声明 workspace → 运行域
// 读回同形」——声明从哪来？运行域的 POST /api/fleets（建队）与 PATCH /:id 是舰队
// 行的两个写入口。PATCH 有 `normalizeFleetWorkspace` 闸；建队路由却只认 name，
// 请求体里的 workspace 被整段忽略——调用者拿到了 201，读回的却是 null（声明
// 静默丢失，正是「MUST NOT 只停在…而无宿主可消费」的反面：这次连存都没存）。
// 用真路由 + 真 sqlite 文件跑：坏的形状必须 400（不是静默丢弃半合法声明），
// 合法声明落库且读回与声明同形（`root` 去空白后原样、`members` 不丢、不凭空补
// `tenant`/`unit`），未声明仍是 null。
test("HTTP 建队写入口：workspace 与 PATCH 同形（合法落库、坏声明 400、未声明 null）", async () => {
  const db = createFleetDatabase({ file: path.join(ROOT, "create-face.db") });
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}/api/fleets`;
    const post = (body) => fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    const ok = await post({ name: "Declared", workspace: { root: "  /srv/disk  ", members: ["m1", "m2"], tenant: "spoof", unit: "spoof" } });
    assert.equal(ok.status, 201);
    const created = (await ok.json()).fleet;
    assert.deepEqual(
      created.workspace,
      { root: "/srv/disk", members: ["m1", "m2"] },
      "建队写入口必须把声明落库并与 PATCH 同形（root 去空白、members 不丢、不存 tenant/unit）",
    );
    // 同一行的独立读面（getFleet）也必须同形——响应体不是唯一真相。
    assert.deepEqual(db.getFleet(created.id).workspace, { root: "/srv/disk", members: ["m1", "m2"] });

    const bad = await post({ name: "Bad", workspace: { root: "   " } });
    assert.equal(bad.status, 400, "坏声明（空白 root）必须 400，不得静默建出一支没有盘的队");
    assert.equal(db.listFleets({ ownerEmail: "owner@local" }).filter((f) => f.name === "Bad").length, 0, "坏声明不得留下半截舰队行");

    const none = await post({ name: "Legacy" });
    assert.equal(none.status, 201);
    assert.equal((await none.json()).fleet.workspace, null, "未声明 = null，不是 {}");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// 非数组的 members 不得静默变成「空名单 = 全员共享」。`members` 是允许名单：
// `resolveTurnFleetWorkspace` 把 `[]` 读成「没有白名单，所有人都能认领这块盘」。
// 一份写了 `members:"m1"` 的声明意图是「只给 m1」，若归一把它压成 `[]`，结果是
// 把一个受限盘向全队**fail-open**放开，而且调用者拿到 201 以为限制生效了。
// 这与 §16「超限拒不截断」同源：声明形状不对时拒收，不得替部署者猜一个更宽松的
// 语义。注意：数组里的坏元素过滤是 §13 钉住的既有契约，本用例只判非数组形状。
test("非数组 members 必须拒收：不得把受限盘 fail-open 成全员共享", async () => {
  for (const members of ["m1", { m1: true }, 42, ""]) {
    assert.equal(
      normalizeFleetWorkspace({ root: "/srv/restricted", members }),
      undefined,
      `members=${JSON.stringify(members)} 不得被压成 []（= 全员共享）`,
    );
  }
  // 未声明 members 与显式 null 仍表示「没有白名单」——既有契约不变。
  assert.deepEqual(normalizeFleetWorkspace({ root: "/srv/open" }), { root: "/srv/open", members: [] });
  assert.deepEqual(normalizeFleetWorkspace({ root: "/srv/open", members: null }), { root: "/srv/open", members: [] });

  // 真 HTTP 建队写入口：非数组 members 必须 400 且零落库，不能 fail-open 落库。
  const db = createFleetDatabase({ file: path.join(ROOT, "members-shape-face.db") });
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}/api/fleets`;
    const bad = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Restricted", workspace: { root: "/srv/restricted", members: "m1" } }),
    });
    assert.equal(bad.status, 400, "非数组 members 建队必须 400，不得 fail-open 落库");
    assert.equal(
      db.listFleets({ ownerEmail: "owner@local" }).filter((f) => f.name === "Restricted").length,
      0,
      "被拒的声明不得留下把受限盘向全员开放的舰队行",
    );
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// detail 读面（GET /api/fleets/:id）是宿主点开一支舰队时的真相来源。列表
// 读面已有同形断言（上文），但建队只用 POST 响应体 + db.getFleet 断言过——
// 没有一条走真实 HTTP detail 读面把声明读回来。若有人把 detail 的投影改成
// 逐字段拼行（列表曾经的缺陷）或在这里补 tenant/unit，声明会在该读面静默
// 变形，而所有既有断言全绿。本用例走两步真实 HTTP（POST → GET detail），
// 并钉住旧行读回 null。
test("HTTP detail 读面：workspace 两步读回同形（不凭空补 tenant/unit，旧行 null）", async () => {
  const db = createFleetDatabase({ file: path.join(ROOT, "detail-face.db") });
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}/api/fleets`;
    const post = (body) => fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    const created = (await (await post({ name: "Declared", workspace: { root: "  /srv/detail  ", members: ["m1", "m2"] } })).json()).fleet;
    const detail = await fetch(`${base}/${created.id}`);
    assert.equal(detail.status, 200);
    const read = (await detail.json()).fleet;
    assert.deepEqual(
      read.workspace,
      { root: "/srv/detail", members: ["m1", "m2"] },
      "detail 读面必须透传与声明同形的 workspace（root 原样、members 不丢）",
    );
    assert.equal(Object.hasOwn(read.workspace, "tenant"), false, "detail 读面不得凭空补 tenant");
    assert.equal(Object.hasOwn(read.workspace, "unit"), false, "detail 读面不得凭空补 unit");

    const legacyId = (await (await post({ name: "Legacy" })).json()).fleet.id;
    const legacyDetail = await fetch(`${base}/${legacyId}`);
    assert.equal(legacyDetail.status, 200);
    assert.equal((await legacyDetail.json()).fleet.workspace, null, "detail 读面的旧行必须是 null，不是 {}");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// ── 租约键（unit）：一块盘一个 unit，不是一个人一个 unit ─────────────────────
// 认领键是 `/v1/tenants/<tenant>/claim/<unit>`。`tenant` 已归一到一处（见上）；
// `unit` 仍会按 **agent 身份**分叉：agent 级声明没写 unit 时 `composeDescriptor`
// 不发 unit，`agent-runner/compose.js` 退回 `descriptor.agentId || agentKey`。
// 于是同一块盘上的两个人各持一把锁（各以为自己持锁的并发写面）：
//   · 队友 A（只有舰队声明）      → unit = fleetId
//   · 队友 B（同根 agent 级声明） → unit = agentId      ← 同一块盘，两个租约
// `unit` 必须是**盘的函数**，不是人的函数：同一 root ⇒ 同一 unit；不同 root ⇒
// 不同 unit（否则两支队的锁并成一把，互不相干的两块盘互相阻塞）。
test("租约键（unit）：同一块盘只能有一个 unit，且 unit 不得由 agent 身份决定", async () => {
  const diskOf = async (name, descriptor) => {
    const spec = await materializeAgentHome({
      homeRoot: path.join(ROOT, `home-${name}`),
      agentKey: `key-${name}`,
      entry: { metadata: descriptor },
      skillContents: {},
      mcpServers: [],
    });
    return spec.sharedWorkspace;
  };
  const compose = (agentDef, extra = {}) =>
    composeDescriptor({ packId: "p", version: 1, manifest: { name: "pack", agents: [] }, agent: agentDef, skillPaths: [], ...extra });
  const fleetArgs = { fleetWorkspace: { root: "/srv/shared" }, fleetId: "fleet_1", fleetTenant: "owner@example.com" };
  const declared = (id, root) => ({ id, name: id, persona: "p", serving: { protocol: "a2a", workspace: { enabled: true, shared: { root, tenant: "owner@example.com" } } } });

  // 队友 A：只有舰队声明。
  const diskA = await diskOf("unit-a", compose(agent(null), fleetArgs));
  // 队友 B：同一块盘、同一 owner，但自带 agent 级声明；部署者只写 root+tenant
  // （`unit` 是内部租约键，声明面从没要求部署者填）。
  const diskB = await diskOf("unit-b", compose(declared("writer", "/srv/shared"), fleetArgs));
  assert.equal(diskB.root, diskA.root, "前提：两人写的是同一块盘");
  assert.equal(diskB.tenant, diskA.tenant, "前提：同一租约命名空间");
  assert.equal(diskB.unit, diskA.unit, "同一块盘只能有一个 unit——否则两人各自以为自己持锁");

  // 两个独立 agent（无舰队）声明同一块盘：unit 也只能由盘决定。
  const soloOne = await diskOf("unit-c", compose(declared("alpha", "/srv/team-disk")));
  const soloTwo = await diskOf("unit-d", compose(declared("beta", "/srv/team-disk")));
  assert.equal(soloTwo.unit, soloOne.unit, "同一块盘的两个 agent 必须认同一个 unit");

  // 不同盘 → 不同 unit：把两支队的租约并成一把，会让互不相干的两块盘互相阻塞。
  const otherDisk = await diskOf("unit-e", compose(declared("alpha", "/srv/other-disk")));
  assert.notEqual(otherDisk.unit, soloOne.unit, "不同盘不得共用一个 unit");
});

// ── 舰队级 arm 的 unit 也必须是盘的函数 ─────────────────────────────────────
// 上一条只钉住了 agent 级 arm。舰队级 arm 仍把 `fleetId` 放进认领键
// （`resolveSharedWorkspace`：`fleetWorkspace.unit || fleetId || 盘根派生`），
// 而 `unit` 是**盘**的名字（`/v1/tenants/<tenant>/claim/<unit>`）：同一位部署者
// 名下的同一块盘会拿到两个键，各持一把别人看不见的锁——
//   · 同一块盘上的两支舰队   → unit = fleet_A / fleet_B
//   · 同一块盘上的舰队与桌面席位（桌面席位加载声明时没有 fleetId，只能按盘根
//     派生——§8 的注释自己写着这条）→ unit = fleet_A / ws-<hash>
//   · turn 路径（server/fleet-shared-workspace.js）取 unit = fleetId，与 runner
//     的键必须同一个；两处一起按盘派生，否则同一支队的 turn 与 runner 各锁一把。
test("租约键（unit）：舰队级 arm 也按盘定键，turn 与 runner 同盘同键", async () => {
  const diskOf = async (name, descriptor) => {
    const spec = await materializeAgentHome({
      homeRoot: path.join(ROOT, `home-${name}`),
      agentKey: `key-${name}`,
      entry: { metadata: descriptor },
      skillContents: {},
      mcpServers: [],
    });
    return spec.sharedWorkspace;
  };
  const compose = (agentDef, extra = {}) =>
    composeDescriptor({ packId: "p", version: 1, manifest: { name: "pack", agents: [] }, agent: agentDef, skillPaths: [], ...extra });
  const diskRoot = "/srv/org-disk";

  // 两支不同舰队声明同一块盘：unit 只能有一个（否则两队并发写同一目录无互斥）。
  const fleetA = await diskOf("fleet-unit-a", compose(agent(null), { fleetWorkspace: { root: diskRoot }, fleetId: "fleet_A", fleetTenant: "owner@example.com" }));
  const fleetB = await diskOf("fleet-unit-b", compose(agent(null), { fleetWorkspace: { root: diskRoot }, fleetId: "fleet_B", fleetTenant: "owner@example.com" }));
  assert.equal(fleetB.unit, fleetA.unit, "同一块盘的两支舰队必须认同一个 unit——否则各以为自己持锁");

  // 同一块盘上的桌面席位（加载声明时没有 fleetId）：也必须同一个键。
  const seat = await diskOf("fleet-unit-seat", compose(agent(null), { fleetWorkspace: { root: diskRoot }, fleetTenant: "owner@example.com" }));
  assert.equal(seat.unit, fleetA.unit, "同一块盘的桌面席位与舰队 runner 必须同一个 unit");

  // unit 是盘的函数，不是队名的函数：舰队身份不得进入这个键。
  assert.notEqual(fleetA.unit, "fleet_A", "unit 不得是舰队身份（同一块盘换个队名就换锁）");
  assert.equal(fleetA.unit, deriveSharedWorkspaceUnit(diskRoot), "舰队级 unit 必须由盘根派生");

  // turn 路径与 runner 路径：同一支队的同一块盘，必须认同一个键。
  const row = { id: "fleet_A", ownerEmail: "owner@example.com", workspace: { root: diskRoot, members: [] } };
  const turnSpec = resolveTurnFleetWorkspace(
    { sourceTag: { fleetId: "fleet_A", memberId: "m1" } },
    { db: { getFleet: (id) => (id === "fleet_A" ? row : null) }, env: {} },
  );
  assert.equal(turnSpec.error, undefined, `turn 路径必须认得这份声明，实际 ${JSON.stringify(turnSpec)}`);
  assert.equal(turnSpec.unit, fleetA.unit, "turn 路径与 runner 必须同一个 unit——否则同一块盘上各锁一把");

  // 声明里带的 unit 若是空白，不得成为认领键（空白键 = 谁也复现不了的租约）。
  const blank = await diskOf("fleet-unit-blank", compose(agent(null), { fleetWorkspace: { root: diskRoot, unit: "   " }, fleetId: "fleet_A", fleetTenant: "owner@example.com" }));
  assert.equal(blank.unit, fleetA.unit, "空白 unit 不得当成声明（否则认领键是三个空格）");

  // 不同盘仍必须不同键。
  const other = await diskOf("fleet-unit-other", compose(agent(null), { fleetWorkspace: { root: "/srv/other-org-disk" }, fleetId: "fleet_A", fleetTenant: "owner@example.com" }));
  assert.notEqual(other.unit, fleetA.unit, "不同盘不得共用一个 unit");
});

// ── 第十条：agent 级声明的 unit 也不得把同一块盘拆成两把锁 ──────────────
// 舰队级 arm 与 turn 路径都已把 unit 收敛为「盘的函数」（§9）。但 agent 级
// arm 仍原样下发部署者手写的 `unit`：同一块盘上，队友 B 用一条 agent 级声明
// 覆盖（写了 root/tenant/unit）就会拿到 `hand-written-unit`，而队友 A 与 cell
// turn 拿 `deriveSharedWorkspaceUnit(root)`——三者在 `/v1/tenants/<tenant>/
// claim/<unit>` 上各持一把别人看不见的锁，正是 shared-agent-workspace 要挡的
// 并发写无互斥。unit 是内部租约键，不是部署者声明面的一部分；任何声明值都
// 不得让同盘的两个人分叉。
test("租约键（unit）：agent 级手写 unit 也不得把同一块盘拆成两把锁", async () => {
  const diskOf = async (name, descriptor) => {
    const spec = await materializeAgentHome({
      homeRoot: path.join(ROOT, `home-${name}`),
      agentKey: `key-${name}`,
      entry: { metadata: descriptor },
      skillContents: {},
      mcpServers: [],
    });
    return spec.sharedWorkspace;
  };
  const compose = (agentDef, extra = {}) =>
    composeDescriptor({ packId: "p", version: 1, manifest: { name: "pack", agents: [] }, agent: agentDef, skillPaths: [], ...extra });
  const diskRoot = "/srv/handwritten-unit-disk";
  const fleetArgs = { fleetWorkspace: { root: diskRoot }, fleetId: "fleet_1", fleetTenant: "owner@example.com" };

  const fleetDriven = await diskOf("unit-handwritten-fleet", compose(agent(null), fleetArgs));

  // 同一块盘、同一 owner，但 agent 级声明里手写了 unit（旧的部署者写法）。
  const agentDeclared = (unit) => ({
    enabled: true,
    shared: { root: diskRoot, tenant: "owner@example.com", unit },
  });
  const overridden = await diskOf("unit-handwritten-agent", compose(agent(agentDeclared("hand-written-unit")), fleetArgs));
  assert.equal(overridden.root, fleetDriven.root, "前提：两份声明指向同一块盘");
  assert.equal(overridden.tenant, fleetDriven.tenant, "前提：同一租约命名空间");
  assert.equal(
    overridden.unit,
    fleetDriven.unit,
    "同一块盘只能有一个 unit——agent 级手写 unit 不得把队友与 turn 拆成两把锁",
  );

  // 独立 agent（无舰队声明）手写 unit 也不得让同盘的两个人分叉。
  const soloA = await diskOf("unit-handwritten-solo-a", compose(agent(agentDeclared("lock-a"))));
  const soloB = await diskOf("unit-handwritten-solo-b", compose(agent(agentDeclared("lock-b"))));
  assert.equal(soloB.unit, soloA.unit, "同一块盘的两个独立 agent 必须认同一个 unit");
  assert.notEqual(soloA.unit, "lock-a", "unit 是盘的函数，不是部署者手写的标签");

  // 空白 unit 不得变成认领键（复现不了的租约）。
  const blank = await diskOf("unit-handwritten-blank", compose(agent(agentDeclared("   ")), fleetArgs));
  assert.equal(blank.unit, fleetDriven.unit, "空白 unit 不得当成声明");
});

// ── 旧舰队行里的手写 unit 也不得拆锁 ────────────────────────────────────────
// §10 把 agent 级的手写 unit 收口到盘根派生，但舰队级 arm 仍采信旧行里手写的
// `unit`（`declaredFleetUnit || deriveSharedWorkspaceUnit(root)`）。这类旧行是
// 真实可达形状：早期写面只判 truthy string root，没有归一 tenant/unit；桌面
// 席位与 turn 路径读同一行，却分别按盘派生认领键。于是同一块盘上 runner 认
// `legacy-hand-written-unit`、cell turn 认 `ws-<hash>`——两个谁也看不见谁的锁。
test("租约键（unit）：旧舰队行的手写 unit 不得让 runner 与 turn 拆成两把锁", async () => {
  const diskRoot = "/srv/legacy-fleet-unit-disk";
  const row = {
    id: "fleet_L",
    ownerEmail: "owner@example.com",
    workspace: { root: diskRoot, members: [], unit: "legacy-hand-written-unit" },
  };
  const d = composeDescriptor({
    packId: "p",
    version: 1,
    manifest: { name: "pack", agents: [] },
    agent: agent(null),
    skillPaths: [],
    fleetWorkspace: row.workspace,
    fleetId: row.id,
    fleetTenant: row.ownerEmail,
  });
  const spec = await materializeAgentHome({
    homeRoot: path.join(ROOT, "home-legacy-fleet-unit"),
    agentKey: "key-legacy-fleet-unit",
    entry: { metadata: d },
    skillContents: {},
    mcpServers: [],
  });
  assert.equal(spec.dataDir, diskRoot, "前提：这条旧行确实驱动了共享盘");
  const plan = sharedClaimPlan(spec.sharedWorkspace, { WORKSPACE_SERVICE_URL: "http://ws" });
  const turn = resolveTurnFleetWorkspace(
    { sourceTag: { fleetId: "fleet_L", memberId: "m1" } },
    { db: { getFleet: (id) => (id === "fleet_L" ? row : null) }, env: {} },
  );
  assert.equal(turn.error, undefined, `turn 路径必须认得这份声明，实际 ${JSON.stringify(turn)}`);
  assert.equal(plan.unit, turn.unit, "同一块盘只能有一个 unit——旧行手写 unit 不得把 runner 与 turn 拆成两把锁");
  assert.notEqual(plan.unit, row.workspace.unit, "unit 是盘的函数，不是旧行手写的标签");
  assert.equal(plan.unit, deriveSharedWorkspaceUnit(diskRoot), "旧行的 unit 必须按盘根派生");
  const childEnv = workspaceChildEnv(spec, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(childEnv.FD_WORKSPACE_UNIT, plan.unit, "child 的 FD_WORKSPACE_UNIT 必须与认领同一把锁");
});

// ── 第十一条：runner 侧的 tenant 归一（旧条目 / 手写描述符） ──────────────
// `composeDescriptor` 交出来的描述符 tenant 已归一（§7）。但 runner 消费的不是
// 组合期的输出，而是 registry 条目本身：`agent-runner/manager.js` 把
// `entry.metadata` 直接当 descriptor 交给 `materializeAgentHome`，而 compose.js
// 自己的注释就点了这两个来源——「an older registry entry, a hand-written one」。
// 这类描述符的 tenant 没经过 composeDescriptor，`sharedClaimPlan` 又只 trim、
// 不归一小写，于是同一条 `{root, tenant}` 在 runner 侧认 `Owner@Example.COM`、
// 在 turn 路径（`server/fleet-shared-workspace.js` 走 trim+lower）认
// `owner@example.com`。认领键是 `/v1/tenants/<tenant>/claim/<unit>`：两个命名
// 空间 = 两把谁也看不见谁的锁 = 并发写同一目录无互斥。
test("租约键（tenant）：旧条目/手写描述符的 tenant 也必须走同一归一，同盘不得两个命名空间", async () => {
  const diskRoot = "/srv/legacy-tenant-disk";
  // 真实形状：registry 里的老条目（或手写条目）直接作为 entry.metadata 进来，
  // 没经过 composeDescriptor —— 部署者写的是名片上的邮箱写法。
  const legacyDescriptor = {
    packId: "p",
    agentId: "analyst",
    version: 1,
    workspace: { enabled: true, shared: { root: diskRoot, tenant: " Owner@Example.COM " } },
  };
  const spec = await materializeAgentHome({
    homeRoot: path.join(ROOT, "home-legacy-tenant"),
    agentKey: "key-legacy-tenant",
    entry: { metadata: legacyDescriptor },
    skillContents: {},
    mcpServers: [],
  });
  assert.equal(spec.dataDir, diskRoot, "前提：这条描述符确实驱动了共享盘");

  const plan = sharedClaimPlan(spec.sharedWorkspace, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(plan.mode, "claim", "前提：有 tenant 就该认领，不是拒写");

  // turn 路径：同一块盘、同一个 owner（fleet.ownerEmail 是那条链路的源头）。
  const turnSpec = resolveTurnFleetWorkspace(
    { sourceTag: { fleetId: "fleet_L", memberId: "m1" } },
    {
      db: {
        getFleet: (id) =>
          id === "fleet_L"
            ? { id: "fleet_L", ownerEmail: "Owner@Example.COM", workspace: { root: diskRoot, members: [] } }
            : null,
      },
      env: {},
    },
  );
  assert.equal(turnSpec.error, undefined, `turn 路径必须认得这份声明，实际 ${JSON.stringify(turnSpec)}`);

  assert.equal(plan.unit, turnSpec.unit, "前提：同盘同 unit（§8/§9 已收敛）");
  assert.equal(
    plan.tenant,
    turnSpec.tenant,
    "runner 与 turn 路径必须认同一个租约命名空间——否则同一块盘上各锁一把",
  );
  assert.equal(plan.tenant, normalizeWorkspaceTenant(" Owner@Example.COM "), "tenant 归一只有一处（trim+lower）");

  // child 侧的写盘也走同一个决策点：它拿到的 tenant 必须与 runner 的认领同一把锁。
  const childEnv = workspaceChildEnv(spec, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(childEnv.FD_WORKSPACE_TENANT, plan.tenant, "child 的 FD_WORKSPACE_TENANT 必须与认领同一把锁");
  assert.equal(childEnv.FD_WORKSPACE_UNIT, plan.unit, "child 的 FD_WORKSPACE_UNIT 必须与认领同一把锁");
});

// ── 旧 registry 条目绕过 composeDescriptor：runner 自己的消费点必须同一判据 ──
// runner 消费的不是组合期的输出，而是 registry 条目本体（`entry.metadata`）——
// `agent-runner/compose.js` 的注释自己点了两种来源：「an older registry entry,
// a hand-written one」。这类描述符不经过 `composeDescriptor` 的 trim/判空，
// 因此 runner 的消费点必须自己守住同一条契约，否则：
//   · `{root:"   "}` 通过裸真值判断，dataDir 落成一块名为三个空格的盘；
//   · `{root:42}` 被 String() 变成目录名 "42"（一个没人声明过的盘）；
//   · `{unit:"   "}` 成为认领键（`/v1/tenants/<tenant>/claim/<三个空格>`），
//     谁也复现不了这把锁。
// 覆盖 solo（materializeAgentHome）与 pod（materializePackHome）两个入口。
test("旧条目直传 runner：空白/非字符串 root 不开盘，空白 unit 不成认领键", async () => {
  const homeOf = (name) => path.join(ROOT, `legacy-${name}`);
  const materialize = async (name, descriptor) => {
    const homeRoot = homeOf(name);
    const spec = await materializeAgentHome({
      homeRoot,
      agentKey: `key-${name}`,
      entry: { metadata: descriptor },
      skillContents: {},
      mcpServers: [],
    });
    return { spec, privateData: path.join(homeRoot, `key-${name}`, "data") };
  };
  const legacy = (shared) => ({ packId: "p", agentId: "analyst", version: 1, workspace: { enabled: true, shared } });

  for (const shared of [{ root: "   ", tenant: "o@x" }, { root: 42, tenant: "o@x" }, { root: "", tenant: "o@x" }, { root: null, tenant: "o@x" }]) {
    const { spec, privateData } = await materialize(`bad-${String(shared.root).replace(/\W+/g, "_")}`, legacy(shared));
    assert.equal(spec.sharedWorkspace, null, `坏 root ${JSON.stringify(shared.root)} 不得开盘`);
    assert.equal(spec.dataDir, privateData, `坏 root ${JSON.stringify(shared.root)} 必须回落私有 data 目录`);
  }

  // 合法盘根夹空白：去空白后照旧生效（同一判据，不是把好盘判死）。
  const kept = await materialize("trimmed", legacy({ root: "  /srv/legacy-disk  ", tenant: "o@x" }));
  assert.equal(kept.spec.sharedWorkspace?.root, "/srv/legacy-disk", "合法盘根去空白后照旧生效");
  assert.equal(kept.spec.dataDir, "/srv/legacy-disk");

  // 空白 unit 不得成为认领键：同一块盘的队友必须得到派生键。
  const blankUnit = await materialize("blank-unit", legacy({ root: "/srv/legacy-disk", tenant: "o@x", unit: "   " }));
  assert.equal(
    blankUnit.spec.sharedWorkspace?.unit,
    deriveSharedWorkspaceUnit("/srv/legacy-disk"),
    "空白 unit 不得成为认领键（否则同盘两把锁）",
  );
  const plan = sharedClaimPlan(blankUnit.spec.sharedWorkspace, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(plan.unit, deriveSharedWorkspaceUnit("/srv/legacy-disk"), "真实认领计划必须收到派生键");

  // pod 入口：同一份坏声明不得打开一块没人命名的盘。
  const podRoot = path.join(ROOT, "legacy-pod");
  const podSpec = await materializePackHome({
    homeRoot: podRoot,
    packId: "p",
    memberSpecs: [{ entry: { metadata: { packId: "p", agentId: "m1", ...legacy({ root: "   ", tenant: "o@x" }) } } }],
    mcpServers: [],
    seedHome: null,
  });
  assert.equal(podSpec.sharedWorkspace, null, "pod 入口的坏 root 不得开盘");
  assert.equal(podSpec.dataDir, path.join(podRoot, podKeyFor("p"), "data"), "pod 坏 root 必须回落私有 data 目录");

  // pod 入口的空白 unit 同样不得成为认领键。
  const podBlank = await materializePackHome({
    homeRoot: path.join(ROOT, "legacy-pod-blank"),
    packId: "p",
    memberSpecs: [{ entry: { metadata: { packId: "p", agentId: "m1", ...legacy({ root: "/srv/pod-disk", tenant: "o@x", unit: "   " }) } } }],
    mcpServers: [],
    seedHome: null,
  });
  assert.equal(podBlank.sharedWorkspace?.unit, deriveSharedWorkspaceUnit("/srv/pod-disk"), "pod 空白 unit 必须派生");
});

// ── 第十一条：旧 registry 条目手写的 unit 不得拆锁 ───────────────────────
// §8/§9/§10/§14 已经把舰队级与 agent 级的 unit 收口到盘根派生，但 runner 消费
// 的是 registry 条目本体（`entry.metadata`），且 materializeAgentHome 的兜底
// 仍采信描述符里手写的 unit（早期写面/手写条目真实可达的形状）。同一块盘：
//   · 队友 A（现行声明）→ unit = ws-<hash>（盘根派生）
//   · 队友 B（旧条目，unit: "hand-written-unit"）→ unit = hand-written-unit
// 两人 tenant/root 都相同、unit 不同 ⇒ 各自持一把别人看不见的锁，同一目录
// 并发写无互斥。unit 是内部租约键，必须从盘根派生；手写值不得进入认领。
test("租约键（unit）：旧条目手写 unit 不得把 runner 与 turn 拆成两把锁", async () => {
  const diskRoot = "/srv/legacy-unit-disk";
  const legacyDescriptor = {
    packId: "p",
    agentId: "analyst",
    version: 1,
    workspace: {
      enabled: true,
      shared: { root: diskRoot, tenant: " Owner@Example.COM ", unit: "hand-written-unit" },
    },
  };
  const spec = await materializeAgentHome({
    homeRoot: path.join(ROOT, "home-legacy-unit"),
    agentKey: "key-legacy-unit",
    entry: { metadata: legacyDescriptor },
    skillContents: {},
    mcpServers: [],
  });
  assert.equal(spec.dataDir, diskRoot, "前提：这条旧条目确实驱动了共享盘");

  const env = { WORKSPACE_SERVICE_URL: "http://ws" };
  const plan = claimUnitFromDescriptor(spec.sharedWorkspace, env);
  assert.equal(plan.mode, "claim", "前提：有 tenant 就该认领");
  const expectedUnit = deriveSharedWorkspaceUnit(diskRoot);
  const turnSpec = resolveTurnFleetWorkspace(
    { sourceTag: { fleetId: "fleet_L", memberId: "m1" } },
    {
      db: {
        getFleet: (id) =>
          id === "fleet_L"
            ? { id: "fleet_L", ownerEmail: "Owner@Example.COM", workspace: { root: diskRoot, members: [] } }
            : null,
      },
      env: {},
    },
  );
  assert.equal(turnSpec.error, undefined, `turn 路径必须认得这份声明，实际 ${JSON.stringify(turnSpec)}`);

  assert.equal(
    plan.unit,
    turnSpec.unit,
    "旧条目手写 unit 不得把 runner 与 turn 拆成两把锁",
  );
  assert.equal(plan.unit, expectedUnit, "unit 是盘的函数，不是旧条目手写的标签");
  assert.notEqual(plan.unit, "hand-written-unit", "手写 unit 不得成为认领键");

  // child 侧写盘也走同一个决策点：它拿到的键必须与 runner 认领的同一把锁。
  const childEnv = workspaceChildEnv(spec, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(childEnv.FD_WORKSPACE_TENANT, plan.tenant, "child tenant 与认领同一命名空间");
  assert.equal(childEnv.FD_WORKSPACE_UNIT, "hand-written-unit", "child env 既有契约不变（unit 原样透传）");
  assert.equal(sharedClaimPlan(spec.sharedWorkspace, env).unit, "hand-written-unit", "共享 plan 契约不变");
});

// ── 读面同形的韧性：坏 JSON 行不得让整个读面 500 ────────────────────────────
// `workspace` 列是 JSON 文本，读写由本模块自己配对；但这一列也能被上一代代码、
// 手工 sqlite UPDATE 或一次崩溃写到半截。facet 侧同名读面用 `json(row.workspace,
// null)` 容忍坏行（`facet/fleets-db.js:254`），运行域却直接 `JSON.parse`——一行
// 坏值让 `getFleet`/`listFleets` 抛错，列表/详情/概览/修复路径（都先过
// `requireOwnedFleet → getFleet`）整面 500：声明过盘的所有其它舰队一起消失。
// delta 第一条场景说的是「读回的 workspace 与声明同形」；坏行没有同形可读，
// 只能读成 `null`（= 没有可用声明），绝不能让读面消失。
test("读面韧性：坏 workspace JSON 行读回 null，不拖垮列表/详情读面", async () => {
  const file = path.join(ROOT, "corrupt-workspace.db");
  const db = createFleetDatabase({ file });
  db.createFleet({ id: "f_ok", name: "Declared", ownerEmail: "owner@local", workspace: { root: "/srv/disk", members: ["m1"] } });
  db.createFleet({ id: "f_bad", name: "Corrupt", ownerEmail: "owner@local" });
  // 真实形状：手工 UPDATE/上一代代码把半截字符串写进同一列（不是构造一个坏对象）。
  const raw = new Database(file);
  raw.prepare("UPDATE fleets SET workspace = ? WHERE id = ?").run('{"root":"/srv/half', "f_bad");
  raw.close();

  assert.equal(db.getFleet("f_bad").workspace, null, "坏行必须读回 null，不得让 getFleet 抛错");
  assert.deepEqual(db.getFleet("f_ok").workspace, { root: "/srv/disk", members: ["m1"] }, "同库里合法声明照旧读回同形");

  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}/api/fleets`;
    const list = await fetch(base);
    assert.equal(list.status, 200, "一行坏 JSON 不得让列表读面 500");
    const byId = Object.fromEntries((await list.json()).fleets.map((f) => [f.id, f]));
    assert.equal(byId.f_bad.workspace, null, "列表读面的坏行必须是 null");
    assert.deepEqual(byId.f_ok.workspace, { root: "/srv/disk", members: ["m1"] }, "列表读面的合法声明照旧同形");

    const detail = await fetch(`${base}/f_bad`);
    assert.equal(detail.status, 200, "详情读面不得因同一行坏 JSON 500（否则连修复入口都打不开）");
    assert.equal((await detail.json()).fleet.workspace, null);

    // 修复路径可达：PATCH 一份合法声明把这行写回同形（读得到才修得回）。
    const patch = await fetch(`${base}/f_bad`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace: { root: "/srv/repaired", members: ["m2"] } }),
    });
    assert.equal(patch.status, 200, "坏行必须能被 PATCH 修复");
    assert.deepEqual(db.getFleet("f_bad").workspace, { root: "/srv/repaired", members: ["m2"] });
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// The tolerant read is a pure decision: half-written text, JSON scalars/arrays,
// and an empty column all have no declaration shape. A parseable object is
// returned verbatim (the read face must not re-normalize what the write faces
// stored), and `parseWorkspaceColumn` must never be the thing that throws.
test("parseWorkspaceColumn：无声明形状读 null，可解析对象原样返回，永不抛错", () => {
  assert.equal(parseWorkspaceColumn(null), null);
  assert.equal(parseWorkspaceColumn(undefined), null);
  assert.equal(parseWorkspaceColumn(""), null);
  assert.equal(parseWorkspaceColumn('{"root":"/srv/half'), null, "半截 JSON 不得抛错");
  assert.equal(parseWorkspaceColumn("null"), null);
  assert.equal(parseWorkspaceColumn("42"), null, "JSON 标量不是声明");
  assert.equal(parseWorkspaceColumn('"a string"'), null, "JSON 字符串不是声明");
  assert.equal(parseWorkspaceColumn("[]"), null, "JSON 数组不是声明");
  assert.equal(parseWorkspaceColumn("true"), null);

  const declared = { root: "/srv/disk", members: ["m1", "m2"] };
  assert.deepEqual(parseWorkspaceColumn(JSON.stringify(declared)), declared, "合法声明逐字节同形读回");
  // A legacy row written before the read face normalized anything: the read
  // face hands it back as stored, never re-normalizes (no invented members[]).
  assert.deepEqual(parseWorkspaceColumn('{"root":"/srv/legacy"}'), { root: "/srv/legacy" });
  assert.deepEqual(parseWorkspaceColumn('{"root":"/srv/legacy","unit":"old-label"}'), { root: "/srv/legacy", unit: "old-label" });
});
