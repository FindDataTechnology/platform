// E2E: verification-driven growth loop through `facet capability attribute|propose`
// (openspec: facet-capset-verify-loop). Seeds a real work store via the kernel
// engine (declared cards carrying capability-set/1 snapshots, settled evidence +
// ledger rows with real usage tokens), then reads it through the CLI the same
// way `facet work` does.
//
// Run: node --test test/capability-verify-loop.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";
import { createWorkEngine } from "../packages/facet-kernel/src/work.js";
import { capabilityAtomsFromManifest, resolveCapabilitySet } from "../packages/facet-kernel/src/capability-assembly.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const T0 = Date.parse("2026-12-25T00:00:00.000Z");
const MIN = 60_000;

const MANIFEST = {
  id: "demo-pack",
  name: "demo-pack",
  skills: [{ name: "alpha", description: "甲技能" }, { name: "unused", description: "没被用到的技能" }],
  capabilities: [
    { id: "alpha", kind: "skill", ref: "alpha", summary: "甲：目标对齐", triggers: ["新需求"], cost: 300 },
    { id: "idle", kind: "skill", ref: "unused", summary: "闲置能力", triggers: ["永远匹配不到的词"], cost: 100 },
  ],
};

function makePacksDir(root) {
  const packs = path.join(root, "packs");
  const packDir = path.join(packs, "demo-pack");
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.mkdirSync(path.join(packDir, "skills", "unused"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "skills", "alpha", "SKILL.md"), "x".repeat(1200));
  fs.writeFileSync(path.join(packDir, "skills", "unused", "SKILL.md"), "y".repeat(400));
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify(MANIFEST));
  return packs;
}

function lastJson(text) {
  const lines = String(text || "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      /* keep scanning */
    }
  }
  throw new Error(`expected a JSON line, got: ${text}`);
}

function runCapability(args, { cwd = REPO_ROOT, env = {} } = {}) {
  const merged = { ...process.env, ...env };
  for (const k of ["FACET_PACKS_DIR", "FACET_WORK_STORE_URL", "FACET_WORK_STORE_BACKEND", "FACET_WORK_SPACE"]) {
    if (!(k in env)) delete merged[k];
  }
  if (!("FACET_WORK_STORE_BACKEND" in env)) merged.FACET_WORK_STORE_BACKEND = "sqlite";
  const res = spawnSync(process.execPath, [CLI, "capability", ...args], { cwd, env: merged, encoding: "utf8", timeout: 60_000 });
  let json = null;
  try {
    json = lastJson(res.status === 0 ? res.stdout : res.stderr || res.stdout);
  } catch {
    /* leave null */
  }
  return { res, json };
}

function card(id, prompt, extra = {}) {
  return {
    schema: "run-card/1",
    id,
    input: { prompt },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    ...extra,
  };
}

/** Executor whose outcome + real usage tokens depend on the card prompt. */
function scriptedExecutor() {
  return {
    name: "scripted",
    kind: "tool",
    capabilities: [],
    async execute(task) {
      const prompt = String(task?.card?.input?.prompt ?? "");
      if (prompt.startsWith("fail")) {
        return { success: false, output: "acceptance failed", facts: {}, usage: { provider: "p", model: "m", tokensIn: 300, tokensOut: 100, costUsd: 0.01 } };
      }
      return { success: true, output: "done", facts: {}, usage: { provider: "p", model: "m", tokensIn: 80, tokensOut: 20, costUsd: 0.01 } };
    },
  };
}

