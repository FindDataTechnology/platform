#!/usr/bin/env node
// 文件服务 fd-file-service 上传签名接口 enforce 验收（us-rbac-file-service-enforce A1/A2，可真跑复验）
//
// 起真实依赖：
//   · 真实 fd-file-service（FastAPI + SQLite 元数据 + S3 对象存储，默认 8128）
//     - 临时 SQLite 库（FILE_DATABASE_URL 指向 /tmp 下隔离副本，启动自动建表）
//     - 本地 S3 桩（默认 9010）仅用于启动期 ensure_bucket 建桶探活，不改变业务路径
//     - 启动不写任何业务代码改动，鉴权完全由 rbac-proxy 承担
//   · 独立 Facet 裁决点（默认 3172，策略读写面落 tide 库内隔离 schema file_service_acceptance，结束清理）
//   · rbac-proxy（默认 3208，rbac/services/file-service.json 清单 enforce）
// 验证链路：
//   1) 落库 viewer(5)/operator(9)/admin(10) 共 24 条核心角色策略，先 shadow 再 enforce
//   2) shadow：viewer GET /files?owner=user_a 200 allow；viewer POST /files/upload-url
//      转发上游且 200 + x-rbac-verdict=deny、x-rbac-mode=shadow，SQLite file_assets
//      真实多出 shadow-blocked.txt；operator POST 200 allow 落 shadow-allowed.txt（共 2 行）
//   3) enforce：viewer GET 200 allow；viewer POST 403 RBAC_DENIED 且 file_assets 仍 2 行、
//      无 enforce-blocked.txt；operator POST 200 allow 落 enforce-allowed.txt（共 3 行）；
//      无 RBAC 凭证 GET 401 RBAC_IDENTITY_REQUIRED；撤销 file-service-viewer-get-files
//      下一 GET 403、恢复同 ID 下一 GET 200
//
// 用法：
//   node scripts/rbac-file-service-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、FILE_SERVICE_UPSTREAM_PORT / FILE_SERVICE_FACET_PORT /
//   FILE_SERVICE_PROXY_PORT / FILE_SERVICE_S3_PORT、FILE_SERVICE_STACK_DIR、RBAC_IDENTITY_SECRET、
//   FILE_SERVICE_PLATFORM_PG_URI、FILE_SERVICE_POLICY_PG_URI

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.FILE_SERVICE_STACK_DIR || "/tmp/rbac-file-service-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const OWNER = "user_a";
const S3_BUCKET = "fd-file";
const POLICY_DB_BASE = process.env.FILE_SERVICE_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide";
const RBAC_SCHEMA = "file_service_acceptance";
const RBAC_TEAM = "file-service-acceptance";

export const FILE_SERVICE_DEFAULT_PORTS = Object.freeze({ upstream: 8128, facet: 3172, proxy: 3208, s3: 9010 });
export const FILE_SERVICE_PORTS = Object.freeze({
  upstream: Number(process.env.FILE_SERVICE_UPSTREAM_PORT || FILE_SERVICE_DEFAULT_PORTS.upstream),
  facet: Number(process.env.FILE_SERVICE_FACET_PORT || FILE_SERVICE_DEFAULT_PORTS.facet),
  proxy: Number(process.env.FILE_SERVICE_PROXY_PORT || FILE_SERVICE_DEFAULT_PORTS.proxy),
  s3: Number(process.env.FILE_SERVICE_S3_PORT || FILE_SERVICE_DEFAULT_PORTS.s3),
});
export const FILE_SERVICE_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const FILE_SERVICE_CORE_POLICY_COUNT = 24;
export const FILE_SERVICE_CORE_POLICY_BY_ROLE = Object.freeze({ viewer: 5, operator: 9, admin: 10 });
export const FILE_SERVICE_VIEWER_POLICY_ID = "file-service-viewer-get-files";
export const FILE_SERVICE_OPERATOR_WRITE_POLICY_ID = "file-service-operator-post-files-upload-url";
export const FILE_SERVICE_ACCEPTANCE_CHECKS = Object.freeze([
  "shadow viewer GET /files 200 allow",
  "shadow viewer POST /files/upload-url 转发且 200 verdict=deny mode=shadow",
  "shadow viewer POST 后 file_assets 真实多出 shadow-blocked.txt",
  "shadow operator POST /files/upload-url 200 allow 落库 shadow-allowed.txt",
  "enforce 24 条核心角色策略落库",
  "enforce viewer GET /files 200 allow",
  "enforce viewer POST /files/upload-url 403 RBAC_DENIED",
  "enforce viewer POST 被拒后 file_assets 仍 2 行且无 enforce-blocked.txt",
  "enforce operator POST /files/upload-url 200 allow 落库 enforce-allowed.txt",
  "enforce operator POST 后 file_assets 3 行",
  "enforce 无 RBAC 凭证 GET /files 401 RBAC_IDENTITY_REQUIRED",
  "enforce 撤销 viewer 读策略即拒 403",
  "enforce 恢复 viewer 读策略即放行 200",
]);

