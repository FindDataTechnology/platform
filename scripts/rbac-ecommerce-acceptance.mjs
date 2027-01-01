#!/usr/bin/env node
// 电商店面 storefront enforce 验收（us-rbac-ecommerce-enforce A1/A2/A3，可真跑复验）
//
// 起真实依赖：
//   · 真实 fd-erp-vertical-api（FastAPI + 共享 PG erp_rbac_pilot，租户 pilot_tenant，
//     ERP_RETAIL_CHANNEL=storefront、ERP_MERCHANT_TOKEN=merchant-token，默认 8130）
//   · 独立 Facet 裁决点（默认 3174，RBAC 策略面落 tide 库内隔离 schema ecommerce_acceptance）
//   · rbac-proxy（默认 3209，rbac/services/ecommerce.json 清单 enforce）
//
// 验证链路：
//   1) 真实上游直连 GET /shop/pilot_tenant/products 200（空目录也是合法读数）
//   2) 落库 ecommerce 团队授权 + viewer(27)/operator(72)/admin(74) 共 173 条核心角色策略，
//      先 shadow 再 enforce（岗位声明带团队前缀，满足岗位 ⊆ 团队保存期校验；隔离 schema 不污染共享策略）
//   3) shadow：viewer GET products 200 allow；viewer POST merchant/coupons 转发上游 201
//      + x-rbac-verdict=deny、x-rbac-mode=shadow 且建券 SHADOWBLK；operator POST 201 allow（SHADOWOK）
//   4) enforce：viewer GET 200 allow；viewer POST 403 RBAC_DENIED 且上游券列表无 ENFBLK；
//      operator POST 201 allow 且列表出现 ENFOK；无 RBAC 凭证 401；
//      仅带 RBAC 凭证缺商家令牌放行到上游仍被业务商家鉴权 401 AUTH_REQUIRED（两层鉴权正交）；
//      撤销 ecommerce-viewer-get-shop-tenant-products 后下一 GET 403、恢复同 ID 后下一 GET 200
//   5) onboarding check（A3）：全部服务清单 check 通过（errors=0、非缺仓告警=0），
//      enforce 覆盖 ≥11 且含 ecommerce
//
// 用法：
//   node scripts/rbac-ecommerce-acceptance.mjs
// 可选环境变量：FD_REPOS_ROOT、ECOMMERCE_UPSTREAM_PORT / ECOMMERCE_FACET_PORT / ECOMMERCE_PROXY_PORT、
//   ECOMMERCE_STACK_DIR、RBAC_IDENTITY_SECRET、ECOMMERCE_PLATFORM_PG_URI、ECOMMERCE_POLICY_PG_URI、
//   ECOMMERCE_MERCHANT_TOKEN

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { signIdentity } from "../lib/rbac-identity.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || (fs.existsSync("/Users/chengsishi/finddata") ? "/Users/chengsishi/finddata" : path.resolve(ROOT, "..")); // absolute-ok: local developer fallback to sibling repos; CI uses FD_REPOS_ROOT or ROOT/..
const STACK = process.env.ECOMMERCE_STACK_DIR || "/tmp/rbac-ecommerce-acceptance";
const LOG_DIR = path.join(STACK, "logs");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const MERCHANT_TOKEN = process.env.ECOMMERCE_MERCHANT_TOKEN || "merchant-token";
const POLICY_DB_BASE = process.env.ECOMMERCE_POLICY_PG_URI || "postgresql://fd@127.0.0.1:5432/tide";
const RBAC_SCHEMA = "ecommerce_acceptance";
const TEAM_ID = "ecommerce";
const TEAM_GRANT_POLICY_ID = `${TEAM_ID}-team-grant`;

