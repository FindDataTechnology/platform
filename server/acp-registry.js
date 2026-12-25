// ── ACP Registry: plug dozens of ACP harnesses into Facet ───────────────────
//
// The official Agent Client Protocol registry
// (https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json) lists
// every published ACP agent plus how it distributes itself: a binary archive
// (or direct executable) per platform, an npx package, or a uvx package.
//
// Facet keeps a bundled snapshot so the picker works offline on first boot and
// caches a fresh copy under <dataRoot>/acp-chat/acp-registry.json after an
// explicit refresh. A registry entry becomes runnable in one of three ways:
//   binary  — downloaded into the local ACP runtime dir, sha256-verified and
//             extracted on demand (same model as stablyai/orca);
//   npx     — launched lazily by `npx -y <package>` when npx is on PATH;
//   uvx     — launched lazily by `uvx <package>` when uvx is on PATH.
//
// Nothing here knows about catalog ids (claude-code, codex, …): acp-chat.js and
// acp-local-harnesses.js merge the two sources and map catalog ids to their
// registry entry with the explicit table below.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const ACP_REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const SNAPSHOT_PATH = new URL("./acp-registry-snapshot.json", import.meta.url);

// Curated harness catalog ids that have an entry in the official registry.
// Keep this small and explicit: a catalog id that also publishes an ACP build
// is ONE harness in the picker, not two near-duplicates.
export const CATALOG_TO_REGISTRY_ID = Object.freeze({
  "claude-code": "claude-acp",
  codex: "codex-acp",
  opencode: "opencode",
  "gemini-cli": "gemini",
  qwen: "qwen-code",
  qoder: "qoder",
  pi: "pi-acp",
  kimi: "kimi",
});

export const REGISTRY_TO_CATALOG_ID = Object.freeze(
  Object.fromEntries(
    Object.entries(CATALOG_TO_REGISTRY_ID).map(([catalogId, registryId]) => [registryId, catalogId]),
  ),
);

// Registry aliases that point at the same harness as another registry entry.
const REGISTRY_ID_ALIASES = Object.freeze({
  "opencode-v2": "opencode",
  "claude-acp": "claude-code",
  "codex-acp": "codex",
  "gemini": "gemini-cli",
  "qwen-code": "qwen",
  "pi-acp": "pi",
});

const MEMO = new Map();

function registryError(code, message) {
  return Object.assign(new Error(message), { code });
}

function parseRegistryJson(raw) {
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!value || typeof value !== "object" || !Array.isArray(value.agents)) {
    throw registryError("REGISTRY_INVALID", "ACP Registry 返回格式缺少 agents 数组");
  }
  const agents = value.agents.filter(
    (agent) =>
      agent &&
      typeof agent === "object" &&
      typeof agent.id === "string" &&
      agent.id &&
      typeof agent.version === "string" &&
      agent.distribution &&
      typeof agent.distribution === "object",
  );
  return { version: typeof value.version === "string" ? value.version : null, agents };
}

let snapshotCache = null;
function snapshotState() {
  if (!snapshotCache) {
    try {
      snapshotCache = parseRegistryJson(fs.readFileSync(SNAPSHOT_PATH, "utf8"));
    } catch {
      snapshotCache = { version: null, agents: [] };
    }
  }
  return snapshotCache;
}

export function registryCachePath(dataRoot) {
  const root = dataRoot || process.env.FACET_DATA_ROOT || path.resolve("data");
  return path.join(root, "acp-chat", "acp-registry.json");
}

/**
 * Current registry without touching the network. Order: fresh cache written by
 * refreshAcpRegistry() → bundled snapshot. `stale` tells callers the cache is
 * older than 12h so they can offer a refresh; it never blocks listing.
 */
