import test from "node:test";
import assert from "node:assert/strict";

import {
  RESIDUE_ACTIONS,
  RESIDUE_PLAN_SCHEMA,
  buildResidueInventory,
  classifyResidueAction,
  isResidueWorktreePath,
  matchChangeIdForWorktree,
  normResidueSlug,
  orphanResidueChangeId,
  parseLiveProcessesFromPs,
  parseWorktreeListPorcelain,
  planResidue,
  validateResiduePlanRow,
  worktreeSlugCandidates,
} from "./direction-residue.js";

const PORCELAIN = [
  "worktree /work/finddata/paas",
  "HEAD 1111111111111111111111111111111111111111",
  "branch refs/heads/main",
  "",
  "worktree /work/finddata/paas-tide-pump-wt-drive-demo-feature-wt",
  "HEAD 2222222222222222222222222222222222222222",
  "branch refs/heads/drive/demo-feature",
  "",
  "worktree /work/finddata/paas-tide-pump-wt-drive-quarantine-me-wt",
  "HEAD 3333333333333333333333333333333333333333",
  "detached",
  "locked held by lane",
  "",
  "worktree /work/finddata/paas-merge-tmp",
  "HEAD 4444444444444444444444444444444444444444",
  "branch refs/heads/drive/other",
  "",
].join("\n");

test("parseWorktreeListPorcelain handles main/linked/detached/locked", () => {
  const entries = parseWorktreeListPorcelain(PORCELAIN);
  assert.equal(entries.length, 4);
  assert.equal(entries[0].isMain, true);
  assert.equal(entries[0].branch, "main");
  assert.equal(entries[1].isMain, false);
  assert.equal(entries[1].branch, "drive/demo-feature");
  assert.equal(entries[2].detached, true);
  assert.equal(entries[2].locked, true);
  assert.equal(entries[2].lockReason, "held by lane");
  assert.equal(entries[3].isMain, false);
});

test("isResidueWorktreePath only accepts Tide drive/lane worktrees", () => {
  assert.equal(isResidueWorktreePath("/work/finddata/paas-tide-pump-wt-drive-foo-wt"), true);
  assert.equal(isResidueWorktreePath("/work/finddata/paas-tide-drive-foo-wt"), true);
  assert.equal(isResidueWorktreePath("/srv/fake/.facet/worktrees/paas-tide/foo-wt"), true);
  assert.equal(isResidueWorktreePath("/work/finddata/paas"), false);
  assert.equal(isResidueWorktreePath("/work/finddata/paas-tide-steward-gate-wt"), false);
  assert.equal(isResidueWorktreePath("/tmp/paas-merge-tmp"), false);
  assert.equal(isResidueWorktreePath("/srv/custom/wt", ["/srv/custom"]), true);
});

test("worktreeSlugCandidates + matchChangeIdForWorktree exact/prefix/ambiguous", () => {
  assert.equal(normResidueSlug("tide-demo"), "demo");
  const wt = {
    path: "/work/finddata/paas-tide-pump-wt-drive-demo-feature-wt",
    branch: "drive/demo-feature",
  };
  assert.ok(worktreeSlugCandidates(wt).includes("demo-feature"));
  assert.equal(matchChangeIdForWorktree(wt, ["demo-feature", "other"]), "demo-feature");
  assert.equal(matchChangeIdForWorktree(wt, ["tide-demo-feature"]), "tide-demo-feature");
  // prefix match is accepted only when unique
  assert.equal(matchChangeIdForWorktree(wt, ["demo-feature-extra"]), "demo-feature-extra");
  assert.equal(matchChangeIdForWorktree(wt, ["demo-feature-one", "demo-feature-two"]), null);
  assert.equal(matchChangeIdForWorktree({ path: "/tmp/unrelated", branch: "feature/other" }, ["other"]), null);
});

