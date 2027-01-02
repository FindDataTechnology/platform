#!/usr/bin/env node
// ── 万星词元 · Windows 原生直装（v0.13.1，无 Docker）────────────────────────
//
// 设计约束：
//   · 复用本机唯一 PostgreSQL（127.0.0.1:5432），只建逻辑 role=ciyuan + database=ciyuan_local；
//     不新建独立 PG 实例，不依赖 Docker，不依赖 psql.exe（使用 FACET 自带 pg 模块）。
//   · Redis 使用 Windows 原生兼容二进制（推荐随 FACET Windows 安装包放在
//     resources/ciyuan/win32-x64/redis/redis-server.exe，也支持 --redis-server 指定）。
//   · sub2api.exe 默认使用随包 resources/ciyuan/win32-x64/sub2api.exe，
//     也支持 --sub2api-exe / CIYUAN_SUBD2API_EXE，或已有源码仓库 + Go 构建。
//   · 当前用户登录自启用 schtasks（cloud.finddata.ciyuan-local），不装 Windows Service。
//   · FACET 接入写桌面端 settings.json（userData）+ ~/.facet/mcp.json，不走 launchd plist。
//
// 不输出任何密钥明文；错误日志里的 SUB2API_ADMIN_KEY=... 会打码。

import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";

export const WINDOWS_TASK_NAME = "cloud.finddata.ciyuan-local";
export const WINDOWS_REDIS_PORT = "6390";
const PG_HOST = "127.0.0.1";
const PG_PORT = "5432";
const PG_USER = "ciyuan";
const PG_DB = "ciyuan_local";

function defaultRun(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  return {
    status: res.status ?? (res.error ? 127 : 1),
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error ? String(res.error.message || res.error) : "",
  };
}

function redactSecrets(text) {
  return String(text || "").replace(/(SUB2API_ADMIN_KEY=)[^\s'"]+/g, "$1***");
}

function redactUrl(url) {
  return String(url || "").replace(/:\/\/([^:/@]+):[^@/]*@/, "://$1:***@");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function windowsPaths({ homeDir = os.homedir(), stateDir } = {}) {
  const root = path.resolve(stateDir || path.join(homeDir, ".facet", "ciyuan-local"));
  return {
    root,
    envFile: path.join(root, ".env"),
    binDir: path.join(root, "bin"),
    dataDir: path.join(root, "data"),
    runDir: path.join(root, "run"),
    logDir: path.join(root, "logs"),
    redisDir: path.join(root, "redis"),
    redisPid: path.join(root, "run", "redis.pid"),
    serverPid: path.join(root, "run", "server.pid"),
    serverLog: path.join(root, "logs", "server.log"),
    redisLog: path.join(root, "logs", "redis.log"),
    facetEnvFile: path.join(root, "facet-env.ps1"),
    runCmd: path.join(root, "run-ciyuan.cmd"),
    deployMetaFile: path.join(root, "deploy.json"),
  };
}

export function generateSecret(bytes = 24) {
  return crypto.randomBytes(bytes).toString("hex");
}

export function readEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx <= 0) continue;
    out[trimmed.slice(0, idx)] = trimmed.slice(idx + 1);
  }
  return out;
}

export function writeEnvFile(filePath, env) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const keys = Object.keys(env).sort();
  fs.writeFileSync(
    filePath,
    `${keys.map((k) => `${k}=${env[k] ?? ""}`).join("\n")}\n`,
    { mode: 0o600 },
  );
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    /* Windows 上 chmod 只尽力而为 */
  }
  return filePath;
}

export function saveEnvKey(filePath, name, value) {
  const env = readEnvFile(filePath);
  env[name] = String(value ?? "");
  writeEnvFile(filePath, env);
  return env;
}