export const ECOMMERCE_DEFAULT_PORTS = Object.freeze({ upstream: 8130, facet: 3174, proxy: 3209 });
export const ECOMMERCE_PORTS = Object.freeze({
  upstream: Number(process.env.ECOMMERCE_UPSTREAM_PORT || ECOMMERCE_DEFAULT_PORTS.upstream),
  facet: Number(process.env.ECOMMERCE_FACET_PORT || ECOMMERCE_DEFAULT_PORTS.facet),
  proxy: Number(process.env.ECOMMERCE_PROXY_PORT || ECOMMERCE_DEFAULT_PORTS.proxy),
});
export const ECOMMERCE_CORE_ROLES = Object.freeze(["viewer", "operator", "admin"]);
export const ECOMMERCE_CORE_POLICY_COUNT = 173;
export const ECOMMERCE_CORE_POLICY_BY_ROLE = Object.freeze({ viewer: 27, operator: 72, admin: 74 });
export const ECOMMERCE_VIEWER_POLICY_ID = "ecommerce-viewer-get-shop-tenant-products";
export const ECOMMERCE_OPERATOR_WRITE_POLICY_ID = "ecommerce-operator-post-shop-tenant-merchant-coupons";
export const ECOMMERCE_ACCEPTANCE_CHECKS = Object.freeze([
  "上游直连 GET /shop/pilot_tenant/products 200（pilot_tenant storefront）",
  "shadow 173 条核心角色策略落库",
  "shadow viewer GET /shop/pilot_tenant/products 200 allow",
  "shadow viewer POST merchant/coupons 201 verdict=deny mode=shadow 建 SHADOWBLK",
  "shadow 上游券列表出现 SHADOWBLK",
  "shadow operator POST merchant/coupons 201 allow 建 SHADOWOK",
  "shadow 上游券列表 2 张含 SHADOWBLK 与 SHADOWOK",
  "enforce 173 条核心角色策略落库",
  "enforce viewer GET /shop/pilot_tenant/products 200 allow",
  "enforce viewer POST merchant/coupons 403 RBAC_DENIED",
  "enforce viewer POST 被拒后上游券列表无 ENFBLK",
  "enforce operator POST merchant/coupons 201 allow 建 ENFOK",
  "enforce operator POST 后上游券列表出现 ENFOK",
  "enforce 无 RBAC 凭证 GET /shop/pilot_tenant/products 401",
  "enforce 仅带 RBAC 凭证缺商家令牌放行到上游仍 401（商家鉴权正交）",
  "enforce 撤销 viewer 读策略即拒 403",
  "enforce 恢复 viewer 读策略即放行 200",
  "onboarding check 清单 OK errors=0 enforce≥11 含 ecommerce",
]);

const FACET = `http://127.0.0.1:${ECOMMERCE_PORTS.facet}`;
const PROXY = `http://127.0.0.1:${ECOMMERCE_PORTS.proxy}`;
const UPSTREAM = `http://127.0.0.1:${ECOMMERCE_PORTS.upstream}`;
const PRODUCTS_PATH = "/shop/pilot_tenant/products";
const COUPONS_PATH = "/shop/pilot_tenant/merchant/coupons";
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

function corePolicyTemplates() {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "plan", "--service", "ecommerce", "--json"], { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`plan 失败：${out.stderr || out.stdout}`);
  const plan = JSON.parse(out.stdout);
  return (plan.policyTemplates || []).filter((t) => ECOMMERCE_CORE_ROLES.includes(t.role));
}

async function upsertPolicy(tpl, mode) {
  const body = {
    id: tpl.id,
    principal: tpl.principal,
    resource: tpl.resource,
    actions: tpl.actions,
    effect: tpl.effect || "allow",
    mode,
    note: tpl.title || tpl.id,
  };
  // 岗位声明必须归属团队（us-rbac-role-inheritance A2 保存期对拍）：role 策略带 teamId。
  if (tpl.principal?.kind === "role") body.teamId = TEAM_ID;
  const res = await fetch(`${FACET}/api/rbac/policies`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`策略落库失败 ${tpl.id}: ${res.status} ${await res.text()}`);
}

function teamGrantTemplate() {
  return {
    id: TEAM_GRANT_POLICY_ID,
    principal: { kind: "team", id: TEAM_ID },
    resource: "*",
    actions: ["read", "create", "update", "delete", "call"],
    effect: "allow",
    title: "ecommerce 团队授权（岗位声明只能收窄）",
  };
}

async function listPolicies() {
  const res = await fetch(`${FACET}/api/rbac/policies?includeRevoked=1`);
  if (!res.ok) throw new Error(`策略读面失败: ${res.status} ${await res.text()}`);
  return (await res.json()).policies || [];
}

function tokenFor(role) {
  return signIdentity({ kind: "agent", id: `ecommerce-acceptance-${role}`, teamId: TEAM_ID, roleId: role }, { secret: SECRET, ttlSec: 900, audience: "ecommerce", issuer: "facet" });
}

