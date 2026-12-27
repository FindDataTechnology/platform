// ADM decision record through the real CLI path: `facet work declare --goal`
// assembles a capability-set/1 snapshot, writes one adm-decision/1 row into the
// work book (idempotent), and FACET_ADM=shadow never changes the snapshot.
//
// Run: node --test test/adm-decision-record.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseAdmMode, appendAdmDecision, archiveCatalogSnapshot, findCatalogSnapshot, ADM_ENV_KEY } from "../lib/capability-assembly-service.js";
import { registryDigestOf, capabilityAtomsFromManifest } from "../packages/facet-kernel/src/capability-assembly.js";
import { validateAdmDecisionRecord } from "../packages/facet-kernel/src/adm-decision.js";
import { catalogFromPacksDir } from "../lib/capability-catalog.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const T0 = Date.parse("2026-12-28T00:00:00.000Z");

const MANIFEST = {
  id: "demo-pack",
  skills: [{ name: "alpha", description: "甲技能" }, { name: "beta", description: "乙技能" }],
  capabilities: [
    { id: "alpha", kind: "skill", ref: "alpha", summary: "甲", provides: ["目标"], triggers: ["新需求"], cost: 300 },
    { id: "beta", kind: "skill", ref: "beta", summary: "乙", provides: ["派发"], triggers: ["派任务"], cost: 200 },
  ],
};

function makePacksDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adm-packs-"));
  const packDir = path.join(dir, "demo-pack");
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(packDir, "skills", "beta"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify(MANIFEST));
  fs.writeFileSync(path.join(packDir, "skills", "alpha", "SKILL.md"), "# alpha\n");
  fs.writeFileSync(path.join(packDir, "skills", "beta", "SKILL.md"), "# beta\n");
  return dir;
}

function card(id) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt: "do the thing" },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + 60_000).toISOString() },
  };
}

test("parseAdmMode: off default, shadow/enforce, canary pct, invalid fails safe to off", () => {
  assert.deepEqual(parseAdmMode(undefined), { mode: "off", raw: null, pct: null, invalid: false });
  assert.equal(parseAdmMode("shadow").mode, "shadow");
  assert.equal(parseAdmMode("enforce").mode, "enforce");
  assert.deepEqual(parseAdmMode("CANARY:10"), { mode: "canary", raw: "canary:10", pct: 10, invalid: false });
  assert.deepEqual(parseAdmMode("canary:101"), { mode: "off", raw: "canary:101", pct: null, invalid: true });
  assert.deepEqual(parseAdmMode("bogus"), { mode: "off", raw: "bogus", pct: null, invalid: true });
});

test("appendAdmDecision: same task+snapshot+registry dedupes, different registry appends", () => {
  const store = createWorkStore({ backend: "memory" });
  const atoms = capabilityAtomsFromManifest(MANIFEST);
  const snapshot = {
    schema: "capability-set/1",
    goal: "来了一个新需求",
    role: null,
    selected: [{ id: "demo-pack:alpha", pack: "demo-pack", kind: "skill", ref: "alpha", summary: "甲", cost: 300, why: "match", score: 5 }],
    deferred: [],
    excluded: [],
    budget: { maxTokens: 8000, usedTokens: 300, remainingTokens: 7700 },
    catalogDigest: "sha256:catalog",
    digest: "sha256:snapshot",
  };
  const registry = registryDigestOf(atoms);
  const first = appendAdmDecision({ store, taskId: "t1", snapshot, registry, now: T0 });
  assert.equal(first.persisted, true);
  const second = appendAdmDecision({ store, taskId: "t1", snapshot, registry, now: T0 + 5 });
  assert.equal(second.persisted, false);
  assert.equal(second.deduped, true);
  assert.equal(second.record.decisionId, first.record.decisionId);
  assert.equal(store.listRecords("decision", { taskId: "t1" }).length, 1);

  const changed = registryDigestOf([...atoms, {
    id: "demo-pack:gamma", pack: "demo-pack", localId: "gamma", kind: "skill", ref: "gamma",
    summary: "丙", provides: [], triggers: ["丙"], requires: [], roles: [], permissions: [], verifiers: [],
    cost: 100, origin: "declared",
  }]);
  appendAdmDecision({ store, taskId: "t1", snapshot, registry: changed, now: T0 + 10 });
  assert.equal(store.listRecords("decision", { taskId: "t1" }).length, 2);
});

