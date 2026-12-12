#!/usr/bin/env node
// ── measure-runtime-profile.mjs seam tests (runtime-profile-tiers 1.1) ─────────
//
// Pins the 1.1 criteria without a live runtime:
//   - the same home/tier run twice emits the same report shape and identical
//     artifact fingerprint (patch hashes);
//   --tier really changes the artifacts: standard writes no tier patch, a
//     minimal tier writes its runtime-profile / tool-face patches;
//   - live spawn/handshake/RSS stay null + BLOCKED in an unreachable env,
//     never faked.
//
// Run: node --test scripts/test-measure-runtime-profile.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "measure-rp-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");

test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const db = await import("../db.js");
await db.initDb();
const { materializeTierSample, buildReport } = await import("./measure-runtime-profile.mjs");

const ENTRY = {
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

const sample = (tier, homeRoot) =>
  materializeTierSample({ entry: ENTRY, skillContents: {}, mcpServers: [], homeRoot, tier });

test("1.1 same tier twice: same report shape and identical artifact fingerprint", async () => {
  const a = await sample("standard", path.join(tmpRoot, "std-a"));
  const b = await sample("standard", path.join(tmpRoot, "std-b"));
  // Same top-level shape on both.
  assert.deepEqual(Object.keys(a).sort(), ["artifact", "blockedReason", "memory", "mcp", "phases", "status", "tier"].sort());
  assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort());
  // Artifact fingerprints match across two distinct homes (content, not path).
  assert.deepEqual(
    a.artifact.patchFiles.map((f) => [f.rel, f.sha256]),
    b.artifact.patchFiles.map((f) => [f.rel, f.sha256]),
  );
});

test("1.1 --tier changes the artifacts: standard writes no runtime-profile patch; reception does", async () => {
  const std = await sample("standard", path.join(tmpRoot, "std-c"));
  const rec = await sample("service-reception", path.join(tmpRoot, "rec-a"));

  assert.equal(std.artifact.hasRuntimeProfilePatch, false);
  // 6.1/D5: even standard writes the fork-drop face overlay (one dispatch tool).
  assert.ok(std.artifact.hasToolFacePatch, "standard writes the fork-drop face overlay");
  assert.ok(rec.artifact.hasRuntimeProfilePatch, "reception writes a runtime-profile patch");
  assert.ok(rec.artifact.hasToolFacePatch, "reception writes a chat-face patch");

  // The patch hash sets genuinely differ (tier changes the product, not just a label).
  const stdHashes = std.artifact.patchFiles.map((f) => f.sha256).sort();
  const recHashes = rec.artifact.patchFiles.map((f) => f.sha256).sort();
  assert.notDeepEqual(stdHashes, recHashes);
});

test("1.1 live spawn/handshake/RSS stay null + BLOCKED when the runtime is unreachable", async () => {
  const s = await sample("standard", path.join(tmpRoot, "std-d"));
  assert.equal(s.status, "blocked");
  assert.equal(s.phases.spawnMs, null);
  assert.equal(s.phases.handshakeMs, null);
  assert.equal(s.memory.rssMb, null);

  const report = buildReport([s]);
  assert.equal(report.schema, "runtime-profile-measurement/v1");
  assert.equal(report.live.status, "blocked");
  assert.equal(report.live.memory.rssMb, null);
  assert.ok(typeof report.live.blockedReason === "string" && report.live.blockedReason.length > 0);
});