export function loadAcpRegistry({ dataRoot, now = Date.now() } = {}) {
  const cacheFile = registryCachePath(dataRoot);
  let state = null;
  let source = "snapshot";
  let updatedAt = null;
  try {
    const stat = fs.statSync(cacheFile);
    const memo = MEMO.get(cacheFile);
    let cached = memo && memo.mtimeMs === stat.mtimeMs ? memo.state : null;
    if (!cached) {
      cached = parseRegistryJson(fs.readFileSync(cacheFile, "utf8"));
      MEMO.set(cacheFile, { mtimeMs: stat.mtimeMs, state: cached });
    }
    state = cached;
    source = "cache";
    updatedAt = Number.isFinite(cached.fetchedAt) ? cached.fetchedAt : stat.mtimeMs;
  } catch {
    state = null;
  }
  if (!state) {
    state = snapshotState();
  }
  const stale = source !== "cache" || !updatedAt || now - updatedAt > 12 * 60 * 60 * 1000;
  return {
    version: state.version,
    agents: state.agents,
    source,
    updatedAt: updatedAt ? new Date(updatedAt).toISOString() : null,
    stale,
  };
}

/** Fetch the live registry and atomically replace the on-disk cache. */
export async function refreshAcpRegistry({
  dataRoot,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10_000,
  now = Date.now(),
} = {}) {
  if (typeof fetchImpl !== "function") throw registryError("REGISTRY_UNAVAILABLE", "当前 Node 环境没有 fetch");
  const response = await fetchImpl(ACP_REGISTRY_URL, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: "application/json", "user-agent": "facet-acp-registry/1" },
  });
  if (!response.ok) {
    throw registryError("REGISTRY_HTTP", `ACP Registry 请求失败（HTTP ${response.status}）`);
  }
  const parsed = parseRegistryJson(await response.json());
  const cacheFile = registryCachePath(dataRoot);
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  const payload = { ...parsed, fetchedAt: now };
  const tmp = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
  fs.renameSync(tmp, cacheFile);
  MEMO.delete(cacheFile);
  return {
    version: parsed.version,
    agents: parsed.agents,
    source: "network",
    updatedAt: new Date(now).toISOString(),
    stale: false,
  };
}

/** Find a registry entry by registry id, catalog id or alias. */
export function registryEntryFor(harnessId, { dataRoot } = {}) {
  const raw = String(harnessId ?? "").trim();
  if (!raw) return null;
  const { agents } = loadAcpRegistry({ dataRoot });
  const direct = agents.find((agent) => agent.id === raw);
  if (direct) return direct;
  const mapped = CATALOG_TO_REGISTRY_ID[raw] ?? REGISTRY_ID_ALIASES[raw];
  if (mapped) return agents.find((agent) => agent.id === mapped) ?? null;
  return null;
}

/** Registry id whose listing supplies the install/launch for a catalog harness. */
export function registryIdForCatalogHarness(catalogId) {
  return CATALOG_TO_REGISTRY_ID[catalogId] ?? null;
}

/** Host key the registry uses, e.g. `darwin-aarch64` / `linux-x86_64`. */
export function acpRegistryTargetKey(platform = process.platform, arch = process.arch) {
  const cpu = arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : null;
  const osName =
    platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : platform === "win32" ? "windows" : null;
  return cpu && osName ? `${osName}-${cpu}` : null;
}

export function acpRuntimeRoot(override) {
  return override || process.env.FACET_ACP_RUNTIME_DIR || path.join(os.homedir(), ".facet", "acp-agents");
}

