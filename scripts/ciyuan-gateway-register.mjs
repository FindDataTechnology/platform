#!/usr/bin/env node
// 把万星词元只读 MCP 桥接（ciyuan-admin）注册进 fd-mcp-gateway。
//
// 注册的是 stdio 入口 server/ciyuan-mcp-local.sh（从本地 recipe 的 600 权限
// .env 读取只读凭据），所以网关数据库的 server.env 里不落明文 key；网关
// /mcp/ciyuan-admin 与 FACET 目录源 gateway 随后都能看到 ciyuan-admin。
//
// 用法：
//   node scripts/ciyuan-gateway-register.mjs
//   node scripts/ciyuan-gateway-register.mjs --dry-run
//   node scripts/ciyuan-gateway-register.mjs --status
//   node scripts/ciyuan-gateway-register.mjs --unregister
//   node scripts/ciyuan-gateway-register.mjs --gateway-cli /path/to/fd-mcp-gateway/src/cli.mjs
//
// CLI 查找顺序：--gateway-cli > FD_GATEWAY_CLI > 同仓上级 fd-mcp-gateway/src/cli.mjs
// > ~/finddata/fd-mcp-gateway/src/cli.mjs > PATH 中的 fd-mcp-gateway。

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULT_NAME = "ciyuan-admin";
export const DEFAULT_DESCRIPTION = "FACET 词元只读管理桥接（6 个只读工具，含统一自检 doctor）";

export function parseArgs(argv, env = process.env) {
  const opts = {
    unregister: false,
    status: false,
    dryRun: false,
    help: false,
    gatewayCli: env.FD_GATEWAY_CLI || "",
    name: DEFAULT_NAME,
    desc: DEFAULT_DESCRIPTION,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--unregister") opts.unregister = true;
    else if (arg === "--status") opts.status = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--gateway-cli") {
      opts.gatewayCli = argv[++i] || "";
      if (!opts.gatewayCli) throw new Error("--gateway-cli 需要路径");
    } else if (arg === "--name") {
      opts.name = argv[++i] || "";
      if (!opts.name) throw new Error("--name 需要值");
    } else if (arg === "--desc") {
      opts.desc = argv[++i] || "";
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  if (opts.status && opts.unregister) throw new Error("--status 与 --unregister 不能同时使用");
  return opts;
}

function commandForPath(file) {
  if (/\.(?:mjs|cjs|js)$/i.test(file)) return { command: process.execPath, prefixArgs: [file], display: `node ${file}` };
  return { command: file, prefixArgs: [], display: file };
}

export function resolveGatewayCli(
  explicit,
  { root = ROOT, env = process.env, existsSync = fs.existsSync } = {},
) {
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`fd-mcp-gateway CLI 不存在：${explicit}`);
    return commandForPath(explicit);
  }
  if (env.FD_GATEWAY_CLI) {
    if (!existsSync(env.FD_GATEWAY_CLI)) throw new Error(`FD_GATEWAY_CLI 不存在：${env.FD_GATEWAY_CLI}`);
    return commandForPath(env.FD_GATEWAY_CLI);
  }
  const candidates = [
    path.resolve(root, "..", "fd-mcp-gateway", "src", "cli.mjs"),
    ...(env.HOME ? [path.join(env.HOME, "finddata", "fd-mcp-gateway", "src", "cli.mjs")] : []),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return commandForPath(candidate);
  }
  return { command: "fd-mcp-gateway", prefixArgs: [], display: "fd-mcp-gateway" };
}

export function buildGatewayArgs(opts) {
  if (opts.status) return ["server", "list"];
  if (opts.unregister) return ["server", "rm", opts.name];
  return ["server", "add", opts.name, "--cmd", path.join(ROOT, "server", "ciyuan-mcp-local.sh"), "--desc", opts.desc];
}

function printHelp() {
  console.log(`用法：node scripts/ciyuan-gateway-register.mjs [选项]

选项：
  --gateway-cli <path>  fd-mcp-gateway CLI（或 src/cli.mjs）路径
  --name <name>         网关 server 名（默认 ${DEFAULT_NAME}）
  --desc <text>         server 描述（仅注册时）
  --status              只读查询网关目录中的注册状态，输出 JSON
  --unregister          从网关目录移除该 server
  --dry-run             只打印将执行的命令

环境变量：FD_GATEWAY_CLI；网关数据库连接使用 fd-mcp-gateway 自己的
FD_GATEWAY_PG_URL / PG* 约定，不需要明文 SUB2API_ADMIN_KEY。`);
}

export function run(argv = process.argv.slice(2), { env = process.env, root = ROOT, stdout = console.log } = {}) {
  let opts;
  try {
    opts = parseArgs(argv, env);
  } catch (err) {
    console.error(`[ciyuan-gateway] ${err.message}`);
    return 2;
  }
  if (opts.help) {
    printHelp();
    return 0;
  }
  let cli;
  try {
    cli = resolveGatewayCli(opts.gatewayCli, { root, env });
  } catch (err) {
    console.error(`[ciyuan-gateway] ${err.message}`);
    return 1;
  }
  if (!opts.unregister && !opts.status) {
    const shim = path.join(root, "server", "ciyuan-mcp-local.sh");
    try {
      fs.accessSync(shim, fs.constants.X_OK);
    } catch {
      console.error(`[ciyuan-gateway] MCP 入口不存在或不可执行：${shim}`);
      return 1;
    }
  }
  const args = buildGatewayArgs(opts);
  const allArgs = [...cli.prefixArgs, ...args];
  if (opts.dryRun) {
    stdout(`[dry-run] ${cli.display} ${args.join(" ")}`);
    return 0;
  }
  const res = spawnSync(cli.command, allArgs, { encoding: "utf8", env });
  if (res.error) {
    console.error(`[ciyuan-gateway] 调用网关 CLI 失败：${res.error.message}`);
    return 1;
  }
  if (opts.status) {
    if (res.stderr) console.error(res.stderr.trim());
    if (res.status !== 0) {
      console.error(`[ciyuan-gateway] 网关 CLI server list 失败（exit ${res.status ?? 1}）`);
      return res.status || 1;
    }
    let data;
    try {
      data = JSON.parse(String(res.stdout || "").trim());
    } catch {
      console.error("[ciyuan-gateway] 网关 CLI server list 返回非 JSON，无法判定注册状态");
      return 1;
    }
    const servers = Array.isArray(data) ? data : Array.isArray(data?.servers) ? data.servers : [];
    const found = servers.find((s) => String(s?.name ?? s?.id ?? "") === opts.name) ?? null;
    const enabled = Boolean(found && found.enabled !== false && found.is_enabled !== false);
    stdout(JSON.stringify({
      name: opts.name,
      registered: Boolean(found),
      enabled,
      transport: found?.transport ?? null,
      endpoint: found ? `/mcp/${opts.name}` : null,
      gatewayCli: cli.display,
    }, null, 2));
    return found && enabled ? 0 : 3;
  }
  if (res.stdout) stdout(res.stdout.trim());
  if (res.stderr) console.error(res.stderr.trim());
  if (res.status !== 0) return res.status ?? 1;
  console.error(
    `[ciyuan-gateway] ${opts.unregister ? "已注销" : "已注册"} ${opts.name}（${opts.unregister ? "server rm" : "server add stdio"}；凭据不落网关库）`,
  );
  return 0;
}

const launchedDirectly = (() => {
  try {
    const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
    return fileURLToPath(import.meta.url) === entry;
  } catch {
    return false;
  }
})();

if (launchedDirectly) {
  process.exitCode = run();
}