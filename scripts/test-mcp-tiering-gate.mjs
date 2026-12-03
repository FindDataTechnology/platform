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
// Run: node --test scripts/test-mcp-tiering-gate.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const SRC = readFileSync(new URL("../server.js", import.meta.url), "utf8");

test("tiering is not gated on the hot-swap flag", () => {
  const tiered = SRC.match(/const tieredStartup =[^;]*;/);
  assert.ok(tiered, "tieredStartup declaration must exist");
  assert.ok(
    !tiered[0].includes("PLATFORM_MCP_HOTSWAP"),
    "tieredStartup must not read PLATFORM_MCP_HOTSWAP (that coupling disabled tiering in production)",
  );
  assert.match(tiered[0], /MCP_STARTUP_TIERING/, "MCP_STARTUP_TIERING stays the rollback");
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
