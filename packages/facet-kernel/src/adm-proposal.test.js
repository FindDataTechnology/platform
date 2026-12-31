// ADM proposal (adm-proposal/1) shape + constraint gate + snapshot builder.
// Run: node --test packages/facet-kernel/src/adm-proposal.test.js

import test from "node:test";
import assert from "node:assert/strict";
import { verifyCapabilitySetSnapshot, resolveCapabilitySet } from "./capability-assembly.js";
import {
  ADM_PROPOSAL_SCHEMA,
  buildSnapshotFromAdmProposal,
  checkAdmProposalConstraints,
  validateAdmProposal,
} from "./adm-proposal.js";

const ATOMS = [
  {
    id: "demo:alpha", pack: "demo", localId: "alpha", kind: "skill", ref: "alpha",
    summary: "甲：目标对齐", provides: ["目标"], triggers: ["新需求"], requires: [],
    roles: ["planner"], permissions: [], verifiers: [], cost: 300, origin: "declared",
  },
  {
    id: "demo:beta", pack: "demo", localId: "beta", kind: "skill", ref: "beta",
    summary: "乙：验收", provides: ["验收"], triggers: ["验收"], requires: [],
    roles: [], permissions: [], verifiers: [], cost: 200, origin: "declared",
  },
  {
    id: "demo:gamma", pack: "demo", localId: "gamma", kind: "skill", ref: "gamma",
    summary: "丙：依赖 delta", provides: ["依赖"], triggers: ["依赖"], requires: ["delta"],
    roles: [], permissions: [], verifiers: [], cost: 100, origin: "declared",
  },
  {
    id: "demo:delta", pack: "demo", localId: "delta", kind: "skill", ref: "delta",
    summary: "丁：被依赖", provides: ["被依赖"], triggers: ["被依赖"], requires: [],
    roles: [], permissions: [], verifiers: [], cost: 100, origin: "declared",
  },
  {
    id: "demo:omega", pack: "demo", localId: "omega", kind: "skill", ref: "omega",
    summary: "戊：可选", provides: ["可选"], triggers: ["可选"], requires: [],
    roles: [], permissions: [], verifiers: [], cost: 100, origin: "declared",
  },
  {
    id: "demo:secret", pack: "demo", localId: "secret", kind: "skill", ref: "secret",
    summary: "己：机密", provides: ["机密"], triggers: ["机密"], requires: [],
    roles: [], permissions: ["git.push"], verifiers: [], cost: 100, origin: "declared",
  },
];

const proposal = (selectedIds, extra = {}) => ({
  schema: ADM_PROPOSAL_SCHEMA,
  selectedIds,
  confidence: 0.9,
  adapterId: "stub-v0",
  ...extra,
});

const baseInput = {
  catalog: ATOMS,
  goal: "新需求",
  role: "planner",
  permissions: [],
  budget: {},
  required: [],
  maxOptional: undefined,
};

test("validateAdmProposal: accepts shape-valid proposal, rejects malformed shapes", () => {
  assert.deepEqual(validateAdmProposal(proposal(["demo:alpha"])), { ok: true, errors: [] });
  assert.equal(validateAdmProposal(null).ok, false);
  assert.equal(validateAdmProposal({ schema: "wrong", selectedIds: ["a"] }).ok, false);
  assert.equal(validateAdmProposal({ schema: ADM_PROPOSAL_SCHEMA, selectedIds: [] }).ok, false);
  assert.equal(validateAdmProposal({ schema: ADM_PROPOSAL_SCHEMA, selectedIds: ["a", "a"] }).ok, false);
  assert.equal(validateAdmProposal(proposal(["demo:alpha"], { confidence: 1.2 })).ok, false);
  assert.equal(validateAdmProposal(proposal(["demo:alpha"], { scores: { "demo:alpha": "high" } })).ok, false);
  assert.equal(validateAdmProposal(proposal(["demo:alpha"], { adapterId: "" })).ok, false);
});

