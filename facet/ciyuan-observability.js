// ── 词元（Ciyuan）基础层观测面（facet-ciyuan-infra-v0.2）────────────────────
//
// 词元（sub2api 家族）仍是独立服务：FACET 这里只读纳管，不合并进程、不复制
// 数据、不新增第二套计费口径。数据源：
//   · 健康       —— GET <FACET_CIYUAN_URL>/health（公开探针）
//   · 管理只读面 —— fd-payments credential boundary（createGatewayAdmin），
//                   经既有 admin 路由读 dashboard/ops/groups/accounts；凭据
//                   只由 gateway-admin 解析，本模块不读 SUB2API_* 环境键。
//
// 失败不伪造成功：未配置 → unconfigured；健康探针不通 → unavailable；管理
// 凭据缺失或管理读面报错 → degraded（健康仍如实展示可达）；全部成功 → ok。

import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { createGatewayAdmin } from "../fd-payments/src/index.js";

const DEFAULT_MCP_SERVER = "ciyuan-admin";
const DEFAULT_LOCAL_RECIPE_SERVICE = "cloud.finddata.ciyuan-local";
const trimBase = (value) => String(value || "").trim().replace(/\/+$/, "");
const errorText = (err) => String(err?.message ?? err ?? "unknown error").slice(0, 240);

function numOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function money(value) {
  return typeof value === "number" && Number.isFinite(value) ? `$${value.toFixed(4)}` : null;
}

function pickStats(raw) {
  if (!raw || typeof raw !== "object") return null;
  const keys = [
    "total_users",
    "today_new_users",
    "active_users",
    "total_api_keys",
    "active_api_keys",
    "total_accounts",
    "normal_accounts",
    "error_accounts",
    "ratelimit_accounts",
    "overload_accounts",
    "total_requests",
    "total_tokens",
    "total_cost",
    "total_actual_cost",
    "today_requests",
    "today_tokens",
    "today_cost",
    "today_actual_cost",
    "average_duration_ms",
    "rpm",
    "tpm",
  ];
  const out = {};
  for (const key of keys) out[key] = typeof raw[key] === "number" && Number.isFinite(raw[key]) ? raw[key] : null;
  out.stats_updated_at = typeof raw.stats_updated_at === "string" ? raw.stats_updated_at : null;
  out.stats_stale = raw.stats_stale === true;
  return out;
}

function pickOps(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    healthScore: numOrNull(raw.health_score),
    sla: numOrNull(raw.sla),
    errorRate: numOrNull(raw.error_rate),
    requestCountTotal: numOrNull(raw.request_count_total),
    tokenConsumed: numOrNull(raw.token_consumed),
    successCount: numOrNull(raw.success_count),
    errorCountTotal: numOrNull(raw.error_count_total),
    startTime: typeof raw.start_time === "string" ? raw.start_time : null,
    endTime: typeof raw.end_time === "string" ? raw.end_time : null,
  };
}

