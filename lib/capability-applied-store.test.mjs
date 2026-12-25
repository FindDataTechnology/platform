// Tests: durable applied-file store + loop-tick reconcile.
//
// Auto-applied capability revisions edit runtime packs/ and
// capability-profiles/ files. A runtime-tree sync can overwrite them; these
// tests prove every applied file is snapshotted (content + sha256 + revision
// id), a drift is restored by reconcile and automatically by the loop tick,
// and an optional source root mirror keeps a checkout in step.
//
// Run: node --test lib/capability-applied-store.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { autoApplyRevisions, readRevisionLedger } from "./capability-revisions.js";
import {
  readAppliedStore,
  reconcileAppliedFiles,
  recordAppliedFiles,
  resolveAppliedStoreDir,
} from "./capability-applied-store.js";
import { runCapabilityLoopTick } from "./capability-loop-tick.js";
import { capabilityMain } from "../facet/cli/capability-commands.mjs";

const NOW = Date.parse("2026-12-26T04:00:00.000Z");
const MIN = 60_000;

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function writeManifest(packsDir, cost = 100) {
  const dir = path.join(packsDir, "demo-pack");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "manifest.json");
  const doc = {
    id: "demo-pack",
    name: "demo-pack",
    skills: [{ name: "alpha", description: "甲技能" }],
    capabilities: [
      { id: "alpha", kind: "skill", ref: "alpha", summary: "甲：目标对齐", triggers: ["新需求"], cost },
    ],
    mcpServers: [],
  };
  fs.writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
  return file;
}

function writeTeamProfile(profilesDir, permissions = ["existing.perm"]) {
  fs.mkdirSync(profilesDir, { recursive: true });
  const file = path.join(profilesDir, "team.yaml");
  fs.writeFileSync(
    file,
    [
      "# 团队档案",
      "schema: capability-profile/1",
      "id: demo-team",
      "name: Demo Team",
      "roles:",
      "  - id: lead",
      "    goals:",
      "      - 对齐目标",
      "    required:",
      "      - demo-pack:alpha",
      "    permissions:",
      ...permissions.map((p) => `      - ${p}`),
      "    budget:",
      "      maxTokens: 8000",
      "",
    ].join("\n"),
  );
  return file;
}

function costDraft() {
  return {
    id: "prop:capability-manifest:demo-pack:alpha:recalibrate-cost",
    target: "capability-manifest",
    action: "recalibrate-cost",
    capabilityId: "demo-pack:alpha",
    title: "成本校准",
    reason: "声明成本 100 低于实测",
    evidence: { suggestedCost: 500 },
    proposedChange: "把 cost 调到 500",
    requiresHumanApproval: true,
    status: "draft",
  };
}

function permissionDraft() {
  return {
    id: "prop:team-profile:demo-pack:alpha:request-permission",
    target: "team-profile",
    action: "request-permission",
    capabilityId: "demo-pack:alpha",
    title: "权限不足",
    evidence: { excludedPermissionCount: 1, missingPermissions: ["demo.admin"] },
    proposedChange: "申请 demo.admin",
    requiresHumanApproval: true,
    status: "draft",
  };
}

