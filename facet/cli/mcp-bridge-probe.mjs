// Local HTTP→stdio MCP bridge probe shared by `facet chat` and `facet work`.
//
// D2 (add-doubao-mcp-parity, 2026-12-21 real-device fix): the stdio bridge is
// our own local script — `node <abs http-mcp-stdio-bridge.mjs> --url <url>
// --header …` — not `npx -y supergateway`: doubao's ACP stdio helper spawns
// children with EXACTLY the row's env (env:[] → no PATH → npx died in 28ms;
// adding PATH/HOME cold-downloaded supergateway and hit mcp_start_timeout).
// Availability = absolute node (`process.execPath`) + the script exists beside
// the CLI source or its dist bundle; `FACET_MCP_BRIDGE_SCRIPT` overrides the
// lookup (tests / non-standard layouts). Never a network probe.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function probeMcpBridge(env = process.env) {
  const command = process.execPath;
  if (!command || !path.isAbsolute(command)) return { available: false, command: null };
  const explicit = trimmed(env?.FACET_MCP_BRIDGE_SCRIPT);
  if (explicit) {
    const abs = path.resolve(explicit);
    return fs.existsSync(abs) ? { available: true, command, script: abs } : { available: false, command: null };
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const candidate of [path.join(here, "http-mcp-stdio-bridge.mjs"), path.resolve(here, "..", "http-mcp-stdio-bridge.mjs")]) {
    if (fs.existsSync(candidate)) return { available: true, command, script: candidate };
  }
  return { available: false, command: null };
}

/** Absolute path to the ability gateway script (same lookup discipline as the bridge). */
export function probeAbilityGateway(env = process.env) {
  const command = process.execPath;
  if (!command || !path.isAbsolute(command)) return { available: false, command: null };
  const explicit = trimmed(env?.FACET_MCP_ABILITY_GATEWAY_SCRIPT);
  if (explicit) {
    const abs = path.resolve(explicit);
    return fs.existsSync(abs) ? { available: true, command, script: abs } : { available: false, command: null };
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const candidate of [path.join(here, "mcp-ability-gateway.mjs"), path.resolve(here, "..", "mcp-ability-gateway.mjs")]) {
    if (fs.existsSync(candidate)) return { available: true, command, script: candidate };
  }
  return { available: false, command: null };
}
