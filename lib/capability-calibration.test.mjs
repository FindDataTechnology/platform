// Unit + CLI integration tests: lib/capability-calibration.js — verification
// calibrations (capability-revisions/1 applied verification-system drafts) get
// consumed by newly declared cards and carried into settlement records.
//
// Run: node --test lib/capability-calibration.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  activeVerificationCalibrations,
  applyAcceptanceCalibrations,
  applyActiveCalibrationsToCard,
} from "./capability-calibration.js";
import {
  approveCapabilityRevision,
  applyCapabilityRevision,
  rejectCapabilityRevision,
} from "./capability-revisions.js";
import { workMain } from "../facet/cli/work-commands.mjs";
import { createWorkEngine, validateRunCard } from "../packages/facet-kernel/src/work.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

const T0 = Date.parse("2026-12-26T00:00:00.000Z");
const MIN = 60_000;

const VERIFY = {
  id: "prop:verification-system:global:calibrate-acceptance",
  target: "verification-system",
  action: "calibrate-acceptance",
  capabilityId: null,
  title: "验收判定 unknown 占比偏高",
  requiresIndependentReview: true,
  proposedChange: "补机判断言",
};

const OTHER_VERIFY = {
  id: "prop:verification-system:global:calibrate-acceptance:rejected",
  target: "verification-system",
  action: "calibrate-acceptance",
  capabilityId: null,
  title: "被拒草稿",
  requiresIndependentReview: true,
};

const COST = {
  id: "prop:capability-manifest:demo-pack:alpha:recalibrate-cost",
  target: "capability-manifest",
  action: "recalibrate-cost",
  capabilityId: "demo-pack:alpha",
  title: "成本校准",
  evidence: { suggestedCost: 500 },
};

function seedLedger(file) {
  approveCapabilityRevision({ file, proposal: VERIFY, by: "owner@x", reviewBy: "reviewer@x" });
  applyCapabilityRevision({
    file,
    proposal: VERIFY,
    by: "owner@x",
    patch: { acceptanceGuide: "新增验收必须含可机判的 exit-code 断言" },
  });
  approveCapabilityRevision({ file, proposal: OTHER_VERIFY, by: "owner@x", reviewBy: "reviewer@x" });
  rejectCapabilityRevision({ file, proposal: OTHER_VERIFY, by: "owner@x", reason: "不需要" });
  approveCapabilityRevision({ file, proposal: COST, by: "owner@x" });
  return file;
}

test("activeVerificationCalibrations: only applied verification-system calibrations, in order", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cal-root-"));
  const file = seedLedger(path.join(root, "capability-revisions.json"));
  const active = activeVerificationCalibrations({ file });
  assert.equal(active.length, 1);
  assert.equal(active[0].revisionId, VERIFY.id);
  assert.equal(active[0].acceptanceGuide, "新增验收必须含可机判的 exit-code 断言");
  assert.equal(active[0].appliedBy, "owner@x");
  // root-only resolution works (used by CLI declare / mobile route)
  assert.deepEqual(activeVerificationCalibrations({ root, env: {} }), active);
  // no ledger → []
  assert.deepEqual(activeVerificationCalibrations({ root: fs.mkdtempSync(path.join(os.tmpdir(), "cal-empty-")), env: {} }), []);
});

