// ── facet core: one harness-agnostic facade over the Facet core ──────────────
//
// `facet core` is the no-dashboard surface. It works from any harness that can
// run Bash (CLI fallback) or start a local stdio MCP server (Claude Code etc.):
//
//   facet core status                         core reachability + store wiring
//   facet core tools                          JSON schema of all core tools
//   facet core call <tool> [--args '<json>']  invoke one tool (same envelope as MCP)
//   facet core mcp                            stdio MCP server (tools/list + tools/call)
//   facet core install --target <harness>     write the local MCP entry into the harness config
//
// The tool registry lives in core-tools.mjs; this file is only argv parsing and
// transport dispatch so CLI and MCP can never drift apart.

import fs from "node:fs/promises";
import os from "node:os";
import { CORE_RESULT_SCHEMA, CORE_TOOL_NAMES, executeCoreTool, listCoreTools } from "./core-tools.mjs";

export const CORE_USAGE = [
  "usage: facet core <status|tools|call|mcp|install> [options]",
  "",
  "  status",
  "      检查 Facet Core 在本 harness 里是否可达，并报告数据/工作/消息存储接线（不打印任何凭据）。",
  "  tools",
  "      列出全部 Core 工具（名字、描述、inputSchema、annotations）。",
  "  call <tool> [--args '<json>' | --args-file <path>]",
  "      调用一个 Core 工具，输出统一信封 {schema, ok, tool, data|error}（Bash 降级通道）。",
  "  mcp",
  "      启动本地 stdio MCP 服务（tools/list + tools/call），供 Claude Code / Cursor / Gemini / Qwen / Codex 等接入。",
  "  install --target claude-code|cursor|gemini-cli|qwen|codex [--project <dir>] [--json]",
  "      把本地 facet-core stdio MCP 条目写入该 harness 的 MCP 配置（不需要调用键/网络/看板）。",
  "",
  "统一工具名：" + CORE_TOOL_NAMES.join(", "),
  "未接 facet-core MCP 的 harness 用 CLI 降级：facet core call <tool> --args '<json>'（豆包 ACP 由 facet chat/work 自动挂载 MCP）。",
].join("\n");

const VALUE_FLAGS = new Set(["args", "args-file", "target", "project"]);
const BOOL_FLAGS = new Set(["json", "help"]);

export function parseCoreArgv(argv = []) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = String(argv[i]);
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token === "-h") { flags.help = true; continue; }
    if (!token.startsWith("-")) { positional.push(token); continue; }
    if (!token.startsWith("--")) throw Object.assign(new Error(`unknown option '${token}'`), { code: "USAGE", exitCode: 2 });
    const eq = token.indexOf("=");
    const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    if (BOOL_FLAGS.has(name)) {
      if (eq >= 0) throw Object.assign(new Error(`--${name} does not take a value`), { code: "USAGE", exitCode: 2 });
      flags[name] = true;
      continue;
    }
    if (!VALUE_FLAGS.has(name)) throw Object.assign(new Error(`unknown option '--${name}'`), { code: "USAGE", exitCode: 2 });
    let value;
    if (eq >= 0) value = token.slice(eq + 1);
    else {
      value = argv[i + 1];
      if (value === undefined) throw Object.assign(new Error(`--${name} requires a value`), { code: "USAGE", exitCode: 2 });
      i += 1;
    }
    if (typeof value !== "string" || value.length === 0) throw Object.assign(new Error(`--${name} requires a non-empty value`), { code: "USAGE", exitCode: 2 });
    flags[name] = value;
  }
  return { flags, positional };
}