async function probeHealth(baseUrl, { fetchImpl = null, timeoutMs = 5000 } = {}) {
  const doFetch = fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(`${baseUrl}/health`, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    return { ok: res.ok, status: res.status, error: res.ok ? null : `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, status: 0, error: errorText(err) };
  } finally {
    clearTimeout(timer);
  }
}

// ── MCP 双通道状态（v0.5）：只读检查 operator mcp.json 与 fd-mcp-gateway 注册态 ──

export function resolveOperatorMcpConfigPath(env = {}) {
  const explicit = String(env?.MCP_CONFIG_PATH || env?.FACET_MCP_CONFIG_PATH || "").trim();
  return explicit ? path.resolve(explicit) : path.resolve("mcp.json");
}

export function inspectOperatorMcpConfig({
  env = {},
  configPath = "",
  fsImpl = fs,
  serverName = DEFAULT_MCP_SERVER,
} = {}) {
  const file = path.resolve(configPath || resolveOperatorMcpConfigPath(env));
  const base = {
    id: "operator",
    label: "operator stdio",
    file,
    server: serverName,
    configured: false,
    mounted: false,
    state: "absent",
    detail: null,
    transport: null,
    envRefs: [],
  };
  let raw;
  try {
    raw = fsImpl.readFileSync(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return { ...base, detail: `${file} 不存在` };
    return { ...base, state: "unreadable", detail: `读取失败：${errorText(err)}` };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ...base, state: "invalid", detail: `JSON 无法解析：${errorText(err)}` };
  }
  const servers = parsed && typeof parsed === "object" && parsed.mcpServers && typeof parsed.mcpServers === "object"
    ? parsed.mcpServers
    : null;
  const entry = servers ? servers[serverName] : null;
  if (!entry || typeof entry !== "object") {
    return { ...base, detail: `${file} 中没有 ${serverName} 条目` };
  }
  if (entry.enabled === false || entry.disabled === true) {
    return { ...base, configured: true, state: "disabled", detail: `${file} 中 ${serverName} 已停用` };
  }
  const envRefs = new Set();
  if (Array.isArray(entry.envRefs)) for (const v of entry.envRefs) envRefs.add(String(v));
  else if (entry.envRefs && typeof entry.envRefs === "object") for (const v of Object.keys(entry.envRefs)) envRefs.add(String(v));
  if (Array.isArray(entry.envRefsOptional)) for (const v of entry.envRefsOptional) envRefs.add(String(v));
  const transport = entry.url ? "http" : entry.command ? "stdio" : "unknown";
  const refs = [...envRefs];
  return {
    ...base,
    configured: true,
    mounted: true,
    state: "mounted",
    transport,
    envRefs: refs,
    detail: `${file} · ${serverName} · ${transport}${refs.length ? ` · envRefs ${refs.length} 个` : ""}`,
  };
}

export async function inspectGatewayChannel({
  env = {},
  fetchImpl = null,
  baseUrl = "",
  serverName = DEFAULT_MCP_SERVER,
  timeoutMs = 2500,
} = {}) {
  const base = trimBase(baseUrl || env?.FD_GATEWAY_URL || env?.FACET_GATEWAY_URL);
  const endpoint = `/mcp/${serverName}`;
  const out = {
    id: "gateway",
    label: "fd-mcp-gateway",
    baseUrl: base || null,
    server: serverName,
    endpoint,
    configured: Boolean(base),
    registered: false,
    enabled: false,
    state: "unconfigured",
    transport: null,
    healthStatus: null,
    detail: null,
  };
  if (!base) return { ...out, detail: "FD_GATEWAY_URL 未配置" };
  const doFetch = fetchImpl ?? (typeof fetch === "function" ? fetch : null);
  if (!doFetch) return { ...out, state: "unreachable", detail: "运行时没有 fetch 实现" };
  const headers = { accept: "application/json" };
  if (env?.FD_GATEWAY_TOKEN) headers.authorization = `Bearer ${env.FD_GATEWAY_TOKEN}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(`${base}/api/servers`, { headers, signal: controller.signal });
    if (!res.ok) return { ...out, state: "unreachable", detail: `GET /api/servers HTTP ${res.status}` };
    let data;
    try {
      data = await res.json();
    } catch {
      return { ...out, state: "unreachable", detail: "GET /api/servers 返回非 JSON" };
    }
    const servers = Array.isArray(data?.servers) ? data.servers : [];
    const found = servers.find((s) => String(s?.name ?? s?.id ?? "") === serverName);
    if (!found) return { ...out, state: "absent", detail: `网关目录中没有 ${serverName}` };
    const enabled = found.enabled !== false && found.is_enabled !== false;
    const transport = found.transport ?? null;
    const healthStatus = found.health_status ?? null;
    if (!enabled) {
      return { ...out, registered: true, enabled: false, state: "disabled", transport, healthStatus, detail: `${base} · ${serverName} 已停用` };
    }
    return {
      ...out,
      registered: true,
      enabled: true,
      state: "registered",
      transport,
      healthStatus,
      detail: `${base} · ${endpoint} · ${transport || "stdio"}${healthStatus ? ` · ${healthStatus}` : ""}`,
    };
  } catch (err) {
    return { ...out, state: "unreachable", detail: `网关不可达：${errorText(err)}` };
  } finally {
    clearTimeout(timer);
  }
}

export async function readCiyuanMcpChannels({
  env = {},
  now = () => new Date(),
  fetchImpl = null,
  fsImpl = fs,
  configPath = "",
  gatewayBaseUrl = "",
  serverName = DEFAULT_MCP_SERVER,
} = {}) {
  const operator = inspectOperatorMcpConfig({ env, configPath, fsImpl, serverName });
  const gateway = await inspectGatewayChannel({ env, fetchImpl, baseUrl: gatewayBaseUrl, serverName });
  const anyLive = operator.state === "mounted" || (gateway.state === "registered" && gateway.enabled === true);
  return { checkedAt: now().toISOString(), anyLive, operator, gateway };
}

export function summarizeMcpChannels(channels) {
  if (!channels) return "通道状态未采集";
  const op = channels.operator ?? {};
  const gw = channels.gateway ?? {};
  const opLabel =
    op.state === "mounted" ? "operator 已挂载" :
    op.state === "absent" ? "operator 未挂载" :
    op.state === "disabled" ? "operator 已停用" :
    `operator ${op.state || "未知"}`;
  const gwLabel =
    gw.state === "registered" ? "gateway 已注册" :
    gw.state === "unconfigured" ? "gateway 未配置" :
    gw.state === "absent" ? "gateway 未注册" :
    gw.state === "disabled" ? "gateway 已停用" :
    gw.state === "unreachable" ? "gateway 不可达" :
    `gateway ${gw.state || "未知"}`;
  return `${opLabel} · ${gwLabel}`;
}

function mcpChannelSources(channels) {
  const op = channels?.operator ?? {};
  const gw = channels?.gateway ?? {};
  const opState = op.state === "mounted" ? "ok" : op.state === "absent" ? "skipped" : "unavailable";
  const gwState = gw.state === "registered" ? "ok" : gw.state === "absent" || gw.state === "unconfigured" ? "skipped" : "unavailable";
  return [
    {
      id: "mcp_operator",
      label: "MCP 通道 · operator stdio",
      state: opState,
      detail: op.detail ?? (opState === "skipped" ? "未在 operator mcp.json 中检测到 ciyuan-admin" : "通道状态未知"),
    },
    {
      id: "mcp_gateway",
      label: "MCP 通道 · fd-mcp-gateway",
      state: gwState,
      detail: gw.detail ?? (gwState === "skipped" ? "未注册到 fd-mcp-gateway 或未配置 FD_GATEWAY_URL" : "通道状态未知"),
    },
  ];
}

// ── 本地部署 recipe 只读自检（v0.6）：仅元信息，绝不读取 .env 内容 ──────────

export function resolveLocalRecipeStateDir(env = {}) {
  const explicit = String(env?.CIYUAN_LOCAL_STATE_DIR || "").trim();
  if (explicit) return path.resolve(explicit);
  const home = String(env?.USERPROFILE || env?.HOME || os.homedir() || "").trim();
  return path.join(home, ".facet", "ciyuan-local");
}

function statSafe(fsImpl, file) {
  try {
    return fsImpl.statSync(file);
  } catch {
    return null;
  }
}

function fileMode(stat) {
  return (stat.mode & 0o777).toString(8).padStart(3, "0");
}

function defaultLaunchctlInspect({ uid, label, timeoutMs = 900 }) {
  return new Promise((resolve) => {
    execFile(
      "launchctl",
      ["print", `gui/${uid}/${label}`],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const text = String(stderr || err.message || "").trim();
          if (err.code === 113 || /Could not find service/i.test(text)) {
            resolve({ loaded: false, runtimeState: null, pid: null, error: null });
            return;
          }
          resolve({ loaded: false, runtimeState: null, pid: null, error: errorText(text || "launchctl print failed") });
          return;
        }
        const out = String(stdout || "");
        const stateMatch = out.match(/^\s*state\s*=\s*(.+)$/m);
        const pidMatch = out.match(/^\s*pid\s*=\s*(\d+)\s*$/m);
        resolve({
          loaded: true,
          runtimeState: stateMatch ? stateMatch[1].trim() : null,
          pid: pidMatch ? Number(pidMatch[1]) : null,
          error: null,
        });
      },
    );
  });
}

function defaultSchtasksInspect({ label, timeoutMs = 900 }) {
  return new Promise((resolve) => {
    execFile(
      "schtasks",
      ["/Query", "/TN", label, "/FO", "LIST"],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const text = String(stderr || stdout || err.message || "").trim();
          if (/cannot find|does not exist|找不到|没有与指定标准|系统找不到/i.test(text)) {
            resolve({ loaded: false, runtimeState: null, error: null });
            return;
          }
          resolve({ loaded: false, runtimeState: null, error: errorText(text || "schtasks query failed") });
          return;
        }
        const out = String(stdout || "");
        const statusMatch = out.match(/(?:Status|状态)\s*[:：]\s*(.+)/i);
        const raw = statusMatch ? statusMatch[1].trim() : "";
        const runtimeState = /running|正在运行/i.test(raw)
          ? "running"
          : /ready|就绪|准备/i.test(raw)
            ? "ready"
            : raw || "registered";
        resolve({ loaded: true, runtimeState, error: null });
      },
    );
  });
}

function readTextSafe(fsImpl, file) {
  try {
    if (!fsImpl.existsSync(file)) return "";
    return String(fsImpl.readFileSync(file, "utf8") || "");
  } catch {
    return "";
  }
}

function readWindowsDeployMeta(fsImpl, file) {
  const raw = readTextSafe(fsImpl, file).trim();
  if (!raw) return null;
  try {
    const doc = JSON.parse(raw);
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
    return doc;
  } catch {
    return null;
  }
}

