#!/usr/bin/env node
// ── Off-mode byte snapshot (cell-mcp-scoped-isolation 1.6) ───────────────────
//
// The whole change is gated on `MCP_SCOPE_MODE` being exactly `cell`/`tenant`.
// DEFAULT OFF must compose EXACTLY the bytes the pre-change writer emitted —
// not "the same set", the same bytes. This test composes a fixture that carries
// every input dimension (mcp.json + DB + focus + overlay) under three inputs:
//
//   - missing (env unset)
//   - "off"
//   - an unknown literal ("GROUP")
//
// and compares BOTH composition outputs — `mcp.patch.yml` (the connection set)
// and `tool-filter.json` (the tool face) — byte-for-byte against baselines
// captured from the commit immediately before phase 1 (c133d686, the parent of
// a5581b04). The comparator is pinned with a true-red case: mutating one byte
// of a composed output MUST fail the comparison, so a green run cannot be a
// no-op assertion.
//
//   node --test scripts/test-mcp-compose-off-snapshot.mjs

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, after } from "node:test";

import {
  PROFILE,
  compose,
  outputPaths,
  seedDb,
  seedFiles,
} from "./fixtures/mcp-compose-off-scenario.mjs";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FIXTURES = join(REPO_ROOT, "scripts", "fixtures");
const GOLDEN_PATCH = join(FIXTURES, "mcp-compose-off.golden.yml");
const GOLDEN_FILTER = join(FIXTURES, "mcp-compose-off-tool-filter.golden.json");

const TMP = mkdtempSync(join(tmpdir(), "mcp-compose-off-"));
const HOME = join(TMP, "home");
const DIRS = { dshHome: HOME, profileName: PROFILE, mcpConfig: join(HOME, "mcp.json") };

// Deterministic environment: every ambient knob the writer reads is pinned or
// cleared before the modules under test are imported.
const SAVED = {};
const ENV_KEYS = [
  "MCP_SCOPE_MODE", "CELL_ID", "CELL_MCP_BUDGET", "CELL_MCP_HARD_LIMIT", "CELL_MCP_SOFT_LIMIT",
  "PACK_BASELINE_MCP", "MCP_STARTUP_TIMEOUT_MS", "MCP_STARTUP_CORE", "MCP_SATELLITE_HOST_URL",
  "BROWSER_LANE", "BROWSER_SHARED_MCP_URL", "BROWSER_SHARED_CELLS", "BROWSER_RUNTIME_PATH",
  "BROWSER_CHROMIUM_PATH", "BROWSER_MCP_CLI", "BROWSER_CDP_ENDPOINT",
  "CELL_MEMORY_ENABLED", "CELL_MEMORY_URL", "CELL_MEMORY_PLATFORM_TOKEN", "CELL_MEMORY_DATA",
  "DB_PATH", "PLATFORM_DATA_DIR", "DSH_HOME", "MCP_CONFIG_PATH",
];
for (const k of ENV_KEYS) SAVED[k] = process.env[k];
process.env.DB_PATH = join(TMP, "platform.db");
process.env.PLATFORM_DATA_DIR = join(TMP, "data");
process.env.DSH_HOME = HOME;
process.env.MCP_CONFIG_PATH = DIRS.mcpConfig;
process.env.MCP_STARTUP_TIMEOUT_MS = "3000";
process.env.PACK_BASELINE_MCP = "pack-baseline";
for (const k of [
  "MCP_SCOPE_MODE", "CELL_ID", "CELL_MCP_BUDGET", "CELL_MCP_HARD_LIMIT", "CELL_MCP_SOFT_LIMIT",
  "MCP_STARTUP_CORE", "MCP_SATELLITE_HOST_URL", "BROWSER_LANE", "BROWSER_SHARED_MCP_URL",
  "BROWSER_SHARED_CELLS", "BROWSER_RUNTIME_PATH", "BROWSER_CHROMIUM_PATH", "BROWSER_MCP_CLI",
  "BROWSER_CDP_ENDPOINT", "CELL_MEMORY_ENABLED", "CELL_MEMORY_URL", "CELL_MEMORY_PLATFORM_TOKEN",
  "CELL_MEMORY_DATA",
]) delete process.env[k];