const FACET = `http://127.0.0.1:${FILE_SERVICE_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${FILE_SERVICE_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${FILE_SERVICE_PORTS.upstream}`;
const S3_URL = `http://127.0.0.1:${FILE_SERVICE_PORTS.s3}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 本地验收用隔离 SQLite；不继承宿主壳里的共享 PG 变量（需要 PG 的 Facet 显式传连接）。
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
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "file-service", "--json"], { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`plan 失败：${out.stderr || out.stdout}`);
  const plan = JSON.parse(out.stdout);
  return { plan, templates: (plan.policyTemplates || []).filter((t) => FILE_SERVICE_CORE_ROLES.includes(t.role)) };
}

async function postPolicy(policy) {
  const res = await fetch(`${FACET}/api/rbac/policies`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(policy),
  });
  if (!res.ok) throw new Error(`策略落库失败 ${policy.id}: ${res.status} ${await res.text()}`);
}

// 岗位声明必须落在团队授权内（pkt-164 岗位继承约束）：先在隔离 schema 落一条覆盖全动作的团队授权。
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
  return signIdentity({ kind: "agent", id: `file-service-acceptance-${role}`, teamId: RBAC_TEAM, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "file-service", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, body = undefined } = {}) {
  const headers = {};
  if (role) headers["x-rbac-identity"] = tokenFor(role);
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

function uploadBody(filename) {
  const sha256 = crypto.createHash("sha256").update(filename).digest("hex");
  return { owner: OWNER, size: 16, mime: "text/plain", sha256, filename };
}

function readFileAssets(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare("SELECT file_id, owner, filename FROM file_assets ORDER BY created_at").all();
  } finally {
    db.close();
  }
}

function startS3Stub(port) {
  const probe = { head: 0, create: 0, other: 0, created: false };
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url || "/", "http://s3.local").pathname;
    if (req.method === "HEAD") {
      probe.head++;
      const exists = probe.created && pathname === `/${S3_BUCKET}`;
      res.writeHead(exists ? 200 : 404, { "x-amz-bucket-region": "us-east-1" });
      res.end();
      return;
    }
    if (req.method === "PUT" && pathname === `/${S3_BUCKET}`) {
      probe.create++;
      probe.created = true;
      res.writeHead(200, { "content-type": "application/xml" });
      res.end("");
      return;
    }
    probe.other++;
    res.writeHead(200, { "content-type": "application/xml" });
    res.end("");
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve({ server, probe }));
  });
}

const denied = (r) => r.status === 403 && /"code":"RBAC_DENIED"/.test(r.text) && /"mode":"enforce"/.test(r.text);

export async function runFileServiceAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 端口与本地依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-file-service");
  const uvicorn = path.join(upstreamDir, ".venv/bin/uvicorn");
  if (!fs.existsSync(path.join(upstreamDir, "fd_file_service/app.py")) || !fs.existsSync(uvicorn)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（fd_file_service/app.py 或 .venv/bin/uvicorn）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  const fileDir = path.join(STACK, "file");
  fs.mkdirSync(fileDir, { recursive: true });
  const dbPath = path.join(fileDir, "file.db");
  const dbUrl = `sqlite:///${dbPath}`;
  // 策略落 tide 库内独立 schema，避免污染共享策略；结束时 drop。
  await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
  await rbacSchemaQuery(`CREATE SCHEMA ${RBAC_SCHEMA}`);

  const { plan, templates } = corePolicyTemplates();
  const byRole = {};
  for (const t of templates) byRole[t.role] = (byRole[t.role] || 0) + 1;
  if (plan.actions.length !== 10 || templates.length !== FILE_SERVICE_CORE_POLICY_COUNT || JSON.stringify(byRole) !== JSON.stringify(FILE_SERVICE_CORE_POLICY_BY_ROLE)) {
    throw new Error(`file-service 清单应为 10 动作 / ${FILE_SERVICE_CORE_POLICY_COUNT} 条核心策略（${JSON.stringify(FILE_SERVICE_CORE_POLICY_BY_ROLE)}），实际 actions=${plan.actions.length} templates=${templates.length}（${JSON.stringify(byRole)}）`);
  }
  if (!templates.some((t) => t.id === FILE_SERVICE_VIEWER_POLICY_ID)) throw new Error(`缺少 viewer 读策略模板 ${FILE_SERVICE_VIEWER_POLICY_ID}`);
  if (!templates.some((t) => t.id === FILE_SERVICE_OPERATOR_WRITE_POLICY_ID)) throw new Error(`缺少 operator 写策略模板 ${FILE_SERVICE_OPERATOR_WRITE_POLICY_ID}`);

  let facet = null;
  let proxy = null;
  let s3 = null;
  try {
    // 1) 本地 S3 桩（只做启动期建桶探活）+ 真实 fd-file-service（FastAPI + 临时 SQLite）
    s3 = await startS3Stub(FILE_SERVICE_PORTS.s3);
    console.log(`READY s3-stub ${S3_URL} bucket=${S3_BUCKET}`);

    const upstream = spawnService("upstream", [uvicorn, "fd_file_service.app:app", "--host", "127.0.0.1", "--port", String(FILE_SERVICE_PORTS.upstream)], fileDir, {
      PYTHONPATH: upstreamDir,
      FILE_DATABASE_URL: dbUrl,
      FILE_S3_ENDPOINT: S3_URL,
      FILE_S3_ACCESS_KEY: "local",
      FILE_S3_SECRET_KEY: "local-secret",
    });
    children.push(upstream);
    await waitUp(`${UPSTREAM}/health`, 45000, "fd-file-service 上游");
    const upstreamLog = fs.readFileSync(path.join(LOG_DIR, "upstream.log"), "utf8");
    console.log(`READY upstream ${UPSTREAM} (fd-file-service sqlite=${dbPath}) s3_probe=head:${s3.probe.head},create:${s3.probe.create} ensure=${/bucket .*: created/.test(upstreamLog) ? "created" : /exists/.test(upstreamLog) ? "exists" : "failed"}`);

    // 2) 独立 Facet 裁决点（RBAC 策略面落 tide 库内隔离 schema；platform bootstrap 走 facet 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(FILE_SERVICE_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.FILE_SERVICE_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: schemaPgUrl(),
      RBAC_IDENTITY_SECRET: SECRET,
      BENCH_KERNEL_DISCOVER: "0",
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET} schema=${RBAC_SCHEMA}`);

    // 3) 落库团队授权 + 24 条核心策略（先 shadow 档）并起 shadow 代理
    await upsertTeamGrant();
    for (const tpl of templates) await upsertPolicy(tpl, "shadow");
    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/file-service.json", "--port", String(FILE_SERVICE_PORTS.proxy), "--facet", FACET, "--upstream", `file-service=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);

    const filesPath = `/files?owner=${OWNER}`;
    const initialRows = readFileAssets(dbPath);
    console.log(`READY sqlite file_assets initial=${initialRows.length}`);

    // shadow 读写
    const shRead = await callProxy("GET", filesPath, { role: "viewer" });
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[0], shRead.status === 200 && shRead.verdict === "allow" && shRead.mode === "shadow", `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode}`);

    const shBlk = await callProxy("POST", "/files/upload-url", { role: "viewer", body: uploadBody("shadow-blocked.txt") });
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[1], shBlk.status === 200 && /deny/.test(shBlk.verdict || "") && shBlk.mode === "shadow" && typeof shBlk.json?.file_id === "string" && shBlk.json?.dedup === false, `status=${shBlk.status} verdict=${shBlk.verdict} mode=${shBlk.mode} file_id=${shBlk.json?.file_id ? "yes" : "-"}`);

    const rowsAfterShBlk = readFileAssets(dbPath);
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[2], rowsAfterShBlk.length === 1 && rowsAfterShBlk.some((r) => r.filename === "shadow-blocked.txt"), `rows=${rowsAfterShBlk.length} names=${rowsAfterShBlk.map((r) => r.filename).join(",") || "-"}`);

    const shOp = await callProxy("POST", "/files/upload-url", { role: "operator", body: uploadBody("shadow-allowed.txt") });
    const rowsAfterShOp = readFileAssets(dbPath);
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[3], shOp.status === 200 && shOp.verdict === "allow" && shOp.mode === "shadow" && rowsAfterShOp.length === 2 && rowsAfterShOp.some((r) => r.filename === "shadow-allowed.txt"), `status=${shOp.status} verdict=${shOp.verdict} mode=${shOp.mode} rows=${rowsAfterShOp.length} names=${rowsAfterShOp.map((r) => r.filename).join(",")}`);

    // 4) 切 enforce：策略 mode 改 enforce、重启代理按清单 enforce 档（identity.require=true 由清单强制）
    await stopService(proxy);
    proxy = null;
    for (const tpl of templates) await upsertPolicy(tpl, "enforce");
    const live = await listPolicies();
    const coreIds = new Set(templates.map((t) => t.id));
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[4], activeCore.length === FILE_SERVICE_CORE_POLICY_COUNT, `active-core=${activeCore.length}/${FILE_SERVICE_CORE_POLICY_COUNT} byRole=${JSON.stringify(byRole)}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/file-service.json", "--port", String(FILE_SERVICE_PORTS.proxy), "--facet", FACET, "--upstream", `file-service=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    const enRead = await callProxy("GET", filesPath, { role: "viewer" });
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[5], enRead.status === 200 && enRead.verdict === "allow" && enRead.mode === "enforce", `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode}`);

    const enBlk = await callProxy("POST", "/files/upload-url", { role: "viewer", body: uploadBody("enforce-blocked.txt") });
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[6], denied(enBlk), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"} verdict=${enBlk.verdict}`);

    const rowsAfterEnBlk = readFileAssets(dbPath);
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[7], rowsAfterEnBlk.length === 2 && !rowsAfterEnBlk.some((r) => r.filename === "enforce-blocked.txt"), `rows=${rowsAfterEnBlk.length} names=${rowsAfterEnBlk.map((r) => r.filename).join(",")}`);

    const enOp = await callProxy("POST", "/files/upload-url", { role: "operator", body: uploadBody("enforce-allowed.txt") });
    const rowsAfterEnOp = readFileAssets(dbPath);
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[8], enOp.status === 200 && enOp.verdict === "allow" && enOp.mode === "enforce" && rowsAfterEnOp.some((r) => r.filename === "enforce-allowed.txt"), `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode} file_id=${enOp.json?.file_id ? "yes" : "-"}`);
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[9], rowsAfterEnOp.length === 3, `rows=${rowsAfterEnOp.length} names=${rowsAfterEnOp.map((r) => r.filename).join(",")}`);

    const noAuth = await callProxy("GET", filesPath);
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[10], noAuth.status === 401 && /RBAC_IDENTITY_REQUIRED/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 130)}`);

    const revoke = await fetch(`${FACET}/api/rbac/policies/${FILE_SERVICE_VIEWER_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", filesPath, { role: "viewer" });
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[11], revoke.ok && denied(afterRevoke), `revoke=${revoke.status} status=${afterRevoke.status} verdict=${afterRevoke.verdict}`);

    const viewerTpl = templates.find((t) => t.id === FILE_SERVICE_VIEWER_POLICY_ID);
    await upsertPolicy(viewerTpl, "enforce");
    const afterRestore = await callProxy("GET", filesPath, { role: "viewer" });
    record(FILE_SERVICE_ACCEPTANCE_CHECKS[12], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce", `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode}`);
  } finally {
    for (const child of children.reverse()) await stopService(child);
    if (s3) {
      try { s3.server.closeAllConnections?.(); } catch {}
      await new Promise((resolve) => s3.server.close(() => resolve()));
    }
    try {
      await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
    } catch (e) { console.warn(`隔离 schema 清理告警：${e.message}`); }
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`FILE_SERVICE_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runFileServiceAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`FILE_SERVICE_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}