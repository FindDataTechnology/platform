import test from "node:test";
import assert from "node:assert/strict";
import {
  deriveFlowDecision,
  docsContractOf,
  selectFlowTemplate,
  validateFlowCatalog,
  validateFlowTemplate,
} from "../lib/flow-template.js";

const GATES = ["gate-a", "gate-b", "gate-c"];

function node(id, overrides = {}) {
  return {
    id,
    title: `节点 ${id}`,
    capability: "cap-a",
    defaultRole: "role-a",
    mode: "pool",
    runtime: { usesLlm: true, occupiesSlot: true, worktree: "lane", resume: "session" },
    after: [],
    gates: ["gate-a"],
    docs: [`${id}.md`],
    onBlocked: { defaultRole: "role-reconciler", releaseCondition: "new-evidence" },
    ...overrides,
  };
}

function template(id = "flow-a", overrides = {}) {
  return {
    id,
    version: 1,
    name: "Flow A",
    nodes: [node("a")],
    ...overrides,
  };
}

test("validateFlowTemplate accepts a minimal valid template", () => {
  const out = validateFlowTemplate(template(), { allowedGates: GATES });
  assert.deepEqual(out, { ok: true, errors: [] });
});

test("validateFlowTemplate rejects unregistered gates, unknown/cyclic deps, missing owner", () => {
  const badGate = validateFlowTemplate(template("x", { nodes: [node("a", { gates: ["not-registered"] })] }), { allowedGates: GATES });
  assert.equal(badGate.ok, false);
  assert.ok(badGate.errors.some((e) => e.field.includes("gates") && e.error.includes("not registered")));

  const missingDep = validateFlowTemplate(template("x", { nodes: [node("a", { after: ["nope"] })] }), { allowedGates: GATES });
  assert.equal(missingDep.ok, false);
  assert.ok(missingDep.errors.some((e) => e.error.includes("unknown dependency")));

  const cycle = validateFlowTemplate(template("x", {
    nodes: [node("a", { after: ["b"] }), node("b", { after: ["a"] })],
  }), { allowedGates: GATES });
  assert.equal(cycle.ok, false);
  assert.ok(cycle.errors.some((e) => e.error.includes("cycle")));

  const noOwner = validateFlowTemplate(template("x", {
    nodes: [node("a", { onBlocked: { releaseCondition: "wait" } })],
  }), { allowedGates: GATES });
  assert.equal(noOwner.ok, false);
  assert.ok(noOwner.errors.some((e) => e.field.includes("onBlocked.defaultRole")));

  const noRelease = validateFlowTemplate(template("x", {
    nodes: [node("a", { onBlocked: { defaultRole: "role-r" } })],
  }), { allowedGates: GATES });
  assert.equal(noRelease.ok, false);
  assert.ok(noRelease.errors.some((e) => e.field.includes("onBlocked.releaseCondition")));
});

test("validateFlowCatalog requires unique ids and exactly one default", () => {
  const ok = validateFlowCatalog([template("one", { default: true }), template("two")], { allowedGates: GATES });
  assert.equal(ok.ok, true);
  const noDefault = validateFlowCatalog([template("one"), template("two")], { allowedGates: GATES });
  assert.equal(noDefault.ok, false);
  const twoDefaults = validateFlowCatalog([
    template("one", { default: true }),
    template("two", { default: true }),
  ], { allowedGates: GATES });
  assert.equal(twoDefaults.ok, false);
  const dup = validateFlowCatalog([
    template("one", { default: true }),
    template("one"),
  ], { allowedGates: GATES });
  assert.equal(dup.ok, false);
});

