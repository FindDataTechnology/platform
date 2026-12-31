// ── Operator MCP config → ACP session/new mcpServers ────────────────────────
//
// FACET #/chat 的 ACP 会话此前把 session/new.mcpServers 固定为 []，operator
// 的 mcp.json 只被 dsh 经典 Harness 读取。这里把 operator mcp.json 的 stdio /
// streamable-http 条目转成 ACP 协议要求的形状，供 AcpSession 挂载（#/chat 默认
// 走 ACP，所以没有这一步时「pack 声明了 MCP 桥接」对对话用户实际不可见）。
//
// 只负责配置转换与凭据名转发（envRefs 从 broker 进程 env 取值）；不写任何
// 明文凭据到磁盘，也不把 env 值写进会话记录。

import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "../paths.js";

function resolveExecutable(command, env) {
  if (typeof command !== "string" || !command.trim()) return null;
  if (path.isAbsolute(command)) return fs.existsSync(command) ? command : null;
  if (command.includes("/")) {
    const p = path.resolve(repoRoot("."), command);
    return fs.existsSync(p) ? p : null;
  }
  for (const dir of String(env.PATH ?? "").split(":")) {
    if (!dir) continue;
    const p = path.join(dir, command);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

function resolveArg(arg) {
  if (typeof arg !== "string" || !arg) return arg;
  if (arg.startsWith("-") || arg.includes("://") || path.isAbsolute(arg)) return arg;
  const candidate = repoRoot(arg);
  return fs.existsSync(candidate) ? candidate : arg;
}

function resolveEnvRows(config, env, { warn, required = true } = {}) {
  const out = {};
  if (config.env && typeof config.env === "object") {
    for (const [name, value] of Object.entries(config.env)) {
      if (typeof value === "string") out[name] = value;
    }
  }
  const optional = new Set(Array.isArray(config.envRefsOptional) ? config.envRefsOptional : []);
  const refs = [...new Set([...(Array.isArray(config.envRefs) ? config.envRefs : []), ...optional])];
  for (const name of refs) {
    if (typeof name !== "string" || !name) continue;
    const value = env[name];
    if (value == null || value === "") {
      if (!optional.has(name)) {
        if (required) {
          warn?.(`operator MCP envRef ${name} is unset; skipping stdio server`);
          return null;
        }
      }
      continue;
    }
    out[name] = String(value);
  }
  return Object.entries(out).map(([name, value]) => ({ name, value }));
}

/**
 * Read operator mcp.json and project entries into ACP session/new mcpServers.
 * Missing/unreadable/invalid config returns [] (never breaks chat start).
 */
export function readOperatorAcpMcpServers({
  env = process.env,
  configPath = env.MCP_CONFIG_PATH,
  warn = (msg) => console.warn(`[facet-acp-mcp] ${msg}`),
} = {}) {
  const file = configPath ? path.resolve(configPath) : repoRoot("mcp.json");
  let doc;
  try {
    if (!fs.existsSync(file)) return [];
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    warn(`cannot read ${file}: ${err?.message || err}`);
    return [];
  }
  const servers = doc?.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return [];

  const rows = [];
  for (const [name, config] of Object.entries(servers)) {
    if (!config || typeof config !== "object" || config.disabled === true || config._disabled === true) continue;
    if (config.url) {
      if (typeof config.url !== "string" || !config.url) continue;
      const headers = [];
      if (config.headers && typeof config.headers === "object" && !Array.isArray(config.headers)) {
        for (const [headerName, value] of Object.entries(config.headers)) {
          if (typeof value === "string") headers.push({ name: headerName, value });
        }
      }
      rows.push({ name, type: "http", url: config.url, headers });
      continue;
    }
    if (!config.command) continue;
    const command = resolveExecutable(String(config.command), env);
    if (!command) {
      warn(`operator MCP server "${name}" command not found: ${config.command}`);
      continue;
    }
    const envRows = resolveEnvRows(config, env, { warn });
    if (envRows === null) continue;
    const args = Array.isArray(config.args) ? config.args.map(resolveArg) : [];
    // ACP 1.x 的 stdio 行没有 type 判别字段，且 args/env 必填（可为空数组）。
    rows.push({ name, command, args, env: envRows });
  }
  return rows;
}