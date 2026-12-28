#!/usr/bin/env node
// 农业/餐饮/酒店三垂直面（复用 ERP 机制）shadow → enforce 闭环验收（us-rbac-erp-verticals-enforce A1/A2/A3，可真跑复验）
//
// 起真实依赖：
//   · 真实 fd-erp-vertical-api（FastAPI：.venv/bin/fd-erp-vertical-api serve，默认 8150）；
//     逻辑库 erp_rbac_pilot 内独立租户 erp_verticals_rbac（schema tenant_erp_verticals_rbac，tenant create 迁移），
//     ERP_API_DATA_DIR 指向隔离目录（农业/餐饮台账落隔离 jsonl，不写用户数据）
//   · 独立 Facet 裁决点（默认 3184，策略面落 tide 库内隔离 schema erp_verticals_acceptance）
//   · rbac-proxy fleet（--fleet；agriculture 3219 / restaurant 3220 / hotel 3221，三份独立清单同连一个上游）：
//     先 --mode shadow 再按清单 enforce 重启
// 验证链路：
//   A1 shadow：按 rbac-onboarding plan 落库 117 条核心角色策略（agriculture 46 / restaurant 59 / hotel 12，
//     岗位声明带团队前缀，满足「岗位 ⊆ 团队」保存期校验；隔离 schema 不污染共享策略）。
//     三服务 viewer 授权读均 200 allow；viewer 未授权写转发上游且 x-rbac-verdict=deny x-rbac-mode=shadow
//     并真实落库（农业建 base / 餐饮建会员 / 酒店写 12-28 房态 qty=3）；operator 写 200 allow 且落库。
//     三个服务各有独立审计通道：business-api:agriculture / business-api:restaurant / business-api:hotel。
//   A2 enforce：三份清单 mode/rollout.stage=enforce、identity.require=true，策略改 enforce 并重启 fleet 代理后：
//     三服务 viewer 授权读 200 allow；viewer 未授权写 403 RBAC_DENIED 且再读业务数据不变；
//     operator 写 200 allow 且落库；逐服务撤销 viewer 读策略下一请求 403、恢复同 ID 下一请求 200 allow；
//     无凭证读 401。
//   A3 onboarding：check --service agriculture/restaurant/hotel → actions 18/24/5 errors=0 warnings=0
//     （scan 18/18 · 24/24 · 5/5）；全量 check（蓝图成文时为 services=20 actions=1016 warnings=0，
//     当前 main 已扩到 22 份清单 / 2177 动作，且本机缺 zhiyantai-internal 扫描仓有 1 条 warn）
//     断言 errors=0、services>=20、actions>=1016 且 enforce 至少含 erp/agriculture/restaurant/hotel。
//
// 用法：
//   node scripts/rbac-erp-verticals-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、ERP_VERTICALS_UPSTREAM_PORT / ERP_VERTICALS_FACET_PORT /
//   ERP_VERTICALS_PROXY_PORTS（"agriculture=3219,restaurant=3220,hotel=3221"）、ERP_VERTICALS_STACK_DIR、
//   RBAC_IDENTITY_SECRET、ERP_VERTICALS_PLATFORM_PG_URI、ERP_VERTICALS_POLICY_PG_URI、ERP_VERTICALS_LEDGER_DSN

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.ERP_VERTICALS_STACK_DIR || "/tmp/rbac-erp-verticals-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const DATA_DIR = path.join(STACK, "erp-data");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const POLICY_DB_BASE = process.env.ERP_VERTICALS_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide";
const PLATFORM_PG = process.env.ERP_VERTICALS_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet";
const LEDGER_DSN = process.env.ERP_VERTICALS_LEDGER_DSN || "postgresql://fd@127.0.0.1:5432/erp_rbac_pilot";
const RBAC_SCHEMA = "erp_verticals_acceptance";
const RBAC_TEAM = "erp-verticals-acceptance";

export const ERP_VERTICALS_TENANT = "erp_verticals_rbac";
export const ERP_VERTICALS_STAFF = "staff-1";
export const ERP_VERTICALS_TENANT_HEADER = "X-ERP-Tenant";
export const ERP_VERTICALS_HOTEL_DAY = "2026-12-28";
export const ERP_VERTICALS_HOTEL_ROOM_TYPE = "deluxe";

