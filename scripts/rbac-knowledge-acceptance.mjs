#!/usr/bin/env node
// knowledge 知识库 fd-knowledge enforce 验收（us-rbac-knowledge-enforce A1/A2，可真跑复验）
//
// 起真实依赖：
//   · 真实 fd-knowledge（Node/Express，零依赖 node:sqlite，默认 8104，空知识包隔离目录）
//   · 独立 Facet 裁决点（默认 3168，策略读写面落 tide 库内隔离 schema knowledge_acceptance）
//   · rbac-proxy（默认 3195，rbac/services/knowledge.json 清单 enforce）
// 验证链路：
//   1) 落库团队授权 knowledge-acceptance + viewer(23)/operator(47)/admin(52) 共 122 条核心角色策略
//      （岗位声明带团队前缀，满足岗位 ⊆ 团队保存期校验；隔离 schema 不污染共享策略），先 shadow 再 enforce
//   2) shadow：viewer GET /api/knowledge/health 200 allow；viewer POST /api/knowledge/pages
//      转发上游 201 + verdict=deny mode=shadow（落 shadow-blocked-know）；
//      operator POST 201 allow（落 shadow-allowed-know），真实新增后共 2 页
//   3) enforce：viewer GET health 200 allow（conceptCount=2）；viewer POST pages 403 RBAC_DENIED
//      且再读仍 2 页无 enforce-blocked-know；operator POST 201（enforce-allowed-know）且再读 3 页；
//      无 RBAC 凭证 401；撤销 knowledge-viewer-get-api-knowledge-health 下一 GET 403、
//      恢复同 ID 下一 GET 200
//
// 用法：
//   node scripts/rbac-knowledge-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、KNOWLEDGE_UPSTREAM_PORT / KNOWLEDGE_FACET_PORT / KNOWLEDGE_PROXY_PORT、
//   KNOWLEDGE_STACK_DIR、RBAC_IDENTITY_SECRET、KNOWLEDGE_PLATFORM_PG_URI、KNOWLEDGE_POLICY_PG_URI

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.KNOWLEDGE_STACK_DIR || "/tmp/rbac-knowledge-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const POLICY_DB_BASE = process.env.KNOWLEDGE_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide";
const RBAC_SCHEMA = "knowledge_acceptance";
const RBAC_TEAM = "knowledge-acceptance";

export const KNOWLEDGE_DEFAULT_PORTS = Object.freeze({ upstream: 8104, facet: 3168, proxy: 3195 });
export const KNOWLEDGE_PORTS = Object.freeze({
  upstream: Number(process.env.KNOWLEDGE_UPSTREAM_PORT || KNOWLEDGE_DEFAULT_PORTS.upstream),
  facet: Number(process.env.KNOWLEDGE_FACET_PORT || KNOWLEDGE_DEFAULT_PORTS.facet),
  proxy: Number(process.env.KNOWLEDGE_PROXY_PORT || KNOWLEDGE_DEFAULT_PORTS.proxy),
});
export const KNOWLEDGE_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const KNOWLEDGE_CORE_POLICY_COUNT = 122;
export const KNOWLEDGE_CORE_POLICY_BY_ROLE = Object.freeze({ viewer: 23, operator: 47, admin: 52 });
export const KNOWLEDGE_VIEWER_READ_POLICY_ID = "knowledge-viewer-get-api-knowledge-health";
export const KNOWLEDGE_OPERATOR_WRITE_POLICY_ID = "knowledge-operator-post-api-knowledge-pages";
export const KNOWLEDGE_SHADOW_BLOCKED_PAGE_ID = "shadow-blocked-know";
export const KNOWLEDGE_SHADOW_ALLOWED_PAGE_ID = "shadow-allowed-know";
export const KNOWLEDGE_ENFORCE_BLOCKED_PAGE_ID = "enforce-blocked-know";
export const KNOWLEDGE_ENFORCE_ALLOWED_PAGE_ID = "enforce-allowed-know";
export const KNOWLEDGE_ACCEPTANCE_CHECKS = Object.freeze([
  "shadow viewer GET /api/knowledge/health 200 allow",
  "shadow viewer POST /api/knowledge/pages 201 verdict=deny mode=shadow",
  "shadow operator POST /api/knowledge/pages 201 verdict=allow mode=shadow",
  "shadow 页面真实新增 pages=2",
  "enforce 122 条核心角色策略落库",
  "enforce viewer GET /api/knowledge/health 200 allow conceptCount=2",
  "enforce viewer POST /api/knowledge/pages 403 RBAC_DENIED",
  "enforce viewer 被拒后 pages 仍 2 页且无 enforce-blocked-know",
  "enforce operator POST /api/knowledge/pages 201 enforce-allowed-know",
  "enforce operator 写入后 pages 3 页",
  "enforce 无 RBAC 凭证 GET /api/knowledge/health 401",
  "enforce 撤销 viewer 读策略即拒 403",
  "enforce 恢复 viewer 读策略即放行 200",
]);

