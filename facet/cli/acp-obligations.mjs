#!/usr/bin/env node
// ── 平台义务 MCP（永忆 fd-memory + 知库 library）→ ACP `session/new` 行 ─────
//
// 背景：知库（server/library-mcp.js）与永忆（本机 fd-memory）在平台里都是
// builtin-capabilities 的 core 面（dsh 内建会话的 startup core 集）。但 ACP
// 车道的 MCP 行只来自「岗位包声明的 refs」（acpPackMcpServers），而这两者在
// 市场里 resolvedKind="builtin-local"、resolvedEndpoint=null → 被跳过 → 0 行。
// 实测（2026-12-21）：`facet chat --harness doubao --pack tide-coding-roles`
// 的 session/new mcpServers=[]，永忆与知库都没有挂上。
//
// 本模块是「固有挂载」的唯一来源：与岗位包声明无关，平台对每个**带岗位令牌**
// 的 ACP 会话都追加这两条义务行：
//
//   · fd-memory（永忆）— http 行，指向本机 fd-memory 的 streamable HTTP 面
//     （默认 http://127.0.0.1:49375/mcp），Bearer 取岗位令牌 env。
//     doubao 的 stdio-only ACP 由 acp-mcp-rows 的 supergateway 桥转成 stdio；
//     claude / acp / codex 收 http 行原样。
//   · library（知库）— 原生 stdio 行 `{type:"stdio", command:<node>,
//     args:[<repo>/server/library-mcp.js], env:[{name,value}…]}`。ACP 协议
//     的 McpServerStdio 是三种 harness 的公共子集，原样直通 session/new，
//     不依赖 supergateway 桥。
//
// 门（缺一不出行，改动前字节等价）：
//   1. 无岗位令牌——没有令牌就没有平台身份；知库 unbound 时是「全账户视图」，
//      匿名本地 `facet chat` 不得静默把它挂给 agent。tide-run-backlog 只在注入
//      `YONGYI_TOKEN_CLAUDE_CODE`（resolveRoleToken → memoryTokenEnvFor）时到
//      这里，回滚/共享关闭时 env 不动 → 本模块不出行。
//   2. `FACET_MCP_OBLIGATIONS=0` 显式关闸。
//   3. 平台 server 树找不到（发布包缺 server/ 且 cwd 也不在仓库）→ 知库跳过并
//      在 skipped 里记明原因，不猜路径。
//
// 纯函数纪律：除 existsSync 注入（可测）外不做 IO/网络/进程；行里的内容就是
// session/new 会发的字节，调用方（packMcpPlan / chat）不再二次加工。

import { existsSync } from "node:fs";
import path from "node:path";

/** 显式关闸：`FACET_MCP_OBLIGATIONS=0` → 义务行全部不出（字节等价回滚）。 */
export const OBLIGATIONS_GATE_ENV = "FACET_MCP_OBLIGATIONS";
export const MEMORY_OBLIGATION_NAME = "fd-memory";
export const LIBRARY_OBLIGATION_NAME = "library";
export const DEFAULT_MEMORY_MCP_URL = "http://127.0.0.1:49375/mcp";

// 传给 library stdio 子进程的环境变量白名单（dsh library 行的同构最小集）：
// 数据目录钉住平台库（PLATFORM_DATA_DIR），LIBRARY_* 是边界/署名（LIBRARY_BOUND
// 一旦出现即为「显式成员绑定」——只透传调用方进程里已存在的值，本模块不发明）。
const LIBRARY_ENV_PASSTHROUGH = Object.freeze([
  "PLATFORM_DATA_DIR",
  "LIBRARY_BOUND",
  "LIBRARY_PROJECT_ID",
  "LIBRARY_COLLECTIONS",
  "LIBRARY_GROUPS",
  "LIBRARY_AGENT_ACTOR",
  "LIBRARY_HUMAN_ACTOR",
]);

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 永忆令牌：按 harness 专属 → 平台通用 → tide 共享名的次序取第一个非空值。
 * tide 对全部 harness 都注入 `YONGYI_TOKEN_CLAUDE_CODE`（岗位令牌是 harness
 * 无关的），所以它必须在内置候选里——否则 doubao/codex 车道的义务行永远不出。
 */
