#!/usr/bin/env node
// paper-trading 账户接口 enforce 验收（us-rbac-paper-trading-enforce A1，可真跑复验）
//
// 起真实依赖：
//   · 真实 fd-paper-trading（FastAPI + SQLite alembic 迁移 + 业务 JWT，默认 8144）
//   · 独立 Facet 裁决点（默认 3178，策略读写面落 tide 库内隔离 schema paper_trading_acceptance）
//   · rbac-proxy（默认 3213，rbac/services/paper-trading.json 清单 enforce）
// 验证链路：
//   1) 落库团队授权 + viewer(21)/operator(38)/admin(43) 共 102 条核心角色策略
//      （岗位声明带团队前缀，满足「岗位 ⊆ 团队」保存期校验；隔离 schema 不污染共享策略），先 shadow 再 enforce
//   2) alembic upgrade head 建 SQLite 库；直连上游注册/登录 pilot 用户取 JWT
//   3) shadow：viewer GET /api/v1/accounts 200 allow；viewer POST /api/v1/accounts 201 建 shadow-blk
//      且 verdict=deny；operator POST 201 建 shadow-ok allow（列表 2 条）
//   4) enforce：viewer GET 200 allow；viewer POST 403 RBAC_DENIED 且列表无 enf-blk；
//      operator POST 201 allow 建 enf-ok 且列表 3 条；无 RBAC 凭证 401；
//      仅带 RBAC 凭证缺业务 JWT 放行到上游仍被 JWT 依赖鉴权 401（RBAC 与业务 JWT 正交）；
//      撤销 paper-trading-viewer-get-api-v1-accounts 即拒 403、恢复同 ID 后 200
//
// 用法：
//   node scripts/rbac-paper-trading-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、PAPER_TRADING_UPSTREAM_PORT / PAPER_TRADING_FACET_PORT /
//   PAPER_TRADING_PROXY_PORT、PAPER_TRADING_STACK_DIR、RBAC_IDENTITY_SECRET、
//   PAPER_TRADING_PLATFORM_PG_URI、PAPER_TRADING_POLICY_PG_URI、PAPER_TRADING_JWT_SECRET

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.PAPER_TRADING_STACK_DIR || "/tmp/rbac-paper-trading-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const JWT_SECRET = process.env.PAPER_TRADING_JWT_SECRET || "paper-trading-acceptance-jwt-secret";
const PILOT_EMAIL = "pilot@example.com";
const PILOT_PASSWORD = "pilot-pass-123";
const POLICY_DB_BASE = process.env.PAPER_TRADING_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide";
const RBAC_SCHEMA = "paper_trading_acceptance";
const RBAC_TEAM = "paper-trading-acceptance";

export const PAPER_TRADING_DEFAULT_PORTS = Object.freeze({ upstream: 8144, facet: 3178, proxy: 3213 });
export const PAPER_TRADING_PORTS = Object.freeze({
  upstream: Number(process.env.PAPER_TRADING_UPSTREAM_PORT || PAPER_TRADING_DEFAULT_PORTS.upstream),
  facet: Number(process.env.PAPER_TRADING_FACET_PORT || PAPER_TRADING_DEFAULT_PORTS.facet),
  proxy: Number(process.env.PAPER_TRADING_PROXY_PORT || PAPER_TRADING_DEFAULT_PORTS.proxy),
});
export const PAPER_TRADING_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const PAPER_TRADING_CORE_POLICY_COUNT = 102;
export const PAPER_TRADING_TEAM_ID = RBAC_TEAM;
export const PAPER_TRADING_TEAM_GRANT_POLICY_ID = "paper-trading-acceptance-team-grant";
export const PAPER_TRADING_VIEWER_POLICY_ID = "paper-trading-viewer-get-api-v1-accounts";
export const PAPER_TRADING_OPERATOR_WRITE_POLICY_ID = "paper-trading-operator-post-api-v1-accounts";
export const PAPER_TRADING_ACCEPTANCE_CHECKS = Object.freeze([
  "上游 SQLite alembic 迁移 + pilot 注册登录 JWT 直连 GET /api/v1/accounts 200",
  "shadow viewer GET /api/v1/accounts 200 allow",
  "shadow viewer POST /api/v1/accounts 201 建 shadow-blk verdict=deny",
  "shadow operator POST /api/v1/accounts 201 allow 建 shadow-ok",
  "shadow 列表 2 条含 shadow-blk 与 shadow-ok",
  "enforce 102 条核心角色策略落库",
  "enforce viewer GET /api/v1/accounts 200 allow",
  "enforce viewer POST /api/v1/accounts 403 RBAC_DENIED",
  "enforce viewer POST 被拒后列表无 enf-blk",
  "enforce operator POST /api/v1/accounts 201 allow 建 enf-ok",
  "enforce operator POST 后列表 3 条含 enf-ok",
  "enforce 无 RBAC 凭证 GET /api/v1/accounts 401",
  "enforce 仅带 RBAC 凭证缺业务 JWT 放行到上游仍 401（JWT 鉴权正交）",
  "enforce 撤销 viewer 读策略即拒 403",
  "enforce 恢复 viewer 读策略即放行 200",
]);

