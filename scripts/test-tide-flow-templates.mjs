import test from "node:test";
import assert from "node:assert/strict";
import { deriveFlowDecision } from "../lib/flow-template.js";
import {
  TIDE_CAPABILITY_ROLES,
  TIDE_FLOW_CATALOG_VALIDATION,
  TIDE_FLOW_DOCS_CONTRACT,
  TIDE_FLOW_GATES,
  TIDE_FLOW_TEMPLATES,
  deriveTideFlowDecision,
  flowSelectionFromChangeRow,
  flowTemplateById,
  planRoundPreflight,
  selectTideFlowTemplate,
  stewardPreExistingDirt,
  tideFlowEvidenceOf,
  tideTraitsFromChangeRow,
} from "../lib/tide-flow-templates.js";

test("built-in Tide flow catalog is valid", () => {
  assert.equal(TIDE_FLOW_CATALOG_VALIDATION.ok, true, JSON.stringify(TIDE_FLOW_CATALOG_VALIDATION.errors));
  assert.equal(TIDE_FLOW_TEMPLATES.length, 6);
  for (const tpl of TIDE_FLOW_TEMPLATES) {
    for (const node of tpl.nodes) {
      for (const gate of node.gates) assert.ok(Object.hasOwn(TIDE_FLOW_GATES, gate), `${tpl.id}:${node.id} unregistered gate ${gate}`);
      assert.equal(TIDE_CAPABILITY_ROLES[node.capability], node.defaultRole, `${tpl.id}:${node.id} capability/role mismatch`);
    }
  }
});

test("selector precedence: explicit > landed > quick > combined > env-gated > standard", () => {
  assert.equal(selectTideFlowTemplate({ traits: { landed: true, tier: "quick", reviewVerify: "combined", envGated: true } }).template.id, "tide-closeout");
  assert.equal(selectTideFlowTemplate({ traits: { tier: "quick", reviewVerify: "combined" } }).template.id, "tide-quick");
  assert.equal(selectTideFlowTemplate({ traits: { reviewVerify: "combined", envGated: true } }).template.id, "tide-fast-fix");
  assert.equal(selectTideFlowTemplate({ traits: { envGated: true } }).template.id, "tide-env-gated");
  assert.equal(selectTideFlowTemplate({ traits: {} }).template.id, "tide-standard");
  assert.equal(selectTideFlowTemplate({ traits: { envGated: true }, explicitId: "tide-standard" }).template.id, "tide-standard");
  assert.equal(selectTideFlowTemplate({ traits: {}, explicitId: "tide-standard@1" }).template.id, "tide-standard");
  const unknown = selectTideFlowTemplate({ traits: {}, explicitId: "tide-nope" });
  assert.equal(unknown.template, null);
  assert.equal(unknown.reason, "explicit-unknown");
});

test("flowSelectionFromChangeRow reads meta.review_verify / tier / flow_template", () => {
  assert.equal(flowSelectionFromChangeRow({ phase: "landed", acceptance: {} }).template.id, "tide-closeout");
  assert.equal(
    flowSelectionFromChangeRow({ phase: "planned", acceptance: { meta: { review_verify: "combined" }, tasks: [] } }).template.id,
    "tide-fast-fix",
  );
  assert.equal(
    flowSelectionFromChangeRow({ phase: "planned", acceptance: { tasks: [{ id: "1.1", cls: "env-gated" }] } }).template.id,
    "tide-env-gated",
  );
  assert.equal(
    flowSelectionFromChangeRow({ phase: "planned", acceptance: { meta: { tier: "quick" }, tasks: [] } }).template.id,
    "tide-quick",
  );
  const explicit = flowSelectionFromChangeRow({
    phase: "planned",
    acceptance: { meta: { flow_template: "tide-fast-fix", review_verify: "combined" }, tasks: [] },
  });
  assert.equal(explicit.template.id, "tide-fast-fix");
  assert.equal(explicit.reason, "explicit");
  const unknown = flowSelectionFromChangeRow({
    phase: "planned",
    acceptance: { meta: { flow_template: "tide-missing" }, tasks: [] },
  });
  assert.equal(unknown.template, null);
  assert.equal(unknown.reason, "explicit-unknown");
  assert.deepEqual(tideTraitsFromChangeRow({ phase: "landed", acceptance: { tasks: [] } }), {
    landed: true,
    tier: null,
    reviewVerify: null,
    envGated: false,
  });
});