function whichSync(binary, pathEnv = process.env.PATH ?? "") {
  for (const dir of String(pathEnv).split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binary);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

function releaseMember(cmd) {
  const raw = String(cmd ?? "").trim();
  if (!raw) return null;
  const segments = raw.replace(/^\.[\\/]/, "").split(/[\\/]/);
  if (!segments.length || segments.some((segment) => !segment || segment === "." || segment === ".." || segment.includes(":"))) {
    return null;
  }
  return segments.join("/");
}

/** Find an already-extracted binary for this entry, newest installed version first. */
export function installedRegistryBinary(entry, { runtimeDir, targetKey = acpRegistryTargetKey() } = {}) {
  const target = entry?.distribution?.binary?.[targetKey];
  const member = releaseMember(target?.cmd);
  if (!target || !member) return null;
  const root = acpRuntimeRoot(runtimeDir);
  const agentRoot = path.join(root, entry.id);
  const candidates = [];
  try {
    for (const name of fs.readdirSync(agentRoot)) {
      if (name.startsWith(".") || name.endsWith(".tmp") || name.endsWith(".lock")) continue;
      candidates.push(name);
    }
  } catch {
    return null;
  }
  candidates.sort((a, b) => String(b).localeCompare(String(a), undefined, { numeric: true }));
  for (const version of candidates) {
    const full = path.join(agentRoot, version, ...member.split("/"));
    try {
      fs.accessSync(full, fs.constants.X_OK);
      return { path: full, version, dir: path.join(agentRoot, version), target };
    } catch {
      /* try older */
    }
  }
  return null;
}

function archiveFormat(url) {
  let pathname = "";
  try {
    pathname = new URL(url).pathname.toLowerCase();
  } catch {
    return null;
  }
  if (pathname.endsWith(".tar.gz") || pathname.endsWith(".tgz")) return "tar.gz";
  if (pathname.endsWith(".tar.bz2") || pathname.endsWith(".tbz2")) return "tar.bz2";
  if (pathname.endsWith(".zip")) return "zip";
  if (pathname.endsWith("/") || !/\.[a-z0-9]{1,5}$/.test(pathname)) return "direct";
  return null;
}

/**
 * How this registry entry can launch on this host right now. Never throws:
 * missing platforms/distributions come back as honest `unavailable` rows.
 */
export function resolveRegistryLaunch(
  entry,
  {
    runtimeDir,
    targetKey = acpRegistryTargetKey(),
    pathEnv = process.env.PATH ?? "",
    platform = process.platform,
    arch = process.arch,
  } = {},
) {
  if (!entry) {
    return { installed: false, installable: false, kind: "unavailable", reason: "registry 中没有该 harness" };
  }
  const key = targetKey ?? acpRegistryTargetKey(platform, arch);
  const binary = entry.distribution?.binary?.[key] ?? null;
  const npx = entry.distribution?.npx ?? null;
  const uvx = entry.distribution?.uvx ?? null;

  if (binary) {
    const found = installedRegistryBinary(entry, { runtimeDir, targetKey: key });
    if (found) {
      return {
        installed: true,
        installable: false,
        kind: "binary",
        transport: "binary",
        command: found.path,
        args: [...(found.target.args ?? [])],
        env: { ...(found.target.env ?? {}) },
        version: found.version || entry.version,
        targetKey: key,
      };
    }
  }

  // An existing npx/uvx launcher can fetch its package on first spawn, so the
  // harness is runnable without a separate install step. Prefer npx/uvx over a
  // binary archive when both exist: no archive download or extraction needed.
  if (npx?.package) {
    const npxBin = whichSync(platform === "win32" ? "npx.cmd" : "npx", pathEnv);
    if (npxBin) {
      return {
        installed: true,
        installable: false,
        kind: "npx",
        transport: "npx",
        command: npxBin,
        args: ["-y", String(npx.package), ...(Array.isArray(npx.args) ? npx.args : [])],
        env: { ...(npx.env ?? {}) },
        version: entry.version,
        targetKey: key,
      };
    }
  }
  if (uvx?.package) {
    const uvxBin = whichSync("uvx", pathEnv);
    if (uvxBin) {
      return {
        installed: true,
        installable: false,
        kind: "uvx",
        transport: "uvx",
        command: uvxBin,
        args: [String(uvx.package), ...(Array.isArray(uvx.args) ? uvx.args : [])],
        env: { ...(uvx.env ?? {}) },
        version: entry.version,
        targetKey: key,
      };
    }
  }

  if (binary?.archive && releaseMember(binary.cmd)) {
    const format = archiveFormat(binary.archive);
    return {
      installed: false,
      installable: Boolean(format),
      kind: "binary",
      transport: "binary",
      version: entry.version,
      targetKey: key,
      reason: format ? "尚未安装（首次安装会下载并校验官方构建）" : "官方归档格式暂不支持",
    };
  }
  if (npx?.package && !whichSync(platform === "win32" ? "npx.cmd" : "npx", pathEnv)) {
    return {
      installed: false,
      installable: false,
      kind: "npx",
      transport: "npx",
      version: entry.version,
      targetKey: key,
      reason: "需要本机可用 npx",
    };
  }
  if (uvx?.package && !whichSync("uvx", pathEnv)) {
    return {
      installed: false,
      installable: false,
      kind: "uvx",
      transport: "uvx",
      version: entry.version,
      targetKey: key,
      reason: "需要本机可用 uvx",
    };
  }
  return {
    installed: false,
    installable: false,
    kind: "unavailable",
    transport: null,
    version: entry.version,
    targetKey: key,
    reason: "该 harness 未发布当前平台的 ACP 构建",
  };
}

async function fetchChecksum(archiveUrl, fetchImpl, timeoutMs) {
  try {
    const response = await fetchImpl(`${archiveUrl}.sha256`, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const value = (await response.text()).trim().split(/\s+/)[0]?.toLowerCase();
    return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

async function sha256File(file) {
  const hash = crypto.createHash("sha256");
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest("hex");
}

function runExtract(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => reject(registryError("EXTRACT_FAILED", `解压失败：${error.message}`)));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(registryError("EXTRACT_FAILED", `解压失败（${command} ${args.join(" ")}，exit ${code}）：${stderr.slice(0, 300)}`));
    });
  });
}

