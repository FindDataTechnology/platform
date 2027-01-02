// Action Governance pure/unit tests: RBAC layering, mode presets, approvals,
// config loading, attention integration (no DB needed here).

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ActionGovernanceError,
  BUILTIN_GOVERNANCE_MODES,
  GOVERNANCE_APPROVE_PERMISSION,
  GOVERNANCE_DECISION_SCHEMA,
  approvalSatisfiesRule,
  canonicalJson,
  computeActionDigest,
  evaluateActionGovernance,
  matchGovernancePattern,
  normalizeGovernanceMode,
  validateGovernanceMode,
} from "./action-governance.js";
import {
  findActionDescriptor,
  loadGovernanceConfig,
  resolveGovernanceModes,
} from "./action-governance-config.js";
import {
  attentionItemToApproval,
  buildActionApprovalItem,
  consumeActionApproval,
} from "./action-governance-approval.js";
import {
  normalizeAttentionItem,
  resolveAttentionPermission,
} from "./collab-attention.js";

const NOW = 1_800_000_000_000;
const MODES = Object.fromEntries(BUILTIN_GOVERNANCE_MODES.map((m) => [m.id, m]));

function req(overrides = {}) {
  return {
    action: "release.apply",
    ability: "release",
    resource: "service:facet@production",
    effect: "reversible",
    params: { service: "facet", sha: "abc123" },
    rbac: true,
    modes: [MODES["production-release-approval"]],
    now: NOW,
    ...overrides,
  };
}

test("RBAC deny always wins; missing RBAC is fail-closed; unbound mode keeps behavior", () => {
  const denied = evaluateActionGovernance(req({ rbac: false }));
  assert.equal(denied.decision, "deny");
  assert.equal(denied.reason, "rbac_deny");

  const rbacDenyWins = evaluateActionGovernance(req({
    rbac: { decision: false, verdict: "deny", reason: "policy-deny" },
    modes: [MODES.autonomous],
  }));
  assert.equal(rbacDenyWins.decision, "deny");
  assert.equal(rbacDenyWins.reason, "policy-deny");

  const noRbac = evaluateActionGovernance(req({ rbac: undefined }));
  assert.equal(noRbac.decision, "deny");
  assert.equal(noRbac.reason, "rbac_not_supplied");

  const unbound = evaluateActionGovernance(req({ modes: [] }));
  assert.equal(unbound.decision, "allow");
  assert.equal(unbound.reason, "no_mode_allow");
  assert.equal(unbound.schema, GOVERNANCE_DECISION_SCHEMA);
});

test("production-release-approval: read/unrelated allowed, production release needs approval, irreversible denied", () => {
  const read = evaluateActionGovernance(req({ action: "service.read", effect: "read" }));
  assert.equal(read.decision, "allow");

  const staging = evaluateActionGovernance(req({ resource: "service:facet@staging" }));
  assert.equal(staging.decision, "allow");
  assert.equal(staging.reason, "mode_default_allow");

  const prod = evaluateActionGovernance(req());
  assert.equal(prod.decision, "require_approval");
  assert.equal(prod.reason, "approval_required");
  assert.equal(prod.requirements.approvals.length, 1);
  assert.equal(prod.requirements.approvals[0].permission, GOVERNANCE_APPROVE_PERMISSION);
  assert.equal(prod.requirements.approvals[0].humanOnly, true);
  assert.equal(prod.requirements.approvals[0].expiresInMs, 1_800_000);
  assert.equal(prod.paramsDigest, computeActionDigest({
    action: "release.apply",
    ability: "release",
    resource: "service:facet@production",
    params: { service: "facet", sha: "abc123" },
  }));

  const irreversible = evaluateActionGovernance(req({ effect: "irreversible" }));
  assert.equal(irreversible.decision, "deny");
  assert.equal(irreversible.reason, "mode_deny");
  assert.ok(irreversible.matchedRules.some((r) => r.ruleId === "deny-irreversible"));
});