function probeTcpPort(host, port, timeoutMs = 600) {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return resolve(null);
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

export async function inspectLocalRecipe({
  env = {},
  stateDir = "",
  fsImpl = fs,
  launchctlFn = null,
  schtasksFn = null,
  portProbeFn = null,
  platform = process.platform,
  now = () => new Date(),
} = {}) {
  const checkedAt = now().toISOString();
  const dir = path.resolve(stateDir || resolveLocalRecipeStateDir(env));
  const home = String(env?.USERPROFILE || env?.HOME || os.homedir() || "").trim();
  const label = DEFAULT_LOCAL_RECIPE_SERVICE;
  const isWindows = platform === "win32";
  const envPath = path.join(dir, ".env");
  const binPath = path.join(dir, "bin", isWindows ? "sub2api.exe" : "sub2api");
  const plistPath = !isWindows && home ? path.join(home, "Library", "LaunchAgents", `${label}.plist`) : "";
  const taskFile = isWindows ? path.join(dir, "run-ciyuan.cmd") : "";
  const deployMetaPath = isWindows ? path.join(dir, "deploy.json") : "";
  const serverPidPath = isWindows ? path.join(dir, "run", "server.pid") : "";
  const stateStat = statSafe(fsImpl, dir);
  const envStat = statSafe(fsImpl, envPath);
  const plistStat = !isWindows && plistPath ? statSafe(fsImpl, plistPath) : null;
  const taskFileStat = isWindows && taskFile ? statSafe(fsImpl, taskFile) : null;
  const taskFileExists = Boolean(taskFileStat?.isFile());
  const plistExists = Boolean(plistStat?.isFile());
  const stateDirExists = Boolean(stateStat?.isDirectory());
  const envMode = envStat?.isFile() ? fileMode(envStat) : null;
  const envFile = {
    path: envPath,
    exists: Boolean(envStat?.isFile()),
    mode: envStat?.isFile() ? (isWindows ? "ACL" : envMode) : null,
    safe: envStat?.isFile() ? (isWindows ? true : (envStat.mode & 0o077) === 0) : false,
    permissionModel: isWindows ? "windows-acl" : "posix-mode",
  };
  const deployMeta = isWindows ? readWindowsDeployMeta(fsImpl, deployMetaPath) : null;
  let actualBinPath = binPath;
  let binStat = statSafe(fsImpl, actualBinPath);
  let binarySource = "state-dir";
  if (isWindows && !binStat?.isFile() && typeof deployMeta?.sub2apiExe === "string" && path.isAbsolute(deployMeta.sub2apiExe)) {
    const bundledStat = statSafe(fsImpl, deployMeta.sub2apiExe);
    if (bundledStat?.isFile()) {
      actualBinPath = deployMeta.sub2apiExe;
      binStat = bundledStat;
      binarySource = "bundled";
    }
  }
  const binary = {
    path: actualBinPath,
    exists: Boolean(binStat?.isFile()),
    size: binStat?.isFile() ? binStat.size : null,
    mtime: binStat?.isFile() ? new Date(binStat.mtimeMs).toISOString() : null,
    source: binarySource,
  };
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const platformSupported = isWindows || (platform === "darwin" && uid != null);
  const pidText = isWindows ? readTextSafe(fsImpl, serverPidPath).trim() : "";
  const pidFilePid = /^\d+$/.test(pidText) ? Number(pidText) : null;
  let launch = { loaded: false, runtimeState: null, pid: pidFilePid, error: null, checked: false };
  if (isWindows) {
    if (typeof schtasksFn === "function") {
      try {
        const got = (await schtasksFn({ label, taskName: label, taskFile })) || {};
        launch = {
          loaded: Boolean(got.loaded),
          runtimeState: got.runtimeState ?? null,
          pid: Number.isFinite(got.pid) ? got.pid : pidFilePid,
          error: got.error ? errorText(got.error) : null,
          checked: true,
        };
      } catch (err) {
        launch = { loaded: false, runtimeState: null, pid: pidFilePid, error: errorText(err), checked: true };
      }
    } else if (taskFileExists) {
      const got = await defaultSchtasksInspect({ label });
      launch = { ...got, pid: pidFilePid, checked: true };
    }
  } else {
    if (typeof launchctlFn === "function") {
      try {
        const got = (await launchctlFn({ uid, label, plistPath })) || {};
        launch = {
          loaded: Boolean(got.loaded),
          runtimeState: got.runtimeState ?? null,
          pid: Number.isFinite(got.pid) ? got.pid : null,
          error: got.error ? errorText(got.error) : null,
          checked: true,
        };
      } catch (err) {
        launch = { loaded: false, runtimeState: null, pid: null, error: errorText(err), checked: true };
      }
    } else if (platformSupported && plistExists) {
      const got = await defaultLaunchctlInspect({ uid, label });
      launch = { ...got, checked: true };
    }
  }
  const detected = Boolean(stateDirExists || envFile.exists || binary.exists || plistExists || taskFileExists);
  let recipeState = "absent";
  if (detected) {
    if (envFile.exists && !envFile.safe) recipeState = "warning";
    else if (!binary.exists) recipeState = "partial";
    else recipeState = "present";
  }
  const metaPort = Number(deployMeta?.port);
  const metaRedisPort = Number(deployMeta?.redis?.port);
  const metaDbPort = Number(deployMeta?.database?.port);
  const port = Number(env?.CIYUAN_LOCAL_PORT) > 0 ? Number(env.CIYUAN_LOCAL_PORT) : metaPort > 0 ? metaPort : 32080;
  const redisPort =
    Number(env?.CIYUAN_LOCAL_REDIS_PORT) > 0 ? Number(env.CIYUAN_LOCAL_REDIS_PORT) : metaRedisPort > 0 ? metaRedisPort : 6390;
  const dbPort = Number(env?.CIYUAN_LOCAL_DB_PORT) > 0 ? Number(env.CIYUAN_LOCAL_DB_PORT) : metaDbPort > 0 ? metaDbPort : 5432;
  const listeners = {
    http: { host: "127.0.0.1", port, listening: null },
    redis: { host: "127.0.0.1", port: redisPort, listening: null },
  };
  if (detected) {
    const probe = typeof portProbeFn === "function" ? portProbeFn : probeTcpPort;
    try {
      const got = await probe("127.0.0.1", port);
      listeners.http.listening = got === true ? true : got === false ? false : null;
    } catch {
      listeners.http.listening = null;
    }
    try {
      const got = await probe("127.0.0.1", redisPort);
      listeners.redis.listening = got === true ? true : got === false ? false : null;
    } catch {
      listeners.redis.listening = null;
    }
  }
  return {
    checkedAt,
    detected,
    state: recipeState,
    stateDir: dir,
    stateDirExists,
    stateDirMode: stateStat?.isDirectory() ? (isWindows ? "ACL" : fileMode(stateStat)) : null,
    platform: isWindows ? "win32" : platform,
    envFile,
    binary,
    service: {
      kind: isWindows ? "schtasks" : "launchd",
      label,
      plistPath: isWindows ? null : plistPath || null,
      plistExists: isWindows ? false : plistExists,
      taskName: isWindows ? label : null,
      taskFile: isWindows ? taskFile : null,
      taskFileExists: isWindows ? taskFileExists : false,
      loaded: launch.loaded,
      runtimeState: launch.runtimeState,
      pid: launch.pid,
      checked: launch.checked,
      supported: platformSupported,
      error: launch.error,
    },
    listeners,
    baseUrl: `http://127.0.0.1:${port}`,
    redis: { host: "127.0.0.1", port: redisPort },
    database: {
      host: String(env?.CIYUAN_LOCAL_DB_HOST || "127.0.0.1"),
      port: dbPort,
      user: String(env?.CIYUAN_LOCAL_DB_USER || "ciyuan"),
      name: String(env?.CIYUAN_LOCAL_DB_NAME || "ciyuan_local"),
    },
    readonly: true,
    secretsRead: false,
  };
}

export function summarizeLocalRecipe(recipe) {
  if (!recipe) return "未采集";
  if (!recipe.detected) return "未检测到本地 recipe";
  const bits = [recipe.state];
  if (recipe.envFile?.exists) bits.push(`.env ${recipe.envFile.mode}${recipe.envFile.safe ? "" : "（需 600）"}`);
  else bits.push(".env 缺失");
  const svc = recipe.service || {};
  if (svc.kind === "schtasks") {
    if (svc.loaded) bits.push(`Windows 登录任务 ${svc.runtimeState || "registered"}${svc.pid ? ` pid ${svc.pid}` : ""}`);
    else if (svc.taskFileExists) bits.push("Windows 登录任务未注册");
    else bits.push("未注册 Windows 登录任务");
  } else if (svc.loaded) bits.push(`launchd ${svc.runtimeState || "loaded"}${svc.pid ? ` pid ${svc.pid}` : ""}`);
  else if (svc.plistExists) bits.push("launchd 未加载");
  else bits.push("未安装 launchd");
  bits.push(recipe.binary?.exists ? "二进制就绪" : "二进制缺失");
  return bits.join(" · ");
}

function localRecipeSources(recipe) {
  if (!recipe) return [];
  if (!recipe.detected) {
    return [{
      id: "local_recipe",
      label: "本地部署 · facet-local recipe",
      state: "skipped",
      detail: `未检测到 ${recipe.stateDir}（远程或容器部署无需本地 recipe）`,
    }];
  }
  return [{
    id: "local_recipe",
    label: "本地部署 · facet-local recipe",
    state: recipe.state === "present" ? "ok" : "unavailable",
    detail: `${recipe.stateDir} · ${summarizeLocalRecipe(recipe)}`,
  }];
}

function localRecipeGaps(recipe) {
  if (!recipe || !recipe.detected) return [];
  const gaps = [];
  if (recipe.envFile?.exists && !recipe.envFile.safe) {
    gaps.push({
      code: "ciyuan_local_env_permissive",
      message: `本地 recipe 的 .env 权限为 ${recipe.envFile.mode}（${recipe.envFile.path}），应限制为 600。`,
    });
  }
  const isWindows = recipe.service?.kind === "schtasks" || /\.exe$/i.test(recipe.binary?.path || "");
  if (!recipe.binary?.exists) {
    gaps.push({
      code: "ciyuan_local_binary_missing",
      message: isWindows
        ? `本地 recipe 状态目录存在但缺少二进制 ${recipe.binary?.path || "bin/sub2api.exe"}；运行 node scripts\\ciyuan-local-deploy.mjs 重新检查/部署可修复。`
        : `本地 recipe 状态目录存在但缺少二进制 ${recipe.binary?.path || "bin/sub2api"}；运行 deploy/facet-local.sh up --build 可修复。`,
    });
  }
  const svc = recipe.service || {};
  const serviceInstalled = Boolean(svc.plistExists || svc.taskFileExists);
  if (serviceInstalled && svc.checked && !svc.loaded && !svc.error) {
    gaps.push({
      code: "ciyuan_local_service_not_loaded",
      message: svc.kind === "schtasks"
        ? `本地 recipe 已写入 Windows 登录任务脚本 ${svc.taskFile || svc.label} 但计划任务未注册；重新运行 node scripts\\ciyuan-local-deploy.mjs 注册登录自启，或检查 schtasks /Query /TN ${svc.label}。`
        : `本地 recipe 已安装 launchd 服务 ${svc.label} 但当前未加载；运行 deploy/facet-local.sh install-service 或检查 launchctl。`,
    });
  }
  return gaps;
}

/**
 * MCP 第 5 个只读工具使用：探活 + 本地 recipe 元信息（不读取任何密钥）。
 */
export async function readCiyuanRuntimeStatus({
  env = process.env,
  baseUrl = "",
  fetchImpl = null,
  localRecipe = null,
  localRecipeFn = null,
  now = () => new Date(),
  healthTimeoutMs = 5000,
} = {}) {
  const base = trimBase(baseUrl || env.FACET_CIYUAN_URL || env.SUB2API_BASE_URL);
  const checkedAt = now().toISOString();
  let health = { ok: false, status: 0, error: "base URL not configured" };
  if (base) health = await probeHealth(base, { fetchImpl, timeoutMs: healthTimeoutMs });
  let recipe = localRecipe;
  if (!recipe && typeof localRecipeFn === "function") {
    try {
      recipe = await localRecipeFn({ env, now });
    } catch (err) {
      recipe = { checkedAt, detected: false, state: "unavailable", error: errorText(err), readonly: true };
    }
  }
  return {
    checkedAt,
    baseUrl: base || null,
    health,
    localRecipe: recipe,
    readonly: true,
  };
}

/**
 * Read a read-only Ciyuan snapshot. Injectable for tests and for callers that
 * already hold a gateway-admin port.
 */
export async function readCiyuanSnapshot({
  baseUrl = "",
  env = process.env,
  fetchImpl = null,
  admin = null,
  now = () => new Date(),
} = {}) {
  const base = trimBase(baseUrl || env.FACET_CIYUAN_URL);
  if (!base) {
    return {
      reachable: false,
      adminConfigured: false,
      checkedAt: now().toISOString(),
      health: { ok: false, status: 0, error: "FACET_CIYUAN_URL not configured" },
      stats: null,
      ops: null,
      groups: [],
      accounts: { items: [], total: 0 },
      errors: {},
    };
  }

  const health = await probeHealth(base, { fetchImpl });
  const out = {
    reachable: health.ok,
    adminConfigured: false,
    checkedAt: now().toISOString(),
    health,
    stats: null,
    ops: null,
    groups: [],
    accounts: { items: [], total: 0 },
    errors: {},
  };
  if (!health.ok) return out;

  let gw = admin;
  try {
    if (!gw) gw = createGatewayAdmin({ baseUrl: base }, { env });
  } catch (err) {
    out.errors.admin = errorText(err);
    return out;
  }
  if (typeof gw.degraded === "function" && gw.degraded()) {
    out.errors.admin = "admin credential not configured";
    return out;
  }
  out.adminConfigured = true;

  // 词元本地/单机部署的读写面在后台定时任务唤醒时偶有秒级抖动；给只读探针
  // 留足 5s/8s 预算，避免把短暂排队误报成不可达/缺口。
  const timeoutSignal = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(8000) : undefined;
  const [stats, ops, groups, accounts] = await Promise.allSettled([
    typeof gw.readDashboardStats === "function" ? gw.readDashboardStats({ signal: timeoutSignal }) : Promise.reject(new Error("readDashboardStats unavailable")),
    typeof gw.readOpsOverview === "function" ? gw.readOpsOverview({ signal: timeoutSignal }) : Promise.reject(new Error("readOpsOverview unavailable")),
    typeof gw.listGroupsOverview === "function" ? gw.listGroupsOverview({ signal: timeoutSignal }) : Promise.reject(new Error("listGroupsOverview unavailable")),
    typeof gw.listAccounts === "function" ? gw.listAccounts({ page: 1, pageSize: 100, lite: true, signal: timeoutSignal }) : Promise.reject(new Error("listAccounts unavailable")),
  ]);

  if (stats.status === "fulfilled") out.stats = stats.value;
  else out.errors.stats = errorText(stats.reason);
  if (ops.status === "fulfilled") out.ops = ops.value;
  else out.errors.ops = errorText(ops.reason);
  if (groups.status === "fulfilled") out.groups = Array.isArray(groups.value) ? groups.value : [];
  else out.errors.groups = errorText(groups.reason);
  if (accounts.status === "fulfilled") {
    out.accounts = {
      items: Array.isArray(accounts.value?.items) ? accounts.value.items.slice(0, 100) : [],
      total: Number(accounts.value?.total ?? 0),
    };
  } else {
    out.errors.accounts = errorText(accounts.reason);
  }
  return out;
}

function mcpBindingOf(bindings) {
  const servers = bindings.map((b) => String(b?.server ?? "")).filter(Boolean);
  const tools = bindings.flatMap((b) =>
    Array.isArray(b?.allowTools) ? b.allowTools.map((name) => ({ name: String(name), server: String(b.server ?? "") })) : [],
  );
  return { bound: servers.length > 0, servers, tools };
}

function baseAgent({ bindings, channels = null, recipe = null }) {
  const servers = bindings.map((b) => String(b?.server ?? "")).filter(Boolean);
  const channelText = summarizeMcpChannels(channels);
  return {
    headline: "词元是独立服务：Agent 通过词元自己的管理 MCP/只读 API 管理词元；FACET 只读观测健康、账号池与用量，不把写动作伪装成本地能力。",
    tools: bindings.flatMap((b) => (Array.isArray(b.allowTools) ? b.allowTools.map((name) => ({ name, server: b.server })) : [])),
    scopes: [
      { label: "访问边界", value: "只读观测面；写操作回词元工作台" },
      { label: "词元服务", value: "独立进程（sub2api 家族），不并入 FACET" },
      {
        label: "MCP 管理面",
        value: bindings.length
          ? `已声明只读绑定：${servers.join(", ")}（${channelText}）`
          : `未声明只读绑定（${channelText}）`,
      },
      {
        label: "本地部署",
        value: recipe ? (recipe.detected ? summarizeLocalRecipe(recipe) : "未检测到本地 facet-local recipe（远程或容器部署无需本地 recipe）") : "未采集本地 recipe",
      },
    ],
    rows: bindings,
    notes: [
      "词元计量与账单真源仍在词元（sub2api）内；FACET 不复制第二套用量/扣费数据。",
      "本层只读：不在 FACET 页面调整余额、账号、Key 或语音凭证。",
      `MCP 双通道：operator stdio（mcp.json）与 fd-mcp-gateway 的挂载/注册状态只读检测，当前 ${channelText}。`,
      ...(recipe?.detected ? [`本地部署 recipe 只读自检：${summarizeLocalRecipe(recipe)}（仅元信息，不读取 .env 内容）。`] : []),
    ],
  };
}

// ── 统一只读自检（v0.7+）：把来源/缺口收敛成可执行 check 列表 ───────────────

function normalizeEndpoint(value) {
  const raw = trimBase(value);
  if (!raw) return "";
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    const canonicalHost = host === "localhost" || host === "::1" || host === "[::1]" ? "127.0.0.1" : host;
    const port = u.port ? `:${u.port}` : "";
    const path = u.pathname.replace(/\/+$/, "");
    return `${u.protocol.toLowerCase()}//${canonicalHost}${port}${path}`;
  } catch {
    return raw.toLowerCase();
  }
}

