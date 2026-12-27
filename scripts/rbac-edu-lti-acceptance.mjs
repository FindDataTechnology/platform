#!/usr/bin/env node
// edu-lti LTI 入口路由 enforce 验收（us-rbac-edu-lti-enforce A1，可真跑复验）
//
// 起真实依赖：
//   · fd-industry-data edu_assembly.lti.app（FastAPI，默认 8142）
//   · 独立 Facet 裁决点（默认 3176，策略读写面落共享 tide 库）
//   · rbac-proxy（默认 3211，rbac/services/edu-lti.json 清单 enforce）
// 验证链路：
//   1) 落库 viewer(1)/operator(3)/admin(3) 共 7 条核心角色策略，先 shadow 再 enforce
//   2) shadow：viewer GET /lti/login 307 allow；viewer POST /lti/launch 转发上游 422 verdict=deny；
//      operator POST /lti/launch 422 allow
//   3) enforce：viewer GET 307 allow；viewer POST 403 RBAC_DENIED（不触达上游）；
//      operator POST 放行上游 422（缺 id_token 表单校验）；无凭证 401；
//      撤销 edu-lti-viewer-get-lti-login 即拒 403、恢复即 307
//   4) 真实 IdP launch 登录闭环需要平台 JWKS/IdP（本机无）→ 如实标注 BLOCKED(needs-environment)
//
// 用法：
//   node scripts/rbac-edu-lti-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、EDU_LTI_UPSTREAM_PORT / EDU_LTI_FACET_PORT / EDU_LTI_PROXY_PORT、
//   EDU_LTI_STACK_DIR、RBAC_IDENTITY_SECRET、EDU_LTI_PLATFORM_PG_URI、EDU_LTI_POLICY_PG_URI

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.EDU_LTI_STACK_DIR || "/tmp/rbac-edu-lti-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";

export const EDU_LTI_DEFAULT_PORTS = Object.freeze({ upstream: 8142, facet: 3176, proxy: 3211 });
export const EDU_LTI_PORTS = Object.freeze({
  upstream: Number(process.env.EDU_LTI_UPSTREAM_PORT || EDU_LTI_DEFAULT_PORTS.upstream),
  facet: Number(process.env.EDU_LTI_FACET_PORT || EDU_LTI_DEFAULT_PORTS.facet),
  proxy: Number(process.env.EDU_LTI_PROXY_PORT || EDU_LTI_DEFAULT_PORTS.proxy),
});
export const EDU_LTI_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const EDU_LTI_VIEWER_POLICY_ID = "edu-lti-viewer-get-lti-login";
export const EDU_LTI_ACCEPTANCE_CHECKS = Object.freeze([
  "shadow viewer GET /lti/login 307 allow",
  "shadow viewer POST /lti/launch 转发上游 422 verdict=deny",
  "shadow operator POST /lti/launch 422 allow",
  "enforce 7 条核心角色策略落库",
  "enforce viewer GET /lti/login 307 allow",
  "enforce viewer POST /lti/launch 403 RBAC_DENIED",
  "enforce viewer POST 403 不触达上游",
  "enforce operator POST /lti/launch 放行上游 422 缺 id_token",
  "enforce 无凭证 GET /lti/login 401",
  "enforce 撤销 viewer 读策略即拒 403",
  "enforce 恢复 viewer 读策略即放行 307",
]);

const FACET = `http://127.0.0.1:${EDU_LTI_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${EDU_LTI_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${EDU_LTI_PORTS.upstream}`;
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
  const out = execFileSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "edu-lti", "--json"], { cwd: ROOT, encoding: "utf8" });
  const plan = JSON.parse(out);
  return (plan.policyTemplates || []).filter((t) => EDU_LTI_CORE_ROLES.includes(t.role));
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
  return signIdentity({ kind: "agent", id: `edu-lti-acceptance-${role}`, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "edu-lti", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, formBody = null } = {}) {
  const headers = {};
  if (role) headers["x-rbac-identity"] = tokenFor(role);
  let body;
  if (formBody !== null) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = formBody;
  }
  const res = await fetch(`${PROXY}${pathname}`, { method, headers, body, redirect: "manual" });
  const text = await res.text();
  return {
    status: res.status,
    text,
    verdict: res.headers.get("x-rbac-verdict"),
    mode: res.headers.get("x-rbac-mode"),
    location: res.headers.get("location"),
  };
}

