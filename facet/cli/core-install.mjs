// ── Facet Core bridge installation ───────────────────────────────────────────
//
// Registers the local stdio MCP server (`facet core mcp`) in a harness's own
// MCP config. No network, no broker, no caller key: the bridge runs the same
// local facet CLI and reads/writes the same local stores.
//
// Supported targets for MCP config write:
//   claude-code  ~/.claude.json (user)  |  <project>/.mcp.json (project)
//   cursor       ~/.cursor/mcp.json     |  <project>/.cursor/mcp.json
//   gemini-cli   ~/.gemini/settings.json
//   qwen         ~/.qwen/settings.json
//   codex        ~/.codex/config.toml
// ACP sessions (`facet chat` / `facet work`) inject the same local stdio row
// into `session/new.mcpServers` for every ACP harness that has a known wire
// transport (claude / acp / codex / doubao; see coreAcpStdioRow and packMcpPlan).
// Harnesses without MCP support keep the Bash/CLI fallback: installed pack
// skills call `facet core call ...`.
//
// Secrets do not ride in the MCP entry: the row/config only carries
// FACET_CORE_ENV_FILE pointing at a 0600 JSON file under the Facet home. That
// file holds the allowlisted CORE_ENV_KEYS snapshot; `facet core mcp` loads it
// before touching stores. `facet core install` and the ACP session entry paths
// refresh the file, so the row never grows a copy of the env values.

import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const CORE_MCP_NAME = "facet-core";
export const CORE_MCP_TARGETS = ["claude-code", "cursor", "gemini-cli", "qwen", "codex"];

// Exact allowlist of env names the local Facet Core needs. Deliberately NOT a
// broad prefix sweep: API keys / tokens stay out of harness MCP configs.
export const CORE_ENV_KEYS = [
  "FACET_HOME",
  "FACET_ROOT",
  "FACET_DATA_DIR",
  "FACET_PACKS_DIR",
  "FACET_PROFILES_DIR",
  "FACET_WORK_STORE_URL",
  "FACET_WORK_SPACE",
  "FACET_WORK_NODE",
  "FACET_WORK_PROJECTS",
  "FACET_WORK_TOOL_ENDPOINT",
  "FACET_WORK_TOOL_NAME",
  "FACET_WORK_TOOL_CAPABILITIES",
  "FACET_AGENT_MSG_DATABASE_URL",
  "FACET_AGENT_MSG_PG_URL",
  "FACET_AGENT_MSG_PG_DATABASE",
  "FACET_AGENT_MSG_ACTOR",
  "FACET_PG_URI",
  "FACET_PG_URL",
  "FACET_NARRATIVE_DATABASE_URL",
  "FACET_NARRATIVE_READER",
  "FACET_COLLAB_TENANT_ID",
  "PLATFORM_DATA_DIR",
  "PLATFORM_PG_URI",
  "PLATFORM_PG_URL",
  "TIDE_PG_URI",
  "TIDE_PG_HOST",
  "TIDE_PG_PORT",
  "TIDE_PG_USER",
  "TIDE_PG_DATABASE",
  "TIDE_PG_PASSWORD",
  "TIDE_DB",
  "TIDE_DB_PATH",
  "TIDE_HOME",
  "TIDE_REPO",
  "TIDE_CHANGE_DB",
  "STEWARD_DUTY_REPORT_DIR",
  "FACET_CORE_TOOL_TIMEOUT_MS",
];

export function snapshotCoreEnv(env = process.env) {
  const out = {};
  for (const key of CORE_ENV_KEYS) {
    const value = env?.[key];
    if (typeof value === "string" && value.length > 0) out[key] = value;
  }
  return out;
}

export const CORE_ENV_FILE_SCHEMA = "facet-core-env/1";

/** Where the 0600 Core env snapshot lives: <home>/.facet/core-env.json. */
export function coreEnvFilePath({ home = os.homedir() } = {}) {
  return path.join(home || os.homedir(), ".facet", "core-env.json");
}

function readExistingCoreEnvSnapshotSync(target) {
  try {
    const doc = JSON.parse(fsSync.readFileSync(target, "utf8"));
    const raw = doc && typeof doc === "object" && doc.env && typeof doc.env === "object" ? doc.env : doc;
    return snapshotCoreEnv(raw);
  } catch {
    return {};
  }
}