function sameEndpoint(a, b) {
  const na = normalizeEndpoint(a);
  const nb = normalizeEndpoint(b);
  return Boolean(na && nb && na === nb);
}

export function buildCiyuanDoctor(layer = {}) {
  const d = layer?.details || {};
  const gaps = Array.isArray(layer?.gaps) ? layer.gaps : [];
  const checks = [];
  const add = (id, label, status, detail, fix = null) => checks.push({ id, label, status, detail, fix });
  const unconfigured = layer?.status === "unconfigured";
  const healthOk = d.health?.ok === true;

  if (unconfigured) {
    add("health", "词元健康探针", "skip", "未配置 FACET_CIYUAN_URL", "设置 FACET_CIYUAN_URL 后重跑自检");
  } else if (healthOk) {
    add("health", "词元健康探针", "pass", `HTTP ${d.health?.status ?? 200}`);
  } else {
    add(
      "health",
      "词元健康探针",
      "fail",
      d.health?.error || "健康探针失败",
      "检查 FACET_CIYUAN_URL 与词元进程/端口，确认 /health 可达",
    );
  }

  if (unconfigured) {
    add("admin_read", "词元管理只读面", "skip", "未配置词元地址", "配置 FACET_CIYUAN_URL 后重跑自检");
  } else if (d.stats) {
    add("admin_read", "词元管理只读面", "pass", "dashboard / ops / groups / accounts 只读投影可用");
  } else {
    const gap = gaps.find((g) => g.code === "ciyuan_admin_not_configured" || g.code === "ciyuan_admin_read_failed");
    add(
      "admin_read",
      "词元管理只读面",
      "fail",
      gap?.message || "管理只读面不可用",
      "确认 FACET broker 环境有 SUB2API_ADMIN_KEY 且只读凭据有效",
    );
  }

  const recipe = d.localRecipe;
  const endpoints = d.endpoints || {};
  if (unconfigured) {
    add("endpoint_consistency", "端点一致性", "skip", "未配置 FACET_CIYUAN_URL", "配置 FACET_CIYUAN_URL 后重跑自检");
  } else {
    const facetBase = d.baseUrl || endpoints.facetBaseUrl || "";
    const mcpBase = endpoints.mcpBaseUrl || "";
    const recipeBase = recipe?.detected && recipe?.baseUrl ? recipe.baseUrl : "";
    const mismatches = [];
    if (recipeBase && recipe?.state === "present" && !sameEndpoint(recipeBase, facetBase)) {
      mismatches.push(`本地 recipe=${recipeBase}`);
    }
    if (mcpBase && !sameEndpoint(mcpBase, facetBase)) {
      mismatches.push(`MCP SUB2API_BASE_URL=${mcpBase}`);
    }
    if (mismatches.length) {
      add(
        "endpoint_consistency",
        "端点一致性",
        "warn",
        `FACET_CIYUAN_URL=${facetBase}；${mismatches.join("；")}`,
        "让 FACET_CIYUAN_URL 与 SUB2API_BASE_URL / 本地 recipe baseUrl 指向同一词元实例，或确认跨实例配置后重跑自检",
      );
    } else {
      const parts = [`FACET_CIYUAN_URL=${facetBase}`];
      if (mcpBase) parts.push(`MCP=${mcpBase}`);
      if (recipeBase) parts.push(`recipe=${recipeBase}`);
      add("endpoint_consistency", "端点一致性", "pass", parts.join(" · "));
    }
  }

  const binding = d.mcpBinding || { bound: false, servers: [], tools: [] };
  if (binding.bound) {
    add(
      "mcp_binding",
      "MCP 只读绑定",
      "pass",
      `${(binding.servers || []).join("、") || "ciyuan-admin"} · ${(binding.tools || []).length} 个只读工具`,
    );
  } else {
    add("mcp_binding", "MCP 只读绑定", "warn", "尚未声明 ciyuan-admin 只读绑定", "安装或启用内置 packs/ciyuan，刷新后重试");
  }

  const channels = d.mcpChannels;
  const channelsLive = Boolean(
    channels &&
      (channels.operator?.state === "mounted" ||
        (channels.gateway?.state === "registered" && channels.gateway?.enabled !== false)),
  );
  if (!binding.bound) {
    add("mcp_channel", "MCP 双通道", "skip", "未声明绑定，无需检查通道");
  } else if (channelsLive) {
    add("mcp_channel", "MCP 双通道", "pass", summarizeMcpChannels(channels));
  } else {
    add(
      "mcp_channel",
      "MCP 双通道",
      "fail",
      channels ? summarizeMcpChannels(channels) : "通道状态未采集",
      "把 deploy/facet-local.sh mcp-json 加入 operator mcp.json，或运行 node scripts/ciyuan-gateway-register.mjs",
    );
  }

  if (!recipe) {
    add("local_recipe", "本地部署 recipe", "skip", "未采集 localRecipe", "升级 FACET 到包含 v0.6+ 的运行版本");
  } else if (!recipe.detected) {
    add(
      "local_recipe",
      "本地部署 recipe",
      "skip",
      `未检测到本地 recipe（${recipe.stateDir || "~/.facet/ciyuan-local"}）；远程或容器部署正常`,
    );
  } else if (recipe.state === "present") {
    add("local_recipe", "本地部署 recipe", "pass", summarizeLocalRecipe(recipe));
  } else {
    const isWindowsRecipe = recipe.service?.kind === "schtasks" || /\.exe$/i.test(recipe.binary?.path || "");
    const fixes = [];
    if (recipe.envFile?.exists && !recipe.envFile.safe) fixes.push(`chmod 600 ${recipe.envFile.path}`);
    if (!recipe.binary?.exists) fixes.push(isWindowsRecipe ? "node scripts\\ciyuan-local-deploy.mjs" : "bash deploy/facet-local.sh up --build");
    const svc = recipe.service || {};
    if ((svc.plistExists || svc.taskFileExists) && svc.checked && !svc.loaded) {
      fixes.push(isWindowsRecipe ? "node scripts\\ciyuan-local-deploy.mjs" : "bash deploy/facet-local.sh install-service");
    }
    add("local_recipe", "本地部署 recipe", "fail", summarizeLocalRecipe(recipe), fixes.join("；") || "按 gaps[].message 修复");
  }

  const listeners = recipe?.listeners;
  if (!recipe) {
    add("local_ports", "本地端口探针", "skip", "未采集 localRecipe", "升级 FACET 到包含 v0.6+ 的运行版本");
  } else if (!recipe.detected) {
    add("local_ports", "本地端口探针", "skip", "未检测到本地 recipe，跳过 TCP 端口探测");
  } else if (!listeners || listeners.http?.listening == null) {
    add("local_ports", "本地端口探针", "skip", "未完成 TCP 端口探测（探测结果不可用）");
  } else {
    const http = listeners.http || {};
    const redis = listeners.redis || {};
    const httpText = `HTTP :${http.port ?? "—"} ${http.listening === true ? "监听" : "未监听"}`;
    const redisText = `Redis :${redis.port ?? "—"} ${redis.listening === true ? "监听" : redis.listening === false ? "未监听" : "未知"}`;
    const detail = `${httpText} · ${redisText}`;
    const loaded = recipe.service?.loaded === true;
    const svc = recipe.service || {};
    const isWindowsSvc = svc.kind === "schtasks";
    const svcName = isWindowsSvc ? "Windows 登录任务" : "launchd";
    const deployHint = isWindowsSvc ? "node scripts\\ciyuan-local-deploy.mjs" : "bash deploy/facet-local.sh install-service 或 up";
    if (http.listening !== true && loaded) {
      add(
        "local_ports",
        "本地端口探针",
        "fail",
        detail,
        isWindowsSvc
          ? "Windows 登录任务已注册但本地 HTTP 端口未监听：检查 ~/.facet/ciyuan-local/logs/service.log 与 run-ciyuan.cmd，勿重复启动"
          : "launchd 运行中但本地 HTTP 端口未监听：运行 bash deploy/facet-local.sh status / logs 排查，勿重复启动",
      );
    } else if (http.listening !== true && !loaded) {
      add(
        "local_ports",
        "本地端口探针",
        "fail",
        detail,
        recipe.state === "present"
          ? `本地 recipe 已就绪但端口未监听：运行 ${deployHint}`
          : "本地 recipe 未就绪：先按 local_recipe 修复，再确认端口监听",
      );
    } else if (http.listening === true && !loaded) {
      add(
        "local_ports",
        "本地端口探针",
        "warn",
        `${detail} · ${svcName}未加载`,
        isWindowsSvc
          ? "端口已有进程监听但 Windows 登录任务未注册：重新运行 node scripts\\ciyuan-local-deploy.mjs 注册登录自启，或核对手工启动实例，避免重复启动"
          : "端口已有进程监听但 launchd 未加载：可能是手工启动或其他进程占用；核对是否为预期实例，避免重复启动",
      );
    } else if (http.listening === true && redis.listening !== true) {
      add(
        "local_ports",
        "本地端口探针",
        "warn",
        detail,
        isWindowsSvc
          ? "HTTP 在监听但本地 Redis 端口未监听：重新运行 node scripts\\ciyuan-local-deploy.mjs --serve 或检查 Redis 6390"
          : "HTTP 在监听但本地 Redis 端口未监听：运行 bash deploy/facet-local.sh up 检查 Redis 状态",
      );
    } else {
      add(
        "local_ports",
        "本地端口探针",
        "pass",
        `${detail}${svc.pid ? ` · ${svcName} pid ${svc.pid}` : ""}`,
      );
    }
  }

  if (!gaps.length) {
    add("gaps", "缺口与提示", "pass", "0 项");
  } else {
    add(
      "gaps",
      "缺口与提示",
      "fail",
      `${gaps.length} 项：${gaps.map((g) => g.code).join(", ")}`,
      gaps[0]?.message || "按 gaps[].message 处理",
    );
  }

  const count = (status) => checks.filter((c) => c.status === status).length;
  const summary = { total: checks.length, pass: count("pass"), warn: count("warn"), fail: count("fail"), skip: count("skip") };
  const status = summary.fail > 0 ? "fail" : summary.warn > 0 ? "warn" : "ok";
  const actions = checks
    .filter((c) => (c.status === "warn" || c.status === "fail") && c.fix)
    .map((c) => ({ id: c.id, label: c.label, fix: c.fix }));
  return { status, checkedAt: d.checkedAt ?? null, summary, actions, checks };
}