test("standard template is a real executable flow from implement to deterministic closeout", () => {
  const tpl = flowTemplateById("tide-standard", 1);
  const gates = (all = false) => Object.fromEntries(Object.keys(TIDE_FLOW_GATES).map((g) => [g, all]));
  const nodes = (statuses) => ({ nodes: statuses });

  let d = deriveFlowDecision({ template: tpl, evidence: {}, gates: gates() });
  assert.equal(d.nodeId, "implement");
  assert.equal(d.role, "tide-implementer");
  assert.equal(d.mode, "pool");
  assert.equal(d.eligible, true);

  d = deriveFlowDecision({
    template: tpl,
    evidence: nodes({ implement: { status: "done" }, review: { status: "ready" } }),
    gates: { ...gates(), "implement-gate": true },
  });
  assert.equal(d.nodeId, "review");
  assert.equal(d.role, "tide-reviewer");
  assert.equal(d.eligible, true);

  d = deriveFlowDecision({
    template: tpl,
    evidence: nodes({ implement: { status: "done" }, review: { status: "done" }, verify: { status: "ready" } }),
    gates: { ...gates(), "implement-gate": true, "review-pass": true },
  });
  assert.equal(d.nodeId, "verify");
  assert.equal(d.role, "tide-verifier");

  d = deriveFlowDecision({
    template: tpl,
    evidence: nodes({
      implement: { status: "done" },
      review: { status: "done" },
      verify: { status: "done" },
      merge: { status: "ready" },
    }),
    gates: { ...gates(), "implement-gate": true, "review-pass": true, "verify-pass": true, "ci-covered": true },
  });
  assert.equal(d.nodeId, "merge");
  assert.equal(d.role, "tide-steward");

  d = deriveFlowDecision({
    template: tpl,
    evidence: nodes({
      implement: { status: "done" },
      review: { status: "done" },
      verify: { status: "done" },
      merge: { status: "done" },
    }),
    gates: {
      ...gates(),
      "implement-gate": true,
      "review-pass": true,
      "verify-pass": true,
      "ci-covered": true,
      "admit-ok": true,
      "worktree-clean": true,
    },
  });
  assert.equal(d.nodeId, "closeout");
  assert.equal(d.role, "tide-reconciler");
  assert.equal(d.mode, "closeout");
  assert.equal(d.eligible, true);
  assert.equal(d.deterministic, true);
  assert.equal(d.runtime.usesLlm, false);
  assert.equal(d.runtime.occupiesSlot, false);

  d = deriveFlowDecision({
    template: tpl,
    evidence: nodes({
      implement: { status: "done" },
      review: { status: "done" },
      verify: { status: "done" },
      merge: { status: "done" },
      closeout: { status: "done" },
    }),
    gates: { ...gates(true) },
  });
  assert.equal(d.terminal, true);
  assert.equal(d.reason, "flow-done");
});

test("standard flow refuses a done node without gate and merge without admit", () => {
  const tpl = flowTemplateById("tide-standard", 1);
  const missingGate = deriveFlowDecision({
    template: tpl,
    evidence: { nodes: { implement: { status: "done" } } },
    gates: { "implement-gate": false },
  });
  assert.equal(missingGate.blockedKind, "invalid_state");
  assert.equal(missingGate.reason, "gate-evidence-missing");

  const noAdmit = deriveFlowDecision({
    template: tpl,
    evidence: {
      nodes: {
        implement: { status: "done" },
        review: { status: "done" },
        verify: { status: "done" },
        merge: { status: "blocked", blockedKind: "invalid_state", ownerRole: "tide-verifier", mode: "verify" },
      },
    },
    gates: { "implement-gate": true, "review-pass": true, "verify-pass": true, "ci-covered": true },
  });
  assert.equal(noAdmit.eligible, false);
  assert.equal(noAdmit.role, "tide-verifier");
  assert.equal(noAdmit.nodeId, "merge");
});

