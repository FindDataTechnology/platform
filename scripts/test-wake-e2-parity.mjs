#!/usr/bin/env node
// ── Wake E2 regression: dry-run → host → ONE final write ────────────────────
//
// cut-cold-wake-latency 4.2 pins the E2 boot timing that trunk already ships
// (copilot-cold-boot D3): the boot composes ONCE (dryRun), starts the satellite
// host from those entries, then performs a SINGLE real write with
// MCP_SATELLITE_HOST_URL set. The pre-E2 flow wrote a pre-host patch, started
// the host from that file (+ mcp.shared.json), then wrote a post-host patch.
// Its FINAL bytes are the contract, so this test asserts against composition
// rather than a frozen URL (the host port is dynamic in real boots):
//
//   1. the host's spawn list (entries + shared names) equals what the OLD
//      source (pre-host patch + mcp.shared.json) produced;
//   2. the single final patch is byte-identical to the old post-host write,
//      and mcp.shared.json is unchanged;
//   3. TASK_WORKER_MAX=0 skips the host and writes the pre-host (stdio) patch,
//      which is the byte-identical rollback face.
//
// Run: node --test scripts/test-wake-e2-parity.mjs

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import yaml from "js-yaml";

// The wiring module reaches paths.js, which binds PLATFORM_DATA_DIR at module
// evaluation. Import it dynamically inside each test, after withEnv has set the
// override — a static import would be hoisted above the assignment.
// scripts/test-store-override-ordering.mjs guards this rule.

const PROFILE = "platform";
const WORKSPACE = "/e2/workspace";
const HOST_URL = "http://127.0.0.1:19801";

// `fleet`/`cron` are shareable satellites; `library` is member-scoped and
// `golden-alpha` is not in the shareable set — both must keep stdio at every
// step, host or no host.
const MCP_JSON = {
  mcpServers: {
    fleet: { command: "node", args: ["server/fleet-mcp.js"], cwd: WORKSPACE },
    cron: { command: "node", args: ["server/cron-mcp.js"], cwd: WORKSPACE },
    library: { command: "node", args: ["server/library-mcp.js"], cwd: WORKSPACE },
    "golden-alpha": { command: "node", args: ["alpha.js"], cwd: WORKSPACE },
  },
};

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), "wake-e2-parity-"));
  mkdirSync(join(home, "profiles", PROFILE), { recursive: true });
  writeFileSync(join(home, "mcp.json"), JSON.stringify(MCP_JSON, null, 2));
  return home;
}

const patchPath = (home) => join(home, "profiles", PROFILE, "mcp.patch.yml");
const patchBytes = (home) => readFileSync(patchPath(home), "utf8");
const sharedBytes = (home) => readFileSync(join(home, "profiles", PROFILE, "mcp.shared.json"), "utf8");
const rows = (home) => (yaml.load(patchBytes(home)) ?? []).filter((r) => r?.insert).flatMap((r) => r.insert);

const quiet = { log() {}, warn() {}, error() {} };
const specShape = (s) => ({ name: s.name, command: s.command, args: s.args, cwd: s.cwd });