const DOCTOR_MARK = { pass: "✓", warn: "!", fail: "✗", skip: "-" };

function mdCell(value) {
  return String(value ?? "—").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim() || "—";
}

export function buildCiyuanDoctorMarkdown(layer = {}) {
  const doc = layer?.details?.doctor;
  if (!doc || !Array.isArray(doc.checks)) return "# 萬星词元 · 统一只读自检\n\n快照未携带 details.doctor。\n";
  const s = doc.summary || {};
  const lines = [
    "# 萬星词元 · 统一只读自检",
    "",
    `- 整体：**${doc.status}**（${s.pass ?? 0} pass · ${s.warn ?? 0} warn · ${s.fail ?? 0} fail · ${s.skip ?? 0} skip）`,
    `- 词元层：${layer.status || "unknown"}`,
    `- 检查时间：${doc.checkedAt || "—"}`,
  ];
  const ep = layer?.details?.endpoints;
  if (ep) {
    lines.push(
      `- 端点：FACET_CIYUAN_URL=${ep.facetBaseUrl || "—"} · MCP SUB2API_BASE_URL=${ep.mcpBaseUrl || "—"} · local recipe=${ep.localRecipeBaseUrl || "—"}`,
    );
  }
  lines.push("", "| 检查项 | 状态 | 详情 | 修复 |", "| --- | --- | --- | --- |");
  for (const c of doc.checks) {
    lines.push(`| ${mdCell(c.label || c.id)} | ${DOCTOR_MARK[c.status] || c.status} ${mdCell(c.status)} | ${mdCell(c.detail)} | ${mdCell(c.fix || "—")} |`);
  }
  const actions = Array.isArray(doc.actions) ? doc.actions : [];
  if (actions.length) {
    lines.push("", "## 修复计划", "");
    for (let i = 0; i < actions.length; i += 1) {
      const a = actions[i];
      lines.push(`${i + 1}. **${a.label || a.id}**：${a.fix}`);
    }
  }
  const gaps = Array.isArray(layer?.gaps) ? layer.gaps : [];
  if (gaps.length) {
    lines.push("", "## 缺口", "");
    for (const g of gaps) lines.push(`- \`${g.code || "gap"}\` — ${g.message || ""}`);
  }
  return `${lines.join("\n")}\n`;
}

