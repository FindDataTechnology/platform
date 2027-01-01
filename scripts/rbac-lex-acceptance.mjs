#!/usr/bin/env node
// lex 管理面套餐写接口 enforce 验收（us-rbac-lex-enforce A1，可真跑复验）
//
// 起真实依赖：
//   · 真实 fd-lex-api（FastAPI + SQLite + INTERNAL_API_TOKEN，默认 8145）
//   · 独立 Facet 裁决点（默认 3179，策略读写面落 tide 库内隔离 schema lex_acceptance）
//   · rbac-proxy（默认 3214，rbac/services/lex.json 清单 enforce）
// 验证链路：
//   1) 落库团队授权 + viewer(39)/operator(65)/admin(68) 共 172 条核心角色策略，先 shadow 再 enforce
//   2) shadow：operator PUT 建 pilot 套餐；viewer GET 200 allow；viewer PUT 转发上游 200
//      改名 Shadow Blocked 且 verdict=deny；operator PUT 200 改名 Shadow Operator allow
//   3) enforce：viewer GET plans 200 allow；viewer PUT 403 RBAC_DENIED 且套餐名仍 Shadow Operator；
//      operator PUT 200 改名 Enforce OK 并读回确认；无 RBAC 凭证 401；
//      仅带 RBAC 凭证缺 X-Admin-Token 放行到上游仍被管理鉴权 401（两层鉴权正交）；
//      撤销 lex-viewer-get-api-admin-plans 即拒 403、恢复即放行 200
//
// 用法：
//   node scripts/rbac-lex-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、LEX_UPSTREAM_PORT / LEX_FACET_PORT / LEX_PROXY_PORT、
//   LEX_STACK_DIR、RBAC_IDENTITY_SECRET、LEX_PLATFORM_PG_URI、LEX_POLICY_PG_URI、LEX_INTERNAL_API_TOKEN

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.LEX_STACK_DIR || "/tmp/rbac-lex-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const ADMIN_TOKEN = process.env.LEX_INTERNAL_API_TOKEN || "lex-admin-token";
const POLICY_DB_BASE = process.env.LEX_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide";
const RBAC_SCHEMA = "lex_acceptance";
const RBAC_TEAM = "lex-acceptance";

export const LEX_DEFAULT_PORTS = Object.freeze({ upstream: 8145, facet: 3179, proxy: 3214 });
export const LEX_PORTS = Object.freeze({
  upstream: Number(process.env.LEX_UPSTREAM_PORT || LEX_DEFAULT_PORTS.upstream),
  facet: Number(process.env.LEX_FACET_PORT || LEX_DEFAULT_PORTS.facet),
  proxy: Number(process.env.LEX_PROXY_PORT || LEX_DEFAULT_PORTS.proxy),
});
export const LEX_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const LEX_CORE_POLICY_COUNT = 172;
export const LEX_VIEWER_POLICY_ID = "lex-viewer-get-api-admin-plans";
export const LEX_OPERATOR_WRITE_POLICY_ID = "lex-operator-put-api-admin-plans-code";
export const LEX_ACCEPTANCE_CHECKS = Object.freeze([
  "shadow operator PUT /api/admin/plans/pilot 建套餐 200 allow",
  "shadow viewer GET /api/admin/plans 200 allow",
  "shadow viewer PUT /api/admin/plans/pilot 转发上游 200 改名 Shadow Blocked verdict=deny",
  "shadow operator PUT /api/admin/plans/pilot 200 改名 Shadow Operator allow",
  "enforce 172 条核心角色策略落库",
  "enforce viewer GET /api/admin/plans 200 allow",
  "enforce viewer PUT /api/admin/plans/pilot 403 RBAC_DENIED",
  "enforce viewer PUT 被拒后套餐名仍 Shadow Operator",
  "enforce operator PUT /api/admin/plans/pilot 200 改 Enforce OK",
  "enforce operator PUT 读回确认 Enforce OK",
  "enforce 无 RBAC 凭证 GET /api/admin/plans 401",
  "enforce 仅带 RBAC 凭证缺 X-Admin-Token 放行到上游仍 401",
  "enforce 撤销 viewer 读策略即拒 403",
  "enforce 恢复 viewer 读策略即放行 200",
]);

