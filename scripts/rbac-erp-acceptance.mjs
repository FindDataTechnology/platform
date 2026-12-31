#!/usr/bin/env node
// ERP 首个真实领域 enforce 验收（us-rbac-erp-enforce-pilot A1/A2/A3，可真跑复验）
//
// 起真实依赖：
//   · 真实 fd-erp-vertical-api（FastAPI，默认 8141；租户 pilot_tenant，逻辑库 erp_rbac_pilot /
//     schema tenant_pilot_tenant，ERP_KERNEL_TRANSPORT=inprocess，JSONL 数据目录隔离在 /tmp 下）
//   · 独立 Facet 裁决点（默认 3178，策略读写面落共享 tide 库）
//   · rbac-proxy（默认 3213，rbac/services/erp.json 清单；先 --mode shadow 后按清单 enforce）
// 验证链路：
//   A1 shadow：落库 400 条核心角色策略（viewer 92 / operator 154 / admin 154）并保持 shadow 跑一轮：
//      viewer GET se/leads 200 allow；viewer POST se/leads 转发上游 200 且 x-rbac-verdict=deny、
//      x-rbac-mode=shadow；operator POST se/leads 200 allow 且真实落库；
//      /api/rbac/decisions 有 channel=business-api:erp 记录
//   A2 enforce：400 条策略切 enforce、按清单（mode/rollout.stage=enforce、identity.require=true）重启代理：
//      viewer GET 200 allow；viewer 未授权写 403 RBAC_DENIED 且再读业务数据不变；
//      operator 同写 200 allow 且真实落库；撤销读策略下一请求 403、恢复同 ID 下一请求 200；
//      无凭证 401、清单外写 403 RBAC_ROUTE_UNMAPPED
//   A3 入口保留 x-rbac-verdict/mode/principal/resource（不被上游同名头覆盖由
//      test/rbac-erp-enforce.test.mjs 的真 HTTP 伪上游回归锁定）；
//      rbac-onboarding check --service erp → actions=154 errors=0 warnings=0（scan 154/154）
//
// 用法：
//   node scripts/rbac-erp-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、ERP_UPSTREAM_PORT / ERP_FACET_PORT / ERP_PROXY_PORT、
//   ERP_STACK_DIR、RBAC_IDENTITY_SECRET、ERP_PLATFORM_PG_URI、ERP_POLICY_PG_URI、
//   ERP_LEDGER_DATABASE_URL

import { spawn, execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.ERP_STACK_DIR || "/tmp/rbac-erp-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const DS = process.env.ERP_LEDGER_DATABASE_URL || "postgresql://fd@127.0.0.1:5432/erp_rbac_pilot";

export const ERP_DEFAULT_PORTS = Object.freeze({ upstream: 8141, facet: 3178, proxy: 3213 });
export const ERP_PORTS = Object.freeze({
  upstream: Number(process.env.ERP_UPSTREAM_PORT || ERP_DEFAULT_PORTS.upstream),
  facet: Number(process.env.ERP_FACET_PORT || ERP_DEFAULT_PORTS.facet),
  proxy: Number(process.env.ERP_PROXY_PORT || ERP_DEFAULT_PORTS.proxy),
});
export const ERP_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const ERP_CORE_POLICY_COUNT = 400;
export const ERP_CORE_POLICY_BY_ROLE = Object.freeze({ viewer: 92, operator: 154, admin: 154 });
export const ERP_VIEWER_READ_POLICY_ID = "erp-viewer-get-erp-supply-chain-v1-se-leads";
export const ERP_OPERATOR_WRITE_POLICY_ID = "erp-operator-post-erp-supply-chain-v1-se-leads";
export const ERP_READ_RESOURCE = "api:erp/get-erp-supply-chain-v1-se-leads";
export const ERP_ACCEPTANCE_CHECKS = Object.freeze([
  "shadow viewer GET se/leads 200 allow",
  "shadow viewer POST se/leads 转发上游 200 verdict=deny mode=shadow",
  "shadow operator POST se/leads 200 allow 且真实落库",
  "shadow rbac_decisions 有 channel=business-api:erp 记录",
  "enforce 400 条核心角色策略落库（viewer 92 / operator 154 / admin 154）",
  "enforce viewer GET se/leads 200 allow",
  "enforce viewer POST se/leads 403 RBAC_DENIED",
  "enforce viewer POST 被拒后业务数据不变",
  "enforce operator POST se/leads 200 allow 且真实落库",
  "enforce 无 RBAC 凭证 GET se/leads 401",
  "enforce 清单外写 403 RBAC_ROUTE_UNMAPPED",
  "enforce 撤销 viewer 读策略下一请求 403",
  "enforce 恢复同 ID viewer 读策略下一请求 200",
  "入口响应保留 x-rbac-verdict/mode/principal/resource",
  "onboarding check --service erp → actions=154 errors=0 warnings=0（scan 154/154）",
]);

const FACET = `http://127.0.0.1:${ERP_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${ERP_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${ERP_PORTS.upstream}`;
const LEADS_PATH = "/erp/supply-chain/v1/se/leads";
const UNMAPPED_WRITE_PATH = "/erp/supply-chain/v1/__rbac_unmapped__";
const ERP_TENANT_HEADERS = Object.freeze({ "x-erp-tenant": "pilot_tenant", "x-erp-staff": "staff-1" });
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
  const out = execFileSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "erp", "--json"], { cwd: ROOT, encoding: "utf8" });
  const plan = JSON.parse(out);
  return (plan.policyTemplates || []).filter((t) => ERP_CORE_ROLES.includes(t.role));
}