const FACET = `http://127.0.0.1:${KNOWLEDGE_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${KNOWLEDGE_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${KNOWLEDGE_PORTS.upstream}`;
const HEALTH_PATH = "/api/knowledge/health";
const PAGES_PATH = "/api/knowledge/pages";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 本地验收用隔离 SQLite 数据根；不继承宿主壳里的共享 PG 变量（需要 PG 的 Facet 显式传连接）。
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
      const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) });
      if (res.status < 500) return res.status;
      lastErr = `status=${res.status}`;
    } catch (e) { lastErr = e.message; }
    await sleep(300);
  }
  throw new Error(`${label} 未就绪（${url}）：${lastErr}`);
}

function corePolicyTemplates() {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "knowledge", "--json"], { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`plan 失败：${out.stderr || out.stdout}`);
  const plan = JSON.parse(out.stdout);
  return (plan.policyTemplates || []).filter((t) => KNOWLEDGE_CORE_ROLES.includes(t.role));
}

async function postPolicy(policy) {
  const res = await fetch(`${FACET}/api/rbac/policies`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(policy),
  });
  if (!res.ok) throw new Error(`策略落库失败 ${policy.id}: ${res.status} ${await res.text()}`);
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

function tokenFor(role) {
  return signIdentity({ kind: "agent", id: `knowledge-acceptance-${role}`, teamId: RBAC_TEAM, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "knowledge", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, body = null } = {}) {
  const headers = {};
  if (role) headers["x-rbac-identity"] = tokenFor(role);
  let payload;
  if (body !== null) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  // 代理转发前瞬时 503（RBAC_UNAVAILABLE，无 x-rbac-verdict）做有限重试；真实 403 RBAC_DENIED 不重试。
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch(`${PROXY}${pathname}`, { method, headers, body: payload, redirect: "manual" });
    const text = await res.text();
    if (res.status === 503 && !res.headers.get("x-rbac-verdict") && /RBAC_UNAVAILABLE/.test(text) && attempt < 20) {
      await sleep(250);
      continue;
    }
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, text, json, verdict: res.headers.get("x-rbac-verdict"), mode: res.headers.get("x-rbac-mode") };
  }
}

const pageIds = (r) => (r.json?.pages || []).map((p) => p.id);
const denied = (r) => r.status === 403 && /"code":"RBAC_DENIED"/.test(r.text) && /"mode":"enforce"/.test(r.text);

