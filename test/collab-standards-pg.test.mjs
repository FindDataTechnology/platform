// PostgreSQL integration tests for the long-term standards registry:
// catalog refresh idempotency + version history, proposed → rejected → resubmitted
// → approved workflow, authorization, narrative events, context-pack resolution.
// Run: TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-standards-pg.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import { createCollabStandardsStore } from "../lib/collab-standards-store.js";
import { createWorkNarrativeStore } from "../lib/work-narrative-store.js";
import { refreshStandardsCatalog, sha256Hex, versionFromHash } from "../lib/collab-standards.js";
import { buildContextPack, loadNarrativeContext } from "../lib/work-narrative-context.js";
import { standardsMain } from "../facet/cli/collab-standards-commands.mjs";

process.env.TIDE_ALLOW_PG_IN_TESTS = process.env.TIDE_ALLOW_PG_IN_TESTS || "1";
const baseUrl = process.env.FACET_NARRATIVE_TEST_PG_URL || pgUrl(process.env);
let pgAvailable = Boolean(baseUrl);
const dbName = `facet_collab_std_test_${process.pid}_${Date.now().toString(36)}`;
let testUrl = null;

function withDatabase(url, database) {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.toString();
}

if (pgAvailable) {
  let admin = null;
  try {
    admin = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    admin = null;
    testUrl = withDatabase(baseUrl, dbName);
  } catch (err) {
    pgAvailable = false;
    if (admin) { try { await admin.end(); } catch { /* ignore */ } }
    console.log(`[collab-standards-pg] skipped: cannot create temp PG database (${err?.message || err})`);
  }
}

test.after(async () => {
  if (baseUrl) {
    try {
      const cleanup = new pg.Client({ connectionString: withDatabase(baseUrl, "postgres") });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await cleanup.end();
    } catch { /* best-effort */ }
  }
});

async function resetDatabase() {
  const client = new pg.Client({ connectionString: testUrl });
  await client.connect();
  try {
    await client.query(`DROP TABLE IF EXISTS
      collab_standard_events,
      collab_standard_revisions,
      collab_standard_versions,
      collab_standards,
      work_narrative_events,
      work_narrative_reads,
      work_narrative_digests,
      work_narratives
      CASCADE`);
  } finally {
    await client.end();
  }
}

function descriptor({ id, kind, title, owner, content, appliesTo = [kind], sourceRef = "fixture.md" }) {
  const contentHash = sha256Hex(content);
  return {
    schema: "collab-standards/1",
    id,
    kind,
    title,
    owner,
    appliesTo,
    status: "effective",
    sourceRef,
    contentHash,
    version: versionFromHash(contentHash),
    declaredVersion: null,
    content,
    metadata: {},
  };
}

const A_V1 = descriptor({
  id: "blueprint:alpha",
  kind: "blueprint",
  title: "Alpha 蓝图",
  owner: "blueprint-owner",
  content: "# Alpha\n版本一\n",
  appliesTo: ["work-narrative"],
  sourceRef: "product-blueprints/alpha.yaml",
});
const B_V1 = descriptor({
  id: "constraint:workspace",
  kind: "constraint",
  title: "工作区约束",
  owner: "workspace-owner",
  content: "# 约束\n- 单一 PG\n",
  sourceRef: "../constraints/workspace.md",
});

