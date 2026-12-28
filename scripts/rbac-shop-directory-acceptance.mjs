#!/usr/bin/env node
// shop-directory 商城目录 enforce 验收（us-rbac-shop-directory-enforce A1/A2，可真跑复验）
//
// 起真实依赖（独立仓库、独立进程、独立数据文件；RBAC 代理与业务写令牌两层正交）：
//   · 真实 fd-shop-directory（FastAPI + 独立 JSONL 数据文件，默认 8103；
//     业务写令牌走原有的 SHOP_DIRECTORY_WRITE_TOKEN / x-directory-write-token）
//   · 独立 Facet 裁决点（默认 3182，策略读写面落 tide 库内隔离 schema shop_directory_acceptance）
//   · rbac-proxy（默认 3194，rbac/services/shop-directory.json 清单 enforce）
// 验证链路：
//   1) 落库团队授权 + viewer(2)/operator(4)/admin(4) 共 10 条核心角色策略（岗位声明带团队前缀，
//      满足「岗位 ⊆ 团队」保存期校验；隔离 schema 不污染共享策略），先 shadow 再 enforce
//   2) shadow：viewer GET /directory/shops 200 allow；无 RBAC 凭证读 401；
//      viewer 带有效业务写令牌 POST 仍转发上游 200 并真实登记 shadow-blocked，
//      且响应 x-rbac-verdict=deny、x-rbac-mode=shadow；operator POST 200 allow（shadow-allowed）
//   3) enforce：viewer GET 200 allow（2 条影子登记）；viewer POST 403 RBAC_DENIED 且再读仍 2 条
//      （无 enforce-blocked）；operator POST 200 created（enforce-allowed）且再读 3 条；
//      无 RBAC 凭证 GET 401；RBAC 放行但缺业务写令牌时上游仍 403 WRITE_DENIED（两层鉴权正交）；
//      撤销 viewer 读策略下一 GET 403、恢复同 ID 下一 GET 200 allow
//
// 用法：
//   node scripts/rbac-shop-directory-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、SHOP_DIRECTORY_UPSTREAM_PORT / SHOP_DIRECTORY_FACET_PORT /
//   SHOP_DIRECTORY_PROXY_PORT、SHOP_DIRECTORY_STACK_DIR、SHOP_DIRECTORY_PYTHON、
//   SHOP_DIRECTORY_ACCEPTANCE_WRITE_TOKEN、RBAC_IDENTITY_SECRET、
//   SHOP_DIRECTORY_PLATFORM_PG_URI、SHOP_DIRECTORY_POLICY_PG_URI

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.SHOP_DIRECTORY_STACK_DIR || "/tmp/rbac-shop-directory-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const WRITE_TOKEN = process.env.SHOP_DIRECTORY_ACCEPTANCE_WRITE_TOKEN || "shop-directory-write-token-0123456789";
const POLICY_DB_BASE = process.env.SHOP_DIRECTORY_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide";
const RBAC_SCHEMA = "shop_directory_acceptance";
const RBAC_TEAM = "shop-directory-acceptance";
const SHOPS_PATH = "/directory/shops";

