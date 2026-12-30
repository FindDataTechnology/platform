#!/usr/bin/env node
// zhesi 哲思（立场与综合）API enforce 验收（us-rbac-zhesi-enforce A1，可真跑复验）
//
// 起真实依赖（与本地整套栈同源，但只起 zhesi 一个服务，可独立快速复跑）：
//   · fd-zhesi 上游（FastAPI fd_zhesi_api.main:app，默认 8148；业务鉴权 Bearer token1）
//   · 独立 Facet 裁决点（默认 3182，策略读写面落共享 tide 库）
//   · rbac-proxy（默认 3217，rbac/services/zhesi.json 清单 enforce）
// 验证链路：
//   1) zhesi 清单 enforce + identity.require=true；上游 /api/v1/cards/annals 健康可读
//   2) 落库 zhesi 6 个角色共 82 条角色策略（viewer 7 / operator 20 / admin 20 /
//      debater 14 / synthesis_editor 13 / grant_operator 8）
//   3) 业务角色隔离 6 项（与 scripts/rbac-local-stack.mjs verifyZhesiRoles 同名同判据）：
//      debater 读卡片史 200 / 授 grants 403；grant_operator 授 grants 201 / 综合检测 403；
//      synthesis_editor 综合检测 200 / 授 grants 403
//   4) 无 RBAC 凭证 401；撤销 debater 读策略即拒 403、恢复后 200
//
// 用法：
//   node scripts/rbac-zhesi-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、ZHESI_UPSTREAM_PORT / ZHESI_FACET_PORT / ZHESI_PROXY_PORT、
//   ZHESI_STACK_DIR、RBAC_IDENTITY_SECRET、ZHESI_PLATFORM_PG_URI、ZHESI_POLICY_PG_URI

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.ZHESI_STACK_DIR || "/tmp/rbac-zhesi-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";

export const ZHESI_DEFAULT_PORTS = Object.freeze({ upstream: 8148, facet: 3182, proxy: 3217 });
export const ZHESI_PORTS = Object.freeze({
  upstream: Number(process.env.ZHESI_UPSTREAM_PORT || ZHESI_DEFAULT_PORTS.upstream),
  facet: Number(process.env.ZHESI_FACET_PORT || ZHESI_DEFAULT_PORTS.facet),
  proxy: Number(process.env.ZHESI_PROXY_PORT || ZHESI_DEFAULT_PORTS.proxy),
});
export const ZHESI_CORE_ROLES = Object.freeze(["viewer", "operator", "admin", "debater", "synthesis_editor", "grant_operator"]);
export const ZHESI_CORE_POLICY_COUNT = 82;
export const ZHESI_CORE_POLICY_BY_ROLE = Object.freeze({ viewer: 7, operator: 20, admin: 20, debater: 14, synthesis_editor: 13, grant_operator: 8 });
export const ZHESI_TEAM_ID = "zhesi-acceptance";
export const ZHESI_TEAM_GRANT_POLICY_ID = "zhesi-acceptance-team-grant";
export const ZHESI_PROBE_POLICY_ID = "zhesi-acceptance-probe-read";
export const ZHESI_PROBE_AGENT_ID = "zhesi-acceptance-probe-agent";
export const ZHESI_DEBATER_READ_POLICY_ID = "zhesi-debater-get-api-v1-cards-annals";
export const ZHESI_ROLE_SEPARATION_CHECKS = Object.freeze([
  "zhesi debater 读卡片史（allow）",
  "zhesi debater 授 grants（越面应拒）",
  "zhesi grant_operator 授 grants（allow 201）",
  "zhesi grant_operator 综合检测（越面应拒）",
  "zhesi synthesis_editor 综合检测（allow 200）",
  "zhesi synthesis_editor 授 grants（越面应拒）",
]);
export const ZHESI_ACCEPTANCE_CHECKS = Object.freeze([
  "zhesi 清单 enforce 且上游 /api/v1/cards/annals 可读",
  "zhesi enforce 82 条角色策略落库",
  ...ZHESI_ROLE_SEPARATION_CHECKS,
  "zhesi enforce 无 RBAC 凭证 401",
  "zhesi enforce 撤销探测凭据读策略即拒 403",
  "zhesi enforce 恢复探测凭据读策略即放行 200",
]);

