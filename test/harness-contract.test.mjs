// Pure tests for the Spec-Driven Harness contract (harness-contract/1).
import test from "node:test";
import assert from "node:assert/strict";
import {
  HARNESS_CONTRACT_SCHEMA,
  evaluateHarnessContract,
  normalizeStoryContract,
  validateChangeContractFile,
  buildContractAudit,
  summarizeBoardContract,
} from "../lib/harness-contract.js";

const story = {
  id: "us-test-harness",
  harness_contract: {
    required_capabilities: ["cap.shared-tool", "cap.new-widget"],
    boundaries: ["不得绕过统一认证", "不新建第二套消息账本"],
    legacy_touchpoints: [{ id: "legacy-auth", path: "facet/old-auth.js", risk: "历史鉴权旁路" }],
    invariants: [{ id: "inv-audit", text: "所有写入必须留痕", verified_by: "test/audit.test.mjs" }],
    non_goals: ["不做 UI 动效"],
  },
};

const blueprint = { id: "test-blueprint", doc: { product: "test", user_stories: [story] } };

const validContract = {
  schema: HARNESS_CONTRACT_SCHEMA,
  capabilities: [
    { id: "cap.shared-tool", mode: "reuse", ref: "capability:cap.shared-tool" },
    { id: "cap.new-widget", mode: "new", ref: "lib/widget.js", tests: ["test/widget.test.mjs"] },
  ],
  legacy: [
    { id: "legacy-auth", path: "facet/old-auth.js", adapter: "lib/auth-adapter.js", characterization: "test/legacy-auth.test.mjs" },
  ],
  boundaries_acknowledged: true,
  invariants: [{ id: "inv-audit", text: "所有写入必须留痕", verified_by: "test/audit.test.mjs" }],
  non_goals_acknowledged: true,
};

test("normalizeStoryContract parses required infrastructure fields", () => {
  const c = normalizeStoryContract(story.harness_contract);
  assert.equal(c.declared, true);
  assert.deepEqual(c.requiredCapabilities.map((x) => x.id), ["cap.shared-tool", "cap.new-widget"]);
  assert.equal(c.legacyTouchpoints[0].path, "facet/old-auth.js");
  assert.equal(c.invariants[0].verifiedBy, "test/audit.test.mjs");
  assert.equal(c.boundaries.length, 2);
  assert.equal(c.nonGoals.length, 1);
});

test("legacy stories without harness_contract are untouched (not required)", () => {
  const out = evaluateHarnessContract({
    changeId: "legacy-change",
    proposalStories: ["us-old"],
    blueprints: [{ id: "bp", doc: { user_stories: [{ id: "us-old", title: "旧故事" }] } }],
  });
  assert.equal(out.ok, true);
  assert.equal(out.required, false);
  assert.equal(out.errors.length, 0);
});

test("missing harness-contract.yaml is red when a claimed story declares a contract", () => {
  const out = evaluateHarnessContract({
    changeId: "chg-1",
    proposalStories: ["us-test-harness"],
    blueprints: [blueprint],
  });
  assert.equal(out.ok, false);
  assert.equal(out.required, true);
  assert.equal(out.errors[0].code, "HARNESS_CONTRACT_MISSING");
});

test("valid contract resolves reuse/new capabilities, legacy adapter, boundaries and invariants", () => {
  const check = validateChangeContractFile(validContract);
  assert.equal(check.ok, true, JSON.stringify(check.errors));
  const out = evaluateHarnessContract({
    changeId: "chg-1",
    proposalStories: ["us-test-harness"],
    changeContract: validContract,
    blueprints: [blueprint],
    capabilities: [
      { id: "cap.shared-tool", status: "ready" },
      { id: "cap.new-widget", status: "draft" },
    ],
  });
  assert.equal(out.ok, true, JSON.stringify(out.errors));
  assert.equal(out.coverage.requiredCapabilities, 2);
  assert.equal(out.coverage.reusedCapabilities, 1);
  assert.equal(out.coverage.newCapabilities, 1);
  assert.equal(out.coverage.legacyTouchpoints, 1);
  assert.equal(out.coverage.legacyAdapted, 1);
  assert.equal(out.coverage.invariantsVerified, 1);
  assert.equal(out.warnings.length, 0);
});