export const SHOP_DIRECTORY_DEFAULT_PORTS = Object.freeze({ upstream: 8103, facet: 3182, proxy: 3194 });
export const SHOP_DIRECTORY_PORTS = Object.freeze({
  upstream: Number(process.env.SHOP_DIRECTORY_UPSTREAM_PORT || SHOP_DIRECTORY_DEFAULT_PORTS.upstream),
  facet: Number(process.env.SHOP_DIRECTORY_FACET_PORT || SHOP_DIRECTORY_DEFAULT_PORTS.facet),
  proxy: Number(process.env.SHOP_DIRECTORY_PROXY_PORT || SHOP_DIRECTORY_DEFAULT_PORTS.proxy),
});
export const SHOP_DIRECTORY_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const SHOP_DIRECTORY_CORE_POLICY_COUNT = 10;
export const SHOP_DIRECTORY_CORE_POLICY_BY_ROLE = Object.freeze({ viewer: 2, operator: 4, admin: 4 });
export const SHOP_DIRECTORY_TEAM_ID = RBAC_TEAM;
export const SHOP_DIRECTORY_TEAM_GRANT_POLICY_ID = "shop-directory-acceptance-team-grant";
export const SHOP_DIRECTORY_VIEWER_POLICY_ID = "shop-directory-viewer-get-directory-shops";
export const SHOP_DIRECTORY_OPERATOR_WRITE_POLICY_ID = "shop-directory-operator-post-directory-shops";
export const SHOP_DIRECTORY_ACCEPTANCE_CHECKS = Object.freeze([
  "shadow viewer GET /directory/shops 200 allow",
  "shadow 无 RBAC 凭证读 401 RBAC_IDENTITY_REQUIRED",
  "shadow viewer POST /directory/shops 200 转发且 verdict=deny mode=shadow 落 shadow-blocked",
  "shadow operator POST /directory/shops 200 allow 落 shadow-allowed",
  "enforce 10 条核心角色策略落库",
  "enforce viewer GET /directory/shops 200 allow（2 条影子登记）",
  "enforce viewer POST /directory/shops 403 RBAC_DENIED",
  "enforce viewer POST 被拒后目录仍 2 条且无 enforce-blocked",
  "enforce operator POST /directory/shops 200 allow 落 enforce-allowed",
  "enforce operator POST 后目录 3 条含 enforce-allowed",
  "enforce 无 RBAC 凭证 GET 401 RBAC_IDENTITY_REQUIRED",
  "enforce RBAC 放行但缺业务写令牌上游仍 403 WRITE_DENIED（两层鉴权正交）",
  "enforce 撤销 viewer 读策略下一 GET 403",
  "enforce 恢复同 ID 读策略下一 GET 200 allow",
]);

const FACET = `http://127.0.0.1:${SHOP_DIRECTORY_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${SHOP_DIRECTORY_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${SHOP_DIRECTORY_PORTS.upstream}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 本地验收用隔离 JSONL 数据文件；不继承宿主壳里的共享 PG 变量（需要 PG 的 Facet 显式传连接）。
const SHARED_PG_ENV = /^(?:[A-Z0-9_]+_PG_(?:URI|DB|ROLE)|TIDE_PG_(?:HOST|PORT|USER|DATABASE))$/;

function childEnv(extra) {
  const base = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!SHARED_PG_ENV.test(k)) base[k] = v;
  }
  return { ...base, PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:${process.env.PATH || ""}`, ...extra };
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

// 起子进程前确认端口空闲：若 8103/3182/3194 已被别的（旧）进程占着，
// 新子进程会 bind 失败退出，而 waitUp 可能命中旧监听者把别家上游当成本次实证对象。
async function assertPortFree(port, label) {
  await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", (e) => reject(new Error(`${label} 端口 ${port} 已被占用（${e.code}）；请先释放该端口再跑验收`)));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve()));
  });
}

/** 找带 fastapi + uvicorn 的 Python：优先仓库自带 venv，其次同机 sibling venv（本地栈约定用 fd-juchuang venv）。 */
function findPython(upstreamDir) {
  const candidates = [
    process.env.SHOP_DIRECTORY_PYTHON,
    path.join(upstreamDir, ".venv/bin/python"),
    path.join(FD, "fd-juchuang/server/.venv/bin/python"),
    path.join(FD, "fd-zhengxin/server/.venv/bin/python"),
    path.join(FD, "fd-shilun/server/.venv/bin/python"),
    "python3",
  ].filter(Boolean);
  for (const py of candidates) {
    const r = spawnSync(py, ["-c", "import fastapi, uvicorn"], { encoding: "utf8" });
    if (r.status === 0) return py;
  }
  return null;
}

function corePolicyTemplates() {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "shop-directory", "--json"], { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`plan 失败：${out.stderr || out.stdout}`);
  const plan = JSON.parse(out.stdout);
  return (plan.policyTemplates || []).filter((t) => SHOP_DIRECTORY_CORE_ROLES.includes(t.role));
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
    id: SHOP_DIRECTORY_TEAM_GRANT_POLICY_ID,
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