test("selectFlowTemplate: first declarative match wins, default falls back, explicit unknown fails closed", () => {
  const fallback = template("fallback", { default: true });
  const quick = template("quick", { match: { all: [{ key: "tier", eq: "quick" }] } });
  const combined = template("combined", { match: { all: [{ key: "reviewVerify", eq: "combined" }] } });
  const catalog = [quick, combined, fallback];
  assert.equal(selectFlowTemplate(catalog, { tier: "quick" }).template.id, "quick");
  assert.equal(selectFlowTemplate(catalog, { reviewVerify: "combined" }).template.id, "combined");
  assert.equal(selectFlowTemplate(catalog, {}).template.id, "fallback");
  assert.equal(selectFlowTemplate(catalog, {}, { explicitId: "combined" }).template.id, "combined");
  assert.equal(selectFlowTemplate(catalog, {}, { explicitId: "combined@1" }).template.id, "combined");
  const unknown = selectFlowTemplate(catalog, {}, { explicitId: "missing-flow" });
  assert.equal(unknown.template, null);
  assert.equal(unknown.reason, "explicit-unknown");
  assert.equal(unknown.fallback, false);
});

test("deriveFlowDecision: pending frontier is active and carries role/mode/docs/runtime", () => {
  const tpl = template("two", {
    nodes: [node("a"), node("b", { after: ["a"], gates: ["gate-b"], capability: "cap-b", defaultRole: "role-b", mode: "review" })],
  });
  const d = deriveFlowDecision({ template: tpl, evidence: {}, gates: {} });
  assert.equal(d.flowId, "two");
  assert.equal(d.flowVersion, 1);
  assert.equal(d.nodeId, "a");
  assert.equal(d.role, "role-a");
  assert.equal(d.mode, "pool");
  assert.equal(d.eligible, true);
  assert.equal(d.reason, "active");
  assert.equal(d.deterministic, false);
  assert.deepEqual(d.docs, ["a.md"]);
});

test("deriveFlowDecision: a done node without its exit gate is invalid_state, not done", () => {
  const tpl = template("two", {
    nodes: [node("a"), node("b", { after: ["a"], gates: ["gate-b"] })],
  });
  const d = deriveFlowDecision({
    template: tpl,
    evidence: { nodes: { a: { status: "done" } } },
    gates: { "gate-a": false },
  });
  assert.equal(d.eligible, false);
  assert.equal(d.nodeId, "a");
  assert.equal(d.blockedKind, "invalid_state");
  assert.equal(d.reason, "gate-evidence-missing");
  assert.deepEqual(d.missingGates, ["gate-a"]);
  assert.equal(d.role, "role-reconciler");
  assert.equal(d.releaseCondition, "new-evidence");
});

test("deriveFlowDecision: satisfied node advances to the next dependency-ready node", () => {
  const tpl = template("two", {
    nodes: [node("a"), node("b", { after: ["a"], gates: ["gate-b"], capability: "cap-b", defaultRole: "role-b", mode: "review" })],
  });
  const d = deriveFlowDecision({
    template: tpl,
    evidence: { nodes: { a: { status: "done" }, b: { status: "ready" } } },
    gates: { "gate-a": true },
  });
  assert.equal(d.nodeId, "b");
  assert.equal(d.role, "role-b");
  assert.equal(d.mode, "review");
  assert.equal(d.eligible, true);
  assert.equal(d.lifecycle, "ready");
});

test("deriveFlowDecision: all gates passed ends the flow", () => {
  const tpl = template("one", { nodes: [node("a")] });
  const d = deriveFlowDecision({
    template: tpl,
    evidence: { nodes: { a: { status: "done" } } },
    gates: { "gate-a": true },
  });
  assert.equal(d.terminal, true);
  assert.equal(d.nodeId, null);
  assert.equal(d.eligible, false);
  assert.equal(d.reason, "flow-done");
});

test("deriveFlowDecision: blocked codeable re-enters only when the tree changed; external waits stay parked", () => {
  const tpl = template("one", { nodes: [node("a")] });
  const codeable = deriveFlowDecision({
    template: tpl,
    evidence: { nodes: { a: { status: "blocked", blockedKind: "codeable" } } },
    gates: {},
    treeChangedSinceBlock: true,
  });
  assert.equal(codeable.eligible, true);
  assert.equal(codeable.reason, "blocked-codeable");
  assert.equal(codeable.role, "role-reconciler");

  const unchanged = deriveFlowDecision({
    template: tpl,
    evidence: { nodes: { a: { status: "blocked", blockedKind: "codeable" } } },
    gates: {},
    treeChangedSinceBlock: false,
  });
  assert.equal(unchanged.eligible, false);
  assert.equal(unchanged.reason, "tree-unchanged");

  const waiting = deriveFlowDecision({
    template: tpl,
    evidence: {
      nodes: {
        a: {
          status: "blocked",
          blockedKind: "waiting_external",
          ownerRole: "role-env",
          mode: "env-round",
          releaseCondition: "environment-evidence",
        },
      },
    },
    gates: {},
  });
  assert.equal(waiting.eligible, false);
  assert.equal(waiting.role, "role-env");
  assert.equal(waiting.mode, "env-round");
  assert.equal(waiting.reason, "environment-evidence");
});