test("reuse requires a ready capability in ledger; new requires tests; legacy needs adapter+characterization", () => {
  const bad = {
    ...validContract,
    capabilities: [
      { id: "cap.shared-tool", mode: "reuse", ref: "x" },
      { id: "cap.new-widget", mode: "new", ref: "lib/widget.js" },
    ],
    legacy: [{ id: "legacy-auth", path: "facet/old-auth.js" }],
    boundaries_acknowledged: false,
    invariants: [],
  };
  const out = evaluateHarnessContract({
    changeId: "chg-bad",
    proposalStories: ["us-test-harness"],
    changeContract: bad,
    blueprints: [blueprint],
    capabilities: [{ id: "cap.shared-tool", status: "draft" }],
  });
  assert.equal(out.ok, false);
  const codes = new Set(out.errors.map((e) => e.code));
  for (const code of [
    "CAPABILITY_NOT_READY",
    "NEW_CAPABILITY_UNVERIFIED",
    "LEGACY_ADAPTER_MISSING",
    "LEGACY_CHARACTERIZATION_MISSING",
    "BOUNDARIES_NOT_ACKNOWLEDGED",
    "INVARIANT_NOT_VERIFIED",
  ]) {
    assert.ok(codes.has(code), `expected ${code} in ${[...codes].join(",")}`);
  }
});

test("reuse ref is mandatory even without a ledger; undeclared capability is red", () => {
  const out = evaluateHarnessContract({
    changeId: "chg-ref",
    proposalStories: ["us-test-harness"],
    changeContract: {
      ...validContract,
      capabilities: [
        { id: "cap.shared-tool", mode: "reuse" },
        { id: "cap.new-widget", mode: "new", ref: "lib/widget.js", tests: ["test/widget.test.mjs"] },
      ],
    },
    blueprints: [blueprint],
  });
  assert.ok(out.errors.some((e) => e.code === "CAPABILITY_REUSE_REF_MISSING"));
  const missing = evaluateHarnessContract({
    changeId: "chg-undeclared",
    proposalStories: ["us-test-harness"],
    changeContract: { ...validContract, capabilities: [{ id: "cap.shared-tool", mode: "reuse", ref: "x" }] },
    blueprints: [blueprint],
  });
  assert.ok(missing.errors.some((e) => e.code === "CAPABILITY_NOT_DECLARED"));
});

test("contract audit summarizes stories, open failures and board view", () => {
  const audit = buildContractAudit({
    blueprints: [blueprint],
    changes: [
      { changeId: "chg-open", archived: false, proposalStories: ["us-test-harness"], contract: validContract },
      { changeId: "chg-missing", archived: false, proposalStories: ["us-test-harness"], contract: null },
      { changeId: "chg-old", archived: true, proposalStories: ["us-test-harness"], contract: null },
    ],
    capabilities: [{ id: "cap.shared-tool", status: "ready" }],
  });
  assert.equal(audit.summary.contractStories, 1);
  assert.equal(audit.summary.requiredCapabilitiesDistinct, 2);
  assert.equal(audit.summary.legacyTouchpoints, 1);
  assert.equal(audit.summary.invariants, 1);
  assert.equal(audit.summary.changes, 3);
  assert.equal(audit.summary.changesWithContract, 1);
  assert.equal(audit.summary.openChanges, 2);
  assert.equal(audit.summary.openGateFailures, 1);
  assert.equal(audit.summary.archivedDebt, 1);
  assert.equal(audit.openFailures[0].changeId, "chg-missing");
  const board = summarizeBoardContract(audit);
  assert.equal(board.available, true);
  assert.equal(board.gateOk, false);
});