test("applyAcceptanceCalibrations: attaches metadata, augments llm-judged rubrics idempotently, leaves command-succeeds intact", () => {
  const cal = [{ revisionId: VERIFY.id, acceptanceGuide: "新增验收必须含可机判的 exit-code 断言" }];
  const card = {
    schema: "run-card/1",
    input: { prompt: "x" },
    acceptance: [
      { id: "cmd", kind: "command-succeeds" },
      { id: "judged", kind: "llm-judged", rubric: "原始标准" },
    ],
  };
  const once = applyAcceptanceCalibrations(card, { calibrations: cal });
  assert.deepEqual(once.applied, [VERIFY.id]);
  assert.equal(once.card.verificationCalibrations.length, 1);
  assert.deepEqual(once.card.acceptance[0], { id: "cmd", kind: "command-succeeds" });
  assert.match(once.card.acceptance[1].rubric, /原始标准/);
  assert.match(once.card.acceptance[1].rubric, /\[验收校准 prop:verification-system:global:calibrate-acceptance\] 新增验收必须含可机判的 exit-code 断言/);

  const twice = applyAcceptanceCalibrations(once.card, { calibrations: cal });
  assert.equal(twice.card.acceptance[1].rubric.split("[验收校准").length - 1, 1, "calibration block appended once");

  const untouched = applyAcceptanceCalibrations(card, { calibrations: [] });
  assert.equal(untouched.card, card);
  assert.deepEqual(untouched.applied, []);

  const viaActive = applyActiveCalibrationsToCard(card, { file: seedLedger(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cal-active-")), "capability-revisions.json")) });
  assert.equal(viaActive.card.verificationCalibrations[0].revisionId, VERIFY.id);
});

test("work kernel: validates verificationCalibrations and copies them into evidence/ledger at settlement", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cal-kernel-"));
  const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  const executor = {
    name: "scripted",
    kind: "tool",
    capabilities: [],
    async execute() {
      return { success: true, output: "ok", facts: {}, usage: { provider: "p", model: "m", tokensIn: 10, tokensOut: 5 } };
    },
  };
  const engine = createWorkEngine({ store, holder: "A", space: "default", executors: [executor] });
  const cal = [{ revisionId: VERIFY.id, acceptanceGuide: "新增验收必须含可机判的 exit-code 断言" }];
  const card = {
    schema: "run-card/1",
    id: "cal-card",
    input: { prompt: "x" },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "ran", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
    verificationCalibrations: cal,
  };
  engine.declare(card, { now: T0 });
  const out = await engine.tick(T0 + 2 * MIN);
  assert.deepEqual(out.settled.map((s) => s.taskId), ["cal-card"]);
  const evidence = store.listRecords("evidence", { taskId: "cal-card" });
  const ledger = store.listRecords("ledger", { taskId: "cal-card" });
  assert.equal(evidence.at(-1).verificationCalibrations.calibrations[0].revisionId, VERIFY.id);
  assert.equal(evidence.at(-1).verificationCalibrations.calibrations[0].acceptanceGuide, cal[0].acceptanceGuide);
  assert.equal(ledger.at(-1).verificationCalibrations.calibrations[0].revisionId, VERIFY.id);
  store.close();

  // invalid shapes fail closed
  for (const bad of [[], [{ acceptanceGuide: "" }], [{ acceptanceGuide: 42 }]]) {
    assert.throws(() => validateRunCard({ ...card, verificationCalibrations: bad }), (err) => err.code === "INVALID_CARD");
  }
});

test("facet work declare: consumes applied calibration into the declared card's rubric + metadata", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cal-cli-"));
  const revisionsFile = seedLedger(path.join(root, "capability-revisions.json"));
  const card = {
    schema: "run-card/1",
    id: "cli-cal",
    input: { prompt: "做一件事" },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "judged", kind: "llm-judged", rubric: "原始标准" }],
    budget: {},
    deadline: { seconds_max: 60 },
    allowed_harnesses: [],
    cadence: { at: new Date(T0 + MIN).toISOString() },
  };
  const logs = [];
  const rc = await workMain(
    ["declare", "--card", JSON.stringify(card), "--root", root, "--space", "default", "--now", new Date(T0).toISOString()],
    {
      env: { ...process.env, FACET_CAPABILITY_REVISIONS_FILE: revisionsFile, FACET_WORK_STORE_BACKEND: "sqlite" },
      log: (line) => logs.push(line),
      logError: (line) => logs.push(line),
      harnessAvailability: { available: false },
      executors: [],
    },
  );
  assert.equal(rc, 0, logs.join("\n"));
  const out = JSON.parse(logs.filter((l) => l.startsWith("{")).at(-1));
  assert.equal(out.ok, true);
  assert.deepEqual(out.verificationCalibrations, [VERIFY.id]);
  const store = createWorkStore({ dir: path.join(root, "work"), backend: "sqlite" });
  const task = store.getTask("cli-cal");
  assert.equal(task.card.verificationCalibrations[0].revisionId, VERIFY.id);
  assert.match(task.card.acceptance[0].rubric, /\[验收校准 prop:verification-system:global:calibrate-acceptance\]/);
  store.close();
});