export async function runKnowledgeAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 端口与本地依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-knowledge");
  const cliEntry = path.join(upstreamDir, "src/cli.js");
  if (!fs.existsSync(cliEntry)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（src/cli.js）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  fs.mkdirSync(path.join(STACK, "knowledge"), { recursive: true });
  // 策略落 tide 库内独立 schema，避免污染共享策略；结束时 drop。
  await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
  await rbacSchemaQuery(`CREATE SCHEMA ${RBAC_SCHEMA}`);

  const templates = corePolicyTemplates();
  const byRole = {};
  for (const t of templates) byRole[t.role] = (byRole[t.role] || 0) + 1;
  if (templates.length !== KNOWLEDGE_CORE_POLICY_COUNT || JSON.stringify(byRole) !== JSON.stringify(KNOWLEDGE_CORE_POLICY_BY_ROLE)) {
    throw new Error(`knowledge 核心角色策略模板应为 ${KNOWLEDGE_CORE_POLICY_COUNT} 条（${JSON.stringify(KNOWLEDGE_CORE_POLICY_BY_ROLE)}），实际 ${templates.length} 条（${JSON.stringify(byRole)}）`);
  }
  if (!templates.some((t) => t.id === KNOWLEDGE_VIEWER_READ_POLICY_ID)) throw new Error(`缺少 viewer 读策略模板 ${KNOWLEDGE_VIEWER_READ_POLICY_ID}`);
  if (!templates.some((t) => t.id === KNOWLEDGE_OPERATOR_WRITE_POLICY_ID)) throw new Error(`缺少 operator 写策略模板 ${KNOWLEDGE_OPERATOR_WRITE_POLICY_ID}`);

  let facet = null;
  let proxy = null;
  try {
    // 1) 真实上游：fd-knowledge（Node/Express，零依赖 node:sqlite，空知识包起步）
    const upstream = spawnService("upstream", [process.execPath, "src/cli.js", "serve", "--port", String(KNOWLEDGE_PORTS.upstream), "--data-dir", path.join(STACK, "knowledge")], upstreamDir, {});
    children.push(upstream);
    await waitUp(`${UPSTREAM}${HEALTH_PATH}`, 30000, "fd-knowledge 上游");
    console.log(`READY upstream ${UPSTREAM} (src/cli.js serve, data-dir ${path.join(STACK, "knowledge")})`);

    // 2) 独立 Facet 裁决点（RBAC 策略面落 tide 库内隔离 schema knowledge_acceptance；platform bootstrap 走 facet 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(KNOWLEDGE_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.KNOWLEDGE_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: schemaPgUrl(),
      BENCH_KERNEL_DISCOVER: "0",
      RBAC_IDENTITY_SECRET: SECRET,
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET}`);

    // 3) 落库团队授权 + 122 条核心策略（先 shadow 档）并起 shadow 代理
    await upsertTeamGrant();
    for (const tpl of templates) await upsertPolicy(tpl, "shadow");
    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/knowledge.json", "--port", String(KNOWLEDGE_PORTS.proxy), "--facet", FACET, "--upstream", `knowledge=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);

    const shRead = await callProxy("GET", HEALTH_PATH, { role: "viewer" });
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[0], shRead.status === 200 && shRead.verdict === "allow" && shRead.mode === "shadow" && shRead.json?.conceptCount === 0, `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode} conceptCount=${shRead.json?.conceptCount}`);

    const shBlk = await callProxy("POST", PAGES_PATH, { role: "viewer", body: { id: KNOWLEDGE_SHADOW_BLOCKED_PAGE_ID, title: "Shadow Blocked", type: "Note", body: "shadow-blocked body" } });
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[1], shBlk.status === 201 && shBlk.verdict === "deny" && shBlk.mode === "shadow" && shBlk.json?.page?.id === KNOWLEDGE_SHADOW_BLOCKED_PAGE_ID, `status=${shBlk.status} verdict=${shBlk.verdict} mode=${shBlk.mode} id=${shBlk.json?.page?.id}`);

    const shOp = await callProxy("POST", PAGES_PATH, { role: "operator", body: { id: KNOWLEDGE_SHADOW_ALLOWED_PAGE_ID, title: "Shadow Allowed", type: "Note", body: "shadow-allowed body" } });
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[2], shOp.status === 201 && shOp.verdict === "allow" && shOp.mode === "shadow" && shOp.json?.page?.id === KNOWLEDGE_SHADOW_ALLOWED_PAGE_ID, `status=${shOp.status} verdict=${shOp.verdict} mode=${shOp.mode} id=${shOp.json?.page?.id}`);

    const shPages = await callProxy("GET", PAGES_PATH, { role: "viewer" });
    const shIds = pageIds(shPages);
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[3], shPages.status === 200 && shIds.length === 2 && shIds.includes(KNOWLEDGE_SHADOW_BLOCKED_PAGE_ID) && shIds.includes(KNOWLEDGE_SHADOW_ALLOWED_PAGE_ID), `status=${shPages.status} pages=${shIds.length} ids=${shIds.join(",")}`);

    // 4) 切 enforce：策略 mode 改 enforce、重启代理按清单 enforce 档
    await stopService(proxy);
    proxy = null;
    for (const tpl of templates) await upsertPolicy(tpl, "enforce");
    const live = await listPolicies();
    const coreIds = new Set(templates.map((t) => t.id));
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[4], activeCore.length === KNOWLEDGE_CORE_POLICY_COUNT, `active-core=${activeCore.length}/${KNOWLEDGE_CORE_POLICY_COUNT} byRole=${JSON.stringify(byRole)}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/knowledge.json", "--port", String(KNOWLEDGE_PORTS.proxy), "--facet", FACET, "--upstream", `knowledge=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    const enRead = await callProxy("GET", HEALTH_PATH, { role: "viewer" });
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[5], enRead.status === 200 && enRead.verdict === "allow" && enRead.mode === "enforce" && enRead.json?.conceptCount === 2, `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode} conceptCount=${enRead.json?.conceptCount}`);

    const enBlk = await callProxy("POST", PAGES_PATH, { role: "viewer", body: { id: KNOWLEDGE_ENFORCE_BLOCKED_PAGE_ID, title: "Enforce Blocked", type: "Note", body: "enforce-blocked body" } });
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[6], denied(enBlk), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"} verdict=${enBlk.verdict} mode=${enBlk.mode}`);

    const pagesAfterBlk = await callProxy("GET", PAGES_PATH, { role: "viewer" });
    const blkIds = pageIds(pagesAfterBlk);
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[7], pagesAfterBlk.status === 200 && blkIds.length === 2 && !blkIds.includes(KNOWLEDGE_ENFORCE_BLOCKED_PAGE_ID), `status=${pagesAfterBlk.status} pages=${blkIds.length} ids=${blkIds.join(",")}`);

    const enOp = await callProxy("POST", PAGES_PATH, { role: "operator", body: { id: KNOWLEDGE_ENFORCE_ALLOWED_PAGE_ID, title: "Enforce Allowed", type: "Note", body: "enforce-allowed body" } });
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[8], enOp.status === 201 && enOp.verdict === "allow" && enOp.mode === "enforce" && enOp.json?.page?.id === KNOWLEDGE_ENFORCE_ALLOWED_PAGE_ID, `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode} id=${enOp.json?.page?.id}`);

    const pagesAfterOp = await callProxy("GET", PAGES_PATH, { role: "viewer" });
    const opIds = pageIds(pagesAfterOp);
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[9], pagesAfterOp.status === 200 && opIds.length === 3 && opIds.includes(KNOWLEDGE_ENFORCE_ALLOWED_PAGE_ID), `status=${pagesAfterOp.status} pages=${opIds.length} ids=${opIds.join(",")}`);

    const noAuth = await callProxy("GET", HEALTH_PATH);
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[10], noAuth.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    const revoke = await fetch(`${FACET}/api/rbac/policies/${KNOWLEDGE_VIEWER_READ_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", HEALTH_PATH, { role: "viewer" });
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[11], revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text), `revoke=${revoke.status} status=${afterRevoke.status} verdict=${afterRevoke.verdict}`);

    const viewerTpl = templates.find((t) => t.id === KNOWLEDGE_VIEWER_READ_POLICY_ID);
    await upsertPolicy(viewerTpl, "enforce");
    const afterRestore = await callProxy("GET", HEALTH_PATH, { role: "viewer" });
    record(KNOWLEDGE_ACCEPTANCE_CHECKS[12], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce", `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode}`);
  } finally {
    for (const child of children.reverse()) await stopService(child);
    try {
      await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
    } catch (e) { console.warn(`隔离 schema 清理告警：${e.message}`); }
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`KNOWLEDGE_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runKnowledgeAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`KNOWLEDGE_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}