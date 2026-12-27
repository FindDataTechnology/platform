// ADM adapter registry lifecycle (us-adm-adapter-registry):
//   gate-passed candidate → shadow → canary → active with audit;
//   rollback points the active pointer back to the old adapter and keeps both;
//   promote to active is refused when the adapter's training registryDigest
//   coverage does not include the current registryDigest.
//
// Run: node --test test/adm-adapter-registry.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { catalogFromPacksDir } from "../lib/capability-catalog.js";
import { registryDigestOf } from "../packages/facet-kernel/src/capability-assembly.js";
import {
  readActiveAdapterPointer,
  readAdapterAudit,
  readAdapterRecord,
  resolveActiveAdapterFile,
  resolveAdapterAuditFile,
  resolveAdaptersDir,
} from "../lib/adm-registry-smoke.js";

const T0 = Date.parse("2026-12-28T00:00:00.000Z");

function makeTempRoot(prefix = "adm-adapter-root-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePacks(dir, { alphaTriggers = ["甲需求"], betaTriggers = ["乙需求"] } = {}) {
  fs.mkdirSync(path.join(dir, "demo-pack", "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(dir, "demo-pack", "skills", "beta"), { recursive: true });
  const manifest = {
    id: "demo-pack",
    skills: [{ name: "alpha", description: "甲技能" }, { name: "beta", description: "乙技能" }],
    capabilities: [
      { id: "alpha", kind: "skill", ref: "alpha", summary: "甲", provides: ["甲产出"], triggers: alphaTriggers, cost: 300 },
      { id: "beta", kind: "skill", ref: "beta", summary: "乙", provides: ["乙产出"], triggers: betaTriggers, cost: 200 },
    ],
  };
  fs.writeFileSync(path.join(dir, "demo-pack", "manifest.json"), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, "demo-pack", "skills", "alpha", "SKILL.md"), "# alpha\n");
  fs.writeFileSync(path.join(dir, "demo-pack", "skills", "beta", "SKILL.md"), "# beta\n");
  return dir;
}

function lastJson(text) {
  const lines = String(text ?? "").trim().split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{"));
  assert.ok(lines.length > 0, `no JSON line in output: ${text}`);
  return JSON.parse(lines[lines.length - 1]);
}

function makeCliRunner(root) {
  const env = { ...process.env, FACET_WORK_STORE_BACKEND: "sqlite" };
  for (const key of [
    "FACET_WORK_ACP_SPEC", "FACET_ACP_BIN", "FACET_PACKS_DIR", "FACET_WORK_SPACE",
    "FACET_HARNESS_CONFIG", "FACET_WORK_TICK_MS", "FACET_WORK_STORE_URL", "FACET_ROOT",
    "FACET_ADM", "FACET_ADM_SIDECAR_URL", "FACET_ADM_SIDECAR_CMD",
  ]) delete env[key];
  return async () => {
    const { admMain } = await import("../facet/cli/adm-commands.mjs");
    return async (args) => {
      const outLines = [];
      const errLines = [];
      const status = await admMain(args, {
        env,
        home: root,
        log: (line) => outLines.push(line),
        logError: (line) => errLines.push(line),
      });
      return { status, stdout: outLines.join("\n"), stderr: errLines.join("\n") };
    };
  };
}

function candidateSpec(adapterId, registryDigest, overrides = {}) {
  return {
    adapterId,
    deferActivation: true,
    parentAdapterId: "adm-parent",
    trainingWindow: { since: new Date(T0).toISOString(), until: new Date(T0 + 3600_000).toISOString() },
    registryDigest,
    datasetDigest: "sha256:cli-dataset",
    baseModel: "Qwen3.5-0.8B",
    eval: { schema: "adm-eval/1", score: 0.93, baselineScore: 0.9, passed: true },
    ...overrides,
  };
}

async function registerFile(runCli, root, name, spec, at) {
  const file = path.join(root, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(spec));
  const res = await runCli(["adapter", "register", "--root", root, "--file", file, "--now", new Date(at).toISOString(), "--json"]);
  assert.equal(res.status, 0, res.stderr);
  return { res, out: lastJson(res.stdout), file };
}

test("adapter promote: candidate→shadow→canary→active writes audit; active moves pointer; skips and gate failures are rejected", async () => {
  const root = makeTempRoot();
  const packsDir = writePacks(makeTempRoot("adm-adapter-packs-"));
  const registryDigest = registryDigestOf(catalogFromPacksDir(packsDir).atoms).digest;
  const runCli = await makeCliRunner(root)();

  // Gate-passed candidate (deferred activation) starts at candidate with no pointer.
  const { out: regOut } = await registerFile(runCli, root, "cand", candidateSpec("adm-cand", registryDigest), T0);
  assert.equal(regOut.gate.ok, true);
  assert.equal(regOut.status, "candidate");
  assert.equal(regOut.activated, false);
  assert.equal(regOut.activeAdapterId, null);
  assert.equal(fs.existsSync(resolveActiveAdapterFile({ root })), false);
  assert.equal(readAdapterRecord({ root, adapterId: "adm-cand" }).status, "candidate");
  assert.equal(readAdapterRecord({ root, adapterId: "adm-cand" }).eval.report.schema, "adm-eval/1");
  assert.ok(readAdapterRecord({ root, adapterId: "adm-cand" }).baseModel);
  assert.ok(readAdapterRecord({ root, adapterId: "adm-cand" }).datasetDigest);

  const stages = ["shadow", "canary", "active"];
  for (const [i, stage] of stages.entries()) {
    const res = await runCli([
      "adapter", "promote", "--root", root, "--id", "adm-cand", "--stage", stage,
      "--packs-dir", packsDir, "--by", "operator-1",
      "--now", new Date(T0 + (i + 1) * 1000).toISOString(), "--json",
    ]);
    assert.equal(res.status, 0, res.stderr);
    const out = lastJson(res.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.fromStage, stages[i - 1] ?? "candidate");
    assert.equal(out.toStage, stage);
    assert.equal(out.transitioned, true);
    assert.equal(out.adapter.status, stage);
    assert.equal(readAdapterRecord({ root, adapterId: "adm-cand" }).status, stage);
    assert.equal(out.activated, stage === "active");
    if (stage !== "active") {
      assert.equal(out.activeAdapterId, null);
      assert.equal(fs.existsSync(resolveActiveAdapterFile({ root })), false);
    } else {
      assert.equal(out.activeAdapterId, "adm-cand");
      const pointer = readActiveAdapterPointer({ root });
      assert.equal(pointer.activeAdapterId, "adm-cand");
      assert.equal(pointer.previousActiveAdapterId, null);
    }
  }

  const auditFile = resolveAdapterAuditFile({ root });
  assert.ok(fs.existsSync(auditFile));
  const audit = readAdapterAudit({ root });
  const promoteEntries = audit.filter((e) => e.action === "promote" && e.adapterId === "adm-cand");
  assert.deepEqual(promoteEntries.map((e) => [e.fromStage, e.toStage]), [
    ["candidate", "shadow"],
    ["shadow", "canary"],
    ["canary", "active"],
  ]);
  assert.ok(promoteEntries.every((e) => e.operator === "operator-1"));
  assert.equal(promoteEntries[2].activeAdapterIdAfter, "adm-cand");

  // Re-promoting to the same stage is an idempotent no-op (no extra audit line).
  const auditCountBefore = readAdapterAudit({ root }).length;
  const again = await runCli([
    "adapter", "promote", "--root", root, "--id", "adm-cand", "--stage", "active",
    "--packs-dir", packsDir, "--now", new Date(T0 + 9000).toISOString(), "--json",
  ]);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(lastJson(again.stdout).unchanged, true);
  assert.equal(readAdapterAudit({ root }).length, auditCountBefore);

  // Skipping a stage is refused and leaves record/pointer/audit untouched.
  const { out: skipReg } = await registerFile(
    runCli, root, "skip", candidateSpec("adm-skip", registryDigest), T0 + 10_000,
  );
  assert.equal(skipReg.status, "candidate");
  const skipAuditBefore = readAdapterAudit({ root }).length;
  const skip = await runCli([
    "adapter", "promote", "--root", root, "--id", "adm-skip", "--stage", "canary",
    "--packs-dir", packsDir, "--now", new Date(T0 + 11_000).toISOString(), "--json",
  ]);
  assert.equal(skip.status, 1);
  assert.equal(lastJson(skip.stderr).error.code, "ADM_ADAPTER_STAGE_TRANSITION_INVALID");
  assert.equal(readAdapterRecord({ root, adapterId: "adm-skip" }).status, "candidate");
  assert.equal(readActiveAdapterPointer({ root }).activeAdapterId, "adm-cand");
  assert.equal(readAdapterAudit({ root }).length, skipAuditBefore);

  // A gate-failed candidate can never be promoted.
  const { out: failedReg } = await registerFile(runCli, root, "failed", candidateSpec("adm-failed", registryDigest, {
    eval: { schema: "adm-eval/1", score: 0.4, baselineScore: 0.9, passed: false },
  }), T0 + 12_000);
  assert.equal(failedReg.status, "candidate");
  assert.equal(failedReg.gate.ok, false);
  const failedPromote = await runCli([
    "adapter", "promote", "--root", root, "--id", "adm-failed", "--stage", "shadow",
    "--packs-dir", packsDir, "--now", new Date(T0 + 13_000).toISOString(), "--json",
  ]);
  assert.equal(failedPromote.status, 1);
  assert.equal(lastJson(failedPromote.stderr).error.code, "ADM_ADAPTER_GATE_REQUIRED");
  assert.equal(readAdapterRecord({ root, adapterId: "adm-failed" }).status, "candidate");
});

test("adapter promote active: registryDigest outside training coverage is refused; rollback restores old adapter and keeps both records", async () => {
  const root = makeTempRoot();
  const packsDir = writePacks(makeTempRoot("adm-adapter-packs-rollback-"));
  const v1Registry = registryDigestOf(catalogFromPacksDir(packsDir).atoms).digest;
  const runCli = await makeCliRunner(root)();

  // Old adapter is active (registered with passing gate, default auto-activate).
  const oldSpec = candidateSpec("adm-old", v1Registry, { deferActivation: false, rootBaseline: true, parentAdapterId: null });
  const { out: oldReg } = await registerFile(runCli, root, "old", oldSpec, T0);
  assert.equal(oldReg.status, "active");
  assert.equal(oldReg.activeAdapterId, "adm-old");

  // A candidate trained on the old registryDigest cannot reach active once the
  // packs registry changes (currently v2).
  writePacks(packsDir, { alphaTriggers: [] });
  const v2Registry = registryDigestOf(catalogFromPacksDir(packsDir).atoms).digest;
  assert.notEqual(v2Registry, v1Registry);

  await registerFile(runCli, root, "stale", candidateSpec("adm-stale", v1Registry, { parentAdapterId: "adm-old" }), T0 + 1000);
  for (const [i, stage] of ["shadow", "canary"].entries()) {
    const res = await runCli([
      "adapter", "promote", "--root", root, "--id", "adm-stale", "--stage", stage,
      "--packs-dir", packsDir, "--now", new Date(T0 + 2000 + i * 1000).toISOString(), "--json",
    ]);
    assert.equal(res.status, 0, res.stderr);
  }
  const auditBeforeBlocked = readAdapterAudit({ root }).length;
  const blocked = await runCli([
    "adapter", "promote", "--root", root, "--id", "adm-stale", "--stage", "active",
    "--packs-dir", packsDir, "--now", new Date(T0 + 5000).toISOString(), "--json",
  ]);
  assert.equal(blocked.status, 1);
  const blockedErr = lastJson(blocked.stderr).error;
  assert.equal(blockedErr.code, "ADM_ADAPTER_REGISTRY_UNCOVERED");
  assert.equal(blockedErr.details.adapterRegistryDigest, v1Registry);
  assert.deepEqual(blockedErr.details.currentRegistryDigests, [v2Registry]);
  assert.equal(readAdapterRecord({ root, adapterId: "adm-stale" }).status, "canary");
  assert.equal(readActiveAdapterPointer({ root }).activeAdapterId, "adm-old");
  assert.equal(readAdapterAudit({ root }).length, auditBeforeBlocked, "blocked promote writes no transition");

  // A candidate whose training coverage includes the current registryDigest
  // can traverse all stages to active.
  await registerFile(runCli, root, "next", candidateSpec("adm-next", v1Registry, {
    parentAdapterId: "adm-old",
    coveredRegistryDigests: [v2Registry],
  }), T0 + 6000);
  for (const [i, stage] of ["shadow", "canary", "active"].entries()) {
    const res = await runCli([
      "adapter", "promote", "--root", root, "--id", "adm-next", "--stage", stage,
      "--packs-dir", packsDir, "--by", "operator-2",
      "--now", new Date(T0 + 7000 + i * 1000).toISOString(), "--json",
    ]);
    assert.equal(res.status, 0, res.stderr);
    const out = lastJson(res.stdout);
    assert.equal(out.adapter.status, stage);
    if (stage === "active") {
      assert.equal(out.activated, true);
      assert.equal(out.activeAdapterId, "adm-next");
      assert.equal(out.previousActiveAdapterId, "adm-old");
    }
  }
  const pointerBeforeRollback = readActiveAdapterPointer({ root });
  assert.equal(pointerBeforeRollback.activeAdapterId, "adm-next");
  assert.equal(pointerBeforeRollback.previousActiveAdapterId, "adm-old");

  // Rollback: active pointer returns to adm-old; both adapter records remain,
  // adm-next is marked rolled_back.
  const rollback = await runCli([
    "adapter", "rollback", "--root", root, "--by", "operator-2",
    "--now", new Date(T0 + 12_000).toISOString(), "--json",
  ]);
  assert.equal(rollback.status, 0, rollback.stderr);
  const rb = lastJson(rollback.stdout);
  assert.equal(rb.ok, true);
  assert.equal(rb.rolledBackAdapterId, "adm-next");
  assert.equal(rb.restoredAdapterId, "adm-old");
  assert.equal(rb.activeAdapterId, "adm-old");
  const pointerAfter = readActiveAdapterPointer({ root });
  assert.equal(pointerAfter.activeAdapterId, "adm-old");
  assert.equal(pointerAfter.previousActiveAdapterId, "adm-next");
  assert.equal(pointerAfter.rolledBackFromAdapterId, "adm-next");
  assert.ok(fs.existsSync(path.join(resolveAdaptersDir({ root }), "adm-old.json")));
  assert.ok(fs.existsSync(path.join(resolveAdaptersDir({ root }), "adm-next.json")));
  const oldRecord = readAdapterRecord({ root, adapterId: "adm-old" });
  const nextRecord = readAdapterRecord({ root, adapterId: "adm-next" });
  assert.equal(oldRecord.status, "active");
  assert.equal(oldRecord.eval.gate.ok, true);
  assert.equal(nextRecord.status, "rolled_back");
  assert.equal(nextRecord.eval.gate.ok, true);
  assert.equal(nextRecord.registryDigest, v1Registry);
  assert.equal(nextRecord.datasetDigest, "sha256:cli-dataset");
  assert.equal(nextRecord.baseModel, "Qwen3.5-0.8B");

  const audit = readAdapterAudit({ root });
  const rollbackEntry = audit[audit.length - 1];
  assert.equal(rollbackEntry.action, "rollback");
  assert.equal(rollbackEntry.adapterId, "adm-next");
  assert.equal(rollbackEntry.restoredAdapterId, "adm-old");
  assert.equal(rollbackEntry.activeAdapterIdBefore, "adm-next");
  assert.equal(rollbackEntry.activeAdapterIdAfter, "adm-old");
  assert.equal(rollbackEntry.operator, "operator-2");
});