export function memoryTokenForEnv(env = process.env, harness = "") {
  const h = String(harness ?? "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  const names = [];
  if (h) names.push(`YONGYI_TOKEN_${h}`);
  names.push("FACET_MEMORY_TOKEN", "YONGYI_TOKEN_CLAUDE_CODE", "YONGYI_TOKEN");
  for (const name of names) {
    const token = trimmed(env?.[name]);
    if (token) return token;
  }
  return "";
}

/** 永忆 MCP URL：显式覆盖 → YONGYI_URL（fd-memory connect 写出的 env 文件）→ 本机默认端口。 */
export function memoryUrlForEnv(env = process.env) {
  const raw = trimmed(env?.FACET_MEMORY_MCP_URL) || trimmed(env?.YONGYI_URL) || DEFAULT_MEMORY_MCP_URL;
  const base = raw.replace(/\/+$/, "");
  return /\/mcp$/i.test(base) ? base : `${base}/mcp`;
}

/**
 * 知库 MCP 脚本的定位：显式 env → 平台根 env → 相对 CLI 模块的仓库根（源码跑
 * facet.js 时命中）→ cwd/server（tide 子进程 cwd=仓库根时命中；发布包缺
 * server/ 时由它兜底）。找不到返回 null——调用方跳过并记录原因，不猜。
 */
export function resolveLibraryMcpScript({ env = process.env, cwd = process.cwd(), cliDir = import.meta.dirname, exists = existsSync } = {}) {
  const candidates = [];
  const explicit = trimmed(env?.FACET_LIBRARY_MCP_SCRIPT);
  if (explicit) candidates.push(path.resolve(explicit));
  for (const root of [env?.FACET_PLATFORM_ROOT, env?.PLATFORM_ROOT]) {
    const value = trimmed(root);
    if (value) candidates.push(path.join(path.resolve(value), "server", "library-mcp.js"));
  }
  if (cliDir) {
    // 源码跑（facet/cli/facet.js）→ 上两级是仓库根；全局安装跑的是构建出的
    // facet/cli/dist/facet.js（import.meta.dirname=…/facet/cli/dist）→ 上三级。
    candidates.push(path.resolve(cliDir, "..", "..", "server", "library-mcp.js"));
    candidates.push(path.resolve(cliDir, "..", "..", "..", "server", "library-mcp.js"));
  }
  candidates.push(path.join(path.resolve(cwd), "server", "library-mcp.js"));
  for (const candidate of candidates) {
    if (candidate && exists(candidate)) return candidate;
  }
  return null;
}

function libraryStdioRow({ env, cwd, cliDir, nodePath, exists }) {
  const script = resolveLibraryMcpScript({ env, cwd, cliDir, exists });
  if (!script) return { row: null, reason: "library-script-not-found" };
  const envVars = [];
  for (const name of LIBRARY_ENV_PASSTHROUGH) {
    const value = typeof env?.[name] === "string" ? env[name] : "";
    if (value.trim()) envVars.push({ name, value });
  }
  return {
    row: {
      type: "stdio",
      name: LIBRARY_OBLIGATION_NAME,
      command: nodePath,
      args: [script],
      env: envVars,
    },
    reason: null,
  };
}

/**
 * 平台义务 MCP 行。
 *
 * @param {object} [input]
 * @param {string} [input.harness]  目标 harness（claude/acp/codex/doubao；决定令牌 env 名）
 * @param {object} [input.env]      默认 process.env
 * @param {string} [input.cwd]      默认 process.cwd()
 * @param {string} [input.cliDir]   默认 import.meta.dirname（找 server/ 的起点）
 * @param {string} [input.nodePath] 默认 process.execPath（stdio library 行的 command）
 * @param {function} [input.exists] 默认 existsSync（测试注入）
 * @returns {{httpRows:object[], stdioRows:object[], wired:string[], skipped:object[]}}
 *   httpRows 交给 mcpRowsForHarness 的 rows 之后（http harness 直发，doubao 走桥）；
 *   stdioRows 原样直通 session/new。wired/skipped 是给日志与 prompt 的真话账本。
 */
export function platformMcpObligationRows({
  harness = "",
  env = process.env,
  cwd = process.cwd(),
  cliDir = import.meta.dirname,
  nodePath = process.execPath,
  exists = existsSync,
} = {}) {
  const out = { httpRows: [], stdioRows: [], wired: [], skipped: [] };
  if (trimmed(env?.[OBLIGATIONS_GATE_ENV]) === "0") {
    out.skipped.push({ name: "obligations", reason: "disabled-by-env" });
    return out;
  }
  const token = memoryTokenForEnv(env, harness);
  if (!token) {
    out.skipped.push({ name: "obligations", reason: "no-role-token" });
    return out;
  }
  out.httpRows.push({
    type: "http",
    name: MEMORY_OBLIGATION_NAME,
    url: memoryUrlForEnv(env),
    headers: [{ name: "Authorization", value: `Bearer ${token}` }],
  });
  out.wired.push(MEMORY_OBLIGATION_NAME);
  const library = libraryStdioRow({ env, cwd, cliDir, nodePath, exists });
  if (library.row) {
    out.stdioRows.push(library.row);
    out.wired.push(LIBRARY_OBLIGATION_NAME);
  } else {
    out.skipped.push({ name: LIBRARY_OBLIGATION_NAME, reason: library.reason });
  }
  return out;
}

/** 义务面给日志/prompt 的一句话（只陈述真的进了 rows 的名字）。 */
export function obligationSummary({ wired = [], skipped = [] } = {}) {
  const parts = [];
  if (wired.length > 0) parts.push(`已挂载 ${wired.join("、")}`);
  for (const s of skipped) {
    if (s.name === LIBRARY_OBLIGATION_NAME) parts.push(`知库未挂载（${s.reason}）`);
    else if (s.name === "obligations" && s.reason === "cdp-bridge-no-mcp") parts.push("未挂载（CDP 桥不承载 ACP mcpServers）");
  }
  return parts.join("；");
}