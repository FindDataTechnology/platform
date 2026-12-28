#!/usr/bin/env node
// wanxing Express facade enforce 验收（us-rbac-wanxing-enforce A1，可真跑复验）
//
// 起真实依赖：
//   · 真实 fd-wanxing facade（Express，默认 8143；dummy SUB2API_BASE_URL / PACKS_INTERNAL_BASE_URL，
//     WANXING_CONSOLE_TOKEN=pilot-console-token，数据根隔离在 /tmp 下）
//   · 独立 Facet 裁决点（默认 3177，策略读写面落共享 tide 库）
//   · rbac-proxy（默认 3212，rbac/services/wanxing.json 清单 enforce）
// 验证链路：
//   1) 落库 viewer(45)/operator(81)/admin(86) 共 212 条核心角色策略，先 shadow 再 enforce
//   2) shadow：viewer GET /api/wanxing/v1/status 200 allow；
//      viewer POST /api/wanxing/v1/console/collections（带控制台令牌）转发上游 403 + verdict=deny；
//      operator POST 上游 403 + verdict=allow
//   3) enforce：viewer GET 200 allow；viewer POST 403 RBAC_DENIED；
//      operator POST 越过 RBAC 到达上游控制台身份闸 403（the ops token carries no identity ——
//      缺 Logto 部署者身份）；仅带 RBAC 凭证缺控制台令牌放行到上游仍 401（两层鉴权正交）；
//      无 RBAC 凭证 401；撤销 wanxing-viewer-get-api-wanxing-v1-status 后 403、恢复后 200
//   4) 控制台写落库需要真实 Logto 部署者身份（本机无）→ 如实标注 BLOCKED(needs-environment)
//
// 用法：
//   node scripts/rbac-wanxing-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、WANXING_UPSTREAM_PORT / WANXING_FACET_PORT / WANXING_PROXY_PORT、
//   WANXING_STACK_DIR、RBAC_IDENTITY_SECRET、WANXING_PLATFORM_PG_URI、WANXING_POLICY_PG_URI、
//   WANXING_CONSOLE_TOKEN

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.WANXING_STACK_DIR || "/tmp/rbac-wanxing-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const CONSOLE_TOKEN = process.env.WANXING_CONSOLE_TOKEN || "pilot-console-token";

export const WANXING_DEFAULT_PORTS = Object.freeze({ upstream: 8143, facet: 3177, proxy: 3212 });
export const WANXING_PORTS = Object.freeze({
  upstream: Number(process.env.WANXING_UPSTREAM_PORT || WANXING_DEFAULT_PORTS.upstream),
  facet: Number(process.env.WANXING_FACET_PORT || WANXING_DEFAULT_PORTS.facet),
  proxy: Number(process.env.WANXING_PROXY_PORT || WANXING_DEFAULT_PORTS.proxy),
});
export const WANXING_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const WANXING_CORE_POLICY_COUNT = 212;
export const WANXING_CORE_POLICY_BY_ROLE = Object.freeze({ viewer: 45, operator: 81, admin: 86 });
export const WANXING_VIEWER_POLICY_ID = "wanxing-viewer-get-api-wanxing-v1-status";
export const WANXING_OPERATOR_WRITE_POLICY_ID = "wanxing-operator-post-api-wanxing-v1-console-collections";
export const WANXING_ACCEPTANCE_CHECKS = Object.freeze([
  "shadow viewer GET /api/wanxing/v1/status 200 allow",
  "shadow viewer POST /api/wanxing/v1/console/collections 转发上游 403 verdict=deny",
  "shadow operator POST /api/wanxing/v1/console/collections 上游 403 verdict=allow",
  "enforce 212 条核心角色策略落库",
  "enforce viewer GET /api/wanxing/v1/status 200 allow",
  "enforce viewer POST /api/wanxing/v1/console/collections 403 RBAC_DENIED",
  "enforce operator POST /api/wanxing/v1/console/collections 越过 RBAC 到上游身份闸 403",
  "enforce 仅带 RBAC 凭证缺控制台令牌放行到上游仍 401",
  "enforce 无 RBAC 凭证 GET /api/wanxing/v1/status 401",
  "enforce 撤销 viewer 读策略即拒 403",
  "enforce 恢复 viewer 读策略即放行 200",
]);

const FACET = `http://127.0.0.1:${WANXING_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${WANXING_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${WANXING_PORTS.upstream}`;
const COLLECTIONS_PATH = "/api/wanxing/v1/console/collections";
const STATUS_PATH = "/api/wanxing/v1/status";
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
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "wanxing", "--json"], { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`plan 失败：${out.stderr || out.stdout}`);
  const plan = JSON.parse(out.stdout);
  return (plan.policyTemplates || []).filter((t) => WANXING_CORE_ROLES.includes(t.role));
}

