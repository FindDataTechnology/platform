#!/usr/bin/env node
// ── 萬星词元 · FACET 本地直装（v0.12）──────────────────────────────────────
//
// 面向 FACET 用户的本地直接部署入口：一条命令完成
//   preflight（依赖检查/可选的 macOS Homebrew 补装）
//   → 取得公开的 sub2api 仓库（已有本地仓直接用，否则克隆/下载到 ~/.facet/ciyuan-local/src）
//   → macOS 调 sub2api/deploy/facet-local.sh install-service（launchd）；Linux 调 up；
//     Windows 走原生直装（复用本机 PostgreSQL 5432 + 随包/指定 sub2api.exe 与 Redis，
//     不用 Docker；当前用户 schtasks 登录自启；写 FACET settings.json）
//   → 自动接入 FACET：写 ~/.facet/mcp.json 的 ciyuan-admin 条目、更新 macOS broker plist /
//     Windows settings.json
//   → 验证本地 /health 与 FACET doctor
//
// 不读取/不输出任何密钥明文（只有写 broker plist 时从本机状态目录 .env 读取只读 key；
// 输出中的 SUB2API_ADMIN_KEY=... 会被打码）。不修改词元业务数据。
//
// 用法：
//   node scripts/ciyuan-local-deploy.mjs              # 直接部署（macOS launchd；Linux nohup；Windows 原生 + schtasks）
//   node scripts/ciyuan-local-deploy.mjs --check      # 只做依赖/仓库预检，不安装不部署
//   node scripts/ciyuan-local-deploy.mjs --sub2api-exe <path> --redis-server <path>  # Windows 指定二进制
//   node scripts/ciyuan-local-deploy.mjs --pg-admin-url <url>  # Windows 复用 5432 PG 的管理连接串
//   node scripts/ciyuan-local-deploy.mjs --pricing-file <model_pricing.json>  # Windows 指定随包本地定价缓存
//   node scripts/ciyuan-local-deploy.mjs --build      # 重建后端二进制并重启
//   node scripts/ciyuan-local-deploy.mjs --no-wire    # 只部署词元，不自动接入 FACET
//   node scripts/ciyuan-local-deploy.mjs --no-install-deps  # 缺依赖时只报错，不用 Homebrew 补装
//   node scripts/ciyuan-local-deploy.mjs --json       # 机器可读输出
//
// 退出码：0 = 成功；1 = 部署/接入/验证失败；2 = 用法错误；3 = 缺少依赖。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runWindowsDeploy, runWindowsServe } from "./ciyuan-local-win32.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(HERE, "..");
export const DEFAULT_SUB2API_REPO_URL = "https://github.com/FindDataTechnology/sub2api.git";
export const DEFAULT_TARBALL_URL = "https://codeload.github.com/FindDataTechnology/sub2api/tar.gz/refs/heads/main";
export const DEFAULT_STATE_SUBDIR = ".facet/ciyuan-local";
export const DEFAULT_PORT = "32080";
export const DEFAULT_FACET_URL = "http://127.0.0.1:3155";
export const BROKER_LABEL = "cloud.finddata.facet-broker";

export const MCP_ENTRY = {
  command: "node",
  args: ["server/ciyuan-mcp.js"],
  envRefs: ["SUB2API_BASE_URL", "SUB2API_ADMIN_KEY"],
  envRefsOptional: ["FACET_CIYUAN_URL", "FACET_BROKER_URL"],
};

const EXTRA_PATH = "/opt/homebrew/bin:/opt/homebrew/opt/postgresql@17/bin:/usr/local/bin";

const COMMAND_HINTS = {
  bash: "需要 bash（macOS 自带；Linux 通常已装）",
  python3: "macOS: brew install python；Linux: sudo apt-get install -y python3",
  curl: "macOS 自带；Linux: sudo apt-get install -y curl",
  tar: "macOS 自带；Linux 通常已装",
  git: "macOS: brew install git；Linux: sudo apt-get install -y git",
  psql: "macOS: brew install postgresql@17 && brew services start postgresql@17；Linux: sudo apt-get install -y postgresql",
  "redis-server": "macOS: brew install redis；Linux: sudo apt-get install -y redis-server",
  go: "macOS: brew install go；Linux: sudo apt-get install -y golang-go",
};

