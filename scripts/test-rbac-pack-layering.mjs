#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; needs local PostgreSQL (FACET_PG_URI or TIDE_PG_*)
// us-rbac-pack-layering 故事场景判据（packs 经 RBAC 管 agent 与团队，且不绕既有四层闸）。
//
// 真跑：
//   · 真 SQLite（临时 DB_PATH + 临时 cwd 目录/组映射夹具）上走 installPack：
//     真 manifest 校验 → 装包（市场条目 legal-mcp 的组门 groups=[legal] 是真目录给的）→ 读回 installed_packs；
//   · 真 PostgreSQL（独立临时 schema，跑完 DROP）+ 真 Express + loopback HTTP 的 facet RBAC 栈
//     （createRbacStore + registerRbacRoutes，与线上同一套注册）：策略经 POST /api/rbac/policies 写入，
//     生效工具面与调用裁决走 POST /api/rbac/toolface（带已安装 packId，由 manifest 推导两层）。
//   A1  账号不属于 legal 组（装包组门本应拦下）→ 安装报告 requires group: legal 且不留 extension 行；
//       即便团队授权 + 岗位声明都给了该工具面，「尝试调用」仍被装包组门拒（stage=install-group）
//       —— 新授权层没有替代装包组门；账号加入 legal 组后同一调用放行（负例对照），装上的行带
//       requiredGroups=[legal]。
//   A2  某 pack 的 persona 声明了资源集合 → 安装到 workspace（installPack 落库 + 读回 manifest）→
//       POST /api/rbac/toolface {packId, agentId} → 该岗位生效工具面 = 既有声明 ∩ 团队授权 ∩
//       pack allowTools，三者交集只收窄不放大（每层子集都对、只被一层允许的工具缺席）；
//       manifest 对象形状的 persona 声明直接接进来与扁平数组同一把尺（不再被当成未声明而放宽）。
//
// 用法：node scripts/test-rbac-pack-layering.mjs --story us-rbac-pack-layering --scenario A1|A2
//       node scripts/test-rbac-pack-layering.mjs --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景/缺环境

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";

const STORY = "us-rbac-pack-layering";
const SCENARIOS = ["A1", "A2"];

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const ALL = process.argv.includes("--all");
const STORY_ARG = argValue("--story");
const SCENARIO_ARG = argValue("--scenario");

if (!ALL) {
  if (STORY_ARG !== STORY || !SCENARIOS.includes(SCENARIO_ARG)) {
    console.error(`usage: node scripts/test-rbac-pack-layering.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`);
    process.exit(2);
  }
} else if (STORY_ARG && STORY_ARG !== STORY) {
  console.error(`unknown story: ${STORY_ARG}`);
  process.exit(2);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function assertDeep(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label}：期望 ${b}，实得 ${a}`);
}

/** 解析真 PG 连接（与 facet/index.js 的 PG 车道同口径：FACET_PG_URI → TIDE_PG_* 离散变量）。 */
function resolvePgUrl() {
  const env = process.env;
  if (env.FACET_PG_URI) return env.FACET_PG_URI;
  if (env.FACET_PG_URL) return env.FACET_PG_URL;
  if (env.PLATFORM_PG_URI) return env.PLATFORM_PG_URI;
  const host = env.TIDE_PG_HOST || env.FACET_PG_HOST || env.PG_HOST;
  const database = env.TIDE_PG_DATABASE || env.FACET_PG_DATABASE || env.PG_DATABASE;
  if (!host || !database) return null;
  const port = env.TIDE_PG_PORT || env.FACET_PG_PORT || env.PG_PORT || "5432";
  const user = env.TIDE_PG_USER || env.FACET_PG_USER || env.PG_USER || "";
  const pass = env.TIDE_PG_PASSWORD || env.FACET_PG_PASSWORD || env.PG_PASSWORD || "";
  const auth = user ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ""}@` : "";
  return `postgresql://${auth}${host}:${port}/${database}`;
}