function safeRemove(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

/**
 * Install a registry entry's binary for this host. npx/uvx entries are already
 * runnable and return `alreadyInstalled: true`. Binary archives are streamed
 * to a temp file, sha256-verified, extracted, then atomically moved into place.
 */
export async function installRegistryHarness(
  registryId,
  {
    dataRoot,
    runtimeDir,
    targetKey = acpRegistryTargetKey(),
    fetchImpl = globalThis.fetch,
    timeoutMs = 120_000,
    now = Date.now(),
  } = {},
) {
  const entry = registryEntryFor(registryId, { dataRoot });
  if (!entry) throw registryError("HARNESS_NOT_IN_REGISTRY", `ACP Registry 中没有 ${registryId}`);
  const before = resolveRegistryLaunch(entry, { runtimeDir, targetKey });
  if (before.installed) {
    return { ...before, alreadyInstalled: true };
  }
  const target = entry.distribution?.binary?.[targetKey];
  if (!target) {
    throw registryError("HARNESS_PLATFORM_UNSUPPORTED", `${entry.name || entry.id} 未发布当前平台的安装包（${before.reason || targetKey}）`);
  }
  const member = releaseMember(target.cmd);
  const format = archiveFormat(target.archive);
  if (!member || !format) throw registryError("HARNESS_ARCHIVE_UNSUPPORTED", "官方安装包路径或格式无法安全解析");
  let archiveUrl;
  try {
    archiveUrl = new URL(target.archive);
  } catch {
    throw registryError("HARNESS_ARCHIVE_UNSUPPORTED", "官方安装包地址无效");
  }
  if (archiveUrl.protocol !== "https:") throw registryError("HARNESS_ARCHIVE_UNSUPPORTED", "官方安装包地址必须是 https");
  if (typeof fetchImpl !== "function") throw registryError("HARNESS_ARCHIVE_UNSUPPORTED", "当前环境缺少 fetch");

  const root = acpRuntimeRoot(runtimeDir);
  const versionDir = path.join(root, entry.id, entry.version);
  const finalCommand = path.join(versionDir, ...member.split("/"));
  if (fs.existsSync(finalCommand)) {
    return {
      installed: true,
      installable: false,
      kind: "binary",
      transport: "binary",
      command: finalCommand,
      args: [...(target.args ?? [])],
      env: { ...(target.env ?? {}) },
      version: entry.version,
      targetKey,
      alreadyInstalled: true,
    };
  }

  fs.mkdirSync(path.join(root, entry.id), { recursive: true });
  const stamp = `${process.pid}-${now}-${crypto.randomBytes(3).toString("hex")}`;
  const tmpArchive = path.join(root, entry.id, `.download-${stamp}`);
  const tmpDir = path.join(root, entry.id, `.extract-${stamp}`);
  try {
    const response = await fetchImpl(archiveUrl.href, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": "facet-acp-registry/1" },
    });
    if (!response.ok || !response.body) {
      throw registryError("HARNESS_DOWNLOAD_FAILED", `下载失败（HTTP ${response.status}）`);
    }
    fs.mkdirSync(path.dirname(tmpArchive), { recursive: true });
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(tmpArchive));
    const expected = String(target.sha256 ?? (await fetchChecksum(archiveUrl.href, fetchImpl, Math.min(timeoutMs, 15_000))) ?? "").toLowerCase();
    const actual = await sha256File(tmpArchive);
    const checksumVerified = /^[a-f0-9]{64}$/.test(expected);
    if (checksumVerified && actual !== expected) {
      throw registryError("HARNESS_CHECKSUM_MISMATCH", `sha256 校验失败：期望 ${expected.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…`);
    }
    // Match Orca's managed-runtime behavior: some official publishers (e.g.
    // Corust, Cursor) do not publish checksums. Still download and install on
    // explicit user action, record the computed digest, and report it as
    // unverified instead of hiding the harness from the picker.
    if (!checksumVerified) {
      try {
        console.warn(`[acp-registry] ${entry.id}@${entry.version} publishes no sha256; installed unverified build ${actual}`);
      } catch {
        /* logger best effort */
      }
    }

    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    if (format === "tar.gz") await runExtract("tar", ["-xzf", tmpArchive, "-C", tmpDir]);
    else if (format === "tar.bz2") await runExtract("tar", ["-xjf", tmpArchive, "-C", tmpDir]);
    else if (format === "zip") await runExtract("unzip", ["-q", "-o", tmpArchive, "-d", tmpDir]);
    else {
      const direct = path.join(tmpDir, ...member.split("/"));
      fs.mkdirSync(path.dirname(direct), { recursive: true });
      fs.copyFileSync(tmpArchive, direct);
    }
    const extracted = path.join(tmpDir, ...member.split("/"));
    if (!fs.existsSync(extracted)) {
      throw registryError("HARNESS_EXTRACT_MISSING", `安装包内未找到声明的启动文件 ${target.cmd}`);
    }
    fs.chmodSync(extracted, 0o755);
    fs.rmSync(versionDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(versionDir), { recursive: true });
    fs.renameSync(tmpDir, versionDir);
    fs.chmodSync(finalCommand, 0o755);
    safeRemove(tmpArchive);
    return {
      installed: true,
      installable: false,
      kind: "binary",
      transport: "binary",
      command: finalCommand,
      args: [...(target.args ?? [])],
      env: { ...(target.env ?? {}) },
      version: entry.version,
      targetKey,
      sha256: actual,
      checksumVerified,
      alreadyInstalled: false,
    };
  } catch (error) {
    safeRemove(tmpArchive);
    safeRemove(tmpDir);
    throw error;
  }
}

/** Public-safe registry row for the picker; no filesystem paths leak. */
export function registryPickerRow(entry, { runtimeDir, targetKey, dataRoot } = {}) {
  const launch = resolveRegistryLaunch(entry, { runtimeDir, targetKey });
  const target = entry.distribution?.binary?.[targetKey ?? acpRegistryTargetKey()];
  return {
    id: entry.id,
    label: entry.name || entry.id,
    description: entry.description || "",
    version: entry.version,
    registryVersion: entry.version,
    repository: entry.repository || null,
    website: entry.website || null,
    license: entry.license || null,
    authors: Array.isArray(entry.authors) ? entry.authors : [],
    transport: launch.transport || null,
    installState: launch.installed ? "ready" : launch.installable ? "needs-install" : "unavailable",
    installed: launch.installed,
    installable: launch.installable,
    installReason: launch.reason || null,
    archiveTarget: Boolean(target),
    source: "acp-registry",
  };
}