const BREW_PACKAGES = {
  psql: "postgresql@17",
  "redis-server": "redis",
  go: "go",
  python3: "python",
  git: "git",
};

export function parseArgs(argv = process.argv.slice(2), env = process.env) {
  const out = {
    json: false,
    check: false,
    noWire: false,
    noInstallDeps: false,
    build: false,
    help: false,
    serve: false,
    repo: null,
    stateDir: env.CIYUAN_LOCAL_STATE_DIR || "",
    port: String(env.CIYUAN_LOCAL_PORT || DEFAULT_PORT),
    facetUrl: String(env.FACET_URL || (process.platform === "win32" ? "http://127.0.0.1:47600" : DEFAULT_FACET_URL)).replace(/\/+$/, ""),
    sub2apiExe: env["CIYUAN_SUBD2API_EXE"] || "",
    redisServer: env.CIYUAN_LOCAL_REDIS_SERVER || "",
    pgAdminUrl: env.CIYUAN_LOCAL_PG_ADMIN_URL || "",
    pricingFile: env.CIYUAN_PRICING_FILE || "",
    rootDir: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") out.json = true;
    else if (arg === "--check") out.check = true;
    else if (arg === "--no-wire") out.noWire = true;
    else if (arg === "--no-install-deps") out.noInstallDeps = true;
    else if (arg === "--build") out.build = true;
    else if (arg === "--serve") out.serve = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--sub2api-exe") out.sub2apiExe = String(argv[++i] || "").trim();
    else if (arg === "--redis-server") out.redisServer = String(argv[++i] || "").trim();
    else if (arg === "--pg-admin-url") out.pgAdminUrl = String(argv[++i] || "").trim();
    else if (arg === "--pricing-file") out.pricingFile = String(argv[++i] || "").trim();
    else if (arg === "--root-dir") out.rootDir = String(argv[++i] || "").trim();
    else if (arg === "--repo") out.repo = String(argv[++i] || "").trim() || null;
    else if (arg === "--state-dir") out.stateDir = String(argv[++i] || "").trim();
    else if (arg === "--port") out.port = String(argv[++i] || "").trim();
    else if (arg === "--facet-url") out.facetUrl = String(argv[++i] || "").replace(/\/+$/, "");
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!/^\d+$/.test(out.port)) throw new Error(`--port 必须是数字端口：${out.port}`);
  if (!out.facetUrl) throw new Error("--facet-url is empty");
  return out;
}

function defaultRun(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  return {
    status: res.status ?? (res.error ? 127 : 1),
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error ? String(res.error.message || res.error) : "",
  };
}

export function mergePath(env = process.env, extra = EXTRA_PATH) {
  const current = String(env.PATH || "");
  const parts = current.split(":").filter(Boolean);
  const missing = extra.split(":").filter((p) => p && !parts.includes(p));
  return missing.length ? [current, ...missing].filter(Boolean).join(":") : current;
}