const FACET = `http://127.0.0.1:${ZHESI_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${ZHESI_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${ZHESI_PORTS.upstream}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 本地验收用隔离 SQLite 副本；不继承宿主壳里的共享 PG 变量（需要 PG 的 Facet 显式传连接）。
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

async function waitUp(url, timeoutMs, label, headers = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(5000) });
      if (res.status < 500) return res.status;
      lastErr = `status=${res.status}`;
    } catch (e) { lastErr = e.message; }
    await sleep(300);
  }
  throw new Error(`${label} 未就绪（${url}）：${lastErr}`);
}

function corePolicyTemplates() {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "zhesi", "--json"], { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`plan 失败：${out.stderr || out.stdout}`);
  const plan = JSON.parse(out.stdout);
  return (plan.policyTemplates || []).filter((t) => ZHESI_CORE_ROLES.includes(t.role));
}

async function upsertPolicy(tpl, mode = "enforce") {
  // 岗位策略保存面（us-rbac-role-inheritance A2）要求带团队归属且岗位声明 ⊆ 团队授权：
  // 传 teamId 让 Facet 规范化为 <teamId>:<roleId>，并先确保团队授权条目在位。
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
      teamId: ZHESI_TEAM_ID,
    }),
  });
  if (!res.ok) throw new Error(`策略落库失败 ${tpl.id}: ${res.status} ${await res.text()}`);
}

async function ensureTeamGrant() {
  const res = await fetch(`${FACET}/api/rbac/policies`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: ZHESI_TEAM_GRANT_POLICY_ID,
      principal: { kind: "team", id: ZHESI_TEAM_ID },
      resource: "*",
      actions: ["read", "create", "update", "delete", "call"],
      effect: "allow",
      mode: "enforce",
      note: "zhesi acceptance team grant",
    }),
  });
  if (!res.ok) throw new Error(`团队授权落库失败 ${ZHESI_TEAM_GRANT_POLICY_ID}: ${res.status} ${await res.text()}`);
}

async function upsertProbePolicy() {
  // 用独立 agent 主体做撤销探测：不受团队继承兜底，撤销后应回到 default-deny。
  const res = await fetch(`${FACET}/api/rbac/policies`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: ZHESI_PROBE_POLICY_ID,
      principal: { kind: "agent", id: ZHESI_PROBE_AGENT_ID },
      resource: "api:zhesi/get-api-v1-cards-annals",
      actions: ["read"],
      effect: "allow",
      mode: "enforce",
      note: "zhesi acceptance revoke/restore probe",
    }),
  });
  if (!res.ok) throw new Error(`探测策略落库失败 ${ZHESI_PROBE_POLICY_ID}: ${res.status} ${await res.text()}`);
}

function probeToken() {
  return signIdentity({ kind: "agent", id: ZHESI_PROBE_AGENT_ID }, { secret: SECRET, ttlSec: 900, audience: "zhesi", issuer: "facet" });
}

async function listPolicies() {
  const res = await fetch(`${FACET}/api/rbac/policies?includeRevoked=1`);
  if (!res.ok) throw new Error(`策略读面失败: ${res.status} ${await res.text()}`);
  return (await res.json()).policies || [];
}

// 共享 tide 库里已有 82 条 bare 岗位策略时直接复用（不覆盖，避免把本地整套栈依赖的
// 无团队前缀 principal 改写掉）；缺失的条目才按团队归属补落库。
async function ensureCorePolicies(templates) {
  await ensureTeamGrant();
  const live = await listPolicies();
  const active = new Map(live.filter((p) => !p.revokedAt && p.mode === "enforce").map((p) => [p.id, p]));
  const added = [];
  let present = 0;
  for (const tpl of templates) {
    const role = tpl.principal?.id;
    const hit = active.get(tpl.id);
    if (hit && hit.principal?.kind === "role" && (hit.principal.id === role || hit.principal.id === `${ZHESI_TEAM_ID}:${role}`)) {
      present++;
      continue;
    }
    await upsertPolicy(tpl, "enforce");
    added.push(tpl);
  }
  return { present, added };
}

function tokenFor(role, { teamId = ZHESI_TEAM_ID } = {}) {
  return signIdentity({ kind: "agent", id: `zhesi-acceptance-${role}`, roleId: role, teamId }, { secret: SECRET, ttlSec: 900, audience: "zhesi", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, teamId = ZHESI_TEAM_ID, token = null, body = undefined } = {}) {
  const headers = { authorization: "Bearer token1" };
  if (token) headers["x-rbac-identity"] = token;
  else if (role) headers["x-rbac-identity"] = tokenFor(role, { teamId });
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${PROXY}${pathname}`, { method, headers, body: payload, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json, verdict: res.headers.get("x-rbac-verdict"), mode: res.headers.get("x-rbac-mode") };
}

