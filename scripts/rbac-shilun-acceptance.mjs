#!/usr/bin/env node
// shilun 实论 fd-shilun 写作项目 enforce 验收（us-rbac-shilun-enforce A1/A2，可真跑复验）
//
// 起真实依赖：
//   · 真实 fd-shilun（FastAPI + 临时 SQLite 库 + 业务 Bearer dev token，默认 8117）
//   · 独立 Facet 裁决点（默认 3183，策略读写面落 tide 库内隔离 schema shilun_acceptance）
//   · rbac-proxy（默认 3199，rbac/services/shilun.json 清单 enforce）
// 验证链路：
//   1) 落库团队授权 + viewer(7)/operator(16)/admin(16) 共 39 条核心角色策略（岗位声明带团队前缀，
//      满足「岗位 ⊆ 团队」保存期校验；隔离 schema 不污染共享策略），先 shadow 再 enforce
//   2) shadow：viewer GET /api/v1/gov/doctypes 200 allow；viewer POST /api/v1/writing/projects
//      转发上游 201 且落库 shadow-blocked-sl + x-rbac-verdict=deny、x-rbac-mode=shadow；
//      operator POST 201 落库 shadow-allowed-sl allow；项目共 2 条
//   3) enforce：viewer GET doctypes 200 allow；viewer POST 403 RBAC_DENIED 且再查仍 2 条；
//      operator POST 201 落库 enforce-allowed-sl 且再查 3 条；无 RBAC 凭证 401
//      RBAC_IDENTITY_REQUIRED；撤销 shilun-viewer-get-api-v1-gov-doctypes 即拒 403、
//      恢复同 ID 即放行 200；RBAC 放行但缺业务 Bearer 时上游仍 401（身份层与业务鉴权正交）
//
// 用法：
//   node scripts/rbac-shilun-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、SHILUN_UPSTREAM_PORT / SHILUN_FACET_PORT / SHILUN_PROXY_PORT、
//   SHILUN_STACK_DIR、RBAC_IDENTITY_SECRET、SHILUN_PLATFORM_PG_URI、SHILUN_POLICY_PG_URI

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.SHILUN_STACK_DIR || "/tmp/rbac-shilun-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const BUSINESS_TOKEN = "token1";
const POLICY_DB_BASE = process.env.SHILUN_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide";
const RBAC_SCHEMA = "shilun_acceptance";
const RBAC_TEAM = "shilun-acceptance";
const DOCTYPES_PATH = "/api/v1/gov/doctypes";
const PROJECTS_PATH = "/api/v1/writing/projects";

export const SHILUN_DEFAULT_PORTS = Object.freeze({ upstream: 8117, facet: 3183, proxy: 3199 });
export const SHILUN_PORTS = Object.freeze({
  upstream: Number(process.env.SHILUN_UPSTREAM_PORT || SHILUN_DEFAULT_PORTS.upstream),
  facet: Number(process.env.SHILUN_FACET_PORT || SHILUN_DEFAULT_PORTS.facet),
  proxy: Number(process.env.SHILUN_PROXY_PORT || SHILUN_DEFAULT_PORTS.proxy),
});
export const SHILUN_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const SHILUN_CORE_POLICY_COUNT = 39;
export const SHILUN_CORE_POLICY_BY_ROLE = Object.freeze({ viewer: 7, operator: 16, admin: 16 });
export const SHILUN_VIEWER_POLICY_ID = "shilun-viewer-get-api-v1-gov-doctypes";
export const SHILUN_OPERATOR_WRITE_POLICY_ID = "shilun-operator-post-api-v1-writing-projects";
export const SHILUN_ACCEPTANCE_CHECKS = Object.freeze([
  "shadow viewer GET /api/v1/gov/doctypes 200 allow",
  "shadow viewer POST /api/v1/writing/projects 201 落 shadow-blocked-sl verdict=deny mode=shadow",
  "shadow operator POST /api/v1/writing/projects 201 落 shadow-allowed-sl allow",
  "enforce 39 条核心角色策略落库",
  "enforce viewer GET /api/v1/gov/doctypes 200 allow",
  "enforce viewer POST /api/v1/writing/projects 403 RBAC_DENIED",
  "enforce viewer POST 被拒后仍 2 条且无 enforce-blocked-sl",
  "enforce operator POST /api/v1/writing/projects 201 落 enforce-allowed-sl",
  "enforce operator POST 落库读回 3 条",
  "enforce 无 RBAC 凭证 GET 401 RBAC_IDENTITY_REQUIRED",
  "enforce 撤销 viewer 读策略即拒 403",
  "enforce 恢复同 ID viewer 读策略即放行 200",
  "enforce RBAC 放行但缺业务 Bearer 上游仍 401（两层鉴权正交）",
]);

