#!/usr/bin/env node
// ── Tiering gating (2026-12-03 incident) ────────────────────────────────────
//
// The boot writes only the core MCP set and defers the rest, then writes the
// full patch and either relies on the HMR swap (hot-swap on) or restarts the
// child (hot-swap off, the production shape).
//
// Tiering used to share ONE flag with hot-swap. Production runs
// PLATFORM_MCP_HOTSWAP=0, so tiering never ran: the boot composed all 39
// servers and paid for them in the handshake (`[wake] total=42377ms
// spawn+handshake=17652ms mcp_declared=39 tiered=0`, measured 2026-12-03).
// The deferred write names fd-open-data-mcp in its own comment as the server it
// puts back; that repair never executed. These pin the split so the two
// concerns cannot be re-tied.
//
// 2026-12-08 reversal (live evidence, dsh-profile.js:1105-1119): the split
// above let production tier with hot-swap off, but the deferred write then had
// no delivery channel — the child was restarted into the SAME boot composition,
// so "deferred 20 server(s)" still yielded a registry of 11 servers / 101 tools
// and no mcp-client for the deferred ones. Tiering without hot-swap is now off
// by construction. This test pins the CURRENT rule with behavior, not source
// grep, so a future re-tie has to argue against the evidence:
//   - MCP_STARTUP_TIERING=0 is the rollback              → off
//   - PLATFORM_MCP_HOTSWAP=0 means no delivery channel   → off
//   - otherwise                                          → on
//
// Run: node --test scripts/test-mcp-tiering-gate.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const SRC = readFileSync(new URL("../server.js", import.meta.url), "utf8");
const { mcpTieringEnabled } = await import("../dsh-profile.js");

test("tiering: on by default, off via MCP_STARTUP_TIERING, off without a hot-swap channel", () => {
  assert.equal(mcpTieringEnabled({}), true, "tiering is on by default");
  assert.equal(mcpTieringEnabled({ MCP_STARTUP_TIERING: "1" }), true);
  assert.equal(mcpTieringEnabled({ MCP_STARTUP_TIERING: "0" }), false, "MCP_STARTUP_TIERING=0 stays the rollback");
  assert.equal(
    mcpTieringEnabled({ PLATFORM_MCP_HOTSWAP: "0" }),
    false,
    "hot-swap off has no delivery channel for a deferred write (live 2026-12-08)",
  );
  assert.equal(mcpTieringEnabled({ PLATFORM_MCP_HOTSWAP: "1" }), true);
  // The boot path must consume the one predicate, never re-implement the flags.
  const tiered = SRC.match(/const tieredStartup =[^;]*;/);
  assert.ok(tiered, "tieredStartup declaration must exist");
  assert.match(tiered[0], /mcpTieringEnabled\(/, "tieredStartup must go through mcpTieringEnabled()");
});

test("with hot-swap off the deferred write is followed by a child restart", () => {
  const block = SRC.slice(SRC.indexOf("if (tieredStartup) {"));
  assert.ok(block.includes("hotswapDisabled"), "the deferred block must branch on hot-swap being disabled");
  assert.match(block, /dshBridge\.restart\(/, "hot-swap off means the child must be rebuilt to load the deferred servers");
  assert.match(block, /mcp-tier-restart/, "the restart must be a named wake segment");
});

test("hot-swap enabled is the inverse of the disabled flag", () => {
  assert.match(SRC, /const hotswapEnabled = !hotswapDisabled;/, "one source of truth for the flag");
});
