#!/usr/bin/env node
// ── Wake compose parity (cut-cold-wake-latency B3, task 12.2) ───────────────
//
// B3 added a boot-scoped `composeCache` to writeMcpPatch so the boot's dry-run
// composition and its final write do not re-read the same expensive inputs
// (getCanonicalBriefs / packPersonaToolFaces / sharedBenchCredential). That is
// a pure perf change, so the outputs must not move:
//
//   1. The FINAL `mcp.patch.yml` is byte-identical to the pre-B3 composition
//      (golden below). Both the no-cache writer path and the dry-run + final
//      boot sequence are checked against the same bytes.
//   2. The canonical tool-description briefs — the input that feeds
//      `tool-description.json` — are GENERATED exactly once per boot cache.
//      Observed at the source: an empty cache takes the generation path during
//      the dry-run and is reused by the final write. (The overlay FILE is
//      materialized once per composition, as it was before B3; `generatedAt`
//      is the only byte that changes. What B3 removed is the repeated briefs
//      read, which is the expensive part.)
//
//   node --test scripts/test-wake-compose-parity.mjs

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const GOLDEN = join(REPO_ROOT, "scripts", "fixtures", "mcp-patch-cold-wake.golden.yml");
const PROFILE = "platform";
const WORKSPACE = "/golden/workspace";

// Deterministic stdio-only fixture: explicit `cwd` keeps `repoRoot()` out of
// the bytes, and the startup budget is pinned by env below.
const MCP_JSON = {
  mcpServers: {
    "golden-alpha": { command: "node", args: ["alpha.js"], cwd: WORKSPACE },
    "golden-beta": { command: "node", args: ["beta.js", "--flag"], cwd: WORKSPACE },
  },
};

function makeHome() {
  const home = mkdtempSync(join(tmpdir(), "wake-compose-parity-"));
  mkdirSync(join(home, "profiles", PROFILE), { recursive: true });
  writeFileSync(join(home, "mcp.json"), JSON.stringify(MCP_JSON, null, 2));
  return home;
}

function patchBytes(home) {
  return readFileSync(join(home, "profiles", PROFILE, "mcp.patch.yml"), "utf8");
}

function overlayPath(home) {
  return join(home, "profiles", PROFILE, "tool-description.json");
}

// Env isolation: a developer's shell must not be able to change the bytes.
async function withEnv(fn) {
  const keys = ["MCP_STARTUP_TIMEOUT_MS", "MCP_STARTUP_CORE", "MCP_SATELLITE_HOST_URL", "MCP_CONFIG_PATH", "DSH_HOME", "DB_PATH", "PLATFORM_DATA_DIR"];
  const saved = {};
  for (const k of keys) saved[k] = process.env[k];
  const home = mkdtempSync(join(tmpdir(), "wake-compose-env-"));
  process.env.MCP_STARTUP_TIMEOUT_MS = "3000";
  delete process.env.MCP_STARTUP_CORE;
  delete process.env.MCP_SATELLITE_HOST_URL;
  delete process.env.MCP_CONFIG_PATH;
  delete process.env.DSH_HOME;
  process.env.DB_PATH = join(home, "app.db"); // never initialised → no DB layer
  process.env.PLATFORM_DATA_DIR = home;
  try {
    return await fn();
  } finally {
    rmSync(home, { recursive: true, force: true });
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("the no-cache writer and the boot sequence both emit the golden mcp.patch.yml", () =>
  withEnv(async () => {
    const { writeMcpPatch } = await import("../dsh-profile.js");
    const dirs = { dshHome: makeHome(), profileName: PROFILE };
    const opts = { dirs, workspace: WORKSPACE };

    // Pre-B3 path: one composition, no cache.
    await writeMcpPatch(opts);
    const noCacheBytes = patchBytes(dirs.dshHome);

    // Boot path: dry-run compose then the single real write, sharing the cache.
    const cache = {};
    await writeMcpPatch({ ...opts, dryRun: true, composeCache: cache });
    await writeMcpPatch({ ...opts, returnEntries: true, composeCache: cache });
    const bootBytes = patchBytes(dirs.dshHome);

    assert.equal(bootBytes, noCacheBytes, "composeCache changed the final mcp.patch.yml bytes");
    assert.equal(bootBytes, readFileSync(GOLDEN, "utf8"), `mcp.patch.yml drifted from ${GOLDEN}`);
  }));

test("the tool-description briefs are generated exactly once per boot cache", () =>
  withEnv(async () => {
    const { writeMcpPatch } = await import("../dsh-profile.js");
    const dirs = { dshHome: makeHome(), profileName: PROFILE };
    const opts = { dirs, workspace: WORKSPACE };

    // Count only the generation path: the getter sees `undefined` when the
    // writer has to call getCanonicalBriefs(); once the value is stored every
    // later composition reuses it.
    let stored;
    let generated = 0;
    const cache = {};
    Object.defineProperty(cache, "briefs", {
      configurable: true,
      enumerable: true,
      get() {
        if (stored === undefined) generated++;
        return stored;
      },
      set(value) {
        stored = value;
      },
    });

    const logs = [];
    const originalLog = console.log;
    console.log = (...args) => logs.push(args.join(" "));
    try {
      await writeMcpPatch({ ...opts, dryRun: true, composeCache: cache });
      await writeMcpPatch({ ...opts, returnEntries: true, composeCache: cache });
    } finally {
      console.log = originalLog;
    }

    assert.equal(generated, 1, "canonical briefs were re-generated on the second composition");
    assert.ok(cache.briefs, "the dry-run must populate the boot cache");
    assert.ok(
      logs.some((line) => line.includes("tool-description overlay")),
      "the overlay was never materialized — the count above proves nothing",
    );
    // The overlay file is written from the cached briefs, i.e. the generation
    // above is what feeds it.
    assert.ok(readFileSync(overlayPath(dirs.dshHome), "utf8").includes("\"descriptions\""), "tool-description.json missing");
  }));

test("a seeded cache is honoured verbatim by both compositions", () =>
  withEnv(async () => {
    const { writeMcpPatch } = await import("../dsh-profile.js");
    const dirs = { dshHome: makeHome(), profileName: PROFILE };
    const opts = { dirs, workspace: WORKSPACE };
    const briefs = {
      tools: {
        "golden-alpha__run": { brief: "Runs the golden alpha probe.", source: "parity-test", updatedAt: "2026-12-02T00:00:00.000Z" },
      },
    };
    const cache = { briefs };

    await writeMcpPatch({ ...opts, dryRun: true, composeCache: cache });
    const dry = JSON.parse(readFileSync(overlayPath(dirs.dshHome), "utf8"));
    await writeMcpPatch({ ...opts, returnEntries: true, composeCache: cache });
    const final = JSON.parse(readFileSync(overlayPath(dirs.dshHome), "utf8"));

    // generatedAt is the only field allowed to move between materializations.
    const payload = ({ descriptions, meta }) => ({ descriptions, enriched: meta.enriched, source: meta.source });
    assert.deepEqual(payload(final), payload(dry));
    assert.deepEqual(final.descriptions, {
      "golden-alpha": {
        run: { brief: "Runs the golden alpha probe.", source: "parity-test", updatedAt: "2026-12-02T00:00:00.000Z" },
      },
    });
  }));