test("attribute + propose: real work book → per-capability attribution → revision drafts for capability-manifest and verification-system", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-verify-loop-"));
  const packs = makePacksDir(root);
  const atoms = capabilityAtomsFromManifest(MANIFEST);
  const snapshot = resolveCapabilitySet({ goal: "来了一个新需求", catalog: atoms });
  assert.deepEqual(snapshot.selected.map((s) => s.id), ["demo-pack:alpha"]);

  const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  const engine = createWorkEngine({ store, holder: "A", space: "default", executors: [scriptedExecutor()] });
  // 3 cards settle fail (tokens 400 each), 2 cards settle unknown (llm-judged, tokens 100 each)
  for (let i = 0; i < 3; i += 1) engine.declare(card(`fail-${i}`, "fail please", { capabilitySet: snapshot }), { now: T0 });
  for (let i = 0; i < 2; i += 1) {
    engine.declare(
      card(`unknown-${i}`, "pass but judged", { capabilitySet: snapshot, acceptance: [{ id: "judged", kind: "llm-judged", rubric: "做得好" }] }),
      { now: T0 },
    );
  }
  for (let i = 0; i < 5; i += 1) {
    const out = await engine.tick(T0 + (i + 1) * MIN);
    assert.equal(out.ok, true, JSON.stringify(out));
  }
  store.close?.();

  // attribute over the real book (same root/space/store resolution as facet work)
  const att = runCapability(["attribute", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(att.res.status, 0, att.res.stderr || att.res.stdout);
  const doc = att.json;
  assert.equal(doc.ok, true);
  assert.equal(doc.root, root);
  assert.equal(doc.space, "default");
  assert.equal(doc.packs, 1);
  const a = doc.attribution;
  assert.equal(a.schema, "capability-attribution/1");
  assert.equal(a.totals.snapshots, 5);
  assert.equal(a.totals.executions, 5);
  assert.equal(a.totals.evidenceExecutions, 5);
  assert.equal(a.totals.fail, 3);
  assert.equal(a.totals.unknown, 2);
  assert.equal(a.totals.pass, 0);
  const alpha = a.capabilities.find((c) => c.id === "demo-pack:alpha");
  assert.equal(alpha.pack, "demo-pack");
  assert.equal(alpha.selectedCount, 5);
  assert.equal(alpha.executedTaskCount, 5);
  assert.equal(alpha.enteredExecutionRate, 1);
  assert.equal(alpha.executionCount, 5);
  assert.equal(alpha.failCount, 3);
  assert.equal(alpha.unknownCount, 2);
  assert.equal(alpha.acceptancePassRate, 0);
  // declared 300 vs real per-execution share: (400*3 + 100*2)/5 = 280 → -0.0667 aligned
  assert.equal(alpha.declaredCost, 300);
  assert.equal(alpha.realTokensSamples, 5);
  assert.equal(alpha.avgRealTokens, 280);
  assert.equal(alpha.costDeviationRatio, -0.0667);
  assert.equal(a.costDeviation.aligned >= 1, true);
  assert.equal(a.costDeviation.overestimated, 0);
  assert.equal(a.costDeviation.underestimated, 0);
  // catalog-only atom shows up with zero activity (no silent drops)
  const idle = a.capabilities.find((c) => c.id === "demo-pack:idle");
  assert.equal(idle.selectedCount, 0);
  assert.equal(idle.executionCount, 0);

  // propose: drafts, no auto-apply
  const prop = runCapability(["propose", "--root", root, "--space", "default", "--packs-dir", packs]);
  assert.equal(prop.res.status, 0, prop.res.stderr || prop.res.stdout);
  const pdoc = prop.json;
  assert.equal(pdoc.ok, true);
  assert.equal(pdoc.proposals.schema, "capability-proposals/1");
  assert.equal(pdoc.proposals.count, pdoc.proposals.proposals.length);
  assert.equal(pdoc.proposals.count, 3, "alpha revise-capability + idle resource rewrite-triggers + verification-system calibrate-acceptance");
  const byId = Object.fromEntries(pdoc.proposals.proposals.map((p) => [p.id, p]));
  const revise = byId["prop:capability-manifest:demo-pack:alpha:revise-capability"];
  assert.ok(revise, "capability-manifest draft for alpha");
  assert.equal(revise.status, "draft");
  assert.equal(revise.requiresHumanApproval, true);
  assert.equal(revise.requiresIndependentReview, false);
  assert.equal(revise.evidence.executionCount, 5);
  assert.equal(revise.evidence.acceptancePassRate, 0);
  assert.equal(typeof revise.generatedAt, "string");
  const verifyDraft = byId["prop:verification-system:global:calibrate-acceptance"];
  assert.ok(verifyDraft, "verification-system draft");
  assert.equal(verifyDraft.status, "draft");
  assert.equal(verifyDraft.requiresHumanApproval, true);
  assert.equal(verifyDraft.requiresIndependentReview, true, "verification criteria must get layered independent review");
  assert.equal(verifyDraft.evidence.unknownExecutions, 2);
  assert.equal(verifyDraft.evidence.totalExecutions, 5);
  assert.equal(verifyDraft.evidence.unknownRate, 0.4);
  // idle was deferred(no_match) in every snapshot → resource draft to rewrite triggers
  const resourceDraft = byId["prop:resource:demo-pack:idle:rewrite-triggers"];
  assert.ok(resourceDraft, "resource draft for the never-matching atom");
  assert.equal(resourceDraft.status, "draft");
  assert.equal(resourceDraft.requiresHumanApproval, true);
  assert.equal(resourceDraft.evidence.deferredNoMatchCount, 5);
  assert.equal(resourceDraft.evidence.selectedCount, 0);
  // no cost / team-profile drafts for this dataset
  assert.equal(pdoc.proposals.proposals.some((p) => p.action === "recalibrate-cost"), false);
  assert.equal(pdoc.proposals.proposals.some((p) => p.action === "request-permission"), false);

  // window: a future `--since` sees nothing (and therefore proposes nothing)
  const empty = runCapability(["propose", "--root", root, "--space", "default", "--packs-dir", packs, "--since", "2099-01-01T00:00:00Z"]);
  assert.equal(empty.res.status, 0, empty.res.stderr);
  assert.equal(empty.json.attribution.totals.snapshots, 0);
  assert.equal(empty.json.attribution.totals.executions, 0);
  assert.equal(empty.json.proposals.count, 0);
  // bad instant is a USAGE error (exit 2), never silently ignored
  const badInstant = runCapability(["attribute", "--root", root, "--space", "default", "--since", "not-a-date"]);
  assert.equal(badInstant.res.status, 2);
  assert.equal(badInstant.json.error.code, "USAGE");
});

test("attribute on an empty work root: ok with zeroed totals; --json flag accepted", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-verify-loop-empty-"));
  const packs = makePacksDir(root);
  const res = runCapability(["attribute", "--root", root, "--space", "default", "--packs-dir", packs, "--json"]);
  assert.equal(res.res.status, 0, res.res.stderr || res.res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.attribution.totals.snapshots, 0);
  assert.equal(res.json.attribution.totals.executions, 0);
  assert.equal(res.json.attribution.capabilities.length, 0, "no capability has activity yet");
  assert.equal(res.json.attribution.totals.catalogAtoms, 2, "catalog atoms are still counted (declared cost metadata known)");
  const positional = runCapability(["attribute", "extra", "--root", root]);
  assert.equal(positional.res.status, 2);
  assert.equal(positional.json.error.code, "USAGE");
});