const FACET = `http://127.0.0.1:${PAPER_TRADING_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${PAPER_TRADING_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${PAPER_TRADING_PORTS.upstream}`;
const ACCOUNTS_PATH = "/api/v1/accounts";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pilotToken = null;

// 本地验收用隔离 SQLite + 隔离 schema；不继承宿主壳里的共享 PG 变量（需要 PG 的 Facet 显式传连接）。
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

// 起子进程前确认端口空闲：若 8144/3178/3213 已被别的（旧）进程占着，
// 新子进程会 bind 失败退出，而 waitUp 可能命中旧监听者把别家上游当成本次实证对象。
async function assertPortFree(port, label) {
  await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", (e) => reject(new Error(`${label} 端口 ${port} 已被占用（${e.code}）；请先释放该端口再跑验收`)));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve()));
  });
}

function corePolicyTemplates() {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "paper-trading", "--json"], { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`plan 失败：${out.stderr || out.stdout}`);
  const plan = JSON.parse(out.stdout);
  return (plan.policyTemplates || []).filter((t) => PAPER_TRADING_CORE_ROLES.includes(t.role));
}

function schemaPgUrl() {
  const u = new URL(POLICY_DB_BASE);
  u.searchParams.set("options", `-c search_path=${RBAC_SCHEMA}`);
  return u.toString();
}

async function policySchemaQuery(sql) {
  const client = new pg.Client({ connectionString: POLICY_DB_BASE });
  await client.connect();
  try {
    return await client.query(sql);
  } finally {
    await client.end();
  }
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
    id: PAPER_TRADING_TEAM_GRANT_POLICY_ID,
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

async function listPolicies() {
  const res = await fetch(`${FACET}/api/rbac/policies?includeRevoked=1`);
  if (!res.ok) throw new Error(`策略读面失败: ${res.status} ${await res.text()}`);
  return (await res.json()).policies || [];
}

function tokenFor(role) {
  return signIdentity({ kind: "agent", id: `paper-trading-acceptance-${role}`, teamId: RBAC_TEAM, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "paper-trading", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, token = pilotToken, body = undefined } = {}) {
  const headers = {};
  if (role) headers["x-rbac-identity"] = tokenFor(role);
  if (token) headers.authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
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

async function listAccountNames() {
  const r = await callProxy("GET", ACCOUNTS_PATH, { role: "operator" });
  if (r.status !== 200) throw new Error(`列表读面失败：${r.status} ${r.text.slice(0, 120)}`);
  return Array.isArray(r.json) ? r.json.map((a) => a.name) : [];
}

async function pilotJwt() {
  const reg = await fetch(`${UPSTREAM}/api/v1/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: PILOT_EMAIL, password: PILOT_PASSWORD }),
  });
  if (![200, 201, 409].includes(reg.status)) throw new Error(`paper-trading 注册失败：${reg.status} ${(await reg.text()).slice(0, 160)}`);
  const r = await fetch(`${UPSTREAM}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: PILOT_EMAIL, password: PILOT_PASSWORD }),
  });
  const d = await r.json().catch(() => null);
  if (!d?.access_token) throw new Error(`paper-trading 登录失败：${r.status} ${JSON.stringify(d).slice(0, 200)}`);
  return d.access_token;
}

