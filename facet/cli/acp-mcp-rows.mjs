#!/usr/bin/env node
// Harness → ACP `session/new` MCP rows (pure, zero IO) ────────────────────
//
// `acpPackMcpServers` (facet.js) is the ONE place that turns a pack's MCP refs
// into wire rows: it skips `builtin-local`, skips refs with no endpoint (never
// guesses a URL), and attaches `Authorization: Bearer <wgk-key>` when a key is
// present. This module is downstream of it on purpose: it takes those already
// assembled rows and decides *how* a given harness can receive them.
//
//   http   claude / acp      — the adapter accepts `type:"http"` rows; unchanged.
//   stdio  doubao            — stdio-only ACP: each http row is bridged to stdio
//                              by our own `http-mcp-stdio-bridge.mjs` run with an
//                              absolute node path + absolute script path (same
//                              name/url/headers as the http row it came from).
//                              (2026-12-21 真机：doubao 的 ACP helper 清空子进程
//                              env —— 旧 `npx -y supergateway` 桥 28ms 挂、补
//                              PATH/HOME 又冷下载超时；本地脚本桥 0.3s 起。)
//   none                     — zero rows reached us (nothing declared, or every
//                              declaration was skipped upstream).
//   unavailable              — rows exist but cannot be sent faithfully: no
//                              usable bridge command, a relative one, or a
//                              harness whose transport is not in the table.
//
// Hard rules (openspec: add-doubao-mcp-parity, ADDED requirement
// "harness → MCP 传输选择是可判红的纯函数"):
//   · MUST NOT read raw server declarations or resolve endpoints itself — it
//     only sees `rows` (the structural answer to "复用同一拼装、不写第二份").
//   · MUST NOT do file/network/process IO or read the environment. Bridge
//     availability and its absolute path are injected by the caller.
//   · MUST NOT guess a URL, and MUST NOT grow a row that was skipped upstream.
//   · MUST NOT drop a row silently: anything that does not reach `rows` is
//     reported in `unresolved`, so the caller can say "skipped N" truthfully.
//   · A missing token is NOT a failure: the session still starts and the MCP
//     answers 401 honestly (same as the http path today).

// `probeMcpBridge` lives in mcp-bridge-probe.mjs (local filesystem lookup only)
// so this module stays pure and both `facet chat` and `facet work` share it.

import path from "node:path";

/** Harnesses whose ACP adapter accepts `type:"http"` MCP rows.
 *  codex 于 2026-12-21 加入（change add-acp-obligation-mcp）：codex-acp 0.16.0 原生
 *  二进制 strings 显示解析 McpServerStdio/Http/Sse/Acp；此前 `harnessMcpTransport("codex")`
 *  是 unknown → 平台义务 MCP 在这个 429 阶梯终点车道永远拿不到行。真机
 *  （facet chat --harness codex-acp）实测 http 行进 session/new 并被 codex-acp 接收。 */
export const HTTP_MCP_HARNESSES = Object.freeze(["claude", "acp", "codex"]);
/** Harnesses that only speak stdio MCP; they need the supergateway bridge. */
export const STDIO_MCP_HARNESSES = Object.freeze(["doubao"]);

// Tide lane names (`doubao-acp` / `claude-acp` / `codex-acp`) are what a work
// node's FACET_WORK_ACP_SPEC carries; the transport table speaks catalog names.
// Without this mapping a Windows work node's sessions saw `unknown-harness` and
// every MCP row (obligations included) was reported unavailable.
const ACP_LANE_TO_CATALOG = Object.freeze({
  "doubao-acp": "doubao",
  "claude-acp": "claude",
  "codex-acp": "codex",
});

function normalizeHarness(harness) {
  const h = String(harness ?? "").trim().toLowerCase();
  return ACP_LANE_TO_CATALOG[h] ?? h;
}

/**
 * Which transport a harness speaks for MCP rows: "http" | "stdio" | "unknown".
 * An unknown harness is never assumed to accept either shape.
 */
export function harnessMcpTransport(harness) {
  const h = normalizeHarness(harness);
  if (HTTP_MCP_HARNESSES.includes(h)) return "http";
  if (STDIO_MCP_HARNESSES.includes(h)) return "stdio";
  return "unknown";
}