export const ERP_VERTICALS = Object.freeze(["agriculture", "restaurant", "hotel"]);
export const ERP_VERTICALS_DEFAULT_PORTS = Object.freeze({
  upstream: 8150,
  facet: 3184,
  proxy: Object.freeze({ agriculture: 3219, restaurant: 3220, hotel: 3221 }),
});
function parseProxyPorts() {
  const raw = process.env.ERP_VERTICALS_PROXY_PORTS;
  const out = { ...ERP_VERTICALS_DEFAULT_PORTS.proxy };
  if (raw) {
    for (const pair of String(raw).split(",")) {
      const idx = pair.indexOf("=");
      if (idx > 0) out[pair.slice(0, idx).trim()] = Number(pair.slice(idx + 1));
    }
  }
  return out;
}
export const ERP_VERTICALS_PORTS = Object.freeze({
  upstream: Number(process.env.ERP_VERTICALS_UPSTREAM_PORT || ERP_VERTICALS_DEFAULT_PORTS.upstream),
  facet: Number(process.env.ERP_VERTICALS_FACET_PORT || ERP_VERTICALS_DEFAULT_PORTS.facet),
  proxy: Object.freeze(parseProxyPorts()),
});

export const ERP_VERTICALS_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const ERP_VERTICALS_CORE_POLICY_BY_ROLE = Object.freeze({
  agriculture: Object.freeze({ viewer: 10, operator: 18, admin: 18 }),
  restaurant: Object.freeze({ viewer: 11, operator: 24, admin: 24 }),
  hotel: Object.freeze({ viewer: 2, operator: 5, admin: 5 }),
});
export const ERP_VERTICALS_CORE_POLICY_COUNT_BY_SERVICE = Object.freeze({ agriculture: 46, restaurant: 59, hotel: 12 });
export const ERP_VERTICALS_CORE_POLICY_COUNT = 117; // 46 + 59 + 12
export const ERP_VERTICALS_ONBOARDING_MIN_SERVICES = 20; // 蓝图成文时 20 份清单
export const ERP_VERTICALS_ONBOARDING_MIN_ACTIONS = 1016; // 蓝图成文时 1016 动作
export const ERP_VERTICALS_ACTIONS = Object.freeze({ agriculture: 18, restaurant: 24, hotel: 5 });
export const ERP_VERTICALS_VIEWER_READ_POLICY_IDS = Object.freeze({
  agriculture: "agriculture-viewer-get-erp-agriculture-v1-master-kind",
  restaurant: "restaurant-viewer-get-erp-restaurant-v1-members",
  hotel: "hotel-viewer-get-erp-hotel-v1-availability",
});
export const ERP_VERTICALS_OPERATOR_WRITE_POLICY_IDS = Object.freeze({
  agriculture: "agriculture-operator-post-erp-agriculture-v1-master-kind",
  restaurant: "restaurant-operator-post-erp-restaurant-v1-members",
  hotel: "hotel-operator-post-erp-hotel-v1-availability",
});

export const ERP_VERTICALS_ACCEPTANCE_CHECKS = Object.freeze([
  "shadow 117 条核心角色策略落库（agriculture 46 / restaurant 59 / hotel 12）",
  "shadow 农业 viewer GET /erp/agriculture/v1/master/base 200 allow",
  "shadow 餐饮 viewer GET /erp/restaurant/v1/members 200 allow",
  "shadow 酒店 viewer GET /erp/hotel/v1/availability 200 allow",
  "shadow 三服务 viewer 未授权写转发上游且 verdict=deny mode=shadow",
  "shadow 三服务被影子放行的 viewer 写真实落库",
  "shadow 三服务 operator 写 200 allow 且真实落库",
  "shadow 三服务各自有 business-api:<service> 审计通道（allow + deny）",
  "enforce 三份清单 mode/rollout.stage=enforce、identity.require=true",
  "enforce 117 条核心角色策略处于 enforce 档",
  "enforce 农业/餐饮/酒店 viewer 授权读均 200 allow",
  "enforce 三服务 viewer 未授权写均 403 RBAC_DENIED",
  "enforce 三服务被拒写后再读业务数据不变",
  "enforce 三服务 operator 写均 200 allow 且真实落库",
  "enforce 农业撤销读策略下一请求 403、恢复同 ID 下一请求 200 allow",
  "enforce 餐饮撤销读策略下一请求 403、恢复同 ID 下一请求 200 allow",
  "enforce 酒店撤销读策略下一请求 403、恢复同 ID 下一请求 200 allow",
  "enforce 三服务无凭证读均 401",
  "rbac-onboarding check --service agriculture → actions=18 errors=0 warnings=0（scan 18/18）",
  "rbac-onboarding check --service restaurant → actions=24 errors=0 warnings=0（scan 24/24）",
  "rbac-onboarding check --service hotel → actions=5 errors=0 warnings=0（scan 5/5）",
  "rbac-onboarding check 全量 errors=0 且 enforce 含 erp/agriculture/restaurant/hotel",
]);

const FACET = `http://127.0.0.1:${ERP_VERTICALS_PORTS.facet}`;
const UPSTREAM = `http://127.0.0.1:${ERP_VERTICALS_PORTS.upstream}`;
const proxyBase = (service) => `http://127.0.0.1:${ERP_VERTICALS_PORTS.proxy[service]}`;
const AGRI_FILE = path.join(DATA_DIR, `agriculture-${ERP_VERTICALS_TENANT}.jsonl`);
const MEMBERSHIP_FILE = path.join(DATA_DIR, `membership-${ERP_VERTICALS_TENANT}.jsonl`);

