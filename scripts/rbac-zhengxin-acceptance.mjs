#!/usr/bin/env node
// zhengxin 政心个人层状态写接口 enforce 验收（us-rbac-zhengxin-enforce A1/A2，可真跑复验）
//
// 起真实依赖：
//   · 真实 fd-zhengxin（FastAPI + 临时个人层 SQLite + 业务 Bearer dev token，默认 8106）
//   · 独立 Facet 裁决点（默认 3182，策略读写面落 tide 库内隔离 schema zhengxin_acceptance）
//   · rbac-proxy（默认 3197，rbac/services/zhengxin.json 清单 enforce）
// 验证链路：
//   1) 落库团队授权 + viewer(10)/operator(20)/admin(21) 共 51 条核心角色策略（岗位声明带团队前缀，
//      满足「岗位 ⊆ 团队」保存期校验；隔离 schema 不污染共享策略），先 shadow 再 enforce
//   2) shadow：viewer GET /api/v1/me 200 allow；viewer PUT /api/v1/judgment/prefs 转发上游
//      200 + x-rbac-verdict=deny、x-rbac-mode=shadow 且偏好真实变更（statistical=false）；
//      operator PUT 200 allow 且 personal=false
//   3) enforce：viewer GET me 200 allow；viewer PUT prefs 403 RBAC_DENIED 且再查偏好不变；
//      operator PUT prefs 200 allow 且再查偏好更新（personal=true）；无 RBAC 凭证 401
//      RBAC_IDENTITY_REQUIRED；撤销 zhengxin-viewer-get-api-v1-me 即拒 403、恢复同 ID 即放行
//      200；RBAC 放行但缺业务 Bearer 时上游仍 401（身份层与业务鉴权正交）
//
// 用法：
//   node scripts/rbac-zhengxin-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、ZHENGXIN_UPSTREAM_PORT / ZHENGXIN_FACET_PORT / ZHENGXIN_PROXY_PORT、
//   ZHENGXIN_STACK_DIR、RBAC_IDENTITY_SECRET、ZHENGXIN_PLATFORM_PG_URI、ZHENGXIN_POLICY_PG_URI

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.ZHENGXIN_STACK_DIR || "/tmp/rbac-zhengxin-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const BUSINESS_TOKEN = "token1";
const POLICY_DB_BASE = process.env.ZHENGXIN_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide";
const RBAC_SCHEMA = "zhengxin_acceptance";
const RBAC_TEAM = "zhengxin-acceptance";
const ME_PATH = "/api/v1/me";
const PREFS_PATH = "/api/v1/judgment/prefs";

export const ZHENGXIN_DEFAULT_PORTS = Object.freeze({ upstream: 8106, facet: 3182, proxy: 3197 });
export const ZHENGXIN_PORTS = Object.freeze({
  upstream: Number(process.env.ZHENGXIN_UPSTREAM_PORT || ZHENGXIN_DEFAULT_PORTS.upstream),
  facet: Number(process.env.ZHENGXIN_FACET_PORT || ZHENGXIN_DEFAULT_PORTS.facet),
  proxy: Number(process.env.ZHENGXIN_PROXY_PORT || ZHENGXIN_DEFAULT_PORTS.proxy),
});
export const ZHENGXIN_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const ZHENGXIN_CORE_POLICY_COUNT = 51;
export const ZHENGXIN_CORE_POLICY_BY_ROLE = Object.freeze({ viewer: 10, operator: 20, admin: 21 });
export const ZHENGXIN_VIEWER_READ_POLICY_ID = "zhengxin-viewer-get-api-v1-me";
export const ZHENGXIN_OPERATOR_WRITE_POLICY_ID = "zhengxin-operator-put-api-v1-judgment-prefs";
export const ZHENGXIN_ACCEPTANCE_CHECKS = Object.freeze([
  "shadow viewer GET /api/v1/me 200 allow",
  "shadow viewer PUT /api/v1/judgment/prefs 200 转发 statistical=false verdict=deny mode=shadow",
  "shadow operator PUT /api/v1/judgment/prefs 200 allow personal=false",
  "enforce 51 条核心角色策略落库",
  "enforce viewer GET /api/v1/me 200 allow",
  "enforce viewer PUT /api/v1/judgment/prefs 403 RBAC_DENIED",
  "enforce viewer PUT 被拒后偏好不变（means=true）",
  "enforce operator PUT /api/v1/judgment/prefs 200 allow",
  "enforce operator PUT 后偏好更新（personal=true）",
  "enforce 无 RBAC 凭证 GET /api/v1/me 401 RBAC_IDENTITY_REQUIRED",
  "enforce 撤销 viewer 读策略即拒 403",
  "enforce 恢复 viewer 读策略即放行 200",
  "enforce RBAC 放行但缺业务 Bearer 上游仍 401（两层鉴权正交）",
]);