test("checkAdmProposalConstraints: constraint-clean selection passes (role required + optional)", () => {
  const res = checkAdmProposalConstraints({
    ...baseInput,
    proposal: proposal(["demo:alpha", "demo:beta"]),
  });
  assert.deepEqual(res, { ok: true, violations: [] });
  const withDeps = checkAdmProposalConstraints({
    ...baseInput,
    proposal: proposal(["demo:alpha", "demo:gamma", "demo:delta"]),
  });
  assert.deepEqual(withDeps, { ok: true, violations: [] });
  const grantAll = checkAdmProposalConstraints({
    ...baseInput,
    permissions: ["*"],
    proposal: proposal(["demo:alpha", "demo:secret"]),
  });
  assert.deepEqual(grantAll, { ok: true, violations: [] });
});

test("checkAdmProposalConstraints: rejects required / dependency / permission / budget / optional-cap violations", () => {
  const missingRequired = checkAdmProposalConstraints({
    ...baseInput,
    proposal: proposal(["demo:beta"]),
  });
  assert.equal(missingRequired.ok, false);
  assert.ok(missingRequired.violations.some((v) => v.code === "required_missing" && v.id === "demo:alpha"));

  const missingDep = checkAdmProposalConstraints({
    ...baseInput,
    proposal: proposal(["demo:alpha", "demo:gamma"]),
  });
  assert.equal(missingDep.ok, false);
  assert.ok(missingDep.violations.some((v) => v.code === "dependency_missing" && v.id === "demo:gamma" && v.requires === "demo:delta"));

  const denied = checkAdmProposalConstraints({
    ...baseInput,
    proposal: proposal(["demo:alpha", "demo:secret"]),
  });
  assert.equal(denied.ok, false);
  assert.ok(denied.violations.some((v) => v.code === "permission_denied" && v.id === "demo:secret"));

  const overBudget = checkAdmProposalConstraints({
    ...baseInput,
    budget: { maxTokens: 400 },
    proposal: proposal(["demo:alpha", "demo:beta", "demo:omega"]),
  });
  assert.equal(overBudget.ok, false);
  assert.ok(overBudget.violations.some((v) => v.code === "budget_exceeded" && v.usedTokens === 600 && v.maxTokens === 400));

  const tooManyOptional = checkAdmProposalConstraints({
    ...baseInput,
    maxOptional: 1,
    proposal: proposal(["demo:alpha", "demo:beta", "demo:omega"]),
  });
  assert.equal(tooManyOptional.ok, false);
  assert.ok(tooManyOptional.violations.some((v) => v.code === "max_optional_exceeded" && v.count === 2 && v.maxOptional === 1));

  const unknown = checkAdmProposalConstraints({
    ...baseInput,
    proposal: proposal(["demo:alpha", "demo:nope"]),
  });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.violations.some((v) => v.code === "unknown_capability" && v.id === "demo:nope"));
});

test("buildSnapshotFromAdmProposal: produces a verifiable capability-set/1 snapshot", () => {
  const rule = resolveCapabilitySet({
    goal: "新需求",
    role: "planner",
    catalog: ATOMS,
    permissions: [],
    budget: {},
  });
  const proposalObj = proposal(["demo:alpha", "demo:beta"]);
  assert.equal(checkAdmProposalConstraints({ ...baseInput, proposal: proposalObj }).ok, true);
  const snapshot = buildSnapshotFromAdmProposal({
    ...baseInput,
    proposal: proposalObj,
    catalogDigest: rule.catalogDigest,
  });
  assert.deepEqual(verifyCapabilitySetSnapshot(snapshot), { ok: true, errors: [] });
  assert.deepEqual(snapshot.selected.map((s) => s.id), ["demo:alpha", "demo:beta"]);
  assert.equal(snapshot.selected[0].why, "role");
  assert.equal(snapshot.selected[1].why, "adm");
  assert.equal(snapshot.budget.maxTokens, 12000);
  assert.equal(snapshot.budget.usedTokens, 500);
  assert.equal(snapshot.catalogDigest, rule.catalogDigest);
  assert.ok(snapshot.deferred.some((row) => row.id === "demo:omega"));
  assert.ok(snapshot.excluded.some((row) => row.id === "demo:secret" && row.reason === "permission"));
  assert.notEqual(snapshot.digest, rule.digest);
});