test("approval binding checks human, action/resource/ability/digest, expiry and consumption", () => {
  const request = req();
  const decision = evaluateActionGovernance(request);
  const baseApproval = {
    id: "approval-1",
    status: "approved",
    action: "release.apply",
    ability: "release",
    resource: "service:facet@production",
    paramsDigest: decision.paramsDigest,
    permission: GOVERNANCE_APPROVE_PERMISSION,
    approver: "alice@example.com",
    approverKind: "user",
    approvedAt: NOW - 1000,
    expiresAt: NOW + 60_000,
    consumedAt: null,
  };
  const allowed = evaluateActionGovernance({ ...request, approvals: [baseApproval] });
  assert.equal(allowed.decision, "allow");
  assert.equal(allowed.reason, "approval_satisfied");
  assert.equal(allowed.approvals[0].approvalId, "approval-1");

  const agentApprover = evaluateActionGovernance({ ...request, approvals: [{ ...baseApproval, approver: "agent:bot", approverKind: "agent" }] });
  assert.equal(agentApprover.decision, "require_approval");
  assert.equal(agentApprover.approvalIssues[0].reason, "human_approver_required");

  const expired = evaluateActionGovernance({ ...request, approvals: [{ ...baseApproval, expiresAt: NOW - 1 }] });
  assert.equal(expired.decision, "require_approval");
  assert.equal(expired.approvalIssues[0].reason, "approval_expired");

  const consumed = evaluateActionGovernance({ ...request, approvals: [{ ...baseApproval, consumedAt: NOW - 1 }] });
  assert.equal(consumed.decision, "require_approval");
  assert.equal(consumed.approvalIssues[0].reason, "approval_consumed");

  const wrongDigest = evaluateActionGovernance({ ...request, approvals: [{ ...baseApproval, paramsDigest: "sha256:other" }] });
  assert.equal(wrongDigest.decision, "require_approval");
  assert.equal(wrongDigest.approvalIssues[0].reason, "params_digest_mismatch");

  const wrongResource = evaluateActionGovernance({ ...request, approvals: [{ ...baseApproval, resource: "service:other@production" }] });
  assert.equal(wrongResource.decision, "require_approval");
  assert.equal(wrongResource.approvalIssues[0].reason, "resource_mismatch");

  const wrongPermission = evaluateActionGovernance({ ...request, approvals: [{ ...baseApproval, permission: "credential.write" }] });
  assert.equal(wrongPermission.decision, "require_approval");
  assert.equal(wrongPermission.approvalIssues[0].reason, "permission_mismatch");

  const direct = approvalSatisfiesRule({ approval: baseApproval, request: { ...decision, ...request, paramsDigest: decision.paramsDigest }, rule: { approval: { permission: GOVERNANCE_APPROVE_PERMISSION, humanOnly: true, expiresInMs: 1_800_000 } }, now: NOW });
  assert.equal(direct.ok, true);
});

test("guarded requires preflight checks before allowing; manual-only blocks mutations", () => {
  const guarded = [MODES.guarded];
  const missing = evaluateActionGovernance(req({ action: "site.deploy", modes: guarded }));
  assert.equal(missing.decision, "require_checks");
  assert.deepEqual(missing.missingChecks, ["preflight"]);
  assert.deepEqual(missing.requirements.checks, ["preflight"]);

  const passed = evaluateActionGovernance(req({ action: "site.deploy", modes: guarded, checks: { preflight: true } }));
  assert.equal(passed.decision, "allow");
  assert.equal(passed.reason, "mode_allow");

  const objectCheck = evaluateActionGovernance(req({ action: "site.deploy", modes: guarded, checks: { preflight: { ok: true } } }));
  assert.equal(objectCheck.decision, "allow");

  const blocked = evaluateActionGovernance(req({ action: "site.deploy", effect: "reversible", modes: [MODES["manual-only"]] }));
  assert.equal(blocked.decision, "deny");
  assert.equal(blocked.reason, "mode_deny");

  const read = evaluateActionGovernance(req({ action: "site.read", effect: "read", modes: [MODES["manual-only"]] }));
  assert.equal(read.decision, "allow");
});