// The bridge must be an executable the caller found AND absolute paths for both
// the runtime (`command`, absolute node) and the bridge script (`script`): the
// ACP SDK's row schema requires `command` to be absolute (`zAbsolutePath`) and
// doubao's stdio helper spawns with EXACTLY the row env, so a bare `npx` or a
// relative script path would be refused on the wire.
function bridgeCommand(bridge) {
  if (!bridge || bridge.available !== true) return { ok: false, reason: "no-bridge-command" };
  const command = typeof bridge.command === "string" ? bridge.command.trim() : "";
  if (!command) return { ok: false, reason: "no-bridge-command" };
  if (!path.isAbsolute(command)) return { ok: false, reason: "bridge-not-absolute" };
  const script = typeof bridge.script === "string" ? bridge.script.trim() : "";
  if (!script || !path.isAbsolute(script)) return { ok: false, reason: "no-bridge-script" };
  return { ok: true, command, script };
}

// Row headers as `--header "Name: Value"` argv pairs. Forwarding every header
// (not just Bearer Authorization) keeps parity with the http row: whatever the
// upstream assembler put on the row is what the bridge sends on the wire.
function headerArgs(row) {
  const headers = Array.isArray(row?.headers) ? row.headers : [];
  const args = [];
  for (const header of headers) {
    if (!header || !trimmedName(header.name)) continue;
    if (typeof header.value !== "string") continue;
    args.push("--header", `${trimmedName(header.name)}: ${header.value}`);
  }
  return args;
}

function stdioRowFor(row, bridge, stdioEnv = []) {
  const name = String(row?.name ?? "").trim();
  const url = typeof row?.url === "string" ? row.url.trim() : "";
  if (!name || !url) return null; // never emit a row we cannot point somewhere
  const args = [bridge.script, "--url", url, ...headerArgs(row)];
  // env 是 doubao ACP schema 的必填字段（2026-12-18 实测：缺 env → session/new
  // -32602 "Invalid params"，且 http 行被明确拒绝 "Only stdio MCP servers are
  // supported"）。桥本身不读环境变量（头走 argv），但 doubao helper 把子进程
  // env 置为这里声明的列表：macOS 上空数组也能起（helper 补 __CF_USER_TEXT_ENCODING），
  // Windows 上空环境块 node.exe 起不来 → HELPER_UNAVAILABLE（2026-12-31 真机定
  // 位，见 stdio-mcp-env.mjs）。所以由调用方注入平台基础 env，这里只做合并。
  return { type: "stdio", name, command: bridge.command, args, env: mergeStdioEnv([], stdioEnv) };
}

// 行自身的 env 优先；基础 env 只补缺失的名字（绝不覆盖行里显式声明的值）。
function mergeStdioEnv(env, baseEnv) {
  const out = [];
  const have = new Set();
  for (const item of Array.isArray(env) ? env : []) {
    const name = trimmedName(item?.name);
    if (!name || typeof item?.value !== "string") continue;
    have.add(name);
    out.push({ name, value: item.value });
  }
  for (const item of Array.isArray(baseEnv) ? baseEnv : []) {
    const name = trimmedName(item?.name);
    if (!name || typeof item?.value !== "string" || have.has(name)) continue;
    have.add(name);
    out.push({ name, value: item.value });
  }
  return out;
}

function noneResult(declared) {
  if (declared > 0) return { mode: "none", rows: [], unresolved: declared, reason: "no-endpoints" };
  return { mode: "none", rows: [], unresolved: 0, reason: "no-declared" };
}

/**
 * Map `acpPackMcpServers` rows to the shape a harness accepts.
 *
 * @param {object} [input]
 * @param {string} [input.harness]  target harness name (`claude`/`acp`/`codex`/`doubao`)
 * @param {object[]} [input.rows]   rows from `acpPackMcpServers` (never raw refs)
 * @param {object[]} [input.stdioRows] 原生 stdio 行（平台义务面的 library 等）
 * @param {object} [input.bridge]   `{available:boolean, command:string}` — caller-probed
 * @param {Array<{name:string,value:string}>} [input.stdioEnv]  stdio transport 的行要补的基础 env（Windows 系统变量；由调用方用 stdioBaseEnv() 注入，本模块保持纯）
 * @param {number} [input.declared] how many MCP refs the pack declared in total
 * @returns {{mode:"http"|"stdio"|"none"|"unavailable", rows:object[], unresolved:number, reason?:string}}
 *   `unresolved` is the same "declared but not on the wire" count in every mode:
 *   for `http` it is 0 unless the upstream assembler skipped entries; for `stdio`
 *   it also counts rows we could not bridge; for `none` it is the declaration
 *   count. `rows` is always exactly what may be sent — never a guessed row.
 */