function upstreamLaunch422Count() {
  try {
    const text = fs.readFileSync(path.join(LOG_DIR, "upstream.log"), "utf8");
    return (text.match(/POST \/lti\/launch HTTP\/1\.1" 422/g) || []).length;
  } catch { return 0; }
}

export async function runEduLtiAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 端口与本地依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-industry-data");
  const realUvicorn = path.join(upstreamDir, ".venv/bin/uvicorn");
  if (!fs.existsSync(path.join(upstreamDir, "edu_assembly/lti/app.py")) || !fs.existsSync(realUvicorn)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（edu_assembly/lti/app.py 或 .venv/bin/uvicorn）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  fs.mkdirSync(path.join(STACK, "edu-courses"), { recursive: true });

  const templates = corePolicyTemplates();
  if (templates.length !== 7) throw new Error(`edu-lti 核心角色策略模板应为 7 条（viewer 1 / operator 3 / admin 3），实际 ${templates.length}`);

  let facet = null;
  let proxy = null;
  try {
    // 1) 真实上游（FastAPI edu_assembly.lti.app）
    const upstream = spawnService("upstream", [realUvicorn, "edu_assembly.lti.app:app", "--host", "127.0.0.1", "--port", String(EDU_LTI_PORTS.upstream)], upstreamDir, {
      PYTHONPATH: upstreamDir,
      LTI_AUTH_URL: "http://127.0.0.1:9019/auth",
      LTI_CLIENT_ID: "local-client",
      LTI_DEPLOYMENT_ID: "local-deploy",
      LTI_PLATFORM_JWKS_URL: "http://127.0.0.1:9019/jwks",
      LTI_TOKEN_URL: "http://127.0.0.1:9019/token",
      LTI_TOOL_BASE_URL: UPSTREAM,
      LTI_TOOL_PRIVATE_KEY: "local-dummy-key",
      LTI_TOOL_KID: "local-kid",
      EDU_COURSE_DIR: path.join(STACK, "edu-courses"),
    });
    children.push(upstream);
    await waitUp(`${UPSTREAM}/lti/login`, 45000, "edu-lti 上游");
    console.log(`READY upstream ${UPSTREAM} (edu_assembly.lti.app:app)`);

    // 2) 独立 Facet 裁决点（RBAC 策略面落共享 tide 库；platform bootstrap 走 facet 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(EDU_LTI_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.EDU_LTI_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: process.env.EDU_LTI_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide",
      RBAC_IDENTITY_SECRET: SECRET,
      BENCH_KERNEL_DISCOVER: "0",
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET}`);

    // 3) 落库 7 条核心策略（先 shadow 档）并起 shadow 代理
    for (const tpl of templates) await upsertPolicy(tpl, "shadow");
    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/edu-lti.json", "--port", String(EDU_LTI_PORTS.proxy), "--facet", FACET, "--upstream", `edu-lti=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);

    const shRead = await callProxy("GET", "/lti/login", { role: "viewer" });
    record(EDU_LTI_ACCEPTANCE_CHECKS[0], shRead.status === 307 && shRead.verdict === "allow" && shRead.mode === "shadow", `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode}`);

    const shBlk = await callProxy("POST", "/lti/launch", { role: "viewer", formBody: "" });
    record(EDU_LTI_ACCEPTANCE_CHECKS[1], shBlk.status === 422 && /deny/.test(shBlk.verdict || "") && shBlk.mode === "shadow" && /id_token/.test(shBlk.text), `status=${shBlk.status} verdict=${shBlk.verdict} mode=${shBlk.mode}`);

    const shOp = await callProxy("POST", "/lti/launch", { role: "operator", formBody: "" });
    record(EDU_LTI_ACCEPTANCE_CHECKS[2], shOp.status === 422 && shOp.verdict === "allow" && shOp.mode === "shadow" && /id_token/.test(shOp.text), `status=${shOp.status} verdict=${shOp.verdict} mode=${shOp.mode}`);

    // 4) 切 enforce：策略 mode 改 enforce、重启代理按清单 enforce 档
    await stopService(proxy);
    proxy = null;
    for (const tpl of templates) await upsertPolicy(tpl, "enforce");
    const live = await listPolicies();
    const coreIds = new Set(templates.map((t) => t.id));
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(EDU_LTI_ACCEPTANCE_CHECKS[3], activeCore.length === 7, `active-core=${activeCore.length}/7 template=${templates.length}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/edu-lti.json", "--port", String(EDU_LTI_PORTS.proxy), "--facet", FACET, "--upstream", `edu-lti=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    const enRead = await callProxy("GET", "/lti/login", { role: "viewer" });
    record(EDU_LTI_ACCEPTANCE_CHECKS[4], enRead.status === 307 && enRead.verdict === "allow" && enRead.mode === "enforce" && /response_type=id_token/.test(enRead.location || ""), `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode}`);

    const hitsBefore = upstreamLaunch422Count();
    const enBlk = await callProxy("POST", "/lti/launch", { role: "viewer", formBody: "" });
    record(EDU_LTI_ACCEPTANCE_CHECKS[5], enBlk.status === 403 && /"code":"RBAC_DENIED"/.test(enBlk.text) && /"mode":"enforce"/.test(enBlk.text), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"}`);
    const hitsAfter = upstreamLaunch422Count();
    record(EDU_LTI_ACCEPTANCE_CHECKS[6], hitsAfter === hitsBefore, `upstream 422 hits before=${hitsBefore} after=${hitsAfter}`);

    const enOp = await callProxy("POST", "/lti/launch", { role: "operator", formBody: "" });
    record(EDU_LTI_ACCEPTANCE_CHECKS[7], enOp.status === 422 && enOp.verdict === "allow" && enOp.mode === "enforce" && /id_token/.test(enOp.text), `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode}`);

    const noAuth = await callProxy("GET", "/lti/login");
    record(EDU_LTI_ACCEPTANCE_CHECKS[8], noAuth.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    const revoke = await fetch(`${FACET}/api/rbac/policies/${EDU_LTI_VIEWER_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", "/lti/login", { role: "viewer" });
    record(EDU_LTI_ACCEPTANCE_CHECKS[9], revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text), `revoke=${revoke.status} status=${afterRevoke.status} verdict=${afterRevoke.verdict}`);

    const viewerTpl = templates.find((t) => t.id === EDU_LTI_VIEWER_POLICY_ID);
    await upsertPolicy(viewerTpl, "enforce");
    const afterRestore = await callProxy("GET", "/lti/login", { role: "viewer" });
    record(EDU_LTI_ACCEPTANCE_CHECKS[10], afterRestore.status === 307 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce", `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode}`);

    console.log("BLOCKED(needs-environment) 真实 IdP 登录闭环：LTI 平台 JWKS/IdP（LTI_PLATFORM_JWKS_URL=http://127.0.0.1:9019/jwks 无服务）缺失，本脚本仅验证 RBAC 入口层放行到上游表单校验（422 缺 id_token）");
  } finally {
    // 无论成败都把 7 条核心策略恢复为 enforce 生效态，避免污染共享策略库。
    if (facet && facet.exitCode === null) {
      try {
        for (const tpl of templates) await upsertPolicy(tpl, "enforce");
      } catch (e) { console.warn(`策略恢复告警：${e.message}`); }
    }
    for (const child of children.reverse()) await stopService(child);
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`EDU_LTI_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runEduLtiAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`EDU_LTI_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}