test("mode defaultEffect deny is fail-closed when no rule matches", () => {
  const strict = normalizeGovernanceMode({
    schema: "governance-mode/1",
    id: "strict-default",
    version: "1",
    defaultEffect: "deny",
    rules: [{ id: "allow-read", match: { effects: ["read"] }, decision: "allow" }],
  });
  const denied = evaluateActionGovernance(req({ action: "site.write", modes: [strict] }));
  assert.equal(denied.decision, "deny");
  assert.equal(denied.reason, "mode_default_deny");
  const allowed = evaluateActionGovernance(req({ action: "site.read", effect: "read", modes: [strict] }));
  assert.equal(allowed.decision, "allow");
});

test("mode validation rejects unsafe/unknown shapes", () => {
  assert.equal(validateGovernanceMode({ schema: "governance-mode/1", id: "x", rules: [] }).ok, true);
  assert.equal(validateGovernanceMode({ schema: "governance-mode/1", id: "X", rules: [] }).ok, false);
  assert.equal(validateGovernanceMode({ schema: "governance-mode/1", id: "x", rules: [], extra: 1 }).ok, false);
  assert.equal(validateGovernanceMode({
    schema: "governance-mode/1",
    id: "x",
    rules: [{ id: "r", decision: "require_approval", approval: { humanOnly: false } }],
  }).ok, false);
  assert.equal(validateGovernanceMode({
    schema: "governance-mode/1",
    id: "x",
    rules: [{ id: "r", decision: "require_checks", checks: [] }],
  }).ok, false);
  assert.throws(() => normalizeGovernanceMode({ schema: "governance-mode/1", id: "x" }), ActionGovernanceError);
});

test("pattern matching, canonical digest stability, and mode order independence", () => {
  assert.equal(matchGovernancePattern("service:*@production", "service:facet@production"), true);
  assert.equal(matchGovernancePattern("*@production", "service:facet@production"), true);
  assert.equal(matchGovernancePattern("service:facet@production", "service:facet@staging"), false);
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [1, 2] } }), "{\"a\":{\"c\":[1,2],\"d\":2},\"b\":1}");
  const d1 = computeActionDigest({ action: "x", ability: "a", resource: "r", params: { b: 1, a: 2 } });
  const d2 = computeActionDigest({ action: "x", ability: "a", resource: "r", params: { a: 2, b: 1 } });
  assert.equal(d1, d2);
  const a = evaluateActionGovernance(req({ modes: [MODES.autonomous, MODES["production-release-approval"]] }));
  const b = evaluateActionGovernance(req({ modes: [MODES["production-release-approval"], MODES.autonomous] }));
  assert.equal(a.decision, "require_approval");
  assert.equal(b.decision, "require_approval");
});

