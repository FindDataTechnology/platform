#!/usr/bin/env node
// cut-cold-wake-latency 4.3 — E2 before/after measurement.
//
// E2 removed the pre-host patch write: the boot used to write mcp.patch.yml
// once before the satellite host existed and once after (server.js old
// :1056/:1074), and now composes once (dryRun) and writes once. This harness
// replays both flows against a private $DSH_HOME and records the two honest
// observables:
//
//   - write count (deterministic: 2 → 1 patch writes per wake);
//   - profile sub-segment wall time (the two writeMcpPatch calls, medians).
//
// It measures the MCP-write slice, not the whole 8.8s profile window (that
// decomposition is 3.1/3.2's `[wake-sub]` logs in a real boot). The pure
// decision rule lives in lib/wake-e2-measure.js; `--test`-style assertion of
// the deterministic half lives in scripts/test-wake-e2-measure.mjs.
//
// Run: node scripts/measure-wake-e2.mjs   (E2_MEASURE_RUNS overrides 9)

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { writeMcpPatch } from "../dsh-profile.js";
import {
  E2_WRITE_COUNTS,
  countPatchWriteLines,
  summarizeProfileDelta,
} from "../lib/wake-e2-measure.js";

const PROFILE = "platform";
const WORKSPACE = "/e2/workspace";
const HOST_URL = "http://127.0.0.1:19801";
const MCP_JSON = {
  mcpServers: {
    fleet: { command: "node", args: ["server/fleet-mcp.js"], cwd: WORKSPACE },
    cron: { command: "node", args: ["server/cron-mcp.js"], cwd: WORKSPACE },
    library: { command: "node", args: ["server/library-mcp.js"], cwd: WORKSPACE },
  },
};

export function makeHome() {
  const home = mkdtempSync(join(tmpdir(), "wake-e2-measure-"));
  mkdirSync(join(home, "profiles", PROFILE), { recursive: true });
  writeFileSync(join(home, "mcp.json"), JSON.stringify(MCP_JSON, null, 2));
  return home;
}

// Replay one flow. `before` = pre-E2 (write, host, write); `after` = E2
// (dry-run compose, host, ONE write). The second call of the after flow shares
// the first's composeCache, mirroring server.js's boot.
export async function runFlow(flow, home, workspace = WORKSPACE) {
  const dirs = { dshHome: home, profileName: PROFILE };
  const lines = [];
  const outLog = console.log;
  const outWarn = console.warn;
  delete process.env.MCP_SATELLITE_HOST_URL;
  console.log = (...args) => lines.push(args.join(" "));
  console.warn = (...args) => lines.push(args.join(" "));
  const startedAt = performance.now();
  try {
    if (flow === "before") {
      await writeMcpPatch({ dirs, workspace });
      process.env.MCP_SATELLITE_HOST_URL = HOST_URL; // the host just started
      await writeMcpPatch({ dirs, workspace });
    } else {
      const composeCache = {};
      await writeMcpPatch({ dirs, workspace, dryRun: true, composeCache });
      process.env.MCP_SATELLITE_HOST_URL = HOST_URL;
      await writeMcpPatch({ dirs, workspace, composeCache });
    }
    return { ms: performance.now() - startedAt, lines, writes: countPatchWriteLines(lines) };
  } finally {
    console.log = outLog;
    console.warn = outWarn;
    delete process.env.MCP_SATELLITE_HOST_URL;
  }
}

// A developer's shell must not change the composition (same isolation as
// test-wake-e2-parity.mjs). DB_PATH is never initialised → no DB layer.
export async function withCleanEnv(fn) {
  const keys = [
    "MCP_STARTUP_TIMEOUT_MS", "MCP_STARTUP_CORE", "MCP_SATELLITE_HOST_URL", "MCP_SATELLITE_HOST",
    "TASK_WORKER_MAX", "MCP_CONFIG_PATH", "DSH_HOME", "DB_PATH", "PLATFORM_DATA_DIR",
  ];
  const saved = {};
  for (const k of keys) saved[k] = process.env[k];
  const dir = mkdtempSync(join(tmpdir(), "wake-e2-env-"));
  process.env.MCP_STARTUP_TIMEOUT_MS = "3000";
  process.env.DB_PATH = join(dir, "app.db");
  process.env.PLATFORM_DATA_DIR = dir;
  for (const k of keys) if (k !== "MCP_STARTUP_TIMEOUT_MS" && k !== "DB_PATH" && k !== "PLATFORM_DATA_DIR") delete process.env[k];
  try {
    return await fn();
  } finally {
    rmSync(dir, { recursive: true, force: true });
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function main() {
  const runs = Number(process.env.E2_MEASURE_RUNS || 9);
  await withCleanEnv(async () => {
    // Warm-up: module load, yaml compile, first atomic write.
    for (const flow of ["before", "after"]) {
      const home = makeHome();
      try { await runFlow(flow, home); } finally { rmSync(home, { recursive: true, force: true }); }
    }
    const beforeMs = [];
    const afterMs = [];
    const writes = { before: new Set(), after: new Set() };
    for (let i = 0; i < runs; i++) {
      // Interleave to spread thermal / cache drift over both flows.
      for (const flow of ["before", "after"]) {
        const home = makeHome();
        try {
          const sample = await runFlow(flow, home);
          (flow === "before" ? beforeMs : afterMs).push(sample.ms);
          writes[flow].add(sample.writes);
        } finally {
          rmSync(home, { recursive: true, force: true });
        }
      }
    }
    const summary = summarizeProfileDelta(beforeMs, afterMs);
    const writeCount = {
      before: [...writes.before].join("/"),
      after: [...writes.after].join("/"),
    };
    const line =
      `[wake-e2] runs=${runs} before_ms=${summary.beforeMs.toFixed(2)} after_ms=${summary.afterMs.toFixed(2)} ` +
      `delta_ms=${summary.deltaMs.toFixed(2)} noise_ms=${summary.noiseMs.toFixed(2)} ` +
      `significant=${summary.significant ? 1 : 0} (${summary.reason}) ` +
      `write_count_before=${writeCount.before} write_count_after=${writeCount.after}`;
    console.log(line);
    if (writeCount.before !== String(E2_WRITE_COUNTS.before) || writeCount.after !== String(E2_WRITE_COUNTS.after)) {
      console.error(`[wake-e2] unexpected write counts (expected ${E2_WRITE_COUNTS.before}→${E2_WRITE_COUNTS.after})`);
    }
    console.log(`[wake-e2] samples before=${JSON.stringify(beforeMs.map((v) => +v.toFixed(2)))} after=${JSON.stringify(afterMs.map((v) => +v.toFixed(2)))}`);
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
