// facet-steward-team 1.2 — steward team contract: three-layer routing +
// decision-item discipline + owner-decision guard.
//
// Pure contract tests: no DB, no server. Each refusal is exercised on a real
// negative input (missing evidence, 1/7 options, non-owner decision, no
// decision) so the gates can actually fire red, not just pass on happy data.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ACTIONS,
  ADMISSION_CODES,
  AUDIT_KIND,
  LAYERS,
  MAX_OPTIONS,
  MIN_OPTIONS,
  admitInbound,
  buildDecisionItem,
  classifyInbound,
  guardOwnerDecision,
} from "../lib/steward-team-contract.js";

const OPTIONS = [
  { value: "approve", label: "批准执行" },
  { value: "hold", label: "暂缓" },
];

function validItem(overrides = {}) {
  return {
    question: "是否把「晨报团队」加岗到内容部？",
    options: OPTIONS,
    evidence: "turn:t_20261219_001",
    ...overrides,
  };
}

describe("classifyInbound — three-layer routing (team / owner / coordination)", () => {
  it("routes peer-team inbound work to the team layer via agent-team-serving a2a", () => {
    const r = classifyInbound({ source: "peer-team", kind: "accept" });
    assert.equal(r.ok, true);
    assert.equal(r.layer, "team");
    assert.equal(r.action, "accept");
    assert.deepEqual(r.route, { contract: "agent-team-serving", entry: "team-level-a2a" });
    assert.equal(r.trace, true);
  });

  it("routes team dispatch and result flow onto the existing dispatch lane", () => {
    for (const kind of ["dispatch", "result"]) {
      const r = classifyInbound({ source: "team", kind });
      assert.equal(r.ok, true);
      assert.equal(r.layer, "team");
      assert.deepEqual(r.route, { contract: "agent-fleet-orchestration", entry: "dispatch-lane" });
    }
  });

  it("routes owner-facing actions to the owner layer; decide/escalate land in the decision queue", () => {
    for (const kind of ["clarify", "report"]) {
      const r = classifyInbound({ source: "owner", kind });
      assert.equal(r.ok, true);
      assert.equal(r.layer, "owner");
      assert.deepEqual(r.route, { contract: "owner-channel", entry: "conversation" });
    }
    for (const kind of ["decide", "escalate"]) {
      const r = classifyInbound({ source: "main-user", kind });
      assert.equal(r.ok, true);
      assert.equal(r.layer, "owner");
      assert.deepEqual(r.route, { contract: "agent-fleet-decision-lane", entry: "owner-decision-queue" });
    }
  });

  it("routes coordination events (reconcile / archive / exception) to a conclusion or the decision queue", () => {
    for (const kind of ["reconcile", "archive", "exception"]) {
      const r = classifyInbound({ source: "system", kind });
      assert.equal(r.ok, true);
      assert.equal(r.layer, "coordination");
      assert.equal(r.action, kind);
      assert.deepEqual(r.route, { contract: "coordination-queue", entry: "conclusion-or-decision-queue" });
      assert.equal(r.trace, true);
    }
  });

  it("every declared action in every layer has a route (no dead branch)", () => {
    for (const layer of LAYERS) {
      for (const kind of ACTIONS[layer]) {
        const r = classifyInbound({ kind });
        assert.equal(r.ok, true, `${layer}/${kind} should classify`);
        assert.equal(r.layer, layer);
        assert.equal(r.action, kind);
        assert.ok(r.route.contract && r.route.entry);
      }
    }
  });

  it("infers the layer from kind when source is omitted", () => {
    assert.equal(classifyInbound({ kind: "archive" }).layer, "coordination");
    assert.equal(classifyInbound({ kind: "decide" }).layer, "owner");
    assert.equal(classifyInbound({ kind: "dispatch" }).layer, "team");
  });

  it("accepts every documented source alias and keeps it inside its own layer", () => {
    const aliases = {
      team: ["team", "accept"],
      "peer-team": ["team", "dispatch"],
      "external-team": ["team", "result"],
      external: ["team", "accept"],
      owner: ["owner", "decide"],
      user: ["owner", "clarify"],
      "main-user": ["owner", "report"],
      system: ["coordination", "reconcile"],
      coordination: ["coordination", "exception"],
    };
    for (const [source, [layer, kind]] of Object.entries(aliases)) {
      const r = classifyInbound({ source, kind });
      assert.equal(r.ok, true, `${source}/${kind} should classify`);
      assert.equal(r.layer, layer, `${source} should map to ${layer}`);
      assert.equal(r.action, kind);
      assert.equal(r.trace, true);
    }
  });

  it("normalizes source/kind with trim and lowercase before routing", () => {
    const r = classifyInbound({ source: "  PEER-Team ", kind: " Dispatch " });
    assert.equal(r.ok, true);
    assert.equal(r.layer, "team");
    assert.equal(r.action, "dispatch");
    assert.deepEqual(r.route, { contract: "agent-fleet-orchestration", entry: "dispatch-lane" });
  });

  it("refuses a source/kind conflict instead of guessing a layer", () => {
    const r = classifyInbound({ source: "owner", kind: "dispatch" });
    assert.equal(r.ok, false);
    assert.equal(r.layer, null);
    assert.match(r.error, /belongs to layer/);
  });

  it("refuses unknown sources, unknown kinds, and non-object input", () => {
    const badSource = classifyInbound({ source: "martian", kind: "accept" });
    assert.equal(badSource.ok, false);
    assert.match(badSource.error, /unknown inbound source/);

    const badKind = classifyInbound({ source: "owner", kind: "dance" });
    assert.equal(badKind.ok, false);
    assert.match(badKind.error, /unknown inbound kind/);

    const missingKind = classifyInbound({ source: "owner" });
    assert.equal(missingKind.ok, false);
    assert.match(missingKind.error, /kind is required/);

    assert.equal(classifyInbound(null).ok, false);
    assert.equal(classifyInbound("owner:decide").ok, false);
  });
});

