#!/usr/bin/env node
// open-data 控制面 scope 接口 enforce 验收（us-rbac-open-data-control-enforce A1，可真跑复验）
//
// 起真实依赖：
//   · 真实 fd-open-data-mcp（FastAPI + SQLite 57 表，默认 8141，SCOPE_API_TOKEN=scope-token）
//   · 独立 Facet 裁决点（默认 3175，策略读写面落 tide 库内隔离 schema open_data_acceptance，结束清理）
//   · rbac-proxy（默认 3210，rbac/services/open-data-control.json 清单 enforce）
// 验证链路：
//   1) migrate 新建 SQLite（57 表）+ seed 示例 concept TEST_IND 供 scope 规则匹配
//   2) 落库团队授权 + viewer(1)/operator(8)/admin(9) 共 18 条核心角色策略（岗位声明带团队前缀，
//      满足「岗位 ⊆ 团队」保存期校验；策略落在隔离 schema 不污染共享策略），先 shadow 再 enforce
//   3) shadow：viewer GET /scopes 200 allow；viewer POST /scopes 转发上游 200 建 shadow-blk
//      且 verdict=deny；operator POST 200 建 shadow-ok allow
//   4) enforce：viewer GET 200 allow；viewer POST 403 RBAC_DENIED 且列表无 enf-blk；
//      operator POST 200 allow 且列表出现 enf-ok；无 RBAC 凭证 401；
//      仅带 RBAC 凭证缺 SCOPE_API_TOKEN 放行到上游仍被业务 Bearer 鉴权 401（两层鉴权正交）；
//      撤销 open-data-control-operator-post-scopes（operator 另有 7 条岗位声明，收窄清单仍生效）
//      即拒 403、恢复同 ID 后 200 并落库 enf-restored
//
// 用法：
//   node scripts/rbac-open-data-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、OPEN_DATA_UPSTREAM_PORT / OPEN_DATA_FACET_PORT / OPEN_DATA_PROXY_PORT、
//   OPEN_DATA_STACK_DIR、RBAC_IDENTITY_SECRET、OPEN_DATA_PLATFORM_PG_URI、OPEN_DATA_POLICY_PG_URI、
//   OPEN_DATA_SCOPE_TOKEN

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.OPEN_DATA_STACK_DIR || "/tmp/rbac-open-data-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const SCOPE_TOKEN = process.env.OPEN_DATA_SCOPE_TOKEN || "scope-token";
const POLICY_DB_BASE = process.env.OPEN_DATA_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide";
const RBAC_SCHEMA = "open_data_acceptance";
const RBAC_TEAM = "open-data-acceptance";

export const OPEN_DATA_DEFAULT_PORTS = Object.freeze({ upstream: 8141, facet: 3175, proxy: 3210 });
export const OPEN_DATA_PORTS = Object.freeze({
  upstream: Number(process.env.OPEN_DATA_UPSTREAM_PORT || OPEN_DATA_DEFAULT_PORTS.upstream),
  facet: Number(process.env.OPEN_DATA_FACET_PORT || OPEN_DATA_DEFAULT_PORTS.facet),
  proxy: Number(process.env.OPEN_DATA_PROXY_PORT || OPEN_DATA_DEFAULT_PORTS.proxy),
});
export const OPEN_DATA_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const OPEN_DATA_CORE_POLICY_COUNT = 18;
export const OPEN_DATA_VIEWER_POLICY_ID = "open-data-control-viewer-get-scopes";
export const OPEN_DATA_OPERATOR_WRITE_POLICY_ID = "open-data-control-operator-post-scopes";
export const OPEN_DATA_ACCEPTANCE_CHECKS = Object.freeze([
  "上游 SQLite 57 表 + seed TEST_IND 直连 GET /scopes 200",
  "shadow viewer GET /scopes 200 allow",
  "shadow viewer POST /scopes 转发上游 200 建 shadow-blk verdict=deny",
  "shadow viewer POST 列表出现 shadow-blk",
  "shadow operator POST /scopes 200 allow 建 shadow-ok",
  "enforce 18 条核心角色策略落库",
  "enforce viewer GET /scopes 200 allow",
  "enforce viewer POST /scopes 403 RBAC_DENIED",
  "enforce viewer POST 被拒后列表无 enf-blk",
  "enforce operator POST /scopes 200 allow 建 enf-ok",
  "enforce operator POST 后列表出现 enf-ok",
  "enforce 无 RBAC 凭证 GET /scopes 401",
  "enforce 仅带 RBAC 凭证缺 SCOPE_API_TOKEN 放行到上游仍 401",
  "enforce 撤销 operator 写策略即拒 403",
  "enforce 恢复 operator 写策略即放行 200",
]);