const FACET = `http://127.0.0.1:${LEX_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${LEX_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${LEX_PORTS.upstream}`;
const PLAN_CODE = "pilot";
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
  const out = execFileSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "lex", "--json"], { cwd: ROOT, encoding: "utf8" });
  const plan = JSON.parse(out);
  return (plan.policyTemplates || []).filter((t) => LEX_CORE_ROLES.includes(t.role));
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
  // 动态取 pg：契约测试仅 import 常量时不需要工作树先装好 node_modules。
  const { default: pg } = await import("pg");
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
  return signIdentity({ kind: "agent", id: `lex-acceptance-${role}`, teamId: RBAC_TEAM, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "lex", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, body = null, adminToken = ADMIN_TOKEN } = {}) {
  const headers = {};
  if (role) headers["x-rbac-identity"] = tokenFor(role);
  if (adminToken !== null) headers["x-admin-token"] = adminToken;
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

async function upstreamPlanName(code) {
  const res = await fetch(`${UPSTREAM}/api/admin/plans`, { headers: { "x-admin-token": ADMIN_TOKEN } });
  if (!res.ok) throw new Error(`上游读套餐失败: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return (data.plans || []).find((p) => p.code === code)?.name ?? null;
}

function planBody(name) {
  return { name, monthly_price_micro: 0, is_active: true, quotas: [] };
}

export async function runLexAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 端口与本地依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-lex/server");
  const realUvicorn = path.join(FD, "fd-lex/server/.venv/bin/uvicorn");
  if (!fs.existsSync(path.join(upstreamDir, "fd_lex_api/main.py")) || !fs.existsSync(realUvicorn)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（fd_lex_api/main.py 或 .venv/bin/uvicorn）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  fs.mkdirSync(path.join(STACK, "lex"), { recursive: true });
  // 策略落 tide 库内独立 schema，避免污染共享策略；结束时 drop。
  await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
  await rbacSchemaQuery(`CREATE SCHEMA ${RBAC_SCHEMA}`);

  const templates = corePolicyTemplates();
  if (templates.length !== LEX_CORE_POLICY_COUNT) throw new Error(`lex 核心角色策略模板应为 ${LEX_CORE_POLICY_COUNT} 条（viewer 39 / operator 65 / admin 68），实际 ${templates.length}`);
  if (!templates.some((t) => t.id === LEX_VIEWER_POLICY_ID)) throw new Error(`缺少 viewer 读策略模板 ${LEX_VIEWER_POLICY_ID}`);
  if (!templates.some((t) => t.id === LEX_OPERATOR_WRITE_POLICY_ID)) throw new Error(`缺少 operator 写策略模板 ${LEX_OPERATOR_WRITE_POLICY_ID}`);

  let facet = null;
  let proxy = null;
  try {
    // 1) 真实上游（FastAPI fd_lex_api.main:app，SQLite + INTERNAL_API_TOKEN）
    const upstream = spawnService("upstream", [realUvicorn, "fd_lex_api.main:app", "--host", "127.0.0.1", "--port", String(LEX_PORTS.upstream)], upstreamDir, {
      PYTHONPATH: upstreamDir,
      INTERNAL_API_TOKEN: ADMIN_TOKEN,
      DATABASE_URL: `sqlite:///${path.join(STACK, "lex/lex.db")}`,
      METERING_AUTO_CREATE_TABLES: "true",
    });
    children.push(upstream);
    await waitUp(`${UPSTREAM}/api/admin/plans`, 45000, "lex 上游");
    console.log(`READY upstream ${UPSTREAM} (fd_lex_api.main:app)`);

    // 2) 独立 Facet 裁决点（RBAC 策略面落 tide 库内隔离 schema lex_acceptance；platform bootstrap 走 facet 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(LEX_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.LEX_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: schemaPgUrl(),
      RBAC_IDENTITY_SECRET: SECRET,
      BENCH_KERNEL_DISCOVER: "0",
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET}`);

    // 3) 落库团队授权 + 172 条核心策略（先 shadow 档）并起 shadow 代理
    await upsertTeamGrant();
    for (const tpl of templates) await upsertPolicy(tpl, "shadow");
    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/lex.json", "--port", String(LEX_PORTS.proxy), "--facet", FACET, "--upstream", `lex=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);

    const shCreate = await callProxy("PUT", `/api/admin/plans/${PLAN_CODE}`, { role: "operator", body: planBody("Shadow Initial") });
    record(LEX_ACCEPTANCE_CHECKS[0], shCreate.status === 200 && shCreate.verdict === "allow" && shCreate.mode === "shadow" && shCreate.json?.plan?.name === "Shadow Initial", `status=${shCreate.status} verdict=${shCreate.verdict} mode=${shCreate.mode} name=${shCreate.json?.plan?.name}`);

    const shRead = await callProxy("GET", "/api/admin/plans", { role: "viewer" });
    const shPlans = shRead.json?.plans || [];
    record(LEX_ACCEPTANCE_CHECKS[1], shRead.status === 200 && shRead.verdict === "allow" && shRead.mode === "shadow" && shPlans.some((p) => p.code === PLAN_CODE), `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode} count=${shPlans.length}`);

    const shBlk = await callProxy("PUT", `/api/admin/plans/${PLAN_CODE}`, { role: "viewer", body: planBody("Shadow Blocked") });
    const shBlockedName = await upstreamPlanName(PLAN_CODE);
    record(LEX_ACCEPTANCE_CHECKS[2], shBlk.status === 200 && /deny/.test(shBlk.verdict || "") && shBlk.mode === "shadow" && shBlockedName === "Shadow Blocked", `status=${shBlk.status} verdict=${shBlk.verdict} mode=${shBlk.mode} upstreamName=${shBlockedName}`);

    const shOp = await callProxy("PUT", `/api/admin/plans/${PLAN_CODE}`, { role: "operator", body: planBody("Shadow Operator") });
    const shOpName = await upstreamPlanName(PLAN_CODE);
    record(LEX_ACCEPTANCE_CHECKS[3], shOp.status === 200 && shOp.verdict === "allow" && shOp.mode === "shadow" && shOp.json?.plan?.name === "Shadow Operator" && shOpName === "Shadow Operator", `status=${shOp.status} verdict=${shOp.verdict} mode=${shOp.mode} upstreamName=${shOpName}`);

    // 4) 切 enforce：策略 mode 改 enforce、重启代理按清单 enforce 档
    await stopService(proxy);
    proxy = null;
    for (const tpl of templates) await upsertPolicy(tpl, "enforce");
    const live = await listPolicies();
    const coreIds = new Set(templates.map((t) => t.id));
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(LEX_ACCEPTANCE_CHECKS[4], activeCore.length === LEX_CORE_POLICY_COUNT, `active-core=${activeCore.length}/${LEX_CORE_POLICY_COUNT} template=${templates.length}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/lex.json", "--port", String(LEX_PORTS.proxy), "--facet", FACET, "--upstream", `lex=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    const enRead = await callProxy("GET", "/api/admin/plans", { role: "viewer" });
    const enPlans = enRead.json?.plans || [];
    const enPilot = enPlans.find((p) => p.code === PLAN_CODE);
    record(LEX_ACCEPTANCE_CHECKS[5], enRead.status === 200 && enRead.verdict === "allow" && enRead.mode === "enforce" && enPilot?.name === "Shadow Operator", `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode} name=${enPilot?.name}`);

    const enBlk = await callProxy("PUT", `/api/admin/plans/${PLAN_CODE}`, { role: "viewer", body: planBody("Enforce Blocked") });
    record(LEX_ACCEPTANCE_CHECKS[6], enBlk.status === 403 && /"code":"RBAC_DENIED"/.test(enBlk.text) && /"mode":"enforce"/.test(enBlk.text), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"}`);

    const afterDenyName = await upstreamPlanName(PLAN_CODE);
    record(LEX_ACCEPTANCE_CHECKS[7], afterDenyName === "Shadow Operator", `upstreamName=${afterDenyName}`);

    const enOp = await callProxy("PUT", `/api/admin/plans/${PLAN_CODE}`, { role: "operator", body: planBody("Enforce OK") });
    record(LEX_ACCEPTANCE_CHECKS[8], enOp.status === 200 && enOp.verdict === "allow" && enOp.mode === "enforce" && enOp.json?.plan?.name === "Enforce OK", `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode} name=${enOp.json?.plan?.name}`);

    const enPersisted = await upstreamPlanName(PLAN_CODE);
    record(LEX_ACCEPTANCE_CHECKS[9], enPersisted === "Enforce OK", `upstreamName=${enPersisted}`);

    const noAuth = await callProxy("GET", "/api/admin/plans");
    record(LEX_ACCEPTANCE_CHECKS[10], noAuth.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    // 两层鉴权正交：RBAC 凭证有效但缺 X-Admin-Token → RBAC 放行到上游，由 lex 自身管理鉴权 401。
    const noAdmin = await callProxy("GET", "/api/admin/plans", { role: "operator", adminToken: null });
    record(LEX_ACCEPTANCE_CHECKS[11], noAdmin.status === 401 && noAdmin.verdict === "allow" && noAdmin.mode === "enforce" && /admin credentials required/.test(noAdmin.text), `status=${noAdmin.status} verdict=${noAdmin.verdict} mode=${noAdmin.mode} body=${noAdmin.text.replace(/\s+/g, " ").slice(0, 110)}`);

    const revoke = await fetch(`${FACET}/api/rbac/policies/${LEX_VIEWER_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", "/api/admin/plans", { role: "viewer" });
    record(LEX_ACCEPTANCE_CHECKS[12], revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text), `revoke=${revoke.status} status=${afterRevoke.status} code=${/"code":"([^"]+)"/.exec(afterRevoke.text)?.[1] || "-"}`);

    const viewerTpl = templates.find((t) => t.id === LEX_VIEWER_POLICY_ID);
    await upsertPolicy(viewerTpl, "enforce");
    const afterRestore = await callProxy("GET", "/api/admin/plans", { role: "viewer" });
    record(LEX_ACCEPTANCE_CHECKS[13], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce", `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode}`);
  } finally {
    for (const child of children.reverse()) await stopService(child);
    try {
      await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
    } catch (e) { console.warn(`隔离 schema 清理告警：${e.message}`); }
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`LEX_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runLexAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`LEX_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}