async function upsertPolicies(templates, mode) {
  const chunks = [];
  for (let i = 0; i < templates.length; i += 20) chunks.push(templates.slice(i, i + 20));
  for (const chunk of chunks) {
    await Promise.all(chunk.map(async (tpl) => {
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
      await res.arrayBuffer().catch(() => {});
    }));
  }
}

async function listPolicies() {
  const res = await fetch(`${FACET}/api/rbac/policies?includeRevoked=1`);
  if (!res.ok) throw new Error(`策略读面失败: ${res.status} ${await res.text()}`);
  return (await res.json()).policies || [];
}

async function listDecisions() {
  const res = await fetch(`${FACET}/api/rbac/decisions?limit=200`);
  if (!res.ok) throw new Error(`决策读面失败: ${res.status} ${await res.text()}`);
  return (await res.json()).decisions || [];
}

function tokenFor(role) {
  return signIdentity({ kind: "agent", id: `erp-acceptance-${role}`, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "erp", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, body = null } = {}) {
  const headers = { ...ERP_TENANT_HEADERS };
  if (role) headers["x-rbac-identity"] = tokenFor(role);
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
    principal: res.headers.get("x-rbac-principal"),
    resource: res.headers.get("x-rbac-resource"),
  };
}

function leadsOf(json) {
  return Array.isArray(json?.data) ? json.data : [];
}

async function checkLedgerDb() {
  const client = new pg.Client({ connectionString: DS });
  await client.connect();
  try {
    const r = await client.query("SELECT count(*)::int AS n FROM tenant_pilot_tenant.schema_migrations");
    return r.rows?.[0]?.n ?? 0;
  } finally {
    await client.end().catch(() => {});
  }
}