const denied = (r) => r.status === 403 && /"code":"RBAC_DENIED"/.test(r.text);

export async function runZhesiAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 真实依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-zhesi/server");
  const uvicorn = path.join(FD, "fd-juchuang/server/.venv/bin/uvicorn");
  if (!fs.existsSync(path.join(upstreamDir, "fd_zhesi_api/main.py")) || !fs.existsSync(uvicorn)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（fd_zhesi_api/main.py 或 ${uvicorn}）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  fs.mkdirSync(path.join(STACK, "zhesi"), { recursive: true });

  const templates = corePolicyTemplates();
  const byRole = {};
  for (const t of templates) byRole[t.role] = (byRole[t.role] || 0) + 1;
  if (templates.length !== ZHESI_CORE_POLICY_COUNT || JSON.stringify(byRole) !== JSON.stringify(ZHESI_CORE_POLICY_BY_ROLE)) {
    throw new Error(`zhesi 核心角色策略模板应为 ${ZHESI_CORE_POLICY_COUNT} 条（${JSON.stringify(ZHESI_CORE_POLICY_BY_ROLE)}），实际 ${templates.length} 条（${JSON.stringify(byRole)}）`);
  }

  let facet = null;
  let addedRows = [];
  try {
    // 1) 真实上游 fd-zhesi（FastAPI + 业务 Bearer token1 + 隔离 SQLite 副本）
    const upstream = spawnService("upstream", [uvicorn, "fd_zhesi_api.main:app", "--host", "127.0.0.1", "--port", String(ZHESI_PORTS.upstream)], upstreamDir, {
      PYTHONPATH: upstreamDir,
      FD_ZHESI_AUTH_DEV_TOKENS: "token1=user_a",
      FD_ZHESI_DB: path.join(STACK, "zhesi/zhesi.db"),
    });
    children.push(upstream);
    await waitUp(`${UPSTREAM}/api/v1/cards/annals`, 45000, "zhesi 上游", { authorization: "Bearer token1" });
    console.log(`READY upstream ${UPSTREAM} (fd_zhesi_api.main:app)`);

    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/zhesi.json"), "utf8"));
    const upstreamRead = await callRaw(UPSTREAM, "GET", "/api/v1/cards/annals");
    record(
      ZHESI_ACCEPTANCE_CHECKS[0],
      manifest.mode === "enforce" && manifest.identity?.require === true && upstreamRead.status === 200 && Array.isArray(upstreamRead.json?.results),
      `mode=${manifest.mode} identity.require=${manifest.identity?.require} upstream=${upstreamRead.status} results=${upstreamRead.json?.results?.length ?? "-"}`,
    );

    // 2) 独立 Facet 裁决点（策略读写面落共享 tide 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(ZHESI_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.ZHESI_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: process.env.ZHESI_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide",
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

    // 3) 82 条角色策略在位（enforce）：已有 bare 岗位策略复用，缺失条目按团队归属补落库
    const { present, added } = await ensureCorePolicies(templates);
    const coreIds = new Set(templates.map((t) => t.id));
    const live = await listPolicies();
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(ZHESI_ACCEPTANCE_CHECKS[1], activeCore.length === ZHESI_CORE_POLICY_COUNT, `active-core=${activeCore.length}/${ZHESI_CORE_POLICY_COUNT} present=${present} added=${added.length} byRole=${JSON.stringify(byRole)}`);
    addedRows = added;

    // 4) rbac-proxy 按 zhesi 清单 enforce
    const proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/zhesi.json", "--port", String(ZHESI_PORTS.proxy), "--facet", FACET, "--upstream", `zhesi=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    // 5) 业务角色隔离 6 项（与 scripts/rbac-local-stack.mjs verifyZhesiRoles 同名同判据）
    const debaterRead = await callProxy("GET", "/api/v1/cards/annals", { role: "debater" });
    record(ZHESI_ROLE_SEPARATION_CHECKS[0], debaterRead.status === 200 && debaterRead.verdict === "allow" && debaterRead.mode === "enforce" && Array.isArray(debaterRead.json?.results), `status=${debaterRead.status} verdict=${debaterRead.verdict} mode=${debaterRead.mode}`);

    const debaterGrant = await callProxy("POST", "/api/v1/grants", { role: "debater", body: { consumer: `deny-debater-${Date.now()}`, card_kinds: ["stance"] } });
    record(ZHESI_ROLE_SEPARATION_CHECKS[1], denied(debaterGrant), `status=${debaterGrant.status} verdict=${debaterGrant.verdict}`);

    const grantOpGrant = await callProxy("POST", "/api/v1/grants", { role: "grant_operator", body: { consumer: `pilot-consumer-${Date.now()}`, card_kinds: ["stance"] } });
    record(ZHESI_ROLE_SEPARATION_CHECKS[2], grantOpGrant.status === 201 && grantOpGrant.verdict === "allow" && grantOpGrant.mode === "enforce" && Boolean(grantOpGrant.json?.id || grantOpGrant.json?.grant || grantOpGrant.json?.consumer), `status=${grantOpGrant.status} verdict=${grantOpGrant.verdict}`);

    const grantOpSynthesis = await callProxy("POST", "/api/v1/synthesis/detect-tensions", { role: "grant_operator" });
    record(ZHESI_ROLE_SEPARATION_CHECKS[3], denied(grantOpSynthesis), `status=${grantOpSynthesis.status} verdict=${grantOpSynthesis.verdict}`);

    const synSynthesis = await callProxy("POST", "/api/v1/synthesis/detect-tensions", { role: "synthesis_editor" });
    record(ZHESI_ROLE_SEPARATION_CHECKS[4], synSynthesis.status === 200 && synSynthesis.verdict === "allow" && synSynthesis.mode === "enforce" && Array.isArray(synSynthesis.json?.tensions || synSynthesis.json?.results || synSynthesis.json?.candidates), `status=${synSynthesis.status} verdict=${synSynthesis.verdict} mode=${synSynthesis.mode}`);

    const synGrant = await callProxy("POST", "/api/v1/grants", { role: "synthesis_editor", body: { consumer: `deny-syn-${Date.now()}`, card_kinds: ["stance"] } });
    record(ZHESI_ROLE_SEPARATION_CHECKS[5], denied(synGrant), `status=${synGrant.status} verdict=${synGrant.verdict}`);

    // 6) 无 RBAC 凭证 401 / 撤销即拒 / 恢复即放行（撤销用独立探测岗策略，不碰共享的 zhesi 岗位策略）
    const noAuth = await callProxy("GET", "/api/v1/cards/annals");
    record(ZHESI_ACCEPTANCE_CHECKS[ZHESI_ROLE_SEPARATION_CHECKS.length + 2], noAuth.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    await upsertProbePolicy();
    const pt = probeToken();
    const probeAllowed = await callProxy("GET", "/api/v1/cards/annals", { token: pt });
    const revoke = await fetch(`${FACET}/api/rbac/policies/${ZHESI_PROBE_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", "/api/v1/cards/annals", { token: pt });
    record(ZHESI_ACCEPTANCE_CHECKS[ZHESI_ROLE_SEPARATION_CHECKS.length + 3], probeAllowed.status === 200 && probeAllowed.verdict === "allow" && revoke.ok && denied(afterRevoke), `probe=${probeAllowed.status} revoke=${revoke.status} status=${afterRevoke.status} verdict=${afterRevoke.verdict}`);

    await upsertProbePolicy();
    const afterRestore = await callProxy("GET", "/api/v1/cards/annals", { token: pt });
    record(ZHESI_ACCEPTANCE_CHECKS[ZHESI_ROLE_SEPARATION_CHECKS.length + 4], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce", `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode}`);
  } finally {
    // 无论成败都把本轮补落的角色策略恢复为 enforce 生效态，避免污染共享策略库。
    if (facet && facet.exitCode === null) {
      try {
        await ensureTeamGrant();
        for (const tpl of addedRows) await upsertPolicy(tpl, "enforce");
        // 探测策略用完即撤销，不留额外的 allow 面。
        await fetch(`${FACET}/api/rbac/policies/${ZHESI_PROBE_POLICY_ID}`, { method: "DELETE" });
      } catch (e) { console.warn(`策略恢复告警：${e.message}`); }
    }
    for (const child of children.reverse()) await stopService(child);
  }

  const roleRows = rows.filter((r) => ZHESI_ROLE_SEPARATION_CHECKS.includes(r.name));
  const rolePass = roleRows.filter((r) => r.ok).length;
  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`ZHESI_ROLE_SEPARATION ${rolePass}/${ZHESI_ROLE_SEPARATION_CHECKS.length} passed`);
  console.log(`ZHESI_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

async function callRaw(base, method, p) {
  const res = await fetch(base + p, { method, headers: { authorization: "Bearer token1" }, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runZhesiAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`ZHESI_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}