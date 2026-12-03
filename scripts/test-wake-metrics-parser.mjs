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
import { parseStartupTimeoutLine, MCP_CLIENT_LINE } from "../lib/wake-metrics.js";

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

test("every client diagnostic on stderr is forwardable, not just the failures", () => {
  // The bridge used to drop these after `#ready`, so a server could be
  // disconnected for hours with its own explanation thrown away. The filter is
  // "this line is about a server", not "this line reports a failure" — the
  // connect/disconnect transitions are evidence too.
  for (const line of [
    "mcp-client(fd-open-data-mcp): connection attempt failed: timed out",
    "mcp-client(steward): server is disconnected",
    "mcp-client(library): reconnected and re-synced tools (attempt 1/200)",
  ]) {
    assert.ok(MCP_CLIENT_LINE.test(line), `should forward: ${line}`);
  }
  // Must not catch every line of stderr — that would flood the platform log.
  for (const line of [
    "[dsh-bridge] child process spawned at +21ms",
    "some unrelated library warning",
    "",
  ]) {
    assert.equal(MCP_CLIENT_LINE.test(line), false, `should not forward: ${line}`);
  }
});