test("archiveCatalogSnapshot: deduped by registry digest, changes when any atom field changes", () => {
  const store = createWorkStore({ backend: "memory" });
  const atoms = capabilityAtomsFromManifest(MANIFEST);
  const first = archiveCatalogSnapshot({ store, atoms, now: T0 });
  assert.equal(first.archived, true);
  const second = archiveCatalogSnapshot({ store, atoms: [...atoms].reverse(), now: T0 + 1 });
  assert.equal(second.archived, false);
  assert.equal(second.deduped, true);
  assert.equal(store.listRecords("catalog").length, 1);
  const snap = findCatalogSnapshot({ store, registryDigest: first.registry.digest });
  assert.equal(snap.schema, "registry-snapshot/1");
  assert.equal(snap.registry.atomCount, 2);
  assert.ok(snap.atoms.some((a) => a.id === "demo-pack:alpha" && a.triggers.includes("新需求")));

  const edited = atoms.map((a) => (a.id === "demo-pack:alpha" ? { ...a, triggers: ["新需求", "能力装配"] } : a));
  const third = archiveCatalogSnapshot({ store, atoms: edited, now: T0 + 2 });
  assert.equal(third.archived, true);
  assert.notEqual(third.registry.digest, first.registry.digest);
  assert.equal(store.listRecords("catalog").length, 2);
});

test("facet work declare --goal: writes one verified adm-decision/1; replay dedupes", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "adm-work-root-"));
  const packsDir = makePacksDir();
  const cardFile = path.join(root, "card.json");
  fs.writeFileSync(cardFile, JSON.stringify(card("adm-cli-1")));
  const env = { ...process.env, FACET_WORK_STORE_BACKEND: "sqlite" };
  for (const key of [
    "FACET_WORK_ACP_SPEC", "FACET_ACP_BIN", "FACET_WORK_SPACE", "FACET_HARNESS_CONFIG",
    "FACET_WORK_TICK_MS", "FACET_WORK_STORE_URL", "FACET_PACKS_DIR", "FACET_WORK_PROJECTS",
    "FACET_ROOT", ADM_ENV_KEY, "FACET_ADM_SIDECAR_URL", "FACET_ADM_SIDECAR_CMD", "FACET_ADM_TIMEOUT_MS",
  ]) delete env[key];
  const run = (args, extraEnv = {}) =>
    spawnSync(process.execPath, [CLI, "work", ...args], {
      cwd: root,
      env: { ...env, ...extraEnv },
      encoding: "utf8",
      timeout: 60_000,
    });

  const declare = run([
    "declare", "--root", root, "--card", cardFile,
    "--goal", "来了一个新需求", "--packs-dir", packsDir,
    "--now", new Date(T0).toISOString(),
  ]);
  assert.equal(declare.status, 0, declare.stderr);
  const out = JSON.parse(declare.stdout.trim().split("\n").pop());
  assert.equal(out.ok, true);
  assert.ok(out.admDecision?.decisionId?.startsWith("sha256:"));
  assert.equal(out.admDecision.mode, "off");
  assert.equal(out.admDecision.persisted, true);
  assert.equal(out.admDecision.fallback, null);
  assert.equal(out.capabilitySet.registryDigest, registryDigestOf(catalogFromPacksDir(packsDir).atoms).digest);

  const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  const decisions = store.listRecords("decision", { taskId: "adm-cli-1" });
  assert.equal(decisions.length, 1);
  assert.deepEqual(validateAdmDecisionRecord(decisions[0]), { ok: true, errors: [] });
  assert.deepEqual(decisions[0].decision.selectedIds, ["demo-pack:alpha"]);
  assert.equal(decisions[0].snapshot.digest, out.capabilitySet.digest);
  const catalogs = store.listRecords("catalog");
  assert.equal(catalogs.length, 1);
  assert.equal(catalogs[0].registry.digest, decisions[0].registry.digest);
  assert.ok(catalogs[0].atoms.some((a) => a.id === "demo-pack:alpha"));
  store.close();

  const replay = run([
    "declare", "--root", root, "--card", cardFile,
    "--goal", "来了一个新需求", "--packs-dir", packsDir,
    "--now", new Date(T0 + 1000).toISOString(),
  ]);
  assert.equal(replay.status, 0, replay.stderr);
  const replayOut = JSON.parse(replay.stdout.trim().split("\n").pop());
  assert.equal(replayOut.admDecision.deduped, true);
  const reopened = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  assert.equal(reopened.listRecords("decision", { taskId: "adm-cli-1" }).length, 1);
  reopened.close();
});