export function ensureWindowsEnvFile({ stateDir, env = {} } = {}) {
  const paths = windowsPaths({ stateDir });
  for (const dir of [paths.root, paths.binDir, paths.dataDir, paths.runDir, paths.logDir, paths.redisDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const current = readEnvFile(paths.envFile);
  const merged = {
    ...current,
    CIYUAN_LOCAL_DB_PASSWORD: current.CIYUAN_LOCAL_DB_PASSWORD || generateSecret(24),
    CIYUAN_LOCAL_REDIS_PASSWORD: current.CIYUAN_LOCAL_REDIS_PASSWORD || generateSecret(24),
    CIYUAN_LOCAL_ADMIN_EMAIL: current.CIYUAN_LOCAL_ADMIN_EMAIL || "admin@ciyuan.local",
    CIYUAN_LOCAL_ADMIN_PASSWORD: current.CIYUAN_LOCAL_ADMIN_PASSWORD || generateSecret(16),
    CIYUAN_LOCAL_JWT_SECRET: current.CIYUAN_LOCAL_JWT_SECRET || generateSecret(32),
    SUB2API_ADMIN_KEY: current.SUB2API_ADMIN_KEY || "",
  };
  if (env.CIYUAN_LOCAL_DB_PASSWORD) merged.CIYUAN_LOCAL_DB_PASSWORD = env.CIYUAN_LOCAL_DB_PASSWORD;
  if (env.CIYUAN_LOCAL_REDIS_PASSWORD) merged.CIYUAN_LOCAL_REDIS_PASSWORD = env.CIYUAN_LOCAL_REDIS_PASSWORD;
  if (env.SUB2API_ADMIN_KEY) merged.SUB2API_ADMIN_KEY = env.SUB2API_ADMIN_KEY;
  if (env.CIYUAN_LOCAL_REDIS_PORT) merged.CIYUAN_LOCAL_REDIS_PORT = env.CIYUAN_LOCAL_REDIS_PORT;
  writeEnvFile(paths.envFile, merged);
  return { paths, env: merged };
}

function candidateFiles({ rootDir, stateDir, env, opts, kind }) {
  const fileName = kind === "sub2api-exe" ? "sub2api.exe" : "redis-server.exe";
  const explicit =
    kind === "sub2api-exe"
      ? [opts.sub2apiExe, env.CIYUAN_SUBD2API_EXE]
      : [opts.redisServer, env.CIYUAN_LOCAL_REDIS_SERVER];
  const resourceRoots = [
    env.FACET_RESOURCES_DIR ? path.join(env.FACET_RESOURCES_DIR, "ciyuan") : null,
    path.join(rootDir, "resources", "ciyuan"),
    path.resolve(rootDir, "..", "ciyuan"),
  ].filter(Boolean);
  const bundled = [];
  for (const root of resourceRoots) {
    bundled.push(path.join(root, "win32-x64", fileName));
    if (kind === "redis-server") bundled.push(path.join(root, "win32-x64", "redis", fileName));
    bundled.push(path.join(root, fileName));
    if (kind === "redis-server") bundled.push(path.join(root, "redis", fileName));
  }
  const state = kind === "sub2api-exe" ? path.join(stateDir, "bin", fileName) : path.join(stateDir, "cache", "redis", fileName);
  return [...explicit, ...bundled, state].filter(Boolean).map((p) => path.resolve(p));
}

function candidatePricingFiles({ rootDir, stateDir, env, opts }) {
  const explicit = [opts.pricingFile, env.CIYUAN_PRICING_FILE];
  const resourceRoots = [
    env.FACET_RESOURCES_DIR ? path.join(env.FACET_RESOURCES_DIR, "ciyuan") : null,
    path.join(rootDir, "resources", "ciyuan"),
    path.resolve(rootDir, "..", "ciyuan"),
  ].filter(Boolean);
  const bundled = [];
  for (const root of resourceRoots) {
    bundled.push(path.join(root, "win32-x64", "model_pricing.json"));
    bundled.push(path.join(root, "model_pricing.json"));
  }
  // 开发机/仓库内直接跑（rootDir 指向 platform 或 sub2api 仓库）时也能取到内置回退定价。
  bundled.push(path.join(rootDir, "backend", "resources", "model-pricing", "model_prices_and_context_window.json"));
  bundled.push(path.resolve(rootDir, "..", "sub2api", "backend", "resources", "model-pricing", "model_prices_and_context_window.json"));
  const state = path.join(stateDir, "data", "model_pricing.json");
  return [...explicit, ...bundled, state].filter(Boolean).map((p) => path.resolve(p));
}

export function resolveWindowsBinaries({
  rootDir,
  stateDir,
  env = {},
  opts = {},
  runFn = defaultRun,
  existsSync = fs.existsSync,
} = {}) {
  const pick = (kind) => {
    for (const file of candidateFiles({ rootDir, stateDir, env, opts, kind })) {
      if (existsSync(file)) return file;
    }
    return null;
  };
  let sub2apiExe = pick("sub2api-exe");
  let redisExe = pick("redis-server");
  if (!redisExe) {
    const where = runFn("where", ["redis-server.exe"], { env });
    const found = String(where.stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (where.status === 0 && found && existsSync(found)) redisExe = found;
  }
  let pricingFile = null;
  for (const file of candidatePricingFiles({ rootDir, stateDir, env, opts })) {
    if (existsSync(file)) {
      pricingFile = file;
      break;
    }
  }
  return { sub2apiExe, redisExe, pricingFile };
}

export function resolvePgAdminUrl({ opts = {}, env = {} } = {}) {
  return (
    opts.pgAdminUrl ||
    env.CIYUAN_LOCAL_PG_ADMIN_URL ||
    env.LOCAL_PG_ADMIN_URI ||
    env.PLATFORM_PG_URI ||
    env.FACET_PG_URI ||
    env.PG_URL ||
    null
  );
}

export function windowsPreflight({
  opts = {},
  env = {},
  rootDir,
  stateDir,
  runFn = defaultRun,
  existsSync = fs.existsSync,
} = {}) {
  const binaries = resolveWindowsBinaries({ rootDir, stateDir, env, opts, runFn, existsSync });
  const pgAdminUrl = resolvePgAdminUrl({ opts, env });
  const missing = [];
  if (!binaries.sub2apiExe) {
    missing.push({
      command: "sub2api.exe",
      hint: "将 sub2api_windows_amd64/sub2api.exe 放到 resources/ciyuan/win32-x64/sub2api.exe，或用 --sub2api-exe 指定",
    });
  }
  if (!binaries.redisExe) {
    missing.push({
      command: "redis-server.exe",
      hint: "随 FACET 安装包提供 resources/ciyuan/win32-x64/redis/redis-server.exe（Redis 6.2+ 兼容），或用 --redis-server 指定",
    });
  }
  if (!pgAdminUrl) {
    missing.push({
      command: "postgresql",
      hint: "复用本机 127.0.0.1:5432 PostgreSQL：设置 --pg-admin-url 或 LOCAL_PG_ADMIN_URI / PLATFORM_PG_URI（只建 ciyuan 逻辑 role 与 ciyuan_local 库）",
    });
  }
  return {
    ok: missing.length === 0,
    missing,
    binaries,
    pgAdminUrl,
    repo: {
      localRepo: null,
      willClone: false,
      targetDir: path.join(stateDir, "src"),
    },
  };
}

export async function loadPgModule(rootDir) {
  try {
    const req = createRequire(path.join(rootDir, "package.json"));
    return req("pg");
  } catch {
    const mod = await import("pg");
    return mod.default || mod;
  }
}

export async function provisionPostgres({
  adminUrl,
  password,
  role = PG_USER,
  dbName = PG_DB,
  pgModule,
}) {
  if (!pgModule) throw new Error("缺少 pg 模块（FACET 依赖 pg）");
  if (!adminUrl) throw new Error("未配置 PostgreSQL admin URL");
  const admin = new pgModule.Client({ connectionString: adminUrl, connectionTimeoutMillis: 10000 });
  await admin.connect();
  const result = { role, dbName, createdRole: false, createdDb: false, adminUrl: redactUrl(adminUrl) };
  try {
    const roleExists = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
    if (roleExists.rowCount === 0) {
      await admin.query(`CREATE ROLE "${role.replace(/"/g, '""')}" LOGIN PASSWORD '${String(password).replace(/'/g, "''")}'`);
      result.createdRole = true;
    } else {
      await admin.query(`ALTER ROLE "${role.replace(/"/g, '""')}" WITH LOGIN PASSWORD '${String(password).replace(/'/g, "''")}'`);
    }
    const dbExists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (dbExists.rowCount === 0) {
      await admin.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}" OWNER "${role.replace(/"/g, '""')}"`);
      result.createdDb = true;
    }
  } finally {
    await admin.end().catch(() => {});
  }
  return result;
}

export function redisPing({ port = WINDOWS_REDIS_PORT, password = "", timeoutMs = 1500 } = {}) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port: Number(port) });
    let buffer = "";
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.on("error", () => finish(false));
    socket.on("connect", () => {
      const cmds = [];
      if (password) cmds.push(`AUTH ${password}`);
      cmds.push("PING");
      socket.write(cmds.map((c) => `*${c.split(" ").length}\r\n${c.split(" ").map((x) => `$${Buffer.byteLength(x)}\r\n${x}\r\n`).join("")}`).join(""));
    });
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("+PONG")) finish(true);
      if (buffer.includes("-NOAUTH") || buffer.includes("-ERR") || buffer.includes("-WRONGPASS")) finish(false);
    });
  });
}

function spawnDetached(file, args, { logFile, env = process.env, cwd } = {}) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const fd = fs.openSync(logFile, "a");
  try {
    const child = spawn(file, args, {
      env,
      cwd,
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    child.unref();
    return child.pid;
  } finally {
    fs.closeSync(fd);
  }
}

export async function ensureWindowsRedis({
  redisExe,
  paths,
  port = WINDOWS_REDIS_PORT,
  password,
  env = process.env,
  spawnFn = spawnDetached,
  pingFn = redisPing,
  waitMs = 15000,
  pingTimeoutMs = 5000,
} = {}) {
  if (await pingFn({ port, password, timeoutMs: pingTimeoutMs })) return { started: false, port: String(port) };
  const args = [
    "--bind",
    "127.0.0.1",
    "--port",
    String(port),
    "--requirepass",
    password,
    "--dir",
    paths.redisDir.replace(/\\/g, "/"),
    "--dbfilename",
    "dump.rdb",
    "--save",
    "",
    "--appendonly",
    "no",
  ];
  const pid = spawnFn(redisExe, args, { logFile: paths.redisLog, env });
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (await pingFn({ port, password, timeoutMs: pingTimeoutMs })) {
      fs.mkdirSync(path.dirname(paths.redisPid), { recursive: true });
      fs.writeFileSync(paths.redisPid, String(pid));
      return { started: true, pid, port: String(port) };
    }
    await sleep(300);
  }
  throw new Error(`Redis 未在 127.0.0.1:${port} 就绪（见 ${paths.redisLog}）`);
}

export function stopWindowsPid(pidFile, { runFn = defaultRun } = {}) {
  if (!fs.existsSync(pidFile)) return false;
  const pid = fs.readFileSync(pidFile, "utf8").trim();
  if (!/^\d+$/.test(pid)) return false;
  const res = runFn("taskkill", ["/PID", pid, "/T", "/F"]);
  try {
    fs.rmSync(pidFile, { force: true });
  } catch {
    /* best effort */
  }
  return res.status === 0;
}

function sub2apiEnv({ env = {}, stateEnv, port, dataDir, paths }) {
  return {
    ...env,
    DATA_DIR: dataDir,
    AUTO_SETUP: "true",
    // 首次建库要跑 180+ 个顺序迁移；Windows（尤其磁盘慢/共享 PG 远程盘）上默认 60s 会中途超时，
    // 表现为 record migration ...: driver: bad connection。给足 10 分钟预算。
    SETUP_MIGRATION_TIMEOUT_SECONDS: "600",
    // 固定定价缓存目录：部署前把随包 model_pricing.json 复制到这里，启动时直接命中本地文件，
    // 不因 raw.githubusercontent.com 在受限网络超时而卡住首次启动（远端哈希校验转为后台）。
    PRICING_DATA_DIR: dataDir,
    DATABASE_HOST: PG_HOST,
    DATABASE_PORT: PG_PORT,
    DATABASE_USER: PG_USER,
    DATABASE_PASSWORD: stateEnv.CIYUAN_LOCAL_DB_PASSWORD,
    DATABASE_DBNAME: PG_DB,
    DATABASE_SSLMODE: "disable",
    REDIS_HOST: "127.0.0.1",
    REDIS_PORT: String(stateEnv.CIYUAN_LOCAL_REDIS_PORT || WINDOWS_REDIS_PORT),
    REDIS_PASSWORD: stateEnv.CIYUAN_LOCAL_REDIS_PASSWORD,
    REDIS_DB: "0",
    ADMIN_EMAIL: stateEnv.CIYUAN_LOCAL_ADMIN_EMAIL,
    ADMIN_PASSWORD: stateEnv.CIYUAN_LOCAL_ADMIN_PASSWORD,
    JWT_SECRET: stateEnv.CIYUAN_LOCAL_JWT_SECRET,
    JWT_EXPIRE_HOUR: "24",
    SERVER_HOST: "127.0.0.1",
    SERVER_PORT: String(port),
    SERVER_MODE: "release",
    TZ: "Asia/Shanghai",
    SUB2API_NO_SUPERVISOR: "1",
    PATH: paths?.root ? env.PATH || process.env.PATH || "" : env.PATH || "",
  };
}

export async function waitForHttp(url, { fetchImpl = fetch, timeoutMs = 20000, okFn = (r) => r.ok } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(4000), cache: "no-store" });
      const ok = okFn(res);
      try {
        await res.body?.cancel?.();
      } catch {
        /* ignore body cancel errors */
      }
      if (ok) return { ok: true, status: res.status };
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = String(err?.message || err);
    }
    await sleep(500);
  }
  return { ok: false, error: lastError || "timeout" };
}

async function postJson(fetchImpl, url, body, token) {
  const headers = { "content-type": "application/json", accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    const msg = json?.message || json?.error || text || `HTTP ${res.status}`;
    throw new Error(`${url} 返回 ${res.status}: ${redactSecrets(String(msg)).slice(0, 300)}`);
  }
  return json || {};
}

export async function mintReadonlyAdminKey({ baseUrl, email, password, fetchImpl = fetch } = {}) {
  const login = await postJson(fetchImpl, `${baseUrl}/api/v1/auth/login`, { email, password });
  const accessToken = login?.data?.access_token || "";
  if (!accessToken) throw new Error("管理员登录未返回 access_token");
  await postJson(fetchImpl, `${baseUrl}/api/v1/admin/compliance/accept`, {
    language: "zh",
    phrase: "我已阅读、理解并同意 Sub2API 部署与运营合规承诺",
  }, accessToken);
  const created = await postJson(fetchImpl, `${baseUrl}/api/v1/admin/settings/admin-api-keys`, {
    name: "facet-local-readonly",
    description: "FACET ciyuan layer read-only observability",
    enabled: true,
    expires_at: null,
    allowed_ips: [],
    policy: {
      full_access: false,
      rules: [
        {
          permissions: ["accounts.read"],
          group_ids: [],
          all_groups: true,
          include_ungrouped: true,
          account_types: ["oauth", "setup-token", "apikey", "upstream", "bedrock", "service_account"],
          platforms: [],
        },
      ],
      global_permissions: ["dashboard.read", "groups.read", "ops.read"],
    },
  }, accessToken);
  const key = created?.data?.key || "";
  if (!key) throw new Error("创建只读 admin key 的响应未包含 key");
  return key;
}

export async function startWindowsSub2api({
  sub2apiExe,
  paths,
  stateEnv,
  port,
  env = process.env,
  spawnFn = spawnDetached,
  fetchImpl = fetch,
  waitMs = 90000,
} = {}) {
  const baseUrl = `http://127.0.0.1:${port}`;
  if ((await waitForHttp(`${baseUrl}/health`, { fetchImpl, timeoutMs: 1500 })).ok) {
    return { started: false, baseUrl };
  }
  const childEnv = sub2apiEnv({ env, stateEnv, port, dataDir: paths.dataDir, paths });
  const pid = spawnFn(sub2apiExe, [], {
    logFile: paths.serverLog,
    env: childEnv,
    cwd: paths.dataDir,
  });
  fs.writeFileSync(paths.serverPid, String(pid));
  const health = await waitForHttp(`${baseUrl}/health`, { fetchImpl, timeoutMs: waitMs });
  if (!health.ok) {
    let tail = "";
    try {
      tail = fs.readFileSync(paths.serverLog, "utf8").split(/\r?\n/).slice(-20).join("\n");
    } catch {
      /* ignore */
    }
    throw new Error(`sub2api 未在 ${waitMs / 1000}s 内就绪（${health.error || "timeout"}）${tail ? `：${redactSecrets(tail).slice(-500)}` : ""}`);
  }
  return { started: true, pid, baseUrl };
}

export function startWindowsLogonTask({ runFn = defaultRun, taskName = WINDOWS_TASK_NAME } = {}) {
  const res = runFn("schtasks", ["/Run", "/TN", taskName]);
  return {
    started: res.status === 0,
    taskName,
    error: res.status === 0 ? "" : redactSecrets(res.stderr || res.stdout || res.error).trim().slice(0, 300),
  };
}

export function installWindowsLogonTask({
  stateDir,
  rootDir,
  scriptPath,
  nodeExe = process.execPath,
  runFn = defaultRun,
  taskName = WINDOWS_TASK_NAME,
  port = "",
} = {}) {
  const paths = windowsPaths({ stateDir });
  fs.mkdirSync(paths.logDir, { recursive: true });
  const portFlag = port ? ` --port "${port}"` : "";
  const cmd = [
    "@echo off",
    `"${nodeExe}" "${scriptPath}" --serve --state-dir "${stateDir}" --root-dir "${rootDir}"${portFlag} >> "${path.join(paths.logDir, "service.log")}" 2>&1`,
    "",
  ].join("\r\n");
  fs.writeFileSync(paths.runCmd, cmd, "utf8");
  const res = runFn("schtasks", [
    "/Create",
    "/F",
    "/SC",
    "ONLOGON",
    "/RL",
    "LIMITED",
    "/TN",
    taskName,
    "/TR",
    paths.runCmd,
  ]);
  return {
    installed: res.status === 0,
    taskName,
    command: paths.runCmd,
    error: res.status === 0 ? "" : redactSecrets(res.stderr || res.stdout || res.error).trim().slice(0, 300),
  };
}

export function findWindowsSettingsPath({ env = {}, homeDir = os.homedir() } = {}) {
  if (env.FACET_SETTINGS_PATH) return env.FACET_SETTINGS_PATH;
  const appData = env.APPDATA || path.join(homeDir, "AppData", "Roaming");
  if (!fs.existsSync(appData)) return null;
  let fallback = null;
  let best = null;
  for (const entry of fs.readdirSync(appData, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(appData, entry.name, "settings.json");
    if (!fs.existsSync(file)) continue;
    try {
      const doc = JSON.parse(fs.readFileSync(file, "utf8"));
      if (doc && typeof doc === "object" && !Array.isArray(doc)) {
        if ("DESKTOP_SERVER_PORT" in doc || "PLATFORM_PG_URI" in doc || "PLATFORM_PG_URL" in doc) {
          best = file;
          break;
        }
        if (/facet|platform|wanxing|寻数|万星/i.test(entry.name)) fallback = fallback || file;
      }
    } catch {
      /* ignore malformed settings from other apps */
    }
  }
  return best || fallback;
}

export function readWindowsSettings({ env = {}, homeDir = os.homedir(), settingsPath = null } = {}) {
  const file = settingsPath || findWindowsSettingsPath({ env, homeDir });
  if (!file || !fs.existsSync(file)) return { path: file || null, doc: {} };
  try {
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    return { path: file, doc: doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {} };
  } catch {
    return { path: file, doc: {} };
  }
}

export function writeWindowsFacetSettings({
  settingsPath,
  values,
  backupPath = settingsPath ? `${settingsPath}.pre-ciyuan-deploy.bak` : null,
} = {}) {
  if (!settingsPath) return { updated: false, reason: "未找到 FACET Windows settings.json（可设置 FACET_SETTINGS_PATH）" };
  let doc = {};
  if (fs.existsSync(settingsPath)) {
    const raw = fs.readFileSync(settingsPath, "utf8").trim();
    if (raw) {
      doc = JSON.parse(raw);
      if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error(`${settingsPath} 不是 JSON 对象`);
    }
    if (!fs.existsSync(backupPath)) {
      fs.copyFileSync(settingsPath, backupPath);
      try {
        fs.chmodSync(backupPath, 0o600);
      } catch {
        /* best effort */
      }
    }
  } else {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  }
  Object.assign(doc, values);
  const tmp = `${settingsPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, settingsPath);
  return { updated: true, path: settingsPath, backupPath };
}

export function writeFacetEnvPs1({ file, baseUrl, adminKey }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    [
      "# 万星词元 · FACET Windows 接入环境（自动生成；不要提交到版本库）",
      `$env:FACET_CIYUAN_URL = "${baseUrl}"`,
      `$env:FACET_CIYUAN_WORKBENCH_URL = "${baseUrl}"`,
      `$env:SUB2API_BASE_URL = "${baseUrl}"`,
      `$env:SUB2API_ADMIN_KEY = "${adminKey}"`,
      "",
    ].join("\r\n"),
    { mode: 0o600 },
  );
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* best effort */
  }
  return file;
}

export async function runWindowsDeploy({
  opts,
  env = process.env,
  rootDir,
  homeDir = os.homedir(),
  runFn = defaultRun,
  fetchImpl = fetch,
  log = () => {},
  deps = {},
} = {}) {
  const stateDir = path.resolve(opts.stateDir || path.join(homeDir, ".facet", "ciyuan-local"));
  const port = String(opts.port || "32080");
  const baseUrl = `http://127.0.0.1:${port}`;
  const settingsInfo = readWindowsSettings({ env, homeDir, settingsPath: deps.settingsPath });
  const effectiveEnv = {
    ...env,
    LOCAL_PG_ADMIN_URI: env.LOCAL_PG_ADMIN_URI || settingsInfo.doc.LOCAL_PG_ADMIN_URI || "",
    CIYUAN_LOCAL_PG_ADMIN_URL: env.CIYUAN_LOCAL_PG_ADMIN_URL || settingsInfo.doc.CIYUAN_LOCAL_PG_ADMIN_URL || "",
    PLATFORM_PG_URI: env.PLATFORM_PG_URI || settingsInfo.doc.PLATFORM_PG_URI || "",
    FACET_PG_URI: env.FACET_PG_URI || settingsInfo.doc.FACET_PG_URI || "",
    PG_URL: env.PG_URL || settingsInfo.doc.PG_URL || "",
  };
  const preflight = windowsPreflight({ opts, env: effectiveEnv, rootDir, stateDir, runFn });
  const settingsFacetPort = String(settingsInfo.doc.DESKTOP_SERVER_PORT || "").trim();
  const facetUrl =
    opts.facetUrl && !(opts.facetUrl === "http://127.0.0.1:47600" && /^\d+$/.test(settingsFacetPort) && settingsFacetPort !== "47600")
      ? opts.facetUrl
      : `http://127.0.0.1:${/^\d+$/.test(settingsFacetPort) ? settingsFacetPort : "47600"}`;

  if (!preflight.ok) {
    return {
      ok: false,
      phase: "preflight",
      exitCode: 3,
      platform: "win32",
      stateDir,
      baseUrl,
      missing: preflight.missing,
      repo: preflight.repo,
    };
  }
  if (opts.check) {
    return {
      ok: true,
      phase: "check",
      platform: "win32",
      stateDir,
      baseUrl,
      repo: preflight.repo,
      binaries: preflight.binaries,
      pg: { adminUrl: redactUrl(preflight.pgAdminUrl), reusedInstance: "127.0.0.1:5432", role: PG_USER, database: PG_DB },
      plan: { platform: "win32", steps: ["windows-native"] },
    };
  }

  const { paths, env: writableEnv } = ensureWindowsEnvFile({ stateDir, env: effectiveEnv });
  const stateEnv = { ...writableEnv, ...readEnvFile(paths.envFile) };
  const pgModule = deps.pgModule || (await loadPgModule(rootDir));
  let postgres;
  try {
    postgres = await provisionPostgres({
      adminUrl: preflight.pgAdminUrl,
      password: stateEnv.CIYUAN_LOCAL_DB_PASSWORD,
      pgModule,
    });
    log(`[ciyuan-deploy] 已复用本机 PostgreSQL 127.0.0.1:5432（role=${PG_USER}, db=${PG_DB}）`);
  } catch (err) {
    return {
      ok: false,
      phase: "postgres",
      exitCode: 1,
      platform: "win32",
      stateDir,
      baseUrl,
      error: `无法复用本机 PostgreSQL 5432：${redactSecrets(err?.message || err)}`,
      repo: preflight.repo,
    };
  }

  const pricingDest = path.join(paths.dataDir, "model_pricing.json");
  let pricing = { copied: false, path: pricingDest, source: null };
  if (preflight.binaries.pricingFile) {
    try {
      fs.mkdirSync(paths.dataDir, { recursive: true });
      if (path.resolve(preflight.binaries.pricingFile) !== path.resolve(pricingDest)) {
        fs.copyFileSync(preflight.binaries.pricingFile, pricingDest);
        pricing = { copied: true, path: pricingDest, source: preflight.binaries.pricingFile };
        log(`[ciyuan-deploy] 已写入本地模型定价缓存 ${pricingDest}（离线启动不依赖远端下载）`);
      } else {
        pricing = { copied: false, path: pricingDest, source: preflight.binaries.pricingFile };
      }
    } catch (err) {
      pricing = { copied: false, path: pricingDest, source: preflight.binaries.pricingFile, error: redactSecrets(err?.message || err) };
    }
  }

  const redisPort = String(stateEnv.CIYUAN_LOCAL_REDIS_PORT || WINDOWS_REDIS_PORT);
  let redis;
  try {
    redis = await ensureWindowsRedis({
      redisExe: preflight.binaries.redisExe,
      paths,
      port: redisPort,
      password: stateEnv.CIYUAN_LOCAL_REDIS_PASSWORD,
      env: effectiveEnv,
      spawnFn: deps.spawnFn || spawnDetached,
      pingFn: deps.redisPingFn || redisPing,
      waitMs: deps.redisWaitMs || 15000,
    });
  } catch (err) {
    return {
      ok: false,
      phase: "redis",
      exitCode: 1,
      platform: "win32",
      stateDir,
      baseUrl,
      error: redactSecrets(err?.message || err),
      repo: preflight.repo,
    };
  }

  let sub2api;
  try {
    sub2api = await startWindowsSub2api({
      sub2apiExe: preflight.binaries.sub2apiExe,
      paths,
      stateEnv,
      port,
      env: effectiveEnv,
      spawnFn: deps.spawnFn || spawnDetached,
      fetchImpl,
      waitMs: deps.healthWaitMs || 240000,
    });
  } catch (err) {
    return {
      ok: false,
      phase: "start",
      exitCode: 1,
      platform: "win32",
      stateDir,
      baseUrl,
      error: redactSecrets(err?.message || err),
      repo: preflight.repo,
      postgres,
      redis,
    };
  }

  if (!stateEnv.SUB2API_ADMIN_KEY) {
    try {
      const key = await mintReadonlyAdminKey({
        baseUrl,
        email: stateEnv.CIYUAN_LOCAL_ADMIN_EMAIL,
        password: stateEnv.CIYUAN_LOCAL_ADMIN_PASSWORD,
        fetchImpl,
      });
      stateEnv.SUB2API_ADMIN_KEY = key;
      saveEnvKey(paths.envFile, "SUB2API_ADMIN_KEY", key);
      log("[ciyuan-deploy] 已生成 FACET 只读管理 key");
    } catch (err) {
      return {
        ok: false,
        phase: "deploy",
        exitCode: 1,
        platform: "win32",
        stateDir,
        baseUrl,
        error: `生成只读管理 key 失败：${redactSecrets(err?.message || err)}`,
        repo: preflight.repo,
        postgres,
        redis,
        sub2api,
      };
    }
  }

  let wire = null;
  if (!opts.noWire) {
    const adminKey = stateEnv.SUB2API_ADMIN_KEY;
    const facetEnvFile = writeFacetEnvPs1({ file: paths.facetEnvFile, baseUrl, adminKey });
    const mcpPath = env.MCP_CONFIG_PATH || path.join(homeDir, ".facet", "mcp.json");
    const mcp = deps.mergeMcpConfig({ mcpPath });
    const settingsPath = settingsInfo.path || deps.settingsPath || findWindowsSettingsPath({ env, homeDir });
    const settings = writeWindowsFacetSettings({
      settingsPath,
      values: {
        FACET_CIYUAN_URL: baseUrl,
        FACET_CIYUAN_WORKBENCH_URL: baseUrl,
        SUB2API_BASE_URL: baseUrl,
        SUB2API_ADMIN_KEY: adminKey,
        FACET_BROKER_URL: facetUrl,
      },
    });
    wire = {
      baseUrl,
      facetEnvFile,
      mcpConfigPath: mcp.path,
      mcpUpdated: mcp.updated,
      settingsPath: settings.path || settingsPath || null,
      settingsUpdated: settings.updated === true,
      settingsBackupPath: settings.backupPath || null,
      settingsReason: settings.reason || "",
      broker: {
        plistUpdated: false,
        settingsUpdated: settings.updated === true,
        restarted: false,
        restartRequired: settings.updated === true,
      },
      facetEnvValues: ["FACET_CIYUAN_URL", "FACET_CIYUAN_WORKBENCH_URL", "SUB2API_BASE_URL", "SUB2API_ADMIN_KEY"],
    };
    log(settings.updated ? "[ciyuan-deploy] 已写入 FACET Windows settings.json（重启 FACET 后生效）" : `[ciyuan-deploy] 未写入 FACET settings.json：${settings.reason}`);
  }

  const installedService = installWindowsLogonTask({
    stateDir,
    rootDir,
    scriptPath: opts.entryScript || path.join(rootDir, "scripts", "ciyuan-local-deploy.mjs"),
    nodeExe: opts.nodeExe || process.execPath,
    runFn,
    port,
  });

  // 部署验证通过后把进程交给计划任务托管：停掉本次直接拉起的 redis/sub2api，
  // 再运行登录任务（--serve 守护循环），等 /health 由任务进程恢复。
  // 这样部署终端/SSH 退出后服务仍存活，登录后也能自启。
  const service = { ...installedService, started: false, handoff: false };
  if (installedService.installed) {
    stopWindowsPid(paths.serverPid, { runFn });
    stopWindowsPid(paths.redisPid, { runFn });
    await sleep(500);
    const started = startWindowsLogonTask({ runFn });
    service.started = started.started;
    service.error = started.error || service.error;
    const serviceWaitMs = deps.serviceWaitMs || 240000;
    const health = await waitForHttp(`${baseUrl}/health`, {
      fetchImpl,
      timeoutMs: serviceWaitMs,
    });
    service.handoff = health.ok;
    if (!health.ok) {
      return {
        ok: false,
        phase: "service",
        exitCode: 1,
        platform: "win32",
        stateDir,
        baseUrl,
        error: `计划任务已注册但服务未在 ${serviceWaitMs / 1000}s 内由任务接管${started.error ? `：${started.error}` : ""}`,
        repo: preflight.repo,
        postgres,
        redis,
        sub2api,
        pricing,
        service,
        wire,
      };
    }
  }

  // 只读观测元信息（无密钥）：供 FACET localRecipe 在 Windows 上定位随包二进制、
  // 登录任务脚本与 pid，避免把未复制到 state/bin 的随包 exe 误报为缺失。
  const deployMeta = {
    version: 1,
    platform: "win32",
    mode: "native",
    noDocker: true,
    stateDir,
    baseUrl,
    port: Number(port),
    facetUrl,
    sub2apiExe: preflight.binaries.sub2apiExe,
    redisExe: preflight.binaries.redisExe,
    database: { host: PG_HOST, port: Number(PG_PORT), user: PG_USER, database: PG_DB },
    redis: { host: "127.0.0.1", port: Number(redisPort) },
    service: { kind: "schtasks", label: WINDOWS_TASK_NAME, taskFile: paths.runCmd, installed: service.installed === true },
    pricingFile: pricing.path,
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(paths.deployMetaFile), { recursive: true });
  fs.writeFileSync(paths.deployMetaFile, `${JSON.stringify(deployMeta, null, 2)}\n`, { mode: 0o644 });

  const verify = deps.verifyLocalDeploy
    ? await deps.verifyLocalDeploy({ baseUrl, facetUrl, fetchImpl, verifyFacet: !opts.noWire })
    : { local: { ok: true, status: 200 }, facet: { ok: true, skipped: true } };
  if (!verify.local.ok) {
    return {
      ok: false,
      phase: "verify",
      exitCode: 1,
      platform: "win32",
      stateDir,
      baseUrl,
      error: verify.local.error || `本地 /health HTTP ${verify.local.status ?? "—"}`,
      repo: preflight.repo,
      deploy: { steps: ["windows-native"], ok: true },
      wire,
      verify,
    };
  }
  return {
    ok: true,
    phase: "done",
    platform: "win32",
    stateDir,
    baseUrl,
    repoDir: null,
    sourceAction: "windows-native",
    deploy: { steps: ["windows-native"], ok: true },
    postgres,
    redis,
    sub2api,
    pricing,
    service,
    wire,
    verify,
    workbenchUrl: baseUrl,
    win32: { binaries: preflight.binaries, pgAdminUrl: redactUrl(preflight.pgAdminUrl) },
  };
}

export async function runWindowsServe({
  stateDir,
  rootDir,
  port = "32080",
  env = process.env,
  log = () => {},
} = {}) {
  const paths = windowsPaths({ stateDir });
  log(`[ciyuan-serve] starting port=${port} stateDir=${stateDir}`);
  const { env: stateEnv } = ensureWindowsEnvFile({ stateDir, env });
  const currentEnv = { ...stateEnv, ...readEnvFile(paths.envFile) };
  const binaries = resolveWindowsBinaries({ rootDir, stateDir, env, opts: {} });
  log(`[ciyuan-serve] binaries sub2api=${binaries.sub2apiExe ? "yes" : "no"} redis=${binaries.redisExe ? "yes" : "no"}`);
  if (!binaries.sub2apiExe || !binaries.redisExe) {
    const missing = [];
    if (!binaries.sub2apiExe) missing.push("sub2api.exe");
    if (!binaries.redisExe) missing.push("redis-server.exe");
    throw new Error(`serve 预检失败：缺少 ${missing.join("、")}（随 FACET 安装包 resources/ciyuan/win32-x64 提供，或首次部署时用 --sub2api-exe / --redis-server 指定）`);
  }
  const redisPort = String(currentEnv.CIYUAN_LOCAL_REDIS_PORT || WINDOWS_REDIS_PORT);
  await ensureWindowsRedis({
    redisExe: binaries.redisExe,
    paths,
    port: redisPort,
    password: currentEnv.CIYUAN_LOCAL_REDIS_PASSWORD,
    env,
    waitMs: 60000,
    pingTimeoutMs: 6000,
  });
  log(`[ciyuan-serve] redis ready port=${redisPort}`);
  const baseUrl = `http://127.0.0.1:${port}`;
  while (true) {
    if (!(await waitForHttp(`${baseUrl}/health`, { timeoutMs: 1500 })).ok) {
      await ensureWindowsRedis({
        redisExe: binaries.redisExe,
        paths,
        port: redisPort,
        password: currentEnv.CIYUAN_LOCAL_REDIS_PASSWORD,
        env,
        waitMs: 60000,
        pingTimeoutMs: 6000,
      });
      const childEnv = sub2apiEnv({ env, stateEnv: currentEnv, port, dataDir: paths.dataDir, paths });
      const fd = fs.openSync(paths.serverLog, "a");
      let child;
      try {
        child = spawn(binaries.sub2apiExe, [], {
          env: childEnv,
          cwd: paths.dataDir,
          stdio: ["ignore", fd, fd],
          windowsHide: true,
        });
      } finally {
        fs.closeSync(fd);
      }
      fs.writeFileSync(paths.serverPid, String(child.pid));
      log(`[ciyuan-serve] sub2api pid=${child.pid}`);
      await new Promise((resolve) => {
        child.once("exit", resolve);
        child.once("error", resolve);
      });
      log("[ciyuan-serve] sub2api exited; restarting in 3s");
      await sleep(3000);
    } else {
      await sleep(5000);
    }
  }
}