test("catalog refresh: idempotent, content-addressed versions, history + standard narrative", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  const store = createCollabStandardsStore({ url: testUrl });
  const narrativeStore = createWorkNarrativeStore({ url: testUrl });
  try {
    await narrativeStore.ensureSchema();
    const first = await refreshStandardsCatalog({ store, narrativeStore, descriptors: [A_V1, B_V1], now: 1000 });
    assert.equal(first.scanned, 2);
    assert.equal(first.created, 2);
    assert.equal(first.changed, 2);
    assert.equal(first.unchanged, 0);
    assert.equal(first.versionsAdded, 2);

    const standards = await store.listStandards({ limit: 50 });
    assert.deepEqual(standards.map((s) => s.id), ["blueprint:alpha", "constraint:workspace"]);
    const alpha = await store.getStandard("blueprint:alpha", { includeVersions: true, includeEvents: true });
    assert.equal(alpha.kind, "blueprint");
    assert.equal(alpha.activeVersion, A_V1.version);
    assert.equal(alpha.contentHash, A_V1.contentHash);
    assert.equal(alpha.versions.length, 1);
    assert.equal(alpha.versions[0].status, "effective");
    assert.equal(alpha.events.length, 1);
    assert.equal(alpha.events[0].kind, "standard_version_discovered");

    const workFeed = await narrativeStore.listNarratives({ excludeKind: "standard" });
    assert.equal(workFeed.length, 0, "工作叙事默认可排除标准目录条目");
    const standardFeed = await narrativeStore.listNarratives({ kind: "standard" });
    assert.equal(standardFeed.length, 2);

    const narrative = await narrativeStore.getNarrative("standard:blueprint:alpha");
    assert.ok(narrative, "标准入目录写入 standard 叙事");
    assert.equal(narrative.kind, "standard");
    assert.equal(narrative.subjectId, "blueprint:alpha");
    const nEvents = await narrativeStore.listEvents("standard:blueprint:alpha", { limit: 50 });
    assert.equal(nEvents.length, 1);
    assert.equal(nEvents[0].kind, "standard_version_discovered");

    const second = await refreshStandardsCatalog({ store, narrativeStore, descriptors: [A_V1, B_V1], now: 2000 });
    assert.equal(second.created, 0);
    assert.equal(second.changed, 0);
    assert.equal(second.unchanged, 2);
    assert.equal(second.versionsAdded, 0);
    const alphaAfter = await store.getStandard("blueprint:alpha", { includeVersions: true, includeEvents: true });
    assert.equal(alphaAfter.versions.length, 1);
    assert.equal(alphaAfter.events.length, 1);
    assert.equal((await narrativeStore.listEvents("standard:blueprint:alpha", { limit: 50 })).length, 1);
    assert.equal(alphaAfter.updatedAt, 1000, "未变化刷新不触碰 updatedAt");

    const contentV2 = "# Alpha\n版本二\n";
    const A_V2 = descriptor({
      id: "blueprint:alpha",
      kind: "blueprint",
      title: "Alpha 蓝图",
      owner: "blueprint-owner",
      content: contentV2,
      appliesTo: ["work-narrative"],
      sourceRef: "product-blueprints/alpha.yaml",
    });
    const third = await refreshStandardsCatalog({ store, narrativeStore, descriptors: [A_V2], now: 3000 });
    assert.equal(third.created, 0);
    assert.equal(third.changed, 1);
    assert.equal(third.versionsAdded, 1);
    assert.equal(third.changes[0].previousVersion, A_V1.version);
    assert.equal(third.changes[0].version, A_V2.version);

    const alphaV2 = await store.getStandard("blueprint:alpha", { includeVersions: true, includeEvents: true });
    assert.equal(alphaV2.activeVersion, A_V2.version);
    assert.equal(alphaV2.contentHash, A_V2.contentHash);
    assert.equal(alphaV2.versions.length, 2);
    const oldVersion = alphaV2.versions.find((v) => v.version === A_V1.version);
    const newVersion = alphaV2.versions.find((v) => v.version === A_V2.version);
    assert.equal(oldVersion.status, "superseded");
    assert.equal(oldVersion.content, "# Alpha\n版本一\n", "历史版本内容不被覆盖");
    assert.equal(newVersion.status, "effective");
    assert.equal(alphaV2.events.length, 2);
    assert.equal(alphaV2.events[1].kind, "standard_version_changed");
    assert.equal(alphaV2.events[1].previousVersion, A_V1.version);
    assert.equal(alphaV2.events[1].version, A_V2.version);

    const narrativeV2 = await narrativeStore.getNarrative("standard:blueprint:alpha");
    assert.equal(narrativeV2.phase, A_V2.version);
    const nEventsV2 = await narrativeStore.listEvents("standard:blueprint:alpha", { limit: 50 });
    assert.equal(nEventsV2.length, 2);
    assert.equal(nEventsV2[1].kind, "standard_version_changed");
    assert.equal(nEventsV2[1].meta.previousVersion, A_V1.version);
    assert.equal(nEventsV2[1].meta.version, A_V2.version);

    // Reverting to the previous content re-activates the existing version (no new version row)
    // and still records a change event with before/after versions.
    const reverted = await refreshStandardsCatalog({ store, narrativeStore, descriptors: [A_V1], now: 3500 });
    assert.equal(reverted.created, 0);
    assert.equal(reverted.changed, 1);
    assert.equal(reverted.versionsAdded, 0);
    assert.equal(reverted.changes[0].previousVersion, A_V2.version);
    assert.equal(reverted.changes[0].version, A_V1.version);
    const alphaReverted = await store.getStandard("blueprint:alpha", { includeVersions: true, includeEvents: true });
    assert.equal(alphaReverted.activeVersion, A_V1.version);
    assert.equal(alphaReverted.versions.length, 2);
    assert.equal(alphaReverted.versions.find((v) => v.version === A_V1.version).status, "effective");
    assert.equal(alphaReverted.versions.find((v) => v.version === A_V2.version).status, "superseded");
    assert.equal(alphaReverted.events.length, 3);
    assert.equal(alphaReverted.events[2].kind, "standard_version_changed");
    assert.equal(alphaReverted.events[2].previousVersion, A_V2.version);
    assert.equal(alphaReverted.events[2].version, A_V1.version);
    const nEventsV3 = await narrativeStore.listEvents("standard:blueprint:alpha", { limit: 50 });
    assert.equal(nEventsV3.length, 3);
    assert.equal(nEventsV3[2].meta.previousVersion, A_V2.version);
    assert.equal(nEventsV3[2].meta.version, A_V1.version);
  } finally {
    await store.close();
    await narrativeStore.close();
  }
});