/**
 * Write (atomically, 0600) the allowlisted Core env snapshot. Returns the file
 * path and the key NAMES only — values never leave the file.
 *
 * `preserveMissing` is for automatic refresh at session entry: a process whose
 * own env carries only a subset of keys (e.g. a fleet-spawned `facet chat`)
 * must not erase the rest of the snapshot. Explicit `facet core install` keeps
 * replace semantics (opt out by leaving it false).
 */
export async function writeCoreEnvFile({ env = process.env, home = os.homedir(), file = null, preserveMissing = false } = {}) {
  const target = file || coreEnvFilePath({ env, home });
  const snapshot = preserveMissing
    ? { ...readExistingCoreEnvSnapshotSync(target), ...snapshotCoreEnv(env) }
    : snapshotCoreEnv(env);
  const text = JSON.stringify({ schema: CORE_ENV_FILE_SCHEMA, env: snapshot }, null, 2) + "\n";
  let existing = null;
  try { existing = await fs.readFile(target, "utf8"); } catch (err) { if (err?.code !== "ENOENT") throw err; }
  let written = false;
  if (existing !== text) {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, text, { encoding: "utf8", mode: 0o600 });
    await fs.chmod(tmp, 0o600);
    await fs.rename(tmp, target);
    written = true;
  } else {
    try { await fs.chmod(target, 0o600); } catch { /* best-effort */ }
  }
  return { file: target, keys: Object.keys(snapshot), written };
}

/** Read the allowlisted snapshot. Unknown keys / non-string values are dropped. */
export async function readCoreEnvFile(file) {
  const target = typeof file === "string" ? file.trim() : "";
  if (!target) return {};
  const text = await fs.readFile(target, "utf8");
  const doc = JSON.parse(text);
  const raw = doc && typeof doc === "object" && doc.env && typeof doc.env === "object" ? doc.env : doc;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("core env file must be a JSON object");
  const out = {};
  for (const key of CORE_ENV_KEYS) {
    const value = raw[key];
    if (typeof value === "string" && value.length > 0) out[key] = value;
  }
  return out;
}

/** Merge FACET_CORE_ENV_FILE into env without overwriting explicit values. */
export async function loadCoreEnvFileIntoEnv(env = process.env, file = env?.FACET_CORE_ENV_FILE) {
  const target = typeof file === "string" ? file.trim() : "";
  if (!target) return { keys: [], file: null };
  const loaded = await readCoreEnvFile(target);
  let changed = false;
  for (const [key, value] of Object.entries(loaded)) {
    if (env[key] === undefined || env[key] === null || env[key] === "") {
      env[key] = value;
      changed = true;
    }
  }
  return { keys: Object.keys(loaded), file: target, changed };
}

/**
 * CLI bootstrap: default `process.env` from the 0600 core-env snapshot for the
 * canonical root. Shells and fleet-spawned `facet chat` processes often carry
 * only a subset of env vars; without this, work-book commands silently fall
 * back to an empty ~/.facet/work/work.sqlite even though a shared PG work book
 * is configured. Explicit env values still win; `--root`/FACET_ROOT isolate a
 * different book (tests, temp roots), and `facet core` commands keep their own
 * load/install semantics.
 */
export async function loadCliCoreEnvDefaults({ env = process.env, argv = [], home = os.homedir() } = {}) {
  const args = Array.isArray(argv) ? argv : [];
  if (args[0] === "core") return { loaded: false, keys: [], file: null, changed: false, reason: "core-subcommand" };
  const explicitRoot = Boolean(String(env?.FACET_ROOT ?? "").trim())
    || args.some((arg) => arg === "--root" || String(arg).startsWith("--root="));
  if (explicitRoot) return { loaded: false, keys: [], file: null, changed: false, reason: "explicit-root" };
  const file = String(env?.FACET_CORE_ENV_FILE ?? "").trim() || coreEnvFilePath({ home });
  try {
    const res = await loadCoreEnvFileIntoEnv(env, file);
    return { ...res, loaded: res.changed, reason: "ok" };
  } catch (err) {
    return { loaded: false, keys: [], file, changed: false, reason: err?.code === "ENOENT" ? "missing" : "unreadable" };
  }
}

