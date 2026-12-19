// Local macOS sandbox backend: Seatbelt profiles via /usr/bin/sandbox-exec.
// Implements the SandboxBackend / SandboxHandle contract (openspec: acp-sandbox 1.2).
//
// Shape proven on this machine against node 26 (each clause is load-bearing):
// - `deny default` alone aborts node at startup; `(allow process*) (allow sysctl*)`
//   plus global `file-read-metadata` is what node/V8 needs to boot.
// - sandbox-exec injects through `/private/tmp/.sboxlib_*` (loads it) and copies
//   the binary under `/private/tmp/.sboxcache_*` — without those prefixes every
//   exec dies at dyld with "Library not loaded: /tmp/.sboxlib_*".
// - Seatbelt matches *resolved* paths: a workspace under `/var/folders/...`
//   (os.tmpdir()) must be listed as its `/private/var/folders/...` realpath or
//   every file op is EPERM.
// - A broad `/private/var` read/write root would re-open the whole tmp tree
//   (that silently made "outside write denied" pass), so reads are narrowed to
//   the system dirs node itself touches.

import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync, existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  SandboxBackend,
  SandboxHandle,
  normalizeSandboxSpec,
  assertSandboxSpec,
} from "./sandbox-contract.js";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** Read-only system roots the toolchain (node, dyld, SDKs) needs. */
export const SYSTEM_READ_SUBPATHS = Object.freeze([
  "/usr", "/bin", "/sbin", "/System", "/Library", "/opt",
  "/private/etc", "/private/var/db", "/private/var/run", "/private/var/select",
  "/dev", "/cores",
]);

/** User-relative paths that hold credentials; denied above any broad read root. */
export const SENSITIVE_USER_SUBPATHS = Object.freeze([
  "/.ssh", "/.aws", "/.gnupg", "/.kube", "/.docker", "/.npmrc", "/.netrc", "/.config/gcloud", "/.config/gh",
]);

/** sandbox-exec's own injection prefixes (read: .sboxlib/.sboxcache, write: cache). */
const SBOX_PREFIXES = Object.freeze(["/private/tmp/.sbox", "/tmp/.sbox"]);

const q = (s) => `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
const re = (s) => `#"^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`;
const dedup = (xs) => [...new Set(xs)];

/**
 * Build a Seatbelt (SBPL) profile from a normalized SandboxSpec.
 * Pure: no fs/spawn. `home`, `workspacePaths` and `tmpDir` are injectable for tests.
 */
export function buildSeatbeltProfile(spec, {
  home = process.env.HOME || "",
  workspacePaths = [spec.workspace.hostPath],
  tmpDir = null,
} = {}) {
  const readPaths = dedup([...SYSTEM_READ_SUBPATHS, ...workspacePaths]);
  const writePaths = dedup([...(tmpDir ? [tmpDir, realOr(tmpDir)] : []), ...workspacePaths]);

  const lines = [
    "(version 1)",
    "(deny default)",
    "(allow process*)",
    "(allow signal (target self))",
    "(allow sysctl*)",
    "(allow file-read-metadata)",
    "(allow file-map-executable)",
    "(allow file-read*",
    ...readPaths.map((p) => `  (subpath ${q(p)})`),
    ...SBOX_PREFIXES.map((p) => `  (regex ${re(p)})`),
    `  (literal "/"))`,
  ];
  if (home) {
    lines.push(
      "(deny file-read*",
      ...SENSITIVE_USER_SUBPATHS.map((p) => `  (subpath ${q(home + p)})`),
      ")",
    );
  }
  lines.push(
    "(allow file-write*",
    ...writePaths.map((p) => `  (subpath ${q(p)})`),
    ...SBOX_PREFIXES.map((p) => `  (regex ${re(p + "cache")})`),
    '  (subpath "/dev"))',
    // Network: deny-all. Seatbelt cannot express host:port allowlists; design D3
    // routes those through a proxy this backend does not ship, so status() says
    // "unsupported-on-local" rather than pretending the allowlist holds.
    "(deny network*)",
  );
  return lines.join("\n");
}