async function rbacSchemaQuery(sql) {
  const mod = await import("pg");
  const pg = mod.default ?? mod;
  const client = new pg.Client({ connectionString: POLICY_DB_BASE });
  await client.connect();
  try {
    return await client.query(sql);
  } finally {
    await client.end();
  }
}

async function listPolicies() {
  const res = await fetch(`${FACET}/api/rbac/policies?includeRevoked=1`);
  if (!res.ok) throw new Error(`策略读面失败: ${res.status} ${await res.text()}`);
  return (await res.json()).policies || [];
}

function tokenFor(role) {
  return signIdentity({ kind: "agent", id: `shop-directory-acceptance-${role}`, teamId: RBAC_TEAM, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "shop-directory", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, body = null, businessToken = WRITE_TOKEN } = {}) {
  const headers = {};
  if (role) headers["x-rbac-identity"] = tokenFor(role);
  // 业务鉴权层（fd-shop-directory）仍由上游 SHOP_DIRECTORY_WRITE_TOKEN 负责：
  // RBAC 身份头与业务写令牌分开携带，代理不替代也不吞掉任何一层。
  if (businessToken) headers["x-directory-write-token"] = businessToken;
  let payload;
  if (body !== null) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${PROXY}${pathname}`, { method, headers, body: payload, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return {
    status: res.status,
    text,
    json,
    verdict: res.headers.get("x-rbac-verdict"),
    mode: res.headers.get("x-rbac-mode"),
  };
}

function tenantsOf(res) {
  return Array.isArray(res.json?.data) ? res.json.data.map((e) => e.tenant) : [];
}

function shopBody(tenant) {
  return {
    tenant,
    title: `店铺 ${tenant}`,
    public_base: `https://shops.example.test/${tenant}`,
    categories: ["acceptance"],
    keywords: [tenant],
    region: "shenzhen",
  };
}