export async function runPaperTradingAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 端口与本地依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-paper-trading");
  const realUvicorn = path.join(upstreamDir, ".venv/bin/uvicorn");
  const realAlembic = path.join(upstreamDir, ".venv/bin/alembic");
  const realPython = path.join(upstreamDir, ".venv/bin/python");
  if (!fs.existsSync(path.join(upstreamDir, "src/fd_paper_trading/main.py")) || !fs.existsSync(realUvicorn) || !fs.existsSync(realAlembic) || !fs.existsSync(realPython)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（fd_paper_trading/main.py 或 .venv/bin/{uvicorn,alembic,python}）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  await assertPortFree(PAPER_TRADING_PORTS.upstream, "paper-trading 上游");
  await assertPortFree(PAPER_TRADING_PORTS.facet, "Facet 裁决点");
  await assertPortFree(PAPER_TRADING_PORTS.proxy, "rbac-proxy");

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  fs.mkdirSync(path.join(STACK, "paper"), { recursive: true });
  // 策略落 tide 库内独立 schema，避免污染共享策略；结束时 drop。
  await policySchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
  await policySchemaQuery(`CREATE SCHEMA ${RBAC_SCHEMA}`);
  const dbPath = path.join(STACK, "paper/pt.db");
  const dbUrl = `sqlite+aiosqlite:///${dbPath}`;
  const upstreamEnv = {
    PYTHONPATH: path.join(upstreamDir, "src"),
    DATABASE_URL: dbUrl,
    JWT_SECRET,
  };

  // 1) 真实 SQLite 执行 alembic 迁移（含全部 head 版本）
  const migrate = spawnSync(realAlembic, ["upgrade", "head"], { cwd: upstreamDir, env: childEnv(upstreamEnv), encoding: "utf8" });
  if (migrate.status !== 0) throw new Error(`paper-trading alembic 失败：${(migrate.stderr || migrate.stdout || "").slice(-400)}`);
  console.log(`READY sqlite ${dbPath} alembic=head`);

  const templates = corePolicyTemplates();
  if (templates.length !== PAPER_TRADING_CORE_POLICY_COUNT) throw new Error(`paper-trading 核心角色策略模板应为 102 条（viewer 21 / operator 38 / admin 43），实际 ${templates.length}`);
  if (!templates.some((t) => t.id === PAPER_TRADING_VIEWER_POLICY_ID)) throw new Error(`缺少 viewer 读策略模板 ${PAPER_TRADING_VIEWER_POLICY_ID}`);
  if (!templates.some((t) => t.id === PAPER_TRADING_OPERATOR_WRITE_POLICY_ID)) throw new Error(`缺少 operator 写策略模板 ${PAPER_TRADING_OPERATOR_WRITE_POLICY_ID}`);

  let facet = null;
  let proxy = null;
  try {
    // 2) 真实上游（FastAPI fd_paper_trading.main:app，业务 JWT 鉴权）
    const upstream = spawnService("upstream", [realUvicorn, "fd_paper_trading.main:app", "--host", "127.0.0.1", "--port", String(PAPER_TRADING_PORTS.upstream)], upstreamDir, upstreamEnv);
    children.push(upstream);
    await waitUp(`${UPSTREAM}${ACCOUNTS_PATH}`, 45000, "paper-trading 上游");
    console.log(`READY upstream ${UPSTREAM} (fd_paper_trading.main:app)`);

    // 直连上游：pilot 注册/登录取 JWT，确认业务鉴权本身可用（未带 RBAC 凭证）
    pilotToken = await pilotJwt();
    const direct = await fetch(`${UPSTREAM}${ACCOUNTS_PATH}`, { headers: { authorization: `Bearer ${pilotToken}` } });
    const directBody = await direct.json().catch(() => null);
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[0], direct.status === 200 && Array.isArray(directBody) && directBody.length === 0, `status=${direct.status} accounts=${Array.isArray(directBody) ? directBody.length : "-"}`);

    // 3) 独立 Facet 裁决点（RBAC 策略面落 tide 库内隔离 schema paper_trading_acceptance；platform bootstrap 走 facet 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(PAPER_TRADING_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.PAPER_TRADING_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: schemaPgUrl(),
      RBAC_IDENTITY_SECRET: SECRET,
      BENCH_KERNEL_DISCOVER: "0",
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET}`);

    // 4) 落库团队授权 + 102 条核心策略（先 shadow 档）并起 shadow 代理
    await upsertTeamGrant();
    for (const tpl of templates) await upsertPolicy(tpl, "shadow");
    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/paper-trading.json", "--port", String(PAPER_TRADING_PORTS.proxy), "--facet", FACET, "--upstream", `paper-trading=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);

    const shRead = await callProxy("GET", ACCOUNTS_PATH, { role: "viewer" });
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[1], shRead.status === 200 && shRead.verdict === "allow" && shRead.mode === "shadow" && Array.isArray(shRead.json) && shRead.json.length === 0, `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode}`);

    const shBlk = await callProxy("POST", ACCOUNTS_PATH, { role: "viewer", body: { name: "shadow-blk" } });
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[2], shBlk.status === 201 && /deny/.test(shBlk.verdict || "") && shBlk.mode === "shadow" && shBlk.json?.name === "shadow-blk", `status=${shBlk.status} verdict=${shBlk.verdict} mode=${shBlk.mode} name=${shBlk.json?.name}`);

    const shOp = await callProxy("POST", ACCOUNTS_PATH, { role: "operator", body: { name: "shadow-ok" } });
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[3], shOp.status === 201 && shOp.verdict === "allow" && shOp.mode === "shadow" && shOp.json?.name === "shadow-ok", `status=${shOp.status} verdict=${shOp.verdict} mode=${shOp.mode} name=${shOp.json?.name}`);

    const shNames = await listAccountNames();
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[4], shNames.length === 2 && shNames.includes("shadow-blk") && shNames.includes("shadow-ok"), `accounts=${shNames.join(",") || "-"}`);

    // 5) 切 enforce：策略 mode 改 enforce、重启代理按清单 enforce 档
    await stopService(proxy);
    proxy = null;
    for (const tpl of templates) await upsertPolicy(tpl, "enforce");
    const live = await listPolicies();
    const coreIds = new Set(templates.map((t) => t.id));
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[5], activeCore.length === PAPER_TRADING_CORE_POLICY_COUNT, `active-core=${activeCore.length}/${PAPER_TRADING_CORE_POLICY_COUNT} template=${templates.length}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/paper-trading.json", "--port", String(PAPER_TRADING_PORTS.proxy), "--facet", FACET, "--upstream", `paper-trading=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    const enRead = await callProxy("GET", ACCOUNTS_PATH, { role: "viewer" });
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[6], enRead.status === 200 && enRead.verdict === "allow" && enRead.mode === "enforce" && Array.isArray(enRead.json) && enRead.json.length === 2, `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode} accounts=${Array.isArray(enRead.json) ? enRead.json.length : "-"}`);

    const enBlk = await callProxy("POST", ACCOUNTS_PATH, { role: "viewer", body: { name: "enf-blk" } });
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[7], enBlk.status === 403 && /"code":"RBAC_DENIED"/.test(enBlk.text) && /"mode":"enforce"/.test(enBlk.text), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"}`);

    const namesAfterBlk = await listAccountNames();
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[8], namesAfterBlk.length === 2 && !namesAfterBlk.includes("enf-blk"), `accounts=${namesAfterBlk.join(",") || "-"}`);

    const enOp = await callProxy("POST", ACCOUNTS_PATH, { role: "operator", body: { name: "enf-ok" } });
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[9], enOp.status === 201 && enOp.verdict === "allow" && enOp.mode === "enforce" && enOp.json?.name === "enf-ok", `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode} name=${enOp.json?.name}`);

    const namesAfterOp = await listAccountNames();
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[10], namesAfterOp.length === 3 && namesAfterOp.includes("enf-ok") && namesAfterOp.includes("shadow-blk") && namesAfterOp.includes("shadow-ok"), `accounts=${namesAfterOp.join(",") || "-"}`);

    // 无 RBAC 凭证（仅业务 JWT）→ 入口 401 RBAC_IDENTITY_*
    const noAuth = await callProxy("GET", ACCOUNTS_PATH);
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[11], noAuth.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    // 两层鉴权正交：RBAC 放行（operator allow）但缺业务 JWT → 上游依赖返回 401 unauthorized
    const noJwt = await callProxy("GET", ACCOUNTS_PATH, { role: "operator", token: null });
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[12], noJwt.status === 401 && noJwt.verdict === "allow" && noJwt.mode === "enforce" && /"code":"unauthorized"/.test(noJwt.text), `status=${noJwt.status} verdict=${noJwt.verdict} mode=${noJwt.mode} body=${noJwt.text.replace(/\s+/g, " ").slice(0, 110)}`);

    const revoke = await fetch(`${FACET}/api/rbac/policies/${PAPER_TRADING_VIEWER_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", ACCOUNTS_PATH, { role: "viewer" });
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[13], revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text), `revoke=${revoke.status} status=${afterRevoke.status} code=${/"code":"([^"]+)"/.exec(afterRevoke.text)?.[1] || "-"}`);

    const viewerTpl = templates.find((t) => t.id === PAPER_TRADING_VIEWER_POLICY_ID);
    await upsertPolicy(viewerTpl, "enforce");
    const afterRestore = await callProxy("GET", ACCOUNTS_PATH, { role: "viewer" });
    record(PAPER_TRADING_ACCEPTANCE_CHECKS[14], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce", `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode}`);
  } finally {
    for (const child of children.reverse()) await stopService(child);
    pilotToken = null;
    try {
      await policySchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
    } catch (e) { console.warn(`隔离 schema 清理告警：${e.message}`); }
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`PAPER_TRADING_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runPaperTradingAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`PAPER_TRADING_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}