describe("buildDecisionItem — 2–6 structured options + required evidence", () => {
  it("accepts a minimal well-formed item and normalizes its shape", () => {
    const r = buildDecisionItem(validItem());
    assert.equal(r.ok, true);
    assert.equal(r.item.question, "是否把「晨报团队」加岗到内容部？");
    assert.deepEqual(r.item.options, OPTIONS);
    assert.deepEqual(r.item.evidence, [{ kind: null, ref: "turn:t_20261219_001" }]);
    assert.equal(r.item.severity, "normal");
    assert.equal(r.item.recommendation, null);
  });

  it("accepts the boundary counts 2 and 6 options, structured evidence, and a valid recommendation", () => {
    for (const count of [MIN_OPTIONS, MAX_OPTIONS]) {
      const options = Array.from({ length: count }, (_, i) => ({ value: `v${i}`, label: `选项${i}` }));
      const r = buildDecisionItem(
        validItem({
          options,
          evidence: [{ kind: "turn", ref: "turn_42" }, "week:2026-W51"],
          severity: "high",
          recommendation: "v0",
          id: "d_1",
        }),
      );
      assert.equal(r.ok, true, `${count} options should be accepted`);
      assert.equal(r.item.options.length, count);
      assert.deepEqual(r.item.evidence, [
        { kind: "turn", ref: "turn_42" },
        { kind: null, ref: "week:2026-W51" },
      ]);
      assert.equal(r.item.severity, "high");
      assert.equal(r.item.recommendation, "v0");
      assert.equal(r.item.id, "d_1");
    }
  });

  it("refuses option counts outside 2–6", () => {
    const zero = buildDecisionItem(validItem({ options: [] }));
    assert.equal(zero.ok, false);
    assert.match(zero.error, /2 to 6/);

    const one = buildDecisionItem(validItem({ options: [{ value: "a", label: "唯一" }] }));
    assert.equal(one.ok, false);
    assert.match(one.error, /2 to 6/);

    const seven = buildDecisionItem(
      validItem({
        options: Array.from({ length: MAX_OPTIONS + 1 }, (_, i) => ({ value: `v${i}`, label: `选项${i}` })),
      }),
    );
    assert.equal(seven.ok, false);
    assert.match(seven.error, /2 to 6/);
  });

  it("refuses malformed or duplicate options", () => {
    const noLabel = buildDecisionItem(validItem({ options: [{ value: "a", label: "A" }, { value: "b", label: " " }] }));
    assert.equal(noLabel.ok, false);
    assert.match(noLabel.error, /non-empty value and label/);

    const dup = buildDecisionItem(validItem({ options: [{ value: "a", label: "A" }, { value: "a", label: "A2" }] }));
    assert.equal(dup.ok, false);
    assert.match(dup.error, /duplicate option value/);

    const notArray = buildDecisionItem(validItem({ options: "approve/hold" }));
    assert.equal(notArray.ok, false);
  });

  it("refuses a missing, empty, or blank evidence field (缺一拒绝)", () => {
    const missing = buildDecisionItem(validItem({ evidence: undefined }));
    assert.equal(missing.ok, false);
    assert.match(missing.error, /evidence is required/);

    const emptyArr = buildDecisionItem(validItem({ evidence: [] }));
    assert.equal(emptyArr.ok, false);
    assert.match(emptyArr.error, /evidence is required/);

    const blank = buildDecisionItem(validItem({ evidence: "   " }));
    assert.equal(blank.ok, false);
    assert.match(blank.error, /evidence entries must be non-empty/);

    const blankEntry = buildDecisionItem(validItem({ evidence: ["turn:1", "  "] }));
    assert.equal(blankEntry.ok, false);

    const refLess = buildDecisionItem(validItem({ evidence: { kind: "turn" } }));
    assert.equal(refLess.ok, false);
    assert.match(refLess.error, /non-empty ref/);
  });

  it("refuses missing/blank/overlong questions, bad severity, and unknown recommendation", () => {
    assert.equal(buildDecisionItem(validItem({ question: "" })).ok, false);
    assert.equal(buildDecisionItem(validItem({ question: "x".repeat(501) })).ok, false);
    assert.equal(buildDecisionItem(validItem({ severity: "urgent" })).ok, false);
    const badRec = buildDecisionItem(validItem({ recommendation: "maybe" }));
    assert.equal(badRec.ok, false);
    assert.match(badRec.error, /recommendation/);
    assert.equal(buildDecisionItem(null).ok, false);
  });
});

