// Unit + CLI tests: lib/capability-loop-tick.js — scheduled self-iteration tick
// (policy file, throttle state, opt-in autoapply, CLI wiring).
//
// Run: node --test lib/capability-loop-tick.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CAPABILITY_LOOP_TICK_SCHEMA,
  loopTickDue,
  readCapabilityLoopPolicy,
  readLoopTickState,
  runCapabilityLoopTick,
} from "./capability-loop-tick.js";
import { autoApplyRevisions, readRevisionLedger } from "./capability-revisions.js";

const NOW = Date.parse("2026-12-26T12:00:00.000Z");

function tempRoot(prefix = "cap-loop-tick-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function packsFixture(root, cost = 300) {
  const packsDir = path.join(root, "packs");
  const packDir = path.join(packsDir, "demo-pack");
  fs.mkdirSync(path.join(packDir, "skills", "alpha"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "skills", "alpha", "SKILL.md"), "alpha ".repeat(50));
  fs.mkdirSync(path.join(packDir, "skills", "gated"), { recursive: true });
  fs.writeFileSync(path.join(packDir, "skills", "gated", "SKILL.md"), "gated ".repeat(50));
  const manifest = {
    id: "demo-pack",
    name: "demo-pack",
    skills: [{ name: "alpha", description: "alpha" }, { name: "gated", description: "gated" }],
    capabilities: [
      { id: "alpha", kind: "skill", ref: "alpha", summary: "甲", triggers: ["甲"], cost },
      { id: "gated", kind: "skill", ref: "gated", summary: "受控", triggers: ["受控"], cost: 100, permissions: ["rbac.admin"] },
    ],
  };
  fs.writeFileSync(path.join(packDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return packsDir;
}

test("policy: missing → disabled defaults; invalid JSON/schema/allow/enabled → INVALID_LOOP_POLICY", () => {
  const root = tempRoot();
  const missing = readCapabilityLoopPolicy({ root, env: {} });
  assert.equal(missing.exists, false);
  assert.equal(missing.enabled, false);
  assert.deepEqual(missing.allow, []);
  assert.equal(missing.minIntervalMs, 10 * 60 * 1000);

  const file = path.join(root, "capability-loop-policy.json");
  fs.writeFileSync(file, "{not json");
  assert.throws(() => readCapabilityLoopPolicy({ file }), (err) => err.code === "INVALID_LOOP_POLICY");
  fs.writeFileSync(file, JSON.stringify({ schema: "wrong/1", enabled: true, allow: ["recalibrate-cost"] }));
  assert.throws(() => readCapabilityLoopPolicy({ file }), (err) => err.code === "INVALID_LOOP_POLICY");
  fs.writeFileSync(file, JSON.stringify({ schema: "capability-loop-policy/1", enabled: true, allow: [] }));
  assert.throws(() => readCapabilityLoopPolicy({ file }), (err) => err.code === "INVALID_LOOP_POLICY");
  fs.writeFileSync(file, JSON.stringify({ schema: "capability-loop-policy/1", enabled: true, allow: ["calibrate-acceptance"] }));
  assert.throws(() => readCapabilityLoopPolicy({ file }), (err) => err.code === "INVALID_LOOP_POLICY");
  fs.writeFileSync(file, JSON.stringify({ schema: "capability-loop-policy/1", enabled: "yes", allow: ["recalibrate-cost"] }));
  assert.throws(() => readCapabilityLoopPolicy({ file }), (err) => err.code === "INVALID_LOOP_POLICY");
  fs.writeFileSync(file, JSON.stringify({ schema: "capability-loop-policy/1", enabled: true, allow: ["recalibrate-cost", "request-permission"], by: "tide-drive", minIntervalMs: 600000 }));
  const ok = readCapabilityLoopPolicy({ file });
  assert.equal(ok.exists, true);
  assert.equal(ok.enabled, true);
  assert.deepEqual(ok.allow, ["recalibrate-cost", "request-permission"]);
  assert.equal(ok.by, "tide-drive");
});

test("tick: disabled → no read/no state; throttle interval respects lastRunAt; overrides apply", () => {
  const root = tempRoot();
  let readCalls = 0;
  const read = () => {
    readCalls += 1;
    return { proposals: { count: 0, proposals: [] }, attribution: { totals: {} }, revisions: { file: path.join(root, "capability-revisions.json") } };
  };
  const disabled = runCapabilityLoopTick({ root, env: {}, now: NOW, read });
  assert.equal(disabled.schema, CAPABILITY_LOOP_TICK_SCHEMA);
  assert.equal(disabled.action, "disabled");
  assert.equal(readCalls, 0, "disabled tick must not read the work book");
  assert.equal(fs.existsSync(path.join(root, "capability-loop-tick.json")), false);

  const policyFile = path.join(root, "capability-loop-policy.json");
  fs.writeFileSync(policyFile, JSON.stringify({ schema: "capability-loop-policy/1", enabled: true, allow: ["recalibrate-cost"], by: "tide-drive", minIntervalMs: 1000 }));
  const applies = [];
  const apply = (args) => {
    applies.push(args);
    return { ok: true, dryRun: args.dryRun, by: args.by, allow: args.allow, considered: 0, applied: [], planned: [], skipped: [], failures: [] };
  };
  const first = runCapabilityLoopTick({ root, env: {}, now: NOW, read, apply });
  assert.equal(first.action, "applied");
  assert.equal(readCalls, 1);
  assert.equal(applies.length, 1);
  assert.equal(applies[0].by, "tide-drive");
  assert.deepEqual(applies[0].allow, ["recalibrate-cost"]);
  assert.equal(first.stateFile, path.join(root, "capability-loop-tick.json"));
  const state = readLoopTickState({ file: first.stateFile });
  assert.equal(state.lastRunAt, NOW);

  const throttled = runCapabilityLoopTick({ root, env: {}, now: NOW + 400, read, apply });
  assert.equal(throttled.action, "throttled");
  assert.equal(readCalls, 1, "throttled tick must not read the work book");
  assert.equal(throttled.nextAt, new Date(NOW + 1000).toISOString());

  const due = runCapabilityLoopTick({ root, env: {}, now: NOW + 1000, read, apply });
  assert.equal(due.action, "applied");
  assert.equal(readCalls, 2);
  // CLI-style override: allow + by + dryRun; does not overwrite state when dryRun
  const overridden = runCapabilityLoopTick({
    root,
    env: {},
    now: NOW + 1500,
    policyFile: path.join(root, "no-such-policy.json"),
    allow: ["recalibrate-cost", "request-permission"],
    by: "cli",
    dryRun: true,
    read,
    apply,
  });
  assert.equal(overridden.action, "dry-run");
  assert.deepEqual(overridden.policy.allow, ["recalibrate-cost", "request-permission"]);
  assert.equal(overridden.autoApply.by, "cli");
  assert.equal(overridden.autoApply.dryRun, true);
  assert.equal(readLoopTickState({ file: first.stateFile }).lastRunAt, NOW + 1000, "dry-run leaves throttle state untouched");

  const onlyDue = loopTickDue({ policy: { enabled: true, allow: ["recalibrate-cost"], minIntervalMs: 0 }, state: { lastRunAt: NOW }, now: NOW });
  assert.equal(onlyDue.due, true);
});

test("tick: real autoapply applies allowlisted recalibrate-cost, skips verification-system, audits ledger + state", () => {
  const root = tempRoot();
  const packsDir = packsFixture(root, 300);
  const revisionsFile = path.join(root, "capability-revisions.json");
  const cost = {
    id: "prop:capability-manifest:demo-pack:alpha:recalibrate-cost",
    target: "capability-manifest",
    action: "recalibrate-cost",
    capabilityId: "demo-pack:alpha",
    title: "成本校准",
    reason: "声明成本 300 高于实测",
    evidence: { suggestedCost: 500 },
    requiresHumanApproval: true,
  };
  const verify = {
    id: "prop:verification-system:global:calibrate-acceptance",
    target: "verification-system",
    action: "calibrate-acceptance",
    capabilityId: null,
    title: "验收校准",
    requiresIndependentReview: true,
    requiresHumanApproval: true,
  };
  const loop = {
    proposals: { count: 2, proposals: [cost, verify] },
    attribution: { totals: { snapshots: 3, executions: 3, pass: 3, fail: 0 } },
    revisions: { file: revisionsFile, counts: { approved: 0, rejected: 0, applied: 0 } },
    packsDir,
  };
  const policyFile = path.join(root, "capability-loop-policy.json");
  fs.writeFileSync(policyFile, JSON.stringify({ schema: "capability-loop-policy/1", enabled: true, allow: ["recalibrate-cost"], by: "tide-drive", minIntervalMs: 600000 }));
  const result = runCapabilityLoopTick({
    root,
    env: {},
    now: NOW,
    read: () => loop,
    apply: autoApplyRevisions,
  });
  assert.equal(result.action, "applied");
  assert.equal(result.ok, true);
  assert.equal(result.autoApply.applied.length, 1);
  assert.equal(result.autoApply.applied[0].id, cost.id);
  assert.equal(result.autoApply.applied[0].application.method, "auto-policy");
  assert.ok(result.autoApply.skipped.some((s) => s.id === verify.id && s.reason === "requires-independent-review"));
  const manifest = JSON.parse(fs.readFileSync(path.join(packsDir, "demo-pack", "manifest.json"), "utf8"));
  assert.equal(manifest.capabilities[0].cost, 500);
  const ledger = readRevisionLedger(revisionsFile);
  assert.equal(ledger.revisions[cost.id].status, "applied");
  assert.equal(ledger.revisions[cost.id].approval.by, "tide-drive");
  assert.equal(ledger.revisions[cost.id].approval.method, "auto-policy");
  assert.equal(ledger.revisions[verify.id], undefined, "verification-system draft is never auto-approved");
  const state = readLoopTickState({ file: result.stateFile });
  assert.equal(state.lastRunAt, NOW);
  assert.equal(result.stateFile, path.join(root, "capability-loop-tick.json"));
});

test("CLI: facet capability tick --allow --dry-run --by emits a structured dry-run result", async () => {
  const { capabilityMain } = await import("../facet/cli/capability-commands.mjs");
  const root = tempRoot();
  const logs = [];
  const errors = [];
  const rc = await capabilityMain(
    ["tick", "--root", root, "--space", "default", "--allow", "recalibrate-cost", "--by", "cli-smoke", "--dry-run"],
    { env: { ...process.env, FACET_ROOT: root, FACET_WORK_STORE_BACKEND: "sqlite" }, log: (l) => logs.push(l), logError: (l) => errors.push(l) },
  );
  assert.equal(rc, 0, errors.join("\n"));
  const out = JSON.parse(logs.at(-1));
  assert.equal(out.action, "dry-run");
  assert.equal(out.ok, true);
  assert.deepEqual(out.policy.allow, ["recalibrate-cost"]);
  assert.equal(out.policy.by, "cli-smoke");
  assert.equal(out.autoApply.dryRun, true);
  assert.equal(fs.existsSync(path.join(root, "capability-loop-tick.json")), false, "dry-run must not write state");
});