/** Sync variant for entry points that build an ACP row before an async await point. */
export function writeCoreEnvFileSync({ env = process.env, home = os.homedir(), file = null, preserveMissing = false } = {}) {
  const target = file || coreEnvFilePath({ env, home });
  const snapshot = preserveMissing
    ? { ...readExistingCoreEnvSnapshotSync(target), ...snapshotCoreEnv(env) }
    : snapshotCoreEnv(env);
  const text = JSON.stringify({ schema: CORE_ENV_FILE_SCHEMA, env: snapshot }, null, 2) + "\n";
  let existing = null;
  try { existing = fsSync.readFileSync(target, "utf8"); } catch (err) { if (err?.code !== "ENOENT") throw err; }
  let written = false;
  if (existing !== text) {
    fsSync.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
    fsSync.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    fsSync.chmodSync(tmp, 0o600);
    fsSync.renameSync(tmp, target);
    written = true;
  } else {
    try { fsSync.chmodSync(target, 0o600); } catch { /* best-effort */ }
  }
  return { file: target, keys: Object.keys(snapshot), written };
}

/**
 * ACP `session/new` native stdio row for Facet Core. ACP stdio rows carry an
 * `env` array of `{name,value}`; every harness (http or stdio-only) accepts the
 * ACP stdio shape. Doubao's MCP helper clears the child env and keeps only the
 * row's env list, so the row keeps absolute node + CLI paths and passes ONLY
 * `FACET_CORE_ENV_FILE` — the path to the 0600 allowlisted snapshot written by
 * the caller. No secret value is embedded in the row. Returns null when the
 * caller has no absolute CLI entry / env-file path (never guesses).
 */
export function coreAcpStdioRow({
  cliPath,
  env = process.env,
  nodePath = process.execPath,
  envFile = null,
  home = os.homedir(),
  allowTools = null,
  extraEnv = null,
} = {}) {
  const cli = typeof cliPath === "string" ? cliPath.trim() : "";
  const node = typeof nodePath === "string" ? nodePath.trim() : "";
  if (!cli || !path.isAbsolute(cli)) return null;
  if (!node || !path.isAbsolute(node)) return null;
  const file = typeof envFile === "string" && envFile.trim() ? envFile.trim() : coreEnvFilePath({ env, home });
  if (!file || !path.isAbsolute(file)) return null;
  const envRows = new Map([["FACET_CORE_ENV_FILE", file]]);
  if (Array.isArray(allowTools) && allowTools.length > 0) {
    envRows.set("FACET_CORE_ALLOW_TOOLS", allowTools.join(","));
  }
  if (extraEnv && typeof extraEnv === "object" && !Array.isArray(extraEnv)) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (typeof value === "string" && value.trim()) envRows.set(key, value.trim());
    }
  }
  return {
    type: "stdio",
    name: CORE_MCP_NAME,
    command: node,
    args: [cli, "core", "mcp"],
    env: [...envRows.entries()].map(([name, value]) => ({ name, value })),
  };
}

function launchSpec({ cliPath, envFile }) {
  return {
    command: process.execPath,
    args: [cliPath, "core", "mcp"],
    env: { FACET_CORE_ENV_FILE: envFile },
  };
}

function jsonTarget(target, { home, project }) {
  const user = (rel) => path.join(home, rel);
  if (target === "claude-code") {
    if (project) return { file: path.join(project, ".mcp.json"), container: (doc) => doc, key: "mcpServers", scope: "project" };
    return { file: user(".claude.json"), container: (doc) => doc, key: "mcpServers", scope: "user" };
  }
  if (target === "cursor") {
    if (project) return { file: path.join(project, ".cursor", "mcp.json"), container: (doc) => doc, key: "mcpServers", scope: "project" };
    return { file: user(".cursor/mcp.json"), container: (doc) => doc, key: "mcpServers", scope: "user" };
  }
  if (target === "gemini-cli") return { file: user(".gemini/settings.json"), container: (doc) => doc, key: "mcpServers", scope: "user" };
  if (target === "qwen") return { file: user(".qwen/settings.json"), container: (doc) => doc, key: "mcpServers", scope: "user" };
  return null;
}

function entryFor(target, launch) {
  if (target === "claude-code") {
    return { type: "stdio", command: launch.command, args: launch.args, env: launch.env };
  }
  // Cursor / Gemini CLI / Qwen all accept the command+args+env stdio shape.
  return { command: launch.command, args: launch.args, env: launch.env };
}

async function readJsonObject(file) {
  let text;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return {};
    throw err;
  }
  if (!text.trim()) return {};
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    throw new Error(`existing MCP config is not valid JSON: ${file} (${err?.message ?? err})`);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error(`existing MCP config is not a JSON object: ${file}`);
  }
  return doc;
}

