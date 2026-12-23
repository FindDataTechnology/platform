// Verifier probe — land-fleet-workspace-shared-agent-declaration
//
// Hits the REAL judges (no mocks): a real better-sqlite3 file DB, the real
// provisioner, the real composeDescriptor, the real materializeAgentHome on a
// real directory, and an A/B against the BASELINE lib/agent-serving.js pulled
// from git (3a6976f) to prove "undeclared == byte-identical".
//
// Run:  node tmp/verify-land-fleet-ws-probe.mjs
// Exit: 0 = every scenario PASS, 1 = at least one FAIL (the failing assertion
//       is printed with the values it actually saw).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const BASE_SHA = "3a6976f0c75fcaad7d60c7d048d6b1d57e0e4749";

const { createFleetDatabase, setFleetDatabase } = await import(path.join(REPO, "server/routes/fleets-db.js"));
const { createFleetRoutes } = await import(path.join(REPO, "server/routes/fleets.js"));
const express = (await import("express")).default;
const { provisionFleetFromTemplate } = await import(path.join(REPO, "server/fleet-provisioner.js"));
const { parseFleetTemplate, normalizeFleetWorkspace, workspaceError, castWorkspaceUpdate } = await import(path.join(REPO, "server/fleet-template.js"));
const { composeDescriptor, deriveSharedWorkspaceUnit } = await import(path.join(REPO, "lib/agent-serving.js"));
const { materializeAgentHome, materializePackHome, sharedClaimPlan, claimUnitFromDescriptor, SHARED_CLAIM_MODE, workspaceChildEnv } = await import(path.join(REPO, "agent-runner/compose.js"));
const { resolveTurnFleetWorkspace } = await import(path.join(REPO, "server/fleet-shared-workspace.js"));

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "verify-fleet-ws-"));
const results = [];
function judge(id, fn) {
  try {
    const detail = fn();
    results.push({ id, status: "PASS", detail });
    console.log(`PASS  ${id}\n      ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  } catch (err) {
    results.push({ id, status: "FAIL", detail: String(err?.message ?? err) });
    console.log(`FAIL  ${id}\n      ${String(err?.message ?? err).split("\n").join("\n      ")}`);
  }
}
async function judgeAsync(id, fn) {
  try {
    const detail = await fn();
    results.push({ id, status: "PASS", detail });
    console.log(`PASS  ${id}\n      ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  } catch (err) {
    results.push({ id, status: "FAIL", detail: String(err?.message ?? err) });
    console.log(`FAIL  ${id}\n      ${String(err?.message ?? err).split("\n").join("\n      ")}`);
  }
}

const agentOf = (servingWorkspace) => ({
  id: "analyst",
  name: "分析师",
  persona: "p",
  serving: { protocol: "a2a", ...(servingWorkspace ? { workspace: servingWorkspace } : {}) },
});
const emptyManifest = { name: "pack", agents: [] };

// ── Scenario 1: 声明落到运行域且读回同形 ───────────────────────────────────
judge("S1 声明落到运行域且读回同形（real sqlite file）", () => {
  const file = path.join(ROOT, "s1.db");
  const db = createFleetDatabase({ file });
  db.createFleet({ id: "f_s1", name: "Team", ownerEmail: "Owner@X.com", workspace: { root: "/srv/disk", members: ["m1", "m2"] } });
  assert.ok(fs.existsSync(file), "真实 DB 文件必须存在");
  const got = db.getFleet("f_s1").workspace;
  assert.deepEqual(got, { root: "/srv/disk", members: ["m1", "m2"] }, `读回必须同形，实际 ${JSON.stringify(got)}`);
  assert.equal(Object.hasOwn(got, "tenant"), false, "未声明 tenant 时读面不得凭空补 tenant");
  assert.equal(Object.hasOwn(got, "unit"), false, "未声明 unit 时读面不得凭空补 unit");
  return { file, workspace: got };
});

// ── Scenario 2: 从未声明的旧行读回 null ────────────────────────────────────
judge("S2 旧行（workspace NULL）读回 null，不是 {}", () => {
  const file = path.join(ROOT, "s2.db");
  const db = createFleetDatabase({ file });
  db.createFleet({ id: "f_new", name: "New", ownerEmail: "o@x" });
  // A row created BEFORE the column existed: raw insert with workspace left NULL,
  // straight into the same sqlite file the module just migrated.
  const raw = new Database(file);
  raw.prepare(`INSERT INTO fleets (id, name, owner_email, state, created_at, updated_at) VALUES (?,?,?,?,?,?)`)
    .run("f_old", "Legacy", "o@x", "active", Date.now(), Date.now());
  raw.close();
  const legacy = db.getFleet("f_old");
  const fresh = db.getFleet("f_new");
  assert.equal(legacy.workspace, null, `旧行必须 null，实际 ${JSON.stringify(legacy.workspace)}`);
  assert.equal(fresh.workspace, null, "未声明行必须 null");
  assert.notDeepEqual(legacy.workspace, {}, "不得发明空对象让下游当成声明");
  return { legacy: legacy.workspace, undeclared: fresh.workspace };
});

// ── Scenario 3: 舰队声明驱动运行时落盘（from-template → descriptor → 真盘） ──
await judgeAsync("S3 舰队声明驱动运行时落盘（real DB provisioner → compose → real FS）", async () => {
  const file = path.join(ROOT, "s3.db");
  const real = createFleetDatabase({ file });
  const sharedRoot = path.join(ROOT, "srv-shared-disk");
  fs.mkdirSync(sharedRoot, { recursive: true });
  let created = null;
  const db = {
    ...real,
    createFleet: (f) => { created = real.createFleet(f); return created; },
    createMember: (...a) => real.createMember(...a),
    updateFleet: (...a) => real.updateFleet(...a),
    listMembers: (...a) => real.listMembers(...a),
    findPostByTarget: (...a) => real.findPostByTarget(...a),
    findFleetByTemplate: () => null,
  };
  const out = await provisionFleetFromTemplate({
    packId: "pack-s3",
    version: 1,
    manifest: {
      fleet: {
        name: "Team",
        workspace: { root: sharedRoot },
        members: [{ ref: "a", title: "A", target: { kind: "existing-persona", id: "p1" } }],
      },
    },
    ownerEmail: "Owner@X.com",
    deps: {
      db,
      resolveExisting: () => true,
      catalogAgentIds: () => new Set(),
      reconcile: async () => {},
      syncMemoryPolicy: async () => ({ ok: true }),
    },
  });
  assert.equal(out.ok, true, `铸队必须成功，实际 ${JSON.stringify(out)}`);
  const row = real.getFleet(created.id);          // read back through the real DB
  assert.deepEqual(row.workspace, { root: sharedRoot, members: [] }, `舰队行必须带声明，实际 ${JSON.stringify(row.workspace)}`);

  // The member declares NOTHING; the fleet declaration must turn the disk on.
  const descriptor = composeDescriptor({
    packId: "pack-s3",
    version: 1,
    manifest: emptyManifest,
    agent: agentOf(null),
    skillPaths: [],
    fleetWorkspace: row.workspace,
    fleetId: row.id,
    fleetTenant: row.ownerEmail,   // the read face's derivation (local-agent-feed.js:283)
  });
  assert.equal(descriptor.workspace?.enabled, true, "enabled 必须由舰队声明打开");
  assert.equal(descriptor.workspace.shared.root, sharedRoot, `descriptor.workspace.shared.root 必须是声明盘根，实际 ${descriptor.workspace?.shared?.root}`);
  assert.equal(descriptor.workspace.shared.unit, deriveSharedWorkspaceUnit(sharedRoot), "同队成员必须同一 unit（且该键由盘根派生，不由队名）");
  assert.equal(descriptor.workspace.shared.tenant, "owner@x.com", "tenant 必须是 owner 归一化（trim+lower），与 turn 路径同源");
  assert.equal(descriptor.workspace.workspaceSource, "fleet", "契约名 workspaceSource 必须留痕");

  const homeRoot = path.join(ROOT, "s3-home");
  const spec = await materializeAgentHome({
    homeRoot,
    agentKey: "pack-s3-analyst",
    entry: { metadata: descriptor },
    skillContents: {},
    mcpServers: [],
  });
  assert.equal(spec.dataDir, sharedRoot, `运行时落点必须是声明盘根，实际 ${spec.dataDir}`);
  assert.ok(fs.statSync(spec.dataDir).isDirectory(), "声明盘根必须是真实目录");
  assert.equal(fs.existsSync(path.join(homeRoot, "pack-s3-analyst", "data")), false, "声明共享盘时不得再建私有 <home>/data");
  // Real IO: a write through dataDir must land ON the declared disk.
  fs.writeFileSync(path.join(spec.dataDir, "probe.txt"), "x");
  assert.ok(fs.existsSync(path.join(sharedRoot, "probe.txt")), "写 dataDir 必须真的落到声明盘");
  assert.equal(spec.sharedWorkspace.unit, deriveSharedWorkspaceUnit(sharedRoot));
  return { fleetId: row.id, dataDir: spec.dataDir, tenant: descriptor.workspace.shared.tenant, workspaceSource: descriptor.workspace.workspaceSource };
});

// ── Scenario 4: agent 级覆盖胜且留痕 ───────────────────────────────────────
judge("S4 agent 级覆盖胜且 workspaceSource=agent", () => {
  const d = composeDescriptor({
    packId: "p",
    version: 1,
    manifest: emptyManifest,
    agent: agentOf({ enabled: true, shared: { root: "/srv/agent", tenant: "t-agent" } }),
    skillPaths: [],
    fleetWorkspace: { root: "/srv/fleet" },
    fleetId: "fleet_1",
    fleetTenant: "owner@x.com",
  });
  assert.equal(d.workspace.shared.root, "/srv/agent", `必须取 agent 级值，实际 ${d.workspace.shared.root}`);
  assert.equal(d.workspace.workspaceSource, "agent", "必须标注 workspaceSource=agent");
  assert.equal(d.workspace.sharedSource, "agent", "兼容别名必须同值");
  return { root: d.workspace.shared.root, workspaceSource: d.workspace.workspaceSource, alias: d.workspace.sharedSource };
});

// ── Scenario 4b: tenant 归一化与 turn 路径同源 ─────────────────────────────
judge("S4b 旧 tenant 不得盖过 owner；owner 缺失时 fail-closed 为空", () => {
  const declaredStale = composeDescriptor({
    packId: "p", version: 1, manifest: emptyManifest, agent: agentOf(null), skillPaths: [],
    fleetWorkspace: { root: "/srv/disk", tenant: "STALE", unit: "u" }, fleetId: "f1", fleetTenant: " Owner@X.com ",
  });
  assert.equal(declaredStale.workspace.shared.tenant, "owner@x.com", "owner 必须胜过期 tenant 并归一化");
  const noOwner = composeDescriptor({
    packId: "p", version: 1, manifest: emptyManifest, agent: agentOf(null), skillPaths: [],
    fleetWorkspace: { root: "/srv/disk" }, fleetId: "f1", fleetTenant: null,
  });
  assert.equal(noOwner.workspace.shared.tenant, "", "owner 缺失不得发明 tenant");
  const planService = sharedClaimPlan(noOwner.workspace.shared, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(planService.mode, SHARED_CLAIM_MODE.REFUSE, "配了 workspace 服务却无 tenant → refuse");
  const planOff = sharedClaimPlan(noOwner.workspace.shared, {});
  assert.equal(planOff.mode, SHARED_CLAIM_MODE.OFF, "无服务 → off（私有家目录旧路径不变）");
  const planClaim = sharedClaimPlan(declaredStale.workspace.shared, {});
  assert.equal(planClaim.mode, SHARED_CLAIM_MODE.CLAIM, "有 tenant → claim");
  return { tenantFromOwner: declaredStale.workspace.shared.tenant, missingOwner: planService.mode === "refuse" ? "refuse" : planService.mode, legacy: planOff.mode, withTenant: planClaim.mode };
});

// ── B1 re-check (prior verify round FAIL): 舰队声明（声明里没有 tenant）不得被静默跳过 ──
await judgeAsync("B1 舰队声明（声明内无 tenant）不再被静默跳过：claim 而非跳过；无 owner 则 refuse 且不给租约键", async () => {
  // Exactly the prior round's failing shape: the fleet row keeps `{root, members}`
  // only (no tenant) — tenant is a composition-time derivation.
  const declared = { root: path.join(ROOT, "b1-disk"), members: [] };
  fs.mkdirSync(declared.root, { recursive: true });
  const d = composeDescriptor({
    packId: "p", version: 1, manifest: emptyManifest, agent: agentOf(null), skillPaths: [],
    fleetWorkspace: declared, fleetId: "fleet_b1", fleetTenant: "Owner@X.com",
  });
  // What manager.js's spawn gate does now (it used to test `.tenant` on the
  // DECLARATION, which was always "" for a fleet declaration → claim skipped).
  const spec = await materializeAgentHome({
    homeRoot: path.join(ROOT, "b1-home"), agentKey: "p-analyst",
    entry: { metadata: d }, skillContents: {}, mcpServers: [],
  });
  const plan = sharedClaimPlan(spec.sharedWorkspace, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.ok(plan, "声明了共享盘就必须有 claim 计划（不是跳过）");
  assert.equal(plan.mode, SHARED_CLAIM_MODE.CLAIM, `有 owner 时必须是 claim，实际 ${plan.mode}`);
  assert.equal(plan.tenant, "owner@x.com", "claim 的 tenant 必须是 owner 归一化");
  const envClaim = workspaceChildEnv(spec, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(envClaim.FD_WORKSPACE_TENANT, "owner@x.com", "claim 必须把租约键交给子进程");

  // Missing owner + service configured = refuse: keys withheld, never a silent write.
  const dNoOwner = composeDescriptor({
    packId: "p", version: 1, manifest: emptyManifest, agent: agentOf(null), skillPaths: [],
    fleetWorkspace: declared, fleetId: "fleet_b1", fleetTenant: null,
  });
  const specNoOwner = await materializeAgentHome({
    homeRoot: path.join(ROOT, "b1-home2"), agentKey: "p-analyst",
    entry: { metadata: dNoOwner }, skillContents: {}, mcpServers: [],
  });
  const planNoOwner = sharedClaimPlan(specNoOwner.sharedWorkspace, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(planNoOwner.mode, SHARED_CLAIM_MODE.REFUSE, `无 owner 必须 refuse，实际 ${planNoOwner.mode}`);
  const envNoOwner = workspaceChildEnv(specNoOwner, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(Object.hasOwn(envNoOwner, "FD_WORKSPACE_TENANT"), false, "refuse 时不得下发空 tenant 键");
  assert.equal(Object.hasOwn(envNoOwner, "FD_WORKSPACE_UNIT"), false, "refuse 时不得下发 unit 键");
  return { claimTenant: plan.tenant, envKey: envClaim.FD_WORKSPACE_TENANT, missingOwnerMode: planNoOwner.mode, keysWithheld: true };
});

// ── Scenario 7: 列表读面（GET /api/fleets）透传声明 ─────────────────────────
// S1 读的是 getFleet（detail 读面）。delta 说的是「读面」——列表是另一个读面，
// 且是宿主最先读的那个：此前列表逐字段拼行、整列丢掉 workspace，声明在列表上
// 静默消失。这里走真 HTTP（真 express 路由 + 真 sqlite 文件），不打桩。
await judgeAsync("S7 列表读面（真 HTTP GET /api/fleets）透传 workspace，未声明为 null", async () => {
  const file = path.join(ROOT, "s7.db");
  const db = createFleetDatabase({ file });
  db.createFleet({ id: "f_decl", name: "Declared", ownerEmail: "owner@local", workspace: { root: "/srv/disk", members: ["m1", "m2"] } });
  db.createFleet({ id: "f_legacy", name: "Legacy", ownerEmail: "owner@local" });
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/fleets`);
    assert.equal(res.status, 200, `列表必须 200，实际 ${res.status}`);
    const byId = Object.fromEntries((await res.json()).fleets.map((f) => [f.id, f]));
    assert.deepEqual(
      byId.f_decl.workspace,
      { root: "/srv/disk", members: ["m1", "m2"] },
      `列表读面必须与声明同形，实际 ${JSON.stringify(byId.f_decl.workspace)}`,
    );
    assert.equal(Object.hasOwn(byId.f_decl.workspace, "tenant"), false, "列表读面不得凭空补 tenant");
    assert.equal(Object.hasOwn(byId.f_decl.workspace, "unit"), false, "列表读面不得凭空补 unit");
    assert.equal(byId.f_legacy.workspace, null, `未声明行必须 null，实际 ${JSON.stringify(byId.f_legacy.workspace)}`);
    return { declared: byId.f_decl.workspace, undeclared: byId.f_legacy.workspace };
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// ── Scenario 8: 坏声明不得开盘（形状判据） ─────────────────────────────────
// `resolveSharedWorkspace` 自己写着「only a well-formed object with a non-empty
// string root is a declaration」；而 compose.js 的开盘守卫只是 `if (root)`。
// 于是 `{root:"   "}` 曾直接落一块名为三个空格的盘。这里喂真实形状的坏声明。
judge("S8 坏声明不得开盘：空白/非字符串 root 两级都丢弃，合法盘根 trim 后照旧", () => {
  const badFleet = [{ root: "" }, { root: "   " }, { root: "\t\n" }, { root: 42 }, { root: null }, {}, "not-an-object", null];
  for (const fleetWorkspace of badFleet) {
    const d = composeDescriptor({
      packId: "p", version: 1, manifest: emptyManifest, agent: agentOf(null), skillPaths: [],
      fleetWorkspace, fleetId: "f1", fleetTenant: "o@x",
    });
    assert.equal(d.workspace, undefined, `坏舰队声明 ${JSON.stringify(fleetWorkspace)} 不得开盘，实际 ${JSON.stringify(d.workspace)}`);
  }
  const badAgent = [{ root: "" }, { root: "   " }, { root: 42 }, {}, null];
  for (const shared of badAgent) {
    const d = composeDescriptor({
      packId: "p", version: 1, manifest: emptyManifest, agent: agentOf({ enabled: true, shared }), skillPaths: [],
    });
    assert.equal(d.workspace?.shared, undefined, `坏 agent 声明 ${JSON.stringify(shared)} 不得开盘，实际 ${JSON.stringify(d.workspace?.shared)}`);
  }
  const kept = composeDescriptor({
    packId: "p", version: 1, manifest: emptyManifest, agent: agentOf(null), skillPaths: [],
    fleetWorkspace: { root: "  /srv/disk  " }, fleetId: "f1", fleetTenant: "o@x",
  });
  assert.equal(kept.workspace.shared.root, "/srv/disk", `合法盘根去空白后照旧生效，实际 ${JSON.stringify(kept.workspace?.shared?.root)}`);
  return { rejected: badFleet.length + badAgent.length, trimmedRoot: kept.workspace.shared.root };
});

// ── Scenario 9: 同盘同键（tenant 是租约命名空间，不是标签） ─────────────────
// turn 路径从 `fleet.ownerEmail` 派生 tenant（trim+lower，
// server/fleet-shared-workspace.js），派生规则只有一处
// `normalizeWorkspaceTenant`。agent 级声明里的 tenant 由部署者手写，
// 「Owner@Example.COM」是最常见的写法；原样下发就会在同一个 root 上开出
// `/v1/tenants/Owner@Example.COM/claim/...` 与 `/v1/tenants/owner@example.com/...`
// 两个命名空间，两人各自都以为自己持锁。
judge("S9 同盘同键：agent 级 tenant 走同一归一，两条消费路径给出同一个认领 tenant", () => {
  const declared = "  Owner@Example.COM ";
  const agentDriven = composeDescriptor({
    packId: "p", version: 1, manifest: emptyManifest,
    agent: agentOf({ enabled: true, shared: { root: "/srv/shared", tenant: declared } }), skillPaths: [],
  });
  assert.equal(agentDriven.workspace.workspaceSource, "agent");
  const agentPlan = sharedClaimPlan(agentDriven.workspace.shared, {});
  assert.equal(agentPlan.mode, SHARED_CLAIM_MODE.CLAIM, `有名片写法的 tenant 应可认领，实际 ${JSON.stringify(agentPlan)}`);
  assert.equal(agentPlan.tenant, "owner@example.com", `认领 tenant 必须 trim+lower，实际 ${JSON.stringify(agentPlan.tenant)}`);
  const fleetDriven = composeDescriptor({
    packId: "p", version: 1, manifest: emptyManifest, agent: agentOf(null), skillPaths: [],
    fleetWorkspace: { root: "/srv/shared" }, fleetId: "fleet_1", fleetTenant: declared,
  });
  const fleetPlan = sharedClaimPlan(fleetDriven.workspace.shared, {});
  assert.equal(fleetPlan.tenant, agentPlan.tenant, `同一块盘同一 owner 只能有一个命名空间：agent=${agentPlan.tenant} fleet=${fleetPlan.tenant}`);
  const blank = composeDescriptor({
    packId: "p", version: 1, manifest: emptyManifest,
    agent: agentOf({ enabled: true, shared: { root: "/srv/shared", tenant: "   " } }), skillPaths: [],
  });
  assert.equal(
    sharedClaimPlan(blank.workspace.shared, { WORKSPACE_SERVICE_URL: "http://ws" }).mode,
    SHARED_CLAIM_MODE.REFUSE,
    "空白 tenant 归一后仍是缺失：配了服务即拒写，不得变成可用租约",
  );
  return { agentTenant: agentPlan.tenant, fleetTenant: fleetPlan.tenant, sameKey: true };
});

// ── Baseline module for the A/B (extracted from git, never edited) ──────────
const BASE_DIR = path.join(ROOT, "base");
fs.mkdirSync(path.join(BASE_DIR, "lib"), { recursive: true });
// ONLY the baseline agent-serving.js is taken from git. Its sole local import is
// `{ effectiveMcpTools } from "./pack-manifest.js"`, and that file (plus
// ./rhythm.js) is byte-identical between 3a6976f and this worktree
// (`git diff --stat 3a6976f -- lib/pack-manifest.js lib/rhythm.js` = empty), so
// the shim re-exports the real helper instead of dragging in the whole
// packages/ tree. composeDescriptor's own logic is the baseline's, unmodified.
fs.writeFileSync(
  path.join(BASE_DIR, "lib/agent-serving.js"),
  execFileSync("git", ["-C", REPO, "show", `${BASE_SHA}:lib/agent-serving.js`], { encoding: "utf8", maxBuffer: 32 << 20 }),
);
fs.writeFileSync(
  path.join(BASE_DIR, "lib/pack-manifest.js"),
  `export { effectiveMcpTools } from ${JSON.stringify(pathToFileURL(path.join(REPO, "lib/pack-manifest.js")).href)};\n`,
);
const baseline = await import(pathToFileURL(path.join(BASE_DIR, "lib/agent-serving.js")).href);

// ── Scenario 5: agent 单独声明照旧生效（除租约键外与基线逐字节相同） ───────
// 该场景问的是「盘还是那块盘、触发器还是 enabled、来源还是 agent」——这三样
// 必须与基线一致。唯一的差集是 `shared.unit`：过去声明不写 unit 时这个键根本
// 不存在，runner 于是拿 agent 身份当租约键（同一块盘上的人各持一把锁）；现在
// 它由盘根派生。所以 A/B 改成「剔掉 unit 后逐字节相同 + unit 由盘根派生」。
judge("S5 agent 单独声明照旧生效（除租约键外与基线 3a6976f 逐字节相同）", () => {
  const args = { packId: "p", version: 1, manifest: emptyManifest, agent: agentOf({ enabled: true, shared: { root: "/srv/agent", tenant: "t" } }), skillPaths: [], fleetId: "f1" };
  const now = composeDescriptor(args);
  const base = baseline.composeDescriptor(args);
  const withoutUnit = { ...now, workspace: { ...now.workspace, shared: { ...now.workspace.shared, unit: undefined } } };
  // deepEqual 对 undefined 键敏感，用 JSON 往返把该键彻底去掉再比。
  const stripped = JSON.parse(JSON.stringify(withoutUnit));
  assert.deepEqual(stripped, base, "除 shared.unit 外 descriptor 必须与基线完全一致");
  assert.equal(now.workspace.shared.root, "/srv/agent", "盘仍是 agent 声明的那块");
  assert.equal(now.workspace.shared.tenant, "t", "tenant 归一副作用之外的取值不变");
  assert.equal(now.workspace.workspaceSource, "agent", "workspaceSource 留痕（该字段基线 3a6976f 已有，非本变更新增）");
  assert.equal(now.workspace.shared.unit, deriveSharedWorkspaceUnit("/srv/agent"), "租约键由盘根派生，不由 agent 身份决定");
  return { identicalExceptUnit: true, workspaceSource: now.workspace.workspaceSource, unit: now.workspace.shared.unit };
});

// ── Scenario 6: 未声明不改变行为 ───────────────────────────────────────────
judge("S6 未声明不改变行为（descriptor 无 workspace 键）", () => {
  const args = { packId: "p", version: 1, manifest: emptyManifest, agent: agentOf(null), skillPaths: [] };
  const now = composeDescriptor(args);
  const base = baseline.composeDescriptor(args);
  assert.deepEqual(now, base, "未声明时 descriptor 必须与基线逐字节一致");
  assert.equal(Object.hasOwn(now, "workspace"), false, "不得产生空的 workspace.shared");
  return { hasWorkspace: Object.hasOwn(now, "workspace"), byteIdenticalToBaseline: true };
});

// ── Scenario 10: 一块盘一个租约键（unit 由盘决定，不由 agent 身份决定） ──────
// 认领键是 `/v1/tenants/<tenant>/claim/<unit>`。`unit` 过去会按 agent 身份分叉：
// agent 级声明没写 unit 时 compose.js 退回 `descriptor.agentId || agentKey`，于是
// 同一块盘上的两个人各持一把锁。这里走真实链路（composeDescriptor →
// materializeAgentHome → sharedClaimPlan）比较认领键，不比对中间变量。
await judgeAsync("S10 同一块盘一个 unit（agent 身份不得进入租约键）", async () => {
  const diskOf = async (name, descriptor) => {
    const spec = await materializeAgentHome({
      homeRoot: path.join(ROOT, `s10-${name}`),
      agentKey: `s10-key-${name}`,
      entry: { metadata: descriptor },
      skillContents: {},
      mcpServers: [],
    });
    return spec.sharedWorkspace;
  };
  const compose = (agentDef, extra = {}) =>
    composeDescriptor({ packId: "p", version: 1, manifest: emptyManifest, agent: agentDef, skillPaths: [], ...extra });
  const fleetArgs = { fleetWorkspace: { root: "/srv/shared" }, fleetId: "fleet_1", fleetTenant: "owner@example.com" };
  const declared = (id, root) => ({ id, name: id, persona: "p", serving: { protocol: "a2a", workspace: { enabled: true, shared: { root, tenant: "owner@example.com" } } } });

  const diskA = await diskOf("fleet-only", compose(agentOf(null), fleetArgs));
  const diskB = await diskOf("agent-same-root", compose(declared("writer", "/srv/shared"), fleetArgs));
  assert.equal(diskA.root, diskB.root, "前提：同一块盘");
  assert.equal(diskA.unit, diskB.unit, "同一块盘只能是同一个 unit（否则各以为自己持锁）");
  assert.equal(sharedClaimPlan(diskB, { WORKSPACE_SERVICE_URL: "http://ws" }).unit, sharedClaimPlan(diskA, { WORKSPACE_SERVICE_URL: "http://ws" }).unit);

  const soloOne = await diskOf("solo-a", compose(declared("alpha", "/srv/team-disk")));
  const soloTwo = await diskOf("solo-b", compose(declared("beta", "/srv/team-disk")));
  assert.equal(soloOne.unit, soloTwo.unit, "同一块盘的两个 agent 必须认同一个 unit");
  assert.notEqual(soloOne.unit, "alpha", "unit 不得是 agent 身份");
  const other = await diskOf("solo-other", compose(declared("alpha", "/srv/other-disk")));
  assert.notEqual(other.unit, soloOne.unit, "不同盘不得共用一个 unit（否则两块盘互相阻塞）");
  return { sharedDiskUnit: diskA.unit, soloUnit: soloOne.unit, otherDiskUnit: other.unit };
});

// ── Scenario 11: 舰队级 arm 的 unit 也由盘决定 ──────────────────────────────
// S10 只钉住了 agent 级 arm。舰队级 arm 仍把 fleetId 放进认领键，于是同一位
// 部署者名下的同一块盘会拿到两个键：两支舰队各一把锁；或者舰队 runner（有
// fleetId）与同一块盘上的桌面席位（加载声明时没有 fleetId）各一把锁。turn 路径
// （server/fleet-shared-workspace.js）也必须认同一个键，否则同一支队的 turn 与
// runner 互相看不见对方的租约。走真实链路：composeDescriptor →
// materializeAgentHome → sharedClaimPlan，以及真实的 resolveTurnFleetWorkspace。
await judgeAsync("S11 舰队级 arm 也按盘定键（同盘同键：两支舰队 / 桌面席位 / turn 与 runner）", async () => {
  const diskOf = async (name, descriptor) => {
    const spec = await materializeAgentHome({
      homeRoot: path.join(ROOT, `s11-${name}`),
      agentKey: `s11-key-${name}`,
      entry: { metadata: descriptor },
      skillContents: {},
      mcpServers: [],
    });
    return spec.sharedWorkspace;
  };
  const compose = (extra = {}) =>
    composeDescriptor({ packId: "p", version: 1, manifest: emptyManifest, agent: agentOf(null), skillPaths: [], ...extra });
  const diskRoot = "/srv/org-disk";
  const declaredRow = { root: diskRoot, members: [] };

  const fleetA = await diskOf("fleet-a", compose({ fleetWorkspace: declaredRow, fleetId: "fleet_A", fleetTenant: "owner@x.com" }));
  const fleetB = await diskOf("fleet-b", compose({ fleetWorkspace: declaredRow, fleetId: "fleet_B", fleetTenant: "owner@x.com" }));
  const seat = await diskOf("seat", compose({ fleetWorkspace: declaredRow, fleetTenant: "owner@x.com" })); // 桌面席位：无 fleetId
  assert.equal(fleetB.unit, fleetA.unit, "同一块盘的两支舰队必须是同一个 unit（否则各以为自己持锁）");
  assert.equal(seat.unit, fleetA.unit, "同一块盘的桌面席位与舰队 runner 必须是同一个 unit");
  assert.equal(fleetA.unit, deriveSharedWorkspaceUnit(diskRoot), "舰队级 unit 必须由盘根派生");
  assert.notEqual(fleetA.unit, "fleet_A", "unit 不得是舰队身份");
  assert.equal(sharedClaimPlan(fleetB, { WORKSPACE_SERVICE_URL: "http://ws" }).unit, sharedClaimPlan(fleetA, { WORKSPACE_SERVICE_URL: "http://ws" }).unit);

  // turn 路径：真 DB 形状的舰队行（ownerEmail + workspace），真实 resolveTurnFleetWorkspace。
  const turn = resolveTurnFleetWorkspace(
    { sourceTag: { fleetId: "fleet_A", memberId: "m1" } },
    { db: { getFleet: (id) => (id === "fleet_A" ? { id: "fleet_A", ownerEmail: "owner@x.com", workspace: declaredRow } : null) }, env: {} },
  );
  assert.equal(turn?.error, undefined, `turn 路径必须认得这份声明，实际 ${JSON.stringify(turn)}`);
  assert.equal(turn.unit, fleetA.unit, "turn 路径与 runner 必须是同一个 unit（否则同一块盘上各锁一把）");
  assert.equal(turn.tenant, fleetA.tenant, "turn 路径与 runner 必须是同一个租约命名空间");
  return { fleetAUnit: fleetA.unit, fleetBUnit: fleetB.unit, seatUnit: seat.unit, turnUnit: turn.unit };
});


// ── Scenario 12: agent 级手写 unit 也不得拆锁 ──────────────────────────────
// S11 修了舰队级 arm 与 turn 路径，但 agent 级 arm 仍原样下发部署者手写的
// `unit`：同一块盘上 agent 级覆盖用 `hand-written-unit`，舰队队友与 cell turn
// 用 `deriveSharedWorkspaceUnit(root)`——三者互不可见对方的锁。走真实链路
// composeDescriptor → materializeAgentHome → sharedClaimPlan 钉住「盘定键」。
await judgeAsync("S12 agent 级手写 unit 也不得把同一块盘拆成两把锁", async () => {
  const diskOf = async (name, descriptor) => {
    const spec = await materializeAgentHome({
      homeRoot: path.join(ROOT, `s12-${name}`),
      agentKey: `s12-key-${name}`,
      entry: { metadata: descriptor },
      skillContents: {},
      mcpServers: [],
    });
    return spec.sharedWorkspace;
  };
  const compose = (agentDef, extra = {}) =>
    composeDescriptor({ packId: "p", version: 1, manifest: emptyManifest, agent: agentDef, skillPaths: [], ...extra });
  const diskRoot = "/srv/handwritten-disk";
  const fleetArgs = { fleetWorkspace: { root: diskRoot }, fleetId: "fleet_1", fleetTenant: "owner@x.com" };
  const declared = (unit) => ({
    id: "writer", name: "writer", persona: "p",
    serving: { protocol: "a2a", workspace: { enabled: true, shared: { root: diskRoot, tenant: "owner@x.com", unit } } },
  });

  const fleetDriven = await diskOf("fleet", compose(agentOf(null), fleetArgs));
  const overridden = await diskOf("override", compose(declared("hand-written-unit"), fleetArgs));
  assert.equal(overridden.root, fleetDriven.root, "前提：同一块盘");
  assert.equal(overridden.unit, fleetDriven.unit, "agent 级手写 unit 不得把同一块盘拆成两把锁");
  assert.equal(
    sharedClaimPlan(overridden, { WORKSPACE_SERVICE_URL: "http://ws" }).unit,
    sharedClaimPlan(fleetDriven, { WORKSPACE_SERVICE_URL: "http://ws" }).unit,
    "真实认领计划必须同一 unit",
  );

  const soloA = await diskOf("solo-a", compose(declared("lock-a")));
  const soloB = await diskOf("solo-b", compose(declared("lock-b")));
  assert.equal(soloB.unit, soloA.unit, "同盘的两个独立 agent 必须同一个 unit");
  assert.notEqual(soloA.unit, "lock-a", "unit 是盘的函数，不是手写标签");
  const blank = await diskOf("blank", compose(declared("   "), fleetArgs));
  assert.equal(blank.unit, fleetDriven.unit, "空白 unit 不得成为认领键");
  return { fleetUnit: fleetDriven.unit, overrideUnit: overridden.unit, soloUnit: soloA.unit };
});

// ── Scenario 13: 旧条目/手写描述符的 tenant 归一（runner 侧 choke point） ────
// S12 之前所有场景的描述符都出自 composeDescriptor，tenant 已经被归一过。
// 但 runner 消费的是 registry 条目本体（`entry.metadata`），compose.js 的注释
// 自己点了两种来源：「an older registry entry, a hand-written one」。这类描述符
// 的 tenant 没经过 composeDescriptor，而 sharedClaimPlan 曾只 trim 不归一小写：
// 同一块盘上 runner 认 `Owner@Example.COM`、turn 路径认 `owner@example.com`，
// 认领键是 `/v1/tenants/<tenant>/claim/<unit>` —— 两个命名空间、两把锁。
await judgeAsync("S13 旧条目/手写描述符的 tenant 也走同一归一：runner 与 turn 同盘同一命名空间", async () => {
  const diskRoot = "/srv/legacy-tenant-disk";
  // 真实形状：registry 老条目（无 composeDescriptor 介入）直传 materializeAgentHome。
  const legacyDescriptor = {
    packId: "p",
    agentId: "analyst",
    version: 1,
    workspace: { enabled: true, shared: { root: diskRoot, tenant: " Owner@Example.COM " } },
  };
  const spec = await materializeAgentHome({
    homeRoot: path.join(ROOT, "s13-legacy"),
    agentKey: "s13-key",
    entry: { metadata: legacyDescriptor },
    skillContents: {},
    mcpServers: [],
  });
  assert.equal(spec.dataDir, diskRoot, "前提：这条描述符确实驱动了共享盘");

  const env = { WORKSPACE_SERVICE_URL: "http://ws" };
  const plan = claimUnitFromDescriptor(spec.sharedWorkspace, env);
  assert.equal(plan.mode, "claim", "前提：有 tenant 就该认领");

  const turn = resolveTurnFleetWorkspace(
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
  assert.equal(turn?.error, undefined, `turn 路径必须认得这份声明，实际 ${JSON.stringify(turn)}`);
  assert.equal(plan.unit, turn.unit, "前提：同盘同 unit");
  assert.equal(plan.tenant, turn.tenant, "runner 与 turn 必须同一个租约命名空间（否则同盘两把锁）");
  assert.equal(plan.tenant, "owner@example.com", "tenant 归一只有一处：trim+lower");

  // child 侧写盘从同一个决策点取键：它与 runner 的认领必须同一把锁。
  const childEnv = workspaceChildEnv(spec, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(childEnv.FD_WORKSPACE_TENANT, plan.tenant, "child 的 FD_WORKSPACE_TENANT 与认领同一把锁");
  assert.equal(childEnv.FD_WORKSPACE_UNIT, plan.unit, "child 的 FD_WORKSPACE_UNIT 与认领同一把锁");

  // 反例面：空白 tenant 归一后仍是空白（不是"合法租约"），配了服务即拒写。
  const blankSpec = await materializeAgentHome({
    homeRoot: path.join(ROOT, "s13-blank"),
    agentKey: "s13-blank-key",
    entry: { metadata: { ...legacyDescriptor, workspace: { enabled: true, shared: { root: "/srv/blank-tenant-disk", tenant: "   " } } } },
    skillContents: {},
    mcpServers: [],
  });
  assert.equal(
    sharedClaimPlan(blankSpec.sharedWorkspace, { WORKSPACE_SERVICE_URL: "http://ws" }).mode,
    SHARED_CLAIM_MODE.REFUSE,
    "空白 tenant 归一后仍判缺失：配了服务即拒写",
  );
  return { claimTenant: plan.tenant, turnTenant: turn.tenant, unit: plan.unit, childTenant: childEnv.FD_WORKSPACE_TENANT };
});

// S14 之前所有场景的描述符都至少有一个「像样的」root。runner 还消费另一类
// 描述符：比组合环更老的 registry 条目、或人手写的条目——它们从未经过
// composeDescriptor 的 trim/判空。这里用真实 FS 入口证明它不会把坏 root
// 变成一块盘（空白 root 是三个空格的目录，42 是 "42"，两者都无人声明）。
await judgeAsync("S14 旧条目坏 root 不得开盘：真 FS 入口回落私有 data 目录", async () => {
  const mkLegacy = (name, shared) => ({
    packId: "p",
    agentId: "analyst",
    version: 1,
    workspace: { enabled: true, shared },
  });
  const runSolo = async (name, shared) => {
    const homeRoot = path.join(ROOT, `s14-${name}`);
    const spec = await materializeAgentHome({
      homeRoot,
      agentKey: `s14-key-${name}`,
      entry: { metadata: mkLegacy(name, shared) },
      skillContents: {},
      mcpServers: [],
    });
    return { spec, privateData: path.join(homeRoot, `s14-key-${name}`, "data") };
  };

  const observed = [];
  for (const shared of [{ root: "   ", tenant: "o@x" }, { root: 42, tenant: "o@x" }, { root: "", tenant: "o@x" }]) {
    const { spec, privateData } = await runSolo(`bad-${String(shared.root).replace(/\W+/g, "_") || "empty"}`, shared);
    assert.equal(spec.sharedWorkspace, null, `坏 root ${JSON.stringify(shared.root)} 不得开盘`);
    assert.equal(spec.dataDir, privateData, `坏 root ${JSON.stringify(shared.root)} 必须回落私有 data 目录`);
    assert.ok(fs.existsSync(privateData), "回落目录必须真实存在（真 FS，不是计算值）");
    observed.push({ root: shared.root, dataDir: spec.dataDir });
  }

  // 合法盘根夹空白：去空白后照旧生效，且真盘路径就是去空白后的名字。
  const diskRoot = path.join(ROOT, "s14-shared-disk");
  const kept = await runSolo("kept", { root: `  ${diskRoot}  `, tenant: "o@x" });
  assert.equal(kept.spec.sharedWorkspace?.root, diskRoot, "合法盘根去空白后照旧生效");
  assert.equal(kept.spec.dataDir, diskRoot);

  // pod 入口独立走一遍：同一个坏 root 不得在 pod 分支开盘。
  const podHome = path.join(ROOT, "s14-pod");
  const podSpec = await materializePackHome({
    homeRoot: podHome,
    packId: "p",
    memberSpecs: [{ entry: { metadata: mkLegacy("pod", { root: "   ", tenant: "o@x" }) } }],
    mcpServers: [],
    seedHome: null,
  });
  assert.equal(podSpec.sharedWorkspace, null, "pod 入口的坏 root 不得开盘");
  assert.ok(podSpec.dataDir.startsWith(podHome), `pod 必须回落自家私有 data 目录，实际 ${podSpec.dataDir}`);
  assert.ok(fs.existsSync(podSpec.dataDir), "pod 回落目录必须真实存在");

  return { soloFellBack: observed.map((o) => o.dataDir), keptDisk: kept.spec.dataDir, podDataDir: podSpec.dataDir };
});

// ── Scenario 15: 旧舰队行的手写 unit 不得让 runner 与 turn 拆锁 ─────────────
// S11/S12 把舰队级与 agent 级的 unit 收口到盘根派生，但舰队级 arm 仍采信旧行里
// 手写的 `unit`（`declaredFleetUnit || derive…`）。早期写面只判 truthy string
// root，没有归一 tenant/unit，所以这是真实可达的行形状：同一行在 runner 侧认
// `legacy-hand-written-unit`、在 cell turn（resolveTurnFleetWorkspace）认
// `ws-<hash>`——同一块盘两把谁也看不见谁的锁。本场走真实链路证明收口后同键。
await judgeAsync("S15 旧舰队行手写 unit 也不得拆锁：runner 与 turn 同盘同键", async () => {
  const diskRoot = path.join(ROOT, "s15-legacy-fleet-disk");
  const row = {
    id: "fleet_L",
    ownerEmail: "owner@x.com",
    workspace: { root: diskRoot, members: [], unit: "legacy-hand-written-unit" },
  };
  const descriptor = composeDescriptor({
    packId: "p", version: 1, manifest: emptyManifest, agent: agentOf(null), skillPaths: [],
    fleetWorkspace: row.workspace, fleetId: row.id, fleetTenant: row.ownerEmail,
  });
  const spec = await materializeAgentHome({
    homeRoot: path.join(ROOT, "s15-legacy"),
    agentKey: "s15-key",
    entry: { metadata: descriptor },
    skillContents: {},
    mcpServers: [],
  });
  assert.equal(spec.dataDir, diskRoot, "前提：这条旧行确实驱动了共享盘");
  const plan = sharedClaimPlan(spec.sharedWorkspace, { WORKSPACE_SERVICE_URL: "http://ws" });
  const turn = resolveTurnFleetWorkspace(
    { sourceTag: { fleetId: "fleet_L", memberId: "m1" } },
    { db: { getFleet: (id) => (id === "fleet_L" ? row : null) }, env: {} },
  );
  assert.equal(turn?.error, undefined, `turn 路径必须认得这份声明，实际 ${JSON.stringify(turn)}`);
  assert.equal(plan.unit, turn.unit, "runner 与 turn 必须同一把锁（旧行手写 unit 不得拆锁）");
  assert.notEqual(plan.unit, "legacy-hand-written-unit", "unit 是盘的函数，不是旧行手写的标签");
  assert.equal(plan.unit, deriveSharedWorkspaceUnit(diskRoot), "旧行的 unit 必须按盘根派生");
  const childEnv = workspaceChildEnv(spec, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(childEnv.FD_WORKSPACE_UNIT, plan.unit, "child 的 FD_WORKSPACE_UNIT 与认领同一把锁");

  // 对照面：没有手写 unit 的同一块盘拿到完全相同的键（旧行与现行声明同键）。
  const clean = composeDescriptor({
    packId: "p", version: 1, manifest: emptyManifest, agent: agentOf(null), skillPaths: [],
    fleetWorkspace: { root: diskRoot, members: [] }, fleetId: row.id, fleetTenant: row.ownerEmail,
  });
  assert.equal(clean.workspace.shared.unit, plan.unit, "旧行与现行声明必须得到同一个租约键");
  return { runnerUnit: plan.unit, turnUnit: turn.unit, childUnit: childEnv.FD_WORKSPACE_UNIT, legacyLabel: row.workspace.unit };
});

await judgeAsync("S16 旧 registry 条目手写 unit 不得拆锁：runner 认领决策点也按盘定键", async () => {
  const diskRoot = path.join(ROOT, "s16-legacy-entry-disk");
  const descriptor = {
    packId: "p",
    agentId: "analyst",
    version: 1,
    workspace: {
      enabled: true,
      shared: { root: diskRoot, tenant: " Owner@Example.COM ", unit: "hand-written-unit" },
    },
  };
  const spec = await materializeAgentHome({
    homeRoot: path.join(ROOT, "s16-legacy-entry"),
    agentKey: "s16-key",
    entry: { metadata: descriptor },
    skillContents: {},
    mcpServers: [],
  });
  assert.equal(spec.dataDir, diskRoot, "前提：旧条目确实驱动了共享盘");

  const env = { WORKSPACE_SERVICE_URL: "http://ws" };
  const plan = claimUnitFromDescriptor(spec.sharedWorkspace, env);
  assert.equal(plan.mode, "claim", "前提：有 tenant 就该认领");
  const turn = resolveTurnFleetWorkspace(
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
  assert.equal(turn?.error, undefined, `turn 路径必须认得这份声明，实际 ${JSON.stringify(turn)}`);
  assert.equal(plan.unit, turn.unit, "runner 与 turn 必须同一把锁（旧条目的手写 unit 不得拆锁）");
  assert.equal(plan.unit, deriveSharedWorkspaceUnit(diskRoot), "unit 是盘的函数，不是旧条目手写的标签");
  assert.notEqual(plan.unit, "hand-written-unit", "手写 unit 不得成为认领键");
  const childEnv = workspaceChildEnv(spec, env);
  assert.equal(childEnv.FD_WORKSPACE_TENANT, plan.tenant, "child tenant 与认领同一命名空间");
  assert.equal(childEnv.FD_WORKSPACE_UNIT, "hand-written-unit", "child env 既有契约不变（unit 原样透传）");
  assert.equal(sharedClaimPlan(spec.sharedWorkspace, env).unit, "hand-written-unit", "共享 plan 契约不变");

  // 对照面：没有手写 unit 的同一块盘拿到完全相同的键（旧条目与现行声明同键）。
  assert.equal(
    deriveSharedWorkspaceUnit(diskRoot),
    plan.unit,
    "同一块盘的现行声明与旧条目必须同键",
  );
  return { runnerUnit: plan.unit, turnUnit: turn.unit, childUnit: childEnv.FD_WORKSPACE_UNIT, handwritten: descriptor.workspace.shared.unit };
});

// ── Scenario 17: 超限声明必须拒收，不得静默截断成另一块盘 ────────────────────
// delta 第一条要求「读回的 workspace 与声明同形——root 原样、members 不丢」。
// 归一器曾用 `slice(0, 500)` / `slice(0, 50)` 做「截断」，而 root 是盘的**身份**
// （`deriveSharedWorkspaceUnit` 哈希的就是它）：两条不同的超长声明会被截成同一
// 个 root，于是两块互不相干的盘拿到同一个认领键；members 被砍掉的人永远不会
// 共享，部署者却拿到了 201。本场走真 HTTP 建队/PATCH：超限必须 400 且零落库，
// 边界值（500/256/200）必须原样读回。
await judgeAsync("S17 超限声明必须拒收（不是截断）：真 HTTP 建队/PATCH 400，边界值原样", async () => {
  const file = path.join(ROOT, "s17.db");
  const db = createFleetDatabase({ file });
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/fleets`;
    const post = (body) => fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

    const longRoot = "/srv/" + "a".repeat(600);
    const otherLongRoot = "/srv/" + "a".repeat(495) + "-different-tail";
    // 两条不同的超长声明若被截断，会塌成同一个 root（= 同一把租约键）。
    const badOne = await post({ name: "TooLongA", workspace: { root: longRoot } });
    const badTwo = await post({ name: "TooLongB", workspace: { root: otherLongRoot } });
    assert.equal(badOne.status, 400, `超长 root 建队必须 400（不是 201 + 截断），实际 ${badOne.status}`);
    assert.equal(badTwo.status, 400, `另一条不同超长声明同样必须 400，实际 ${badTwo.status}`);
    const landed = db.listFleets({ ownerEmail: "owner@local" }).filter((f) => f.name.startsWith("TooLong"));
    assert.equal(landed.length, 0, `被拒的声明不得留下舰队行，实际 ${JSON.stringify(landed.map((f) => f.workspace))}`);

    const overMembers = Array.from({ length: 51 }, (_, i) => `m${i}`);
    const badMembers = await post({ name: "TooManyMembers", workspace: { root: "/srv/x", members: overMembers } });
    assert.equal(badMembers.status, 400, `members 超上限必须 400（不得静默丢人），实际 ${badMembers.status}`);

    const maxRoot = "/srv/" + "a".repeat(495);
    assert.equal(maxRoot.length, 500, "前提：边界 root 恰好 500");
    const maxMembers = Array.from({ length: 50 }, (_, i) => `m${i}`);
    const exact = await post({ name: "Exact", workspace: { root: maxRoot, members: maxMembers } });
    assert.equal(exact.status, 201, `边界值必须可落库，实际 ${exact.status}`);
    const readBack = (await exact.json()).fleet.workspace;
    assert.equal(readBack.root, maxRoot, "边界 root 必须原样读回（不得截断）");
    assert.deepEqual(readBack.members, maxMembers, "边界 members 一个都不能丢");

    // PATCH 同一道闸：超限声明不得改动已有声明（零残留）。
    const id = (await (await post({ name: "Patch", workspace: { root: "/srv/keep" } })).json()).fleet.id;
    const patch = await fetch(`${base}/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace: { root: longRoot } }),
    });
    assert.equal(patch.status, 400, `超长 root PATCH 必须 400，实际 ${patch.status}`);
    assert.deepEqual(db.getFleet(id).workspace, { root: "/srv/keep", members: [] }, "被拒的 PATCH 不得改动已有声明");

    return { refused: 3, exactRootLen: readBack.root.length, exactMembers: readBack.members.length };
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// ── Scenario 18: non-array `members` must be REFUSED, not coerced to [] ──────
// `members` is an allow-list; the turn path reads [] as "no allow-list — every
// member shares". `members:"m1"` means "restrict to m1"; coercing it to [] fail-
// OPENS the restricted disk to the whole team while the caller gets a 201.
await judgeAsync("S18 非数组 members 必须拒收：不得把受限盘 fail-open 成全员共享", async () => {
  const { normalizeFleetWorkspace } = await import(path.join(REPO, "server/fleet-template.js"));
  for (const members of ["m1", { m1: true }, 42, ""]) {
    assert.equal(
      normalizeFleetWorkspace({ root: "/srv/restricted", members }),
      undefined,
      `members=${JSON.stringify(members)} 不得被压成 []（= 全员共享）`,
    );
  }
  assert.deepEqual(normalizeFleetWorkspace({ root: "/srv/open" }), { root: "/srv/open", members: [] });
  assert.deepEqual(normalizeFleetWorkspace({ root: "/srv/open", members: null }), { root: "/srv/open", members: [] });

  const file = path.join(ROOT, "s18.db");
  const db = createFleetDatabase({ file });
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/fleets`;
    const bad = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Restricted", workspace: { root: "/srv/restricted", members: "m1" } }),
    });
    assert.equal(bad.status, 400, `非数组 members 建队必须 400，实际 ${bad.status}`);
    const landed = db.listFleets({ ownerEmail: "owner@local" }).filter((f) => f.name === "Restricted");
    assert.equal(landed.length, 0, `被拒的声明不得落库（否则受限盘向全员开放），实际 ${JSON.stringify(landed.map((f) => f.workspace))}`);

    const ok = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Open", workspace: { root: "/srv/open", members: null } }),
    });
    assert.equal(ok.status, 201, `members:null 仍表示无白名单，照旧可建队，实际 ${ok.status}`);
    assert.deepEqual((await ok.json()).fleet.workspace, { root: "/srv/open", members: [] });

    return { refusedShapes: 4, postStatus: bad.status, landed: landed.length, nullMembersStatus: ok.status };
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// ── Scenario 19: 模板拒收必须报具体原因（不是通用形状提示）────────────────────
// 供给域写面与运行域写面都走同一个 normalizeFleetWorkspace；模板解析也走它，
// 但此前丢弃了具体理由，只回一句「must be {root,...}」——对 blank root / 超长
// root / 非数组 members / members 超上限四种真实坏形状是同一句话，部署者改不
// 对。本场逐形状先证真被拒，再核理由到达 parseFleetTemplate 的调用者。
judge("S19 模板拒收报具体原因：四种坏形状各有可行动错误", () => {
  const base = {
    name: "T",
    members: [{ ref: "a", title: "A", target: { kind: "existing-persona", id: "p1" } }],
  };
  const overRoot = `/srv/${"a".repeat(500)}`;
  const overMembers = Array.from({ length: 51 }, (_, i) => `m${i}`);
  const cases = [
    [{ root: "   " }, "workspace.root must be a non-empty string"],
    [{ root: overRoot }, "workspace.root exceeds 500 characters"],
    [{ root: "/srv/x", members: "m1" }, "workspace.members must be an array"],
    [{ root: "/srv/x", members: overMembers }, "workspace.members exceeds 50 entries"],
  ];
  for (const [workspace, reason] of cases) {
    assert.equal(normalizeFleetWorkspace(workspace), undefined, `前提：${reason} 必须先被拒收`);
    assert.equal(workspaceError(workspace), reason);
    const out = parseFleetTemplate({ fleet: { ...base, workspace } });
    assert.equal(out.ok, false);
    assert.equal(out.code, "fleet_workspace_invalid");
    assert.equal(out.error, `fleet.workspace: ${reason}`, `模板必须带出具体原因，实际 ${out.error}`);
  }
  return { refused: cases.length, reasons: cases.map(([, reason]) => reason) };
});

// ── Scenario 20: 计费与配额两面必须与其它声明面同一 trim 契约 ─────────────────
// 声明面的 root 是盘的「名字」，空白不是名字的一部分：写面（normalizeFleetWorkspace）、
// 组合期（lib/agent-serving.js）、开盘（agent-runner/compose.js）都先 trim 再判定。
// 计费面（hostedWorkspaceDisks）与配额面（checkWorkspaceQuotas）此前读原始字符串：
//   · " /srv/ws" 不是绝对路径 ⇒ compose 真挂上的托管盘**不计费**；
//   · "/srv/ws " 是绝对路径但 dedup 键不同 ⇒ 同一块盘**计费两次**；
//   · `du -sk " /srv/ws "` 打不开 ⇒ 超配额的共享盘**永远静默**。
await judgeAsync("S20 计费/配额两面与其它声明面同一 trim 契约（同一块盘一个名字、一份账单）", async () => {
  const { hostedWorkspaceDisks, ChildManager } = await import(path.join(REPO, "agent-runner/manager.js"));
  const entry = (root, deployer) => ({ metadata: { workspace: { enabled: true, shared: { root } }, deployer_email: deployer } });

  // ① 计费面：三种写法是同一块盘 ⇒ 一条账单，root 是去空白后的真盘根。
  const billed = hostedWorkspaceDisks([
    entry("/srv/ws-x", "a@t"),
    entry(" /srv/ws-x ", "a@t"),
    entry("/srv/ws-x ", "a@t"),
  ]);
  assert.deepEqual(billed, [{ root: "/srv/ws-x", deployer: "a@t" }], `同一块盘只能有一条账单，实际 ${JSON.stringify(billed)}`);
  // ② 纯空白不是盘 ⇒ 不计费（与 compose.js 的 no-disk 判定一致）。
  assert.deepEqual(hostedWorkspaceDisks([entry("   ", "a@t")]), [], "空白 root 不得计费");

  // ③ 配额面：真目录、真 du -sk、真 meter 事件；root 带夹空白也必须量到同一块盘。
  const sharedRoot = fs.mkdtempSync(path.join(ROOT, "quota-shared-"));
  fs.writeFileSync(path.join(sharedRoot, "blob.bin"), Buffer.alloc(2 * 1024 * 1024, 7));
  const homeRoot = fs.mkdtempSync(path.join(ROOT, "quota-home-"));
  const events = [];
  const warnings = [];
  const manager = new ChildManager({
    config: { homeRoot, meterFile: path.join(homeRoot, "meter.jsonl") },
    registryClient: {},
    clientFactory: () => null,
    log: { log: () => {}, warn: (m) => warnings.push(m), error: () => {} },
    events: (ev) => events.push(ev),
  });
  manager.entries = new Map([
    ["packs-p-analyst", { path: "/packs/p/analyst", metadata: { workspace: { enabled: true, quotaMb: 1, shared: { root: `  ${sharedRoot}  ` } } } }],
  ]);
  manager.checkWorkspaceQuotas();
  assert.equal(warnings.length, 1, "夹空白 root 的超配额共享盘必须被量到（否则守卫永远静默）");
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, "workspace_quota_exceeded");
  assert.ok(events[0].payload.usage_mb > 1, `实测用量应 >1MB，实际 ${events[0].payload.usage_mb}`);

  return { billedRoots: billed.map((b) => b.root), blankBilled: 0, quotaUsageMb: events[0].payload.usage_mb };
});

// ── Scenario 21: the agent-level declaration must pass the REAL install gate ─
// The delta's fourth scenario is "agent 单独声明照旧生效". `resolveSharedWorkspace`
// consumes `serving.workspace.shared`, but the shared manifest gate
// (`validatePackManifest`) used to reject it as an unknown key — so the only way
// to reach that scenario was to hand-write a registry entry. This scenario drives
// the supported path end to end: a real manifest → the SAME validator the install
// and publish faces run → composeDescriptor → materializeAgentHome on a real dir.
await judgeAsync("S21 agent 单独声明走通真实安装链（manifest gate → compose → 真盘）", async () => {
  const { validatePackManifest } = await import(path.join(REPO, "lib/pack-manifest.js"));
  const sharedRoot = path.join(ROOT, "s21-shared");
  fs.mkdirSync(sharedRoot, { recursive: true });
  const manifest = {
    name: "shared-ws-pack",
    agents: [
      {
        id: "analyst",
        name: "分析师",
        persona: "p",
        serving: {
          protocol: "a2a",
          workspace: { enabled: true, shared: { root: sharedRoot, tenant: "Owner@Example.COM " } },
        },
      },
    ],
  };
  // ① The real gate the install/publish faces run must accept the declaration.
  assert.deepEqual(validatePackManifest(manifest), [], "agent 级 shared 声明必须过真安装门");
  // ② A really-bad declaration is still refused by that same gate (not 恒绿).
  const bad = structuredClone(manifest);
  bad.agents[0].serving.workspace.shared = { root: "   " };
  const badErrors = validatePackManifest(bad).filter((e) => String(e.error).includes("workspace"));
  assert.equal(badErrors.length, 1, "空白 root 必须被安装门拒收");
  assert.match(badErrors[0].error, /shared\.root/);
  // ③ The descriptor + real materialization agree on the declared disk, and the
  //    tenant reaches the claim plan in the one normalized form.
  const descriptor = composeDescriptor({
    packId: "shared-ws-pack",
    version: 1,
    manifest,
    agent: manifest.agents[0],
    skillPaths: [],
    deployerEmail: "owner@example.com",
  });
  assert.equal(descriptor.workspace.workspaceSource, "agent");
  const spec = await materializeAgentHome({
    homeRoot: path.join(ROOT, "s21-home"),
    agentKey: "shared-ws-pack-analyst",
    entry: { metadata: descriptor },
    skillContents: {},
    mcpServers: [],
  });
  assert.equal(spec.dataDir, sharedRoot, "运行时落点必须是声明盘根");
  const plan = sharedClaimPlan(spec.sharedWorkspace, { WORKSPACE_SERVICE_URL: "http://ws" });
  assert.equal(plan.mode, "claim");
  assert.equal(plan.tenant, "owner@example.com");
  return { gateErrors: 0, badRefused: badErrors[0].error, dataDir: spec.dataDir, tenant: plan.tenant };
});

// ── Scenario 22: a corrupt `workspace` column must not take the read face down ─
// The column is JSON text this module writes, but it can also be written by an
// older generation, a manual sqlite UPDATE, or a crash mid-write. The facet read
// face already tolerates a bad row (`facet/fleets-db.js` json(v, null)); the run
// domain used to `JSON.parse` raw, so one half-written row made `getFleet` —
// and therefore the whole list/detail/PATCH face — throw. A corrupt row has no
// "same shape" to read back, so it reads as `null` (= no usable declaration);
// every other fleet's declaration keeps reading back verbatim, and the row can
// still be repaired through the normal PATCH face.
await judgeAsync("S22 坏 workspace JSON 行读回 null，列表/详情不 500，且可 PATCH 修复", async () => {
  const { parseWorkspaceColumn } = await import(path.join(REPO, "server/routes/fleets-db.js"));
  // Pure decision first: nothing here is allowed to throw, and scalars/arrays
  // are not declaration shapes.
  for (const raw of [null, undefined, "", '{"root":"/srv/half', "null", "42", '"a string"', "[]", "true"]) {
    assert.equal(parseWorkspaceColumn(raw), null, `无声明形状 ${JSON.stringify(raw)} 必须读 null 且不抛错`);
  }
  assert.deepEqual(parseWorkspaceColumn('{"root":"/srv/legacy"}'), { root: "/srv/legacy" }, "合法旧行原样读回（读面不重新归一）");

  const file = path.join(ROOT, "s22.db");
  const db = createFleetDatabase({ file });
  db.createFleet({ id: "f_ok", name: "Declared", ownerEmail: "owner@local", workspace: { root: "/srv/disk", members: ["m1"] } });
  db.createFleet({ id: "f_bad", name: "Corrupt", ownerEmail: "owner@local" });
  const rawDb = new Database(file);
  rawDb.prepare("UPDATE fleets SET workspace = ? WHERE id = ?").run('{"root":"/srv/half', "f_bad");
  rawDb.close();

  assert.equal(db.getFleet("f_bad").workspace, null, "坏行必须读回 null（不是抛错）");
  assert.deepEqual(db.getFleet("f_ok").workspace, { root: "/srv/disk", members: ["m1"] }, "同库合法声明照旧同形");

  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: "owner@local" });
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/fleets`;
    const list = await fetch(base);
    assert.equal(list.status, 200, `一行坏 JSON 不得让列表读面 500，实际 ${list.status}`);
    const byId = Object.fromEntries((await list.json()).fleets.map((f) => [f.id, f]));
    assert.equal(byId.f_bad.workspace, null, "列表读面的坏行必须是 null");
    assert.deepEqual(byId.f_ok.workspace, { root: "/srv/disk", members: ["m1"] }, "列表读面的合法声明照旧同形");

    const detail = await fetch(`${base}/f_bad`);
    assert.equal(detail.status, 200, `详情读面不得因同一行坏 JSON 500，实际 ${detail.status}`);
    assert.equal((await detail.json()).fleet.workspace, null);

    const patch = await fetch(`${base}/f_bad`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace: { root: "/srv/repaired", members: ["m2"] } }),
    });
    assert.equal(patch.status, 200, `坏行必须能被 PATCH 修复，实际 ${patch.status}`);
    assert.deepEqual(db.getFleet("f_bad").workspace, { root: "/srv/repaired", members: ["m2"] }, "修复后读面同形");
    return { listStatus: list.status, detailStatus: detail.status, repaired: db.getFleet("f_bad").workspace };
  } finally {
    await new Promise((r) => server.close(r));
  }
});

await judgeAsync("S23 重铸带 workspace：装台器 dedup 吞掉的覆盖必须由既有行收敛（含显式清空）", async () => {
  // 真装台器 + 真库：dedup anchor 只回既有行、不看请求体，于是「供给域挪盘后
  // 再铸一次」拿到 200 却还写旧盘。路由用 castWorkspaceUpdate 收敛既有行——
  // 这里把那一半判定原样跑一遍，证明收敛后运行域读面看到的是新盘。
  const db = createFleetDatabase({ file: path.join(ROOT, "s23-recast.db") });
  const manifest = {
    fleet: {
      name: "T",
      workspace: { root: "/srv/tpl" },
      members: [{ ref: "a", title: "A", target: { kind: "existing-persona", id: "p1" } }],
    },
  };
  const deps = { db, resolveExisting: () => true, catalogAgentIds: () => new Set(), reconcile: async () => {}, syncMemoryPolicy: async () => ({ ok: true }) };
  const first = await provisionFleetFromTemplate({ packId: "pack_recast", version: 1, manifest, ownerEmail: "o@x", workspace: { root: "/srv/old" }, deps });
  assert.equal(first.ok, true);
  const again = await provisionFleetFromTemplate({ packId: "pack_recast", version: 1, manifest, ownerEmail: "o@x", workspace: { root: "/srv/new" }, deps });
  assert.equal(again.deduped, true, "前提：同 pack 同 owner 的重铸走 dedup");
  assert.equal(db.getFleet(again.fleet.id).workspace.root, "/srv/old", "前提：装台器 dedup 通道不看请求体（缺陷本体）");

  const plan = castWorkspaceUpdate(db.getFleet(again.fleet.id).workspace, { root: "/srv/new" });
  assert.equal(plan.write, true, "盘根变了必须写");
  db.updateFleet(again.fleet.id, { workspace: plan.workspace });
  assert.equal(db.getFleet(again.fleet.id).workspace.root, "/srv/new", "收敛后运行域读回新盘");

  const clear = castWorkspaceUpdate(db.getFleet(again.fleet.id).workspace, null);
  assert.equal(clear.write, true, "显式 null 必须清到运行域（否则成员继续写主人已清掉的盘）");
  db.updateFleet(again.fleet.id, { workspace: clear.workspace });
  assert.equal(db.getFleet(again.fleet.id).workspace, null);
  assert.deepEqual(castWorkspaceUpdate(null, undefined), { write: false }, "未携带 = 不动既有行（重装不重新声明）");
  db.close();
  return { firstRoot: "/srv/old", convergedRoot: "/srv/new", cleared: null };
});

const failed = results.filter((r) => r.status !== "PASS");
console.log(`\n── summary: ${results.length - failed.length}/${results.length} PASS, ${failed.length} FAIL`);
if (failed.length) console.log(`FAILED: ${failed.map((f) => f.id).join(" | ")}`);
process.exit(failed.length ? 1 : 0);