test("documents contract is part of every template", () => {
  assert.deepEqual(TIDE_FLOW_DOCS_CONTRACT["tide-closeout"].closeout, ["archive-record"]);
  assert.deepEqual(TIDE_FLOW_DOCS_CONTRACT["tide-standard"].implement, ["code-change", "test-evidence"]);
  assert.ok(TIDE_FLOW_DOCS_CONTRACT["tide-standard"].merge.includes("steward-merge-notes"));
  assert.ok(TIDE_FLOW_DOCS_CONTRACT["tide-fast-fix"]["review-verify"].includes("review-notes"));
});

test("Tide adapter: standard cards derive implement → review → merge-blocked owner", () => {
  const tpl = flowTemplateById("tide-standard", 1);
  let d = deriveTideFlowDecision({ template: tpl, phase: "planned", cards: [] });
  assert.equal(d.nodeId, "implement");
  assert.equal(d.role, "tide-implementer");
  assert.equal(d.eligible, true);

  d = deriveTideFlowDecision({
    template: tpl,
    phase: "executing",
    cards: [
      { taskId: "bl-x--1.1", kind: "implement", status: "done" },
      { taskId: "bl-x--2.1", kind: "review", status: "ready" },
    ],
  });
  assert.equal(d.nodeId, "review");
  assert.equal(d.role, "tide-reviewer");
  assert.equal(d.mode, "review");
  assert.equal(d.eligible, true);

  d = deriveTideFlowDecision({
    template: tpl,
    phase: "executing",
    cards: [
      { taskId: "bl-x--1.1", kind: "implement", status: "done" },
      { taskId: "bl-x--2.1", kind: "review", status: "done" },
      { taskId: "bl-x--3.1", kind: "verify", status: "done" },
      { taskId: "bl-x--merge", kind: "review", status: "ready" },
    ],
    admitOk: false,
    admitMissing: ["bl-x--verify:verify"],
  });
  assert.equal(d.nodeId, "merge");
  assert.equal(d.eligible, false);
  assert.equal(d.blockedKind, "invalid_state");
  assert.equal(d.role, "tide-verifier");
  assert.equal(d.mode, "verify");
  assert.equal(d.releaseCondition, "admit-pass");
});

test("Tide adapter: admitted merge is ready for steward; landed change is deterministic closeout", () => {
  const standard = flowTemplateById("tide-standard", 1);
  const admitted = deriveTideFlowDecision({
    template: standard,
    phase: "executing",
    cards: [
      { taskId: "bl-x--1.1", kind: "implement", status: "done" },
      { taskId: "bl-x--2.1", kind: "review", status: "done" },
      { taskId: "bl-x--3.1", kind: "verify", status: "done" },
      { taskId: "bl-x--merge", kind: "review", status: "ready" },
    ],
    admitOk: true,
  });
  assert.equal(admitted.nodeId, "merge");
  assert.equal(admitted.role, "tide-steward");
  assert.equal(admitted.mode, "merge");
  assert.equal(admitted.eligible, true);

  const closeout = flowTemplateById("tide-closeout", 1);
  const landed = deriveTideFlowDecision({
    template: closeout,
    phase: "landed",
    cards: [
      { taskId: "bl-x--1.1", kind: "implement", status: "ready" },
      { taskId: "bl-x--verify", kind: "verify", status: "blocked", gateVerdict: "block" },
    ],
    admitOk: false,
  });
  assert.equal(landed.nodeId, "closeout");
  assert.equal(landed.role, "tide-reconciler");
  assert.equal(landed.mode, "closeout");
  assert.equal(landed.deterministic, true);
  assert.equal(landed.eligible, true);
});