test("revision lifecycle: proposed is never effective; unauthorized rejected; approve activates version with narrative approval refs", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  await resetDatabase();
  const store = createCollabStandardsStore({ url: testUrl });
  const narrativeStore = createWorkNarrativeStore({ url: testUrl });
  try {
    await narrativeStore.ensureSchema();
    await refreshStandardsCatalog({ store, narrativeStore, descriptors: [A_V1, B_V1], now: 1000 });

    const proposedContent = "# Alpha\n版本三（提案）\n";
    const proposedVersion = "2027.1-custom";
    const rev1 = await store.createRevision({
      standardId: "blueprint:alpha",
      content: proposedContent,
      proposedVersion,
      submittedBy: "alice",
      reason: "补充边界条件",
      now: 4000,
      narrativeStore,
    });
    assert.equal(rev1.status, "proposed");
    assert.equal(rev1.baseVersion, A_V1.version);
    assert.equal(rev1.proposedVersion, proposedVersion);
    assert.equal(rev1.contentHash, sha256Hex(proposedContent));

    const alpha = await store.getStandard("blueprint:alpha", { includeVersions: true, includeRevisions: true, includeEvents: true });
    assert.equal(alpha.activeVersion, A_V1.version, "proposed 修订不能改变生效版本");
    assert.equal(alpha.versions.length, 1);
    assert.equal(alpha.revisions.length, 1);
    assert.equal(alpha.revisions[0].status, "proposed");
    const submissionEvent = alpha.events.find((e) => e.kind === "standard_revision_submitted");
    assert.ok(submissionEvent);
    assert.equal(submissionEvent.previousVersion, A_V1.version);
    assert.equal(submissionEvent.version, proposedVersion);
    assert.equal(submissionEvent.approval.revisionId, rev1.revisionId);
    assert.equal(submissionEvent.approval.by, "alice");

    const stdNarrative = await narrativeStore.getNarrative("standard:blueprint:alpha");
    assert.ok(stdNarrative);
    assert.equal(stdNarrative.phase, A_V1.version);

    const effectiveBefore = await store.getEffectiveStandardsByIds(["blueprint:alpha"]);
    assert.equal(effectiveBefore.length, 1);
    assert.equal(effectiveBefore[0].activeVersion, A_V1.version);

    // A narrative that references the proposal (or even the proposed version) must still resolve to the active effective version.
    const narrative = {
      narrativeId: "work:demo",
      kind: "work",
      subjectId: "demo",
      title: "演示工作",
      objective: "验证未批准修订不进入上下文",
      status: "active",
      phase: "working",
      summary: "",
      nextAction: "",
      evidence: [],
      metadata: { standards: [`blueprint:alpha@${proposedVersion}`, "standard:blueprint:alpha"] },
      createdAt: 1,
      updatedAt: 2,
    };
    const packBefore = buildContextPack({ narrative, events: [], standardsCatalog: effectiveBefore });
    assert.equal(packBefore.standards.length, 1);
    assert.equal(packBefore.standards[0].id, "blueprint:alpha");
    assert.equal(packBefore.standards[0].effectiveVersion, A_V1.version);
    assert.equal(packBefore.standards[0].versionSource, "registry");

    // Unauthorized approver: fail closed, revision still proposed.
    await assert.rejects(
      () => store.approveRevision({
        revisionId: rev1.revisionId,
        approver: { kind: "agent", id: "agent:reviewer" },
        policies: [],
        now: 4100,
        narrativeStore,
      }),
      (err) => err?.code === "COLLAB_STANDARD_APPROVAL_FORBIDDEN",
    );
    const revAfterDenied = await store.getRevision(rev1.revisionId);
    assert.equal(revAfterDenied.status, "proposed");
    assert.equal((await store.getStandard("blueprint:alpha")).activeVersion, A_V1.version);

    // Owner rejects.
    const rejected = await store.rejectRevision({
      revisionId: rev1.revisionId,
      approver: "blueprint-owner",
      reason: "描述不够精确",
      now: 4200,
      narrativeStore,
    });
    assert.equal(rejected.revision.status, "rejected");
    assert.equal(rejected.revision.decidedBy, "blueprint-owner");
    assert.equal(rejected.revision.decisionReason, "描述不够精确");
    assert.equal(rejected.revision.approval.decision, "rejected");
    assert.equal(rejected.standard.activeVersion, A_V1.version);

    const alphaAfterReject = await store.getStandard("blueprint:alpha", { includeEvents: true });
    const rejectEvent = alphaAfterReject.events.find((e) => e.kind === "standard_revision_rejected");
    assert.ok(rejectEvent);
    assert.equal(rejectEvent.approval.by, "blueprint-owner");
    assert.equal(rejectEvent.approval.reason, "描述不够精确");
    assert.equal(rejectEvent.previousVersion, A_V1.version);

    // Resubmit with a new proposed version.
    const rev2 = await store.createRevision({
      standardId: "blueprint:alpha",
      content: proposedContent,
      proposedVersion,
      submittedBy: "bob",
      reason: "按反馈重提",
      now: 4300,
      narrativeStore,
    });
    assert.notEqual(rev2.revisionId, rev1.revisionId);
    assert.equal(rev2.status, "proposed");

    // RBAC policy allows an explicitly authorized agent reviewer.
    const policy = {
      id: "allow-agent-reviewer",
      principal: { kind: "agent", id: "agent:reviewer" },
      resource: "standard:blueprint:alpha",
      actions: ["update"],
      effect: "allow",
      mode: "enforce",
    };
    const approved = await store.approveRevision({
      revisionId: rev2.revisionId,
      approver: { kind: "agent", id: "agent:reviewer" },
      policies: [policy],
      reason: "符合蓝图边界",
      now: 4400,
      narrativeStore,
    });
    assert.equal(approved.revision.status, "approved");
    assert.equal(approved.revision.decidedBy, "agent:reviewer");
    assert.equal(approved.revision.approval.decision, "approved");
    assert.equal(approved.revision.approval.reason, "符合蓝图边界");
    assert.equal(approved.previousVersion, A_V1.version);
    assert.equal(approved.standard.activeVersion, proposedVersion);

    const alphaApproved = await store.getStandard("blueprint:alpha", { includeVersions: true, includeEvents: true });
    assert.equal(alphaApproved.activeVersion, proposedVersion);
    assert.equal(alphaApproved.contentHash, sha256Hex(proposedContent));
    assert.equal(alphaApproved.versions.length, 2);
    const oldV = alphaApproved.versions.find((v) => v.version === A_V1.version);
    const newV = alphaApproved.versions.find((v) => v.version === proposedVersion);
    assert.equal(oldV.status, "superseded");
    assert.equal(newV.status, "effective");
    assert.equal(newV.content, proposedContent);
    assert.equal(newV.approval.by, "agent:reviewer");
    assert.equal(newV.approval.decision, "approved");
    assert.equal(newV.approval.revisionId, rev2.revisionId);

    const approvalEvent = alphaApproved.events.find((e) => e.kind === "standard_revision_approved");
    assert.ok(approvalEvent);
    assert.equal(approvalEvent.previousVersion, A_V1.version);
    assert.equal(approvalEvent.version, proposedVersion);
    assert.equal(approvalEvent.revisionId, rev2.revisionId);
    assert.equal(approvalEvent.approval.decision, "approved");
    assert.equal(approvalEvent.approval.by, "agent:reviewer");
    assert.equal(approvalEvent.approval.reason, "符合蓝图边界");

    // Approving again is a state error.
    await assert.rejects(
      () => store.approveRevision({ revisionId: rev2.revisionId, approver: "blueprint-owner", now: 4500 }),
      (err) => err?.code === "COLLAB_STANDARD_REVISION_STATE",
    );

    // Narrative has approval ref + before/after versions.
    const narrativeEvents = await narrativeStore.listEvents("standard:blueprint:alpha", { limit: 100 });
    const nApproved = narrativeEvents.find((e) => e.kind === "standard_revision_approved");
    assert.ok(nApproved);
    assert.equal(nApproved.meta.previousVersion, A_V1.version);
    assert.equal(nApproved.meta.version, proposedVersion);
    assert.equal(nApproved.meta.revisionId, rev2.revisionId);
    assert.equal(nApproved.meta.approval.decision, "approved");
    assert.equal(nApproved.meta.approval.by, "agent:reviewer");
    assert.equal(nApproved.meta.approval.reason, "符合蓝图边界");
    assert.ok(nApproved.refs.includes(`revision:${rev2.revisionId}`));
    assert.ok(nApproved.refs.includes(`standard:blueprint:alpha@${A_V1.version}`));
    assert.ok(nApproved.refs.includes(`standard:blueprint:alpha@${proposedVersion}`));
    assert.ok(nApproved.refs.includes("standard:blueprint:alpha"));

    const nRejected = narrativeEvents.find((e) => e.kind === "standard_revision_rejected");
    assert.ok(nRejected);
    assert.equal(nRejected.meta.approval.decision, "rejected");
    assert.equal(nRejected.meta.revisionId, rev1.revisionId);

    const stdNarrativeAfter = await narrativeStore.getNarrative("standard:blueprint:alpha");
    assert.equal(stdNarrativeAfter.phase, proposedVersion);
    assert.equal(stdNarrativeAfter.summary.includes(proposedVersion), true);

    // Context pack now resolves to the approved active version.
    const effectiveAfter = await store.getEffectiveStandardsByIds(["blueprint:alpha"]);
    assert.equal(effectiveAfter.length, 1);
    assert.equal(effectiveAfter[0].activeVersion, proposedVersion);
    const packAfter = buildContextPack({ narrative, events: [], standardsCatalog: effectiveAfter });
    assert.equal(packAfter.standards[0].effectiveVersion, proposedVersion);
    assert.equal(packAfter.standards[0].versionSource, "registry");

    // loadNarrativeContext with standardsStore also resolves the registry active version.
    await narrativeStore.upsertNarrative({
      narrativeId: "work:demo",
      kind: "work",
      subjectId: "demo",
      space: "collab-standards-test",
      title: "演示工作",
      objective: "验证未批准修订不进入上下文",
      status: "active",
      phase: "working",
      summary: "",
      nextAction: "",
      evidence: [],
      metadata: { standards: [`blueprint:alpha@${proposedVersion}`] },
      createdAt: 1,
      updatedAt: 2,
    });
    const loaded = await loadNarrativeContext({ store: narrativeStore, narrativeId: "work:demo", standardsStore: store });
    assert.equal(loaded.pack.standards.length, 1);
    assert.equal(loaded.pack.standards[0].effectiveVersion, proposedVersion);
    assert.equal(loaded.pack.standards[0].versionSource, "registry");

    // The standard narrative itself resolves to exactly one effective standard (no bogus entries from version/hash evidence).
    const loadedStd = await loadNarrativeContext({ store: narrativeStore, narrativeId: "standard:blueprint:alpha", standardsStore: store });
    assert.equal(loadedStd.pack.standards.length, 1);
    assert.equal(loadedStd.pack.standards[0].id, "blueprint:alpha");
    assert.equal(loadedStd.pack.standards[0].effectiveVersion, proposedVersion);
    assert.equal(loadedStd.pack.standards[0].versionSource, "registry");

    // No-change revision is rejected before inserting a row.
    await assert.rejects(
      () => store.createRevision({
        standardId: "blueprint:alpha",
        content: proposedContent,
        submittedBy: "alice",
        now: 4600,
        narrativeStore,
      }),
      (err) => err?.code === "COLLAB_STANDARD_NO_CHANGE",
    );
  } finally {
    await store.close();
    await narrativeStore.close();
  }
});