test("deriveFlowDecision: running and failed nodes are never dispatched", () => {
  const tpl = template("one", { nodes: [node("a")] });
  const running = deriveFlowDecision({
    template: tpl,
    evidence: { nodes: { a: { status: "running" } } },
    gates: {},
  });
  assert.equal(running.eligible, false);
  assert.equal(running.reason, "already-running");

  const failed = deriveFlowDecision({
    template: tpl,
    evidence: { nodes: { a: { status: "failed" } } },
    gates: {},
  });
  assert.equal(failed.eligible, false);
  assert.equal(failed.reason, "node-failed");
});

test("docsContractOf lists each node's required documents", () => {
  const tpl = template("two", { nodes: [node("a"), node("b", { after: ["a"], docs: ["b.md", "b-evidence.md"] })] });
  assert.deepEqual(docsContractOf(tpl), { a: ["a.md"], b: ["b.md", "b-evidence.md"] });
});
test("aliases validate as unique lowercase slugs and resolve on explicit selection", () => {
  const okAlias = validateFlowTemplate(template("flow-a", { aliases: ["flow-a-short", "short"] }), { allowedGates: GATES });
  assert.equal(okAlias.ok, true, JSON.stringify(okAlias.errors));

  const selfAlias = validateFlowTemplate(template("flow-a", { aliases: ["flow-a"] }), { allowedGates: GATES });
  assert.equal(selfAlias.ok, false);
  assert.ok(selfAlias.errors.some((e) => e.field === "aliases" && e.error.includes("duplicates the template id")));

  const badAlias = validateFlowTemplate(template("flow-a", { aliases: ["Bad Alias"] }), { allowedGates: GATES });
  assert.equal(badAlias.ok, false);
  assert.ok(badAlias.errors.some((e) => e.field === "aliases" && e.error.includes("lowercase slug")));

  const collision = validateFlowCatalog([
    template("flow-a", { default: true, aliases: ["short"] }),
    template("flow-b", { aliases: ["short"] }),
  ], { allowedGates: GATES });
  assert.equal(collision.ok, false);
  assert.ok(collision.errors.some((e) => e.field.endsWith(".aliases") && e.error.includes("already belongs to")));

  const idCollision = validateFlowCatalog([
    template("flow-a", { default: true, aliases: ["flow-b"] }),
    template("flow-b"),
  ], { allowedGates: GATES });
  assert.equal(idCollision.ok, false);
  assert.ok(idCollision.errors.some((e) => e.error.includes("collides with a template id")));

  const catalog = [
    template("flow-a", { default: true, aliases: ["short", "short-v1"] }),
    template("flow-b"),
  ];
  const byAlias = selectFlowTemplate(catalog, {}, { explicitId: "short" });
  assert.equal(byAlias.template.id, "flow-a");
  assert.equal(byAlias.reason, "explicit");
  assert.equal(byAlias.matchedBy, "alias");
  const byAliasVersion = selectFlowTemplate(catalog, {}, { explicitId: "short-v1@1" });
  assert.equal(byAliasVersion.template.id, "flow-a");
  assert.equal(byAliasVersion.matchedBy, "alias");
  const wrongVersion = selectFlowTemplate(catalog, {}, { explicitId: "short@2" });
  assert.equal(wrongVersion.template, null);
  assert.equal(wrongVersion.reason, "explicit-unknown");
  const byId = selectFlowTemplate(catalog, {}, { explicitId: "flow-b" });
  assert.equal(byId.matchedBy, "id");
});
