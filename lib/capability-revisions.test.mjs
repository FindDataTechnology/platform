// Unit tests: lib/capability-revisions.js — revision lifecycle ledger
// (approve → apply / reject), target-specific application and opt-in
// auto-apply allowlist.
//
// Run: node --test lib/capability-revisions.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AUTO_APPLY_ACTIONS,
  CAPABILITY_REVISIONS_SCHEMA,
  applyCapabilityRevision,
  approveCapabilityRevision,
  autoApplyRevisions,
  listRevisions,
  mergeProposalWithRevision,
  readRevisionLedger,
  rejectCapabilityRevision,
  resolveRevisionsFile,
  summarizeRevisionLedger,
  writeRevisionLedger,
} from "./capability-revisions.js";

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePack(root, id, manifest) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify({ id, name: id, ...manifest }, null, 2)}\n`);
  return path.join(dir, "manifest.json");
}

function baseManifest() {
  return {
    skills: [
      { name: "alpha", description: "甲技能" },
      { name: "beta", description: "乙技能" },
    ],
    capabilities: [
      { id: "alpha", kind: "skill", ref: "alpha", summary: "甲：目标对齐", triggers: ["新需求"], cost: 100 },
      { id: "beta", kind: "skill", ref: "beta", summary: "乙：收尾", triggers: ["收尾"], cost: 200 },
    ],
  };
}

function fixture({ profiles = 1 } = {}) {
  const root = tempDir("facet-revisions-");
  const packsDir = path.join(root, "packs");
  const profilesDir = path.join(root, "profiles");
  fs.mkdirSync(profilesDir, { recursive: true });
  const manifestPath = writePack(packsDir, "demo-pack", baseManifest());
  if (profiles === 1) {
    fs.writeFileSync(
      path.join(profilesDir, "team.yaml"),
      [
        "# 团队档案（注释应保留）",
        "schema: capability-profile/1",
        "id: demo-team",
        "name: Demo Team",
        "roles:",
        "  - id: lead",
        "    goals:",
        "      - 对齐目标",
        "    required:",
        "      - demo-pack:alpha",
        "    permissions:",
        "      - existing.perm",
        "    budget:",
        "      maxTokens: 8000",
        "  - id: verifier",
        "    goals:",
        "      - 验收",
        "    required:",
        "      - demo-pack:beta",
        "    permissions: []",
        "    budget:",
        "      maxTokens: 8000",
        "",
      ].join("\n"),
    );
  } else {
    // two profile roles both referencing demo-pack:alpha → ambiguous target
    fs.writeFileSync(
      path.join(profilesDir, "multi.yaml"),
      [
        "schema: capability-profile/1",
        "id: multi-team",
        "name: Multi Team",
        "roles:",
        "  - id: first",
        "    required:",
        "      - demo-pack:alpha",
        "    permissions: []",
        "  - id: second",
        "    required:",
        "      - demo-pack:alpha",
        "    permissions: []",
        "",
      ].join("\n"),
    );
  }
  const revisionsFile = resolveRevisionsFile({ root, env: {} });
  return { root, packsDir, profilesDir, manifestPath, revisionsFile };
}

const costDraft = () => ({
  id: "prop:capability-manifest:demo-pack:alpha:recalibrate-cost",
  target: "capability-manifest",
  action: "recalibrate-cost",
  capabilityId: "demo-pack:alpha",
  title: "成本偏离",
  reason: "声明 cost=100，实测 420.4",
  evidence: { executionCount: 4, declaredCost: 100, avgRealTokens: 420.4, costDeviationRatio: -0.76, suggestedCost: 420.4 },
  proposedChange: "把 demo-pack:alpha 的声明 cost 调整为约 420.4",
  status: "draft",
  requiresHumanApproval: true,
});

const reviseDraft = () => ({
  id: "prop:capability-manifest:demo-pack:alpha:revise-capability",
  target: "capability-manifest",
  action: "revise-capability",
  capabilityId: "demo-pack:alpha",
  title: "通过率过低",
  evidence: { executionCount: 3, passCount: 0, acceptancePassRate: 0 },
  proposedChange: "复核 triggers/summary",
  status: "draft",
  requiresHumanApproval: true,
});

const resourceDraft = () => ({
  id: "prop:resource:demo-pack:alpha:rewrite-triggers",
  target: "resource",
  action: "rewrite-triggers",
  capabilityId: "demo-pack:alpha",
  title: "长期 no_match",
  evidence: { deferredNoMatchCount: 4, selectedCount: 0 },
  proposedChange: "复核 triggers",
  status: "draft",
  requiresHumanApproval: true,
});

const profileDraft = () => ({
  id: "prop:team-profile:demo-pack:alpha:request-permission",
  target: "team-profile",
  action: "request-permission",
  capabilityId: "demo-pack:alpha",
  title: "权限排除过多",
  evidence: { excludedPermissionCount: 3, missingPermissions: ["demo.admin"] },
  proposedChange: "在团队档案中申请 demo.admin",
  status: "draft",
  requiresHumanApproval: true,
});

const verifyDraft = () => ({
  id: "prop:verification-system:global:calibrate-acceptance",
  target: "verification-system",
  action: "calibrate-acceptance",
  capabilityId: null,
  title: "unknown 占比过高",
  evidence: { unknownExecutions: 4, totalExecutions: 10, unknownRate: 0.4 },
  proposedChange: "补可机判断言或提供 judge",
  status: "draft",
  requiresHumanApproval: true,
  requiresIndependentReview: true,
});

test("approve/reject: state machine, verification drafts need a distinct independent reviewer", () => {
  const { revisionsFile } = fixture();
  const draft = costDraft();
  assert.equal(readRevisionLedger(revisionsFile).schema, CAPABILITY_REVISIONS_SCHEMA);

  assert.throws(
    () => approveCapabilityRevision({ file: revisionsFile, proposal: draft, by: "" }),
    (err) => err.code === "INVALID_ACTOR",
  );
  const approved = approveCapabilityRevision({ file: revisionsFile, proposal: draft, by: "alice", now: Date.parse("2026-12-25T10:00:00Z") });
  assert.equal(approved.status, "approved");
  assert.equal(approved.approval.by, "alice");
  assert.equal(approved.approval.method, "human");
  assert.equal(approved.approval.at, "2026-12-25T10:00:00.000Z");
  assert.throws(
    () => approveCapabilityRevision({ file: revisionsFile, proposal: draft, by: "alice" }),
    (err) => err.code === "REVISION_STATE_INVALID",
  );

  const verify = verifyDraft();
  assert.throws(
    () => approveCapabilityRevision({ file: revisionsFile, proposal: verify, by: "alice" }),
    (err) => err.code === "INDEPENDENT_REVIEW_REQUIRED",
  );
  assert.throws(
    () => approveCapabilityRevision({ file: revisionsFile, proposal: verify, by: "alice", reviewBy: "alice" }),
    (err) => err.code === "REVIEWER_MUST_DIFFER_FROM_APPROVER",
  );
  const reviewed = approveCapabilityRevision({ file: revisionsFile, proposal: verify, by: "alice", reviewBy: "bob", note: "复核通过" });
  assert.equal(reviewed.status, "approved");
  assert.equal(reviewed.approval.by, "alice");
  assert.equal(reviewed.independentReview.by, "bob");
  assert.equal(reviewed.independentReview.note, "复核通过");

  const rejected = rejectCapabilityRevision({ file: revisionsFile, proposal: approved, by: "carol", reason: "先不改" });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.rejection.by, "carol");
  assert.equal(rejected.rejection.reason, "先不改");
  assert.equal(rejected.approval.by, "alice", "earlier approval is kept in the audit trail");

  assert.throws(
    () => rejectCapabilityRevision({ file: revisionsFile, proposal: draft, by: "carol" }),
    (err) => err.code === "REVISION_STATE_INVALID",
  );
  assert.throws(
    () => applyCapabilityRevision({ file: revisionsFile, proposal: draft, by: "carol" }),
    (err) => err.code === "REVISION_NOT_APPROVED",
  );

  const { revisions } = listRevisions({ file: revisionsFile });
  assert.equal(revisions.length, 2);
  assert.deepEqual(revisions.map((r) => r.status).sort(), ["approved", "rejected"]);
});

test("apply recalibrate-cost: auto derives rounded cost from evidence and edits the pack manifest", () => {
  const { packsDir, manifestPath, revisionsFile } = fixture();
  const draft = costDraft();
  assert.throws(
    () => applyCapabilityRevision({ file: revisionsFile, proposal: draft, by: "bob", packsDir }),
    (err) => err.code === "REVISION_NOT_APPROVED",
  );
  approveCapabilityRevision({ file: revisionsFile, proposal: draft, by: "alice" });
  const rec = applyCapabilityRevision({
    file: revisionsFile,
    proposal: draft,
    by: "bob",
    packsDir,
    now: Date.parse("2026-12-25T11:00:00Z"),
  });
  assert.equal(rec.status, "applied");
  assert.equal(rec.application.by, "bob");
  assert.equal(rec.application.changed, true);
  assert.equal(rec.application.changes.length, 1);
  assert.equal(rec.application.changes[0].field, "cost");
  assert.equal(rec.application.changes[0].before, 100);
  assert.equal(rec.application.changes[0].after, 420);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.capabilities.find((c) => c.id === "alpha").cost, 420);
  assert.throws(
    () => applyCapabilityRevision({ file: revisionsFile, proposal: draft, by: "bob", packsDir }),
    (err) => err.code === "REVISION_STATE_INVALID",
  );
});

test("apply revise-capability / rewrite-triggers: structured patch required and validated", () => {
  const { packsDir, manifestPath, revisionsFile } = fixture();
  for (const draft of [reviseDraft(), resourceDraft()]) {
    approveCapabilityRevision({ file: revisionsFile, proposal: draft, by: "alice" });
  }
  const revise = reviseDraft();
  assert.throws(
    () => applyCapabilityRevision({ file: revisionsFile, proposal: revise, by: "bob", packsDir }),
    (err) => err.code === "PATCH_REQUIRED",
  );
  assert.throws(
    () => applyCapabilityRevision({ file: revisionsFile, proposal: revise, by: "bob", packsDir, patch: { bogus: 1 } }),
    (err) => err.code === "PATCH_INVALID",
  );
  assert.throws(
    () => applyCapabilityRevision({ file: revisionsFile, proposal: revise, by: "bob", packsDir, patch: { triggers: [] } }),
    (err) => err.code === "PATCH_INVALID",
  );
  const rec = applyCapabilityRevision({
    file: revisionsFile,
    proposal: revise,
    by: "bob",
    packsDir,
    patch: { triggers: ["目标对齐", "对齐目标", "对齐目标"], summary: "甲：目标对齐（修订）" },
  });
  assert.equal(rec.application.changes.length, 2);
  let alpha = JSON.parse(fs.readFileSync(manifestPath, "utf8")).capabilities.find((c) => c.id === "alpha");
  assert.deepEqual(alpha.triggers, ["目标对齐", "对齐目标"]);
  assert.equal(alpha.summary, "甲：目标对齐（修订）");

  const resource = resourceDraft();
  const rec2 = applyCapabilityRevision({ file: revisionsFile, proposal: resource, by: "bob", packsDir, patch: { triggers: ["新需求", "目标"] } });
  assert.equal(rec2.application.changes[0].field, "triggers");
  alpha = JSON.parse(fs.readFileSync(manifestPath, "utf8")).capabilities.find((c) => c.id === "alpha");
  assert.deepEqual(alpha.triggers, ["新需求", "目标"]);

  const missing = { ...revise, id: "prop:capability-manifest:demo-pack:nope:revise-capability", capabilityId: "demo-pack:nope" };
  approveCapabilityRevision({ file: revisionsFile, proposal: missing, by: "alice" });
  assert.throws(
    () => applyCapabilityRevision({ file: revisionsFile, proposal: missing, by: "bob", packsDir, patch: { summary: "x" } }),
    (err) => err.code === "CAPABILITY_NOT_FOUND",
  );
});

test("apply team-profile request-permission: adds missing permissions to the matching role, keeps YAML comments", () => {
  const { profilesDir, revisionsFile } = fixture();
  const draft = profileDraft();
  approveCapabilityRevision({ file: revisionsFile, proposal: draft, by: "alice" });
  const rec = applyCapabilityRevision({ file: revisionsFile, proposal: draft, by: "bob", profilesDir });
  assert.equal(rec.application.changes.length, 1);
  assert.deepEqual(rec.application.changes[0].before, ["existing.perm"]);
  assert.deepEqual(rec.application.changes[0].after, ["existing.perm", "demo.admin"]);
  const text = fs.readFileSync(path.join(profilesDir, "team.yaml"), "utf8");
  assert.match(text, /# 团队档案（注释应保留）/);
  assert.match(text, /demo\.admin/);
  assert.match(text, /existing\.perm/);
  // the verifier role (not referencing alpha) stays untouched
  assert.equal((text.match(/demo\.admin/g) || []).length, 1);
});

test("apply team-profile: ambiguous target needs profileFile+role; explicit patch resolves it", () => {
  const { profilesDir, revisionsFile } = fixture({ profiles: 2 });
  const draft = profileDraft();
  approveCapabilityRevision({ file: revisionsFile, proposal: draft, by: "alice" });
  assert.throws(
    () => applyCapabilityRevision({ file: revisionsFile, proposal: draft, by: "bob", profilesDir }),
    (err) => err.code === "PROFILE_TARGET_AMBIGUOUS" && err.details.candidates.length === 2,
  );
  const rec = applyCapabilityRevision({
    file: revisionsFile,
    proposal: draft,
    by: "bob",
    profilesDir,
    patch: { profileFile: "multi.yaml", role: "second" },
  });
  assert.equal(rec.application.changes[0].role, "second");
  const text = fs.readFileSync(path.join(profilesDir, "multi.yaml"), "utf8");
  assert.equal((text.match(/demo\.admin/g) || []).length, 1);
});

test("apply verification-system: needs recorded independent review + human acceptanceGuide; calibration recorded", () => {
  const { revisionsFile } = fixture();
  const draft = verifyDraft();
  approveCapabilityRevision({ file: revisionsFile, proposal: draft, by: "alice", reviewBy: "bob" });
  assert.throws(
    () => applyCapabilityRevision({ file: revisionsFile, proposal: draft, by: "carol" }),
    (err) => err.code === "PATCH_REQUIRED",
  );
  const rec = applyCapabilityRevision({
    file: revisionsFile,
    proposal: draft,
    by: "carol",
    patch: { acceptanceGuide: "把 unknown 卡片的验收改为 command-succeeds 或 exit-code 断言，judge 仅在无法机判时使用" },
  });
  assert.equal(rec.status, "applied");
  assert.equal(rec.application.calibration.acceptanceGuide.includes("exit-code"), true);
  assert.equal(rec.application.calibration.appliedBy, "carol");
  const ledger = readRevisionLedger(revisionsFile);
  assert.equal(ledger.revisions[draft.id].independentReview.by, "bob");
  const summary = summarizeRevisionLedger(ledger, revisionsFile);
  assert.equal(summary.counts.applied, 1);
  assert.equal(summary.calibrations.length, 1);
  assert.equal(summary.calibrations[0].id, draft.id);
});

test("apply verification-system: forged approved record without independent review is refused", () => {
  const { revisionsFile } = fixture();
  const draft = verifyDraft();
  writeRevisionLedger(revisionsFile, {
    schema: CAPABILITY_REVISIONS_SCHEMA,
    updatedAt: "2026-12-25T00:00:00.000Z",
    revisions: {
      [draft.id]: {
        ...draft,
        proposal: draft,
        status: "approved",
        approval: { by: "alice", at: "2026-12-25T00:00:00.000Z", method: "human" },
        independentReview: null,
        createdAt: "2026-12-25T00:00:00.000Z",
        updatedAt: "2026-12-25T00:00:00.000Z",
      },
    },
  });
  assert.throws(
    () => applyCapabilityRevision({ file: revisionsFile, proposal: draft, by: "carol", patch: { acceptanceGuide: "x" } }),
    (err) => err.code === "INDEPENDENT_REVIEW_REQUIRED",
  );
});

test("autoApplyRevisions: explicit allowlist only, dry-run plans without writes, verification drafts always skipped", () => {
  const { packsDir, profilesDir, manifestPath, revisionsFile } = fixture();
  const loop = {
    proposals: {
      count: 5,
      proposals: [costDraft(), profileDraft(), verifyDraft(), reviseDraft(), resourceDraft()],
    },
  };
  assert.throws(
    () => autoApplyRevisions({ file: revisionsFile, loop, by: "bot", allow: ["calibrate-acceptance"], packsDir, profilesDir }),
    (err) => err.code === "INVALID_AUTO_APPLY_ALLOWLIST",
  );
  assert.throws(
    () => autoApplyRevisions({ file: revisionsFile, loop, by: "bot", allow: [], packsDir, profilesDir }),
    (err) => err.code === "INVALID_AUTO_APPLY_ALLOWLIST",
  );
  assert.deepEqual([...AUTO_APPLY_ACTIONS], ["recalibrate-cost", "request-permission"]);

  const dry = autoApplyRevisions({ file: revisionsFile, loop, by: "bot", allow: ["recalibrate-cost", "request-permission"], dryRun: true, packsDir, profilesDir });
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.planned.length, 2);
  assert.equal(dry.applied.length, 0);
  assert.equal(fs.existsSync(revisionsFile), false, "dry-run writes no ledger");
  assert.equal(JSON.parse(fs.readFileSync(manifestPath, "utf8")).capabilities[0].cost, 100, "dry-run writes no manifest");

  const real = autoApplyRevisions({ file: revisionsFile, loop, by: "bot", allow: ["recalibrate-cost", "request-permission"], packsDir, profilesDir });
  assert.equal(real.ok, true);
  assert.equal(real.applied.length, 2);
  assert.equal(real.failures.length, 0);
  assert.equal(real.applied.every((r) => r.status === "applied" && r.application.method === "auto-policy"), true);
  assert.equal(real.applied.every((r) => r.approval.by === "bot" && r.approval.method === "auto-policy"), true);
  const skipped = new Map(real.skipped.map((s) => [s.id, s.reason]));
  assert.equal(skipped.get(verifyDraft().id), "requires-independent-review");
  assert.equal(skipped.get(reviseDraft().id), "not-allowlisted");
  assert.equal(skipped.get(resourceDraft().id), "not-allowlisted");
  assert.equal(JSON.parse(fs.readFileSync(manifestPath, "utf8")).capabilities[0].cost, 420);
  assert.match(fs.readFileSync(path.join(profilesDir, "team.yaml"), "utf8"), /demo\.admin/);
});

test("mergeProposalWithRevision / summarizeRevisionLedger / corrupt ledger", () => {
  const draft = costDraft();
  assert.equal(mergeProposalWithRevision(draft, null).status, "draft");
  const merged = mergeProposalWithRevision(draft, {
    status: "approved",
    approval: { by: "alice", at: "t1", method: "human" },
    application: null,
  });
  assert.equal(merged.status, "approved");
  assert.equal(merged.approval.by, "alice");
  assert.equal(draft.status, "draft", "pure: original draft untouched");

  const root = tempDir("facet-revisions-bad-");
  const file = path.join(root, "capability-revisions.json");
  fs.writeFileSync(file, "{not json");
  assert.throws(() => readRevisionLedger(file), (err) => err.code === "INVALID_REVISION_LEDGER");
  fs.writeFileSync(file, JSON.stringify({ schema: "other/1", revisions: {} }));
  assert.throws(() => readRevisionLedger(file), (err) => err.code === "INVALID_REVISION_LEDGER");
  assert.equal(resolveRevisionsFile({ env: { FACET_CAPABILITY_REVISIONS_FILE: file } }), file);
});