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
// Doubao ACP has no local MCP config file; `facet chat` / `facet work` inject
// the same local stdio row into ACP `session/new.mcpServers` (see
// coreAcpStdioRow below and packMcpPlan). Other harnesses without MCP config
// support keep the Bash/CLI fallback: installed pack skills call `facet core call ...`.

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

/**
 * ACP `session/new` native stdio row for Facet Core (Doubao ACP's wire shape:
 * `env` is an array of `{name,value}`). Doubao's MCP helper clears the child
 * env and keeps only the row's env list, so the projected ACP schema requires
 * absolute node + CLI paths and the same CORE_ENV_KEYS snapshot that
 * `facet core install` writes into harness configs. Returns null when the
 * caller has no absolute CLI entry to point at (never guesses a path).
 */
export function coreAcpStdioRow({ cliPath, env = process.env, nodePath = process.execPath } = {}) {
  const cli = typeof cliPath === "string" ? cliPath.trim() : "";
  const node = typeof nodePath === "string" ? nodePath.trim() : "";
  if (!cli || !path.isAbsolute(cli)) return null;
  if (!node || !path.isAbsolute(node)) return null;
  const envVars = Object.entries(snapshotCoreEnv(env)).map(([name, value]) => ({ name, value }));
  return {
    type: "stdio",
    name: CORE_MCP_NAME,
    command: node,
    args: [cli, "core", "mcp"],
    env: envVars,
  };
}

function launchSpec({ cliPath, env }) {
  return {
    command: process.execPath,
    args: [cliPath, "core", "mcp"],
    env: snapshotCoreEnv(env),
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
  const launch = cliPath ? launchSpec({ cliPath, env }) : null;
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
  if (!launch) {
    return { ok: false, supported: true, target: t, code: "CLI_PATH_MISSING", message: "facet CLI entry path is unknown" };
  }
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
    envKeys: Object.keys(launch.env),
  };
}