async function upsertPolicy(tpl, mode) {
  const res = await fetch(`${FACET}/api/rbac/policies`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: tpl.id,
      principal: tpl.principal,
      resource: tpl.resource,
      actions: tpl.actions,
      effect: tpl.effect || "allow",
      mode,
      note: tpl.title || tpl.id,
    }),
  });
  if (!res.ok) throw new Error(`策略落库失败 ${tpl.id}: ${res.status} ${await res.text()}`);
}

async function listPolicies() {
  const res = await fetch(`${FACET}/api/rbac/policies?includeRevoked=1`);
  if (!res.ok) throw new Error(`策略读面失败: ${res.status} ${await res.text()}`);
  return (await res.json()).policies || [];
}

function tokenFor(role) {
  return signIdentity({ kind: "agent", id: `wanxing-acceptance-${role}`, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "wanxing", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, body = null, consoleToken = CONSOLE_TOKEN } = {}) {
  const headers = {};
  if (role) headers["x-rbac-identity"] = tokenFor(role);
  if (consoleToken !== null) headers.authorization = `Bearer ${consoleToken}`;
  let payload;
  if (body !== null) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${PROXY}${pathname}`, { method, headers, body: payload, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json, verdict: res.headers.get("x-rbac-verdict"), mode: res.headers.get("x-rbac-mode") };
}

const denied = (r) => r.status === 403 && /"code":"RBAC_DENIED"/.test(r.text) && /"mode":"enforce"/.test(r.text);
const opsIdentityGate = (r) => r.status === 403 && /the ops token carries no identity/.test(r.text);

export async function runWanxingAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 端口与本地依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-wanxing");
  const facadeEntry = path.join(upstreamDir, "services/wanxing-facade/index.js");
  if (!fs.existsSync(facadeEntry)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（services/wanxing-facade/index.js）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  fs.mkdirSync(path.join(STACK, "wanxing"), { recursive: true });

  const templates = corePolicyTemplates();
  const byRole = {};
  for (const t of templates) byRole[t.role] = (byRole[t.role] || 0) + 1;
  if (templates.length !== WANXING_CORE_POLICY_COUNT || JSON.stringify(byRole) !== JSON.stringify(WANXING_CORE_POLICY_BY_ROLE)) {
    throw new Error(`wanxing 核心角色策略模板应为 ${WANXING_CORE_POLICY_COUNT} 条（${JSON.stringify(WANXING_CORE_POLICY_BY_ROLE)}），实际 ${templates.length} 条（${JSON.stringify(byRole)}）`);
  }
  if (!templates.some((t) => t.id === WANXING_VIEWER_POLICY_ID)) throw new Error(`缺少 viewer 读策略模板 ${WANXING_VIEWER_POLICY_ID}`);
  if (!templates.some((t) => t.id === WANXING_OPERATOR_WRITE_POLICY_ID)) throw new Error(`缺少 operator 写策略模板 ${WANXING_OPERATOR_WRITE_POLICY_ID}`);

  let facet = null;
  let proxy = null;
  try {
    // 1) 真实上游：fd-wanxing Express facade（dummy 上游依赖 + WANXING_CONSOLE_TOKEN）
    const upstream = spawnService("upstream", [process.execPath, "services/wanxing-facade/index.js"], upstreamDir, {
      SUB2API_BASE_URL: "http://127.0.0.1:9019",
      PACKS_INTERNAL_BASE_URL: "http://127.0.0.1:9019",
      WANXING_PORT: String(WANXING_PORTS.upstream),
      WANXING_DATA_ROOT: path.join(STACK, "wanxing"),
      WANXING_CONSOLE_TOKEN: CONSOLE_TOKEN,
    });
    children.push(upstream);
    await waitUp(`${UPSTREAM}${STATUS_PATH}`, 30000, "wanxing 上游");
    console.log(`READY upstream ${UPSTREAM} (services/wanxing-facade/index.js)`);

    // 2) 独立 Facet 裁决点（策略读写面落共享 tide 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(WANXING_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.WANXING_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: process.env.WANXING_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide",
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

    // 3) 落库 212 条核心策略（先 shadow 档）并起 shadow 代理
    for (const tpl of templates) await upsertPolicy(tpl, "shadow");
    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/wanxing.json", "--port", String(WANXING_PORTS.proxy), "--facet", FACET, "--upstream", `wanxing=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);

    const shRead = await callProxy("GET", STATUS_PATH, { role: "viewer", consoleToken: null });
    record(WANXING_ACCEPTANCE_CHECKS[0], shRead.status === 200 && shRead.verdict === "allow" && shRead.mode === "shadow" && shRead.json?.rate?.per_min_usd !== undefined, `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode}`);

    const shBlk = await callProxy("POST", COLLECTIONS_PATH, { role: "viewer", body: { name: `shadow-blocked-${Date.now()}` } });
    record(WANXING_ACCEPTANCE_CHECKS[1], opsIdentityGate(shBlk) && /deny/.test(shBlk.verdict || "") && shBlk.mode === "shadow", `status=${shBlk.status} verdict=${shBlk.verdict} mode=${shBlk.mode}`);

    const shOp = await callProxy("POST", COLLECTIONS_PATH, { role: "operator", body: { name: `shadow-operator-${Date.now()}` } });
    record(WANXING_ACCEPTANCE_CHECKS[2], opsIdentityGate(shOp) && shOp.verdict === "allow" && shOp.mode === "shadow", `status=${shOp.status} verdict=${shOp.verdict} mode=${shOp.mode}`);

    // 4) 切 enforce：策略 mode 改 enforce、重启代理按清单 enforce 档
    await stopService(proxy);
    proxy = null;
    for (const tpl of templates) await upsertPolicy(tpl, "enforce");
    const live = await listPolicies();
    const coreIds = new Set(templates.map((t) => t.id));
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(WANXING_ACCEPTANCE_CHECKS[3], activeCore.length === WANXING_CORE_POLICY_COUNT, `active-core=${activeCore.length}/${WANXING_CORE_POLICY_COUNT} byRole=${JSON.stringify(byRole)}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/wanxing.json", "--port", String(WANXING_PORTS.proxy), "--facet", FACET, "--upstream", `wanxing=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    const enRead = await callProxy("GET", STATUS_PATH, { role: "viewer", consoleToken: null });
    record(WANXING_ACCEPTANCE_CHECKS[4], enRead.status === 200 && enRead.verdict === "allow" && enRead.mode === "enforce" && enRead.json?.rate?.per_min_usd !== undefined, `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode}`);

    const enBlk = await callProxy("POST", COLLECTIONS_PATH, { role: "viewer", body: { name: `enforce-blocked-${Date.now()}` } });
    record(WANXING_ACCEPTANCE_CHECKS[5], denied(enBlk), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"} verdict=${enBlk.verdict}`);

    const enOp = await callProxy("POST", COLLECTIONS_PATH, { role: "operator", body: { name: `enforce-operator-${Date.now()}` } });
    record(WANXING_ACCEPTANCE_CHECKS[6], opsIdentityGate(enOp) && enOp.verdict === "allow" && enOp.mode === "enforce", `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode} body=${enOp.text.replace(/\s+/g, " ").slice(0, 100)}`);

    // 两层鉴权正交：RBAC 凭证有效但缺控制台令牌 → RBAC 放行到上游，由 wanxing 控制台身份闸 401。
    const noConsole = await callProxy("POST", COLLECTIONS_PATH, { role: "operator", body: { name: `enforce-no-console-${Date.now()}` }, consoleToken: null });
    record(WANXING_ACCEPTANCE_CHECKS[7], noConsole.status === 401 && noConsole.verdict === "allow" && noConsole.mode === "enforce" && /console credential or verified identity required/.test(noConsole.text), `status=${noConsole.status} verdict=${noConsole.verdict} mode=${noConsole.mode}`);

    const noAuth = await callProxy("GET", STATUS_PATH, { consoleToken: null });
    record(WANXING_ACCEPTANCE_CHECKS[8], noAuth.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    const revoke = await fetch(`${FACET}/api/rbac/policies/${WANXING_VIEWER_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", STATUS_PATH, { role: "viewer", consoleToken: null });
    record(WANXING_ACCEPTANCE_CHECKS[9], revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text), `revoke=${revoke.status} status=${afterRevoke.status} verdict=${afterRevoke.verdict}`);

    const viewerTpl = templates.find((t) => t.id === WANXING_VIEWER_POLICY_ID);
    await upsertPolicy(viewerTpl, "enforce");
    const afterRestore = await callProxy("GET", STATUS_PATH, { role: "viewer", consoleToken: null });
    record(WANXING_ACCEPTANCE_CHECKS[10], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce", `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode}`);

    console.log("BLOCKED(needs-environment) 控制台写落库闭环：本机未配 Logto（WANXING_LOGTO_ENDPOINT/APP_ID/ALLOWLIST），仅以控制台令牌验证到上游身份闸（403 the ops token carries no identity）；真实部署者身份写入待 Logto 环境");
  } finally {
    // 无论成败都把 212 条核心策略恢复为 enforce 生效态，避免污染共享策略库。
    if (facet && facet.exitCode === null) {
      try {
        for (const tpl of templates) await upsertPolicy(tpl, "enforce");
      } catch (e) { console.warn(`策略恢复告警：${e.message}`); }
    }
    for (const child of children.reverse()) await stopService(child);
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`WANXING_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runWanxingAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`WANXING_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}