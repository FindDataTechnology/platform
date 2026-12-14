// test/mcp-tier-boot.test.mjs — tiering must have a delivery channel
// (converge-mcp-child-tool-registry)
//
// Live failure this pins (2026-12-08, platform-test@findmail.com / cell
// 3fdc7b8e8ac03b68): PLATFORM_MCP_HOTSWAP=0, mcp.patch.yml held 27 inserts,
// --dump-config composed all 27, mcp-tier logged `deferred 20 server(s) written
// and child restarted (27 total, hot-swap off)` — and the child's tool registry
// published 11 servers / 101 tools across three generations. Tiering writes the
// non-core half for a hot-swap that is switched off, then "delivers" it by
// restarting into the same core-only boot composition. With no hot-swap the
// deferred half has no delivery channel, so the mode must be off by construction.
import test from "node:test";
import assert from "node:assert/strict";
import { mcpTieringEnabled } from "../dsh-profile.js";
import { createMcpRosterVerifier, missingDeclaredServers } from "../server/dsh-mcp-delivery.js";
import { CHILD_DIAG_LINE } from "../dsh-bridge.js";
import { MCP_CLIENT_LINE } from "../lib/wake-metrics.js";

const quiet = { log: () => {}, warn: () => {} };

test("tiering is on only when a hot-swap can deliver its deferred half", () => {
  assert.equal(mcpTieringEnabled({}), true); // default deployment: hot-swap on
  assert.equal(mcpTieringEnabled({ PLATFORM_MCP_HOTSWAP: "1" }), true);
  // THE live production shape: hot-swap off. Tiering here is a promise with no
  // delivery channel — the pre-fix formula returned true and the registry
  // stayed at the core set.
  assert.equal(mcpTieringEnabled({ PLATFORM_MCP_HOTSWAP: "0" }), false);
  // Explicit opt-out still wins.
  assert.equal(mcpTieringEnabled({ MCP_STARTUP_TIERING: "0" }), false);
  assert.equal(mcpTieringEnabled({ MCP_STARTUP_TIERING: "0", PLATFORM_MCP_HOTSWAP: "1" }), false);
});

test("27 declared vs 11 registered: red before repair, green after one rebuild", async () => {
  const declared = Array.from({ length: 27 }, (_, i) => `srv-${i}`);
  const coreOnly = declared.slice(0, 11); // the live core set
  let restarts = 0;
  let generation = "core-only";
  const verify = createMcpRosterVerifier({
    toolRegistry: async () => ({
      byServer: Object.fromEntries((generation === "core-only" ? coreOnly : declared).map((n) => [n, 1])),
    }),
    restart: async () => {
      restarts += 1;
      // A supported full rebuild: the next generation boots the whole patch.
      generation = "full";
    },
    log: quiet,
    settleMs: 40,
    pollMs: 10,
  });

  const readBack = await verify(declared, { label: "pack-install", repair: false });
  assert.equal(readBack.verified, false, "11/27 must not read as installed");
  assert.equal(readBack.missing.length, 16);
  assert.deepEqual(missingDeclaredServers(declared, coreOnly).slice(0, 3), ["srv-11", "srv-12", "srv-13"]);

  const repaired = await verify(declared, { label: "pack-install" });
  assert.equal(repaired.repaired, true);
  assert.equal(repaired.verified, true, "after the rebuild the whole declared set is proven");
  assert.equal(restarts, 1, "exactly one rebuild, not a retry loop");
});

test("a rebuild that still mounts only the core set stays red and names the miss", async () => {
  const declared = Array.from({ length: 27 }, (_, i) => `srv-${i}`);
  const verify = createMcpRosterVerifier({
    // Repair rebuilds but the child still publishes 11 — the real defect shape.
    toolRegistry: async () => ({ byServer: Object.fromEntries(declared.slice(0, 11).map((n) => [n, 1])) }),
    restart: async () => {},
    log: quiet,
    settleMs: 30,
    pollMs: 10,
  });
  const res = await verify(declared, { label: "pack-install" });
  assert.equal(res.verified, false);
  assert.equal(res.repaired, true);
  assert.equal(res.missing.length, 16);
});

// 1.2's predicate, as a committed test. Live 2026-12-08: eighteen declared
// servers vanished from the child registry and the platform log carried no
// line for any of them — the forwarding filter only knew `mcp-client(`, and a
// cordis mount failure (`failed to load/apply plugin …`) carries no such
// prefix. The bridge still forwards in this order (MCP_CLIENT_LINE feeds
// `mcp_timeout_count`, CHILD_DIAG_LINE is the broader name-carrying probe);
// mirrored here so a future narrowing of either regex goes red.
const forwardClass = (line) =>
  MCP_CLIENT_LINE.test(line) ? "mcp-client" : CHILD_DIAG_LINE.test(line) ? "child" : null;

test("child diagnostics: a mount failure without mcp-client( is forwarded by name (1.2)", () => {
  assert.equal(
    forwardClass("  <- plugin mcp-client: failed to load fd-commitment-registry"),
    "child",
    "a cordis load failure must reach the platform log, server name intact",
  );
  assert.equal(
    forwardClass("failed to apply plugin @cordisjs/plugin-mcp-client (board-read)"),
    "child",
    "an apply failure names its server too",
  );
  assert.equal(
    MCP_CLIENT_LINE.test("failed to apply plugin @cordisjs/plugin-mcp-client (board-read)"),
    false,
    "the narrow metrics prefix alone drops that line — the defect this pins",
  );
  assert.equal(
    forwardClass("mcp-client(fd-commitment-registry): connection attempt failed: timed out"),
    "mcp-client",
    "lines with the metrics prefix keep their own channel",
  );
  assert.equal(
    forwardClass('{"jsonrpc":"2.0","id":1,"result":{}}'),
    null,
    "protocol frames must never be printed",
  );
});
