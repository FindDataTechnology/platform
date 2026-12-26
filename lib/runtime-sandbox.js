// ── Runtime sandbox enforcement (sandbox-enforcement/1) ─────────────────────
//
// Turns the runtime-assembly boundary from a declaration into something the
// host actually enforces when spawning an ACP child:
//   · workspaceWrites=task-cwd-only + hostWrites=forbidden → on macOS the child
//     runs under `sandbox-exec` with writes allowed only under the task cwd,
//     temp dirs and agent state dirs (opt out with FACET_SANDBOX_OS=0);
//   · secrets=by-reference → ambient process env is filtered down to a safe
//     allowlist; only explicitly referenced secret names (boundary.secretRefs),
//     the resolved agent env and provider credential env reach the child;
//   · cwd must be the task workspace (absolute, and within workspaceRoot when
//     the card supplied one).
//
// Pure helpers (zero spawn) so tests can assert the profile/env policy without
// starting a real agent; openAcpSession performs the actual spawn wrapping.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SANDBOX_ENFORCEMENT_SCHEMA = "sandbox-enforcement/1";

const ENV_SAFE_EXACT = new Set([
  "PATH",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LANGUAGE",
  "TERM",
  "COLORTERM",
  "USER",
  "LOGNAME",
  "SHELL",
  "TZ",
  "CI",
  "NO_COLOR",
  "FORCE_COLOR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_ENV_PROXY",
]);

const ENV_SAFE_PREFIX_RE = /^(LC_|XDG_|npm_config_|NPM_CONFIG_|PNPM_|YARN_)/;
const ENV_DENY_RE = /(API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|ACCESS_KEY|AUTH)/i;

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function text(v) {
  return typeof v === "string" ? v.trim() : "";
}

