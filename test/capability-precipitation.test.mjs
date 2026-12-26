// Pure tests for capability precipitation: candidate identity, reuse-first
// matching, idempotent evidence merge, fail-closed promotion and audit.
import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCapabilityCandidate,
  capabilityCandidateId,
  planCapabilityCandidateProposal,
  extractUnboundCapabilityProposals,
  extractRuntimeResultProposals,
  buildPromotedCapability,
  buildCapabilityCandidateAudit,
} from "../lib/capability-precipitation.js";

const EV = { evidenceRefs: ["runtime-turn:t1"] };

test("candidate normalize: deterministic id, kind/name/evidence validation, default proposed", () => {
  const cand = normalizeCapabilityCandidate({ kind: "skill", name: "Repo Review Skill", contract: "review repo", ...EV }, { now: 1000 });
  assert.match(cand.candidateId, /^cand:[a-f0-9]{16}$/);
  assert.equal(cand.candidateId, capabilityCandidateId({ tenantId: "default", projectId: "default", kind: "skill", name: "Repo Review Skill" }));
  assert.equal(cand.status, "proposed");
  assert.equal(cand.sourceKind, "manual");
  assert.equal(cand.suggestedCapabilityId, "cap.skill.repo-review-skill");
  assert.throws(() => normalizeCapabilityCandidate({ kind: "nope", name: "x", ...EV }), /kind/);
  assert.throws(() => normalizeCapabilityCandidate({ kind: "skill", name: "", ...EV }), /name/);
  assert.throws(() => normalizeCapabilityCandidate({ kind: "skill", name: "x" }), /evidenceRef/);
  assert.throws(() => normalizeCapabilityCandidate({ kind: "skill", name: "x", candidateId: "bad id", ...EV }), /id/);
});

test("candidate plan: reuse-first recommendation and evidence accumulation across repeats", () => {
  const incoming = normalizeCapabilityCandidate({ kind: "skill", name: "repo-review", contract: "review repo pull requests", sourceRefs: ["skills/repo-review.md"], ...EV }, { now: 1000 });
  const capabilities = [{ id: "cap.skill.repo-review", name: "repo review", kind: "skill", status: "ready", contract: "review repo pull requests", tags: ["review"], reuseCount: 3 }];
  const first = planCapabilityCandidateProposal({ existing: null, incoming, capabilities, now: 1000 });
  assert.equal(first.created, true);
  assert.equal(first.candidate.recommendation, "reuse");
  assert.equal(first.candidate.ledgerMatches[0].id, "cap.skill.repo-review");
  assert.equal(first.candidate.status, "proposed");
  assert.equal(first.candidate.ledgerMatches[0].status, "ready");

  const second = planCapabilityCandidateProposal({
    existing: first.candidate,
    incoming: { ...incoming, evidenceRefs: ["runtime-turn:t2"], tests: ["test/repo-review.test.mjs"] },
    capabilities: [],
    now: 2000,
  });
  assert.equal(second.created, false);
  assert.equal(second.duplicate, true);
  assert.deepEqual(second.candidate.evidenceRefs, ["runtime-turn:t1", "runtime-turn:t2"]);
  assert.deepEqual(second.candidate.tests, ["test/repo-review.test.mjs"]);
  assert.equal(second.candidate.createdAt, first.candidate.createdAt);
});

test("candidate plan: exact ready capability -> reuse, exact draft -> merge, unknown -> adopt", () => {
  const base = { kind: "tool", name: "deploy helper", contract: "deploy service", ...EV };
  const incoming = normalizeCapabilityCandidate(base, { now: 1000 });
  const exactReady = planCapabilityCandidateProposal({
    incoming: { ...base, suggestedCapabilityId: "cap.tool.deploy-helper" },
    capabilities: [{ id: "cap.tool.deploy-helper", name: "deployer", kind: "tool", status: "ready", contract: "deploy service" }],
    now: 1000,
  });
  assert.equal(exactReady.candidate.recommendation, "reuse");
  const exactDraft = planCapabilityCandidateProposal({
    incoming: { ...base, suggestedCapabilityId: "cap.tool.deploy-helper" },
    capabilities: [{ id: "cap.tool.deploy-helper", name: "deployer", kind: "tool", status: "draft", contract: "deploy service" }],
    now: 1000,
  });
  assert.equal(exactDraft.candidate.recommendation, "merge");
  const adopt = planCapabilityCandidateProposal({ incoming, capabilities: [], now: 1000 });
  assert.equal(adopt.candidate.recommendation, "adopt");
});