function printJson(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

function errorEnvelope(tool, code, message, details = null) {
  return {
    schema: CORE_RESULT_SCHEMA,
    ok: false,
    tool: tool || null,
    error: { code, message, ...(details ? { details } : {}) },
  };
}

async function readArgsObject(flags, toolName) {
  if (flags.args !== undefined && flags["args-file"] !== undefined) {
    throw Object.assign(new Error("--args and --args-file are mutually exclusive"), { code: "USAGE", exitCode: 2 });
  }
  if (flags.args === undefined && flags["args-file"] === undefined) return {};
  let text;
  if (flags["args-file"] !== undefined) {
    try {
      text = await fs.readFile(flags["args-file"], "utf8");
    } catch (err) {
      throw Object.assign(new Error(`cannot read --args-file: ${err?.message ?? err}`), { code: "USAGE", exitCode: 2 });
    }
  } else {
    text = flags.args;
  }
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch (err) {
    throw Object.assign(new Error(`--args must be valid JSON for ${toolName}: ${err?.message ?? err}`), { code: "INVALID_ARGUMENTS", exitCode: 2 });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw Object.assign(new Error("--args must be a JSON object"), { code: "INVALID_ARGUMENTS", exitCode: 2 });
  }
  return parsed;
}

/**
 * Entry for `facet core …`. Returns an exit code, or `null` when the stdio MCP
 * server took over the process (the caller must NOT process.exit afterwards).
 */
export async function coreMain(argv = [], deps = {}) {
  let parsed;
  try {
    parsed = parseCoreArgv(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return err.exitCode ?? 2;
  }
  const { flags, positional } = parsed;
  const command = positional[0] || null;
  if (!command || flags.help || command === "help") {
    process.stdout.write(CORE_USAGE + "\n");
    return flags.help || command === "help" ? 0 : 2;
  }

  const ctx = {
    cliPath: deps.cliPath || null,
    version: deps.version ?? null,
    env: deps.env ?? process.env,
    cwd: deps.cwd ?? process.cwd(),
    home: deps.home ?? os.homedir(),
    ...(deps.ctx ?? {}),
  };

  if (command === "tools" || command === "list") {
    const tools = listCoreTools();
    printJson({ ok: true, schema: "facet-core-tools/1", count: tools.length, tools });
    return 0;
  }

  if (command === "status") {
    const result = await executeCoreTool("facet_core_status", {}, ctx);
    printJson(result);
    return result.ok ? 0 : 1;
  }

  if (command === "call") {
    const toolName = positional[1] || null;
    if (!toolName) {
      process.stderr.write("facet core call requires a tool name (run `facet core tools` to list them)\n");
      return 2;
    }
    let args;
    try {
      args = await readArgsObject(flags, toolName);
    } catch (err) {
      printJson(errorEnvelope(toolName, err?.code || "INVALID_ARGUMENTS", String(err?.message ?? err)));
      return err?.exitCode ?? 2;
    }
    const result = await executeCoreTool(toolName, args, ctx);
    printJson(result);
    return result.ok ? 0 : 1;
  }

  if (command === "install") {
    const target = flags.target || null;
    if (!target) {
      const out = { ok: false, schema: "facet-core-install/1", code: "TARGET_REQUIRED", message: "用法：facet core install --target claude-code|cursor|gemini-cli|qwen|codex [--project <dir>]" };
      if (flags.json) printJson(out);
      else process.stderr.write(out.message + "\n");
      return 2;
    }
    try {
      const { installCoreMcp } = await import("./core-install.mjs");
      const result = await installCoreMcp({
        target,
        project: flags.project || null,
        cliPath: ctx.cliPath,
        env: ctx.env,
        home: ctx.home,
      });
      const out = { schema: "facet-core-install/1", ...result };
      if (flags.json) {
        printJson(out);
      } else if (out.ok) {
        process.stdout.write(`✓ Facet Core MCP 已接入 ${out.target}（${out.scope}）→ ${out.file}\n`);
        process.stdout.write(`  entry=${out.entryName} · transport=${out.transport} · env=${out.envKeys.length ? out.envKeys.join(",") : "none"}\n`);
        process.stdout.write("  重启/新开该 harness 会话后，先调用 facet_core_status 自检（无 MCP 时用 facet core call）。\n");
      } else {
        process.stdout.write(`· Facet Core MCP 未写入 ${target}：${out.message || out.code}\n`);
        if (out.mode === "cli-fallback") process.stdout.write("  CLI 降级通道仍可用：facet core call <tool> --args '<json>'\n");
      }
      return out.ok ? 0 : 1;
    } catch (err) {
      const out = { ok: false, schema: "facet-core-install/1", target, code: "INSTALL_FAILED", message: String(err?.message ?? err) };
      if (flags.json) printJson(out);
      else process.stderr.write(`Facet Core MCP 写入失败：${out.message}\n`);
      return 1;
    }
  }

  if (command === "mcp") {
    try {
      const { startCoreMcpServer } = await import("./core-mcp.mjs");
      await startCoreMcpServer(ctx);
      return null;
    } catch (err) {
      process.stderr.write(`[facet-core-mcp] failed to start: ${String(err?.stack || err)}\n`);
      return 1;
    }
  }

  process.stderr.write(`unknown core subcommand '${command}'\n\n${CORE_USAGE}\n`);
  return 2;
}