export function mcpRowsForHarness({ harness, rows, stdioRows, bridge, stdioEnv, declared } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const baseEnv = Array.isArray(stdioEnv) ? stdioEnv : [];
  // 原生 stdio 行（平台义务 MCP：知库 library-mcp.js）是 ACP 协议的公共子集，
  // 三种 harness 都能收——不经过 supergateway，也不占 pack 声明的分母。
  const native = Array.isArray(stdioRows)
    ? stdioRows.filter((r) => r && r.type === "stdio" && trimmedName(r.name) && typeof r.command === "string" && r.command.trim())
    : [];
  const declaredCount = Number.isFinite(declared) ? Math.max(0, Math.trunc(declared)) : 0;

  // Zero rows: nothing to send, nothing to refuse. This precedes the transport
  // table so an unknown harness with no rows is still a clean "none", and a
  // doubao session with no bridge is not failed when there is nothing to bridge.
  if (list.length === 0 && native.length === 0) return noneResult(declaredCount);

  const transport = harnessMcpTransport(harness);

  if (transport === "http") {
    // Byte-for-byte what was assembled upstream; only the array is copied.
    // Entries the upstream assembler skipped (builtin-local / no endpoint) never
    // reach us, so `declared - rows` is the only truthful "N skipped" count —
    // same accounting as the stdio/none branches (review 2.1 §3: it used to be
    // hard-coded 0 and hid the skips).
    //
    // ACP v1 stdio rows (claude-agent-acp 0.115.x) MUST omit `type`: its
    // sdkMcpServers() treats only `{type:"http"|"sse"}`, `{type:"acp"}`, and
    // no-`type` rows as servers; a `{type:"stdio"}` native row is silently
    // ignored. Normalize every native row to the wire shape for this harness.
    const skipped = Math.max(0, declaredCount - list.length);
    return { mode: "http", rows: [...list.slice(), ...native.map((row) => stdioWireRow(row, "http"))], unresolved: skipped };
  }

  if (transport === "stdio") {
    const nativeWire = native.map((row) => stdioWireRow(row, "stdio", baseEnv));
    // 只有原生 stdio 行、没有 http 行 → 不需要桥；直接发。
    if (list.length === 0) {
      return { mode: "stdio", rows: nativeWire, unresolved: Math.max(0, declaredCount) };
    }
    const resolved = bridgeCommand(bridge);
    if (!resolved.ok) return { mode: "unavailable", rows: [], unresolved: 0, reason: resolved.reason };
    const bridged = [];
    for (const row of list) {
      const mapped = stdioRowFor(row, resolved, baseEnv);
      if (mapped) bridged.push(mapped);
    }
    // A row that cannot yield a valid stdio row (no name, no url) is dropped
    // rather than guessed at — but it MUST still be counted: a silent drop is
    // exactly the "prompt says connected, tools missing" shape this change
    // exists to kill. `declared` may exceed `rows` (upstream skips), and `rows`
    // may exceed what we could bridge, so the honest denominator is the larger.
    const expected = Math.max(declaredCount, list.length);
    const all = [...bridged, ...nativeWire];
    // If nothing survived, the session still opens with an honest "none".
    if (all.length === 0) return noneResult(expected);
    const skipped = expected > bridged.length ? expected - bridged.length : 0;
    return { mode: "stdio", rows: all, unresolved: skipped };
  }

  // Unknown harness: neither shape can be assumed, and passing the http rows
  // through would be guessing that it accepts them.
  return { mode: "unavailable", rows: [], unresolved: 0, reason: "unknown-harness" };
}

// Internal stdio rows carry `type:"stdio"` as a transport tag. On the wire,
// doubao accepts (and its helper expects) that explicit tag, while ACP v1
// HTTP harnesses (claude/acp/codex) model stdio as the branch WITH NO `type`.
// Strip or add the tag at this single harness boundary; never mutate the caller.
function stdioWireRow(row, transport, stdioEnv = []) {
  const args = Array.isArray(row?.args) ? row.args.map(String) : [];
  const env = Array.isArray(row?.env)
    ? row.env
        .filter((e) => e && trimmedName(e.name) && typeof e.value === "string")
        .map((e) => ({ name: trimmedName(e.name), value: e.value }))
    : [];
  const out = {
    name: trimmedName(row?.name),
    command: typeof row?.command === "string" ? row.command.trim() : "",
    args,
    env,
  };
  if (transport === "stdio") {
    out.type = "stdio";
    // doubao（stdio transport）的 helper 用行 env 原样当子进程环境：Windows 上
    // 必须带基础系统变量，否则 node 起不来（见 stdio-mcp-env.mjs）。
    out.env = mergeStdioEnv(env, stdioEnv);
  }
  if (row?._meta && typeof row._meta === "object") out._meta = row._meta;
  return out;
}

function trimmedName(name) {
  return typeof name === "string" ? name.trim() : "";
}
