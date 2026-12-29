import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openFacetDatabase } from "../lib/facet-pg-store.js";
import { createAbilityStore } from "../lib/ability-store.js";
import { runMountPatrol } from "../scripts/ability-mount-patrol.mjs";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "ability-mount-patrol.mjs");

function manifest(version, over = {}) {
  return {
    schema: "ability/1",
    id: "legal-research",
    name: "法律检索",
    description: "检索法律法规并核验效力",
    version,
    skills: [{ name: "research", content: `v${version} 指引` }],
    ...over,
  };
}

function makeStore(root) {
  const { db } = openFacetDatabase({ file: path.join(root, "packs.db"), label: "packs" });
  return { db, store: createAbilityStore({ db }) };
}

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args]);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("runMountPatrol dry-run reports stale mounts without writing; apply refreshes and clears stale", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ability-patrol-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { db, store } = makeStore(root);
  try {
    store.publish({ manifest: manifest("1.0.0") });
    const mount = store.resolve({ bindings: [{ id: "legal-research", range: "*" }], agentId: "agent-1", mode: "resident" });
    store.publish({ manifest: manifest("1.1.0") });

    const dry = runMountPatrol({ store, apply: false });
    assert.equal(dry.schema, "ability-mount-patrol/1");
    assert.equal(dry.dryRun, true);
    assert.equal(dry.mounts.staleBefore, 1);
    assert.equal(dry.mounts.staleAfter, 1);
    assert.equal(dry.refresh.changed, 1);
    assert.equal(dry.anomaly, true);
    assert.equal(store.getMount(mount.mountId).snapshot.abilities[0].version, "1.0.0", "dry-run must not modify the mount");

    const applied = runMountPatrol({ store, apply: true });
    assert.equal(applied.dryRun, false);
    assert.equal(applied.refresh.changed, 1);
    assert.equal(applied.mounts.staleBefore, 1);
    assert.equal(applied.mounts.staleAfter, 0);
    assert.equal(applied.anomaly, true, "the scan saw drift before repairing it");
    assert.equal(store.getMount(mount.mountId).snapshot.abilities[0].version, "1.1.0");

    const clean = runMountPatrol({ store, apply: false });
    assert.equal(clean.mounts.staleBefore, 0);
    assert.equal(clean.refresh.changed, 0);
    assert.equal(clean.anomaly, false);
    assert.equal(clean.ok, true);
  } finally {
    db.close?.();
  }
});

test("CLI patrol --apply works offline and --fail-on-anomaly signals drift with exit 2", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ability-patrol-cli-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { db, store } = makeStore(root);
  try {
    store.publish({ manifest: manifest("1.0.0") });
    store.resolve({ bindings: [{ id: "legal-research", range: "*" }], agentId: "agent-cli", mode: "spawn" });
    store.publish({ manifest: manifest("1.1.0") });
  } finally {
    db.close?.();
  }

  const dry = await runCli(["--data-root", root, "--fail-on-anomaly"]);
  assert.equal(dry.code, 2, dry.stderr);
  const dryOut = JSON.parse(dry.stdout);
  assert.equal(dryOut.mounts.staleBefore, 1);
  assert.equal(dryOut.dryRun, true);

  const applied = await runCli(["--data-root", root, "--apply"]);
  assert.equal(applied.code, 0, applied.stderr);
  const appliedOut = JSON.parse(applied.stdout);
  assert.equal(appliedOut.mounts.staleAfter, 0);
  assert.equal(appliedOut.refresh.changed, 1);

  const clean = await runCli(["--data-root", root, "--fail-on-anomaly"]);
  assert.equal(clean.code, 0, clean.stderr);
  const cleanOut = JSON.parse(clean.stdout);
  assert.equal(cleanOut.anomaly, false);
});