export function redactSecrets(text) {
  return String(text || "").replace(/(SUB2API_ADMIN_KEY=)[^\s'"]+/g, "$1***");
}

export function commandExists(cmd, { env = process.env, runFn = defaultRun } = {}) {
  const res = runFn("bash", ["-c", `command -v ${cmd} >/dev/null 2>&1`], { env });
  return res.status === 0;
}

export function psqlReachable({ env = process.env, runFn = defaultRun, platform = process.platform } = {}) {
  const user = env.CIYUAN_LOCAL_DB_ADMIN_USER || env.USER || (platform === "win32" ? "" : os.userInfo().username);
  if (!user) return false;
  const res = runFn("psql", ["-h", "127.0.0.1", "-p", "5432", "-U", user, "-d", "postgres", "-tAc", "SELECT 1"], { env });
  return res.status === 0 && res.stdout.trim() === "1";
}

export function findLocalRepo({ repoArg = null, env = process.env, rootDir = ROOT_DIR } = {}) {
  const candidates = [
    repoArg,
    env.CIYUAN_SUBD2API_REPO,
    path.resolve(rootDir, "..", "sub2api"),
    path.join(rootDir, "sub2api"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    const dir = path.resolve(candidate);
    if (fs.existsSync(path.join(dir, "deploy", "facet-local.sh"))) return dir;
  }
  return null;
}

export function checkPrerequisites({
  platform = process.platform,
  env = process.env,
  repoArg = null,
  rootDir = ROOT_DIR,
  stateDir,
  runFn = defaultRun,
} = {}) {
  const mergedEnv = { ...env, PATH: mergePath(env) };
  const exists = (cmd) => commandExists(cmd, { env: mergedEnv, runFn });
  const localRepo = findLocalRepo({ repoArg, env, rootDir });
  const binaryPath = path.join(stateDir, "bin", "sub2api");
  const needsSource = !localRepo;
  const needsGo = !fs.existsSync(binaryPath);
  const required = ["bash", "python3", "curl", "psql", "redis-server"];
  if (needsGo) required.push("go");
  if (needsSource && !exists("git")) required.push("tar");
  const missing = [];
  for (const command of required) {
    if (!exists(command)) {
      missing.push({ command, hint: COMMAND_HINTS[command] || `请先安装 ${command}` });
    }
  }
  let postgresReachable = false;
  if (exists("psql")) {
    postgresReachable = psqlReachable({ env: mergedEnv, runFn, platform });
    if (!postgresReachable) {
      missing.push({
        command: "postgresql",
        hint: "本机共享 PostgreSQL 127.0.0.1:5432 不可连接；macOS 可执行 brew services start postgresql@17，Linux 启动 postgresql 服务",
      });
    }
  }
  return {
    ok: missing.length === 0,
    missing,
    postgresReachable,
    repo: {
      localRepo,
      willClone: needsSource,
      targetDir: localRepo || path.join(stateDir, "src"),
    },
    needsGo,
    needsSource,
  };
}

export function brewInstallMissing({
  missing,
  platform = process.platform,
  env = process.env,
  runFn = defaultRun,
} = {}) {
  if (platform !== "darwin") return { attempted: false, ok: false, reason: "only macOS Homebrew auto-install is supported" };
  const mergedEnv = { ...env, PATH: mergePath(env) };
  if (!commandExists("brew", { env: mergedEnv, runFn })) {
    return { attempted: false, ok: false, reason: "Homebrew not found in PATH" };
  }
  const packages = [];
  for (const item of missing) {
    const pkg = BREW_PACKAGES[item.command];
    if (pkg && !packages.includes(pkg)) packages.push(pkg);
  }
  let installed = false;
  if (packages.length) {
    const res = runFn("brew", ["install", ...packages], { env: mergedEnv });
    if (res.status !== 0) {
      return { attempted: true, ok: false, packages, reason: redactSecrets(`${res.stderr || res.stdout || res.error}`).trim().slice(0, 400) };
    }
    installed = true;
  }
  let postgresStarted = false;
  if (missing.some((m) => m.command === "postgresql") || packages.includes("postgresql@17")) {
    const start = runFn("brew", ["services", "start", "postgresql@17"], { env: mergedEnv });
    postgresStarted = start.status === 0;
  }
  return { attempted: true, ok: true, packages, installed, postgresStarted };
}

export function acquireRepo({
  repoDir,
  repoUrl = DEFAULT_SUB2API_REPO_URL,
  tarballUrl = DEFAULT_TARBALL_URL,
  env = process.env,
  runFn = defaultRun,
} = {}) {
  const marker = path.join(repoDir, "deploy", "facet-local.sh");
  if (fs.existsSync(marker)) return { repoDir, action: "existing" };
  const mergedEnv = { ...env, PATH: mergePath(env) };
  fs.mkdirSync(path.dirname(repoDir), { recursive: true });
  const errors = [];
  if (commandExists("git", { env: mergedEnv, runFn })) {
    if (fs.existsSync(repoDir)) fs.rmSync(repoDir, { recursive: true, force: true });
    const clone = runFn("git", ["clone", "--depth", "1", repoUrl, repoDir], { env: mergedEnv, timeout: 180000 });
    if (clone.status === 0 && fs.existsSync(marker)) return { repoDir, action: "git-clone" };
    errors.push(`git clone 失败：${redactSecrets(clone.stderr || clone.stdout || clone.error).trim().slice(0, 300)}`);
  }
  if (commandExists("curl", { env: mergedEnv, runFn }) && commandExists("tar", { env: mergedEnv, runFn })) {
    const tmp = `${repoDir}.tar.gz`;
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    const dl = runFn("curl", ["-fsSL", "-o", tmp, tarballUrl], { env: mergedEnv, timeout: 180000 });
    if (dl.status === 0) {
      if (fs.existsSync(repoDir)) fs.rmSync(repoDir, { recursive: true, force: true });
      fs.mkdirSync(repoDir, { recursive: true });
      const untar = runFn("tar", ["-xzf", tmp, "--strip-components=1", "-C", repoDir], { env: mergedEnv });
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* best effort */
      }
      if (untar.status === 0 && fs.existsSync(marker)) return { repoDir, action: "tarball" };
      errors.push(`tar 解压失败：${redactSecrets(untar.stderr || untar.stdout).trim().slice(0, 300)}`);
    } else {
      errors.push(`下载 tarball 失败：${redactSecrets(dl.stderr || dl.stdout || dl.error).trim().slice(0, 300)}`);
    }
  }
  throw new Error(`无法取得 sub2api 仓库（${repoDir}）：${errors.join("；") || "缺少 git 或 curl/tar"}`);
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

export function writeFacetEnvFile({ stateDir, baseUrl, adminKey }) {
  const file = path.join(stateDir, "facet-env.sh");
  fs.writeFileSync(
    file,
    [
      "# 萬星词元 · FACET 接入环境（自动生成；不要提交到版本库）",
      `export FACET_CIYUAN_URL=${baseUrl}`,
      `export FACET_CIYUAN_WORKBENCH_URL=${baseUrl}`,
      `export SUB2API_BASE_URL=${baseUrl}`,
      `export SUB2API_ADMIN_KEY=${adminKey}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  fs.chmodSync(file, 0o600);
  return file;
}

export function mergeMcpConfig({ mcpPath, entry = MCP_ENTRY }) {
  let doc = { mcpServers: {} };
  if (fs.existsSync(mcpPath)) {
    const raw = fs.readFileSync(mcpPath, "utf8").trim();
    if (raw) {
      doc = JSON.parse(raw);
      if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error(`${mcpPath} 不是 JSON 对象`);
    }
  }
  if (!doc.mcpServers || typeof doc.mcpServers !== "object" || Array.isArray(doc.mcpServers)) doc.mcpServers = {};
  doc.mcpServers["ciyuan-admin"] = { ...entry };
  fs.mkdirSync(path.dirname(mcpPath), { recursive: true });
  const tmp = `${mcpPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o644 });
  fs.renameSync(tmp, mcpPath);
  return { path: mcpPath, updated: true };
}

export function updateBrokerPlist({ plistPath, values, backupPath = `${plistPath}.pre-ciyuan-deploy.bak`, runFn = defaultRun, env = process.env }) {
  if (!fs.existsSync(plistPath)) return { updated: false, reason: "plist not found" };
  if (!fs.existsSync(backupPath)) {
    fs.copyFileSync(plistPath, backupPath);
    fs.chmodSync(backupPath, 0o600);
  }
  const py = [
    "import json, plistlib, sys",
    "path = sys.argv[1]",
    "values = json.load(sys.stdin)",
    "with open(path, 'rb') as f:",
    "    doc = plistlib.load(f)",
    "env = doc.setdefault('EnvironmentVariables', {})",
    "env.update(values)",
    "with open(path, 'wb') as f:",
    "    plistlib.dump(doc, f)",
  ].join("\n");
  const res = runFn("python3", ["-c", py, plistPath], { env, input: JSON.stringify(values) });
  if (res.status !== 0) throw new Error(`更新 ${plistPath} 失败：${redactSecrets(res.stderr || res.stdout || res.error).trim().slice(0, 300)}`);
  fs.chmodSync(plistPath, 0o644);
  return { updated: true, path: plistPath, backupPath };
}

async function waitForUrl(url, { fetchImpl = fetch, timeoutMs = 20000, okFn = (r) => r.ok } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(4000), cache: "no-store" });
      if (okFn(res)) return { ok: true, status: res.status };
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = String(err?.message || err);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { ok: false, error: lastError || "timeout" };
}

export async function wireFacet({
  stateDir,
  port = DEFAULT_PORT,
  homeDir = os.homedir(),
  platform = process.platform,
  env = process.env,
  facetUrl = DEFAULT_FACET_URL,
  runFn = defaultRun,
  fetchImpl = fetch,
  restartBroker = true,
  log = () => {},
} = {}) {
  const envFile = path.join(stateDir, ".env");
  const stateEnv = readEnvFile(envFile);
  const adminKey = stateEnv.SUB2API_ADMIN_KEY || "";
  if (!adminKey) throw new Error(`未在 ${envFile} 找到 SUB2API_ADMIN_KEY（请先完成词元本地部署）`);
  const baseUrl = `http://127.0.0.1:${port}`;
  const facetEnvFile = writeFacetEnvFile({ stateDir, baseUrl, adminKey });
  const mcpPath = env.MCP_CONFIG_PATH || path.join(homeDir, ".facet", "mcp.json");
  const mcp = mergeMcpConfig({ mcpPath });
  let broker = { plistUpdated: false, restarted: false, healthOk: null };
  if (platform === "darwin") {
    const plistPath = path.join(homeDir, "Library", "LaunchAgents", `${BROKER_LABEL}.plist`);
    if (fs.existsSync(plistPath)) {
      updateBrokerPlist({
        plistPath,
        env: { ...env, PATH: mergePath(env) },
        runFn,
        values: {
          FACET_CIYUAN_URL: baseUrl,
          FACET_CIYUAN_WORKBENCH_URL: baseUrl,
          SUB2API_BASE_URL: baseUrl,
          SUB2API_ADMIN_KEY: adminKey,
        },
      });
      broker.plistUpdated = true;
      broker.plistPath = plistPath;
      if (restartBroker) {
        const uid = typeof process.getuid === "function" ? process.getuid() : "";
        const kick = runFn("launchctl", ["kickstart", "-k", `gui/${uid}/${BROKER_LABEL}`], { env: { ...env, PATH: mergePath(env) } });
        if (kick.status !== 0) {
          broker.restartError = redactSecrets(kick.stderr || kick.stdout || kick.error).trim().slice(0, 300);
        } else {
          broker.restarted = true;
          const health = await waitForUrl(`${String(facetUrl || DEFAULT_FACET_URL).replace(/\/+$/, "")}/api/health`, { fetchImpl, timeoutMs: 20000 });
          broker.healthOk = health.ok === true;
          if (!health.ok) broker.healthError = health.error || "FACET health not ready";
        }
      }
      log(broker.restarted ? "[ciyuan-deploy] 已更新 FACET broker plist 并重启 broker" : "[ciyuan-deploy] 已更新 FACET broker plist");
    }
  }
  return {
    baseUrl,
    facetEnvFile,
    mcpConfigPath: mcp.path,
    mcpUpdated: mcp.updated,
    broker,
    facetEnvValues: ["FACET_CIYUAN_URL", "FACET_CIYUAN_WORKBENCH_URL", "SUB2API_BASE_URL", "SUB2API_ADMIN_KEY"],
  };
}

export async function verifyLocalDeploy({
  baseUrl,
  facetUrl = DEFAULT_FACET_URL,
  fetchImpl = fetch,
  verifyFacet = true,
} = {}) {
  const out = { local: { ok: false }, facet: { ok: false, skipped: !verifyFacet } };
  try {
    const res = await fetchImpl(`${baseUrl}/health`, { signal: AbortSignal.timeout(6000), cache: "no-store" });
    out.local.status = res.status;
    const text = typeof res.text === "function" ? await res.text() : "";
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    out.local.ok = res.ok === true && (body?.status === "ok" || body?.ok === true);
    out.local.body = body;
  } catch (err) {
    out.local.error = String(err?.message || err);
  }
  if (verifyFacet) {
    try {
      const res = await fetchImpl(`${String(facetUrl).replace(/\/+$/, "")}/api/infra/ciyuan/summary`, {
        signal: AbortSignal.timeout(30000),
        cache: "no-store",
        headers: { accept: "application/json" },
      });
      if (res.status === 401 || res.status === 403) {
        out.facet = { ok: false, skipped: true, status: res.status, reason: "FACET 需要登录，略过快照复核" };
      } else if (!res.ok) {
        out.facet = { ok: false, status: res.status, error: `HTTP ${res.status}` };
      } else {
        const body = await res.json();
        const layer = body?.layer || null;
        const doctor = layer?.details?.doctor || null;
        out.facet = {
          ok: layer?.status === "ok" && doctor?.status === "ok",
          status: res.status,
          layerStatus: layer?.status || null,
          doctorStatus: doctor?.status || null,
          summary: doctor?.summary || null,
          actions: Array.isArray(doctor?.actions) ? doctor.actions : [],
        };
      }
    } catch (err) {
      out.facet = { ok: false, error: String(err?.message || err) };
    }
  }
  return out;
}

export function deploySteps({ platform = process.platform, build = false } = {}) {
  if (platform === "win32") return [["windows-native"]];
  if (platform === "darwin") {
    if (build) {
      return [
        ["up", "--build"],
        ["install-service"],
      ];
    }
    return [["install-service"]];
  }
  return [build ? ["up", "--build"] : ["up"]];
}

export async function runLocalDeploy({
  args,
  env = process.env,
  platform = process.platform,
  rootDir = ROOT_DIR,
  homeDir = os.homedir(),
  runFn = defaultRun,
  fetchImpl = fetch,
  log = () => {},
  restartBroker = true,
  deps = {},
} = {}) {
  const opts = args || parseArgs([]);
  if (platform === "win32") {
    return runWindowsDeploy({
      opts,
      env,
      rootDir,
      homeDir,
      runFn,
      fetchImpl,
      log,
      deps: { mergeMcpConfig, verifyLocalDeploy, ...deps },
    });
  }
  const stateDir = path.resolve(opts.stateDir || path.join(homeDir, DEFAULT_STATE_SUBDIR));
  const port = String(opts.port || DEFAULT_PORT);
  const baseUrl = `http://127.0.0.1:${port}`;
  const mergedEnv = { ...env, PATH: mergePath(env), CIYUAN_LOCAL_STATE_DIR: stateDir, CIYUAN_LOCAL_PORT: port };
  let preflight = checkPrerequisites({ platform, env, repoArg: opts.repo, rootDir, stateDir, runFn });

  // macOS：默认用 Homebrew 自动补齐缺失依赖（可用 --no-install-deps 关闭）。
  if (!preflight.ok && platform === "darwin" && !opts.noInstallDeps) {
    const installable = preflight.missing.filter((m) => m.command !== "bash" && (BREW_PACKAGES[m.command] || m.command === "postgresql"));
    if (installable.length) {
      log(`[ciyuan-deploy] 缺少依赖，尝试用 Homebrew 补装：${installable.map((m) => m.command).join(", ")}`);
      const brew = brewInstallMissing({ missing: installable, platform, env, runFn });
      if (brew.attempted) preflight = checkPrerequisites({ platform, env, repoArg: opts.repo, rootDir, stateDir, runFn });
      if (brew.attempted && brew.reason) log(`[ciyuan-deploy] Homebrew 补装未完成：${brew.reason}`);
    }
  }
  if (!preflight.ok) {
    return { ok: false, phase: "preflight", exitCode: 3, stateDir, baseUrl, missing: preflight.missing, repo: preflight.repo };
  }
  if (opts.check) {
    return {
      ok: true,
      phase: "check",
      stateDir,
      baseUrl,
      repo: preflight.repo,
      plan: { platform, steps: deploySteps({ platform, build: opts.build }).map((s) => s.join(" ")) },
    };
  }

  let repoDir = preflight.repo.localRepo;
  let sourceAction = "existing";
  if (!repoDir) {
    try {
      const acquired = acquireRepo({ repoDir: preflight.repo.targetDir, env: mergedEnv, runFn });
      repoDir = acquired.repoDir;
      sourceAction = acquired.action;
    } catch (err) {
      return { ok: false, phase: "source", exitCode: 1, stateDir, baseUrl, error: String(err?.message || err) };
    }
  }

  const script = path.join(repoDir, "deploy", "facet-local.sh");
  const deploy = { steps: [], outputTail: [], ok: true };
  for (const stepArgs of deploySteps({ platform, build: opts.build })) {
    log(`[ciyuan-deploy] 执行 facet-local.sh ${stepArgs.join(" ")}`);
    const res = runFn("bash", [script, ...stepArgs], { env: mergedEnv, timeout: 900000 });
    deploy.steps.push({ args: stepArgs, exitCode: res.status });
    const combined = redactSecrets(`${res.stdout || ""}\n${res.stderr || ""}`).trim();
    if (combined) deploy.outputTail = combined.split(/\r?\n/).slice(-20);
    if (res.status !== 0) {
      deploy.ok = false;
      deploy.error = combined.split(/\r?\n/).slice(-3).join(" | ") || res.error || `exit ${res.status}`;
      return { ok: false, phase: "deploy", exitCode: 1, stateDir, baseUrl, repoDir, sourceAction, deploy };
    }
  }

  let wire = null;
  if (!opts.noWire) {
    try {
      wire = await wireFacet({
        stateDir,
        port,
        homeDir,
        platform,
        env,
        facetUrl: opts.facetUrl,
        runFn,
        fetchImpl,
        restartBroker,
        log,
      });
    } catch (err) {
      return { ok: false, phase: "wire", exitCode: 1, stateDir, baseUrl, repoDir, sourceAction, deploy, error: String(err?.message || err) };
    }
  }

  const verify = await verifyLocalDeploy({ baseUrl, facetUrl: opts.facetUrl, fetchImpl, verifyFacet: !opts.noWire });
  if (!verify.local.ok) {
    return { ok: false, phase: "verify", exitCode: 1, stateDir, baseUrl, repoDir, sourceAction, deploy, wire, verify };
  }
  return {
    ok: true,
    phase: "done",
    stateDir,
    baseUrl,
    repoDir,
    sourceAction,
    deploy,
    wire,
    verify,
    workbenchUrl: baseUrl,
  };
}

export function formatHuman(result) {
  if (!result.ok) {
    const lines = [`✗ 词元本地直装未完成（阶段：${result.phase}）`];
    if (result.error) lines.push(`  错误：${result.error}`);
    if (Array.isArray(result.missing) && result.missing.length) {
      lines.push("  缺少依赖/环境：");
      for (const item of result.missing) lines.push(`   - ${item.command}: ${item.hint}`);
    }
    if (result.deploy?.outputTail?.length) lines.push(`  部署输出：${result.deploy.outputTail.slice(-3).join(" | ")}`);
    if (result.stateDir) lines.push(`  状态目录：${result.stateDir}`);
    return lines.join("\n");
  }
  if (result.phase === "check") {
    if (result.platform === "win32") {
      return [
        "✓ 词元本地直装预检通过（未执行部署）",
        "  平台：Windows 原生直装（复用本机 PostgreSQL 5432，不使用 Docker）",
        `  sub2api.exe：${result.binaries?.sub2apiExe || "—"}`,
        `  redis-server.exe：${result.binaries?.redisExe || "—"}`,
        `  PostgreSQL：${result.pg?.adminUrl || "—"}（role=${result.pg?.role || "ciyuan"}，db=${result.pg?.database || "ciyuan_local"}）`,
        `  状态目录：${result.stateDir}`,
      ].join("\n");
    }
    return [
      "✓ 词元本地直装预检通过（未执行部署）",
      `  仓库：${result.repo.localRepo || `${result.repo.targetDir}（将自动下载公开仓库）`}`,
      `  计划：${result.plan.steps.join(" → ")}`,
      `  状态目录：${result.stateDir}`,
    ].join("\n");
  }
  const d = result.verify?.local;
  const facet = result.verify?.facet;
  const lines = [
    "✓ 萬星词元本地部署完成",
    `  工作台：${result.workbenchUrl || result.baseUrl}`,
    `  健康检查：${d?.ok ? "ok" : "fail"}（HTTP ${d?.status ?? "—"}）`,
    `  仓库来源：${result.sourceAction}${result.repoDir ? `（${result.repoDir}）` : ""}`,
    `  状态目录：${result.stateDir}`,
  ];
  if (result.platform === "win32") {
    lines.push("  平台：Windows 原生直装（复用本机 PostgreSQL 5432，不使用 Docker）");
    if (result.service) {
      lines.push(`  登录自启：${result.service.installed ? `已注册计划任务 ${result.service.taskName}` : `未注册（${result.service.error || "schtasks 失败"}）`}`);
    }
    if (result.wire) {
      lines.push(`  FACET 接入：MCP=${result.wire.mcpUpdated ? "已写入" : "未写入"}；settings.json=${result.wire.settingsUpdated ? `已写入（重启 FACET 后生效）` : `未写入（${result.wire.settingsReason || "未找到"}）`}`);
      lines.push(`  FACET 接入环境：. ${result.wire.facetEnvFile}（PowerShell）`);
    }
  } else if (result.wire) {
    lines.push(`  FACET 接入：MCP=${result.wire.mcpUpdated ? "已写入" : "未写入"}；broker plist=${result.wire.broker?.plistUpdated ? "已更新" : "未发现/未更新"}${result.wire.broker?.restarted ? "，已重启" : ""}`);
    lines.push(`  FACET 接入环境：source ${result.wire.facetEnvFile}`);
  }
  if (result.verify?.facet && !result.verify.facet.skipped) {
    const s = facet?.summary;
    lines.push(`  FACET 自检：${facet?.ok ? "通过" : "未通过"}${s ? `（${s.pass}/${s.total} pass）` : facet?.error ? `（${facet.error}）` : ""}`);
  } else if (result.verify?.facet?.skipped) {
    lines.push("  FACET 自检：已略过（未接入或需要登录）");
  }
  lines.push("  下一步：打开上面工作台完成管理员登录/账号配置；如需只读 MCP，确认 FACET 已重启并可读词元层。");
  return lines.join("\n");
}

async function main() {
  let args;
  try {
    args = parseArgs();
  } catch (err) {
    console.error(`ciyuan-local-deploy: ${err.message}`);
    process.exit(2);
  }
  if (args.help) {
    console.log("用法：node scripts/ciyuan-local-deploy.mjs [--check] [--build] [--no-wire] [--no-install-deps] [--repo <sub2api目录>] [--state-dir <目录>] [--port 32080] [--json]");
    console.log("Windows：--sub2api-exe <sub2api.exe> --redis-server <redis-server.exe> --pg-admin-url <postgresql://...@127.0.0.1:5432/postgres> [--pricing-file <model_pricing.json>]");
    process.exit(0);
  }
  const log = args.json ? () => {} : (line) => console.log(line);
  if (args.serve) {
    const rootDir = args.rootDir ? path.resolve(args.rootDir) : ROOT_DIR;
    const stateDir = path.resolve(args.stateDir || path.join(os.homedir(), DEFAULT_STATE_SUBDIR));
    await runWindowsServe({ stateDir, rootDir, port: args.port, env: process.env, log });
    return;
  }
  const result = await runLocalDeploy({ args, log });
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else console.log(formatHuman(result));
  process.exitCode = result.ok ? 0 : result.exitCode || 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(`ciyuan-local-deploy: ${redactSecrets(err?.stack || err?.message || err)}`);
    process.exit(1);
  });
}