test("recordAppliedFiles snapshots content+sha256+revisionId; reconcile restores drift and is idempotent", () => {
  const root = tempDir("facet-applied-store-");
  const packsDir = path.join(root, "packs");
  const manifest = writeManifest(packsDir, 500);
  const storeDir = resolveAppliedStoreDir({ root, env: {} });
  const content = fs.readFileSync(manifest, "utf8");
  const out = recordAppliedFiles({
    storeDir,
    entries: [{ kind: "packs", relPath: "demo-pack/manifest.json", filePath: manifest }],
    revisionId: "rev-1",
    by: "tester",
    now: NOW,
    env: {},
  });
  assert.equal(out.ok, true);
  assert.deepEqual(out.recorded, ["packs/demo-pack/manifest.json"]);
  const store = readAppliedStore(storeDir);
  const entry = store.files["packs/demo-pack/manifest.json"];
  assert.equal(entry.sha256, sha256(content));
  assert.equal(entry.revisionId, "rev-1");
  assert.equal(entry.bytes, Buffer.byteLength(content));
  assert.equal(fs.readFileSync(path.join(storeDir, "files", "packs", "demo-pack", "manifest.json"), "utf8"), content);

  // A runtime-tree sync overwrites the applied file with the old content.
  writeManifest(packsDir, 100);
  const dry = reconcileAppliedFiles({ storeDir, packsDir, dryRun: true, env: {} });
  assert.equal(dry.ok, true);
  assert.equal(dry.restored.length, 1);
  assert.equal(dry.restored[0].action, "would-restore");
  assert.equal(JSON.parse(fs.readFileSync(manifest, "utf8")).capabilities[0].cost, 100, "dry-run must not write");

  const restored = reconcileAppliedFiles({ storeDir, packsDir, env: {} });
  assert.equal(restored.ok, true);
  assert.equal(restored.restored.length, 1);
  assert.equal(restored.restored[0].action, "overwritten");
  assert.equal(JSON.parse(fs.readFileSync(manifest, "utf8")).capabilities[0].cost, 500);

  const again = reconcileAppliedFiles({ storeDir, packsDir, env: {} });
  assert.equal(again.restored.length, 0);
  assert.deepEqual(again.upToDate, ["packs/demo-pack/manifest.json"]);
});

test("apply records durable pack + profile snapshots and optionally mirrors a source root", () => {
  const root = tempDir("facet-applied-apply-");
  const packsDir = path.join(root, "packs");
  const profilesDir = path.join(root, "profiles");
  const sourceRoot = path.join(root, "source");
  const manifest = writeManifest(packsDir, 100);
  const profile = writeTeamProfile(profilesDir);
  const sourceManifest = path.join(sourceRoot, "packs", "demo-pack", "manifest.json");
  const sourceProfile = path.join(sourceRoot, "capability-profiles", "team.yaml");
  fs.mkdirSync(path.dirname(sourceManifest), { recursive: true });
  fs.mkdirSync(path.dirname(sourceProfile), { recursive: true });
  fs.copyFileSync(manifest, sourceManifest);
  fs.copyFileSync(profile, sourceProfile);

  const revisionsFile = path.join(root, "capability-revisions.json");
  const loop = { proposals: { proposals: [costDraft(), permissionDraft()] } };
  const result = autoApplyRevisions({
    file: revisionsFile,
    loop,
    by: "tide-drive",
    allow: ["recalibrate-cost", "request-permission"],
    packsDir,
    profilesDir,
    env: { FACET_CAPSET_SOURCE_ROOT: sourceRoot },
    now: NOW,
  });
  assert.equal(result.ok, true, JSON.stringify(result.failures));
  assert.equal(result.applied.length, 2);
  assert.equal(JSON.parse(fs.readFileSync(manifest, "utf8")).capabilities[0].cost, 500);
  assert.match(fs.readFileSync(profile, "utf8"), /demo\.admin/);

  const ledger = readRevisionLedger(revisionsFile);
  const costRec = ledger.revisions["prop:capability-manifest:demo-pack:alpha:recalibrate-cost"];
  assert.equal(costRec.application.durable.schema, "capability-applied-store/1");
  assert.deepEqual(costRec.application.durable.recorded, ["packs/demo-pack/manifest.json"]);
  assert.equal(costRec.application.durable.sourceMirror[0].written, true);
  const permRec = ledger.revisions["prop:team-profile:demo-pack:alpha:request-permission"];
  assert.deepEqual(permRec.application.durable.recorded, ["profiles/team.yaml"]);

  assert.equal(JSON.parse(fs.readFileSync(sourceManifest, "utf8")).capabilities[0].cost, 500, "source root mirrored");
  assert.match(fs.readFileSync(sourceProfile, "utf8"), /demo\.admin/);

  const store = readAppliedStore(resolveAppliedStoreDir({ root, env: {} }));
  assert.equal(store.files["packs/demo-pack/manifest.json"].revisionId, "prop:capability-manifest:demo-pack:alpha:recalibrate-cost");
  assert.equal(store.files["profiles/team.yaml"].revisionId, "prop:team-profile:demo-pack:alpha:request-permission");
});