const FACET = `http://127.0.0.1:${SHILUN_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${SHILUN_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${SHILUN_PORTS.upstream}`;
const SHILUN_DB = path.join(STACK, "shilun/shilun.db");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 本地验收强制 SQLite，不继承宿主壳里的共享 PG 变量（需要 PG 的 Facet 显式传连接）。
const SHARED_PG_ENV = /^(?:[A-Z0-9_]+_PG_(?:URI|DB|ROLE)|FD_SHILUN_PG_URI|TIDE_PG_(?:HOST|PORT|USER|DATABASE))$/;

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

function corePolicyTemplates() {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "shilun", "--json"], { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`plan 失败：${out.stderr || out.stdout}`);
  const plan = JSON.parse(out.stdout);
  return (plan.policyTemplates || []).filter((t) => SHILUN_CORE_ROLES.includes(t.role));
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

async function rbacSchemaQuery(pg, sql) {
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
  return signIdentity({ kind: "agent", id: `shilun-acceptance-${role}`, teamId: RBAC_TEAM, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "shilun", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, body = null, businessToken = BUSINESS_TOKEN } = {}) {
  const headers = {};
  if (role) headers["x-rbac-identity"] = tokenFor(role);
  // 业务鉴权层（fd-shilun）仍由上游 Bearer 负责：RBAC 身份头与业务 Authorization 分开携带。
  if (businessToken) headers.authorization = `Bearer ${businessToken}`;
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

function projectTitles(res) {
  return Array.isArray(res.json?.results) ? res.json.results.map((p) => p.title) : [];
}

export async function runShilunAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 端口与本地依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-shilun/server");
  const realUvicorn = path.join(upstreamDir, ".venv/bin/uvicorn");
  if (!fs.existsSync(path.join(upstreamDir, "fd_shilun_api/main.py")) || !fs.existsSync(realUvicorn)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（fd_shilun_api/main.py 或 .venv/bin/uvicorn）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/shilun.json"), "utf8"));
  if (manifest.mode !== "enforce" || manifest.rollout?.stage !== "enforce" || manifest.identity?.require !== true) {
    throw new Error(`shilun 清单应为 enforce / rollout.stage=enforce / identity.require=true，实际 ${manifest.mode}/${manifest.rollout?.stage}/${manifest.identity?.require}`);
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  fs.mkdirSync(path.join(STACK, "shilun"), { recursive: true });
  // 策略落 tide 库内独立 schema，避免污染共享策略；结束时 drop。
  const { default: pg } = await import("pg");
  await rbacSchemaQuery(pg, `DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
  await rbacSchemaQuery(pg, `CREATE SCHEMA ${RBAC_SCHEMA}`);

  const templates = corePolicyTemplates();
  if (templates.length !== SHILUN_CORE_POLICY_COUNT) throw new Error(`shilun 核心角色策略模板应为 ${SHILUN_CORE_POLICY_COUNT} 条（viewer 7 / operator 16 / admin 16），实际 ${templates.length}`);
  const byRole = {};
  for (const t of templates) byRole[t.role] = (byRole[t.role] || 0) + 1;
  if (byRole.viewer !== 7 || byRole.operator !== 16 || byRole.admin !== 16) throw new Error(`shilun 核心角色策略分布不符：${JSON.stringify(byRole)}`);
  if (!templates.some((t) => t.id === SHILUN_VIEWER_POLICY_ID)) throw new Error(`缺少 viewer 读策略模板 ${SHILUN_VIEWER_POLICY_ID}`);
  if (!templates.some((t) => t.id === SHILUN_OPERATOR_WRITE_POLICY_ID)) throw new Error(`缺少 operator 写策略模板 ${SHILUN_OPERATOR_WRITE_POLICY_ID}`);

  let facet = null;
  let proxy = null;
  try {
    // 1) 真实上游（FastAPI fd_shilun_api.main:app，临时 SQLite + 业务 Bearer dev token）
    const upstream = spawnService("upstream", [realUvicorn, "fd_shilun_api.main:app", "--host", "127.0.0.1", "--port", String(SHILUN_PORTS.upstream)], upstreamDir, {
      PYTHONPATH: upstreamDir,
      FD_SHILUN_DB: SHILUN_DB,
      FD_SHILUN_AUTH_DEV_TOKENS: `${BUSINESS_TOKEN}=user_a`,
    });
    children.push(upstream);
    await waitUp(`${UPSTREAM}/healthz`, 45000, "shilun 上游");
    console.log(`READY upstream ${UPSTREAM} (fd_shilun_api.main:app)`);

    // 2) 独立 Facet 裁决点（RBAC 策略面落 tide 库内隔离 schema shilun_acceptance；platform bootstrap 走 facet 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(SHILUN_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.SHILUN_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: schemaPgUrl(),
      TIDE_PG_HOST: "127.0.0.1",
      TIDE_PG_PORT: "5432",
      TIDE_PG_USER: "fd",
      TIDE_PG_DATABASE: "tide",
      BENCH_KERNEL_DISCOVER: "0",
      RBAC_IDENTITY_SECRET: SECRET,
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET}`);

    // 3) 落库团队授权 + 39 条核心策略（先 shadow 档）并起 shadow 代理
    await upsertTeamGrant();
    for (const tpl of templates) await upsertPolicy(tpl, "shadow");
    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/shilun.json", "--port", String(SHILUN_PORTS.proxy), "--facet", FACET, "--upstream", `shilun=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);

    const shRead = await callProxy("GET", DOCTYPES_PATH, { role: "viewer" });
    record(SHILUN_ACCEPTANCE_CHECKS[0], shRead.status === 200 && shRead.verdict === "allow" && shRead.mode === "shadow" && Array.isArray(shRead.json?.doctypes) && shRead.json.doctypes.length > 0, `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode} doctypes=${shRead.json?.doctypes?.length ?? "-"}`);

    const shBlk = await callProxy("POST", PROJECTS_PATH, { role: "viewer", body: { title: "shadow-blocked-sl", kind: "thesis" } });
    const shBlkTitles = projectTitles(await callProxy("GET", PROJECTS_PATH, { role: "viewer" }));
    record(SHILUN_ACCEPTANCE_CHECKS[1], shBlk.status === 201 && /deny/.test(shBlk.verdict || "") && shBlk.mode === "shadow" && shBlk.json?.title === "shadow-blocked-sl" && shBlkTitles.includes("shadow-blocked-sl"), `status=${shBlk.status} verdict=${shBlk.verdict} mode=${shBlk.mode} title=${shBlk.json?.title || "-"}`);

    const shOk = await callProxy("POST", PROJECTS_PATH, { role: "operator", body: { title: "shadow-allowed-sl", kind: "thesis" } });
    const shOkTitles = projectTitles(await callProxy("GET", PROJECTS_PATH, { role: "viewer" }));
    record(SHILUN_ACCEPTANCE_CHECKS[2], shOk.status === 201 && shOk.verdict === "allow" && shOk.mode === "shadow" && shOk.json?.title === "shadow-allowed-sl" && shOkTitles.includes("shadow-allowed-sl") && shOkTitles.length === 2, `status=${shOk.status} verdict=${shOk.verdict} mode=${shOk.mode} count=${shOkTitles.length}`);

    // 4) 切 enforce：策略 mode 改 enforce、重启代理按清单 enforce 档
    await stopService(proxy);
    proxy = null;
    for (const tpl of templates) await upsertPolicy(tpl, "enforce");
    const live = await listPolicies();
    const coreIds = new Set(templates.map((t) => t.id));
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(SHILUN_ACCEPTANCE_CHECKS[3], activeCore.length === SHILUN_CORE_POLICY_COUNT, `active-core=${activeCore.length}/${SHILUN_CORE_POLICY_COUNT} template=${templates.length}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/shilun.json", "--port", String(SHILUN_PORTS.proxy), "--facet", FACET, "--upstream", `shilun=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    const enRead = await callProxy("GET", DOCTYPES_PATH, { role: "viewer" });
    record(SHILUN_ACCEPTANCE_CHECKS[4], enRead.status === 200 && enRead.verdict === "allow" && enRead.mode === "enforce" && Array.isArray(enRead.json?.doctypes) && enRead.json.doctypes.length > 0, `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode} doctypes=${enRead.json?.doctypes?.length ?? "-"}`);

    const enBlk = await callProxy("POST", PROJECTS_PATH, { role: "viewer", body: { title: "enforce-blocked-sl", kind: "thesis" } });
    record(SHILUN_ACCEPTANCE_CHECKS[5], enBlk.status === 403 && /"code":"RBAC_DENIED"/.test(enBlk.text) && /"mode":"enforce"/.test(enBlk.text), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"}`);

    const afterDenyTitles = projectTitles(await callProxy("GET", PROJECTS_PATH, { role: "viewer" }));
    record(SHILUN_ACCEPTANCE_CHECKS[6], afterDenyTitles.length === 2 && !afterDenyTitles.includes("enforce-blocked-sl"), `count=${afterDenyTitles.length}`);

    const enOp = await callProxy("POST", PROJECTS_PATH, { role: "operator", body: { title: "enforce-allowed-sl", kind: "thesis" } });
    record(SHILUN_ACCEPTANCE_CHECKS[7], enOp.status === 201 && enOp.verdict === "allow" && enOp.mode === "enforce" && enOp.json?.title === "enforce-allowed-sl", `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode} title=${enOp.json?.title || "-"}`);

    const afterOpTitles = projectTitles(await callProxy("GET", PROJECTS_PATH, { role: "viewer" }));
    record(SHILUN_ACCEPTANCE_CHECKS[8], afterOpTitles.length === 3 && afterOpTitles.includes("enforce-allowed-sl"), `count=${afterOpTitles.length}`);

    const noAuth = await callProxy("GET", DOCTYPES_PATH, {});
    record(SHILUN_ACCEPTANCE_CHECKS[9], noAuth.status === 401 && /RBAC_IDENTITY_REQUIRED/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    const revoke = await fetch(`${FACET}/api/rbac/policies/${SHILUN_VIEWER_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", DOCTYPES_PATH, { role: "viewer" });
    record(SHILUN_ACCEPTANCE_CHECKS[10], revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text), `revoke=${revoke.status} status=${afterRevoke.status} code=${/"code":"([^"]+)"/.exec(afterRevoke.text)?.[1] || "-"}`);

    const viewerTpl = templates.find((t) => t.id === SHILUN_VIEWER_POLICY_ID);
    await upsertPolicy(viewerTpl, "enforce");
    const afterRestore = await callProxy("GET", DOCTYPES_PATH, { role: "viewer" });
    record(SHILUN_ACCEPTANCE_CHECKS[11], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce" && Array.isArray(afterRestore.json?.doctypes), `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode} doctypes=${afterRestore.json?.doctypes?.length ?? "-"}`);

    const noBusiness = await callProxy("GET", DOCTYPES_PATH, { role: "viewer", businessToken: null });
    record(SHILUN_ACCEPTANCE_CHECKS[12], noBusiness.status === 401 && /bearer token/i.test(noBusiness.text) && noBusiness.verdict === "allow", `status=${noBusiness.status} verdict=${noBusiness.verdict} body=${noBusiness.text.replace(/\s+/g, " ").slice(0, 90)}`);
  } finally {
    for (const child of children.reverse()) await stopService(child);
    try {
      await rbacSchemaQuery(pg, `DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
    } catch (e) { console.warn(`隔离 schema 清理告警：${e.message}`); }
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`SHILUN_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runShilunAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`SHILUN_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}