const FACET = `http://127.0.0.1:${ZHENGXIN_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${ZHENGXIN_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${ZHENGXIN_PORTS.upstream}`;
const ZHENGXIN_DB = path.join(STACK, "zhengxin/personal.db");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 本地验收强制 SQLite，不继承宿主壳里的共享 PG 变量（需要 PG 的 Facet 显式传连接）。
const SHARED_PG_ENV = /^(?:[A-Z0-9_]+_PG_(?:URI|DB|ROLE)|FDZX__DB|TIDE_PG_(?:HOST|PORT|USER|DATABASE))$/;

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
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "zhengxin", "--json"], { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`plan 失败：${out.stderr || out.stdout}`);
  const plan = JSON.parse(out.stdout);
  return (plan.policyTemplates || []).filter((t) => ZHENGXIN_CORE_ROLES.includes(t.role));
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
  return signIdentity({ kind: "agent", id: `zhengxin-acceptance-${role}`, teamId: RBAC_TEAM, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "zhengxin", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, body = null, businessToken = BUSINESS_TOKEN } = {}) {
  const headers = {};
  if (role) headers["x-rbac-identity"] = tokenFor(role);
  // 业务鉴权层（fd-zhengxin）仍由上游 Bearer 负责：RBAC 身份头与业务 Authorization 分开携带。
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

function prefsOf(res) {
  return res.json?.prefs ?? null;
}

export async function runZhengxinAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 端口与本地依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-zhengxin/server");
  const realUvicorn = path.join(upstreamDir, ".venv/bin/uvicorn");
  if (!fs.existsSync(path.join(upstreamDir, "fd_zhengxin_api/main.py")) || !fs.existsSync(realUvicorn)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（fd_zhengxin_api/main.py 或 .venv/bin/uvicorn）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/zhengxin.json"), "utf8"));
  if (manifest.mode !== "enforce" || manifest.rollout?.stage !== "enforce" || manifest.identity?.require !== true) {
    throw new Error(`zhengxin 清单应为 enforce / rollout.stage=enforce / identity.require=true，实际 ${manifest.mode}/${manifest.rollout?.stage}/${manifest.identity?.require}`);
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  fs.mkdirSync(path.join(STACK, "zhengxin"), { recursive: true });
  // 策略落 tide 库内独立 schema，避免污染共享策略；结束时 drop。
  await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
  await rbacSchemaQuery(`CREATE SCHEMA ${RBAC_SCHEMA}`);

  const templates = corePolicyTemplates();
  if (templates.length !== ZHENGXIN_CORE_POLICY_COUNT) throw new Error(`zhengxin 核心角色策略模板应为 ${ZHENGXIN_CORE_POLICY_COUNT} 条（viewer 10 / operator 20 / admin 21），实际 ${templates.length}`);
  const byRole = {};
  for (const t of templates) byRole[t.role] = (byRole[t.role] || 0) + 1;
  if (byRole.viewer !== 10 || byRole.operator !== 20 || byRole.admin !== 21) throw new Error(`zhengxin 核心角色策略分布不符：${JSON.stringify(byRole)}`);
  if (!templates.some((t) => t.id === ZHENGXIN_VIEWER_READ_POLICY_ID)) throw new Error(`缺少 viewer 读策略模板 ${ZHENGXIN_VIEWER_READ_POLICY_ID}`);
  if (!templates.some((t) => t.id === ZHENGXIN_OPERATOR_WRITE_POLICY_ID)) throw new Error(`缺少 operator 写策略模板 ${ZHENGXIN_OPERATOR_WRITE_POLICY_ID}`);
  if (templates.some((t) => t.id === "zhengxin-viewer-put-api-v1-judgment-prefs")) throw new Error("viewer 不应生成 preference 写策略模板");

  let facet = null;
  let proxy = null;
  try {
    // 1) 真实上游（FastAPI fd_zhengxin_api.main:app，临时个人层 SQLite + 业务 Bearer dev token）
    const upstream = spawnService("upstream", [realUvicorn, "fd_zhengxin_api.main:app", "--host", "127.0.0.1", "--port", String(ZHENGXIN_PORTS.upstream)], upstreamDir, {
      PYTHONPATH: upstreamDir,
      FDZX__DB: ZHENGXIN_DB,
      FDZX__AUTH_DEV_TOKENS: `${BUSINESS_TOKEN}=user_a`,
    });
    children.push(upstream);
    await waitUp(`${UPSTREAM}/healthz`, 45000, "zhengxin 上游");
    console.log(`READY upstream ${UPSTREAM} (fd_zhengxin_api.main:app)`);

    // 2) 独立 Facet 裁决点（RBAC 策略面落 tide 库内隔离 schema zhengxin_acceptance；platform bootstrap 走 facet 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(ZHENGXIN_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.ZHENGXIN_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: schemaPgUrl(),
      RBAC_IDENTITY_SECRET: SECRET,
      BENCH_KERNEL_DISCOVER: "0",
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET}`);

    // 3) 落库团队授权 + 51 条核心策略（先 shadow 档）并起 shadow 代理
    await upsertTeamGrant();
    for (const tpl of templates) await upsertPolicy(tpl, "shadow");
    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/zhengxin.json", "--port", String(ZHENGXIN_PORTS.proxy), "--facet", FACET, "--upstream", `zhengxin=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);

    const shRead = await callProxy("GET", ME_PATH, { role: "viewer" });
    record(ZHENGXIN_ACCEPTANCE_CHECKS[0], shRead.status === 200 && shRead.verdict === "allow" && shRead.mode === "shadow" && shRead.json?.user_id === "user_a", `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode} user_id=${shRead.json?.user_id || "-"}`);

    const shV = await callProxy("PUT", PREFS_PATH, { role: "viewer", body: { statistical: false } });
    const shVAfter = await callProxy("GET", PREFS_PATH, { role: "viewer" });
    record(ZHENGXIN_ACCEPTANCE_CHECKS[1], shV.status === 200 && /deny/.test(shV.verdict || "") && shV.mode === "shadow" && prefsOf(shV)?.statistical === false && prefsOf(shVAfter)?.statistical === false, `status=${shV.status} verdict=${shV.verdict} mode=${shV.mode} statistical=${prefsOf(shVAfter)?.statistical}`);

    const shO = await callProxy("PUT", PREFS_PATH, { role: "operator", body: { personal: false } });
    const shOAfter = await callProxy("GET", PREFS_PATH, { role: "viewer" });
    record(ZHENGXIN_ACCEPTANCE_CHECKS[2], shO.status === 200 && shO.verdict === "allow" && shO.mode === "shadow" && prefsOf(shO)?.personal === false && prefsOf(shOAfter)?.personal === false, `status=${shO.status} verdict=${shO.verdict} mode=${shO.mode} personal=${prefsOf(shOAfter)?.personal}`);

    // 4) 切 enforce：策略 mode 改 enforce、重启代理按清单 enforce 档
    await stopService(proxy);
    proxy = null;
    for (const tpl of templates) await upsertPolicy(tpl, "enforce");
    const live = await listPolicies();
    const coreIds = new Set(templates.map((t) => t.id));
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(ZHENGXIN_ACCEPTANCE_CHECKS[3], activeCore.length === ZHENGXIN_CORE_POLICY_COUNT, `active-core=${activeCore.length}/${ZHENGXIN_CORE_POLICY_COUNT} template=${templates.length}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/zhengxin.json", "--port", String(ZHENGXIN_PORTS.proxy), "--facet", FACET, "--upstream", `zhengxin=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    const enRead = await callProxy("GET", ME_PATH, { role: "viewer" });
    record(ZHENGXIN_ACCEPTANCE_CHECKS[4], enRead.status === 200 && enRead.verdict === "allow" && enRead.mode === "enforce" && enRead.json?.user_id === "user_a", `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode} user_id=${enRead.json?.user_id || "-"}`);

    const enBlk = await callProxy("PUT", PREFS_PATH, { role: "viewer", body: { means: false } });
    record(ZHENGXIN_ACCEPTANCE_CHECKS[5], enBlk.status === 403 && /"code":"RBAC_DENIED"/.test(enBlk.text) && /"mode":"enforce"/.test(enBlk.text), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"}`);

    const afterDenyPrefs = await callProxy("GET", PREFS_PATH, { role: "viewer" });
    record(ZHENGXIN_ACCEPTANCE_CHECKS[6], afterDenyPrefs.status === 200 && prefsOf(afterDenyPrefs)?.means === true && prefsOf(afterDenyPrefs)?.statistical === false, `means=${prefsOf(afterDenyPrefs)?.means} statistical=${prefsOf(afterDenyPrefs)?.statistical}`);

    const enOp = await callProxy("PUT", PREFS_PATH, { role: "operator", body: { personal: true } });
    record(ZHENGXIN_ACCEPTANCE_CHECKS[7], enOp.status === 200 && enOp.verdict === "allow" && enOp.mode === "enforce" && prefsOf(enOp)?.personal === true, `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode} personal=${prefsOf(enOp)?.personal}`);

    const afterOpPrefs = await callProxy("GET", PREFS_PATH, { role: "viewer" });
    record(ZHENGXIN_ACCEPTANCE_CHECKS[8], afterOpPrefs.status === 200 && prefsOf(afterOpPrefs)?.personal === true && prefsOf(afterOpPrefs)?.means === true, `personal=${prefsOf(afterOpPrefs)?.personal} means=${prefsOf(afterOpPrefs)?.means}`);

    const noAuth = await callProxy("GET", ME_PATH);
    record(ZHENGXIN_ACCEPTANCE_CHECKS[9], noAuth.status === 401 && /RBAC_IDENTITY_REQUIRED/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    const revoke = await fetch(`${FACET}/api/rbac/policies/${ZHENGXIN_VIEWER_READ_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", ME_PATH, { role: "viewer" });
    record(ZHENGXIN_ACCEPTANCE_CHECKS[10], revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text), `revoke=${revoke.status} status=${afterRevoke.status} code=${/"code":"([^"]+)"/.exec(afterRevoke.text)?.[1] || "-"}`);

    const viewerTpl = templates.find((t) => t.id === ZHENGXIN_VIEWER_READ_POLICY_ID);
    await upsertPolicy(viewerTpl, "enforce");
    const afterRestore = await callProxy("GET", ME_PATH, { role: "viewer" });
    record(ZHENGXIN_ACCEPTANCE_CHECKS[11], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce" && afterRestore.json?.user_id === "user_a", `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode}`);

    const noBusiness = await callProxy("GET", ME_PATH, { role: "viewer", businessToken: null });
    record(ZHENGXIN_ACCEPTANCE_CHECKS[12], noBusiness.status === 401 && /bearer token/i.test(noBusiness.text) && noBusiness.verdict === "allow", `status=${noBusiness.status} verdict=${noBusiness.verdict} body=${noBusiness.text.replace(/\s+/g, " ").slice(0, 90)}`);
  } finally {
    for (const child of children.reverse()) await stopService(child);
    try {
      await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
    } catch (e) { console.warn(`隔离 schema 清理告警：${e.message}`); }
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`ZHENGXIN_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runZhengxinAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`ZHENGXIN_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}