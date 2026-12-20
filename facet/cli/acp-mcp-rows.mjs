#!/usr/bin/env node
// ── harness → ACP `session/new` MCP rows (pure, zero IO) ────────────────────
//
// `acpPackMcpServers` (facet.js) is the ONE place that turns a pack's MCP refs
// into wire rows: it skips `builtin-local`, skips refs with no endpoint (never
// guesses a URL), and attaches `Authorization: Bearer <wgk-key>` when a key is
// present. This module is downstream of it on purpose: it takes those already
// assembled rows and decides *how* a given harness can receive them.
//
//   http   claude / acp      — the adapter accepts `type:"http"` rows; unchanged.
//   stdio  doubao            — stdio-only ACP: each row is bridged through
//                              `npx -y supergateway --streamableHttp <url>`
//                              ([--oauth2Bearer <token>]), same name/url as the
//                              http row it came from.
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

import path from "node:path";

/** Harnesses whose ACP adapter accepts `type:"http"` MCP rows. */
export const HTTP_MCP_HARNESSES = Object.freeze(["claude", "acp"]);
/** Harnesses that only speak stdio MCP; they need the supergateway bridge. */
export const STDIO_MCP_HARNESSES = Object.freeze(["doubao"]);

function normalizeHarness(harness) {
  return String(harness ?? "").trim().toLowerCase();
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

// The bridge must be an executable the caller found AND an absolute path: the
// ACP SDK's row schema requires `command` to be absolute (`zAbsolutePath`), so
// a bare "npx" is refused here rather than sent and rejected on the wire.
function bridgeCommand(bridge) {
  if (!bridge || bridge.available !== true) return { ok: false, reason: "no-bridge-command" };
  const command = typeof bridge.command === "string" ? bridge.command.trim() : "";
  if (!command) return { ok: false, reason: "no-bridge-command" };
  if (!path.isAbsolute(command)) return { ok: false, reason: "bridge-not-absolute" };
  return { ok: true, command };
}

// Pull the bearer token back out of the row's own headers. Absent (or a
// non-Bearer scheme) yields "" — the row is still bridged, just unauthenticated.
function bearerToken(row) {
  const headers = Array.isArray(row?.headers) ? row.headers : [];
  for (const header of headers) {
    if (!header || String(header.name ?? "").toLowerCase() !== "authorization") continue;
    const match = /^Bearer\s+(\S+)\s*$/i.exec(String(header.value ?? ""));
    if (match) return match[1];
  }
  return "";
}

function stdioRowFor(row, command) {
  const name = String(row?.name ?? "").trim();
  const url = typeof row?.url === "string" ? row.url.trim() : "";
  if (!name || !url) return null; // never emit a row we cannot point somewhere
  const args = ["-y", "supergateway", "--streamableHttp", url];
  const token = bearerToken(row);
  if (token) args.push("--oauth2Bearer", token);
  // env 是 doubao ACP schema 的必填字段（2026-12-18 实测：缺 env → session/new
  // -32602 "Invalid params"，且 http 行被明确拒绝 "Only stdio MCP servers are
  // supported"）。空数组 = 继承进程环境，正是我们要的。
  return { type: "stdio", name, command, args, env: [] };
}

function noneResult(declared) {
  if (declared > 0) return { mode: "none", rows: [], unresolved: declared, reason: "no-endpoints" };
  return { mode: "none", rows: [], unresolved: 0, reason: "no-declared" };
}

/**
 * Map `acpPackMcpServers` rows to the shape a harness accepts.
 *
 * @param {object} [input]
 * @param {string} [input.harness]  target harness name (`claude`/`acp`/`doubao`)
 * @param {object[]} [input.rows]   rows from `acpPackMcpServers` (never raw refs)
 * @param {object} [input.bridge]   `{available:boolean, command:string}` — caller-probed
 * @param {number} [input.declared] how many MCP refs the pack declared in total
 * @returns {{mode:"http"|"stdio"|"none"|"unavailable", rows:object[], unresolved:number, reason?:string}}
 *   `unresolved` is the same "declared but not on the wire" count in every mode:
 *   for `http` it is 0 unless the upstream assembler skipped entries; for `stdio`
 *   it also counts rows we could not bridge; for `none` it is the declaration
 *   count. `rows` is always exactly what may be sent — never a guessed row.
 */
export function mcpRowsForHarness({ harness, rows, bridge, declared } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const declaredCount = Number.isFinite(declared) ? Math.max(0, Math.trunc(declared)) : 0;

  // Zero rows: nothing to send, nothing to refuse. This precedes the transport
  // table so an unknown harness with no rows is still a clean "none", and a
  // doubao session with no bridge is not failed when there is nothing to bridge.
  if (list.length === 0) return noneResult(declaredCount);

  const transport = harnessMcpTransport(harness);

  if (transport === "http") {
    // Byte-for-byte what was assembled upstream; only the array is copied.
    // Entries the upstream assembler skipped (builtin-local / no endpoint) never
    // reach us, so `declared - rows` is the only truthful "N skipped" count —
    // same accounting as the stdio/none branches (review 2.1 §3: it used to be
    // hard-coded 0 and hid the skips).
    const skipped = Math.max(0, declaredCount - list.length);
    return { mode: "http", rows: list.slice(), unresolved: skipped };
  }

  if (transport === "stdio") {
    const resolved = bridgeCommand(bridge);
    if (!resolved.ok) return { mode: "unavailable", rows: [], unresolved: 0, reason: resolved.reason };
    const bridged = [];
    for (const row of list) {
      const mapped = stdioRowFor(row, resolved.command);
      if (mapped) bridged.push(mapped);
    }
    // A row that cannot yield a valid stdio row (no name, no url) is dropped
    // rather than guessed at — but it MUST still be counted: a silent drop is
    // exactly the "prompt says connected, tools missing" shape this change
    // exists to kill. `declared` may exceed `rows` (upstream skips), and `rows`
    // may exceed what we could bridge, so the honest denominator is the larger.
    const expected = Math.max(declaredCount, list.length);
    // If nothing survived, the session still opens with an honest "none".
    if (bridged.length === 0) return noneResult(expected);
    const skipped = expected > bridged.length ? expected - bridged.length : 0;
    return { mode: "stdio", rows: bridged, unresolved: skipped };
  }

  // Unknown harness: neither shape can be assumed, and passing the http rows
  // through would be guessing that it accepts them.
  return { mode: "unavailable", rows: [], unresolved: 0, reason: "unknown-harness" };
}
