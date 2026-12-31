#!/usr/bin/env node
// ── Runtime profile tier baseline measurement (runtime-profile-tiers 1.1) ──────
//
// One reproducible comparator: materialize an agent home under a named tier,
// then (when a live runtime is reachable) spawn the child, wait for ready, and
// sample RSS + ready segmentation + served MCP count. The artifact fingerprint
// (patch file hashes) is measured offline and always available; the live
// spawn/handshake/RSS numbers are reported as null with a BLOCKED reason when
// this environment cannot boot a child (no runner / no LLM credential /
// memory-constrained host) — never faked.
//
// Offline seam (exported for the unit test): `materializeTierSample`.
// CLI:
//   node scripts/measure-runtime-profile.mjs --tier standard [--runs 2] [--json]
//   node scripts/measure-runtime-profile.mjs --tier service-reception --json
//
// Real-machine two-tier comparison (1.2) runs on a provisioned runner; this
// script only produces the per-run JSON both sides are compared on.

import crypto from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Recursively collect patch/config files under a home, rel path + hash.
 *  Text files have the absolute home prefix normalized to `<home>` before
 *  hashing, so two homes in different scratch dirs compare on content (same
 *  normalization as the gate snapshot test). */
function hashHomeFiles(home) {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(home, rel);
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      const relPath = rel ? path.join(rel, ent.name) : ent.name;
      const absPath = path.join(abs, ent.name);
      if (ent.isDirectory()) walk(relPath);
      else if (statSync(absPath).isFile()) {
        const buf = readFileSync(absPath);
        let digest;
        try {
          const text = buf.toString("utf8").replaceAll(home, "<home>");
          digest = crypto.createHash("sha256").update(text).digest("hex");
        } catch {
          digest = crypto.createHash("sha256").update(buf).digest("hex");
        }
        out.push({ rel: relPath, sha256: digest });
      }
    }
  };
  walk("");
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/**
 * Offline materialize one tier sample. Pure w.r.t. the report shape: the live
 * fields are null here; the artifact fingerprint and served MCP set are real.
 *
 * @param {{entry: object, skillContents?: object, mcpServers?: object[], homeRoot: string, tier: string}} input
 */
export async function materializeTierSample({ entry, skillContents = {}, mcpServers = [], homeRoot, tier }) {
  const { materializeAgentHome, agentKeyFor } = await import("../agent-runner/compose.js");
  const tierEntry = {
    ...entry,
    metadata: { ...(entry.metadata ?? {}), runtime_profile: tier },
  };
  const startedAt = Date.now();
  const spec = await materializeAgentHome({
    homeRoot,
    agentKey: agentKeyFor(tierEntry),
    entry: tierEntry,
    skillContents,
    mcpServers,
  });
  const profileMs = Date.now() - startedAt;

  const patchFiles = hashHomeFiles(spec.home);
  const mcpNames = (spec.runtimeFingerprint?.mcpServers ?? []).map((s) => s.name).filter(Boolean);

  return {
    tier,
    status: "blocked",
    blockedReason: null,
    artifact: {
      home: spec.home,
      patchFiles,
      patchCount: patchFiles.length,
      hasRuntimeProfilePatch: patchFiles.some((f) => f.rel.endsWith("runtime-profile.patch.yml")),
      hasToolFacePatch: patchFiles.some((f) => f.rel.endsWith("tool-face.patch.yml")),
    },
    phases: {
      profileMs,
      spawnMs: null,
      handshakeMs: null,
    },
    memory: { rssMb: null },
    mcp: { count: mcpNames.length, names: mcpNames },
  };
}

/**
 * Live phase probe. Returns measured numbers when a runner can be spawned;
 * otherwise a BLOCKED report with the reason. Kept separate so the offline
 * fingerprint never depends on the live plane.
 */
async function probeLivePhases(_sample, _env = process.env) {
  // Real implementation (spawn child, await bridge.ready, sample RSS) lands on
  // a provisioned runner with LLM credentials. In this environment the live
  // plane is unreachable; report blocked rather than invented numbers.
  return {
    status: "blocked",
    blockedReason: "no reachable runner/LLM credential in this environment; live spawn/handshake/RSS deferred to a provisioned image (task 1.2)",
    phases: { spawnMs: null, handshakeMs: null },
    memory: { rssMb: null },
  };
}

/** Stable report shape for two runs to compare on. */
export function buildReport(samples, liveProbe = null) {
  return {
    schema: "runtime-profile-measurement/v1",
    runs: samples.length,
    samples: samples.map((s) => ({
      tier: s.tier,
      status: s.status,
      blockedReason: s.blockedReason,
      artifact: s.artifact,
      phases: s.phases,
      memory: s.memory,
      mcp: s.mcp,
    })),
    live: liveProbe ?? { status: "blocked", blockedReason: "live probe not executed", phases: { spawnMs: null, handshakeMs: null }, memory: { rssMb: null } },
  };
}

function parseArgs(argv) {
  const out = { tier: "standard", runs: 2, json: false, home: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--tier") out.tier = argv[++i];
    else if (argv[i] === "--runs") out.runs = Number(argv[++i]);
    else if (argv[i] === "--home") out.home = argv[++i];
    else if (argv[i] === "--json") out.json = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const os = await import("node:os");
  const fs = await import("node:fs");
  const tmpRoot = args.home ?? fs.mkdtempSync(path.join(os.tmpdir(), "measure-runtime-profile-"));

  const entry = {
    path: "/packs/pk-measure/pack-measure",
    supported_protocol: "a2a",
    is_enabled: true,
    name: "Measure",
    description: "measurement fixture",
    version: "1",
    capabilities: { streaming: true },
    skills: [],
    metadata: {
      protocol: "a2a",
      packId: "pk-measure",
      packVersion: 1,
      agentId: "pack-measure",
      agentName: "Measure",
      persona: "measurement fixture persona.",
      skills: [],
      mcpServers: [],
    },
  };

  const samples = [];
  for (let i = 0; i < args.runs; i += 1) {
    samples.push(
      await materializeTierSample({
        entry,
        skillContents: {},
        mcpServers: [],
        homeRoot: path.join(tmpRoot, `run-${i}`),
        tier: args.tier,
      }),
    );
  }
  const live = await probeLivePhases(samples[0]);
  const report = buildReport(samples, live);

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const s of report.samples) {
      console.log(`tier=${s.tier} patches=${s.artifact.patchCount} mcp=${s.mcp.count} profileMs=${s.phases.profileMs} live=${s.live ?? report.live.status}`);
    }
    console.log(`live: ${report.live.blockedReason}`);
  }
}

// Run as CLI only; the exported seams are imported by the unit test directly.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
