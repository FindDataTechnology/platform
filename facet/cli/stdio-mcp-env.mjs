#!/usr/bin/env node
// ── Windows stdio MCP 子进程的基础环境变量 ──────────────────────────────────
//
// 2026-12-31 真机（win-xinru3，doubao 2.41.1 `acp serve`）实测：
//   doubao ACP 的 stdio MCP helper 用「行里声明的 env 原样」作为子进程环境块
//   （macOS 上 helper 还会补 __CF_USER_TEXT_ENCODING，绝对路径的 node 没有
//   PATH/HOME 也能起；Windows 上 env: [] → 空环境块，node.exe 起不来 →
//   所有 MCP 行 state=FAILED errorCode=HELPER_UNAVAILABLE，session/new 回
//   -32603 "MCP server startup failed"。同一条行补上 SystemRoot/PATH 等基础
//   变量后 session/new 成功，模型拿到 mcp__…__memory_read_page 工具并真的调用。）
//
// 所以 Windows 上交给 doubao（stdio transport）的 MCP 行，env 必须显式带上
// 这些「进程启动必需」的系统变量；只带白名单里的名字，绝不透传其余环境
// （令牌等机密一律不进 MCP 行的 env，端点鉴权走 bridge 的 --header argv）。
// 非 Windows 返回空数组（字节等价于改动前的 env: []）。

/** Windows 上 stdio MCP 子进程（node bridge / library-mcp …）启动必需的基础变量。 */
export const STDIO_BASE_ENV_NAMES = Object.freeze([
  "SystemRoot",
  "windir",
  "SystemDrive",
  "ComSpec",
  "PATH",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "HOMEDRIVE",
  "HOMEPATH",
]);

/**
 * 纯函数：按平台从 `env` 里摘出 stdio MCP 行的基础环境变量（ACP EnvVariable[]）。
 * 只读白名单里的名字；非 win32 恒为 []。
 */
export function stdioBaseEnv({ env = {}, platform = process.platform } = {}) {
  if (platform !== "win32") return [];
  const out = [];
  for (const name of STDIO_BASE_ENV_NAMES) {
    const value = typeof env?.[name] === "string" ? env[name] : "";
    if (value !== "") out.push({ name, value });
  }
  return out;
}
