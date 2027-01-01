// ── Facet 默认平台连接（永忆 fd-memory + 知库 library）的同意状态与本机凭据解析 ──
//
// 用户 2026-12-27 定调：
//   「使用 facet 的时候，就应该默认连接永忆和知库；如果用户同意就这样；或者
//    用户可以主动取消连接；但应该是一个通知用户后主动处理的，类似 init 的
//    能力——因为有的用户倾向于在特定 harness 里使用 facet，而不是在 Facet 页面。」
//
// 以前 `acp-obligations` 只在调用方 env 带岗位令牌（`YONGYI_TOKEN_*`）时才挂
// 两条义务行；本机 `facet chat --harness claude/doubao` 没注入令牌 → 匿名会话
// 静默跳过，用户看不到也连不上。本模块补三件事：
//
//   1. 首次使用通知 + 默认启用（可取消）：状态落 `~/.facet/platform-connections.json`
//      （0600，可用 FACET_PLATFORM_CONNECTIONS_PATH 覆盖）。首次读到 undecided
//      时调用方打印一次通知，然后 `acknowledge` 记 accepted；用户主动运行
//      `facet connect --platform off` 记 declined，之后会话不再挂载；
//      `FACET_MCP_OBLIGATIONS=0` 仍是最高优先级的总闸。
//   2. 本机凭据解析：env 没有岗位令牌时，从 `~/.yongyi/credentials.json`
//      （`yongyi connect <harness>` 写出的 0600 凭据）取第一个可用绑定；
//      harness 别名（claude/acp → claude-code，doubao/codex → 同 harness 或
//      claude-code）与 Tide 共享令牌 env 的语义一致。
//   3. 组合输出：`resolvePlatformObligations` 把同意状态 + 凭据喂给
//      `platformMcpObligationRows`，`packMcpPlan`/`facet chat`/`facet work`
//      共用同一份 plan，不再各自拼第二套端点。
//
// 纪律：令牌只在内存中传给 ACP 行（`session/new.mcpServers.headers`），
// 不写状态文件，不打印到日志/摘要；状态文件只存 decision/时间/来源。