async function callProxy(method, pathname, { role = null, body = undefined, merchantToken = MERCHANT_TOKEN } = {}) {
  const headers = {};
  if (role) headers["x-rbac-identity"] = tokenFor(role);
  if (merchantToken) headers["x-erp-merchant-token"] = merchantToken;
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

function couponCodes(json) {
  const rows = json?.data?.coupons ?? json?.coupons ?? [];
  return Array.isArray(rows) ? rows.map((c) => String(c?.code ?? "")) : [];
}

async function listCouponCodes() {
  const r = await callProxy("GET", COUPONS_PATH, { role: "operator" });
  if (r.status !== 200) throw new Error(`券列表读面失败：${r.status} ${r.text.slice(0, 120)}`);
  return couponCodes(r.json);
}

function couponBody(code) {
  return { code, kind: "percent", value: 10 };
}

function runOnboardingCheck() {
  const out = spawnSync(process.execPath, ["scripts/rbac-onboarding.mjs", "check", "--json", "--repos-root", FD], { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) return { ok: false, detail: `exit=${out.status} ${(out.stderr || out.stdout || "").trim().slice(-200)}` };
  let summary;
  try { summary = JSON.parse(out.stdout); } catch (e) { return { ok: false, detail: `JSON 解析失败：${e.message}` }; }
  const enforceServices = (summary.rows || []).filter((r) => r.mode === "enforce").map((r) => r.service);
  const nonMissingWarnings = (summary.warnings || []).filter((w) => !/扫描仓库不存在|内部系统未配 scan/.test(String(w)));
  const ecommerceRow = (summary.rows || []).find((r) => r.service === "ecommerce");
  const ok = summary.ok === true
    && (summary.errors || []).length === 0
    && nonMissingWarnings.length === 0
    && (summary.services || 0) >= 20
    && (summary.totalActions || 0) >= 1016
    && enforceServices.length >= 11
    && enforceServices.includes("ecommerce")
    && ecommerceRow?.mode === "enforce";
  return {
    ok,
    detail: `services=${summary.services} actions=${summary.totalActions} errors=${(summary.errors || []).length} warnings=${(summary.warnings || []).length} enforce=${enforceServices.length} ecommerce=${ecommerceRow?.mode ?? "-"}`,
  };
}

export async function runEcommerceAcceptance() {
  const children = [];
  const rows = [];
  const record = (name, ok, detail) => {
    rows.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail}`);
  };

  // 端口与本地依赖前置检查（缺环境如实阻塞，不伪造）。
  const upstreamDir = path.join(FD, "fd-erp-vertical-api");
  const fdCli = path.join(upstreamDir, ".venv/bin/fd-erp-vertical-api");
  if (!fs.existsSync(path.join(upstreamDir, "fd_erp_vertical_api/storefront.py")) || !fs.existsSync(fdCli)) {
    console.error(`BLOCKED(needs-environment): 缺少真实上游 ${upstreamDir}（fd_erp_vertical_api/storefront.py 或 .venv/bin/fd-erp-vertical-api）`);
    return { blocked: true, rows, pass: 0, fail: 0 };
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules/express"))) {
    console.error("BLOCKED(needs-environment): 工作树缺少 node_modules（Facet 启动依赖 express）；请先安装依赖或软链主仓 node_modules");
    return { blocked: true, rows, pass: 0, fail: 0 };
  }

  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(STACK, "facet"), { recursive: true });
  const erpDataDir = path.join(STACK, "erp-data");
  fs.mkdirSync(erpDataDir, { recursive: true });
  // 策略落 tide 库内独立 schema，避免污染共享策略；结束时 drop。
  await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
  await rbacSchemaQuery(`CREATE SCHEMA ${RBAC_SCHEMA}`);

  const templates = corePolicyTemplates();
  const byRole = {};
  for (const t of templates) byRole[t.role] = (byRole[t.role] || 0) + 1;
  if (templates.length !== ECOMMERCE_CORE_POLICY_COUNT || JSON.stringify(byRole) !== JSON.stringify(ECOMMERCE_CORE_POLICY_BY_ROLE)) {
    throw new Error(`ecommerce 核心角色策略模板应为 ${ECOMMERCE_CORE_POLICY_COUNT} 条（${JSON.stringify(ECOMMERCE_CORE_POLICY_BY_ROLE)}），实际 ${templates.length} 条（${JSON.stringify(byRole)}）`);
  }
  if (!templates.some((t) => t.id === ECOMMERCE_VIEWER_POLICY_ID)) throw new Error(`缺少 viewer 读策略模板 ${ECOMMERCE_VIEWER_POLICY_ID}`);
  if (!templates.some((t) => t.id === ECOMMERCE_OPERATOR_WRITE_POLICY_ID)) throw new Error(`缺少 operator 写策略模板 ${ECOMMERCE_OPERATOR_WRITE_POLICY_ID}`);
  const coreIds = new Set(templates.map((t) => t.id));

  let facet = null;
  let proxy = null;
  try {
    // 1) 真实上游（FastAPI fd-erp-vertical-api storefront，商家令牌二次鉴权）
    const upstreamEnv = {
      ERP_TENANT_ID: "pilot_tenant",
      ERP_LEDGER_DATABASE_URL: process.env.ECOMMERCE_LEDGER_DATABASE_URL || "postgresql://fd@127.0.0.1:5432/erp_rbac_pilot",
      ERP_KERNEL_TRANSPORT: "inprocess",
      ERP_API_DATA_DIR: erpDataDir,
      ERP_RETAIL_CHANNEL: "storefront",
      ERP_MERCHANT_TOKEN: MERCHANT_TOKEN,
    };
    const upstream = spawnService("upstream", [fdCli, "serve", "--host", "127.0.0.1", "--port", String(ECOMMERCE_PORTS.upstream)], upstreamDir, upstreamEnv);
    children.push(upstream);
    await waitUp(`${UPSTREAM}${PRODUCTS_PATH}`, 45000, "fd-erp-vertical-api 上游");
    console.log(`READY upstream ${UPSTREAM} (fd-erp-vertical-api storefront tenant=pilot_tenant)`);

    // 直连上游确认店面路由本身可用（未带 RBAC 凭证）
    const direct = await fetch(`${UPSTREAM}${PRODUCTS_PATH}`, { redirect: "manual" });
    const directText = await direct.text();
    record(ECOMMERCE_ACCEPTANCE_CHECKS[0], direct.status === 200 && /"ok":true/.test(directText), `status=${direct.status} channel=${/"channel":"([^"]+)"/.exec(directText)?.[1] || "-"}`);

    // 2) 独立 Facet 裁决点（RBAC 策略面落 tide 库隔离 schema；platform bootstrap 走 facet 库）
    facet = spawnService("facet", [process.execPath, path.join(ROOT, "facet/index.js")], ROOT, {
      HOST: "127.0.0.1",
      PORT: String(ECOMMERCE_PORTS.facet),
      FACET_DATA_ROOT: path.join(STACK, "facet"),
      PLATFORM_PG_URI: process.env.ECOMMERCE_PLATFORM_PG_URI || "postgresql://fd@127.0.0.1:5432/facet",
      FACET_PG_URI: schemaPgUrl(),
      RBAC_IDENTITY_SECRET: SECRET,
      BENCH_KERNEL_DISCOVER: "0",
    });
    children.push(facet);
    await waitUp(`${FACET}/api/rbac/policies`, 60000, "Facet 裁决点");
    console.log(`READY facet ${FACET}`);

    // 3) 落库团队授权 + 173 条核心策略（先 shadow 档）并起 shadow 代理
    await upsertPolicy(teamGrantTemplate(), "shadow");
    for (const tpl of templates) await upsertPolicy(tpl, "shadow");
    const shadowLive = await listPolicies();
    const shadowCore = shadowLive.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "shadow");
    record(ECOMMERCE_ACCEPTANCE_CHECKS[1], shadowCore.length === ECOMMERCE_CORE_POLICY_COUNT, `shadow-core=${shadowCore.length}/${ECOMMERCE_CORE_POLICY_COUNT} byRole=${JSON.stringify(byRole)}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/ecommerce.json", "--port", String(ECOMMERCE_PORTS.proxy), "--facet", FACET, "--upstream", `ecommerce=${UPSTREAM}`, "--mode", "shadow"], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(shadow)");
    console.log(`READY rbac-proxy ${PROXY} mode=shadow`);

    const shRead = await callProxy("GET", PRODUCTS_PATH, { role: "viewer", merchantToken: null });
    record(ECOMMERCE_ACCEPTANCE_CHECKS[2], shRead.status === 200 && shRead.verdict === "allow" && shRead.mode === "shadow", `status=${shRead.status} verdict=${shRead.verdict} mode=${shRead.mode}`);

    const shBlk = await callProxy("POST", COUPONS_PATH, { role: "viewer", body: couponBody("SHADOWBLK") });
    record(ECOMMERCE_ACCEPTANCE_CHECKS[3], shBlk.status === 201 && /deny/.test(shBlk.verdict || "") && shBlk.mode === "shadow" && shBlk.json?.data?.code === "SHADOWBLK", `status=${shBlk.status} verdict=${shBlk.verdict} mode=${shBlk.mode} code=${shBlk.json?.data?.code ?? "-"}`);

    const shCodes1 = await listCouponCodes();
    record(ECOMMERCE_ACCEPTANCE_CHECKS[4], shCodes1.includes("SHADOWBLK"), `coupons=${shCodes1.join(",") || "-"}`);

    const shOp = await callProxy("POST", COUPONS_PATH, { role: "operator", body: couponBody("SHADOWOK") });
    record(ECOMMERCE_ACCEPTANCE_CHECKS[5], shOp.status === 201 && shOp.verdict === "allow" && shOp.mode === "shadow" && shOp.json?.data?.code === "SHADOWOK", `status=${shOp.status} verdict=${shOp.verdict} mode=${shOp.mode} code=${shOp.json?.data?.code ?? "-"}`);

    const shCodes2 = await listCouponCodes();
    record(ECOMMERCE_ACCEPTANCE_CHECKS[6], shCodes2.length === 2 && shCodes2.includes("SHADOWBLK") && shCodes2.includes("SHADOWOK"), `coupons=${shCodes2.join(",") || "-"}`);

    // 4) 切 enforce：策略 mode 改 enforce、重启代理按清单 enforce 档
    await stopService(proxy);
    proxy = null;
    await upsertPolicy(teamGrantTemplate(), "enforce");
    for (const tpl of templates) await upsertPolicy(tpl, "enforce");
    const live = await listPolicies();
    const activeCore = live.filter((p) => coreIds.has(p.id) && !p.revokedAt && p.mode === "enforce");
    record(ECOMMERCE_ACCEPTANCE_CHECKS[7], activeCore.length === ECOMMERCE_CORE_POLICY_COUNT, `active-core=${activeCore.length}/${ECOMMERCE_CORE_POLICY_COUNT} template=${templates.length}`);

    proxy = spawnService("rbac-proxy", [process.execPath, "scripts/rbac-proxy.mjs", "--manifest", "rbac/services/ecommerce.json", "--port", String(ECOMMERCE_PORTS.proxy), "--facet", FACET, "--upstream", `ecommerce=${UPSTREAM}`], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
    children.push(proxy);
    await waitUp(`${PROXY}/health`, 15000, "rbac-proxy(enforce)");
    console.log(`READY rbac-proxy ${PROXY} mode=enforce`);

    const enRead = await callProxy("GET", PRODUCTS_PATH, { role: "viewer", merchantToken: null });
    record(ECOMMERCE_ACCEPTANCE_CHECKS[8], enRead.status === 200 && enRead.verdict === "allow" && enRead.mode === "enforce", `status=${enRead.status} verdict=${enRead.verdict} mode=${enRead.mode}`);

    const enBlk = await callProxy("POST", COUPONS_PATH, { role: "viewer", body: couponBody("ENFBLK") });
    record(ECOMMERCE_ACCEPTANCE_CHECKS[9], enBlk.status === 403 && /"code":"RBAC_DENIED"/.test(enBlk.text) && /"mode":"enforce"/.test(enBlk.text), `status=${enBlk.status} code=${/"code":"([^"]+)"/.exec(enBlk.text)?.[1] || "-"}`);

    const enCodesAfterBlk = await listCouponCodes();
    record(ECOMMERCE_ACCEPTANCE_CHECKS[10], !enCodesAfterBlk.includes("ENFBLK") && enCodesAfterBlk.length === 2, `coupons=${enCodesAfterBlk.join(",") || "-"}`);

    const enOp = await callProxy("POST", COUPONS_PATH, { role: "operator", body: couponBody("ENFOK") });
    record(ECOMMERCE_ACCEPTANCE_CHECKS[11], enOp.status === 201 && enOp.verdict === "allow" && enOp.mode === "enforce" && enOp.json?.data?.code === "ENFOK", `status=${enOp.status} verdict=${enOp.verdict} mode=${enOp.mode} code=${enOp.json?.data?.code ?? "-"}`);

    const enCodesAfterOp = await listCouponCodes();
    record(ECOMMERCE_ACCEPTANCE_CHECKS[12], enCodesAfterOp.length === 3 && enCodesAfterOp.includes("ENFOK") && !enCodesAfterOp.includes("ENFBLK"), `coupons=${enCodesAfterOp.join(",") || "-"}`);

    const noAuth = await callProxy("GET", PRODUCTS_PATH, { merchantToken: null });
    record(ECOMMERCE_ACCEPTANCE_CHECKS[13], noAuth.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(noAuth.text), `status=${noAuth.status} body=${noAuth.text.replace(/\s+/g, " ").slice(0, 110)}`);

    // 两层鉴权正交：RBAC 放行（operator allow）但缺 X-ERP-Merchant-Token → 上游商家鉴权 401 AUTH_REQUIRED
    const noMerchant = await callProxy("POST", COUPONS_PATH, { role: "operator", body: couponBody("ORTHBLK"), merchantToken: null });
    record(ECOMMERCE_ACCEPTANCE_CHECKS[14], noMerchant.status === 401 && noMerchant.verdict === "allow" && noMerchant.mode === "enforce" && /"code":"AUTH_REQUIRED"/.test(noMerchant.text), `status=${noMerchant.status} verdict=${noMerchant.verdict} mode=${noMerchant.mode} body=${noMerchant.text.replace(/\s+/g, " ").slice(0, 100)}`);

    const revoke = await fetch(`${FACET}/api/rbac/policies/${ECOMMERCE_VIEWER_POLICY_ID}`, { method: "DELETE" });
    const afterRevoke = await callProxy("GET", PRODUCTS_PATH, { role: "viewer", merchantToken: null });
    record(ECOMMERCE_ACCEPTANCE_CHECKS[15], revoke.ok && afterRevoke.status === 403 && /"code":"RBAC_DENIED"/.test(afterRevoke.text), `revoke=${revoke.status} status=${afterRevoke.status} verdict=${afterRevoke.verdict}`);

    const viewerTpl = templates.find((t) => t.id === ECOMMERCE_VIEWER_POLICY_ID);
    await upsertPolicy(viewerTpl, "enforce");
    const afterRestore = await callProxy("GET", PRODUCTS_PATH, { role: "viewer", merchantToken: null });
    record(ECOMMERCE_ACCEPTANCE_CHECKS[16], afterRestore.status === 200 && afterRestore.verdict === "allow" && afterRestore.mode === "enforce", `status=${afterRestore.status} verdict=${afterRestore.verdict} mode=${afterRestore.mode}`);

    // 5) A3：全部服务清单 onboarding check（errors=0、非缺仓告警=0、enforce ≥11 含 ecommerce）
    const check = runOnboardingCheck();
    record(ECOMMERCE_ACCEPTANCE_CHECKS[17], check.ok, check.detail);
  } finally {
    for (const child of children.reverse()) await stopService(child);
    // 清理隔离 schema，不污染共享策略库。
    try {
      await rbacSchemaQuery(`DROP SCHEMA IF EXISTS ${RBAC_SCHEMA} CASCADE`);
    } catch (e) { console.warn(`隔离 schema 清理告警：${e.message}`); }
  }

  const pass = rows.filter((r) => r.ok).length;
  const fail = rows.length - pass;
  console.log(`ECOMMERCE_ENFORCE_ACCEPTANCE ${pass}/${rows.length} passed`);
  if (fail > 0) console.log(`日志：${LOG_DIR}`);
  return { blocked: false, rows, pass, fail };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runEcommerceAcceptance()
    .then((r) => {
      if (r.blocked) process.exitCode = 2;
      else if (r.fail > 0) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(`ECOMMERCE_ENFORCE_ACCEPTANCE_ERROR ${e.message}`);
      process.exitCode = 1;
    });
}