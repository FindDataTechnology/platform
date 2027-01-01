// ── Runtime sandbox enforcement (sandbox-enforcement/1) ─────────────────────
//
// Turns the runtime-assembly boundary from a declaration into something the
// host actually enforces when spawning an ACP child. The OS backend is
// `@anthropic-ai/sandbox-runtime` (srt, Apache-2.0) — one policy model across
// macOS (Seatbelt), Linux (bubblewrap + seccomp + proxy) and Windows (alpha:
// dedicated local account + ACL + WFP, or MXC ProcessContainer via srt's
// optional backend):
//   · workspaceWrites=task-cwd-only + hostWrites=forbidden → the child is
//     spawned through the pinned srt CLI with a per-session settings file;
//     writes are allowed only under the task cwd, temp dirs and agent state
//     dirs (opt out with FACET_SANDBOX_OS=0);
//   · secrets=by-reference → ambient process env is filtered down to a safe
//     allowlist; only explicitly referenced secret names (boundary.secretRefs),
//     the resolved agent env and provider credential env reach the child;
//   · reads that look like host credentials (~/.ssh, ~/.aws, …) are denied by
//     srt's OS read rules;
//   · network is enforced by srt's allowlist proxy from the declared domains
//     plus the provider/credential base URLs resolved by the caller;
//   · cwd must be the task workspace (absolute, and within workspaceRoot when
//     the card supplied one).
//
// Pure helpers (zero spawn) so tests can assert the srt settings/env policy
// without starting a real agent; openAcpSession performs the actual spawn
// wrapping. Each srt invocation gets its own CLI process + settings file, so
// concurrent ACP sessions with different workspaces never share a global
// SandboxManager session state.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

export const SANDBOX_ENFORCEMENT_SCHEMA = "sandbox-enforcement/1";
export const SANDBOX_SRT_PACKAGE = "@anthropic-ai/sandbox-runtime";
// Pinned in package.json / package-lock.json; exposed for probes and docs.
export const SANDBOX_SRT_VERSION = "0.0.84";
const SRT_SUPPORTED_PLATFORMS = new Set(["darwin", "linux", "win32"]);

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

// Host credential stores that an ACP child never needs to read. srt denies
// these at the OS layer (Seatbelt deny / Landlock / Windows ACL depending on
// backend); they are deliberately narrow so harness state (~/.claude,
// ~/.codex) stays readable.
const DEFAULT_READ_DENY_CANDIDATES = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube/config",
  ".netrc",
  ".git-credentials",
  ".pypirc",
  ".config/gh",
  ".config/gcloud",
  ".docker/config.json",
];

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function text(v) {
  return typeof v === "string" ? v.trim() : "";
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

/** Resolve the pinned srt CLI entry (`dist/cli.js`) without importing it. */
export function resolveSrtCliPath(explicitPath = undefined) {
  if (explicitPath !== undefined && explicitPath !== null && String(explicitPath).trim()) {
    return path.resolve(String(explicitPath));
  }
  try {
    const main = require.resolve(SANDBOX_SRT_PACKAGE);
    const cli = path.join(path.dirname(main), "cli.js");
    return fs.existsSync(cli) ? cli : null;
  } catch {
    return null;
  }
}

function readSrtVersion(cliPath) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(cliPath), "..", "package.json"), "utf8"));
    return typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

/** Check an executable exists on PATH (without spawning a shell). */
function executableOnPath(name, envPath = process.env.PATH) {
  if (typeof envPath !== "string" || !envPath.trim()) return false;
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    try {
      fs.accessSync(path.join(dir, name), fs.constants.X_OK);
      return true;
    } catch {
      // keep looking
    }
  }
  return false;
}

/**
 * srt's Linux backend is bubblewrap + socat (plus the bundled apply-seccomp
 * helper). The npm package alone is not enough: without bwrap/socat the srt CLI
 * exits immediately (code 1), so every ACP child dies at initialize with an
 * opaque error. GitHub ubuntu runners and minimal containers have neither.
 * Check PATH before claiming the OS sandbox is available.
 */