const PG_URL = resolvePgUrl();
if (!PG_URL) {
  console.error("BLOCKED(needs-environment): 未配置 FACET_PG_URI / TIDE_PG_*：A1/A2 需要真 PostgreSQL（临时 schema）");
  process.exit(2);
}

// ── 隔离环境：必须在 import 任何读 env/路径的模块之前设置 ────────────────────
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-pack-layering-"));
process.env.DB_PATH = path.join(TMP, "app.db");
// 强制 SQLite 测试夹具后端：本探针只写临时 DB_PATH，绝不碰共享 platform PG 的 main 域
// （2026-12-26 起本地默认 PG；没这两行时 installPack 会把 extension_configs/pack 行写进真库）。
process.env.PLATFORM_DB_BACKEND = "sqlite";
process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
process.env.PLATFORM_DATA_DIR = path.join(TMP, "data");
process.env.DSH_HOME = path.join(TMP, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });
// 市场目录：走 registry-bridge 的 legacy 通道（测试 stub），组映射落 cwd 的 registry-groups.json。
process.env.MARKET_REGISTRY_URL = "https://registry.example.test";
process.env.MARKET_REGISTRY_TOKEN = "test-token";
delete process.env.REGISTRY_URL;
delete process.env.FACET_CATALOG_URL;
// 本探针自己造签名密钥：不依赖外部 env，也不碰正式环境的 secret。
process.env.RBAC_IDENTITY_SECRET = randomBytes(24).toString("hex");
process.env.RBAC_IDENTITY_REQUIRE = "0";
delete process.env.RBAC_IDENTITY_AUDIENCE;
process.chdir(TMP);
fs.writeFileSync(path.join(TMP, "market-catalog.json"), JSON.stringify({ mcpServers: [] }));
fs.writeFileSync(path.join(TMP, "market-catalog-skills.json"), JSON.stringify({ skills: [] }));
fs.writeFileSync(
  path.join(TMP, "registry-groups.json"),
  JSON.stringify({ servers: { "legal-mcp": ["legal"] }, skills: {}, agents: {} }),
);

const express = (await import("express")).default;
const pg = (await import("pg")).default;
const db = await import("../db.js");
const extensionStore = await import("../extension-store.js");
const packStore = await import("../pack-store.js");
const bridge = await import("../registry-bridge.js");
const registryCredentials = await import("../registry-credentials.js");
const { effectiveMcpTools, validatePackManifest } = await import("../lib/pack-manifest.js");
const { patternMatchesTool } = await import("../lib/rbac-toolface.js");
const { createRbacStore, registerRbacRoutes } = await import("../facet/rbac-routes.js");

await db.initDb();
assert(db.isDbReady(), "临时 SQLite 未就绪");

// ── 市场 stub：一个组门条目 legal-mcp（组映射来自上面的 registry-groups.json） ──
function makeFetch() {
  return async (url) => {
    const body = url.includes("/api/skills")
      ? { skills: [], total_count: 0 }
      : url.includes("/api/agents")
        ? { agents: [], total_count: 0 }
        : {
            servers: [
              {
                path: "/legal-mcp",
                display_name: "Legal MCP",
                description: "法务检索/起草工具",
                is_enabled: true,
                health_status: "healthy",
                status: "active",
              },
            ],
            total_count: 1,
          };
    return { ok: true, status: 200, json: async () => body };
  };
}
bridge.initRegistryBridge({ broadcast: () => {}, fetchImpl: makeFetch() });
await bridge.refreshRegistry();

// ── 夹具：一个法务岗位 pack（manifest 是校验过的真形状） ─────────────────────
const AGENT_ID = "legal-clerk";
const MANIFEST = {
  name: "法务岗位包",
  description: "us-rbac-pack-layering 探针夹具",
  mcpServers: [{ registryName: "legal-mcp", allowTools: ["search", "draft", "export", "admin"] }],
  agents: [
    {
      id: AGENT_ID,
      name: "法务专员",
      persona: "你是法务专员，按岗位声明的工具面工作。",
      resources: { mcpServers: ["legal-mcp"], mcpTools: { "legal-mcp": ["search", "draft", "export"] } },
    },
  ],
};