test("loop tick reconciles overwritten runtime files before applying, then re-reads the refreshed runtime", () => {
  const root = tempDir("facet-applied-tick-");
  const packsDir = path.join(root, "packs");
  const manifest = writeManifest(packsDir, 100);
  const revisionsFile = path.join(root, "capability-revisions.json");
  const loop = {
    proposals: { count: 1, proposals: [costDraft()] },
    attribution: { totals: { snapshots: 1, executions: 1, pass: 1 } },
    revisions: { file: revisionsFile, counts: { approved: 0, applied: 0, rejected: 0 } },
    packsDir,
  };
  fs.writeFileSync(
    path.join(root, "capability-loop-policy.json"),
    JSON.stringify({ schema: "capability-loop-policy/1", enabled: true, allow: ["recalibrate-cost"], by: "tide-drive", minIntervalMs: MIN }),
  );
  const reads = [];
  const first = runCapabilityLoopTick({
    root,
    env: {},
    now: NOW,
    read: (args) => {
      reads.push(args);
      return loop;
    },
    apply: autoApplyRevisions,
  });
  assert.equal(first.ok, true);
  assert.equal(first.autoApply.applied.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(manifest, "utf8")).capabilities[0].cost, 500);
  assert.equal(reads.length, 2, "re-read after apply");

  // Simulate syncing the runtime tree from an old checkout: the applied cost vanishes.
  writeManifest(packsDir, 100);
  const second = runCapabilityLoopTick({
    root,
    env: {},
    now: NOW + MIN + 1,
    read: (args) => {
      reads.push(args);
      return loop;
    },
    apply: autoApplyRevisions,
  });
  assert.equal(second.ok, true);
  assert.equal(second.reconcile.restored.length, 1);
  assert.equal(second.reconcile.restored[0].key, "packs/demo-pack/manifest.json");
  assert.equal(JSON.parse(fs.readFileSync(manifest, "utf8")).capabilities[0].cost, 500, "drift restored by tick");
  assert.equal(reads.length, 4, "re-read after reconcile then after apply re-read");
  const state = JSON.parse(fs.readFileSync(second.stateFile, "utf8"));
  assert.equal(state.reconciled, 1);
});

test("CLI: facet capability reconcile reports dry-run drift and restores it", async () => {
  const root = tempDir("facet-applied-cli-");
  const packsDir = path.join(root, "packs");
  const profilesDir = path.join(root, "profiles");
  const manifest = writeManifest(packsDir, 100);
  fs.mkdirSync(profilesDir, { recursive: true });
  const revisionsFile = path.join(root, "capability-revisions.json");
  const applied = autoApplyRevisions({
    file: revisionsFile,
    loop: { proposals: { proposals: [costDraft()] } },
    by: "tide-drive",
    allow: ["recalibrate-cost"],
    packsDir,
    profilesDir,
    env: {},
    now: NOW,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied.failures));

  writeManifest(packsDir, 100);
  const logs = [];
  const errors = [];
  const dry = await capabilityMain(["reconcile", "--root", root, "--packs-dir", packsDir, "--profiles-dir", profilesDir, "--dry-run"], {
    env: {},
    log: (line) => logs.push(line),
    logError: (line) => errors.push(line),
  });
  assert.equal(dry, 0, errors.join("\n"));
  const dryOut = JSON.parse(logs.at(-1));
  assert.equal(dryOut.ok, true);
  assert.equal(dryOut.dryRun, true);
  assert.equal(dryOut.restored.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(manifest, "utf8")).capabilities[0].cost, 100, "dry-run leaves runtime untouched");

  const rc = await capabilityMain(["reconcile", "--root", root, "--packs-dir", packsDir, "--profiles-dir", profilesDir], {
    env: {},
    log: (line) => logs.push(line),
    logError: (line) => errors.push(line),
  });
  assert.equal(rc, 0, errors.join("\n"));
  const out = JSON.parse(logs.at(-1));
  assert.equal(out.ok, true);
  assert.equal(out.restored.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(manifest, "utf8")).capabilities[0].cost, 500);
});