describe("guardOwnerDecision — 未拍板不代拍、不落地", () => {
  const item = buildDecisionItem(validItem()).item;

  it("negative: no owner decision → zero actions and not allowed", () => {
    const pending = guardOwnerDecision(item, undefined);
    assert.equal(pending.ok, true);
    assert.equal(pending.decided, false);
    assert.equal(pending.allowed, false);
    assert.deepEqual(pending.actions, []);
    assert.equal(pending.reason, "awaiting-owner-decision");

    const alsoPending = guardOwnerDecision(item, null);
    assert.equal(alsoPending.allowed, false);
    assert.deepEqual(alsoPending.actions, []);
  });

  it("negative: a steward/agent-made decision is refused as 代拍 with zero actions", () => {
    const forged = guardOwnerDecision(item, { by: "steward", kind: "approve", choice: "approve" });
    assert.equal(forged.ok, false);
    assert.equal(forged.allowed, false);
    assert.deepEqual(forged.actions, []);
    assert.match(forged.error, /by must be "owner"|must not decide/);

    const anonymous = guardOwnerDecision(item, { kind: "approve", choice: "approve" });
    assert.equal(anonymous.ok, false);
    assert.equal(anonymous.allowed, false);
    assert.deepEqual(anonymous.actions, []);
  });

  it("owner approval lands exactly the chosen option", () => {
    const approved = guardOwnerDecision(item, { by: "owner", kind: "approve", choice: "approve", note: "可以" });
    assert.equal(approved.ok, true);
    assert.equal(approved.decided, true);
    assert.equal(approved.allowed, true);
    assert.equal(approved.outcome, "approved");
    assert.equal(approved.choice, "approve");
    assert.equal(approved.actions.length, 1);
    assert.equal(approved.actions[0].type, "apply-owner-decision");
    assert.equal(approved.actions[0].choice, "approve");
    assert.equal(approved.actions[0].label, "批准执行");
  });

  it("owner rejection resolves the item but allows no landing", () => {
    const rejected = guardOwnerDecision(item, { by: "owner", kind: "reject", note: "先别动" });
    assert.equal(rejected.ok, true);
    assert.equal(rejected.decided, true);
    assert.equal(rejected.allowed, false);
    assert.equal(rejected.outcome, "rejected");
    assert.deepEqual(rejected.actions, []);
  });

  it("refuses owner approval without a choice, and never mutates the decision item", () => {
    const snapshot = JSON.stringify(item);
    const noChoice = guardOwnerDecision(item, { by: "owner", kind: "approve" });
    assert.equal(noChoice.ok, false);
    assert.equal(noChoice.allowed, false);
    assert.deepEqual(noChoice.actions, []);
    assert.match(noChoice.error, /choice must be one of/);
    assert.equal(JSON.stringify(item), snapshot);
  });

  it("refuses a choice that is not one of the item's options", () => {
    const bad = guardOwnerDecision(item, { by: "owner", kind: "approve", choice: "delete-everything" });
    assert.equal(bad.ok, false);
    assert.equal(bad.allowed, false);
    assert.deepEqual(bad.actions, []);
    assert.match(bad.error, /choice must be one of/);
  });

  it("refuses an unknown decision kind", () => {
    const bad = guardOwnerDecision(item, { by: "owner", kind: "shrug" });
    assert.equal(bad.ok, false);
    assert.equal(bad.allowed, false);
    assert.deepEqual(bad.actions, []);
    assert.match(bad.error, /approve.*reject/);
  });

  it("refuses to guard a malformed item (missing evidence or out-of-range options) even with an owner approval", () => {
    const noEvidence = guardOwnerDecision(validItem({ evidence: undefined }), {
      by: "owner",
      kind: "approve",
      choice: "approve",
    });
    assert.equal(noEvidence.ok, false);
    assert.equal(noEvidence.allowed, false);
    assert.deepEqual(noEvidence.actions, []);
    assert.match(noEvidence.error, /invalid decision item/);

    const sevenOptions = guardOwnerDecision(
      validItem({
        options: Array.from({ length: 7 }, (_, i) => ({ value: `v${i}`, label: `选项${i}` })),
      }),
      { by: "owner", kind: "approve", choice: "v0" },
    );
    assert.equal(sevenOptions.ok, false);
    assert.deepEqual(sevenOptions.actions, []);
  });

  it("returns a fresh actions array per call (no shared mutable state)", () => {
    const d = { by: "owner", kind: "approve", choice: "approve" };
    const a = guardOwnerDecision(item, d);
    const b = guardOwnerDecision(item, d);
    assert.notStrictEqual(a.actions, b.actions);
    assert.deepEqual(a.actions, b.actions);
  });
});