// Env isolation: a developer's shell must not change the composition or the
// host decision. DB_PATH points at a file that is never initialised.
// The gate serializes capture→run→restore across tests: these bodies mutate
// shared process.env, so two tests must never be inside withEnv at once,
// whatever concurrency the runner picks.
let envGate = Promise.resolve();
function withEnv(fn) {
  const run = envGate.then(async () => {
    const keys = [
      "MCP_STARTUP_TIMEOUT_MS", "MCP_STARTUP_CORE", "MCP_SATELLITE_HOST_URL", "MCP_SATELLITE_HOST",
      "TASK_WORKER_MAX", "MCP_CONFIG_PATH", "DSH_HOME", "DB_PATH", "PLATFORM_DATA_DIR",
    ];
    const saved = {};
    for (const k of keys) saved[k] = process.env[k];
    const home = mkdtempSync(join(tmpdir(), "wake-e2-env-"));
    process.env.MCP_STARTUP_TIMEOUT_MS = "3000";
    process.env.DB_PATH = join(home, "app.db"); // never initialised → no DB layer
    process.env.PLATFORM_DATA_DIR = home;
    delete process.env.MCP_STARTUP_CORE;
    delete process.env.MCP_SATELLITE_HOST_URL;
    delete process.env.MCP_SATELLITE_HOST;
    delete process.env.TASK_WORKER_MAX;
    delete process.env.MCP_CONFIG_PATH;
    delete process.env.DSH_HOME;
    try {
      return await fn();
    } finally {
      rmSync(home, { recursive: true, force: true });
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
  // Keep the gate alive even if a test rejects, and fail loudly: a swallowed
  // rejection would let the next test run against a half-restored env.
  envGate = run.catch(() => {});
  return run;
}

test("4.2: the dry-run writes nothing; the host's spawn list matches the old on-disk source", () =>
  withEnv(async () => {
    const { writeMcpPatch } = await import("../dsh-profile.js");
    const { satelliteSpecsFromEntries, satelliteSpecsFromPatch } = await import("../server/mcp-satellite-wiring.js");
    const home = makeHome();
    const legacyHome = makeHome();
    const dirs = { dshHome: home, profileName: PROFILE };
    const legacyDirs = { dshHome: legacyHome, profileName: PROFILE };
    const opts = { dirs, workspace: WORKSPACE };
    try {
      const cache = {};
      const dry = await writeMcpPatch({ ...opts, dryRun: true, composeCache: cache });
      assert.equal(dry.patchPath, null, "dry-run must not return a patch path");
      assert.equal(existsSync(patchPath(home)), false, "dry-run must not write mcp.patch.yml");
      assert.equal(existsSync(join(home, "profiles", PROFILE, "mcp.shared.json")), false, "dry-run must not write mcp.shared.json");
      assert.deepEqual([...dry.shared].sort(), ["cron", "fleet"]);

      // The pre-E2 host read the pre-host patch + mcp.shared.json. Reproduce
      // that source with one no-URL write, then compare its spawn list with the
      // in-memory entries the new boot hands the host.
      await writeMcpPatch({ dirs: legacyDirs, workspace: WORKSPACE });
      const fromEntries = satelliteSpecsFromEntries(dry.entries, dry.shared).map(specShape);
      const fromDisk = satelliteSpecsFromPatch(patchPath(legacyHome)).map(specShape);
      assert.deepEqual(fromEntries, fromDisk, "host spawn list moved vs the pre-E2 source");

      // The final write (simulating the url the host would have picked) must
      // leave the same shared list the old flow wrote.
      process.env.MCP_SATELLITE_HOST_URL = HOST_URL;
      await writeMcpPatch({ ...opts, returnEntries: true, composeCache: cache });
      assert.equal(sharedBytes(home), sharedBytes(legacyHome), "mcp.shared.json moved vs the pre-E2 write");
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(legacyHome, { recursive: true, force: true });
    }
  }));

test("4.2: the single final write is byte-identical to the old post-host write", () =>
  withEnv(async () => {
    const { writeMcpPatch } = await import("../dsh-profile.js");
    const bootHome = makeHome();
    const refHome = makeHome();
    const bootDirs = { dshHome: bootHome, profileName: PROFILE };
    const refDirs = { dshHome: refHome, profileName: PROFILE };
    try {
      // Boot: dry-run (no url) → host decides → ONE final write (url set).
      const cache = {};
      await writeMcpPatch({ dirs: bootDirs, workspace: WORKSPACE, dryRun: true, composeCache: cache });
      process.env.MCP_SATELLITE_HOST_URL = HOST_URL;
      await writeMcpPatch({ dirs: bootDirs, workspace: WORKSPACE, returnEntries: true, composeCache: cache });

      // Pre-E2 post-host write: url set up front, one composition.
      await writeMcpPatch({ dirs: refDirs, workspace: WORKSPACE });

      assert.equal(patchBytes(bootHome), patchBytes(refHome), "final mcp.patch.yml moved vs the pre-E2 post-host write");

      const byId = Object.fromEntries(rows(bootHome).map((r) => [r.id, r.config]));
      for (const name of ["fleet", "cron"]) {
        assert.equal(byId[`mcp-${name}`].url, `${HOST_URL}/${name}/mcp`);
        assert.equal(byId[`mcp-${name}`].command, undefined);
      }
      for (const name of ["library", "golden-alpha"]) {
        assert.equal(byId[`mcp-${name}`].transport, "stdio", `${name} must stay per-runtime`);
        assert.equal(byId[`mcp-${name}`].command, "node");
      }
    } finally {
      rmSync(bootHome, { recursive: true, force: true });
      rmSync(refHome, { recursive: true, force: true });
    }
  }));

test("4.2: TASK_WORKER_MAX=0 skips the host and keeps the pre-host stdio patch", () =>
  withEnv(async () => {
    const { writeMcpPatch } = await import("../dsh-profile.js");
    const { startCellSatelliteHost } = await import("../server/mcp-satellite-wiring.js");
    const home = makeHome();
    const refHome = makeHome();
    const dirs = { dshHome: home, profileName: PROFILE };
    const refDirs = { dshHome: refHome, profileName: PROFILE };
    try {
      const cache = {};
      const dry = await writeMcpPatch({ dirs, workspace: WORKSPACE, dryRun: true, composeCache: cache });

      const started = await startCellSatelliteHost({
        entries: dry.entries,
        sharedNames: dry.shared,
        poolSize: "0",
        logger: quiet,
        env: { ...process.env, TASK_WORKER_MAX: "0" },
      });
      assert.equal(started.host, null);
      assert.equal(started.url, null);
      assert.match(started.reason, /worker pool off/);
      assert.equal(process.env.MCP_SATELLITE_HOST_URL, undefined, "the skipped host must not export a url");

      await writeMcpPatch({ dirs, workspace: WORKSPACE, returnEntries: true, composeCache: cache });
      await writeMcpPatch({ dirs: refDirs, workspace: WORKSPACE });

      assert.equal(patchBytes(home), patchBytes(refHome), "pool-off patch moved vs the no-url composition");
      for (const row of rows(home)) {
        assert.equal(row.config.transport, "stdio", `${row.id} must stay stdio with no host`);
        assert.equal(row.config.command, "node");
      }
      // The shared list is written even without a host (the rollback face).
      assert.deepEqual(JSON.parse(sharedBytes(home)).sharedSatelliteNames.sort(), ["cron", "fleet"]);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(refHome, { recursive: true, force: true });
    }
  }));