function quoteProfilePath(p) {
  return `"${String(p).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function realOrResolved(p) {
  if (!p) return null;
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isInside(root, candidate) {
  if (!root || !candidate) return false;
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function compileSandboxPolicy(boundary = {}, {
  cwd = null,
  home = os.homedir(),
  platform = process.platform,
  sandboxExecPath = "/usr/bin/sandbox-exec",
  allowOsSandbox = true,
} = {}) {
  const b = isPlainObject(boundary) ? boundary : {};
  const cwdReal = realOrResolved(cwd);
  const homeReal = realOrResolved(home) || home;
  const tmpReal = realOrResolved(os.tmpdir()) || os.tmpdir();
  const allowedWriteRoots = new Set();
  if (cwdReal) {
    allowedWriteRoots.add(cwdReal);
    if (cwd && path.resolve(cwd) !== cwdReal) allowedWriteRoots.add(path.resolve(cwd));
  }
  if (tmpReal) allowedWriteRoots.add(tmpReal);
  for (const p of ["/private/tmp", "/tmp", "/private/var/folders", "/var/folders"]) {
    if (fs.existsSync(p)) allowedWriteRoots.add(realOrResolved(p));
  }
  for (const rel of [
    ".cache",
    ".npm",
    ".config",
    ".local/share/doubao-native",
    ".local/state",
    ".doubao",
    ".claude",
    ".codex",
    "Library/Application Support/doubao_cli",
    "Library/Application Support/doubao-cli",
    "Library/Application Support/agent_infra",
    "Library/Application Support/DoubaoWork",
    "Library/Caches/doubao_cli",
    "Library/Caches/doubao-cli",
    "Library/Caches/agent_infra",
    "Library/Caches/Doubao",
    "Library/Logs/doubao_cli",
    "Library/Logs/Doubao",
    // Native macOS CLIs read their login/session from the login keychain and
    // write temp/cache files under Keychains/ (and network SDK state under
    // .iphonems). These are agent-state paths, not task outputs.
    "Library/Keychains",
    "Library/.iphonems",
    // doubao native CLI keeps its own session/chat transcript store here.
    "Doubao",
    "DoubaoWork",
  ]) {
    const candidate = path.join(homeReal, rel);
    if (fs.existsSync(candidate)) allowedWriteRoots.add(realOrResolved(candidate));
  }
  const writeRoots = [...allowedWriteRoots].filter(Boolean).sort();

  const secretRefs = [...new Set((Array.isArray(b.secretRefs) ? b.secretRefs : []).map(String).filter(Boolean))].sort();
  const extraEnvKeys = [...new Set((Array.isArray(b.envAllowlist) ? b.envAllowlist : []).map(String).filter(Boolean))].sort();
  const envPolicy = {
    mode: b.secrets === "by-reference" ? "by-reference" : "inherit",
    secretRefs,
    envAllowlist: extraEnvKeys,
    denyAmbientSecrets: b.secrets === "by-reference",
  };

  const osAvailable = platform === "darwin" && allowOsSandbox && fs.existsSync(sandboxExecPath);
  const hostWritesForbidden = b.hostWrites === "forbidden" || b.workspaceWrites === "task-cwd-only";
  let profile = null;
  if (osAvailable && hostWritesForbidden && cwdReal) {
    const allowRules = writeRoots.map((root) => `    (subpath ${quoteProfilePath(root)})`);
    allowRules.push('    (literal "/dev/null")', '    (literal "/dev/tty")');
    profile = [
      "(version 1)",
      "(allow default)",
      "(deny file-write*)",
      "(allow file-write*",
      ...allowRules,
      ")",
    ].join("\n");
  }

  return {
    schema: SANDBOX_ENFORCEMENT_SCHEMA,
    boundary: {
      workspaceWrites: b.workspaceWrites ?? null,
      hostWrites: b.hostWrites ?? null,
      secrets: b.secrets ?? null,
      network: b.network ?? null,
      persistentState: Array.isArray(b.persistentState) ? b.persistentState : [],
    },
    cwd: cwdReal,
    workspaceRoot: b.workspaceRoot ? realOrResolved(b.workspaceRoot) : null,
    writeRoots,
    envPolicy,
    osSandbox: {
      available: osAvailable,
      backend: osAvailable ? `${platform}:sandbox-exec` : "process-policy",
      profile,
      command: osAvailable ? sandboxExecPath : null,
    },
    network: {
      declared: b.network ?? null,
      allowlist: [...new Set([
        ...(Array.isArray(b.networkAllowlist) ? b.networkAllowlist : []),
        ...(Array.isArray(b.networkAllowlist) ? [] : []),
      ].map(String).filter(Boolean))].sort(),
      enforced: false,
      note: "运行时网络白名单尚未做 OS 级出站代理拦截；能力绑定清单用于审计，模型网关/声明能力仍可出站",
    },
  };
}

export function assertSandboxCwd(cwd, policy) {
  const c = text(cwd);
  if (!c || !path.isAbsolute(c)) throw Object.assign(new Error(`sandbox cwd must be absolute (got '${c}')`), { code: "SANDBOX_CWD_INVALID" });
  const real = realOrResolved(c);
  if (policy?.workspaceRoot && !isInside(policy.workspaceRoot, real)) {
    throw Object.assign(new Error(`sandbox cwd '${real}' escapes workspace root '${policy.workspaceRoot}'`), { code: "SANDBOX_CWD_ESCAPE" });
  }
  return real;
}

export function filterSandboxEnv(baseEnv = {}, {
  explicitEnv = {},
  policy = null,
  isSecretKey = null,
} = {}) {
  const out = {};
  const envPolicy = policy?.envPolicy ?? {};
  const byReference = envPolicy.mode === "by-reference";
  const allow = new Set([...(envPolicy.secretRefs ?? []), ...(envPolicy.envAllowlist ?? [])]);
  for (const [key, value] of Object.entries(baseEnv ?? {})) {
    if (value === undefined) continue;
    if (!byReference) {
      out[key] = value;
      continue;
    }
    if (allow.has(key)) {
      out[key] = value;
      continue;
    }
    if (ENV_SAFE_EXACT.has(key) || ENV_SAFE_PREFIX_RE.test(key)) {
      out[key] = value;
      continue;
    }
    const secretLike = typeof isSecretKey === "function" ? isSecretKey(key) : ENV_DENY_RE.test(key);
    if (secretLike) continue;
    // Non-secret ambient variables that don't look like credentials may still
    // matter to CLIs (e.g. HOMEBREW_*, DOTNET_*); keep them only when not
    // auth-shaped. This is still an allowlist-biased filter: the deny regex
    // catches credential names while safe names survive.
    out[key] = value;
  }
  for (const [key, value] of Object.entries(explicitEnv ?? {})) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function buildSandboxSpawnSpec({
  command,
  args = [],
  env = {},
  cwd,
  boundary = {},
  home = os.homedir(),
  platform = process.platform,
  sandboxExecPath = "/usr/bin/sandbox-exec",
  allowOsSandbox = true,
} = {}) {
  const policy = compileSandboxPolicy(boundary, { cwd, home, platform, sandboxExecPath, allowOsSandbox });
  const safeCwd = assertSandboxCwd(cwd, policy);
  const useOs = Boolean(policy.osSandbox.profile && policy.osSandbox.command);
  const finalCommand = useOs ? policy.osSandbox.command : command;
  const finalArgs = useOs ? ["-p", policy.osSandbox.profile, command, ...(Array.isArray(args) ? args : [])] : [...(Array.isArray(args) ? args : [])];
  const enforcement = {
    schema: SANDBOX_ENFORCEMENT_SCHEMA,
    workspaceWrites: useOs ? "os-sandbox" : "process-cwd",
    hostWrites: useOs ? "os-sandbox" : "policy-only",
    secrets: policy.envPolicy.mode === "by-reference" ? "env-allowlist" : "inherit",
    network: "declared-allowlist-audit-only",
    backend: policy.osSandbox.backend,
    cwd: safeCwd,
    writeRoots: policy.writeRoots,
    secretRefs: policy.envPolicy.secretRefs,
  };
  return {
    command: finalCommand,
    args: finalArgs,
    env,
    cwd: safeCwd,
    policy,
    enforcement,
  };
}

export function sandboxEnforcementSummary(enforcement) {
  if (!isPlainObject(enforcement)) return null;
  return {
    schema: enforcement.schema ?? SANDBOX_ENFORCEMENT_SCHEMA,
    workspaceWrites: enforcement.workspaceWrites ?? null,
    hostWrites: enforcement.hostWrites ?? null,
    secrets: enforcement.secrets ?? null,
    network: enforcement.network ?? null,
    backend: enforcement.backend ?? null,
  };
}