#!/usr/bin/env node
// 本地整套 RBAC 运行栈（本机一键跑通）
//
// 把 19 个 enforce 外部服务清单对应的「真实上游 + rbac-proxy」全部起在本机，
// 统一指向本机独立启动的 Facet 裁决点（带 RBAC_IDENTITY_SECRET，共享 tide PG 里
// 已落库的角色策略；缺策略时按清单 plan 自动补齐），并逐个做三件运行时实证：
//   1) 授权读 → allow + 200/3xx（x-rbac-mode=enforce）
//   2) viewer 未授权写 → 403 RBAC_DENIED（请求不触达上游）
//   3) 无 RBAC 凭证 → 401 RBAC_IDENTITY_REQUIRED
//
// 用法：
//   node scripts/rbac-local-stack.mjs up       # 起栈 + 校验策略 + 全量 verify
//   node scripts/rbac-local-stack.mjs verify   # 对已起栈重跑全量实证
//   node scripts/rbac-local-stack.mjs status   # 查看端口与 health
//   node scripts/rbac-local-stack.mjs down     # 停掉本脚本起的进程
//
// 端口约定（避开本机常用 3155 Facet / 8100-8146 试点端口）：
//   上游 8202-8248；代理 3250-3269；本栈 Facet 3270。
// 说明：research 通过 scripts/rbac-research-upstream.mjs 对 DAAS SQLite 副本提供真实只读/写 REST 试点上游；
// acp-chat 是 Facet 宿主内建强制（rbacMiddleware），不走代理，不在本栈代理范围内。