import { chmodSync, mkdirSync, readFileSync as fsReadFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import {
  DEFAULT_MEMORY_MCP_URL,
  memoryTokenForEnv,
  normalizeMemoryUrl,
  platformMcpObligationRows,
} from "./acp-obligations.mjs";

export const PLATFORM_CONNECTIONS_PATH_ENV = "FACET_PLATFORM_CONNECTIONS_PATH";
export const YONGYI_CREDENTIALS_PATH_ENV = "FACET_YONGYI_CREDENTIALS_PATH";
export const PLATFORM_DECISIONS = Object.freeze(["undecided", "accepted", "declined"]);

// 永忆 `yongyi connect` 的 recipe 形绑定（dify/coze/mcp）不是可调用的 HTTP
// MCP 会话身份；回落候选只认真正可挂 harness 的绑定，避免把测试用
// `coze http://127.0.0.1:1` 之类条目当成 claude/doubao 的默认身份。
const FALLBACK_BINDINGS = Object.freeze([
  "claude-code",
  "zcode",
  "workbuddy",
  "opencode",
  "gemini-cli",
  "qwen",
]);

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function resolveHome({ env = process.env, home } = {}) {
  if (home) return home;
  return trimmed(env?.HOME) || trimmed(env?.USERPROFILE) || homedir();
}

/**
 * 状态文件路径：显式 `FACET_PLATFORM_CONNECTIONS_PATH` → `FACET_HOME` 重定向
 * （与 credentials.json / installed.json 同一套用户级路径）→ `~/.facet/...`。
 */
export function platformConnectionsPath({ env = process.env, home } = {}) {
  const explicit = trimmed(env?.[PLATFORM_CONNECTIONS_PATH_ENV]);
  if (explicit) return path.resolve(explicit);
  const base = trimmed(env?.FACET_HOME) || resolveHome({ env, home });
  return path.join(base, ".facet", "platform-connections.json");
}

/** `~/.yongyi/credentials.json`（`yongyi connect` 的 0600 凭据文件）。 */
export function yongyiCredentialsPath({ env = process.env, home } = {}) {
  const explicit = trimmed(env?.[YONGYI_CREDENTIALS_PATH_ENV]);
  if (explicit) return path.resolve(explicit);
  return path.join(resolveHome({ env, home }), ".yongyi", "credentials.json");
}

/**
 * 读同意状态（只读、不落盘）。缺文件/坏 JSON 都按 undecided 处理并把原因
 * 放进 `error`，绝不因为状态坏掉就阻断会话。
 */
export function loadPlatformConnections({ env = process.env, home, readFileSync = fsReadFileSync } = {}) {
  const file = platformConnectionsPath({ env, home });
  let stored = null;
  let error = null;
  try {
    const raw = readFileSync(file, "utf8");
    const doc = JSON.parse(String(raw ?? ""));
    if (doc && typeof doc === "object" && !Array.isArray(doc)) stored = doc;
    else error = "state-not-object";
  } catch (err) {
    if (err?.code !== "ENOENT") error = `state-unreadable:${String(err?.code ?? "unknown")}`;
  }
  const decision = PLATFORM_DECISIONS.includes(stored?.decision) && stored.decision !== "undecided"
    ? stored.decision
    : "undecided";
  const state = {
    version: 1,
    decision,
    decidedAt: trimmed(stored?.decidedAt) || null,
    updatedAt: trimmed(stored?.updatedAt) || null,
    source: trimmed(stored?.source) || null,
  };
  const envDisabled = trimmed(env?.FACET_MCP_OBLIGATIONS) === "0";
  const enabled = !envDisabled && decision !== "declined";
  const reason = envDisabled
    ? "disabled-by-env"
    : decision === "declined"
      ? "declined"
      : decision === "accepted"
        ? "accepted"
        : "undecided";
  return {
    state,
    path: file,
    exists: Boolean(stored),
    error,
    envDisabled,
    enabled,
    reason,
    // 第一次真正要挂载/通知的状态：未决定且未被 env 总闸关掉。
    firstRun: decision === "undecided" && !envDisabled,
  };
}

/**
 * 写用户决定：accepted/declined。`facet connect --platform on|off` 与首次
 * 通知后的 acknowledge 都走这里；文件 0600，不存任何令牌。
 */
export function savePlatformConnections(
  decision,
  { env = process.env, home, source = "facet-connect", now = () => new Date(), mkdirSyncFn = mkdirSync, writeFileSyncFn = writeFileSync, chmodSyncFn = chmodSync, readFileSync } = {},
) {
  const next = String(decision ?? "").trim().toLowerCase();
  if (next !== "accepted" && next !== "declined") {
    throw new Error(`platform decision must be accepted|declined, got ${JSON.stringify(decision)}`);
  }
  const file = platformConnectionsPath({ env, home });
  const previous = loadPlatformConnections({ env, home, ...(readFileSync ? { readFileSync } : {}) });
  const stamp = now().toISOString();
  const state = {
    version: 1,
    decision: next,
    decidedAt: stamp,
    updatedAt: stamp,
    source: trimmed(source) || "facet-connect",
    previousDecision: previous.state.decision,
  };
  mkdirSyncFn(path.dirname(file), { recursive: true });
  writeFileSyncFn(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  try { chmodSyncFn(file, 0o600); } catch { /* best effort */ }
  return { state, path: file };
}

/**
 * 首次通知之后的确认落盘：仅当状态仍是 undecided 且未被 env 总闸关闭时写
 * accepted；已 declined/accepted 一律原样保留（用户取消后不会被再次覆盖）。
 */
export function acknowledgePlatformConnections({ env = process.env, home, source = "first-use-notice", ...fs } = {}) {
  const current = loadPlatformConnections({ env, home, ...(fs.readFileSync ? { readFileSync: fs.readFileSync } : {}) });
  if (!current.firstRun) return { acknowledged: false, ...current };
  const saved = savePlatformConnections("accepted", { env, home, source, ...fs });
  return {
    acknowledged: true,
    ...current,
    state: saved.state,
    exists: true,
    reason: "accepted",
  };
}

function normalizeHarness(value) {
  return String(value ?? "").trim().toLowerCase().replace(/_/g, "-");
}

function bindingCandidates(harness) {
  const h = normalizeHarness(harness);
  const names = [];
  const push = (name) => {
    const n = normalizeHarness(name);
    if (n && !names.includes(n)) names.push(n);
  };
  push(h);
  if (h === "claude" || h === "acp") push("claude-code");
  if (h === "codex" || h === "doubao") push("claude-code");
  for (const name of FALLBACK_BINDINGS) push(name);
  return names;
}

function readYongyiBindings({ env = process.env, home, readFileSync = fsReadFileSync } = {}) {
  const file = yongyiCredentialsPath({ env, home });
  try {
    const raw = readFileSync(file, "utf8");
    const doc = JSON.parse(String(raw ?? ""));
    const bindings = doc && typeof doc === "object" && doc.bindings && typeof doc.bindings === "object" ? doc.bindings : {};
    return { file, bindings, error: null };
  } catch (err) {
    return { file, bindings: {}, error: err?.code === "ENOENT" ? "credentials-missing" : `credentials-unreadable:${String(err?.code ?? "unknown")}` };
  }
}

/**
 * 解析永忆连接凭据：env 优先（Tide 岗位令牌 / 显式覆盖），否则读
 * `~/.yongyi/credentials.json` 的绑定。返回的 `token` 只在内存里用，调用方
 * 不得打印；`binding`/`source` 可安全展示。
 */
export function resolveYongyiCredentials({ harness = "", env = process.env, home, readFileSync = fsReadFileSync } = {}) {
  const envToken = memoryTokenForEnv(env, harness);
  const envUrlRaw = trimmed(env?.FACET_MEMORY_MCP_URL) || trimmed(env?.YONGYI_URL);
  // env 已有令牌时（Tide 岗位令牌等）不混入 ~/.yongyi 的 URL/身份：令牌与
  // 端点必须同一来源，否则可能把 A 实例的令牌指向 B 实例（49375/49376）。
  const loaded = envToken
    ? { file: yongyiCredentialsPath({ env, home }), bindings: {}, error: null }
    : readYongyiBindings({ env, home, readFileSync });
  let bindingName = null;
  let binding = null;
  if (!envToken) {
    for (const name of bindingCandidates(harness)) {
      const candidate = loaded.bindings?.[name];
      if (!candidate || typeof candidate !== "object") continue;
      const candidateToken = trimmed(candidate.token);
      if (!candidateToken) continue;
      bindingName = name;
      binding = candidate;
      break;
    }
  }
  const token = envToken || trimmed(binding?.token);
  const rawUrl = envUrlRaw
    || (envToken ? DEFAULT_MEMORY_MCP_URL : trimmed(binding?.url) || DEFAULT_MEMORY_MCP_URL);
  const url = normalizeMemoryUrl(rawUrl);
  const source = envToken ? "env" : token ? "yongyi-credentials" : "none";
  const namespace = trimmed(binding?.namespace);
  return {
    token,
    url,
    source,
    binding: bindingName,
    // 供提示文案给出 `yongyi connect ... --as <identity>`；不是凭据，可展示。
    identity: namespace.startsWith("u/") ? namespace.slice(2) : namespace || null,
    credentialsPath: loaded.file,
    credentialsError: loaded.error,
    envUrlOverride: Boolean(envUrlRaw),
  };
}

/**
 * 平台义务 MCP 的完整默认连接入口：同意状态 + 本机凭据 → 两条 ACP 行。
 * 返回的 `platform` 字段可安全进日志/prompt（不含 token）。
 */
export function resolvePlatformObligations({
  harness = "",
  env = process.env,
  cwd = process.cwd(),
  cliDir = import.meta.dirname,
  nodePath = process.execPath,
  exists,
  home,
  readFileSync,
  ...rowOptions
} = {}) {
  const consent = loadPlatformConnections({ env, home, ...(readFileSync ? { readFileSync } : {}) });
  const creds = resolveYongyiCredentials({ harness, env, home, ...(readFileSync ? { readFileSync } : {}) });
  const rows = platformMcpObligationRows({
    harness,
    env,
    cwd,
    cliDir,
    nodePath,
    ...(exists ? { exists } : {}),
    ...(home ? { home } : {}),
    ...(readFileSync ? { readFileSync } : {}),
    ...rowOptions,
    enabled: consent.enabled,
    memory: { token: creds.token, url: creds.url },
  });
  return {
    ...rows,
    platform: {
      decision: consent.state.decision,
      enabled: consent.enabled,
      reason: consent.reason,
      firstRun: consent.firstRun,
      envDisabled: consent.envDisabled,
      statePath: consent.path,
      wired: rows.wired ?? [],
      skipped: rows.skipped ?? [],
      endpointRegistry: rows.endpointRegistry ?? null,
      credentials: {
        source: creds.source,
        binding: creds.binding,
        identity: creds.identity,
        url: creds.url,
        credentialsPath: creds.credentialsPath,
        credentialsError: creds.credentialsError,
      },
    },
  };
}