test("classifyResidueAction precedence and semantics", () => {
  assert.deepEqual(classifyResidueAction({ inScope: false }), { action: "skip", reason: "out_of_scope" });
  assert.deepEqual(classifyResidueAction({ change: { disposition: "quarantine" }, locked: true }), { action: "skip", reason: "worktree_locked" });
  assert.deepEqual(classifyResidueAction({ change: { disposition: "quarantine" }, live: true }), { action: "skip", reason: "live_lane" });
  assert.deepEqual(classifyResidueAction({ change: null }), { action: "skip", reason: "unknown_change" });
  assert.deepEqual(
    classifyResidueAction({ change: null, mergedIntoMain: true, includeOrphanMerged: true }),
    { action: "archive-remove", reason: "orphan_merged" },
  );
  assert.deepEqual(
    classifyResidueAction({ change: null, mergedIntoMain: false, includeOrphanMerged: true }),
    { action: "skip", reason: "unknown_change" },
  );
  assert.deepEqual(
    classifyResidueAction({ change: null, mergedIntoMain: true, includeOrphanMerged: false }),
    { action: "skip", reason: "unknown_change" },
  );
  assert.deepEqual(
    classifyResidueAction({ change: null, mergedIntoMain: true, includeOrphanMerged: true, live: true }),
    { action: "skip", reason: "live_lane" },
  );
  assert.equal(
    orphanResidueChangeId({ worktreePath: "/srv/fake/.facet/worktrees/paas-tide/ci-red-20261223-wt" }),
    "orphan:ci-red-20261223",
  );
  assert.deepEqual(classifyResidueAction({ change: { disposition: "keep", phase: "planned" } }), { action: "preserve", reason: "keep" });
  assert.deepEqual(classifyResidueAction({ change: { disposition: "quarantine", phase: "planned" } }), { action: "freeze", reason: "quarantine" });
  assert.deepEqual(classifyResidueAction({ change: { disposition: "superseded", phase: "planned" } }), { action: "archive-remove", reason: "disposition_superseded" });
  assert.deepEqual(classifyResidueAction({ change: { disposition: "cancelled", phase: "planned" } }), { action: "archive-remove", reason: "disposition_cancelled" });
  assert.deepEqual(classifyResidueAction({ change: { disposition: null, phase: "archived" } }), { action: "archive-remove", reason: "phase_archived" });
  assert.deepEqual(classifyResidueAction({ change: { disposition: "keep", phase: "archived" } }), { action: "preserve", reason: "keep" });
  assert.deepEqual(classifyResidueAction({ change: { disposition: null, phase: "planned" } }), { action: "preserve", reason: "active_change" });
  assert.deepEqual(classifyResidueAction({ change: { disposition: "quarantine" }, inspectError: "boom" }), { action: "skip", reason: "inspect_failed" });
  assert.deepEqual(RESIDUE_ACTIONS, ["preserve", "freeze", "archive-remove", "skip"]);
});

test("parseLiveProcessesFromPs reads --changes forms and matching worktree paths", () => {
  const ps = [
    "node scripts/tide-run-backlog.mjs --changes demo-feature,other-change --role implementer",
    "node /work/finddata/paas-tide-pump-wt-drive-demo-feature-wt/scripts/tide.mjs status",
    "node /work/unrelated/server.js",
  ].join("\n");
  const parsed = parseLiveProcessesFromPs(ps, ["/work/finddata/paas-tide-pump-wt-drive-demo-feature-wt"]);
  assert.deepEqual([...parsed.changeIds].sort(), ["demo-feature", "other-change"]);
  assert.deepEqual([...parsed.paths], ["/work/finddata/paas-tide-pump-wt-drive-demo-feature-wt"]);
});

test("buildResidueInventory / planResidue produce deterministic actions and counts", () => {
  const worktrees = parseWorktreeListPorcelain(PORCELAIN).concat([
    {
      path: "/work/finddata/paas-tide-pump-wt-drive-done-feature-wt",
      head: "5555555555555555555555555555555555555555",
      branch: "drive/done-feature",
      detached: false, locked: false, lockReason: null, prunable: false, bare: false, isMain: false,
    },
    {
      path: "/work/finddata/paas-tide-pump-wt-drive-keep-me-wt",
      head: "6666666666666666666666666666666666666666",
      branch: "drive/keep-me",
      detached: false, locked: false, lockReason: null, prunable: false, bare: false, isMain: false,
    },
  ]);
  const changes = [
    { change_id: "demo-feature", phase: "planned", disposition: "quarantine" },
    { change_id: "quarantine-me", phase: "planned", disposition: "quarantine" },
    { change_id: "done-feature", phase: "landed", disposition: "superseded" },
    { change_id: "keep-me", phase: "planned", disposition: "keep" },
  ];
  const statsByPath = {
    "/work/finddata/paas-tide-pump-wt-drive-demo-feature-wt": { dirty: true, dirtyFiles: ["src/a.js", "?? notes.md"] },
    "/work/finddata/paas-tide-pump-wt-drive-done-feature-wt": { dirty: true, dirtyFiles: ["x.txt"] },
  };
  const inv = buildResidueInventory({
    worktrees,
    changes,
    liveChangeIds: new Set(),
    livePaths: new Set(),
    statsByPath,
  });
  assert.equal(inv.counts.scanned, 6);
  assert.equal(inv.counts.scoped, 4);
  assert.equal(inv.counts.freeze, 1); // demo-feature
  assert.equal(inv.counts.archiveRemove, 1); // done-feature
  assert.equal(inv.counts.preserve, 1); // keep-me
  assert.equal(inv.counts.skip, 1); // locked quarantine-me; merge temp is out of scope so excluded from rows
  assert.equal(inv.rows.length, 4);
  const byChange = Object.fromEntries(inv.rows.map((r) => [r.changeId ?? "none", r]));
  assert.equal(byChange["demo-feature"].action, "freeze");
  assert.equal(byChange["demo-feature"].dirtyFilesCount, 2);
  assert.equal(byChange["done-feature"].action, "archive-remove");
  assert.equal(byChange["keep-me"].action, "preserve");
  assert.equal(byChange["quarantine-me"].action, "skip");
  assert.equal(byChange["quarantine-me"].reason, "worktree_locked");
  const plan = planResidue({ worktrees, changes, statsByPath, now: 123 });
  assert.equal(plan.schema, RESIDUE_PLAN_SCHEMA);
  assert.equal(plan.generatedAt, 123);
  assert.equal(plan.counts.archiveRemove, 1);
});