export async function runErpAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 真实依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-erp-vertical-api");
  const realCli = path.join(upstreamDir, ".venv/bin/fd-erp-vertical-api");
  if (!fs.existsSync(path.join(upstreamDir, "fd_erp_vertical_api/app.py")) || !fs.existsSync(realCli)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（fd_erp_vertical_api/app.py 或 .venv/bin/fd-erp-vertical-api）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  let migrationCount = 0;
  try {
    migrationCount = await checkLedgerDb();
  } catch (e) {
    console.error(`BLOCKED(needs-environment): 逻辑库 erp_rbac_pilot 不可用（${e.message}）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (migrationCount <= 0) {
    console.error("BLOCKED(needs-environment): erp_rbac_pilot 的 tenant_pilot_tenant.schema_migrations 为空（未迁移）");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  fs.mkdirSync(path.join(STACK, "erp-data"), { recursive: true });

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "rbac/services/erp.json"), "utf8"));
  const templates = corePolicyTemplates();
  if (templates.length !== ERP_CORE_POLICY_COUNT) {
    throw new Error(`erp 核心角色策略模板应为 ${ERP_CORE_POLICY_COUNT} 条（viewer 92 / operator 154 / admin 154），实际 ${templates.length}`);
  }

  let facet = null;
  let proxy = null;
  let upstream = null;
  try {
    // 1) 真实上游（fd-erp-vertical-api：FastAPI + 共享 PG 逻辑库 erp_rbac_pilot / schema tenant_pilot_tenant）
    upstream = spawnService("upstream", [realCli, "serve", "--host", "127.0.0.1", "--port", String(ERP_PORTS.upstream)], upstreamDir, {
      ERP_TENANT_ID: "pilot_tenant",
      ERP_LEDGER_DATABASE_URL: DS,
      ERP_KERNEL_TRANSPORT: "inprocess",
      ERP_API_DATA_DIR: path.join(STACK, "erp-data"),
      ERP_PAGESET_AUTH: JSON.stringify({
        "supply-chain.se": ["crm.read", "crm.visit.write"],
        "supply-chain.ue": ["catalog.read"],
        "agriculture.entry": ["agri.read"],
        "restaurant.ops": ["restaurant.read"],
        "hotel.ops": ["hotel.read"],
        "supply-chain.fi": ["finance.read"],
        "supply-chain.wh": ["inventory.read"],
        "supply-chain.sp": ["po.read", "po.accept", "delivery.feedback", "statement.read", "invoice.upload"],
      }),
      ERP_FINANCE_STAFF: JSON.stringify({ read: ["finance-1"], write: ["finance-1"], confirm: ["finance-1"] }),
    });
    children.push(upstream);
    await waitUp(`${UPSTREAM}${LEADS_PATH}`, 45000, "erp 上游");
    console.log(`READY upstream ${UPSTREAM} (fd-erp-vertical-api, db=erp_rbac_pilot, migrations=${migrationCount})`);

    // 2) 独立 Facet 裁决点（RBAC 策略面落共享 tide 库；platform bootstrap 走 facet 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(ERP_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.ERP_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: process.env.ERP_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide",
      RBAC_IDENTITY_SECRET: SECRET,
      BENCH_KERNEL_DISCOVER: "0",
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET}`);

    // 3) A1 shadow：落库 400 条核心策略（先 shadow 档）并起 shadow 代理
    await upsertPolicies(templates, "shadow");
    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/erp.json", "--port", String(ERP_PORTS.proxy), "--facet", FACET, "--upstream", `erp=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);

    const shRead = await callProxy("GET", LEADS_PATH, { role: "viewer" });
    record(ERP_ACCEPTANCE_CHECKS[0], shRead.status === 200 && shRead.verdict === "allow" && shRead.mode === "shadow", `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode}`);

    const shViewerName = `RBAC shadow viewer ${Date.now()}`;
    const shViewerWrite = await callProxy("POST", LEADS_PATH, { role: "viewer", body: { name: shViewerName } });
    record(ERP_ACCEPTANCE_CHECKS[1], (shViewerWrite.status === 200 || shViewerWrite.status === 201) && shViewerWrite.verdict === "deny" && shViewerWrite.mode === "shadow" && shViewerWrite.json?.ok === true, `status=${shViewerWrite.status} verdict=${shViewerWrite.verdict} mode=${shViewerWrite.mode}`);

    const shOperatorName = `RBAC shadow operator ${Date.now()}`;
    const shOperatorWrite = await callProxy("POST", LEADS_PATH, { role: "operator", body: { name: shOperatorName } });
    const shList = await callProxy("GET", LEADS_PATH, { role: "viewer" });
    const shPersisted = leadsOf(shList.json).some((l) => l.name === shOperatorName);
    record(ERP_ACCEPTANCE_CHECKS[2], (shOperatorWrite.status === 200 || shOperatorWrite.status === 201) && shOperatorWrite.verdict === "allow" && shOperatorWrite.mode === "shadow" && shPersisted, `status=${shOperatorWrite.status} verdict=${shOperatorWrite.verdict} mode=${shOperatorWrite.mode} persisted=${shPersisted}`);

    const decisions = await listDecisions();
    const hit = decisions.find((d) => d.channel === "business-api:erp" && d.principalId === "erp-acceptance-viewer" && d.resource === ERP_READ_RESOURCE && d.verdict === "allow");
    const deniedHit = decisions.find((d) => d.channel === "business-api:erp" && d.verdict !== "allow");
    record(ERP_ACCEPTANCE_CHECKS[3], Boolean(hit) && Boolean(deniedHit), `channel=business-api:erp records=${decisions.filter((d) => d.channel === "business-api:erp").length} allow=${Boolean(hit)} deny=${Boolean(deniedHit)}`);

    // 4) A2 切 enforce：400 条策略 mode 改 enforce；按清单（mode/rollout.stage=enforce、identity.require=true）重启代理
    await stopService(proxy);
    proxy = null;
    await upsertPolicies(templates, "enforce");
    const live = await listPolicies();
    const coreIds = new Set(templates.map((t) => t.id));
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    const manifestEnforce = manifest.mode === "enforce" && manifest.rollout?.stage === "enforce" && manifest.identity?.require === true;
    record(ERP_ACCEPTANCE_CHECKS[4], activeCore.length === ERP_CORE_POLICY_COUNT && manifestEnforce, `active-core=${activeCore.length}/${ERP_CORE_POLICY_COUNT} manifestEnforce=${manifestEnforce}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/erp.json", "--port", String(ERP_PORTS.proxy), "--facet", FACET, "--upstream", `erp=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    const enRead = await callProxy("GET", LEADS_PATH, { role: "viewer" });
    const beforeTotal = enRead.json?.total ?? -1;
    record(ERP_ACCEPTANCE_CHECKS[5], enRead.status === 200 && enRead.verdict === "allow" && enRead.mode === "enforce", `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode} total=${beforeTotal}`);

    const enBlockedName = `RBAC enforce blocked ${Date.now()}`;
    const enBlk = await callProxy("POST", LEADS_PATH, { role: "viewer", body: { name: enBlockedName } });
    record(ERP_ACCEPTANCE_CHECKS[6], enBlk.status === 403 && /"code":"RBAC_DENIED"/.test(enBlk.text) && /"mode":"enforce"/.test(enBlk.text), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"}`);

    const afterDenyList = await callProxy("GET", LEADS_PATH, { role: "viewer" });
    const unchanged = (afterDenyList.json?.total ?? -2) === beforeTotal && !leadsOf(afterDenyList.json).some((l) => l.name === enBlockedName);
    record(ERP_ACCEPTANCE_CHECKS[7], unchanged, `total before=${beforeTotal} after=${afterDenyList.json?.total ?? "-"} blockedPersisted=${leadsOf(afterDenyList.json).some((l) => l.name === enBlockedName)}`);

    const enOperatorName = `RBAC enforce operator ${Date.now()}`;
    const enOp = await callProxy("POST", LEADS_PATH, { role: "operator", body: { name: enOperatorName } });
    const afterOpList = await callProxy("GET", LEADS_PATH, { role: "viewer" });
    const opPersisted = leadsOf(afterOpList.json).some((l) => l.name === enOperatorName) && (afterOpList.json?.total ?? 0) === beforeTotal + 1;
    record(ERP_ACCEPTANCE_CHECKS[8], (enOp.status === 200 || enOp.status === 201) && enOp.verdict === "allow" && enOp.mode === "enforce" && opPersisted, `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode} total=${afterOpList.json?.total ?? "-"} persisted=${opPersisted}`);

    const noAuth = await callProxy("GET", LEADS_PATH);
    record(ERP_ACCEPTANCE_CHECKS[9], noAuth.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    const unmapped = await callProxy("POST", UNMAPPED_WRITE_PATH, { role: "viewer", body: { probe: true } });
    record(ERP_ACCEPTANCE_CHECKS[10], unmapped.status === 403 && /"code":"RBAC_ROUTE_UNMAPPED"/.test(unmapped.text), `status=${unmapped.status} code=${/"code":"([^"]+)"/.exec(unmapped.text)?.[1] || "-"}`);

    const revoke = await fetch(`${FACET}/api/rbac/policies/${ERP_VIEWER_READ_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", LEADS_PATH, { role: "viewer" });
    record(ERP_ACCEPTANCE_CHECKS[11], revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text), `revoke=${revoke.status} status=${afterRevoke.status} verdict=${afterRevoke.verdict}`);

    const viewerTpl = templates.find((t) => t.id === ERP_VIEWER_READ_POLICY_ID);
    await upsertPolicies([viewerTpl], "enforce");
    const afterRestore = await callProxy("GET", LEADS_PATH, { role: "viewer" });
    record(ERP_ACCEPTANCE_CHECKS[12], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce", `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode}`);

    const headersOk = afterRestore.verdict === "allow" && afterRestore.mode === "enforce" && afterRestore.principal === "agent:erp-acceptance-viewer" && afterRestore.resource === ERP_READ_RESOURCE
      && shViewerWrite.verdict === "deny" && shViewerWrite.mode === "shadow" && shViewerWrite.principal === "agent:erp-acceptance-viewer" && shViewerWrite.resource === "api:erp/post-erp-supply-chain-v1-se-leads";
    record(ERP_ACCEPTANCE_CHECKS[13], headersOk, `enforce=${afterRestore.verdict}/${afterRestore.mode}/${afterRestore.principal}/${afterRestore.resource} shadow=${shViewerWrite.verdict}/${shViewerWrite.mode}`);

    const check = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "check", "--service", "erp", "--repos-root", FD], { cwd: ROOT, encoding: "utf8" });
    const checkText = `${check.stdout || ""}\n${check.stderr || ""}`;
    const checkOk = check.status === 0 && /RBAC_ONBOARDING_CHECK OK services=1 actions=154 errors=0 warnings=0/.test(checkText) && /scan=154\/154/.test(checkText);
    record(ERP_ACCEPTANCE_CHECKS[14], checkOk, `exit=${check.status} ${(check.stdout || "").trim().split("\n")[0] || "-"} scan154=${/scan=154\/154/.test(checkText)}`);
  } finally {
    // 无论成败都把 400 条核心策略恢复为 enforce 生效态，避免污染共享策略库。
    if (facet && facet.exitCode === null) {
      try {
        await upsertPolicies(templates, "enforce");
      } catch (e) { console.warn(`策略恢复告警：${e.message}`); }
    }
    for (const child of children.reverse()) await stopService(child);
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`ERP_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runErpAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`ERP_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}