test("FACET_ADM=shadow: records mode=shadow + scorer_unavailable fallback, snapshot unchanged", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "adm-work-shadow-"));
  const packsDir = makePacksDir();
  const cardFile = path.join(root, "card.json");
  fs.writeFileSync(cardFile, JSON.stringify(card("adm-cli-shadow")));
  const env = { ...process.env, FACET_WORK_STORE_BACKEND: "sqlite" };
  for (const key of [
    "FACET_WORK_ACP_SPEC", "FACET_ACP_BIN", "FACET_WORK_SPACE", "FACET_HARNESS_CONFIG",
    "FACET_WORK_TICK_MS", "FACET_WORK_STORE_URL", "FACET_PACKS_DIR", "FACET_WORK_PROJECTS",
    "FACET_ROOT", ADM_ENV_KEY, "FACET_ADM_SIDECAR_URL", "FACET_ADM_SIDECAR_CMD", "FACET_ADM_TIMEOUT_MS",
  ]) {
    delete env[key];
  }
  const run = (extraEnv) =>
    spawnSync(
      process.execPath,
      [
        CLI, "work", "declare", "--root", root, "--card", cardFile,
        "--goal", "来了一个新需求", "--packs-dir", packsDir,
        "--now", new Date(T0).toISOString(),
      ],
      { cwd: root, env: { ...env, ...extraEnv }, encoding: "utf8", timeout: 60_000 },
    );
  const off = run({});
  assert.equal(off.status, 0, off.stderr);
  const offOut = JSON.parse(off.stdout.trim().split("\n").pop());

  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), "adm-work-shadow2-"));
  const cardFile2 = path.join(root2, "card.json");
  fs.writeFileSync(cardFile2, JSON.stringify(card("adm-cli-shadow")));
  const shadow = spawnSync(
    process.execPath,
    [
      CLI, "work", "declare", "--root", root2, "--card", cardFile2,
      "--goal", "来了一个新需求", "--packs-dir", packsDir,
      "--now", new Date(T0).toISOString(),
    ],
    { cwd: root2, env: { ...env, [ADM_ENV_KEY]: "shadow" }, encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(shadow.status, 0, shadow.stderr);
  const shadowOut = JSON.parse(shadow.stdout.trim().split("\n").pop());
  assert.equal(shadowOut.admDecision.mode, "shadow");
  assert.deepEqual(shadowOut.admDecision.fallback, { reason: "scorer_unavailable" });
  assert.equal(shadowOut.capabilitySet.digest, offOut.capabilitySet.digest);
  assert.equal(shadowOut.task.card.capabilitySet.digest, offOut.task.card.capabilitySet.digest);

  const store = createWorkStore({ dir: path.join(root2, "work"), backend: "sqlite" });
  const [rec] = store.listRecords("decision", { taskId: "adm-cli-shadow" });
  store.close();
  assert.equal(rec.mode, "shadow");
  assert.deepEqual(rec.fallback, { reason: "scorer_unavailable" });
  assert.equal(rec.admProposal, null);
});