test("validateResiduePlanRow fails closed on drift and only allows terminal archive-remove", () => {
  const archiveRow = { action: "archive-remove", changeId: "done", worktreePath: "/w" };
  assert.deepEqual(validateResiduePlanRow({
    planRow: archiveRow,
    freshRow: { inScope: true, action: "archive-remove", locked: false, live: false, changeId: "done", disposition: "superseded", phase: "planned" },
  }), { ok: true, reason: null });
  assert.equal(validateResiduePlanRow({ planRow: archiveRow, freshRow: null }).reason, "worktree_missing");
  assert.equal(validateResiduePlanRow({
    planRow: archiveRow,
    freshRow: { inScope: true, action: "preserve", locked: false, live: false, changeId: "done", disposition: "keep", phase: "planned" },
  }).reason, "plan_stale:preserve");
  assert.equal(validateResiduePlanRow({
    planRow: archiveRow,
    freshRow: { inScope: true, action: "archive-remove", locked: true, live: false, changeId: "done", disposition: "superseded", phase: "planned" },
  }).reason, "worktree_locked");
  assert.equal(validateResiduePlanRow({
    planRow: archiveRow,
    freshRow: { inScope: true, action: "archive-remove", locked: false, live: true, changeId: "done", disposition: "superseded", phase: "planned" },
  }).reason, "live_lane");
  assert.equal(validateResiduePlanRow({
    planRow: archiveRow,
    freshRow: { inScope: true, action: "archive-remove", locked: false, live: false, changeId: "done", disposition: "quarantine", phase: "planned" },
  }).reason, "disposition_no_longer_terminal");
  const freezeRow = { action: "freeze" };
  assert.deepEqual(validateResiduePlanRow({
    planRow: freezeRow,
    freshRow: { inScope: true, action: "freeze", locked: false, live: false, changeId: "q", disposition: "quarantine", phase: "planned" },
  }), { ok: true, reason: null });
  // opt-in merged orphan archive-remove is valid only with explicit orphan_merged plan/fresh evidence
  const orphanPlan = { action: "archive-remove", reason: "orphan_merged", changeId: null, worktreePath: "/w" };
  const orphanFresh = {
    inScope: true, action: "archive-remove", reason: "orphan_merged", locked: false, live: false,
    changeId: null, orphanMerged: true, mergedIntoMain: true, disposition: null, phase: null,
  };
  assert.deepEqual(validateResiduePlanRow({ planRow: orphanPlan, freshRow: orphanFresh }), { ok: true, reason: null });
  assert.equal(validateResiduePlanRow({
    planRow: { ...orphanPlan, reason: "unknown_change" }, freshRow: orphanFresh,
  }).reason, "unknown_change");
  assert.equal(validateResiduePlanRow({
    planRow: orphanPlan, freshRow: { ...orphanFresh, mergedIntoMain: false, orphanMerged: false },
  }).reason, "unknown_change");
  assert.equal(validateResiduePlanRow({
    planRow: orphanPlan, freshRow: { ...orphanFresh, live: true },
  }).reason, "live_lane");
});

test("buildResidueInventory supports opt-in merged orphan cleanup without weakening default skip", () => {
  const worktrees = [
    {
      path: "/srv/fake/.facet/worktrees/paas-tide/ci-red-20261223-wt",
      head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      branch: "fix/ci-red-20261223",
      detached: false, locked: false, lockReason: null, prunable: false, bare: false, isMain: false,
    },
    {
      path: "/srv/fake/.facet/worktrees/paas-tide/unmerged-orphan-wt",
      head: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      branch: "fix/unmerged-orphan",
      detached: false, locked: false, lockReason: null, prunable: false, bare: false, isMain: false,
    },
  ];
  const mergedHeads = new Set(["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]);
  const merged = buildResidueInventory({ worktrees, changes: [], mergedHeads, includeOrphanMerged: true });
  const byPath = Object.fromEntries(merged.rows.map((r) => [r.worktreePath, r]));
  assert.equal(byPath["/srv/fake/.facet/worktrees/paas-tide/ci-red-20261223-wt"].action, "archive-remove");
  assert.equal(byPath["/srv/fake/.facet/worktrees/paas-tide/ci-red-20261223-wt"].reason, "orphan_merged");
  assert.equal(byPath["/srv/fake/.facet/worktrees/paas-tide/ci-red-20261223-wt"].orphanMerged, true);
  assert.equal(byPath["/srv/fake/.facet/worktrees/paas-tide/unmerged-orphan-wt"].action, "skip");
  assert.equal(byPath["/srv/fake/.facet/worktrees/paas-tide/unmerged-orphan-wt"].reason, "unknown_change");
  assert.equal(merged.counts.mergedOrphans, 1);
  const conservative = buildResidueInventory({ worktrees, changes: [], mergedHeads, includeOrphanMerged: false });
  assert.equal(conservative.counts.archiveRemove, 0);
  assert.equal(conservative.rows.every((r) => r.action === "skip" && r.reason === "unknown_change"), true);
});