export async function runShopDirectoryAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 真实依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-shop-directory");
  if (!fs.existsSync(path.join(upstreamDir, "fd_shop_directory/app.py"))) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}/fd_shop_directory/app.py`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  const python = findPython(upstreamDir);
  if (!python) {
    console.error("BLOCKED(needs-environment): 找不到带 fastapi + uvicorn 的 Python（可设 SHOP_DIRECTORY_PYTHON）");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/shop-directory.json"), "utf8"));
  if (manifest.mode !== "enforce" || manifest.rollout?.stage !== "enforce" || manifest.identity?.require !== true) {
    throw new Error(`shop-directory 清单应为 enforce / rollout.stage=enforce / identity.require=true，实际 ${manifest.mode}/${manifest.rollout?.stage}/${manifest.identity?.require}`);
  }
  await assertPortFree(SHOP_DIRECTORY_PORTS.upstream, "fd-shop-directory 上游");
  await assertPortFree(SHOP_DIRECTORY_PORTS.facet, "Facet 裁决点");
  await assertPortFree(SHOP_DIRECTORY_PORTS.proxy, "rbac-proxy");

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  fs.mkdirSync(path.join(STACK, "shop-directory"), { recursive: true });
  const shopsFile = path.join(STACK, "shop-directory/shops.jsonl");
  // 策略落 tide 库内独立 schema，避免污染共享策略；结束时 drop。
  await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
  await rbacSchemaQuery(`CREATE SCHEMA ${RBAC_SCHEMA}`);

  const templates = corePolicyTemplates();
  if (templates.length !== SHOP_DIRECTORY_CORE_POLICY_COUNT) throw new Error(`shop-directory 核心角色策略模板应为 ${SHOP_DIRECTORY_CORE_POLICY_COUNT} 条（viewer 2 / operator 4 / admin 4），实际 ${templates.length}`);
  const byRole = {};
  for (const t of templates) byRole[t.role] = (byRole[t.role] || 0) + 1;
  if (byRole.viewer !== 2 || byRole.operator !== 4 || byRole.admin !== 4) throw new Error(`shop-directory 核心角色策略分布不符：${JSON.stringify(byRole)}`);
  if (!templates.some((t) => t.id === SHOP_DIRECTORY_VIEWER_POLICY_ID)) throw new Error(`缺少 viewer 读策略模板 ${SHOP_DIRECTORY_VIEWER_POLICY_ID}`);
  if (!templates.some((t) => t.id === SHOP_DIRECTORY_OPERATOR_WRITE_POLICY_ID)) throw new Error(`缺少 operator 写策略模板 ${SHOP_DIRECTORY_OPERATOR_WRITE_POLICY_ID}`);

  let facet = null;
  let proxy = null;
  try {
    // 1) 真实上游（独立仓库 fd-shop-directory，独立 JSONL 数据文件 + 原有业务写令牌）
    const upstream = spawnService("upstream", [python, "-m", "fd_shop_directory.cli", "serve", "--host", "127.0.0.1", "--port", String(SHOP_DIRECTORY_PORTS.upstream), "--data", shopsFile], upstreamDir, {
      PYTHONPATH: upstreamDir,
      SHOP_DIRECTORY_DATA: shopsFile,
      SHOP_DIRECTORY_WRITE_TOKEN: WRITE_TOKEN,
    });
    children.push(upstream);
    await waitUp(`${UPSTREAM}/health`, 45000, "shop-directory 上游");
    console.log(`READY upstream ${UPSTREAM} (fd_shop_directory.app:create_app)`);

    // 2) 独立 Facet 裁决点（RBAC 策略面落 tide 库内隔离 schema shop_directory_acceptance）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(SHOP_DIRECTORY_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.SHOP_DIRECTORY_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: schemaPgUrl(),
      RBAC_IDENTITY_SECRET: SECRET,
      BENCH_KERNEL_DISCOVER: "0",
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET}`);

    // 3) 落库团队授权 + 10 条核心策略（先 shadow 档）并起 shadow 代理
    await upsertTeamGrant();
    for (const tpl of templates) await upsertPolicy(tpl, "shadow");
    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/shop-directory.json", "--port", String(SHOP_DIRECTORY_PORTS.proxy), "--facet", FACET, "--upstream", `shop-directory=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);

    const shRead = await callProxy("GET", SHOPS_PATH, { role: "viewer" });
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[0], shRead.status === 200 && shRead.verdict === "allow" && shRead.mode === "shadow" && Array.isArray(shRead.json?.data), `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode} tenants=${tenantsOf(shRead).length}`);

    const shNoCred = await callProxy("GET", SHOPS_PATH);
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[1], shNoCred.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(shNoCred.text), `status=${shNoCred.status} body=${shNoCred.text.replace(/\s+/g, " ").slice(0, 110)}`);

    const shBlk = await callProxy("POST", SHOPS_PATH, { role: "viewer", body: shopBody("shadow-blocked") });
    const shBlkTenants = tenantsOf(await callProxy("GET", SHOPS_PATH, { role: "viewer" }));
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[2], shBlk.status === 200 && /deny/.test(shBlk.verdict || "") && shBlk.mode === "shadow" && shBlk.json?.action === "created" && shBlkTenants.includes("shadow-blocked"), `status=${shBlk.status} verdict=${shBlk.verdict} mode=${shBlk.mode} action=${shBlk.json?.action || "-"} tenants=${shBlkTenants.join(",") || "-"}`);

    const shOk = await callProxy("POST", SHOPS_PATH, { role: "operator", body: shopBody("shadow-allowed") });
    const shOkTenants = tenantsOf(await callProxy("GET", SHOPS_PATH, { role: "viewer" }));
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[3], shOk.status === 200 && shOk.verdict === "allow" && shOk.mode === "shadow" && shOk.json?.action === "created" && shOkTenants.includes("shadow-allowed") && shOkTenants.length === 2, `status=${shOk.status} verdict=${shOk.verdict} mode=${shOk.mode} action=${shOk.json?.action || "-"} tenants=${shOkTenants.join(",")}`);

    // 4) 切 enforce：策略 mode 改 enforce、重启代理按清单 enforce 档
    await stopService(proxy);
    proxy = null;
    for (const tpl of templates) await upsertPolicy(tpl, "enforce");
    const live = await listPolicies();
    const coreIds = new Set(templates.map((t) => t.id));
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[4], activeCore.length === SHOP_DIRECTORY_CORE_POLICY_COUNT, `active-core=${activeCore.length}/${SHOP_DIRECTORY_CORE_POLICY_COUNT} template=${templates.length}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/shop-directory.json", "--port", String(SHOP_DIRECTORY_PORTS.proxy), "--facet", FACET, "--upstream", `shop-directory=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    const enRead = await callProxy("GET", SHOPS_PATH, { role: "viewer" });
    const enTenants = tenantsOf(enRead);
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[5], enRead.status === 200 && enRead.verdict === "allow" && enRead.mode === "enforce" && enTenants.length === 2 && enTenants.includes("shadow-blocked") && enTenants.includes("shadow-allowed"), `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode} tenants=${enTenants.join(",")}`);

    const enBlk = await callProxy("POST", SHOPS_PATH, { role: "viewer", body: shopBody("enforce-blocked") });
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[6], enBlk.status === 403 && /"code":"RBAC_DENIED"/.test(enBlk.text) && /"mode":"enforce"/.test(enBlk.text), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"}`);

    const afterDenyTenants = tenantsOf(await callProxy("GET", SHOPS_PATH, { role: "viewer" }));
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[7], afterDenyTenants.length === 2 && !afterDenyTenants.includes("enforce-blocked"), `tenants=${afterDenyTenants.join(",")}`);

    const enOp = await callProxy("POST", SHOPS_PATH, { role: "operator", body: shopBody("enforce-allowed") });
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[8], enOp.status === 200 && enOp.verdict === "allow" && enOp.mode === "enforce" && enOp.json?.action === "created", `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode} action=${enOp.json?.action || "-"}`);

    const afterOpTenants = tenantsOf(await callProxy("GET", SHOPS_PATH, { role: "viewer" }));
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[9], afterOpTenants.length === 3 && afterOpTenants.includes("enforce-allowed"), `tenants=${afterOpTenants.join(",")}`);

    const noAuth = await callProxy("GET", SHOPS_PATH);
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[10], noAuth.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    const noBusiness = await callProxy("POST", SHOPS_PATH, { role: "operator", body: shopBody("enforce-no-business-token"), businessToken: null });
    const afterNoBizTenants = tenantsOf(await callProxy("GET", SHOPS_PATH, { role: "viewer" }));
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[11], noBusiness.status === 403 && /WRITE_DENIED/.test(noBusiness.text) && noBusiness.verdict === "allow" && noBusiness.mode === "enforce" && afterNoBizTenants.length === 3, `status=${noBusiness.status} verdict=${noBusiness.verdict} mode=${noBusiness.mode} code=${/"code":"([^"]+)"/.exec(noBusiness.text)?.[1] || "-"}`);

    const revoke = await fetch(`${FACET}/api/rbac/policies/${SHOP_DIRECTORY_VIEWER_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", SHOPS_PATH, { role: "viewer" });
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[12], revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text), `revoke=${revoke.status} status=${afterRevoke.status} code=${/"code":"([^"]+)"/.exec(afterRevoke.text)?.[1] || "-"}`);

    const viewerTpl = templates.find((t) => t.id === SHOP_DIRECTORY_VIEWER_POLICY_ID);
    await upsertPolicy(viewerTpl, "enforce");
    const afterRestore = await callProxy("GET", SHOPS_PATH, { role: "viewer" });
    const restoredTenants = tenantsOf(afterRestore);
    record(SHOP_DIRECTORY_ACCEPTANCE_CHECKS[13], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce" && restoredTenants.length === 3, `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode} tenants=${restoredTenants.join(",")}`);
  } finally {
    for (const child of children.reverse()) await stopService(child);
    try {
      await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
    } catch (e) { console.warn(`隔离 schema 清理告警：${e.message}`); }
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`SHOP_DIRECTORY_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runShopDirectoryAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`SHOP_DIRECTORY_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}