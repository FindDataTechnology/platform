#!/usr/bin/env node
// ── Wake segments: C5 log fields (cut-cold-wake-latency 3.1) ────────────────
//
// 3.1 adds `mcp_ready_ms`, `mcp_timeout_count` and `first_token` to the wake
// telemetry. The log line must stay one line, keep the existing fields, and
// render an unmeasured value as `?` (never a fabricated 0). The timeout count
// comes from the child's stderr lines (the SDK does not forward them), so the
// parser is pinned here.
//
//   node --test scripts/test-wake-metrics.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { formatWakeLine, parseStartupTimeoutLine } from "../lib/wake-metrics.js";

test("wake line carries all segments including mcp_ready_ms / mcp_timeout_count", () => {
  const line = formatWakeLine({
    totalMs: 12345,
    profileMs: 2345,
    spawnHandshakeMs: 10000,
    mcpReadyMs: 10000,
    declared: 41,
    unreachable: 2,
    timeoutCount: 1,
    budgetMs: 1500,
    tiered: false,
    deferred: 0,
  });
  assert.equal(
    line,
    "[wake] total=12345ms profile=2345ms spawn+handshake=10000ms mcp_ready_ms=10000ms " +
      "mcp_declared=41 mcp_unreachable=2 mcp_timeout_count=1 mcp_budget_ms=1500 " +
      "tiered=0 deferred=0",
  );
  assert.equal(line.includes("\n"), false, "分段必须是一行");
});

test("unmeasured segments render as ? (not a fabricated 0)", () => {
  const line = formatWakeLine({ totalMs: 900, tiered: true });
  assert.match(line, /profile=\?ms/);
  assert.match(line, /mcp_ready_ms=\?ms/);
  assert.match(line, /mcp_timeout_count=\?/);
  assert.match(line, /mcp_unreachable=\?/);
  assert.match(line, /tiered=1/);
  assert.match(line, /deferred=0/, "deferred 未分级时是真实的 0");
});

test("child stderr timeout lines yield the server name (sync + operation timeout)", () => {
  assert.equal(
    parseStartupTimeoutLine(
      "mcp-client(eastmoney): connection attempt failed: mcp-client(eastmoney): startup timed out",
    ),
    "eastmoney",
  );
  assert.equal(
    parseStartupTimeoutLine("mcp-client(law): connection attempt failed: MCP operation timed out"),
    "law",
  );
});

test("non-timeout failures and unrelated lines are not counted", () => {
  assert.equal(
    parseStartupTimeoutLine("mcp-client(law): connection attempt failed: connect ECONNREFUSED"),
    null,
  );
  assert.equal(parseStartupTimeoutLine("mcp-client(law): giving up after 5 attempts"), null);
  assert.equal(parseStartupTimeoutLine(""), null);
  assert.equal(parseStartupTimeoutLine(undefined), null);
});

// The gap the whole 2026-12-03 saga hid behind: `mcp_declared` counts what was
// WRITTEN, not what the model can call. A wake read `declared=40 unreachable=1`
// for a day while fd-open-data-mcp was absent from the roster — the patch was
// correct and a live-runtime rewrite kept resetting its budget to 4s.
import { unregisteredServers, formatUnregisteredLine } from "../lib/wake-metrics.js";

test("a declared server missing from the registry is named", () => {
  const declared = ["actions", "fd-open-data-mcp", "fd-memory", "library"];
  const registered = ["actions", "library", "fd-memory"]; // byServer keys
  assert.deepEqual(unregisteredServers(declared, registered), ["fd-open-data-mcp"]);
});

test("a fully registered roster reports nothing", () => {
  const declared = ["a", "b"];
  assert.deepEqual(unregisteredServers(declared, ["a", "b"]), []);
  assert.equal(formatUnregisteredLine([]), null);
});

test("the line names every missing server, deduped, one line", () => {
  const line = formatUnregisteredLine(["fd-open-data-mcp", "fd-open-data-mcp", "trade"]);
  assert.equal(line, "[wake] unregistered_mcp=2 :: fd-open-data-mcp, trade");
  assert.equal(line.includes("\n"), false);
});

test("raw mcp__<server>__<tool> names are reduced to their server", () => {
  const names = ["mcp__fd-open-data-mcp__data_flow_list", "mcp__fd-open-data-mcp__read_series", "mcp__trade__x"];
  assert.deepEqual(unregisteredServers(["fd-open-data-mcp", "trade", "absent"], names), ["absent"]);
});