test("promotion: requires contract/tests/sourceRefs, preserves evidence, refuses rejected candidates", () => {
  const cand = normalizeCapabilityCandidate({ kind: "skill", name: "promote me", contract: "initial", ...EV }, { now: 1000 });
  assert.throws(() => buildPromotedCapability(cand, {}, { now: 2000 }), (err) => err.code === "CAPABILITY_TESTS_MISSING");
  assert.throws(
    () => buildPromotedCapability({ ...cand, tests: ["test/x.test.mjs"] }, {}, { now: 2000 }),
    (err) => err.code === "CAPABILITY_SOURCE_MISSING",
  );
  const ready = buildPromotedCapability({ ...cand, tests: ["test/x.test.mjs"], sourceRefs: ["scripts/x.mjs"] }, { contract: "final contract", owner: "team" }, { now: 2000 });
  assert.equal(ready.status, "ready");
  assert.equal(ready.id, cand.suggestedCapabilityId);
  assert.equal(ready.contract, "final contract");
  assert.equal(ready.owner, "team");
  assert.equal(ready.metadata.candidateId, cand.candidateId);
  assert.deepEqual(ready.metadata.evidenceRefs, ["runtime-turn:t1"]);
  assert.throws(() => buildPromotedCapability({ ...cand, status: "rejected" }, {}, { now: 2000 }), (err) => err.code === "CAPABILITY_CANDIDATE_REJECTED");
});

test("extract candidates: runtime assembly unbound atoms and structured turn proposals", () => {
  const assembly = {
    assemblyId: "asm:abc",
    capabilitySet: { selected: [{ id: "pack:skill-a", kind: "skill", ref: "skills/a.md", summary: "skill a summary" }] },
    runtime: { mounted: { skills: [{ id: "pack:skill-a", ref: "skills/a.md", summary: "skill a summary" }] } },
    persistentLayers: { capability: { ledger: { checked: true, required: false, bound: 0, unbound: [{ atomId: "pack:skill-a", ledgerId: null }] } } },
  };
  const proposals = extractUnboundCapabilityProposals(assembly, { changeId: "change-1", taskId: "task-1" });
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].kind, "skill");
  assert.equal(proposals[0].name, "pack:skill-a");
  assert.equal(proposals[0].contract, "skill a summary");
  assert.equal(proposals[0].suggestedCapabilityId, "cap.auto.pack:skill-a");
  assert.deepEqual(proposals[0].evidenceRefs, ["runtime-assembly:asm:abc"]);
  assert.equal(proposals[0].changeId, "change-1");

  const fromResult = extractRuntimeResultProposals(
    {
      text: "done",
      capabilityProposals: [
        { kind: "tool", name: "lint runner", contract: "run lint", tests: ["test/lint.test.mjs"], sourceRefs: ["scripts/lint.mjs"] },
        { kind: "bad", name: "invalid" },
        "not-an-object",
      ],
    },
    { turnKey: "turn:1", assemblyId: "asm:abc" },
  );
  assert.equal(fromResult.proposals.length, 2);
  assert.deepEqual(fromResult.proposals[0].evidenceRefs, ["runtime-turn:turn:1", "runtime-assembly:asm:abc"]);
  assert.equal(fromResult.proposals[1].name, "invalid");
  assert.equal(fromResult.errors.length, 1);
});

test("candidate audit counts statuses, kinds, recommendations, evidence coverage", () => {
  const c1 = normalizeCapabilityCandidate({ kind: "skill", name: "a", recommendation: "reuse", ...EV }, { now: 1000 });
  const c2 = normalizeCapabilityCandidate({ kind: "tool", name: "b", recommendation: "adopt", tests: ["t"], evidenceRefs: ["manual:1"] }, { now: 1000 });
  const audit = buildCapabilityCandidateAudit([{ ...c1, status: "promoted", promotedCapabilityId: "cap.skill.a" }, { ...c2, status: "proposed" }]);
  assert.equal(audit.total, 2);
  assert.equal(audit.proposed, 1);
  assert.equal(audit.promoted, 1);
  assert.equal(audit.rejected, 0);
  assert.equal(audit.byKind.skill, 1);
  assert.equal(audit.byKind.tool, 1);
  assert.equal(audit.byRecommendation.reuse, 1);
  assert.equal(audit.evidenceCoverage, 1);
  assert.equal(audit.withTests, 1);
});