import { spawn, execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FD = process.env.FD_REPOS_ROOT || path.resolve(ROOT, "..");
const STACK = process.env.RBAC_LOCAL_STACK || "/tmp/rbac-local-stack";
// 知验台源码仓已改名 zhiyantai-internal；旧工作区目录名仍兼容（可用 ZHIYANTAI_REPO_DIR 显式指定）。
const ZHIYANTAI_REPO = process.env.ZHIYANTAI_REPO_DIR || [path.join(FD, "zhiyantai-internal"), path.join(FD, "law-bench-internal")].find((d) => fs.existsSync(d)) || path.join(FD, "zhiyantai-internal");
const SECRET = process.env.RBAC_IDENTITY_SECRET || "local-rbac-identity-secret-0123456789";
const FACET_PORT = 3270;
const FACET_URL = `http://127.0.0.1:${FACET_PORT}`;
const STATE_FILE = path.join(STACK, "state.json");
const LOG_DIR = path.join(STACK, "logs");
const DS = "postgresql://fd@127.0.0.1:5432/erp_rbac_pilot";
// 宿主内建强制的内部服务（不走 rbac-proxy，但同样需要落角色策略并做隔离实证）。
const HOST_INTERNAL_SERVICES = ["acp-chat"];
// 岗位策略保存面（us-rbac-role-inheritance A2）要求 role 声明带团队归属且 ⊆ 团队授权；
// 本地栈补齐缺失策略时统一挂到这个验收团队，并先落一条覆盖全动作的团队授权。
const STACK_TEAM = "rbac-local-stack";

const p = (...xs) => path.join(...xs);

function upstreamDefs() {
  const erpEnv = {
    ERP_TENANT_ID: "pilot_tenant",
    ERP_LEDGER_DATABASE_URL: DS,
    ERP_KERNEL_TRANSPORT: "inprocess",
    ERP_API_DATA_DIR: p(STACK, "erp-data"),
    ERP_PAGESET_AUTH: JSON.stringify({
      "supply-chain.se": ["crm.read"],
      "supply-chain.ue": ["catalog.read"],
      "agriculture.entry": ["agri.read"],
      "restaurant.ops": ["restaurant.read"],
      "hotel.ops": ["hotel.read"],
      "supply-chain.fi": ["finance.read"],
      "supply-chain.wh": ["inventory.read"],
      "supply-chain.sp": ["po.read", "po.accept", "delivery.feedback", "statement.read", "invoice.upload"],
    }),
    ERP_FINANCE_STAFF: JSON.stringify({ read: ["finance-1"], write: ["finance-1"], confirm: ["finance-1"] }),
  };
  return [
    {
      name: "erp-core",
      cwd: p(FD, "fd-erp-vertical-api"),
      cmd: [p(FD, "fd-erp-vertical-api", ".venv/bin/fd-erp-vertical-api"), "serve", "--host", "127.0.0.1", "--port", "8202"],
      env: erpEnv,
      probe: "http://127.0.0.1:8202/erp/supply-chain/v1/se/leads",
    },
    {
      name: "erp-storefront",
      cwd: p(FD, "fd-erp-vertical-api"),
      cmd: [p(FD, "fd-erp-vertical-api", ".venv/bin/fd-erp-vertical-api"), "serve", "--host", "127.0.0.1", "--port", "8203"],
      env: { ...erpEnv, ERP_RETAIL_CHANNEL: "storefront", ERP_MERCHANT_TOKEN: "merchant-token" },
      probe: "http://127.0.0.1:8203/shop/pilot_tenant/products",
    },
    {
      name: "shop-directory",
      cwd: p(FD, "fd-shop-directory"),
      cmd: [p(FD, "fd-juchuang/server/.venv/bin/python"), "-m", "fd_shop_directory.cli", "serve", "--host", "127.0.0.1", "--port", "8204", "--data", p(STACK, "shop-directory/shops.jsonl")],
      env: {
        PYTHONPATH: p(FD, "fd-shop-directory"),
        SHOP_DIRECTORY_DATA: p(STACK, "shop-directory/shops.jsonl"),
        SHOP_DIRECTORY_WRITE_TOKEN: "shop-write-token",
      },
      probe: "http://127.0.0.1:8204/directory/shops",
    },
    {
      name: "knowledge",
      cwd: p(FD, "fd-knowledge"),
      cmd: ["node", "src/cli.js", "serve", "--port", "8205", "--data-dir", p(STACK, "knowledge")],
      env: {},
      probe: "http://127.0.0.1:8205/api/knowledge/health",
    },
    {
      name: "juchuang",
      cwd: p(FD, "fd-juchuang/server"),
      cmd: [p(FD, "fd-juchuang/server/.venv/bin/uvicorn"), "fd_juchuang_api.main:app", "--host", "127.0.0.1", "--port", "8206"],
      env: {
        PYTHONPATH: p(FD, "fd-juchuang/server"),
        FD_JUCHUANG_DB: p(STACK, "juchuang/juchuang.db"),
        FD_JUCHUANG_AUTH_DEV_TOKENS: "token1=user_a",
      },
      probe: "http://127.0.0.1:8206/api/v1/screenplay/projects",
    },
    {
      name: "zhengxin",
      cwd: p(FD, "fd-zhengxin/server"),
      cmd: [p(FD, "fd-zhengxin/server/.venv/bin/uvicorn"), "fd_zhengxin_api.main:app", "--host", "127.0.0.1", "--port", "8207"],
      env: {
        PYTHONPATH: p(FD, "fd-zhengxin/server"),
        FDZX__DB: p(STACK, "zhengxin/personal.db"),
        FDZX__AUTH_DEV_TOKENS: "token1=user_a",
      },
      probe: "http://127.0.0.1:8207/api/v1/me",
    },
    {
      name: "zhesi",
      cwd: p(FD, "fd-zhesi/server"),
      cmd: [p(FD, "fd-juchuang/server/.venv/bin/uvicorn"), "fd_zhesi_api.main:app", "--host", "127.0.0.1", "--port", "8208"],
      env: {
        PYTHONPATH: p(FD, "fd-zhesi/server"),
        FD_ZHESI_AUTH_DEV_TOKENS: "token1=user_a",
        FD_ZHESI_DB: p(STACK, "zhesi/zhesi.db"),
      },
      probe: "http://127.0.0.1:8208/api/v1/cards/annals",
    },
    {
      name: "shilun",
      cwd: p(FD, "fd-shilun/server"),
      cmd: [p(FD, "fd-shilun/server/.venv/bin/uvicorn"), "fd_shilun_api.main:app", "--host", "127.0.0.1", "--port", "8217"],
      env: {
        PYTHONPATH: p(FD, "fd-shilun/server"),
        FD_SHILUN_DB: p(STACK, "shilun/shilun.db"),
        FD_SHILUN_AUTH_DEV_TOKENS: "token1=user_a",
      },
      probe: "http://127.0.0.1:8217/api/v1/gov/doctypes",
    },
    {
      name: "file-service",
      cwd: p(FD, "fd-file-service"),
      cmd: [p(FD, "fd-file-service/.venv/bin/uvicorn"), "fd_file_service.app:app", "--host", "127.0.0.1", "--port", "8228"],
      env: {
        PYTHONPATH: p(FD, "fd-file-service"),
        FILE_DATABASE_URL: `sqlite:///${p(STACK, "file/file.db")}`,
        FILE_S3_ENDPOINT: "http://127.0.0.1:9019",
        FILE_S3_ACCESS_KEY: "local",
        FILE_S3_SECRET_KEY: "local-secret",
      },
      probe: "http://127.0.0.1:8228/files?owner=user_a",
    },
    {
      name: "open-data-control",
      cwd: p(STACK, "open-data"),
      cmd: [p(FD, "fd-open-data-mcp/.venv/bin/fd-open-data-mcp"), "serve", "--transport", "http", "--port", "8241"],
      env: {
        FD_OPEN_DATA_MCP_DATABASE_URL: `sqlite:///${p(STACK, "open-data/od.db")}`,
        SCOPE_API_TOKEN: "scope-token",
      },
      probe: "http://127.0.0.1:8241/scopes",
    },
    {
      name: "edu-lti",
      cwd: p(FD, "fd-industry-data"),
      cmd: [p(FD, "fd-industry-data/.venv/bin/uvicorn"), "edu_assembly.lti.app:app", "--host", "127.0.0.1", "--port", "8242"],
      env: {
        PYTHONPATH: p(FD, "fd-industry-data"),
        LTI_AUTH_URL: "http://127.0.0.1:9019/auth",
        LTI_CLIENT_ID: "local-client",
        LTI_DEPLOYMENT_ID: "local-deploy",
        LTI_PLATFORM_JWKS_URL: "http://127.0.0.1:9019/jwks",
        LTI_TOKEN_URL: "http://127.0.0.1:9019/token",
        LTI_TOOL_BASE_URL: "http://127.0.0.1:8242",
        LTI_TOOL_PRIVATE_KEY: "local-dummy-key",
        LTI_TOOL_KID: "local-kid",
        EDU_COURSE_DIR: p(STACK, "edu-courses"),
      },
      probe: "http://127.0.0.1:8242/lti/login",
    },
    {
      name: "wanxing",
      cwd: p(FD, "fd-wanxing"),
      cmd: ["node", "services/wanxing-facade/index.js"],
      env: {
        SUB2API_BASE_URL: "http://127.0.0.1:9019",
        PACKS_INTERNAL_BASE_URL: "http://127.0.0.1:9019",
        WANXING_PORT: "8243",
        WANXING_DATA_ROOT: p(STACK, "wanxing"),
        WANXING_CONSOLE_TOKEN: "pilot-console-token",
      },
      probe: "http://127.0.0.1:8243/api/wanxing/v1/status",
    },
    {
      name: "paper-trading",
      cwd: p(FD, "fd-paper-trading"),
      cmd: [p(FD, "fd-paper-trading/.venv/bin/uvicorn"), "fd_paper_trading.main:app", "--host", "127.0.0.1", "--port", "8244"],
      env: {
        PYTHONPATH: p(FD, "fd-paper-trading/src"),
        DATABASE_URL: `sqlite+aiosqlite:///${p(STACK, "paper/pt.db")}`,
      },
      probe: "http://127.0.0.1:8244/api/v1/accounts",
    },
    {
      name: "lex",
      cwd: p(FD, "fd-lex/server"),
      cmd: [p(FD, "fd-lex/server/.venv/bin/uvicorn"), "fd_lex_api.main:app", "--host", "127.0.0.1", "--port", "8245"],
      env: {
        PYTHONPATH: p(FD, "fd-lex/server"),
        INTERNAL_API_TOKEN: "lex-admin-token",
        DATABASE_URL: `sqlite:///${p(STACK, "lex/lex.db")}`,
        METERING_AUTO_CREATE_TABLES: "true",
      },
      probe: "http://127.0.0.1:8245/api/admin/plans",
    },
    {
      name: "wire",
      cwd: p(FD, "fd-wire/api"),
      cmd: [p(FD, "fd-wire/api/.venv/bin/uvicorn"), "fd_wire_api.app:app", "--host", "127.0.0.1", "--port", "8246"],
      env: {
        PYTHONPATH: p(FD, "fd-wire/api"),
        FD_WIRE_DATABASE_URL: `sqlite:///${p(STACK, "wire/fd_wire_api.db")}`,
        FD_WIRE_DATASETS_DATABASE_URL: `sqlite:///${p(STACK, "wire/fd_wire_datasets.db")}`,
        FD_WIRE_ENTITIES_DATABASE_URL: `sqlite:///${p(STACK, "wire/fd_wire_entities.db")}`,
        FD_WIRE_PACKS_DATABASE_URL: `sqlite:///${p(STACK, "wire/fd_wire_packs.db")}`,
        FD_WIRE_SCHEDULES_DATABASE_URL: `sqlite:///${p(STACK, "wire/fd_wire_schedules.db")}`,
        FD_WIRE_ADMIN_TOKEN: "wire-admin-token",
      },
      probe: "http://127.0.0.1:8246/api/v1/plans",
    },
    {
      name: "research",
      cwd: ROOT,
      cmd: ["node", p(ROOT, "scripts/rbac-research-upstream.mjs"), "--db", p(STACK, "research/daas.db"), "--port", "8247"],
      env: {},
      probe: "http://127.0.0.1:8247/api/research/series?limit=1",
    },
    {
      name: "zhiyantai",
      cwd: ZHIYANTAI_REPO,
      cmd: [p(ZHIYANTAI_REPO, ".venv/bin/python"), "-m", "uvicorn", "src.web.app:app", "--host", "127.0.0.1", "--port", "8248"],
      env: {
        database_url: process.env.ZHIYANTAI_RBAC_DSN || process.env.LAW_BENCH_RBAC_DSN || "postgresql://fd@127.0.0.1:5432/law_bench_rbac_test",
        DATABASE_URL: process.env.LAW_BENCH_RBAC_DSN || "postgresql://fd@127.0.0.1:5432/law_bench_rbac_test",
      },
      probe: "http://127.0.0.1:8248/healthz",
    },
  ];
}

let LAW_BENCH_KEY = "";
function ensureLawBenchKey() {
  if (LAW_BENCH_KEY) return LAW_BENCH_KEY;
  const keyFile = p(STACK, "zhiyantai.key");
  if (fs.existsSync(keyFile)) {
    const saved = fs.readFileSync(keyFile, "utf8").trim();
    if (saved) { LAW_BENCH_KEY = saved; return LAW_BENCH_KEY; }
  }
  const dsn = process.env.LAW_BENCH_RBAC_DSN || "postgresql://fd@127.0.0.1:5432/law_bench_rbac_test";
  const code = "from src.web.auth.apikey import create_key; print(create_key('rbac-local-probe','rbac-local-stack',['content:read','content:write']))";
  const out = execFileSync(p(ZHIYANTAI_REPO, ".venv/bin/python"), ["-c", code], {
    cwd: ZHIYANTAI_REPO,
    encoding: "utf8",
    env: childEnv({ database_url: dsn, DATABASE_URL: dsn }),
  });
  LAW_BENCH_KEY = out.trim().split(/\s+/).pop();
  fs.mkdirSync(STACK, { recursive: true });
  fs.writeFileSync(keyFile, LAW_BENCH_KEY);
  return LAW_BENCH_KEY;
}

// 服务 → 代理端口 / 上游 / 授权读路径 / 额外业务头
const SERVICES = [
  { service: "erp", port: 3250, upstream: "http://127.0.0.1:8202", read: "/erp/supply-chain/v1/pagesets", headers: { "x-erp-tenant": "pilot_tenant" } },
  { service: "agriculture", port: 3251, upstream: "http://127.0.0.1:8202", read: "/erp/agriculture/v1/master/base", headers: { "x-erp-tenant": "pilot_tenant", "x-erp-staff": "staff-1" } },
  { service: "restaurant", port: 3252, upstream: "http://127.0.0.1:8202", read: "/erp/restaurant/v1/members", headers: { "x-erp-tenant": "pilot_tenant", "x-erp-staff": "staff-1" } },
  { service: "hotel", port: 3253, upstream: "http://127.0.0.1:8202", read: "/erp/hotel/v1/availability?day=2026-12-28", headers: { "x-erp-tenant": "pilot_tenant", "x-erp-customer": "cust-pilot-0001", "x-erp-staff": "staff-1" } },
  { service: "ecommerce", port: 3254, upstream: "http://127.0.0.1:8203", read: "/shop/pilot_tenant/products" },
  { service: "shop-directory", port: 3255, upstream: "http://127.0.0.1:8204", read: "/directory/shops" },
  { service: "knowledge", port: 3256, upstream: "http://127.0.0.1:8205", read: "/api/knowledge/health" },
  { service: "juchuang", port: 3257, upstream: "http://127.0.0.1:8206", read: "/api/v1/screenplay/projects", headers: { authorization: "Bearer token1" } },
  { service: "zhengxin", port: 3258, upstream: "http://127.0.0.1:8207", read: "/api/v1/me", headers: { authorization: "Bearer token1" } },
  { service: "zhesi", port: 3259, upstream: "http://127.0.0.1:8208", read: "/api/v1/cards/annals", headers: { authorization: "Bearer token1" } },
  { service: "shilun", port: 3260, upstream: "http://127.0.0.1:8217", read: "/api/v1/gov/doctypes", headers: { authorization: "Bearer token1" } },
  { service: "file-service", port: 3261, upstream: "http://127.0.0.1:8228", read: "/files?owner=user_a" },
  { service: "open-data-control", port: 3262, upstream: "http://127.0.0.1:8241", read: "/scopes", headers: { authorization: "Bearer scope-token" } },
  { service: "edu-lti", port: 3263, upstream: "http://127.0.0.1:8242", read: "/lti/login", requireRedirect: true },
  { service: "wanxing", port: 3264, upstream: "http://127.0.0.1:8243", read: "/api/wanxing/v1/status" },
  { service: "paper-trading", port: 3265, upstream: "http://127.0.0.1:8244", read: "/api/v1/accounts", paperAuth: true },
  { service: "lex", port: 3266, upstream: "http://127.0.0.1:8245", read: "/api/admin/plans", headers: { "x-admin-token": "lex-admin-token" } },
  { service: "wire", port: 3267, upstream: "http://127.0.0.1:8246", read: "/api/v1/plans" },
  { service: "research", port: 3268, upstream: "http://127.0.0.1:8247", read: "/api/research/series?limit=5" },
  { service: "zhiyantai", port: 3269, upstream: "http://127.0.0.1:8248", read: "/api/rubrics" },
];

// 只把工作树里当前确为 enforce 的外部清单纳入本地栈（未切 enforce 的不冒充 ready）。
function activeServices() {
  return SERVICES.filter((s) => {
    const m = JSON.parse(fs.readFileSync(p(ROOT, "rbac/services", `${s.service}.json`), "utf8"));
    return m.mode === "enforce";
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch { return { pids: [], startedAt: null }; }
}
function saveState(s) {
  fs.mkdirSync(STACK, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
}
function log(n, m) { console.log(m); }
function childEnv(extra) {
  return { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:${process.env.PATH || ""}`, ...extra };
}

function spawnDetached(name, cmd, cwd, env) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const out = fs.openSync(p(LOG_DIR, `${name}.log`), "a");
  const child = spawn(cmd[0], cmd.slice(1), {
    cwd,
    env: childEnv(env),
    detached: true,
    stdio: ["ignore", out, out],
  });
  child.unref();
  return child.pid;
}

async function waitUp(url, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = "";
  while (Date.now() < deadline) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1500);
      const res = await fetch(url, { signal: ctrl.signal, redirect: "manual" });
      clearTimeout(t);
      if (res.status < 500) return { ok: true, status: res.status };
      lastErr = `status ${res.status}`;
    } catch (e) { lastErr = e.message; }
    await sleep(350);
  }
  return { ok: false, error: lastErr };
}

function prepData() {
  fs.rmSync(STACK, { recursive: true, force: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  for (const d of ["erp-data", "shop-directory", "knowledge", "juchuang", "zhengxin", "zhesi", "shilun", "file", "open-data", "edu-courses", "wanxing", "paper", "lex", "wire", "research", "facet"]) {
    fs.mkdirSync(p(STACK, d), { recursive: true });
  }
  // ERP 主数据：带一份已确认客户档案（hotel.read 的 UE 客户身份闸取实体快照）
  const erpDataSrc = p(FD, "fd-erp-vertical-api/data");
  if (fs.existsSync(erpDataSrc)) {
    for (const f of fs.readdirSync(erpDataSrc)) {
      if (f.includes("pilot_tenant")) fs.copyFileSync(p(erpDataSrc, f), p(STACK, "erp-data", f));
    }
  }
  const custEvent = {
    schema: "erp.master.v1", event: "create", request_id: "local-pilot-cust-req", entity_id: "cust-pilot-0001",
    kind: "customer", tenant_id: "pilot_tenant", payload: { code: "LOCAL-CUST-1", name: "Local Pilot Customer", sales_rep: "staff-1" },
    status: "confirmed", requested_by: "local-stack", decided_by: "owner",
  };
  fs.appendFileSync(p(STACK, "erp-data/masterdata-pilot_tenant.jsonl"), JSON.stringify(custEvent) + "\n");
  const suppEvent = {
    schema: "erp.master.v1", event: "create", request_id: "local-pilot-supp-req", entity_id: "supp-pilot-0001",
    kind: "supplier", tenant_id: "pilot_tenant", payload: { code: "LOCAL-SUPP-1", name: "Local Pilot Supplier" },
    status: "confirmed", requested_by: "local-stack", decided_by: "owner",
  };
  fs.appendFileSync(p(STACK, "erp-data/masterdata-pilot_tenant.jsonl"), JSON.stringify(suppEvent) + "\n");
  // open-data：复用已迁移并 seed 过 TEST_IND 的 SQLite 文件
  const odSrc = "/tmp/open-data-rbac/od.db";
  if (fs.existsSync(odSrc)) {
    for (const suf of ["", "-shm", "-wal"]) {
      if (fs.existsSync(odSrc + suf)) fs.copyFileSync(odSrc + suf, p(STACK, "open-data/od.db" + suf));
    }
  }
  else throw new Error(`缺少 open-data 种子库 ${odSrc}（需要 fd-open-data-mcp migrate + seed TEST_IND）`);
  // wire：复制仓库现成 SQLite（隔离测试数据，不写用户仓）
  for (const f of ["fd_wire_api.db", "fd_wire_datasets.db", "fd_wire_entities.db", "fd_wire_packs.db", "fd_wire_schedules.db"]) {
    const src = p(FD, "fd-wire/api", f);
    if (fs.existsSync(src)) fs.copyFileSync(src, p(STACK, "wire", f));
  }
  // research：复制 DAAS 真实 SQLite 副本（隔离测试数据，不写用户 DAAS 原库）；缺库时上游脚本自动建表+种子
  const daasDb = p(FD, "DAAS/daas.db");
  if (fs.existsSync(daasDb)) fs.copyFileSync(daasDb, p(STACK, "research/daas.db"));
  // paper-trading：初始 schema
  const env = childEnv({ PYTHONPATH: p(FD, "fd-paper-trading/src"), DATABASE_URL: `sqlite+aiosqlite:///${p(STACK, "paper/pt.db")}` });
  const r = spawnSync(p(FD, "fd-paper-trading/.venv/bin/alembic"), ["upgrade", "head"], { cwd: p(FD, "fd-paper-trading"), env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`paper-trading alembic 失败：${(r.stderr || r.stdout || "").slice(-400)}`);
}

async function startFacet() {
  const pid = spawnDetached("facet", ["node", "facet/index.js"], ROOT, {
    HOST: "127.0.0.1",
    PORT: String(FACET_PORT),
    FACET_DATA_ROOT: p(STACK, "facet"),
    // Facet 本地必需 PG URL（2026-12-26 起 fail-closed）；策略面仍落共享 tide 库。
    PLATFORM_PG_URI: "postgresql://fd@127.0.0.1:5432/facet",
    FACET_PG_URI: "postgresql://fd@127.0.0.1:5432/tide",
    TIDE_PG_HOST: "127.0.0.1",
    TIDE_PG_PORT: "5432",
    TIDE_PG_USER: "fd",
    TIDE_PG_DATABASE: "tide",
    BENCH_KERNEL_DISCOVER: "0",
    RBAC_IDENTITY_SECRET: SECRET,
  });
  const up = await waitUp(`${FACET_URL}/api/rbac/policies`, 60000);
  if (!up.ok) throw new Error(`Facet ${FACET_PORT} 未就绪：${up.error}（见 ${p(LOG_DIR, "facet.log")}）`);
  return pid;
}

function planFor(service) {
  const out = execFileSync("node", ["scripts/rbac-onboarding.mjs", "plan", "--service", service, "--json"], { cwd: ROOT, encoding: "utf8" });
  return JSON.parse(out);
}

function policyPostBody(tpl) {
  return {
    id: tpl.id,
    principal: tpl.principal,
    ...(tpl.principal?.kind === "role" ? { teamId: STACK_TEAM } : {}),
    resource: tpl.resource,
    actions: tpl.actions,
    effect: tpl.effect || "allow",
    mode: "enforce",
    note: tpl.title || tpl.id,
  };
}

async function postPolicy(body) {
  const r = await fetch(`${FACET_URL}/api/rbac/policies`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`策略补齐失败 ${body.id}: ${r.status} ${await r.text()}`);
}

async function ensurePolicies() {
  const res = await fetch(`${FACET_URL}/api/rbac/policies`);
  const data = await res.json();
  const active = new Set((data.policies || []).filter((x) => !x.revokedAt).map((x) => x.id));
  let added = 0, present = 0;
  const teamGrantId = `${STACK_TEAM}-team-grant`;
  if (!active.has(teamGrantId)) {
    await postPolicy({
      id: teamGrantId,
      principal: { kind: "team", id: STACK_TEAM },
      resource: "*",
      actions: ["read", "create", "update", "delete", "call"],
      effect: "allow",
      mode: "enforce",
      note: "rbac local stack team grant",
    });
    added++;
  }
  for (const svc of [...activeServices().map((s) => s.service), ...HOST_INTERNAL_SERVICES]) {
    const plan = planFor(svc);
    for (const tpl of plan.policyTemplates || []) {
      if (active.has(tpl.id)) { present++; continue; }
      await postPolicy(policyPostBody(tpl));
      added++;
    }
  }
  return { added, present };
}

function sign(service, role) {
  const out = execFileSync("node", ["scripts/rbac-identity.mjs", "sign", "--kind", "agent", "--id", `local-${role}`, "--team", STACK_TEAM, "--role", role, "--audience", service, "--ttl", "3600"], {
    cwd: ROOT,
    encoding: "utf8",
    env: childEnv({ RBAC_IDENTITY_SECRET: SECRET }),
  });
  return out.trim().split(/\s+/).pop();
}

function firstWrite(service) {
  const m = JSON.parse(fs.readFileSync(p(ROOT, "rbac/services", `${service}.json`), "utf8"));
  // 未授权写探针优先选真正的变更动作（create/update/delete）；call 类（如只读 POST 查询）可能属于 viewer，
  // 只有清单里没有变更动作时才退回任意非 read 动作。
  const w = m.actions.find((a) => ["create", "update", "delete"].includes(a.kind)) || m.actions.find((a) => a.kind !== "read");
  if (!w) return null;
  const apiPath = w.path.replace(/\{[^}]+\}/g, "pilot").replace(/:[A-Za-z0-9_]+/g, "pilot");
  return { method: w.method, path: apiPath };
}

async function paperJwt() {
  const base = "http://127.0.0.1:8244";
  const email = "pilot@example.com", password = "pilot-pass-123";
  await fetch(`${base}/api/v1/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) }).catch(() => {});
  const r = await fetch(`${base}/api/v1/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  const d = await r.json();
  if (!d.access_token) throw new Error(`paper-trading 登录失败：${r.status} ${JSON.stringify(d).slice(0, 200)}`);
  return d.access_token;
}

// ERP 真实业务角色隔离实证（us-rbac-erp-business-roles）：
// 销售/采购/仓管/财务按业务面授予，跨面读被同一裁决点拒。
async function verifyErpRoles() {
  const base = "http://127.0.0.1:3250";
  const tenant = { "x-erp-tenant": "pilot_tenant" };
  const cases = [
    { role: "sales", name: "sales 读 SE 工作台", path: "/erp/supply-chain/v1/se/workspace", headers: { ...tenant, "x-erp-staff": "staff-1" }, expect: "allow" },
    { role: "sales", name: "sales 读 FI 报表（越面应拒）", path: "/erp/supply-chain/v1/fi/reports/balance-sheet", headers: { ...tenant, "x-erp-staff": "staff-1" }, expect: "deny" },
    { role: "finance", name: "finance 读 FI 报表", path: "/erp/supply-chain/v1/fi/reports/balance-sheet?period=2026-12", headers: { ...tenant, "x-erp-staff": "finance-1" }, expect: "allow" },
    { role: "finance", name: "finance 读 WH 收料单（越面应拒）", path: "/erp/supply-chain/v1/wh/receipts", headers: { ...tenant, "x-erp-staff": "finance-1" }, expect: "deny" },
    { role: "warehouse", name: "warehouse 读 WH 收料单", path: "/erp/supply-chain/v1/wh/receipts", headers: { ...tenant, "x-erp-warehouse": "wh-1" }, expect: "allow" },
    { role: "procurement", name: "procurement 读 SP 采购单", path: "/erp/supply-chain/v1/sp/purchase-orders", headers: { ...tenant, "x-erp-supplier": "supp-pilot-0001" }, expect: "allow" },
  ];
  const rows = [];
  let pass = 0, fail = 0;
  for (const c of cases) {
    const tok = sign("erp", c.role);
    const res = await fetch(base + c.path, { headers: { ...c.headers, "x-rbac-identity": tok }, redirect: "manual" });
    const text = await res.text();
    const verdict = res.headers.get("x-rbac-verdict");
    let ok;
    if (c.expect === "allow") ok = res.status >= 200 && res.status < 300 && verdict === "allow";
    else ok = res.status === 403 && /"code":"RBAC_DENIED"/.test(text);
    rows.push({ name: c.name, ok, detail: `status=${res.status} verdict=${verdict}` + (ok ? "" : ` body=${text.slice(0, 120)}`) });
    if (ok) pass++; else fail++;
  }
  return { rows, pass, fail };
}

// research 业务角色隔离实证（真实 DAAS SQLite 副本 + REST façade）：
// viewer 只读；alert_operator 管告警不可建看板；dashboard_editor 管看板不可建告警；analyst 可查询取数。
async function verifyResearchRoles() {
  const base = "http://127.0.0.1:3268";
  const json = { "content-type": "application/json" };
  const call = (role, method, p, body) =>
    fetch(base + p, { method, headers: { "x-rbac-identity": sign("research", role), ...(body ? json : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  const rows = [];
  let pass = 0, fail = 0;
  const check = async (name, fn) => {
    let ok = false, detail = "";
    try {
      const r = await fn();
      ok = Boolean(r.ok);
      detail = r.detail;
    } catch (e) { detail = `ERR ${e.message}`; }
    rows.push({ name, ok, detail });
    if (ok) pass++; else fail++;
  };
  await check("research viewer 读系列列表", async () => {
    const r = await call("viewer", "GET", "/api/research/series?limit=2");
    const b = await r.json();
    return { ok: r.status === 200 && r.headers.get("x-rbac-verdict") === "allow" && Array.isArray(b.series) && b.series.length > 0, detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")} series=${b.series?.length}` };
  });
  await check("research viewer 建告警（应拒）", async () => {
    const r = await call("viewer", "POST", "/api/research/alerts", { name: `viewer-denied-${Date.now()}` });
    const t = await r.text();
    return { ok: r.status === 403 && /"code":"RBAC_DENIED"/.test(t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("research alert_operator 订阅告警（allow 201）", async () => {
    const name = `pilot-alert-${Date.now()}`;
    const r = await call("alert_operator", "POST", "/api/research/alerts", { name, condition: "value > 5" });
    const b = await r.json();
    globalThis.__researchAlertId = b.id;
    return { ok: r.status === 201 && r.headers.get("x-rbac-verdict") === "allow" && Number.isInteger(b.id), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")} id=${b.id}` };
  });
  await check("research alert_operator 取消告警（allow 200）", async () => {
    const id = globalThis.__researchAlertId;
    const r = await call("alert_operator", "DELETE", `/api/research/alerts/${id}`);
    const b = await r.json();
    return { ok: r.status === 200 && r.headers.get("x-rbac-verdict") === "allow" && b.deleted === true, detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("research alert_operator 建看板（越面应拒）", async () => {
    const r = await call("alert_operator", "POST", "/api/research/dashboards", { slug: `deny-${Date.now()}`, name: "Denied" });
    const t = await r.text();
    return { ok: r.status === 403 && /"code":"RBAC_DENIED"/.test(t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  const slug = `pilot-dash-${Date.now()}`;
  await check("research dashboard_editor 建看板（allow 201）", async () => {
    const r = await call("dashboard_editor", "POST", "/api/research/dashboards", { slug, name: "Pilot Dashboard" });
    const b = await r.json();
    return { ok: r.status === 201 && r.headers.get("x-rbac-verdict") === "allow" && b.slug === slug, detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")} id=${b.id}` };
  });
  await check("research dashboard_editor 改看板（allow 200）", async () => {
    const r = await call("dashboard_editor", "PUT", `/api/research/dashboards/${slug}`, { name: "Pilot Dashboard v2" });
    const b = await r.json();
    return { ok: r.status === 200 && r.headers.get("x-rbac-verdict") === "allow" && b.name === "Pilot Dashboard v2", detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("research dashboard_editor 建告警（越面应拒）", async () => {
    const r = await call("dashboard_editor", "POST", "/api/research/alerts", { name: `deny-alert-${Date.now()}` });
    const t = await r.text();
    return { ok: r.status === 403 && /"code":"RBAC_DENIED"/.test(t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("research analyst 取数查询（allow 200）", async () => {
    const list = await call("viewer", "GET", "/api/research/series?limit=1");
    const { series } = await list.json();
    const r = await call("analyst", "POST", "/api/research/query", { series_id: series[0].id, limit: 2 });
    const b = await r.json();
    return { ok: r.status === 200 && r.headers.get("x-rbac-verdict") === "allow" && b.results?.[0]?.count > 0, detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")} points=${b.results?.[0]?.count}` };
  });
  return { rows, pass, fail };
}

// zhesi 业务角色隔离实证（真实 fd-zhesi + 业务 Bearer token1）：
// debater 只做辩论动作（不可授 grants）；grant_operator 可授 grants 但不可综合；
// synthesis_editor 可综合检测但不可授 grants。
async function verifyZhesiRoles() {
  const base = "http://127.0.0.1:3259";
  const json = { "content-type": "application/json", authorization: "Bearer token1" };
  const call = (role, method, p, body) =>
    fetch(base + p, { method, headers: { ...json, ...(body ? json : {}), "x-rbac-identity": sign("zhesi", role) }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  const rows = [];
  let pass = 0, fail = 0;
  const check = async (name, fn) => {
    let ok = false, detail = "";
    try { const r = await fn(); ok = Boolean(r.ok); detail = r.detail; } catch (e) { detail = `ERR ${e.message}`; }
    rows.push({ name, ok, detail });
    if (ok) pass++; else fail++;
  };
  await check("zhesi debater 读卡片史（allow）", async () => {
    const r = await call("debater", "GET", "/api/v1/cards/annals");
    const b = await r.json();
    return { ok: r.status === 200 && r.headers.get("x-rbac-verdict") === "allow" && Array.isArray(b.results), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("zhesi debater 授 grants（越面应拒）", async () => {
    const r = await call("debater", "POST", "/api/v1/grants", { consumer: `deny-debater-${Date.now()}`, card_kinds: ["stance"] });
    const t = await r.text();
    return { ok: r.status === 403 && /"code":"RBAC_DENIED"/.test(t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("zhesi grant_operator 授 grants（allow 201）", async () => {
    const r = await call("grant_operator", "POST", "/api/v1/grants", { consumer: `pilot-consumer-${Date.now()}`, card_kinds: ["stance"] });
    const b = await r.json();
    return { ok: r.status === 201 && r.headers.get("x-rbac-verdict") === "allow" && Boolean(b.id || b.grant || b.consumer), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("zhesi grant_operator 综合检测（越面应拒）", async () => {
    const r = await call("grant_operator", "POST", "/api/v1/synthesis/detect-tensions");
    const t = await r.text();
    return { ok: r.status === 403 && /"code":"RBAC_DENIED"/.test(t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("zhesi synthesis_editor 综合检测（allow 200）", async () => {
    const r = await call("synthesis_editor", "POST", "/api/v1/synthesis/detect-tensions");
    const b = await r.json();
    return { ok: r.status === 200 && r.headers.get("x-rbac-verdict") === "allow" && Array.isArray(b.tensions || b.results || b.candidates), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("zhesi synthesis_editor 授 grants（越面应拒）", async () => {
    const r = await call("synthesis_editor", "POST", "/api/v1/grants", { consumer: `deny-syn-${Date.now()}`, card_kinds: ["stance"] });
    const t = await r.text();
    return { ok: r.status === 403 && /"code":"RBAC_DENIED"/.test(t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  return { rows, pass, fail };
}

// Coding 工作区角色隔离实证（acp-chat 是 Facet 宿主内建 rbacMiddleware，不走代理）：
// 空 body 打写路由：被拒 = 403 RBAC_DENIED（不触达 handler）；放行 = handler 参数校验 400。
async function verifyAcpChatRoles() {
  const base = FACET_URL;
  const json = { "content-type": "application/json" };
  const call = (role, method, p, body) =>
    fetch(base + p, { method, headers: { ...json, "x-rbac-identity": sign("facet", role) }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  const rows = [];
  let pass = 0;
  let fail = 0;
  const check = async (name, fn) => {
    let ok = false;
    let detail = "";
    try {
      const r = await fn();
      ok = Boolean(r.ok);
      detail = r.detail;
    } catch (e) {
      detail = `ERR ${e.message}`;
    }
    rows.push({ name, ok, detail });
    if (ok) pass++;
    else fail++;
  };
  const denied = (r, text) => r.status === 403 && /"code":"RBAC_DENIED"/.test(text);
  const allowedToHandler = (r, expectedStatus) => r.status === expectedStatus && r.headers.get("x-rbac-verdict") === "allow";

  await check("acp-chat viewer 改工作区文件（越面应拒）", async () => {
    const r = await call("viewer", "PUT", "/api/acp-chat/workspace/file", {});
    const t = await r.text();
    return { ok: denied(r, t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("acp-chat coder 改工作区文件（allow 到 handler）", async () => {
    const r = await call("coder", "PUT", "/api/acp-chat/workspace/file", {});
    const t = await r.text();
    return { ok: allowedToHandler(r, 400) && /PATH_INVALID/.test(t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("acp-chat reviewer 改工作区文件（越面应拒）", async () => {
    const r = await call("reviewer", "PUT", "/api/acp-chat/workspace/file", {});
    const t = await r.text();
    return { ok: denied(r, t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("acp-chat viewer 规则审核（越面应拒）", async () => {
    const r = await call("viewer", "POST", "/api/acp-chat/outcomes/rule-review", {});
    const t = await r.text();
    return { ok: denied(r, t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("acp-chat reviewer 规则审核（allow 到 handler）", async () => {
    const r = await call("reviewer", "POST", "/api/acp-chat/outcomes/rule-review", {});
    const t = await r.text();
    return { ok: allowedToHandler(r, 400) && /REVIEW_TARGET_REQUIRED/.test(t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  await check("acp-chat coder 规则审核（allow 到 handler）", async () => {
    const r = await call("coder", "POST", "/api/acp-chat/outcomes/rule-review", {});
    const t = await r.text();
    return { ok: allowedToHandler(r, 400) && /REVIEW_TARGET_REQUIRED/.test(t), detail: `status=${r.status} verdict=${r.headers.get("x-rbac-verdict")}` };
  });
  return { rows, pass, fail };
}

async function verify({ verbose = true } = {}) {
  const jwt = await paperJwt();
  const rows = [];
  let pass = 0, fail = 0;
  for (const s of activeServices()) {
    const base = `http://127.0.0.1:${s.port}`;
    const headers = { ...(s.headers || {}) };
    if (s.service === "zhiyantai") headers["X-API-Key"] = ensureLawBenchKey();
    if (s.paperAuth) headers.authorization = `Bearer ${jwt}`;
    const viewer = sign(s.service, "viewer");
    const w = firstWrite(s.service);
    const row = { service: s.service, port: s.port, read: "", deny: "", noauth: "", ok: false, detail: [] };
    // 1) viewer 授权读
    let readRes;
    try {
      readRes = await fetch(base + s.read, { headers: { ...headers, "x-rbac-identity": viewer }, redirect: "manual" });
      const verdict = readRes.headers.get("x-rbac-verdict");
      const mode = readRes.headers.get("x-rbac-mode");
      const body = await readRes.text();
      const passRead = (s.requireRedirect ? readRes.status >= 300 && readRes.status < 400 : readRes.status >= 200 && readRes.status < 300) && verdict === "allow" && mode === "enforce";
      row.read = `${readRes.status} verdict=${verdict} mode=${mode}`;
      if (!passRead) row.detail.push(`read body: ${body.slice(0, 140)}`);
      row._readOk = passRead;
    } catch (e) { row.read = `ERR ${e.message}`; row._readOk = false; }
    // 2) viewer 未授权写（应 403 RBAC_DENIED，不触达上游）
    if (w) {
      try {
        const wres = await fetch(base + w.path, { method: w.method, headers: { ...headers, "x-rbac-identity": viewer, "content-type": "application/json" }, body: w.method === "GET" ? undefined : "{}", redirect: "manual" });
        const text = await wres.text();
        const verdict = wres.headers.get("x-rbac-verdict");
        const passDeny = wres.status === 403 && /"code":"RBAC_DENIED"/.test(text);
        row.deny = `${w.method} ${w.path} → ${wres.status} verdict=${verdict}`;
        if (!passDeny) row.detail.push(`deny body: ${text.slice(0, 140)}`);
        row._denyOk = passDeny;
      } catch (e) { row.deny = `ERR ${e.message}`; row._denyOk = false; }
    } else { row.deny = "n/a"; row._denyOk = true; }
    // 3) 无凭证 → 401
    try {
      const nres = await fetch(base + s.read, { headers, redirect: "manual" });
      const text = await nres.text();
      const passNo = nres.status === 401 && /RBAC_IDENTITY_(REQUIRED|INVALID)/.test(text);
      row.noauth = `${nres.status}`;
      if (!passNo) row.detail.push(`noauth body: ${text.slice(0, 140)}`);
      row._noauthOk = passNo;
    } catch (e) { row.noauth = `ERR ${e.message}`; row._noauthOk = false; }
    row.ok = row._readOk && row._denyOk && row._noauthOk;
    if (row.ok) pass++; else fail++;
    rows.push(row);
  }
  if (verbose) {
    console.log("service              port  viewer-read                          viewer-write                                      no-cred  result");
    for (const r of rows) {
      console.log(`${r.service.padEnd(20)} ${String(r.port).padEnd(5)} ${r.read.padEnd(37)} ${r.deny.padEnd(48)} ${r.noauth.padEnd(8)} ${r.ok ? "PASS" : "FAIL"}`);
      for (const d of r.detail || []) console.log(`    ↳ ${d}`);
    }
    console.log(`\nLOCAL_STACK_VERIFY ${pass}/${rows.length} passed`);
  }
  return { rows, pass, fail };
}

async function cmdUp() {
  log("prep", "准备本地数据目录与测试库…");
  prepData();
  const pids = [];
  log("facet", `启动独立 Facet → ${FACET_URL}（共享 tide 库策略，带 RBAC_IDENTITY_SECRET）`);
  pids.push({ name: "facet", pid: await startFacet() });
  for (const u of upstreamDefs()) {
    const pid = spawnDetached(u.name, u.cmd, u.cwd, u.env);
    pids.push({ name: `upstream:${u.name}`, pid });
    const up = await waitUp(u.probe, 60000);
    if (!up.ok) {
      saveState({ pids, startedAt: new Date().toISOString() });
      throw new Error(`上游 ${u.name} 未就绪：${up.error}（见 ${p(LOG_DIR, `${u.name}.log`)}）`);
    }
    log("upstream", `✓ ${u.name} (${new URL(u.probe).port}) status=${up.status}`);
  }
  const pol = await ensurePolicies();
  log("policies", `策略就绪：已存在 ${pol.present} 条，补齐 ${pol.added} 条`);
  const active = activeServices();
  const ports = active.map((s) => `${s.service}=${s.port}`).join(",");
  const upstreamArgs = active.flatMap((s) => ["--upstream", `${s.service}=${s.upstream}`]);
  const px = spawnDetached("rbac-proxy", ["node", "scripts/rbac-proxy.mjs", "--manifest", "rbac/services", "--fleet", "--base-port", "3250", "--ports", ports, "--facet", FACET_URL, ...upstreamArgs], ROOT, { RBAC_IDENTITY_SECRET: SECRET });
  pids.push({ name: "proxy-fleet", pid: px });
  let proxyOk = 0;
  for (const s of active) {
    const up = await waitUp(`http://127.0.0.1:${s.port}/health`, 30000);
    if (!up.ok) throw new Error(`代理 ${s.service}:${s.port} 未就绪：${up.error}（见 ${p(LOG_DIR, "rbac-proxy.log")}）`);
    proxyOk++;
  }
  log("proxy", `✓ rbac-proxy fleet 就绪 ${proxyOk}/${active.length}（enforce）`);
  saveState({ pids, startedAt: new Date().toISOString(), facet: FACET_URL, proxies: active.map((s) => ({ service: s.service, port: s.port, upstream: s.upstream })) });
  const v = await verify();
  const erpRoles = await verifyErpRoles();
  console.log("\nERP 业务角色隔离：");
  for (const r of erpRoles.rows) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
  console.log(`ERP_ROLE_SEPARATION ${erpRoles.pass}/${erpRoles.rows.length} passed`);
  const researchRoles = await verifyResearchRoles();
  console.log("\nRESEARCH 业务角色隔离：");
  for (const r of researchRoles.rows) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
  console.log(`RESEARCH_ROLE_SEPARATION ${researchRoles.pass}/${researchRoles.rows.length} passed`);
  const zhesiRoles = await verifyZhesiRoles();
  console.log("\nZHESI 业务角色隔离：");
  for (const r of zhesiRoles.rows) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
  console.log(`ZHESI_ROLE_SEPARATION ${zhesiRoles.pass}/${zhesiRoles.rows.length} passed`);
  const acpChatRoles = await verifyAcpChatRoles();
  console.log("\nCODING 工作区角色隔离（acp-chat）：");
  for (const r of acpChatRoles.rows) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
  console.log(`ACP_CHAT_ROLE_SEPARATION ${acpChatRoles.pass}/${acpChatRoles.rows.length} passed`);
  if (v.fail > 0 || erpRoles.fail > 0 || researchRoles.fail > 0 || zhesiRoles.fail > 0 || acpChatRoles.fail > 0) process.exitCode = 1;
}

async function cmdVerify() {
  const v = await verify();
  const erpRoles = await verifyErpRoles();
  console.log("\nERP 业务角色隔离：");
  for (const r of erpRoles.rows) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
  console.log(`ERP_ROLE_SEPARATION ${erpRoles.pass}/${erpRoles.rows.length} passed`);
  const researchRoles = await verifyResearchRoles();
  console.log("\nRESEARCH 业务角色隔离：");
  for (const r of researchRoles.rows) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
  console.log(`RESEARCH_ROLE_SEPARATION ${researchRoles.pass}/${researchRoles.rows.length} passed`);
  const zhesiRoles = await verifyZhesiRoles();
  console.log("\nZHESI 业务角色隔离：");
  for (const r of zhesiRoles.rows) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
  console.log(`ZHESI_ROLE_SEPARATION ${zhesiRoles.pass}/${zhesiRoles.rows.length} passed`);
  const acpChatRoles = await verifyAcpChatRoles();
  console.log("\nCODING 工作区角色隔离（acp-chat）：");
  for (const r of acpChatRoles.rows) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
  console.log(`ACP_CHAT_ROLE_SEPARATION ${acpChatRoles.pass}/${acpChatRoles.rows.length} passed`);
  if (v.fail > 0 || erpRoles.fail > 0 || researchRoles.fail > 0 || zhesiRoles.fail > 0 || acpChatRoles.fail > 0) process.exitCode = 1;
}

async function cmdStatus() {
  const st = loadState();
  console.log(`facet: ${st.facet || "(未启动)"}  startedAt=${st.startedAt || "-"}`);
  for (const s of activeServices()) {
    const up = await waitUp(`http://127.0.0.1:${s.port}/health`, 1200);
    console.log(`${s.service.padEnd(20)} proxy:${s.port} ${up.ok ? "UP" : "DOWN"}  upstream:${new URL(s.upstream).port}`);
  }
}

function cmdDown() {
  const st = loadState();
  const pids = st.pids || [];
  if (!pids.length) { console.log("没有记录的进程"); return; }
  for (const { name, pid } of pids.reverse()) {
    try { process.kill(-pid, "SIGKILL"); } catch { try { process.kill(pid, "SIGKILL"); } catch {} }
    console.log(`stopped ${name} pid=${pid}`);
  }
  saveState({ pids: [], startedAt: null });
}

export { SERVICES, upstreamDefs, activeServices, STACK_TEAM, policyPostBody };

async function main() {
  const cmd = process.argv[2] || "up";
  if (cmd === "up") await cmdUp();
  else if (cmd === "verify") await cmdVerify();
  else if (cmd === "status") await cmdStatus();
  else if (cmd === "down") cmdDown();
  else { console.log("usage: node scripts/rbac-local-stack.mjs <up|verify|status|down>"); process.exitCode = 2; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();