export async function buildCiyuanLayer({
  packs = [],
  baseUrl = "",
  workbenchUrl = "",
  snapshotFn = null,
  env = process.env,
  mcpChannels = null,
  mcpChannelsFn = null,
  localRecipe = null,
  localRecipeFn = null,
  now = () => new Date(),
} = {}) {
  const base = trimBase(baseUrl);
  const wb = trimBase(workbenchUrl) || base;
  const bindings = [];
  for (const p of Array.isArray(packs) ? packs : []) {
    for (const b of p?.mcpBindings ?? []) {
      if (/^(ciyuan|sub2api)/i.test(String(b?.server ?? ""))) bindings.push(b);
    }
  }
  let channels = mcpChannels;
  if (!channels) {
    try {
      channels = mcpChannelsFn ? await mcpChannelsFn({ env, now }) : await readCiyuanMcpChannels({ env, now });
    } catch (err) {
      channels = {
        checkedAt: now().toISOString(),
        anyLive: false,
        error: errorText(err),
        operator: { id: "operator", label: "operator stdio", state: "unavailable", mounted: false, configured: false, detail: errorText(err) },
        gateway: { id: "gateway", label: "fd-mcp-gateway", state: "unavailable", registered: false, enabled: false, detail: errorText(err) },
      };
    }
  }
  const channelsLive = Boolean(
    channels &&
      (channels.operator?.state === "mounted" ||
        (channels.gateway?.state === "registered" && channels.gateway?.enabled !== false)),
  );
  let recipe = localRecipe;
  if (!recipe && typeof localRecipeFn === "function") {
    try {
      recipe = await localRecipeFn({ env, now });
    } catch (err) {
      recipe = {
        checkedAt: now().toISOString(),
        detected: false,
        state: "unavailable",
        error: errorText(err),
        readonly: true,
      };
    }
  }
  const links = [];
  if (wb) links.push({ label: "打开词元工作台", href: wb, kind: "external" });
  const commonAgent = baseAgent({ bindings, channels, recipe });
  const channelSources = mcpChannelSources(channels);
  const recipeSources = localRecipeSources(recipe);
  const recipeGaps = localRecipeGaps(recipe);
  const notes = [
    "词元仍是独立服务：FACET 只按契约只读纳管，不把进程或数据并入 FACET。",
    "只读观测面：账号、余额、Key、语音凭证等写动作请前往词元工作台。",
    `MCP 双通道：${summarizeMcpChannels(channels)}。`,
  ];
  if (recipe?.detected) notes.push(`本地部署 recipe：${summarizeLocalRecipe(recipe)}（仅元信息，不读取 .env 内容）。`);

  if (!base) {
    const layer = {
      id: "ciyuan",
      order: 6,
      name: "词元",
      englishName: "Ciyuan",
      role: "萬星生态的 AI 能力网关（模型、搜索、语音）：FACET 按契约只读纳管健康、账号池与用量，不夺其产权。",
      status: "unconfigured",
      summary: [
        { key: "health", label: "健康", value: null, hint: "未配置 FACET_CIYUAN_URL" },
        { key: "accounts", label: "账号池", value: null },
        { key: "todayRequests", label: "今日请求", value: null },
        { key: "todayCost", label: "今日实扣", value: null },
      ],
      agent: commonAgent,
      human: { links, notes },
      sources: [
        { id: "health", label: "词元 /health", state: "unconfigured" },
        { id: "admin_dashboard", label: "词元管理只读面", state: "skipped" },
        ...channelSources,
        ...recipeSources,
      ],
      gaps: [
        { code: "ciyuan_not_configured", message: "未配置 FACET_CIYUAN_URL；不展示伪造的词元健康或用量数据。" },
        ...(bindings.length ? [] : [{ code: "ciyuan_mcp_binding_absent", message: "尚无已安装 pack 绑定词元只读 MCP 工具（ciyuan-admin）。" }]),
        ...(bindings.length && !channelsLive
          ? [{ code: "ciyuan_mcp_channel_absent", message: "ciyuan-admin 已声明只读绑定，但 operator stdio 与 fd-mcp-gateway 均未挂载/注册；会话里不会出现 ciyuan_* 工具。" }]
          : []),
        ...recipeGaps,
      ],
      details: {
        baseUrl: null,
        workbenchUrl: wb || null,
        endpoints: {
          facetBaseUrl: null,
          workbenchUrl: wb || null,
          mcpBaseUrl: trimBase(env?.SUB2API_BASE_URL) || null,
          localRecipeBaseUrl: recipe?.baseUrl || null,
        },
        health: null,
        stats: null,
        ops: null,
        groups: [],
        accounts: { items: [], total: 0 },
        mcpBinding: mcpBindingOf(bindings),
        mcpChannels: channels,
        localRecipe: recipe,
        checkedAt: null,
        readonly: true,
      },
    };
    layer.details.doctor = buildCiyuanDoctor(layer);
    return layer;
  }

  let snap = null;
  let snapError = null;
  try {
    snap = snapshotFn ? await snapshotFn({ baseUrl: base }) : await readCiyuanSnapshot({ baseUrl: base, env, now });
  } catch (err) {
    snapError = errorText(err);
  }
  if (!snap) {
    snap = {
      reachable: false,
      adminConfigured: false,
      checkedAt: now().toISOString(),
      health: { ok: false, status: 0, error: snapError || "snapshot failed" },
      stats: null,
      ops: null,
      groups: [],
      accounts: { items: [], total: 0 },
      errors: { snapshot: snapError || "snapshot failed" },
    };
  }

  const healthOk = snap.reachable === true;
  const stats = pickStats(snap.stats);
  const ops = pickOps(snap.ops);
  const hasStats = Boolean(stats);
  const errors = Object.entries(snap.errors ?? {}).filter(([, v]) => Boolean(v));
  const status = !healthOk ? "unavailable" : hasStats ? "ok" : "degraded";

  const summary = [
    { key: "health", label: "健康", value: healthOk ? "在线" : "不可达", hint: healthOk ? null : snap.health?.error ?? "健康探针失败" },
    {
      key: "accounts",
      label: "账号池",
      value: stats?.normal_accounts ?? null,
      hint: stats ? `共 ${stats.total_accounts ?? "—"} · 异常 ${stats.error_accounts ?? "—"}` : null,
    },
    { key: "users", label: "用户", value: stats?.total_users ?? null, hint: stats ? `今日活跃 ${stats.active_users ?? "—"}` : null },
    {
      key: "apiKeys",
      label: "API Keys",
      value: stats ? stats.active_api_keys : null,
      hint: stats ? `共 ${stats.total_api_keys ?? "—"} 个` : null,
    },
    { key: "todayRequests", label: "今日请求", value: stats?.today_requests ?? null, hint: stats ? `累计 ${stats.total_requests ?? "—"}` : null },
    { key: "todayCost", label: "今日实扣", value: money(stats?.today_actual_cost), hint: stats ? `累计 ${money(stats.total_actual_cost) ?? "—"}` : null },
    { key: "healthScore", label: "运维健康分", value: ops?.healthScore ?? null, hint: ops ? `SLA ${(ops.sla ?? 0) * 100}%` : null },
  ];

  const sources = [
    {
      id: "health",
      label: "词元 /health",
      state: healthOk ? "ok" : "unavailable",
      detail: healthOk ? `HTTP ${snap.health?.status ?? 200}` : snap.health?.error ?? "健康探针失败",
    },
    {
      id: "admin_dashboard",
      label: "词元管理只读面",
      state: hasStats ? "ok" : snap.adminConfigured ? "unavailable" : "skipped",
      detail: hasStats
        ? "dashboard / ops / groups / accounts 只读投影"
        : snap.errors?.admin ?? snap.errors?.stats ?? "管理读面不可用",
    },
    ...channelSources,
    ...recipeSources,
  ];

  const gaps = [];
  if (!healthOk) {
    gaps.push({ code: "ciyuan_unreachable", message: `词元健康探针失败：${snap.health?.error ?? "unreachable"}` });
  } else if (!snap.adminConfigured) {
    gaps.push({ code: "ciyuan_admin_not_configured", message: "词元在线，但 FACET 没有可用的词元管理读取凭据（credential boundary 未配置）；只展示健康状态。" });
  } else if (!hasStats) {
    gaps.push({ code: "ciyuan_admin_read_failed", message: `词元管理读面失败：${snap.errors?.stats ?? "dashboard stats unavailable"}` });
  }
  for (const [scope, msg] of errors) {
    if (scope === "admin" || scope === "stats" || scope === "snapshot") continue;
    gaps.push({ code: `ciyuan_${scope}_unavailable`, message: `词元 ${scope} 读面不可用：${msg}` });
  }
  if (!bindings.length) {
    gaps.push({ code: "ciyuan_mcp_binding_absent", message: "尚无已安装 pack 绑定词元只读 MCP 工具（ciyuan-admin）。" });
  }
  if (bindings.length && !channelsLive) {
    gaps.push({ code: "ciyuan_mcp_channel_absent", message: "ciyuan-admin 已声明只读绑定，但 operator stdio 与 fd-mcp-gateway 均未挂载/注册；会话里不会出现 ciyuan_* 工具。" });
  }
  for (const gap of recipeGaps) gaps.push(gap);

  const layer = {
    id: "ciyuan",
    order: 6,
    name: "词元",
    englishName: "Ciyuan",
    role: "萬星生态的 AI 能力网关（模型、搜索、语音）：FACET 按契约只读纳管健康、账号池与用量，不夺其产权。",
    status,
    summary,
    agent: commonAgent,
    human: { links, notes },
    sources,
    gaps,
    details: {
      baseUrl: base,
      workbenchUrl: wb || null,
      endpoints: {
        facetBaseUrl: base,
        workbenchUrl: wb || null,
        mcpBaseUrl: trimBase(env?.SUB2API_BASE_URL) || null,
        localRecipeBaseUrl: recipe?.baseUrl || null,
      },
      health: { ok: healthOk, status: snap.health?.status ?? 0, error: snap.health?.error ?? null },
      stats,
      ops,
      groups: Array.isArray(snap.groups) ? snap.groups : [],
      accounts: {
        total: Number(snap.accounts?.total ?? 0),
        items: Array.isArray(snap.accounts?.items) ? snap.accounts.items.slice(0, 20) : [],
      },
      mcpBinding: mcpBindingOf(bindings),
      mcpChannels: channels,
      localRecipe: recipe,
      checkedAt: snap.checkedAt ?? null,
      readonly: true,
    },
  };
  layer.details.doctor = buildCiyuanDoctor(layer);
  return layer;
}