/** 每服务各自的读/写路径、计数口径与落库判据（三服务同一真实上游、独立路由前缀）。 */
export const ERP_VERTICAL_TARGETS = Object.freeze({
  agriculture: Object.freeze({
    read: Object.freeze({ method: "GET", path: "/erp/agriculture/v1/master/base" }),
    write: Object.freeze({ method: "POST", path: "/erp/agriculture/v1/master/base" }),
    count: (json) => Number(json?.total ?? -1),
  }),
  restaurant: Object.freeze({
    read: Object.freeze({ method: "GET", path: "/erp/restaurant/v1/members" }),
    write: Object.freeze({ method: "POST", path: "/erp/restaurant/v1/members" }),
    count: (json) => Number(json?.total ?? -1),
  }),
  hotel: Object.freeze({
    read: Object.freeze({ method: "GET", path: `/erp/hotel/v1/availability?room_type=${ERP_VERTICALS_HOTEL_ROOM_TYPE}&day=${ERP_VERTICALS_HOTEL_DAY}` }),
    write: Object.freeze({ method: "POST", path: "/erp/hotel/v1/availability" }),
    count: (json) => (typeof json?.data === "number" ? json.data : Number(json?.data ?? -1)),
  }),
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isDenyVerdict = (v) => v === "deny" || v === "default-deny";

function childEnv(extra) {
  return { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:${process.env.PATH || ""}`, ...extra };
}

function spawnService(name, cmd, cwd, env) {
  const out = fs.openSync(path.join(LOG_DIR, `${name}.log`), "a");
  const child = spawn(cmd[0], cmd.slice(1), { cwd, env: childEnv(env), stdio: ["ignore", out, out] });
  child.__name = name;
  child.__log = path.join(LOG_DIR, `${name}.log`);
  return child;
}

async function stopService(child) {
  if (!child || child.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch {}
      resolve();
    }, 3000);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
    try { child.kill("SIGTERM"); } catch { clearTimeout(timer); resolve(); }
  });
}

async function waitUp(url, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(1500) });
      if (res.status < 500) return res.status;
      lastErr = `status=${res.status}`;
    } catch (e) { lastErr = e.message; }
    await sleep(300);
  }
  throw new Error(`${label} 未就绪（${url}）：${lastErr}`);
}

function corePolicyTemplates(service) {
  const out = execFileSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", service, "--json"], { cwd: ROOT, encoding: "utf8" });
  const plan = JSON.parse(out);
  return (plan.policyTemplates || []).filter((t) => ERP_VERTICALS_CORE_ROLES.includes(t.role));
}

async function postPolicy(policy) {
  const res = await fetch(`${FACET}/api/rbac/policies`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(policy),
  });
  if (!res.ok) throw new Error(`策略落库失败 ${policy.id}: ${res.status} ${await res.text()}`);
}

// 岗位声明必须落在团队授权内（us-rbac-role-inheritance A2）：先在隔离 schema 落一条覆盖全动作的团队授权。
async function upsertTeamGrant() {
  await postPolicy({
    id: `${RBAC_TEAM}-team-grant`,
    principal: { kind: "team", id: RBAC_TEAM },
    resource: "*",
    actions: ["read", "create", "update", "delete", "call"],
    effect: "allow",
    mode: "enforce",
  });
}

async function upsertPolicy(tpl, mode) {
  await postPolicy({
    id: tpl.id,
    principal: tpl.principal,
    teamId: tpl.principal?.kind === "role" ? RBAC_TEAM : undefined,
    resource: tpl.resource,
    actions: tpl.actions,
    effect: tpl.effect || "allow",
    mode,
    note: tpl.title || tpl.id,
  });
}

function schemaPgUrl() {
  const u = new URL(POLICY_DB_BASE);
  u.searchParams.set("options", `-c search_path=${RBAC_SCHEMA}`);
  return u.toString();
}

async function rbacSchemaQuery(sql, params = []) {
  const client = new pg.Client({ connectionString: POLICY_DB_BASE });
  await client.connect();
  try {
    return await client.query(sql, params);
  } finally {
    await client.end();
  }
}

async function listPolicies() {
  const res = await fetch(`${FACET}/api/rbac/policies?includeRevoked=1`);
  if (!res.ok) throw new Error(`策略读面失败: ${res.status} ${await res.text()}`);
  return (await res.json()).policies || [];
}

async function decisionStats(service) {
  const r = await rbacSchemaQuery(
    `SELECT mode, verdict, count(*)::int AS n FROM ${RBAC_SCHEMA}.rbac_decisions WHERE channel = $1 GROUP BY mode, verdict ORDER BY mode, verdict`,
    [`business-api:${service}`],
  );
  return r.rows;
}

function tokenFor(service, role) {
  return signIdentity({ kind: "agent", id: `erp-verticals-acceptance-${role}`, teamId: RBAC_TEAM, roleId: role }, { secret: SECRET, ttlSec: 900, audience: service, issuer: "facet" });
}

async function callProxy(service, method, pathname, { role = null, body = null, headers: extraHeaders = null } = {}) {
  const headers = { "x-erp-tenant": ERP_VERTICALS_TENANT, "x-erp-staff": ERP_VERTICALS_STAFF, ...(extraHeaders || {}) };
  if (role) headers["x-rbac-identity"] = tokenFor(service, role);
  let payload;
  if (body !== null) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${proxyBase(service)}${pathname}`, { method, headers, body: payload, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return {
    status: res.status,
    text,
    json,
    verdict: res.headers.get("x-rbac-verdict"),
    mode: res.headers.get("x-rbac-mode"),
    principal: res.headers.get("x-rbac-principal"),
    resource: res.headers.get("x-rbac-resource"),
  };
}

/** 每个服务写请求的载荷：marker 同时写进可落盘字段（农业 name / 餐饮 identifier+name / 酒店房态 qty）。 */
function writeBody(service, marker, qty) {
  if (service === "agriculture") return { name: marker, manager: "erp-verticals", contact: "13800000000" };
  if (service === "restaurant") return { identifier: marker, name: marker };
  return { room_type: ERP_VERTICALS_HOTEL_ROOM_TYPE, day: ERP_VERTICALS_HOTEL_DAY, qty };
}

function jsonlRecords(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
}

// 农业 base / 餐饮会员的落盘事实（隔离目录 jsonl）：判「真实落库」而不只信接口回包。
function diskRecords(service, marker) {
  if (service === "agriculture") {
    return jsonlRecords(AGRI_FILE).filter((ev) => ev.record === "master" && ev.kind === "base" && String(ev?.payload?.name || "") === marker).length;
  }
  if (service === "restaurant") {
    return jsonlRecords(MEMBERSHIP_FILE).filter((ev) => ev.record === "member" && String(ev?.payload?.identifier || "") === marker).length;
  }
  return null; // 酒店房态是上游进程内台账：靠再读 data 值判生效
}

/** 「真实落库」判据：农业/餐饮查隔离 jsonl，酒店再读容量值。 */
async function landed(service, marker, readAfter) {
  if (service === "hotel") {
    const r = await readAfter();
    return { ok: r.status === 200 && Number(r.json?.data) > 0, detail: `read-data=${r.json?.data}` };
  }
  const n = diskRecords(service, marker);
  return { ok: n === 1, detail: `disk=${n}` };
}

function ledgerCli(args) {
  const cli = path.join(FD, "fd-erp-vertical-api/.venv/bin/fd-erp-ledger-mcp");
  return execFileSync(cli, args, {
    cwd: path.join(FD, "fd-erp-vertical-api"),
    env: childEnv({ ERP_LEDGER_DATABASE_URL: LEDGER_DSN, ERP_TENANT_ID: "default" }),
    encoding: "utf8",
    timeout: 120000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function onboardingCheck(args) {
  try {
    const out = execFileSync(process.execPath, ["scripts/rbac-onboarding.mjs", "check", ...args, "--json", "--repos-root", FD], { cwd: ROOT, encoding: "utf8" });
    return JSON.parse(out);
  } catch (e) {
    try { return JSON.parse(String(e.stdout || "")); } catch { return null; }
  }
}

export async function runErpVerticalsAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 端口与本地依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-erp-vertical-api");
  const upstreamCli = path.join(upstreamDir, ".venv/bin/fd-erp-vertical-api");
  const ledgerCliPath = path.join(upstreamDir, ".venv/bin/fd-erp-ledger-mcp");
  if (!fs.existsSync(path.join(upstreamDir, "fd_erp_vertical_api/app.py")) || !fs.existsSync(upstreamCli)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（fd_erp_vertical_api/app.py 或 .venv/bin/fd-erp-vertical-api）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(ledgerCliPath)) {
    console.error(`BLOCKED(needs-environment): 缺少租户运维 CLI ${ledgerCliPath}（fd-erp-ledger-mcp tenant create/drop）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // 策略落 tide 库内独立 schema，避免污染共享策略；结束时 drop。
  await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
  await rbacSchemaQuery(`CREATE SCHEMA ${RBAC_SCHEMA}`);
  // 逻辑库 erp_rbac_pilot 内建独立租户 schema（tenant create 幂等重跑：先 drop 再 create）。
  try { ledgerCli(["tenant", "drop", ERP_VERTICALS_TENANT, "--yes"]); } catch { /* 首次不存在即忽略 */ }
  const created = JSON.parse(ledgerCli(["tenant", "create", ERP_VERTICALS_TENANT]).trim().split("\n").pop());
  if (!created?.ok || created.schema !== `tenant_${ERP_VERTICALS_TENANT}`) throw new Error(`租户开通失败：${JSON.stringify(created)}`);
  console.log(`READY tenant ${ERP_VERTICALS_TENANT} schema=${created.schema} migrate=${Array.isArray(created.migrate) ? created.migrate.length : created.migrate}`);

  // 三份清单的核心角色策略模板（viewer / operator / admin），逐服务对数量与拆分。
  const templatesByService = {};
  let coreTotal = 0;
  for (const service of ERP_VERTICALS) {
    const templates = corePolicyTemplates(service);
    templatesByService[service] = templates;
    const split = {};
    for (const t of templates) split[t.role] = (split[t.role] || 0) + 1;
    const expectedSplit = ERP_VERTICALS_CORE_POLICY_BY_ROLE[service];
    if (templates.length !== ERP_VERTICALS_CORE_POLICY_COUNT_BY_SERVICE[service]) {
      throw new Error(`${service} 核心角色策略模板应为 ${ERP_VERTICALS_CORE_POLICY_COUNT_BY_SERVICE[service]} 条，实际 ${templates.length}`);
    }
    for (const role of ERP_VERTICALS_CORE_ROLES) {
      if (split[role] !== expectedSplit[role]) throw new Error(`${service} 核心角色 ${role} 策略模板应为 ${expectedSplit[role]} 条，实际 ${split[role]}`);
    }
    if (!templates.some((t) => t.id === ERP_VERTICALS_VIEWER_READ_POLICY_IDS[service])) throw new Error(`${service} 缺少 viewer 读策略模板 ${ERP_VERTICALS_VIEWER_READ_POLICY_IDS[service]}`);
    if (!templates.some((t) => t.id === ERP_VERTICALS_OPERATOR_WRITE_POLICY_IDS[service])) throw new Error(`${service} 缺少 operator 写策略模板 ${ERP_VERTICALS_OPERATOR_WRITE_POLICY_IDS[service]}`);
    coreTotal += templates.length;
  }
  if (coreTotal !== ERP_VERTICALS_CORE_POLICY_COUNT) throw new Error(`三服务核心角色策略模板应为 ${ERP_VERTICALS_CORE_POLICY_COUNT} 条，实际 ${coreTotal}`);

  const manifestEnforce = ERP_VERTICALS.every((service) => {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, `rbac/services/${service}.json`), "utf8"));
    return m.mode === "enforce" && m.rollout?.stage === "enforce" && m.identity?.require === true;
  });

  let facet = null;
  let fleet = null;
  try {
    // 1) 真实上游（FastAPI fd_erp_vertical_api.app，ERP_KERNEL_TRANSPORT=inprocess 直连逻辑库 erp_rbac_pilot）
    const upstream = spawnService("upstream", [upstreamCli, "serve", "--host", "127.0.0.1", "--port", String(ERP_VERTICALS_PORTS.upstream)], upstreamDir, {
      ERP_TENANT_ID: ERP_VERTICALS_TENANT,
      ERP_LEDGER_DATABASE_URL: LEDGER_DSN,
      ERP_KERNEL_TRANSPORT: "inprocess",
      ERP_API_DATA_DIR: DATA_DIR,
      ERP_PAGESET_AUTH: JSON.stringify({
        "agriculture.entry": ["agri.read", "agri.write"],
        "restaurant.ops": ["restaurant.read", "restaurant.write"],
        "hotel.ops": ["hotel.read", "hotel.write"],
      }),
    });
    children.push(upstream);
    await waitUp(`${UPSTREAM}/health`, 60000, "ERP 上游");
    console.log(`READY upstream ${UPSTREAM} (fd_erp_vertical_api serve tenant=${ERP_VERTICALS_TENANT})`);

    // 2) 独立 Facet 裁决点（RBAC 策略面落 tide 库内隔离 schema；platform bootstrap 走 facet 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(ERP_VERTICALS_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: PLATFORM_PG,
      FACET_PG_URI: schemaPgUrl(),
      RBAC_IDENTITY_SECRET: SECRET,
      BENCH_KERNEL_DISCOVER: "0",
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET}`);

    // 3) 落库团队授权 + 117 条核心策略（先 shadow 档）并起 shadow fleet 代理
    await upsertTeamGrant();
    for (const service of ERP_VERTICALS) {
      for (const tpl of templatesByService[service]) await upsertPolicy(tpl, "shadow");
    }
    const coreIds = new Set(ERP_VERTICALS.flatMap((s) => templatesByService[s].map((t) => t.id)));
    const shadowLive = (await listPolicies()).filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "shadow");
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[0],
      shadowLive.length === ERP_VERTICALS_CORE_POLICY_COUNT,
      `shadow-core=${shadowLive.length}/${ERP_VERTICALS_CORE_POLICY_COUNT} split=agriculture:46/restaurant:59/hotel:12`,
    );

    const startFleet = (mode) => {
      const args = [
        process.execPath, "scripts/rbac-proxy.mjs", "--fleet",
        "--manifest", "rbac/services/agriculture.json",
        "--manifest", "rbac/services/restaurant.json",
        "--manifest", "rbac/services/hotel.json",
        "--ports", `agriculture=${ERP_VERTICALS_PORTS.proxy.agriculture},restaurant=${ERP_VERTICALS_PORTS.proxy.restaurant},hotel=${ERP_VERTICALS_PORTS.proxy.hotel}`,
        "--facet", FACET,
        "--upstream", `agriculture=${UPSTREAM}`,
        "--upstream", `restaurant=${UPSTREAM}`,
        "--upstream", `hotel=${UPSTREAM}`,
      ];
      if (mode) args.push("--mode", mode);
      return spawnService(`fleet-${mode ?? "manifest"}`, args, ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    };

    fleet = startFleet("shadow");
    children.push(fleet);
    for (const service of ERP_VERTICALS) await waitUp(`${proxyBase(service)}/health`, 15000, `rbac-proxy(${service}, shadow)`);
    console.log(`READY rbac-proxy fleet shadow ${ERP_VERTICALS.map((s) => `${s}=${ERP_VERTICALS_PORTS.proxy[s]}`).join(" ")}`);

    // ── A1 shadow ────────────────────────────────────────────────────────────
    const readTarget = (service, role) => callProxy(service, ERP_VERTICAL_TARGETS[service].read.method, ERP_VERTICAL_TARGETS[service].read.path, { role });
    const writeTarget = (service, role, marker, qty = 1) => callProxy(service, "POST", ERP_VERTICAL_TARGETS[service].write.path, { role, body: writeBody(service, marker, qty) });

    for (let i = 0; i < ERP_VERTICALS.length; i++) {
      const service = ERP_VERTICALS[i];
      const r = await readTarget(service, "viewer");
      record(
        ERP_VERTICALS_ACCEPTANCE_CHECKS[1 + i],
        r.status === 200 && r.verdict === "allow" && r.mode === "shadow" && ERP_VERTICAL_TARGETS[service].count(r.json) === 0,
        `status=${r.status} verdict=${r.verdict} mode=${r.mode} count=${ERP_VERTICAL_TARGETS[service].count(r.json)}`,
      );
    }

    // shadow：viewer 未授权写 → 仍转发上游（200）且 verdict=deny mode=shadow；被影子放行即真实落库。
    const shadowViewerWrites = {};
    for (const service of ERP_VERTICALS) {
      const marker = `SHDW-V-${service}`;
      const r = await writeTarget(service, "viewer", marker, 3);
      shadowViewerWrites[service] = { marker, r };
    }
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[4],
      ERP_VERTICALS.every((s) => {
        const r = shadowViewerWrites[s].r;
        return r.status === 200 && isDenyVerdict(r.verdict) && r.mode === "shadow" && r.json?.ok === true;
      }),
      ERP_VERTICALS.map((s) => `${s}:${shadowViewerWrites[s].r.status}/${shadowViewerWrites[s].r.verdict}/${shadowViewerWrites[s].r.mode}`).join(" "),
    );

    const shadowViewerLanded = {};
    for (const service of ERP_VERTICALS) {
      shadowViewerLanded[service] = await landed(service, shadowViewerWrites[service].marker, () => readTarget(service, "viewer"));
    }
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[5],
      ERP_VERTICALS.every((s) => shadowViewerLanded[s].ok),
      ERP_VERTICALS.map((s) => `${s}:${shadowViewerLanded[s].detail}`).join(" "),
    );

    // shadow：operator 写 → 200 allow 且落库。
    const shadowOperatorWrites = {};
    for (const service of ERP_VERTICALS) {
      const marker = `SHDW-OP-${service}`;
      shadowOperatorWrites[service] = { marker, r: await writeTarget(service, "operator", marker, 5) };
    }
    const shadowOperatorLanded = {};
    for (const service of ERP_VERTICALS) {
      shadowOperatorLanded[service] = await landed(service, shadowOperatorWrites[service].marker, () => readTarget(service, "viewer"));
    }
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[6],
      ERP_VERTICALS.every((s) => {
        const r = shadowOperatorWrites[s].r;
        return r.status === 200 && r.verdict === "allow" && r.mode === "shadow" && shadowOperatorLanded[s].ok;
      }),
      ERP_VERTICALS.map((s) => {
        const r = shadowOperatorWrites[s].r;
        return `${s}:${r.status}/${r.verdict}/${shadowOperatorLanded[s].detail}`;
      }).join(" "),
    );

    // shadow：三个服务各自有独立审计通道（business-api:<service>），allow 与 deny 均落记录。
    const shadowChannelStats = {};
    for (const service of ERP_VERTICALS) shadowChannelStats[service] = await decisionStats(service);
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[7],
      ERP_VERTICALS.every((s) => {
        const stats = shadowChannelStats[s];
        const hasAllow = stats.some((x) => x.verdict === "allow");
        const hasDeny = stats.some((x) => isDenyVerdict(x.verdict));
        return hasAllow && hasDeny;
      }),
      ERP_VERTICALS.map((s) => `${s}[${shadowChannelStats[s].map((x) => `${x.mode}/${x.verdict}=${x.n}`).join(",")}]`).join(" "),
    );

    // ── 切 enforce ───────────────────────────────────────────────────────────
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[8],
      manifestEnforce,
      ERP_VERTICALS.map((s) => {
        const m = JSON.parse(fs.readFileSync(path.join(ROOT, `rbac/services/${s}.json`), "utf8"));
        return `${s}:mode=${m.mode},stage=${m.rollout?.stage},require=${m.identity?.require}`;
      }).join(" "),
    );

    await stopService(fleet);
    fleet = null;
    for (const service of ERP_VERTICALS) {
      for (const tpl of templatesByService[service]) await upsertPolicy(tpl, "enforce");
    }
    const live = await listPolicies();
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(ERP_VERTICALS_ACCEPTANCE_CHECKS[9], activeCore.length === ERP_VERTICALS_CORE_POLICY_COUNT, `active-core=${activeCore.length}/${ERP_VERTICALS_CORE_POLICY_COUNT}`);

    fleet = startFleet(null);
    children.push(fleet);
    for (const service of ERP_VERTICALS) await waitUp(`${proxyBase(service)}/health`, 15000, `rbac-proxy(${service}, enforce)`);
    console.log(`READY rbac-proxy fleet enforce ${ERP_VERTICALS.map((s) => `${s}=${ERP_VERTICALS_PORTS.proxy[s]}`).join(" ")}`);

    // ── A2 enforce ───────────────────────────────────────────────────────────
    const enforceReads = {};
    for (const service of ERP_VERTICALS) enforceReads[service] = await readTarget(service, "viewer");
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[10],
      ERP_VERTICALS.every((s) => {
        const r = enforceReads[s];
        return r.status === 200 && r.verdict === "allow" && r.mode === "enforce";
      }),
      ERP_VERTICALS.map((s) => `${s}:${enforceReads[s].status}/${enforceReads[s].verdict}/${enforceReads[s].mode}/count=${ERP_VERTICAL_TARGETS[s].count(enforceReads[s].json)}`).join(" "),
    );
    const baseline = Object.fromEntries(ERP_VERTICALS.map((s) => [s, ERP_VERTICAL_TARGETS[s].count(enforceReads[s].json)]));
    // shadow 落库计数：农业 2（viewer+operator 各一条 base）、餐饮 2（两条会员）、酒店 5（operator 写覆盖为 5）
    const expectedBaseline = { agriculture: 2, restaurant: 2, hotel: 5 };
    const baselineOk = ERP_VERTICALS.every((s) => baseline[s] === expectedBaseline[s]);

    const enforceViewerWrites = {};
    for (const service of ERP_VERTICALS) {
      enforceViewerWrites[service] = await writeTarget(service, "viewer", `ENF-BLK-${service}`, 7);
    }
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[11],
      ERP_VERTICALS.every((s) => {
        const r = enforceViewerWrites[s];
        return r.status === 403 && /"code":"RBAC_DENIED"/.test(r.text) && /"mode":"enforce"/.test(r.text);
      }),
      ERP_VERTICALS.map((s) => `${s}:${enforceViewerWrites[s].status}/${(/"code":"([^"]+)"/.exec(enforceViewerWrites[s].text) || [])[1] || "-"}`).join(" "),
    );

    const afterDeny = {};
    for (const service of ERP_VERTICALS) afterDeny[service] = await readTarget(service, "viewer");
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[12],
      baselineOk && ERP_VERTICALS.every((s) => {
        const r = afterDeny[s];
        return (
          r.status === 200 &&
          r.verdict === "allow" &&
          ERP_VERTICAL_TARGETS[s].count(r.json) === baseline[s] &&
          diskBlocked(s)
        );
      }),
      ERP_VERTICALS.map((s) => `${s}:count=${ERP_VERTICAL_TARGETS[s].count(afterDeny[s].json)}/baseline=${baseline[s]}/disk-blocked=${diskBlocked(s)}`).join(" "),
    );

    const enforceOperatorWrites = {};
    for (const service of ERP_VERTICALS) {
      enforceOperatorWrites[service] = await writeTarget(service, "operator", `ENF-OK-${service}`, 7);
    }
    const afterOperator = {};
    for (const service of ERP_VERTICALS) afterOperator[service] = await readTarget(service, "viewer");
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[13],
      ERP_VERTICALS.every((s) => {
        const w = enforceOperatorWrites[s];
        const r = afterOperator[s];
        const expectCount = s === "hotel" ? 7 : baseline[s] + 1;
        const diskOk = s === "hotel" ? ERP_VERTICAL_TARGETS[s].count(r.json) === 7 : diskRecords(s, `ENF-OK-${s}`) === 1;
        return w.status === 200 && w.verdict === "allow" && w.mode === "enforce" && r.status === 200 && ERP_VERTICAL_TARGETS[s].count(r.json) === expectCount && diskOk;
      }),
      ERP_VERTICALS.map((s) => `${s}:write=${enforceOperatorWrites[s].status}/${enforceOperatorWrites[s].verdict}/read=${ERP_VERTICAL_TARGETS[s].count(afterOperator[s].json)}`).join(" "),
    );

    // 逐服务撤销 viewer 读策略 → 下一请求 403 RBAC_DENIED；恢复同 ID → 下一请求 200 allow。
    for (let i = 0; i < ERP_VERTICALS.length; i++) {
      const service = ERP_VERTICALS[i];
      const policyId = ERP_VERTICALS_VIEWER_READ_POLICY_IDS[service];
      const revoke = await fetch(`${FACET}/api/rbac/policies/${encodeURIComponent(policyId)}`, { method: "DELETE" });
      const afterRevoke = await readTarget(service, "viewer");
      const viewerTpl = templatesByService[service].find((t) => t.id === policyId);
      await upsertPolicy(viewerTpl, "enforce");
      const afterRestore = await readTarget(service, "viewer");
      record(
        ERP_VERTICALS_ACCEPTANCE_CHECKS[14 + i],
        revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text) && afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce",
        `revoke=${revoke.status} after-revoke=${afterRevoke.status} after-restore=${afterRestore.status}/${afterRestore.verdict}/${afterRestore.mode}`,
      );
    }

    const noAuth = {};
    for (const service of ERP_VERTICALS) noAuth[service] = await readTarget(service, null);
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[17],
      ERP_VERTICALS.every((s) => noAuth[s].status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)|RBAC_PRINCIPAL_REQUIRED/.test(noAuth[s].text)),
      ERP_VERTICALS.map((s) => `${s}:${noAuth[s].status}`).join(" "),
    );

    // ── A3 onboarding 盘点 ──────────────────────────────────────────────────
    for (let i = 0; i < ERP_VERTICALS.length; i++) {
      const service = ERP_VERTICALS[i];
      const chk = onboardingCheck(["--service", service]);
      const row = chk?.rows?.[0] || {};
      const scan = row.scan || {};
      const expected = ERP_VERTICALS_ACTIONS[service];
      const ok = chk?.ok === true && chk.totalActions === expected && (chk.errors || []).length === 0 && (chk.warnings || []).length === 0 && scan.routes === expected && scan.covered === expected;
      record(
        ERP_VERTICALS_ACCEPTANCE_CHECKS[18 + i],
        ok,
        `actions=${chk?.totalActions ?? "-"} errors=${chk?.errors?.length ?? "-"} warnings=${chk?.warnings?.length ?? "-"} scan=${scan.covered ?? "-"}/${scan.routes ?? "-"}`,
      );
    }

    const full = onboardingCheck([]);
    const enforceServices = new Set((full?.rows || []).filter((r) => r.mode === "enforce").map((r) => r.service));
    const fullOk = full?.ok === true && (full.errors || []).length === 0 && full.services >= ERP_VERTICALS_ONBOARDING_MIN_SERVICES && full.totalActions >= ERP_VERTICALS_ONBOARDING_MIN_ACTIONS && ["erp", "agriculture", "restaurant", "hotel"].every((s) => enforceServices.has(s));
    record(
      ERP_VERTICALS_ACCEPTANCE_CHECKS[21],
      fullOk,
      `services=${full?.services ?? "-"} actions=${full?.totalActions ?? "-"} errors=${full?.errors?.length ?? "-"} warnings=${full?.warnings?.length ?? "-"} enforce-has-4=${["erp", "agriculture", "restaurant", "hotel"].every((s) => enforceServices.has(s))}`,
    );
  } finally {
    for (const child of children.reverse()) await stopService(child);
    try {
      await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
    } catch (e) { console.warn(`隔离 schema 清理告警：${e.message}`); }
    try { ledgerCli(["tenant", "drop", ERP_VERTICALS_TENANT, "--yes"]); } catch (e) { console.warn(`租户 schema 清理告警：${e.message}`); }
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`ERP_VERTICALS_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

/** 被拒写是否真的没落到业务数据上（农业/餐饮查磁盘，酒店看再读值不变）。 */
function diskBlocked(service) {
  if (service === "hotel") return true; // 由「再读业务数据不变」断言（count 仍 baseline）
  return diskRecords(service, `ENF-BLK-${service}`) === 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runErpVerticalsAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`ERP_VERTICALS_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}