test("custom config: modes, action descriptors, bindings resolve by context and fail on unknown mode", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "action-governance-"));
  try {
    fs.mkdirSync(path.join(dir, "modes"), { recursive: true });
    fs.mkdirSync(path.join(dir, "actions"), { recursive: true });
    fs.writeFileSync(path.join(dir, "modes", "deploy.yaml"), [
      "schema: governance-mode/1",
      "id: staging-free",
      "version: 2",
      "title: Staging 自由发布",
      "defaultEffect: allow",
      "rules:",
      "  - id: deny-irreversible",
      "    match:",
      "      effects: [irreversible]",
      "    decision: deny",
      "",
    ].join("\n"));
    fs.writeFileSync(path.join(dir, "actions", "release.yaml"), [
      "schema: action-descriptor/1",
      "action: release.apply",
      "ability: release",
      "effect: reversible",
      "title: 应用发布",
      "",
    ].join("\n"));
    fs.writeFileSync(path.join(dir, "bindings.yaml"), [
      "schema: governance-bindings/1",
      "bindings:",
      "  - id: prod-release",
      "    mode: production-release-approval",
      "    matches:",
      "      workspace: prod-*",
      "      action: release.*",
      "      ability: release",
      "  - id: prod-release-other",
      "    mode: production-release-approval",
      "    matches:",
      "      workspace: other-*",
      "      action: release.*",
      "",
    ].join("\n"));
    const config = loadGovernanceConfig({ dir, env: {} });
    assert.equal(config.ok, true, JSON.stringify(config.errors));
    assert.equal(config.modes.length, 5);
    const desc = findActionDescriptor(config, "release.apply");
    assert.equal(desc.ability, "release");
    assert.equal(desc.effect, "reversible");

    const bound = resolveGovernanceModes({
      config,
      context: { workspace: "prod-cn", action: "release.apply", ability: "release", effect: "reversible" },
    });
    assert.deepEqual(bound.modes.map((m) => m.id), ["production-release-approval"]);
    assert.deepEqual(bound.bindingIds, ["prod-release"]);
    const unbound = resolveGovernanceModes({
      config,
      context: { workspace: "dev", action: "release.apply", ability: "release" },
    });
    assert.deepEqual(unbound.modes, []);
    const custom = resolveGovernanceModes({ config, modeIds: ["staging-free"] });
    assert.equal(custom.modes[0].version, "2");

    fs.writeFileSync(path.join(dir, "bindings.yaml"), [
      "schema: governance-bindings/1",
      "bindings:",
      "  - id: broken",
      "    mode: missing-mode",
      "    matches:",
      "      workspace: dev",
      "",
    ].join("\n"));
    const broken = loadGovernanceConfig({ dir, env: {} });
    assert.equal(broken.ok, true);
    assert.throws(() => resolveGovernanceModes({ config: broken, context: { workspace: "dev" } }), (err) => err.code === "GOVERNANCE_MODE_UNKNOWN");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("config errors are reported and block binding resolution (fail-closed)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "action-governance-bad-"));
  try {
    fs.mkdirSync(path.join(dir, "modes"), { recursive: true });
    fs.writeFileSync(path.join(dir, "modes", "bad.yaml"), "schema: governance-mode/1\nid: BadId\nrules: []\n");
    const config = loadGovernanceConfig({ dir, env: {} });
    assert.equal(config.ok, false);
    assert.ok(config.errors.length > 0);
    assert.throws(() => resolveGovernanceModes({ config, context: {} }), (err) => err.code === "GOVERNANCE_CONFIG_INVALID");
    assert.throws(() => resolveGovernanceModes({ config, modeIds: ["autonomous"] }), (err) => err.code === "GOVERNANCE_CONFIG_INVALID");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("approval bridge builds action_approval item, converts approved item, consumes once", async () => {
  const request = req();
  const decision = evaluateActionGovernance(request);
  const item = buildActionApprovalItem({
    decision,
    request,
    requester: "agent:release-bot",
    owner: "owner@local",
    now: NOW,
  });
  assert.equal(item.kind, "action_approval");
  assert.equal(item.metadata.action, "release.apply");
  assert.equal(item.metadata.resource, "service:facet@production");
  assert.equal(item.metadata.paramsDigest, decision.paramsDigest);
  assert.equal(item.metadata.expiresAt, NOW + 1_800_000);
  assert.equal(item.deadlineAt, NOW + 1_800_000);

  const pending = attentionItemToApproval(item);
  assert.equal(pending.status, "pending");
  assert.equal(pending.approverKind, null);

  const approvedItem = {
    ...item,
    status: "approved",
    decisionActor: "user:alice",
    decisionAt: NOW + 1000,
    metadata: { ...item.metadata },
  };
  const approval = attentionItemToApproval(approvedItem);
  assert.equal(approval.approverKind, "user");
  const allowed = evaluateActionGovernance({ ...request, now: NOW + 2000, approvals: [approval] });
  assert.equal(allowed.decision, "allow");
  assert.equal(allowed.reason, "approval_satisfied");

  const agentApproved = { ...approvedItem, decisionActor: "agent:bot" };
  const denied = evaluateActionGovernance({ ...request, now: NOW + 2000, approvals: [attentionItemToApproval(agentApproved)] });
  assert.equal(denied.decision, "require_approval");
  assert.equal(denied.approvalIssues[0].reason, "human_approver_required");

  const fakeStore = {
    data: new Map([[approvedItem.itemId, { ...approvedItem, metadata: { ...approvedItem.metadata } }]]),
    async getItem(id) { return this.data.get(id) ?? null; },
    async patchItemMetadata({ itemId, patch }) {
      const current = this.data.get(itemId);
      const next = { ...current, metadata: { ...current.metadata, ...patch } };
      this.data.set(itemId, next);
      return next;
    },
  };
  const consumed = await consumeActionApproval({ store: fakeStore, itemId: approvedItem.itemId, receipt: "deploy-1", actor: "agent:release-bot", now: NOW + 3000 });
  assert.equal(consumed.item.metadata.consumedAt, NOW + 3000);
  assert.equal(consumed.item.metadata.consumptionReceipt, "deploy-1");
  await assert.rejects(() => consumeActionApproval({ store: fakeStore, itemId: approvedItem.itemId, receipt: "deploy-2", now: NOW + 4000 }), (err) => err.code === "GOVERNANCE_APPROVAL_CONSUMED");
  const afterConsume = evaluateActionGovernance({ ...request, now: NOW + 4000, approvals: [attentionItemToApproval(consumed.item)] });
  assert.equal(afterConsume.decision, "require_approval");
  assert.equal(afterConsume.approvalIssues[0].reason, "approval_consumed");
});

test("attention permission for action_approval is human-only and not owner-shortcut", () => {
  const item = normalizeAttentionItem({
    itemId: "action_approval:test",
    kind: "action_approval",
    title: "动作审批",
    owner: "agent:release-bot",
    createdAt: NOW,
    metadata: { action: "release.apply", resource: "service:facet@production", paramsDigest: "sha256:abc" },
  }, { now: NOW });
  assert.equal(item.kind, "action_approval");
  assert.equal(item.deadlineAt, NOW + 30 * 60_000);

  const requesterOwner = resolveAttentionPermission({ item, actor: { id: "agent:release-bot" }, collaborationOwners: ["owner@local"] });
  assert.equal(requesterOwner.actionable, false);
  assert.equal(requesterOwner.reason, "human_approver_required");

  const agentOnAllowlist = resolveAttentionPermission({ item, actor: { id: "agent:bot" }, collaborationOwners: ["agent:bot"] });
  assert.equal(agentOnAllowlist.actionable, false);
  assert.equal(agentOnAllowlist.reason, "human_approver_required");

  const humanOwner = resolveAttentionPermission({ item, actor: { id: "owner@local" }, collaborationOwners: ["owner@local"] });
  assert.equal(humanOwner.actionable, true);
  assert.equal(humanOwner.canAssign, false);
  assert.equal(humanOwner.resource, "service:facet@production");

  const stranger = resolveAttentionPermission({ item, actor: { id: "bob@example.com" }, collaborationOwners: ["owner@local"] });
  assert.equal(stranger.actionable, false);
  assert.equal(stranger.reason, "approver_not_allowlisted");

  const policies = [{
    id: "p-release-approver",
    principal: { kind: "user", id: "alice@example.com" },
    resource: "service:facet@production",
    actions: ["governance.approve"],
    effect: "allow",
    mode: "enforce",
  }];
  const policyAllowed = resolveAttentionPermission({ item, actor: { id: "alice@example.com" }, policies, collaborationOwners: ["owner@local"] });
  assert.equal(policyAllowed.actionable, true);
  assert.equal(policyAllowed.resource, "service:facet@production");

  const policyDenied = resolveAttentionPermission({ item, actor: { id: "alice@example.com" }, policies: [], collaborationOwners: ["owner@local"] });
  assert.equal(policyDenied.actionable, false);
});