test("Tide adapter: fast-fix combined judge and env-gated env-round", () => {
  const fast = flowTemplateById("tide-fast-fix", 1);
  const judge = deriveTideFlowDecision({
    template: fast,
    phase: "executing",
    cards: [
      { taskId: "bl-x--1.1", kind: "implement", status: "done" },
      { taskId: "bl-x--review-verify", kind: "review", status: "ready" },
    ],
  });
  assert.equal(judge.nodeId, "review-verify");
  assert.equal(judge.mode, "combined-judge");
  assert.equal(judge.role, "tide-reviewer");
  assert.equal(judge.eligible, true);

  const env = flowTemplateById("tide-env-gated", 1);
  const waiting = deriveTideFlowDecision({
    template: env,
    phase: "verifying",
    cards: [
      { taskId: "bl-x--1.1", kind: "implement", status: "done" },
      { taskId: "bl-x--3.1", kind: "verify", status: "blocked", cls: "env-gated", gateVerdict: "env_gated_pending" },
    ],
  });
  assert.equal(waiting.nodeId, "env-round");
  assert.equal(waiting.role, "env-runner");
  assert.equal(waiting.mode, "env-round");
  assert.equal(waiting.eligible, false);
  assert.equal(waiting.releaseCondition, "environment-evidence");
});

test("tideFlowEvidenceOf does not claim done when a card is still open", () => {
  const tpl = flowTemplateById("tide-standard", 1);
  const ev = tideFlowEvidenceOf({
    template: tpl,
    phase: "executing",
    cards: [
      { taskId: "bl-x--1.1", kind: "implement", status: "done" },
      { taskId: "bl-x--2.1", kind: "review", status: "ready" },
    ],
  });
  assert.equal(ev.nodes.implement.status, "done");
  assert.equal(ev.gates["implement-gate"], true);
  assert.equal(ev.nodes.review.status, "ready");
  assert.equal(ev.gates["review-pass"], undefined);
});

test("planRoundPreflight: fresh plan allows implement, terminal merge without admit blocks", () => {
  const taskPlan = { tasks: [{ id: "1.1", cls: "codeable" }] };
  const specs = [{ taskId: "bl-x--1.1", kind: "implement", cls: "codeable" }];
  const mergeSpec = { taskId: "bl-x--merge", kind: "review" };
  const fresh = planRoundPreflight({
    changeRow: { change_id: "x", phase: "planned", acceptance: { tasks: taskPlan.tasks } },
    taskPlan,
    specs,
    mergeSpec,
    ledgerTasks: [],
  });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.flowId, "tide-standard");
  assert.equal(fresh.decision.nodeId, "implement");
  assert.equal(fresh.decision.role, "tide-implementer");
  assert.equal(fresh.decision.mode, "pool");
  assert.equal(fresh.decision.eligible, true);

  const fullSpecs = [
    { taskId: "bl-x--1.1", kind: "implement", cls: "codeable" },
    { taskId: "bl-x--review", kind: "review", cls: "codeable" },
    { taskId: "bl-x--verify", kind: "verify", cls: "codeable" },
  ];
  const done = planRoundPreflight({
    changeRow: { change_id: "x", phase: "executing", acceptance: { tasks: taskPlan.tasks } },
    taskPlan,
    specs: fullSpecs,
    mergeSpec,
    ledgerTasks: fullSpecs.map((s) => ({ taskId: s.taskId, status: "done", evidenceRef: { gateVerdict: "pass" } })),
  });
  assert.equal(done.ok, true);
  assert.equal(done.decision.nodeId, "merge");
  assert.equal(done.decision.eligible, false);
  assert.equal(done.decision.blockedKind, "invalid_state");
  assert.equal(done.decision.reason, "admit-required");
});