async function upsertJsonStdioTarget(target, { home, project, launch }) {
  const spec = jsonTarget(target, { home, project });
  if (!spec) return null;
  let existed = true;
  try { await fs.access(spec.file); } catch { existed = false; }
  const doc = await readJsonObject(spec.file);
  const box = spec.container(doc);
  if (!box[spec.key] || typeof box[spec.key] !== "object" || Array.isArray(box[spec.key])) box[spec.key] = {};
  box[spec.key][CORE_MCP_NAME] = entryFor(target, launch);
  await fs.mkdir(path.dirname(spec.file), { recursive: true });
  const tmp = `${spec.file}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, JSON.stringify(doc, null, 2) + "\n", "utf8");
  if (!existed) await fs.chmod(tmp, 0o600);
  await fs.rename(tmp, spec.file);
  return { file: spec.file, scope: spec.scope };
}

function tomlString(value) {
  return JSON.stringify(String(value));
}

function tomlBlock(name, launch) {
  const envKeys = Object.keys(launch.env);
  const lines = [
    `[mcp_servers.${name}]`,
    `command = ${tomlString(launch.command)}`,
    `args = [${launch.args.map(tomlString).join(", ")}]`,
  ];
  if (envKeys.length) {
    lines.push(`env = { ${envKeys.map((k) => `${tomlString(k)} = ${tomlString(launch.env[k])}`).join(", ")} }`);
  }
  return lines;
}

async function upsertCodexStdioTarget({ home, launch }) {
  const file = path.join(home, ".codex", "config.toml");
  let existed = true;
  let text = "";
  try {
    text = await fs.readFile(file, "utf8");
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
    existed = false;
  }
  const lines = text ? text.split(/\r?\n/) : [];
  const header = `[mcp_servers.${CORE_MCP_NAME}]`;
  const start = lines.findIndex((line) => line.trim() === header || line.trim().startsWith(`${header} `));
  const block = tomlBlock(CORE_MCP_NAME, launch);
  let next;
  if (start >= 0) {
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i += 1) {
      if (/^\s*\[/.test(lines[i])) { end = i; break; }
    }
    next = [...lines.slice(0, start), ...block, ...lines.slice(end)];
  } else {
    const trimmed = [...lines];
    while (trimmed.length && trimmed[trimmed.length - 1] === "") trimmed.pop();
    next = [...trimmed, ...(trimmed.length ? [""] : []), ...block];
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  const out = next.join("\n").replace(/\s*$/, "\n");
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, out, "utf8");
  if (!existed) await fs.chmod(tmp, 0o600);
  await fs.rename(tmp, file);
  return { file, scope: "user" };
}

/**
 * Install (upsert) the `facet-core` stdio MCP entry into a harness config.
 * Never throws for an unsupported target; callers get ok/supported fields.
 */
export async function installCoreMcp({ target, project = null, cliPath, env = process.env, home = os.homedir() } = {}) {
  const t = String(target || "").trim();
  if (!t) {
    return {
      ok: false,
      code: "TARGET_REQUIRED",
      message: `target is required; supported: ${CORE_MCP_TARGETS.join(", ")}`,
    };
  }
  if (!CORE_MCP_TARGETS.includes(t)) {
    return {
      ok: false,
      supported: false,
      target: t,
      mode: "cli-fallback",
      code: "TARGET_UNSUPPORTED",
      message: `${t} has no local stdio MCP config writer; use the CLI fallback: facet core call <tool> --args '<json>'`,
    };
  }
  if (!cliPath) {
    return { ok: false, supported: true, target: t, code: "CLI_PATH_MISSING", message: "facet CLI entry path is unknown" };
  }
  const envFile = await writeCoreEnvFile({ env, home });
  const launch = launchSpec({ cliPath, envFile: envFile.file });
  let written;
  if (t === "codex") {
    written = await upsertCodexStdioTarget({ home, launch });
  } else {
    written = await upsertJsonStdioTarget(t, { home, project: project ? path.resolve(project) : null, launch });
  }
  if (!written) {
    return { ok: false, supported: false, target: t, code: "TARGET_UNSUPPORTED", message: `no MCP config writer for ${t}` };
  }
  return {
    ok: true,
    supported: true,
    target: t,
    entryName: CORE_MCP_NAME,
    transport: "stdio",
    mode: "mcp-stdio",
    file: written.file,
    scope: written.scope,
    command: launch.command,
    args: launch.args,
    envFile: envFile.file,
    envKeys: envFile.keys,
    mcpEnvKeys: Object.keys(launch.env),
  };
}