const FACET = `http://127.0.0.1:${OPEN_DATA_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${OPEN_DATA_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${OPEN_DATA_PORTS.upstream}`;
const SCOPE_RULES = Object.freeze({ semantic_codes: ["TEST_IND"] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

function corePolicyTemplates() {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "open-data-control", "--json"], { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`plan 失败：${out.stderr || out.stdout}`);
  const plan = JSON.parse(out.stdout);
  return (plan.policyTemplates || []).filter((t) => OPEN_DATA_CORE_ROLES.includes(t.role));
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
  return signIdentity({ kind: "agent", id: `open-data-acceptance-${role}`, teamId: RBAC_TEAM, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "open-data-control", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, body = undefined, bearer = true, scopeToken = SCOPE_TOKEN } = {}) {
  const headers = {};
  if (role) headers["x-rbac-identity"] = tokenFor(role);
  if (bearer) headers.authorization = `Bearer ${scopeToken}`;
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${PROXY}${pathname}`, { method, headers, body: payload, redirect: "manual" });
  const text = await res.text();
  return {
    status: res.status,
    text,
    verdict: res.headers.get("x-rbac-verdict"),
    mode: res.headers.get("x-rbac-mode"),
  };
}

// 代理刚起时 Facet 裁决点可能仍在冷启动（代理对裁决点超时 fail-closed 503）；先探活再断言。
async function waitProxyDecisionReady(label) {
  const deadline = Date.now() + 15000;
  let last = null;
  while (Date.now() < deadline) {
    last = await callProxy("GET", "/scopes", { role: "operator" });
    if (last.status !== 503) return;
    console.log(`WAIT ${label} 裁决点冷启动 503，重试中…`);
    await sleep(300);
  }
  throw new Error(`${label} 裁决点 15s 内仍返回 503：${(last?.text || "").slice(0, 120)}`);
}

async function listScopeNames() {
  const r = await callProxy("GET", "/scopes", { role: "operator" });
  if (r.status !== 200) throw new Error(`列表读面失败：${r.status} ${r.text.slice(0, 120)}`);
  const rows = JSON.parse(r.text);
  return Array.isArray(rows) ? rows.map((s) => s.name) : [];
}

export async function runOpenDataAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 端口与本地依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-open-data-mcp");
  const fdCli = path.join(upstreamDir, ".venv/bin/fd-open-data-mcp");
  if (!fs.existsSync(path.join(upstreamDir, "fd_open_data_mcp/scope_rest.py")) || !fs.existsSync(fdCli)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（fd_open_data_mcp/scope_rest.py 或 .venv/bin/fd-open-data-mcp）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  const dataDir = path.join(STACK, "open-data");
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, "od.db");
  const dbUrl = `sqlite:///${dbPath}`;
  // 策略落 tide 库内独立 schema，避免污染共享策略；结束时 drop。
  await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
  await rbacSchemaQuery(`CREATE SCHEMA ${RBAC_SCHEMA}`);

  // 1) 新建 SQLite（57 表）+ seed 示例 concept TEST_IND（从临时目录跑，避免仓库 .env.local 覆盖库 URL）
  const migrate = spawnSync(fdCli, ["migrate"], { cwd: dataDir, env: childEnv({ FD_OPEN_DATA_MCP_DATABASE_URL: dbUrl }), encoding: "utf8" });
  if (migrate.status !== 0) throw new Error(`open-data migrate 失败：${(migrate.stderr || migrate.stdout || "").slice(-400)}`);
  const seedDb = new DatabaseSync(dbPath);
  const tableCount = Number(seedDb.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n);
  seedDb.prepare(
    "INSERT INTO concepts (code, name_en, name_zh, frequency, entity_type, verified, deprecated, created_at) VALUES (?,?,?,?,?,?,?,datetime('now'))",
  ).run("TEST_IND", "Test Indicator", "测试指标", "annual", "country", 1, 0);
  seedDb.close();
  console.log(`READY sqlite ${dbPath} tables=${tableCount} seed=TEST_IND`);

  const templates = corePolicyTemplates();
  if (templates.length !== OPEN_DATA_CORE_POLICY_COUNT) throw new Error(`open-data-control 核心角色策略模板应为 18 条（viewer 1 / operator 8 / admin 9），实际 ${templates.length}`);

  let facet = null;
  let proxy = null;
  try {
    // 2) 真实上游（FastAPI scope/edge 控制面，SCOPE_API_TOKEN 业务鉴权）
    const upstream = spawnService("upstream", [fdCli, "serve", "--transport", "http", "--port", String(OPEN_DATA_PORTS.upstream)], dataDir, {
      FD_OPEN_DATA_MCP_DATABASE_URL: dbUrl,
      SCOPE_API_TOKEN: SCOPE_TOKEN,
    });
    children.push(upstream);
    await waitUp(`${UPSTREAM}/scopes`, 45000, "open-data 上游");
    console.log(`READY upstream ${UPSTREAM} (fd-open-data-mcp) mode=bearer SCOPE_API_TOKEN`);

    // 直连上游确认 57 表 + seed 可读（业务 Bearer 门禁下 200）
    const direct = await fetch(`${UPSTREAM}/scopes`, { headers: { authorization: `Bearer ${SCOPE_TOKEN}` } });
    const directBody = await direct.json().catch(() => null);
    record(OPEN_DATA_ACCEPTANCE_CHECKS[0], tableCount === 57 && direct.status === 200 && Array.isArray(directBody), `tables=${tableCount} status=${direct.status} scopes=${Array.isArray(directBody) ? directBody.length : "-"}`);

    // 3) 独立 Facet 裁决点（RBAC 策略面落 tide 库内隔离 schema；platform bootstrap 走 facet 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(OPEN_DATA_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.OPEN_DATA_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: schemaPgUrl(),
      RBAC_IDENTITY_SECRET: SECRET,
      BENCH_KERNEL_DISCOVER: "0",
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET} schema=${RBAC_SCHEMA}`);

    // 4) 落库团队授权 + 18 条核心策略（先 shadow 档）并起 shadow 代理
    await upsertTeamGrant();
    for (const tpl of templates) await upsertPolicy(tpl, "shadow");
    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/open-data-control.json", "--port", String(OPEN_DATA_PORTS.proxy), "--facet", FACET, "--upstream", `open-data-control=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);
    await waitProxyDecisionReady("rbac-proxy(shadow)");

    const shRead = await callProxy("GET", "/scopes", { role: "viewer" });
    record(OPEN_DATA_ACCEPTANCE_CHECKS[1], shRead.status === 200 && shRead.verdict === "allow" && shRead.mode === "shadow", `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode}`);

    const shBlk = await callProxy("POST", "/scopes", { role: "viewer", body: { name: "shadow-blk", rules: SCOPE_RULES } });
    record(OPEN_DATA_ACCEPTANCE_CHECKS[2], shBlk.status === 200 && /deny/.test(shBlk.verdict || "") && shBlk.mode === "shadow" && /"name":"shadow-blk"/.test(shBlk.text), `status=${shBlk.status} verdict=${shBlk.verdict} mode=${shBlk.mode}`);
    const shNames = await listScopeNames();
    record(OPEN_DATA_ACCEPTANCE_CHECKS[3], shNames.includes("shadow-blk"), `scopes=${shNames.join(",") || "-"}`);

    const shOp = await callProxy("POST", "/scopes", { role: "operator", body: { name: "shadow-ok", rules: SCOPE_RULES } });
    const shNamesAfterOp = await listScopeNames();
    record(OPEN_DATA_ACCEPTANCE_CHECKS[4], shOp.status === 200 && shOp.verdict === "allow" && shOp.mode === "shadow" && shNamesAfterOp.includes("shadow-ok"), `status=${shOp.status} verdict=${shOp.verdict} mode=${shOp.mode} scopes=${shNamesAfterOp.join(",") || "-"}`);

    // 5) 切 enforce：策略 mode 改 enforce、重启代理按清单 enforce 档
    await stopService(proxy);
    proxy = null;
    for (const tpl of templates) await upsertPolicy(tpl, "enforce");
    const live = await listPolicies();
    const coreIds = new Set(templates.map((t) => t.id));
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(OPEN_DATA_ACCEPTANCE_CHECKS[5], activeCore.length === 18, `active-core=${activeCore.length}/18 template=${templates.length}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/open-data-control.json", "--port", String(OPEN_DATA_PORTS.proxy), "--facet", FACET, "--upstream", `open-data-control=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);
    await waitProxyDecisionReady("rbac-proxy(enforce)");

    const enRead = await callProxy("GET", "/scopes", { role: "viewer" });
    record(OPEN_DATA_ACCEPTANCE_CHECKS[6], enRead.status === 200 && enRead.verdict === "allow" && enRead.mode === "enforce", `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode}`);

    const enBlk = await callProxy("POST", "/scopes", { role: "viewer", body: { name: "enf-blk", rules: SCOPE_RULES } });
    record(OPEN_DATA_ACCEPTANCE_CHECKS[7], enBlk.status === 403 && /"code":"RBAC_DENIED"/.test(enBlk.text) && /"mode":"enforce"/.test(enBlk.text), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"}`);
    const enNamesAfterBlk = await listScopeNames();
    record(OPEN_DATA_ACCEPTANCE_CHECKS[8], !enNamesAfterBlk.includes("enf-blk"), `scopes=${enNamesAfterBlk.join(",") || "-"}`);

    const enOp = await callProxy("POST", "/scopes", { role: "operator", body: { name: "enf-ok", rules: SCOPE_RULES } });
    const enNamesAfterOp = await listScopeNames();
    record(OPEN_DATA_ACCEPTANCE_CHECKS[9], enOp.status === 200 && enOp.verdict === "allow" && enOp.mode === "enforce" && /"name":"enf-ok"/.test(enOp.text), `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode}`);
    record(OPEN_DATA_ACCEPTANCE_CHECKS[10], enNamesAfterOp.includes("enf-ok") && !enNamesAfterOp.includes("enf-blk"), `scopes=${enNamesAfterOp.join(",") || "-"}`);

    const noAuth = await callProxy("GET", "/scopes");
    record(OPEN_DATA_ACCEPTANCE_CHECKS[11], noAuth.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    // 两层鉴权正交：过 RBAC 后缺业务 Bearer 仍被上游 SCOPE_API_TOKEN 门禁拒（401 unauthorized）
    const noBearer = await callProxy("GET", "/scopes", { role: "operator", bearer: false });
    record(OPEN_DATA_ACCEPTANCE_CHECKS[12], noBearer.status === 401 && noBearer.verdict === "allow" && /"error":"unauthorized"/.test(noBearer.text), `status=${noBearer.status} verdict=${noBearer.verdict} body=${noBearer.text.replace(/\s+/g, " ").slice(0, 90)}`);

    // 岗位继承语义下 viewer 只有 1 条 allow 岗位声明，撤销后会回到团队继承；改撤 operator 的写声明
    // （operator 仍有 7 条其他声明，收窄清单生效 → 403），恢复同 ID 后放行 200。
    const revoke = await fetch(`${FACET}/api/rbac/policies/${OPEN_DATA_OPERATOR_WRITE_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("POST", "/scopes", { role: "operator", body: { name: "enf-revoked", rules: SCOPE_RULES } });
    record(OPEN_DATA_ACCEPTANCE_CHECKS[13], revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text), `revoke=${revoke.status} status=${afterRevoke.status} verdict=${afterRevoke.verdict}`);

    const operatorWriteTpl = templates.find((t) => t.id === OPEN_DATA_OPERATOR_WRITE_POLICY_ID);
    await upsertPolicy(operatorWriteTpl, "enforce");
    const afterRestore = await callProxy("POST", "/scopes", { role: "operator", body: { name: "enf-restored", rules: SCOPE_RULES } });
    record(OPEN_DATA_ACCEPTANCE_CHECKS[14], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce" && /"name":"enf-restored"/.test(afterRestore.text), `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode}`);
  } finally {
    for (const child of children.reverse()) await stopService(child);
    try {
      await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
    } catch (e) { console.warn(`隔离 schema 清理告警：${e.message}`); }
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`OPEN_DATA_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runOpenDataAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`OPEN_DATA_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}