export function srtLinuxDependenciesAvailable(envPath = process.env.PATH) {
  return executableOnPath("bwrap", envPath) && executableOnPath("socat", envPath);
}

/** Whether the pinned srt package can actually run OS-sandboxed on platform. */
export function srtOsSandboxAvailable({
  platform = process.platform,
  srtCliPath = undefined,
  envPath = process.env.PATH,
} = {}) {
  if (!SRT_SUPPORTED_PLATFORMS.has(platform)) return false;
  const cli = resolveSrtCliPath(srtCliPath);
  if (!cli || !fs.existsSync(cli)) return false;
  if (platform === "linux") return srtLinuxDependenciesAvailable(envPath);
  return true;
}

/** Parse a URL into srt's allowlist form (`host:port`), or null. */
export function allowedDomainForUrl(raw) {
  const s = text(raw);
  if (!s) return null;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  if (!host) return null;
  const port = u.port || (u.protocol === "https:" ? "443" : "80");
  return `${host}:${port}`;
}

/** Extract `host:port` allowlist entries from URLs embedded in an env value. */
export function allowedDomainsFromValue(value) {
  const out = [];
  const visit = (v, depth = 0) => {
    if (v === null || v === undefined || depth > 2) return;
    if (Array.isArray(v)) {
      for (const item of v) visit(item, depth + 1);
      return;
    }
    if (typeof v === "object") {
      for (const item of Object.values(v)) visit(item, depth + 1);
      return;
    }
    const s = String(v);
    for (const match of s.matchAll(/https?:\/\/[^\s"'`,;]+/gi)) {
      const d = allowedDomainForUrl(match[0]);
      if (d) out.push(d);
    }
  };
  visit(value);
  return out;
}

// srt denyWrite rules are matched by OS path filters. A literal path that does
// not exist when the sandbox initializes is skipped on macOS (measured
// 2027-01-01 with srt 0.0.84: writing a not-yet-existing exact denyWrite path
// succeeded, while the same path as a glob was denied). Emit literal + glob
// forms so both existing trees and future file creation are covered; Windows
// expands globs at initialize, so its existing-file ACLs still rely on the
// literal entries (documented srt Windows limitation).
function srtDenyWriteEntries(p) {
  const absolute = path.resolve(p);
  return [absolute, `${absolute}*`, `${absolute}${path.sep}**`];
}

let srtSettingsDir = null;

function ensureSrtSettingsDir() {
  if (srtSettingsDir) return srtSettingsDir;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-srt-settings-"));
  try { fs.chmodSync(dir, 0o700); } catch {}
  const cleanup = () => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  };
  process.once("exit", cleanup);
  srtSettingsDir = dir;
  return dir;
}

/** Write the per-spawn srt settings JSON (content-addressed inside one process). */
export function materializeSrtSettings(settings) {
  if (!isPlainObject(settings)) throw new Error("materializeSrtSettings requires a settings object");
  const json = `${JSON.stringify(settings, null, 2)}\n`;
  const digest = createHash("sha256").update(json).digest("hex").slice(0, 24);
  const file = path.join(ensureSrtSettingsDir(), `${digest}.json`);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, json, { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch {}
  }
  return file;
}

export function compileSandboxPolicy(boundary = {}, {
  cwd = null,
  home = os.homedir(),
  platform = process.platform,
  sandboxExecPath = "/usr/bin/sandbox-exec", // deprecated; kept for API compatibility
  srtCliPath = undefined,
  srtNodePath = undefined,
  allowedDomains = [],
  allowOsSandbox = true,
  requireOsSandbox = false,
  enableWeakerNestedSandbox = false,
  // Linux only: tests / callers simulating a Linux host can pin dependency
  // availability; default probes the real host PATH when running on Linux
  // (and assumes deps for simulated non-Linux hosts so pure policy tests stay
  // platform-independent).
  linuxDependenciesAvailable = undefined,
  // macOS only: doubao CLI's AhaNet HTTP stack bypasses the srt allowlist
  // proxy (direct TLS sockets), so its sessions keep srt filesystem/read/write
  // isolation but run with unrestricted outbound network. See
  // lib/srt-fs-only-launcher.mjs for the measured details.
  directNetwork = false,
} = {}) {
  void sandboxExecPath; // legacy option; srt resolves its own CLI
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
  for (const p of ["/private/tmp", "/tmp", "/private/var/folders", "/var/folders", "/var/tmp"]) {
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

  // Explicit write denies (D1): harness config files and the user's own
  // workspace are the two ways an agent escapes its task: rewriting
  // settings.json/hooks turns the NEXT session into arbitrary execution, and
  // writing ~/Doubao means the task boundary never existed. srt is allow-only,
  // so these are especially valuable for paths nested inside a granted root
  // (e.g. a task checked out under ~/.config).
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
  const writeDenies = [...new Set(writeDenyCandidates.map((rel) => realOrResolved(path.join(homeReal, rel))))].sort();

  // Session stores that live INSIDE a denied user directory. `~/Doubao` is
  // denied as a whole (D1: the user's own workspace), but the doubao ACP CLI
  // keeps its conversation records in `~/Doubao/chats/<date>/new-chat-N` and
  // exits 3 ("auth_unavailable") when it cannot create one — measured 2026-12-31:
  // every sandboxed doubao work card failed at initialize because of it. That
  // store is the doubao counterpart of `~/.claude/projects` (agent state, not
  // task output), so it is allowed inside the write roots — and only that
  // subdirectory, never the rest of ~/Doubao. srt has no "deny then re-allow"
  // rule (denyWrite always wins); because writes are allow-only, we instead
  // drop the ancestor deny (`~/Doubao`) and add the chats carve-out to
  // allowWrite. Anything else under ~/Doubao stays unwritable since it is not
  // in allowWrite.
  const writeReAllows = [path.join(homeReal, "Doubao", "chats")].sort();
  const effectiveWriteRoots = [...new Set([...writeRoots, ...writeReAllows])].sort();
  const srtWriteDenies = [...new Set(
    writeDenies
      .filter((d) => !writeReAllows.some((r) => isInside(d, r)))
      .flatMap((p) => srtDenyWriteEntries(p)),
  )].sort();

  const readDenyCandidates = [
    ...DEFAULT_READ_DENY_CANDIDATES,
    ...(Array.isArray(b.readDenies) ? b.readDenies.map(String) : []),
  ].map((s) => s.trim()).filter(Boolean);
  const readDenies = [...new Set(readDenyCandidates.map((p) => realOrResolved(
    path.isAbsolute(p) ? p : path.join(homeReal, p),
  )))].sort();

  const secretRefs = [...new Set((Array.isArray(b.secretRefs) ? b.secretRefs : []).map(String).filter(Boolean))].sort();
  const extraEnvKeys = [...new Set((Array.isArray(b.envAllowlist) ? b.envAllowlist : []).map(String).filter(Boolean))].sort();
  const envPolicy = {
    mode: b.secrets === "by-reference" ? "by-reference" : "inherit",
    secretRefs,
    envAllowlist: extraEnvKeys,
    denyAmbientSecrets: b.secrets === "by-reference",
  };

  const cliPath = resolveSrtCliPath(srtCliPath);
  const nodePath = srtNodePath ?? process.execPath;
  const linuxDepsOk = platform !== "linux"
    ? true
    : linuxDependenciesAvailable !== undefined
      ? Boolean(linuxDependenciesAvailable)
      : (process.platform === "linux" ? srtLinuxDependenciesAvailable() : true);
  const osAvailable = SRT_SUPPORTED_PLATFORMS.has(platform)
    && Boolean(cliPath)
    && fs.existsSync(cliPath)
    && allowOsSandbox
    && linuxDepsOk;
  const hostWritesForbidden = b.hostWrites === "forbidden" || b.workspaceWrites === "task-cwd-only";

  const networkAllowlist = [...new Set([
    ...(Array.isArray(b.networkAllowlist) ? b.networkAllowlist : []),
    ...(Array.isArray(allowedDomains) ? allowedDomains : []),
  ].map((s) => text(String(s))).filter(Boolean))].sort();

  // D3: when the caller demands real enforcement, a policy-only fallback is a
  // lie. Fail loudly instead of letting an agent run unconfined under a spec
  // that reads "task-cwd-only".
  if (requireOsSandbox && (!osAvailable || !hostWritesForbidden || !cwdReal)) {
    const err = new Error(
      `SANDBOX_UNAVAILABLE: OS-level sandbox requested but not enforceable on platform=${platform} backend=${osAvailable ? `${platform}:srt` : "process-policy"} cwd=${cwdReal ?? "none"}`,
    );
    err.code = "SANDBOX_UNAVAILABLE";
    err.details = { platform, backend: osAvailable ? `${platform}:srt` : "process-policy", cwd: cwdReal ?? null, linuxDependenciesAvailable: linuxDepsOk, boundary: b };
    throw err;
  }

  let profile = null;
  let settings = null;
  if (osAvailable && hostWritesForbidden && cwdReal) {
    settings = {
      filesystem: {
        denyRead: readDenies,
        allowRead: [],
        allowWrite: effectiveWriteRoots,
        denyWrite: srtWriteDenies,
      },
      network: {
        allowedDomains: networkAllowlist,
        deniedDomains: [],
        // Real doubao ACP (2.41.1, measured 2027-01-01) talks to its own
        // per-user shared service over an XPC endpoint `doubao-cli-<uuid>`, a
        // Unix socket under /private/tmp/dcli-<uid>/ and an `aha_net/socket_pipe`
        // inside its own Application Support state dir. srt's default macOS
        // profile denies both mach-lookup and unix-socket bind/connect, so
        // initialize hung with no output and session/new failed with
        // "所选权限模式不可用". Grant only the doubao CLI IPC surfaces
        // (same-user service, uuid-scoped by name), not all sockets or
        // arbitrary XPC services.
        ...(platform === "darwin" && typeof process.getuid === "function"
          ? {
            allowUnixSockets: [
              `/private/tmp/dcli-${process.getuid()}`,
              path.join(homeReal, "Library/Application Support/doubao_cli/aha_net"),
            ],
            allowMachLookup: [
              "doubao-cli-*",
              "com.apple.SystemConfiguration.DNSConfiguration",
              "com.apple.SystemConfiguration.configd",
              "com.apple.trustd.agent",
            ],
          }
          : {}),
      },
      // Needed when the host itself is an unprivileged container whose LSM
      // forbids mounting a fresh /proc inside bwrap's PID namespace
      // (measured on the Linux VM 2027-01-01: "bwrap: Can't mount proc on
      // /newroot/proc: Operation not permitted"). Default false so normal
      // Linux nodes keep the stronger fresh-/proc isolation.
      ...(enableWeakerNestedSandbox ? { enableWeakerNestedSandbox: true } : {}),
    };
    profile = JSON.stringify(settings);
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
    effectiveWriteRoots,
    readDenies,
    envPolicy,
    osSandbox: {
      available: osAvailable,
      required: Boolean(requireOsSandbox),
      backend: osAvailable ? `${platform}:srt` : "process-policy",
      engine: "srt",
      version: osAvailable ? readSrtVersion(cliPath) : null,
      profile,
      settings,
      settingsPath: null,
      command: osAvailable ? cliPath : null,
      node: osAvailable ? nodePath : null,
      enableWeakerNestedSandbox: Boolean(enableWeakerNestedSandbox),
      directNetwork: Boolean(profile && platform === "darwin" && directNetwork),
    },
    reads: {
      enforced: Boolean(profile),
      backend: profile ? "srt-deny-read" : "none",
      denyPaths: readDenies,
      note: profile
        ? "读面由 srt 的 OS 规则拒绝敏感凭证目录（~/.ssh、~/.aws、~/.gnupg 等）；其余仍在用户读权限内"
        : "读面未做 OS 级限制：当前平台/配置未启用 srt OS 沙箱",
    },
    network: {
      declared: b.network ?? null,
      allowlist: networkAllowlist,
      enforced: Boolean(profile),
      backend: profile
        ? (platform === "darwin" && directNetwork ? "srt-filesystem-only-unrestricted-network" : "srt-proxy-allowlist")
        : "none",
      note: profile
        ? (platform === "darwin" && directNetwork
          ? "macOS doubao(AhaNet) 不走 HTTP(S)_PROXY：保留 srt 文件系统/读写沙箱，但网络不做代理白名单限制（allowlist 仅作声明审计）"
          : "运行时网络由 srt 本地代理按 allowedDomains 强制（来自 boundary.networkAllowlist 与模型/凭证 baseUrl）；空 allowlist 拒绝全部出站")
        : "运行时网络白名单未启用（未构建 srt OS 沙箱，仅声明审计）",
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

// Windows only: srt's CLI argv mode POSIX-quotes each argument (single
// quotes), but on Windows it hands the resulting string to `cmd.exe /d /s /c`,
// where single quotes are literal characters — an absolute path becomes
// `'C:\...\node.exe'` and cmd fails with "The filename, directory name, or
// volume label syntax is incorrect." Pass a Windows-quoted command line
// through srt's `-c` mode instead. Inside an argument, backslashes and
// quotes follow the MSVC CRT rules cmd forwards to the child's argv parser.
function quoteWindowsCmdArg(value) {
  const s = String(value ?? "");
  if (s.length === 0) return '""';
  if (!/[\s"&|<>^()%!;,]/.test(s)) return s;
  let out = '"';
  let backslashes = 0;
  for (const ch of s) {
    if (ch === "\\") {
      backslashes += 1;
      continue;
    }
    if (ch === '"') {
      out += "\\".repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
      continue;
    }
    out += "\\".repeat(backslashes) + ch;
    backslashes = 0;
  }
  out += "\\".repeat(backslashes * 2) + '"';
  return out;
}

export function buildWindowsCmdLine(command, args = []) {
  return [command, ...(Array.isArray(args) ? args : [])].map(quoteWindowsCmdArg).join(" ");
}

// srt-win's runner starts the child with the sandbox account's own profile
// environment (fresh, not the broker's), overlaying only PATH/PATHEXT, proxy
// variables, CA vars and credential-mask sentinels. Arbitrary caller env
// (provider keys, explicit agent env, probe HOME/TEMP overrides) therefore
// never reaches the sandboxed process when the srt CLI is used directly.
// Launch a tiny Node shim inside the sandbox that reads a sidecar JSON
// payload (in the allowWrite temp dir, readable by the sandbox account),
// deletes it, then spawns the real command with the filtered env applied.
// The env file is data, never argv, so secrets do not appear in the process
// command line; keys owned by srt's network/CA/Git plumbing are left to srt.
const WINDOWS_LAUNCHER_SOURCE = `"use strict";
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const payloadPath = process.argv[2];
let payload;
try {
  payload = JSON.parse(fs.readFileSync(payloadPath, "utf8"));
  try { fs.unlinkSync(payloadPath); } catch {}
  try { fs.unlinkSync(__filename); } catch {}
} catch (err) {
  console.error("[facet-srt-win-launcher] cannot read payload: " + (err && err.message || err));
  process.exit(126);
}
const env = { ...process.env };
const SKIP = new Set(["PATH", "PATHEXT", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy", "NODE_USE_ENV_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS"]);
for (const [k, v] of Object.entries(payload.env || {})) {
  if (v === undefined) continue;
  if (SKIP.has(k) || k.startsWith("GIT_CONFIG_") || k === "GIT_SSL_CAINFO" || k === "GIT_SSL_BACKEND") continue;
  env[k] = String(v);
}
const relayPath = payload.stdinRelay ? String(payload.stdinRelay) : "";
const eofPath = relayPath ? relayPath + ".eof" : "";
const child = spawn(payload.command, Array.isArray(payload.args) ? payload.args : [], {
  stdio: relayPath ? ["pipe", "inherit", "inherit"] : "inherit",
  env,
  windowsHide: true,
  shell: Boolean(payload.shell),
});
let relayTimer = null;
let relayOffset = 0;
let relayEnded = false;
const cleanupRelay = () => {
  if (!relayPath) return;
  try { fs.rmSync(relayPath, { force: true }); } catch {}
  try { fs.rmSync(eofPath, { force: true }); } catch {}
};
const pumpRelay = () => {
  if (!relayPath) return;
  try {
    const st = fs.statSync(relayPath);
    if (st.size > relayOffset) {
      const len = st.size - relayOffset;
      const buf = Buffer.allocUnsafe(len);
      const fd = fs.openSync(relayPath, "r");
      let n = 0;
      try { n = fs.readSync(fd, buf, 0, len, relayOffset); } finally { fs.closeSync(fd); }
      if (n > 0) {
        relayOffset += n;
        try { child.stdin.write(buf.subarray(0, n)); } catch {}
      }
    }
  } catch {}
  if (!relayEnded && eofPath && fs.existsSync(eofPath)) {
    relayEnded = true;
    try { child.stdin.end(); } catch {}
  }
};
if (relayPath) {
  relayTimer = setInterval(pumpRelay, 8);
  try { relayTimer.unref?.(); } catch {}
  pumpRelay();
}
child.on("error", (err) => {
  if (relayTimer) clearInterval(relayTimer);
  cleanupRelay();
  console.error("[facet-srt-win-launcher] spawn failed: " + (err && err.stack || err));
  process.exit(127);
});
child.on("exit", (code) => {
  if (relayTimer) clearInterval(relayTimer);
  cleanupRelay();
  process.exit(code == null ? 1 : code);
});
`;

// Windows only: srt-win 0.0.84 `exec` launches the sandboxed child with a
// closed stdin (the child sees EOF at startup; the broker never forwards the
// caller's stdin pipe — verified on Server 2025 with a timestamped read loop).
// ACP is newline-delimited JSON-RPC over stdin/stdout, so a direct srt CLI
// spawn cannot speak ACP on Windows. This host-side bridge keeps the caller's
// normal stdio contract: it runs OUTSIDE the sandbox as the invoking user,
// receives the caller's stdin, appends it to a relay file in the task cwd
// (readable to the sandbox account via the allowWrite grant), and the in-
// sandbox launcher tails that file into the agent's stdin. stdout/stderr stay
// inherited from srt CLI directly. The relay path is unique per spawn and the
// launcher removes it when the child exits.
const WINDOWS_HOST_BRIDGE_SOURCE = `"use strict";
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const [relayPath, srtCli, ...srtArgs] = process.argv.slice(2);
if (!relayPath || !srtCli) {
  console.error("[facet-srt-win-bridge] missing relayPath/srtCli");
  process.exit(125);
}
const eofPath = relayPath + ".eof";
const cleanup = () => {
  try { fs.rmSync(relayPath, { force: true }); } catch {}
  try { fs.rmSync(eofPath, { force: true }); } catch {}
};
try {
  fs.rmSync(eofPath, { force: true });
  fs.writeFileSync(relayPath, Buffer.alloc(0), { mode: 0o600 });
} catch (err) {
  console.error("[facet-srt-win-bridge] cannot create relay: " + (err && err.message || err));
  process.exit(125);
}
const child = spawn(process.execPath, [srtCli, ...srtArgs], {
  stdio: ["ignore", "inherit", "inherit"],
  env: process.env,
  windowsHide: true,
});
let closed = false;
const endRelay = () => {
  if (closed) return;
  closed = true;
  try { fs.writeFileSync(eofPath, "eof"); } catch {}
};
process.stdin.on("data", (chunk) => {
  try { fs.appendFileSync(relayPath, chunk); } catch {}
});
process.stdin.on("end", endRelay);
process.stdin.on("error", endRelay);
process.stdin.on("close", endRelay);
child.on("error", (err) => {
  cleanup();
  console.error("[facet-srt-win-bridge] spawn failed: " + (err && err.stack || err));
  process.exit(127);
});
child.on("exit", (code) => {
  cleanup();
  process.exit(code == null ? 1 : code);
});
const stop = () => { try { child.kill("SIGTERM"); } catch {} };
for (const sig of ["SIGTERM", "SIGINT", "SIGBREAK"]) {
  try { process.on(sig, stop); } catch {}
}
`;

function ensureWindowsHostBridge() {
  const digest = createHash("sha256").update(WINDOWS_HOST_BRIDGE_SOURCE).digest("hex").slice(0, 16);
  const file = path.join(os.tmpdir(), `.facet-srt-win-bridge-${digest}.cjs`);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, WINDOWS_HOST_BRIDGE_SOURCE, { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch {}
  }
  return file;
}

function ensureWindowsLauncher(dir) {
  const digest = createHash("sha256").update(WINDOWS_LAUNCHER_SOURCE).digest("hex").slice(0, 16);
  const file = path.join(dir, `.facet-srt-win-launcher-${digest}.cjs`);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, WINDOWS_LAUNCHER_SOURCE, { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch {}
  }
  return file;
}

export function materializeWindowsLaunchPayload({ command, args = [], env = {}, shell = false, stdinRelay = "", dir = os.tmpdir() }) {
  const payload = {
    command: String(command ?? ""),
    args: Array.isArray(args) ? args.map((a) => String(a)) : [],
    env: Object.fromEntries(Object.entries(env ?? {}).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])),
    shell: Boolean(shell),
    ...(stdinRelay ? { stdinRelay: String(stdinRelay) } : {}),
  };
  const json = JSON.stringify(payload);
  const digest = createHash("sha256").update(json).digest("hex").slice(0, 24);
  // Keep launcher + payload in the task cwd: on Windows the sandbox account
  // cannot traverse a user profile to reach %LOCALAPPDATA%\\Temp, while the
  // cwd's allowWrite grant makes these two short-lived files readable.
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `.facet-srt-win-payload-${digest}.json`);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, json, { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch {}
  }
  return { launcherPath: ensureWindowsLauncher(dir), payloadPath: file };
}

export function buildSandboxSpawnSpec({
  command,
  args = [],
  env = {},
  cwd,
  boundary = {},
  home = os.homedir(),
  platform = process.platform,
  sandboxExecPath = "/usr/bin/sandbox-exec", // deprecated; kept for API compatibility
  srtCliPath = undefined,
  srtNodePath = undefined,
  allowedDomains = [],
  allowOsSandbox = true,
  requireOsSandbox = false,
  enableWeakerNestedSandbox = false,
  directNetwork = false,
  linuxDependenciesAvailable = undefined,
} = {}) {
  const policy = compileSandboxPolicy(boundary, {
    cwd,
    home,
    platform,
    sandboxExecPath,
    srtCliPath,
    srtNodePath,
    allowedDomains,
    allowOsSandbox,
    requireOsSandbox,
    enableWeakerNestedSandbox,
    directNetwork,
    linuxDependenciesAvailable,
  });
  const safeCwd = assertSandboxCwd(cwd, policy);
  const useOs = Boolean(policy.osSandbox.profile && policy.osSandbox.command && policy.osSandbox.settings);
  let finalCommand;
  let finalArgs;
  let finalEnv = env;
  if (useOs) {
    const settingsPath = materializeSrtSettings(policy.osSandbox.settings);
    policy.osSandbox.settingsPath = settingsPath;
    finalCommand = policy.osSandbox.node || process.execPath;
    if (platform === "win32") {
      // argv mode on Windows goes through cmd.exe with POSIX single-quoted
      // args (broken for absolute paths); `-c` takes a Windows-quoted
      // command line verbatim. srt-win also seals the child environment to
      // the sandbox account profile, so run through a temp Node launcher
      // that applies the filtered env payload before spawning the agent.
      const commandText = String(command ?? "");
      const relayPath = path.join(safeCwd, `.facet-srt-win-stdin-${process.pid}-${randomBytes(6).toString("hex")}.relay`);
      const launch = materializeWindowsLaunchPayload({
        command,
        args,
        env: finalEnv,
        shell: /\.(cmd|bat)$/i.test(commandText),
        stdinRelay: relayPath,
        dir: safeCwd,
      });
      finalArgs = [
        ensureWindowsHostBridge(),
        relayPath,
        policy.osSandbox.command,
        "--settings",
        settingsPath,
        "-c",
        buildWindowsCmdLine(policy.osSandbox.node || process.execPath, [launch.launcherPath, launch.payloadPath]),
      ];
    } else if (platform === "darwin" && policy.osSandbox.directNetwork) {
      const launcherPath = fileURLToPath(new URL("./srt-fs-only-launcher.mjs", import.meta.url));
      finalCommand = policy.osSandbox.node || process.execPath;
      finalArgs = [
        launcherPath,
        "--settings",
        settingsPath,
        "--",
        command,
        ...(Array.isArray(args) ? args : []),
      ];
    } else {
      finalArgs = [
        policy.osSandbox.command,
        "--settings",
        settingsPath,
        "--",
        command,
        ...(Array.isArray(args) ? args : []),
      ];
    }
    // srt defaults TMPDIR to /tmp/claude, which it does not create; point it at
    // the real host temp dir we already granted in allowWrite (POSIX only —
    // srt-win deletes TMPDIR from the child env). Node's fetch ignores
    // HTTP(S)_PROXY unless NODE_USE_ENV_PROXY=1; srt sets it on macOS/Windows
    // but not Linux, so set it here for every srt child.
    if (platform !== "win32" && !finalEnv.CLAUDE_CODE_TMPDIR && !finalEnv.CLAUDE_TMPDIR) {
      finalEnv = { ...finalEnv, CLAUDE_CODE_TMPDIR: realOrResolved(os.tmpdir()) };
    }
    if (!finalEnv.NODE_USE_ENV_PROXY) {
      finalEnv = { ...finalEnv, NODE_USE_ENV_PROXY: "1" };
    }
  } else {
    finalCommand = command;
    finalArgs = [...(Array.isArray(args) ? args : [])];
  }
  const enforcement = {
    schema: SANDBOX_ENFORCEMENT_SCHEMA,
    workspaceWrites: useOs ? "os-sandbox" : "process-cwd",
    hostWrites: useOs ? "os-sandbox" : "policy-only",
    secrets: policy.envPolicy.mode === "by-reference" ? "env-allowlist" : "inherit",
    network: useOs
      ? (policy.osSandbox.directNetwork ? "srt-filesystem-only-unrestricted-network" : "srt-proxy-allowlist")
      : "declared-allowlist-audit-only",
    reads: useOs ? "srt-deny-read" : "unrestricted",
    backend: policy.osSandbox.backend,
    srtVersion: policy.osSandbox.version ?? null,
    enableWeakerNestedSandbox: Boolean(policy.osSandbox.enableWeakerNestedSandbox),
    osSandboxRequired: policy.osSandbox.required,
    cwd: safeCwd,
    writeRoots: policy.writeRoots,
    writeDenies: policy.writeDenies,
    writeReAllows: policy.writeReAllows,
    readDenies: policy.readDenies,
    networkAllowlist: policy.network.allowlist,
    secretRefs: policy.envPolicy.secretRefs,
  };
  return {
    command: finalCommand,
    args: finalArgs,
    env: finalEnv,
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
    reads: enforcement.reads ?? null,
    backend: enforcement.backend ?? null,
    srtVersion: enforcement.srtVersion ?? null,
  };
}