async function withRbacStack(fn) {
  const schema = `rbac_pack_layering_${process.pid}_${randomUUID().slice(0, 8)}`;
  const client = new pg.Client({ connectionString: PG_URL });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}`);
  await client.query(`SET search_path TO ${schema}`);

  const store = createRbacStore({ query: (sql, params) => client.query(sql, params), defaultEffect: "deny" });
  const human = { email: "owner@local" };
  const app = express();
  app.use(express.json());
  registerRbacRoutes(app, {
    resolveUser: () => human,
    store,
    getInstalledPack: (packId) => db.getInstalledPack(packId),
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, { headers = {}, body } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h["content-type"] = "application/json";
    const r = await fetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text.slice(0, 300) };
    }
    return { status: r.status, body: json, text, headers: r.headers };
  };

  try {
    return await fn({ call, store, client, schema });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await client.end().catch(() => {});
  }
}

async function seedTeamAndRole(call, seed, { teamLeaves = null, roleLeaves = ["search", "draft"] } = {}) {
  const teamPolicy = await call("POST", "/api/rbac/policies", {
    body: {
      id: `team-legal-${seed}`,
      principal: { kind: "team", id: "legal" },
      resource: "tool:legal-mcp.*",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
    },
  });
  assert(teamPolicy.status === 201, `团队授权写入失败 status=${teamPolicy.status} ${teamPolicy.text.slice(0, 200)}`);
  for (const leaf of roleLeaves) {
    const p = await call("POST", "/api/rbac/policies", {
      body: {
        id: `role-clerk-${leaf}-${seed}`,
        principal: { kind: "role", id: "legal:clerk" },
        resource: `tool:legal-mcp.${leaf}`,
        actions: ["call"],
        effect: "allow",
        mode: "enforce",
      },
    });
    assert(p.status === 201, `岗位声明写入失败（${leaf}）status=${p.status} ${p.text.slice(0, 200)}`);
  }
  // 团队还授了法务岗面外的工具：它不能因此出现在生效面里（只收窄）。
  if (Array.isArray(teamLeaves)) {
    for (const resource of teamLeaves) {
      const p = await call("POST", "/api/rbac/policies", {
        body: {
          id: `team-extra-${resource.replace(/[^a-z0-9]/gi, "-")}-${seed}`,
          principal: { kind: "team", id: "legal" },
          resource,
          actions: ["call"],
          effect: "allow",
          mode: "enforce",
        },
      });
      assert(p.status === 201, `团队额外授权写入失败（${resource}）status=${p.status} ${p.text.slice(0, 200)}`);
    }
  }
}

// ── A1：装包组门仍拦（新授权层未替代它）；加入 legal 组后同一调用放行 ────────────
async function scenarioA1() {
  return withRbacStack(async ({ call }) => {
    const seed = randomUUID().slice(0, 6);
    const outsider = `outsider-${seed}@x.test`;

    // 0) 夹具自检：manifest 必须先过真校验（否则装的是坏包，证不出来什么）。
    assertDeep(validatePackManifest(MANIFEST), [], "manifest 校验应零错误");
    const entry = await extensionStore.findMarketMcpEntry("legal-mcp");
    assert(entry && Array.isArray(entry.groups), "市场条目 legal-mcp 应带组映射");
    assertDeep(entry.groups, ["legal"], "市场条目 legal-mcp 的组门");
    // 组门在凭据门之前：无凭据也不影响「组门外」的拒绝路径。
    registryCredentials.store({ email: outsider, token: "outsider-token" });

    // 1) 账号不在 legal 组 → installPack 的装包组门拦下：报告 unavailable + 不留 extension 行。
    const deniedPackId = `pack-legal-clerk-denied-${seed}`;
    const denied = await packStore.installPack({
      packId: deniedPackId,
      version: 1,
      manifest: MANIFEST,
      user: { email: outsider, groups: ["staff"] },
      hooks: {},
    });
    const deniedItem = (denied.report.mcpServers ?? []).find((x) => x.name === "legal-mcp");
    assert(deniedItem, `安装报告缺少 legal-mcp：${JSON.stringify(denied.report.mcpServers)}`);
    assert(deniedItem.status === "unavailable", `组门外账号应被拦下，status=${deniedItem.status}`);
    assert(/requires group:\s*legal/.test(deniedItem.reason ?? ""), `拒绝理由应点名组门，实得：${deniedItem.reason}`);
    assert(extensionStore.getMcpServer("legal-mcp") === null, "被组门拦下后不得留下 extension 行");

    // 2) 新授权层就位：团队授权 + 岗位声明都给了这个工具面。
    await seedTeamAndRole(call, seed, { teamLeaves: ["tool:hr.directory"], roleLeaves: ["search", "draft", "export"] });
    const principal = { kind: "agent", id: AGENT_ID, teamId: "legal", roleId: "clerk" };
    const packId = deniedPackId; // 已安装的 pack 行（manifest 在库），由它推导两层
    const tool = "legal-mcp.search";

    // 3) 尝试调用：即使团队 × 岗位 × pack 三层都说「可以」，装包组门说不行 → 仍被拒。
    const before = await call("POST", "/api/rbac/toolface", {
      body: { principal, packId, agentId: AGENT_ID, tool, requiredGroups: entry.groups, accountGroups: ["staff"] },
    });
    assert(before.status === 200, `toolface 调用失败 status=${before.status} ${before.text.slice(0, 200)}`);
    assert(before.body.call, "toolface 响应缺 call 裁决");
    assert(before.body.call.allowed === false, "组门外账号的调用必须被拒（新授权层不得替代装包组门）");
    assert(before.body.call.stage === "install-group", `拒绝阶段应为 install-group，实得 ${before.body.call.stage}（${before.body.call.reason}）`);
    assert(/装包组门/.test(before.body.call.reason ?? ""), `拒绝理由应点名装包组门：${before.body.call.reason}`);
    // 对照：同一层栈在「过了组门」的假设下是放行的（证明确实是组门在拦，不是别的原因）。
    const control = await call("POST", "/api/rbac/toolface", {
      body: { principal, packId, agentId: AGENT_ID, tool, requiredGroups: [], accountGroups: ["staff"] },
    });
    assert(control.body.call?.allowed === true, `去掉组门后同一调用应放行（说明拒绝来自组门）：${control.text.slice(0, 200)}`);

    // 4) 账号加入 legal 组 → 同一安装成功；同一调用放行（负例对照）。
    const joined = ["staff", "legal"];
    const okPackId = `pack-legal-clerk-${seed}`;
    const okInstall = await packStore.installPack({
      packId: okPackId,
      version: 1,
      manifest: MANIFEST,
      user: { email: outsider, groups: joined },
      hooks: {},
    });
    const okItem = (okInstall.report.mcpServers ?? []).find((x) => x.name === "legal-mcp");
    assert(okItem && okItem.status === "installed", `入组后应安装成功：${JSON.stringify(okItem)}`);
    const row = extensionStore.getMcpServer("legal-mcp");
    assert(row, "入组安装后应有 extension 行");
    assertDeep(row.requiredGroups, ["legal"], "装上的行应携带装包组门的组标记");

    const after = await call("POST", "/api/rbac/toolface", {
      body: { principal, packId: okPackId, agentId: AGENT_ID, tool, requiredGroups: row.requiredGroups, accountGroups: joined },
    });
    assert(after.status === 200, `入组后 toolface 调用失败 status=${after.status}`);
    assert(after.body.call?.allowed === true, `入组后同一调用应放行，实得 ${JSON.stringify(after.body.call)}`);
    assert(after.body.call.stage === null, `入组后不应再被拦，stage=${after.body.call.stage}`);

    // 夹具收尾：同一个临时 SQLite 里还要跑 A2（单独跑场景时进程独立，但 --all 共用库）。
    extensionStore.removeMcpServer("legal-mcp");

    return `组门拦下（requires group: legal）→ 调用 stage=install-group 拒 → 入组后同调用 allow（${tool}）`;
  });
}

// ── A2：安装后该岗位生效工具面 = 既有声明 ∩ 团队授权 ∩ pack allowTools（只收窄不放大） ──
async function scenarioA2() {
  return withRbacStack(async ({ call }) => {
    const seed = randomUUID().slice(0, 6);
    const member = `a2-${seed}@x.test`;
    registryCredentials.store({ email: member, token: "a2-token" });
    assertDeep(validatePackManifest(MANIFEST), [], "manifest 校验应零错误");

    // 1) 安装到 workspace：真 installPack（组内账号）→ 读回 installed_packs 里的 manifest。
    const packId = `pack-legal-clerk-a2-${seed}`;
    const installed = await packStore.installPack({
      packId,
      version: 1,
      manifest: MANIFEST,
      user: { email: member, groups: ["staff", "legal"] },
      hooks: {},
    });
    const item = (installed.report.mcpServers ?? []).find((x) => x.name === "legal-mcp");
    assert(item && item.status === "installed", `安装应成功：${JSON.stringify(item)}`);
    const row = db.getInstalledPack(packId);
    assert(row && row.manifest, "安装后应能从 installed_packs 读回 manifest");
    const agentDecl = (row.manifest.agents ?? []).find((a) => a.id === AGENT_ID);
    assert(agentDecl, "读回的 manifest 里应有岗位 legal-clerk");

    // 「既有声明」来自安装回读的 manifest（不是探针自带副本，更不是手拼数组）：
    const effective = effectiveMcpTools(row.manifest, agentDecl);
    assertDeep(effective, { "legal-mcp": ["search", "draft", "export"] }, "既有声明 = 岗位 resources × pack allowTools");

    // 2) 真实策略：团队授权 tool:legal-mcp.*（更宽）；岗位声明只宣布 search+draft。
    await seedTeamAndRole(call, seed, { teamLeaves: ["tool:hr.directory"], roleLeaves: ["search", "draft"] });
    const principal = { kind: "agent", id: AGENT_ID, teamId: "legal", roleId: "clerk" };

    // 3) 安装后读该岗位生效工具面：走线上同一套 /api/rbac/toolface，packId 由服务端从已安装
    //    manifest 推导 pack.allowTools 与 persona 两层，不再由调用方手拼。
    const faceResp = await call("POST", "/api/rbac/toolface", {
      body: { principal, packId, agentId: AGENT_ID, tool: "legal-mcp.search" },
    });
    assert(faceResp.status === 200, `toolface 调用失败 status=${faceResp.status} ${faceResp.text.slice(0, 200)}`);
    assert(faceResp.body.ok === true, `ok=${faceResp.body.ok}`);
    assertDeep(faceResp.body.installed, { packId, version: 1, agentId: AGENT_ID }, "响应应回显推导来源");
    const face = faceResp.body.face;
    assertDeep(face.tools, ["legal-mcp.search", "legal-mcp.draft"], "生效工具面");

    // 每层原样可见，交集逐层子集（只收窄不放大）。
    const layers = Object.fromEntries((face.layers ?? []).map((l) => [l.name, l.patterns]));
    assertDeep(layers["pack.allowTools"], ["legal-mcp.search", "legal-mcp.draft", "legal-mcp.export", "legal-mcp.admin"], "pack.allowTools 层");
    assertDeep(layers["persona.tools"], ["legal-mcp.search", "legal-mcp.draft", "legal-mcp.export"], "persona.tools 层");
    assertDeep([...(layers.policies ?? [])].sort(), ["legal-mcp.draft", "legal-mcp.search"], "policies 层（团队 × 岗位声明）");
    for (const layerName of ["pack.allowTools", "persona.tools", "policies"]) {
      for (const t of face.tools) {
        assert((layers[layerName] ?? []).some((p) => patternMatchesTool(p, t)), `生效面工具 ${t} 不在 ${layerName} 层内 → 被放大了`);
      }
    }
    // 只被部分层允许的工具不得出现：export 只差 policies 层、admin 只在 pack、hr.directory 只在团队授权。
    for (const excluded of ["legal-mcp.export", "legal-mcp.admin", "hr.directory"]) {
      assert(!face.tools.includes(excluded), `只被部分层允许的 ${excluded} 不应出现在生效面`);
    }

    // 4) 一次调用裁决：面内放行；被岗位声明砍掉的 export 拒在 tool-face 阶段。
    assert(faceResp.body.call?.allowed === true, `面内工具应放行：${JSON.stringify(faceResp.body.call)}`);
    assert(faceResp.body.call.stage === null, `stage=${faceResp.body.call.stage}`);
    const exportCall = await call("POST", "/api/rbac/toolface", {
      body: { principal, packId, agentId: AGENT_ID, tool: "legal-mcp.export" },
    });
    assert(exportCall.body.call?.allowed === false, "export 应被拒");
    assert(exportCall.body.call.stage === "tool-face", `export 拒绝阶段应为 tool-face，实得 ${exportCall.body.call.stage}`);

    // 5) manifest 形状（{server:[leaf]}）的 persona 声明直接接进来也必须与扁平数组同一把尺：
    //    声明了只有 search 就只允许 search（修复前会被当成「未声明」把 draft 一起放进来）。
    const objShape = await call("POST", "/api/rbac/toolface", {
      body: { principal, packAllowTools: ["legal-mcp.search", "legal-mcp.draft"], personaTools: { "legal-mcp": ["search"] }, tool: "legal-mcp.draft" },
    });
    assert(objShape.status === 200, `toolface（对象声明）status=${objShape.status}`);
    assertDeep(objShape.body.face.tools, ["legal-mcp.search"], "对象形状 persona 声明也收窄，不是未声明");
    assert(objShape.body.call?.allowed === false, "对象形状声明只有 search → draft 必须被拒");
    assert(objShape.body.call.stage === "tool-face", `draft 拒绝阶段应为 tool-face，实得 ${objShape.body.call.stage}`);

    // 6) 没装过的 pack / 不存在的岗位 → 404，不能被当成「未声明」静默放宽。
    const missingPack = await call("POST", "/api/rbac/toolface", { body: { principal, packId: `no-such-pack-${seed}`, tool: "legal-mcp.search" } });
    assert(missingPack.status === 404 && missingPack.body.code === "PACK_NOT_INSTALLED", `未安装 pack 应 404 PACK_NOT_INSTALLED，实得 ${missingPack.status} ${missingPack.text.slice(0, 120)}`);
    const missingAgent = await call("POST", "/api/rbac/toolface", { body: { principal, packId, agentId: "no-such-agent", tool: "legal-mcp.search" } });
    assert(missingAgent.status === 404 && missingAgent.body.code === "AGENT_NOT_FOUND", `未知岗位应 404 AGENT_NOT_FOUND，实得 ${missingAgent.status} ${missingAgent.text.slice(0, 120)}`);

    return `安装回读 → 生效面 = ${JSON.stringify(face.tools)}（pack ∩ persona ∩ 团队×岗位），export/admin/hr 全缺席，对象形状声明同尺`;
  });
}

const runners = { A1: scenarioA1, A2: scenarioA2 };
const toRun = ALL ? SCENARIOS : [SCENARIO_ARG];

let failed = 0;
for (const name of toRun) {
  try {
    const detail = await runners[name]();
    console.log(`PASS ${STORY} ${name} — ${detail}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${STORY} ${name} — ${e.message}`);
  }
}
console.log(`RBAC_PACK_LAYERING ${failed === 0 ? "pass" : "fail"} (${toRun.length - failed}/${toRun.length})`);
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch {
  /* best-effort cleanup */
}
process.exitCode = failed === 0 ? 0 : 1;