function realOr(p) {
  try { return realpathSync(p); } catch { return p; }
}

export class LocalSandboxHandle extends SandboxHandle {
  #spec;
  #proc = null;
  #spawned = false;
  #tmpDir = null;
  #profileDir = null;

  constructor(spec) {
    super();
    this.#spec = spec;
  }

  /** Spawn `argv` inside the sandbox; returns the child process as duplex stdio. */
  exec(argv, { cwd, env } = {}) {
    const workspace = this.#spec.workspace.hostPath;
    this.#tmpDir = mkdtempSync(join(tmpdir(), "sbx-tmp-"));
    this.#profileDir = mkdtempSync(join(tmpdir(), "sbx-profile-"));
    const profilePath = join(this.#profileDir, "profile.sb");
    writeFileSync(profilePath, buildSeatbeltProfile(this.#spec, {
      workspacePaths: dedup([workspace, realOr(workspace)]),
      tmpDir: this.#tmpDir,
    }), "utf8");

    // env whitelist: only spec.env names are forwarded from the host environment;
    // the caller's explicit env always wins (same semantics as child_process).
    const whitelisted = {};
    for (const name of this.#spec.env) {
      if (process.env[name] !== undefined) whitelisted[name] = process.env[name];
    }
    this.#spawned = true;
    this.#proc = spawn(SANDBOX_EXEC, ["-f", profilePath, ...argv], {
      cwd: cwd || workspace,
      env: { ...whitelisted, ...env, TMPDIR: this.#tmpDir },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.#proc.once("exit", () => this.#cleanup());
    this.#proc.once("error", () => this.#cleanup());
    return this.#proc;
  }

  async status() {
    const proc = this.#proc;
    let state = "unknown";
    if (proc) state = proc.exitCode === null && proc.signalCode === null ? "running" : "exited";
    else if (this.#spawned) state = "exited";
    return {
      state,
      limits: { ...this.#spec.resources },
      violations: [],
      // Honest report: the local profile carries file boundaries + deny-all
      // network; a requested host allowlist is NOT enforced by this backend.
      networkAllowlist: this.#spec.network.allow.length ? "unsupported-on-local" : "none-requested",
    };
  }

  async destroy() {
    const proc = this.#proc;
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      proc.kill("SIGTERM");
      await new Promise((resolve) => {
        const t = setTimeout(() => { proc.kill("SIGKILL"); resolve(); }, 1000);
        proc.once("exit", () => { clearTimeout(t); resolve(); });
      });
    }
    this.#proc = null;
    this.#cleanup();
  }

  #cleanup() {
    for (const dir of [this.#profileDir, this.#tmpDir]) {
      if (!dir) continue;
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
    this.#profileDir = null;
    this.#tmpDir = null;
  }
}

export class LocalSandboxBackend extends SandboxBackend {
  #sandboxExec;
  #platform;

  /** `sandboxExec` / `platform` are injectable so the fail-loud paths are testable anywhere. */
  constructor({ sandboxExec = SANDBOX_EXEC, platform = process.platform } = {}) {
    super();
    this.#sandboxExec = sandboxExec;
    this.#platform = platform;
  }

  async create(spec, { sessionId } = {}) {
    const norm = normalizeSandboxSpec(spec);
    assertSandboxSpec(norm);

    // Fail loud, never fall back to an un-sandboxed spawn (design D5).
    if (this.#platform !== "darwin") {
      throw new Error(`local sandbox backend requires darwin/Seatbelt, got platform=${this.#platform}`);
    }
    if (!existsSync(this.#sandboxExec)) {
      throw new Error(`Seatbelt unavailable: ${this.#sandboxExec} not found (fail-loud, no unsandboxed fallback)`);
    }
    if (!existsSync(norm.workspace.hostPath)) {
      throw new Error(`workspace.hostPath does not exist: ${norm.workspace.hostPath}`);
    }
    return new LocalSandboxHandle(norm);
  }
}