describe("admitInbound — 身份 / 授权 / 配额在入口判定，越权被拒并留痕", () => {
  const NOW = 1767000000000; // fixed clock: approvals must be judged, not assumed
  const now = () => NOW;
  const INBOUND = { source: "peer-team", kind: "accept" };
  const ENTRY = {
    state: "active",
    owner: "owner@example.com",
    visibility: "listed",
    callers: ["team:morning-brief"],
  };

  function admit(overrides = {}) {
    return admitInbound({
      inbound: INBOUND,
      caller: { subject: "team:morning-brief" },
      entry: ENTRY,
      now,
      ...overrides,
    });
  }

  it("admits a listed caller and keeps the classified route plus an audit record", () => {
    const r = admit();
    assert.equal(r.ok, true);
    assert.equal(r.admitted, true);
    assert.equal(r.code, null);
    assert.deepEqual(r.route, { contract: "agent-team-serving", entry: "team-level-a2a" });
    assert.equal(r.audit.kind, AUDIT_KIND);
    assert.equal(r.audit.decision, "admitted");
    assert.equal(r.audit.layer, "team");
    assert.equal(r.audit.action, "accept");
    assert.equal(r.audit.caller, "team:morning-brief");
    assert.equal(r.audit.trace, true);
    assert.equal(r.audit.at, new Date(NOW).toISOString());
  });

  it("negative: an unclassifiable envelope is refused as invalid_envelope — not guessed in", () => {
    const r = admit({ inbound: { source: "owner", kind: "dispatch" } });
    assert.equal(r.ok, false);
    assert.equal(r.admitted, false);
    assert.equal(r.code, "invalid_envelope");
    assert.match(r.audit.detail.error, /belongs to layer/);
    assert.equal(r.audit.layer, null);
    assert.equal(r.audit.action, null);
    assert.equal(r.audit.decision, "refused");
  });

  it("negative: an unresolved caller is unauthorized, not a guest pass", () => {
    for (const caller of [undefined, null, {}, { subject: "   " }]) {
      const r = admit({ caller });
      assert.equal(r.ok, false, `caller ${JSON.stringify(caller)} must be refused`);
      assert.equal(r.code, "unauthorized");
      assert.equal(r.audit.caller, null);
      assert.equal(r.audit.decision, "refused");
      assert.equal(r.audit.trace, true);
    }
  });

  it("negative: a caller off an open team's allow-list is not_listed, and an empty list admits nobody", () => {
    const open = admit({
      caller: { subject: "team:stranger" },
      entry: { ...ENTRY, visibility: "open", callers: [] },
    });
    assert.equal(open.ok, false);
    assert.equal(open.code, "not_listed");

    // Absent allow-list must not read as "everyone" (same rule as the team-serving door).
    const absent = admit({ caller: { subject: "team:stranger" }, entry: { ...ENTRY, callers: undefined } });
    assert.equal(absent.ok, false);
    assert.equal(absent.code, "needs_approval");
  });

  it("negative: a listed team without approval is needs_approval; an unexpired approval admits", () => {
    const stranger = { subject: "team:newcomer" };
    const refused = admit({ caller: stranger });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "needs_approval");

    const approved = admit({
      caller: stranger,
      entry: { ...ENTRY, approvals: [{ subject: "team:newcomer", expiresAt: NOW + 60_000 }] },
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.admitted, true);
  });

  it("negative: an expired approval does not admit", () => {
    const r = admit({
      caller: { subject: "team:newcomer" },
      entry: { ...ENTRY, approvals: [{ subject: "team:newcomer", expiresAt: NOW - 1 }] },
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "needs_approval");
    assert.equal(r.audit.decision, "refused");
  });

  it("the owner is never gated by its own allow-list", () => {
    const r = admit({ caller: { subject: "owner@example.com" }, entry: { ...ENTRY, callers: [] } });
    assert.equal(r.ok, true);
    assert.equal(r.admitted, true);
  });

  it("negative: paused and archived teams have no door (two facts, two codes)", () => {
    const paused = admit({ entry: { ...ENTRY, state: "paused" } });
    assert.equal(paused.ok, false);
    assert.equal(paused.code, "team_paused");

    const archived = admit({ entry: { ...ENTRY, state: "archived" } });
    assert.equal(archived.ok, false);
    assert.equal(archived.code, "not_found");
  });

  it("judges depth before quota (a too-deep chain may not spend the budget)", () => {
    const r = admit({
      depth: 3,
      entry: { ...ENTRY, maxDepth: 3, quota: { callsPerDay: 1 }, usage: { calls: 99 } },
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "depth_exceeded");
    assert.deepEqual(r.audit.detail, { max: 3 });
  });

  it("negative: quota_exceeded names only the exhausted field", () => {
    for (const field of ["calls", "tokens", "usd"]) {
      const r = admit({ entry: { ...ENTRY, quota: { [`${field}PerDay`]: 5 }, usage: { [field]: 5 } } });
      assert.equal(r.ok, false, `${field} quota should refuse at the limit`);
      assert.equal(r.code, "quota_exceeded");
      assert.deepEqual(r.audit.detail, { field });
    }
    // Under the limit is admitted — the gate is not stuck closed.
    const under = admit({ entry: { ...ENTRY, quota: { callsPerDay: 5 }, usage: { calls: 4 } } });
    assert.equal(under.ok, true);
  });

  it("every refusal speaks the closed code set and leaks no team internals", () => {
    const refusals = [
      admit({ inbound: {} }),
      admit({ caller: null }),
      admit({ caller: { subject: "team:stranger" }, entry: { ...ENTRY, visibility: "open", callers: [] } }),
      admit({ caller: { subject: "team:newcomer" } }),
      admit({ depth: 9, entry: { ...ENTRY, maxDepth: 1 } }),
      admit({ entry: { ...ENTRY, quota: { usdPerDay: 1 }, usage: { usd: 2 } } }),
      admit({ entry: { ...ENTRY, state: "paused" } }),
      admit({ entry: { ...ENTRY, state: "archived" } }),
    ];
    for (const r of refusals) {
      assert.equal(r.ok, false);
      assert.ok(ADMISSION_CODES.includes(r.code), `${r.code} must be in ADMISSION_CODES`);
      assert.equal(r.audit.code, r.code);
      assert.equal(r.audit.decision, "refused");
      const leaky = ["prompt", "members", "member", "keys", "key", "structure", "internals"];
      for (const bad of leaky) assert.equal(r.audit.detail?.[bad], undefined);
      assert.ok(r.audit.detail === null || typeof r.audit.detail === "object");
    }
  });
});