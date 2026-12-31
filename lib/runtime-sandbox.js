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
  requireOsSandbox = false,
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
  // Narrow write roots (harden-acp-runtime-boundary D1): only the directories a
  // harness genuinely needs to WRITE while running — session logs, caches, temp
  // state. Whole-tree grants for ~/.claude, ~/.codex, ~/.config and ~/Doubao are
  // gone: they carried configuration files (settings.json / hooks / config.toml)
  // and the user's own working tree, so a "task-cwd-only" boundary that allowed
  // them was not a boundary at all (measured: ~/.claude/sbx-probe.json and
  // ~/Doubao/<file> both writable).
  for (const rel of [
    ".cache",
    ".npm/_logs",
    ".local/share/doubao-native",
    ".local/state",
    ".doubao",
    ".claude/projects",
    ".claude/todos",
    ".claude/statsig",
    ".claude/shell-snapshots",
    ".claude/local",
    ".claude/ide",
    ".codex/log",
    ".codex/sessions",
    ".codex/tmp",
    "Library/Application Support/doubao_cli",
    "Library/Application Support/doubao-cli",
    "Library/Application Support/agent_infra",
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
  ]) {
    const candidate = path.join(homeReal, rel);
    if (fs.existsSync(candidate)) allowedWriteRoots.add(realOrResolved(candidate));
  }
  const writeRoots = [...allowedWriteRoots].filter(Boolean).sort();

  // Explicit write denies (D1): these hold even when a parent directory above is
  // granted. Order matters in SBPL — later rules win — so these are appended
  // after the allow block. Harness config files and the user's own workspace are
  // the two ways an agent escapes its task: rewriting settings.json/hooks turns
  // the NEXT session into arbitrary execution, and writing ~/Doubao means the
  // task boundary never existed.
  const writeDenyCandidates = [
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".claude.json",
    ".claude/CLAUDE.md",
    ".claude/mcp.json",
    ".claude/hooks",
    ".claude/skills",
    ".claude/agents",
    ".codex/config.toml",
    ".codex/AGENTS.md",
    ".config",
    ".npmrc",
    ".gitconfig",
    ".zshrc",
    ".zprofile",
    ".zshenv",
    ".bashrc",
    ".bash_profile",
    ".profile",
    ".ssh",
    "Doubao",
    "DoubaoWork",
  ];
  const writeDenies = [];
  for (const rel of writeDenyCandidates) {
    const candidate = path.join(homeReal, rel);
    writeDenies.push(rel.includes("/") || rel.startsWith(".") ? realOrResolved(candidate) : path.resolve(candidate));
  }
  writeDenies.sort();

  // Session stores that live INSIDE a denied user directory. `~/Doubao` is
  // denied as a whole (D1: the user's own workspace), but the doubao ACP CLI
  // keeps its conversation records in `~/Doubao/chats/<date>/new-chat-N` and
  // exits 3 ("auth_unavailable") when it cannot create one — measured 2026-12-31:
  // every sandboxed doubao work card failed at initialize because of it. That
  // store is the doubao counterpart of `~/.claude/projects` (agent state, not
  // task output), so it is carved back out AFTER the deny block (SBPL: later
  // rules win) — and only that subdirectory, never the rest of ~/Doubao.
  const writeReAllows = [path.join(homeReal, "Doubao", "chats")].sort();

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
  // D3: when the caller demands real enforcement, a policy-only fallback is a
  // lie. Fail loudly instead of letting an agent run unconfined under a spec
  // that reads "task-cwd-only".
  if (requireOsSandbox && (!osAvailable || !hostWritesForbidden || !cwdReal)) {
    const err = new Error(
      `SANDBOX_UNAVAILABLE: OS-level sandbox requested but not enforceable on platform=${platform} backend=${osAvailable ? `${platform}:sandbox-exec` : "process-policy"} cwd=${cwdReal ?? "none"}`,
    );
    err.code = "SANDBOX_UNAVAILABLE";
    err.details = { platform, backend: osAvailable ? `${platform}:sandbox-exec` : "process-policy", cwd: cwdReal ?? null, boundary: b };
    throw err;
  }
  let profile = null;
  if (osAvailable && hostWritesForbidden && cwdReal) {
    const allowRules = writeRoots.map((root) => `    (subpath ${quoteProfilePath(root)})`);
    allowRules.push('    (literal "/dev/null")', '    (literal "/dev/tty")');
    const denyRules = writeDenies.flatMap((p) => [
      `    (literal ${quoteProfilePath(p)})`,
      `    (subpath ${quoteProfilePath(p)})`,
    ]);
    const reAllowRules = writeReAllows.map((p) => `    (subpath ${quoteProfilePath(p)})`);
    profile = [
      "(version 1)",
      "(allow default)",
      "(deny file-write*)",
      "(allow file-write*",
      ...allowRules,
      ")",
      ...(denyRules.length ? ["(deny file-write*", ...denyRules, ")"] : []),
      ...(reAllowRules.length ? ["(allow file-write*", ...reAllowRules, ")"] : []),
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
    writeDenies,
    writeReAllows,
    envPolicy,
    osSandbox: {
      available: osAvailable,
      required: Boolean(requireOsSandbox),
      backend: osAvailable ? `${platform}:sandbox-exec` : "process-policy",
      profile,
      command: osAvailable ? sandboxExecPath : null,
    },
    reads: {
      enforced: false,
      note: "读面未做 OS 级限制：沙箱只 deny 写，读仍在用户权限内（如实标注，不沉默）",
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
  requireOsSandbox = false,
} = {}) {
  const policy = compileSandboxPolicy(boundary, { cwd, home, platform, sandboxExecPath, allowOsSandbox, requireOsSandbox });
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
    reads: "unrestricted",
    backend: policy.osSandbox.backend,
    osSandboxRequired: policy.osSandbox.required,
    cwd: safeCwd,
    writeRoots: policy.writeRoots,
    writeDenies: policy.writeDenies,
    writeReAllows: policy.writeReAllows,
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