test("CLI: standards list/show/refresh/revisions/propose/approve works through the same PG store", async (t) => {
  if (!pgAvailable) return t.skip("no PG");
  await resetDatabase();
  const store = createCollabStandardsStore({ url: testUrl });
  const narrativeStore = createWorkNarrativeStore({ url: testUrl });
  try {
    const seeded = createCollabStandardsStore({ url: testUrl });
    const seededNarrative = createWorkNarrativeStore({ url: testUrl });
    try {
      await refreshStandardsCatalog({ store: seeded, narrativeStore: seededNarrative, descriptors: [B_V1], now: 1000 });
    } finally {
      await seeded.close();
      await seededNarrative.close();
    }
    const run = async (argv) => {
      const out = [];
      const err = [];
      const code = await standardsMain(argv, {
        store,
        narrativeStore,
        log: (line) => out.push(line),
        error: (line) => err.push(line),
      });
      return { code, out, err };
    };
    const list = await run(["list", "--kind", "constraint"]);
    assert.equal(list.code, 0, list.err.join("\n"));
    const listJson = JSON.parse(list.out[0]);
    assert.equal(listJson.ok, true);
    assert.equal(listJson.standards.length, 1);
    assert.equal(listJson.standards[0].id, "constraint:workspace");

    const show = await run(["show", "--id", "constraint:workspace"]);
    assert.equal(show.code, 0);
    assert.equal(JSON.parse(show.out[0]).standard.id, "constraint:workspace");

    const propose = await run([
      "propose",
      "--id", "constraint:workspace",
      "--content", "# 约束\n- 单一 PG\n- 不建第二套账本\n",
      "--proposed-version", "cli-v2",
      "--submitted-by", "cli-user",
      "--reason", "补充约束",
    ]);
    assert.equal(propose.code, 0, propose.err.join("\n"));
    const revision = JSON.parse(propose.out[0]).revision;
    assert.equal(revision.status, "proposed");

    const revisions = await run(["revisions", "--standard-id", "constraint:workspace", "--status", "proposed"]);
    assert.equal(revisions.code, 0);
    const revList = JSON.parse(revisions.out[0]).revisions;
    assert.ok(revList.some((r) => r.revisionId === revision.revisionId));

    const denied = await run(["approve", "--revision", revision.revisionId, "--approver", "someone-else"]);
    assert.equal(denied.code, 1);
    assert.equal(JSON.parse(denied.err[0]).error.code, "COLLAB_STANDARD_APPROVAL_FORBIDDEN");

    const approve = await run(["approve", "--revision", revision.revisionId, "--approver", "workspace-owner", "--reason", "同意"]);
    assert.equal(approve.code, 0, approve.err.join("\n"));
    const approved = JSON.parse(approve.out[0]);
    assert.equal(approved.revision.status, "approved");
    assert.equal(approved.standard.activeVersion, "cli-v2");

    const bad = await run(["list", "--limit", "0"]);
    assert.equal(bad.code, 2);
  } finally {
    await store.close();
    await narrativeStore.close();
  }
});