const CWD = seedFiles(DIRS);
process.chdir(CWD);
await seedDb();
const { writeMcpPatch } = await import("../dsh-profile.js");

after(() => {
  process.chdir(REPO_ROOT);
  rmSync(TMP, { recursive: true, force: true });
  for (const [k, v] of Object.entries(SAVED)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// ── Byte comparator (the thing the red case proves is sensitive) ─────────────
function assertBytesEqual(actual, expected, label) {
  const a = Buffer.isBuffer(actual) ? actual : Buffer.from(String(actual));
  const e = Buffer.isBuffer(expected) ? expected : Buffer.from(String(expected));
  if (a.equals(e)) return;
  let at = 0;
  while (at < Math.min(a.length, e.length) && a[at] === e[at]) at++;
  throw new Error(
    `${label}: output drifted from the pre-change baseline at byte ${at} ` +
      `(actual ${a.length} bytes, baseline ${e.length} bytes)\n` +
      `  actual   …${a.subarray(Math.max(0, at - 30), at + 30).toString("utf8")}…\n` +
      `  baseline …${e.subarray(Math.max(0, at - 30), at + 30).toString("utf8")}…`,
  );
}

const readOutputs = () => {
  const paths = outputPaths(DIRS);
  return {
    patch: readFileSync(paths.patch),
    filter: readFileSync(paths.toolFilter),
  };
};

function setMode(value) {
  if (value === undefined) delete process.env.MCP_SCOPE_MODE;
  else process.env.MCP_SCOPE_MODE = value;
}

// ── The three off-equivalent inputs ─────────────────────────────────────────
for (const mode of [undefined, "off", "GROUP"]) {
  test(`mode ${mode === undefined ? "<missing>" : `"${mode}"`}: patch + tool-filter are byte-identical to the pre-change baseline`, async () => {
    setMode(mode);
    try {
      await compose({ writeMcpPatch }, DIRS);
      const out = readOutputs();
      assertBytesEqual(out.patch, readFileSync(GOLDEN_PATCH), "mcp.patch.yml");
      assertBytesEqual(out.filter, readFileSync(GOLDEN_FILTER), "tool-filter.json");
    } finally {
      setMode(undefined);
    }
  });
}

// A green comparison proves nothing unless a one-byte drift fails it.
test("true red: a single mutated byte must fail the comparator", async () => {
  setMode("off");
  try {
    await compose({ writeMcpPatch }, DIRS);
    const golden = readFileSync(GOLDEN_PATCH);
    const drifted = Buffer.from(golden);
    // Flip the last content byte: same length, one differing byte, readable
    // bytes otherwise. Any byte would do; the point is that ONE is enough.
    drifted[drifted.length - 2] = drifted[drifted.length - 2] ^ 0x01;
    assert.throws(
      () => assertBytesEqual(drifted, golden, "mutated mcp.patch.yml"),
      /output drifted from the pre-change baseline at byte/,
      "the byte comparator must reject a one-byte mutation",
    );

    // And the live composition is NOT already drifted (mutation was local).
    assertBytesEqual(readFileSync(outputPaths(DIRS).patch), golden, "live mcp.patch.yml");
  } finally {
    setMode(undefined);
  }
});

test("true red: one mutated byte in the tool-filter output must fail too", () => {
  const golden = readFileSync(GOLDEN_FILTER);
  const drifted = Buffer.from(golden);
  drifted[0] = drifted[0] === 0x7b ? 0x5b : 0x7b; // { -> [ or [ -> {
  assert.throws(
    () => assertBytesEqual(drifted, golden, "mutated tool-filter.json"),
    /output drifted from the pre-change baseline at byte/,
  );
});