test("planRoundPreflight: landed change is deterministic closeout, unknown explicit template fails closed", () => {
  const landed = planRoundPreflight({
    changeRow: { change_id: "x", phase: "landed", acceptance: { tasks: [] } },
    taskPlan: { tasks: [] },
    specs: [],
    mergeSpec: { taskId: "bl-x--merge", kind: "review" },
    ledgerTasks: [],
  });
  assert.equal(landed.ok, true);
  assert.equal(landed.flowId, "tide-closeout");
  assert.equal(landed.decision.nodeId, "closeout");
  assert.equal(landed.decision.deterministic, true);
  assert.equal(landed.decision.eligible, true);

  const unknown = planRoundPreflight({
    changeRow: { change_id: "x", phase: "planned", flow_template: "not-a-template", acceptance: { meta: { flow_template: "not-a-template" }, tasks: [] } },
    taskPlan: { tasks: [] },
    specs: [],
    mergeSpec: null,
    ledgerTasks: [],
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.reason, "explicit-unknown");
});

test("planRoundPreflight: direction disposition/storyGate fail-closed before flow selection", () => {
  const base = {
    changeRow: { change_id: "x", phase: "planned", acceptance: { tasks: [{ id: "1.1", cls: "codeable" }] } },
    taskPlan: { tasks: [{ id: "1.1", cls: "codeable" }] },
    specs: [{ taskId: "bl-x--1.1", kind: "implement", cls: "codeable" }],
    mergeSpec: null,
    ledgerTasks: [],
  };
  for (const disposition of ["quarantine", "superseded", "cancelled"]) {
    const res = planRoundPreflight({ ...base, changeRow: { ...base.changeRow, disposition } });
    assert.equal(res.ok, false);
    assert.equal(res.reason, `direction-${disposition}`);
  }
  const stale = planRoundPreflight({ ...base, storyGate: { ok: false, codes: ["STORY_RETIRED"] } });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, "direction-stale:STORY_RETIRED");
  const fresh = planRoundPreflight({ ...base, storyGate: { ok: true, codes: [] } });
  assert.equal(fresh.ok, true);
});

test("stewardPreExistingDirt: filters runtime noise, keeps real dirt", () => {
  const porcelain = [
    "?? .facet-acp-sessions.json",
    "?? openspec/changes/other-change/notes/verify.md",
    "?? openspec/changes/x/notes/steward-merge.md",
    " M openspec/changes/x/tasks.md",
    "?? src/new-file.js",
    " M scripts/tide-run-backlog.mjs",
    "R  old.js -> new.js",
  ].join("\n");
  const dirt = stewardPreExistingDirt(porcelain, { change: "x" });
  assert.deepEqual(dirt, [
    "?? src/new-file.js",
    " M scripts/tide-run-backlog.mjs",
    "R  old.js -> new.js",
  ]);
});

test("tide-direction: explicit-only governance template with plan/apply/residue/verify chain", () => {
  const tpl = flowTemplateById("tide-direction");
  assert.ok(tpl);
  assert.equal(tpl.kind, "governance");
  assert.equal(tpl.default, undefined);
  assert.equal(selectTideFlowTemplate({ traits: { landed: true } }).template.id, "tide-closeout");
  assert.equal(selectTideFlowTemplate({ traits: {}, explicitId: "tide-direction" }).template.id, "tide-direction");
  assert.equal(selectTideFlowTemplate({ traits: {}, explicitId: "direction" }).template.id, "tide-direction");
  assert.deepEqual(tpl.nodes.map((n) => n.id), ["direction-plan", "direction-apply", "direction-residue", "direction-verify"]);
  assert.equal(tpl.nodes[0].runtime.usesLlm, false);
  assert.equal(tpl.nodes[1].runtime.usesLlm, true);
  assert.equal(tpl.nodes[2].runtime.usesLlm, false);
  assert.equal(tpl.nodes[3].runtime.usesLlm, false);
  assert.deepEqual(tpl.nodes[2].gates, ["direction-residue-clean"]);
  assert.deepEqual(tpl.nodes[2].docs, ["residue-audit-record"]);
  assert.ok(TIDE_FLOW_GATES["direction-residue-clean"]);
  assert.deepEqual(TIDE_FLOW_DOCS_CONTRACT["tide-direction"].apply ?? TIDE_FLOW_DOCS_CONTRACT["tide-direction"]["direction-apply"], ["direction-apply-record"]);
  assert.deepEqual(TIDE_FLOW_DOCS_CONTRACT["tide-direction"]["direction-residue"], ["residue-audit-record"]);
});
