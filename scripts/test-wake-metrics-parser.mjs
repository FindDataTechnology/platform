#!/usr/bin/env node
// The wake line's mcp_timeout_count used to count ONLY "connection attempt
// failed: … timed out". A server whose transport connects and whose tool
// SYNC is then rolled back lands in dsh-mcp-client's `lost()` path: transport
// closed, tools cleared, reconnect scheduled, list_mcp_resources answering
// "server is disconnected". That is a server lost in this wake, and it was not
// counted — measured 2026-12-03: mcp_timeout_count=0 while the server was
// absent from the model roster.
//
// Run: node --test scripts/test-wake-metrics-parser.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseStartupTimeoutLine } from "../lib/wake-metrics.js";

test("still counts a startup budget timeout", () => {
  assert.equal(
    parseStartupTimeoutLine("mcp-client(fd-open-data-mcp): connection attempt failed: startup timed out"),
    "fd-open-data-mcp",
  );
});

test("counts a rolled-back tool sync, which also leaves the server tool-less", () => {
  assert.equal(parseStartupTimeoutLine("mcp-client(fd-open-data-mcp): tool synchronization failed"), "fd-open-data-mcp");
  assert.equal(parseStartupTimeoutLine("mcp-client(fd-open-data-mcp): tool synchronization timed out"), "fd-open-data-mcp");
  assert.equal(
    parseStartupTimeoutLine("mcp-client(fd-open-data-mcp): initial connection or tool synchronization failed"),
    "fd-open-data-mcp",
  );
});

test("ignores lines that are not a wake-time server loss", () => {
  assert.equal(parseStartupTimeoutLine("mcp-client(x): reconnected and re-synced tools (attempt 1/200)"), null);
  assert.equal(parseStartupTimeoutLine("[dsh-bridge] child process spawned at +21ms"), null);
  assert.equal(parseStartupTimeoutLine(undefined), null);
});
