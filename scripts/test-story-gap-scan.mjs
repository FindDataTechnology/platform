// ── test-story-gap-scan: tests for story-gap-scan pure functions + loaders ────
//
// ACCEPTANCE: node --test scripts/test-story-gap-scan.mjs (rc=0)
// Spec: openspec/changes/add-story-gap-dispatch/specs/tide-story-gap-dispatch/spec.md
// Covers: ready-without-carrier → gap; carriers (pass/fail/unknown) → no gap;
// draft → no gap; claims deducted; loader end-to-end on a temp repo.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  storyGapScan,
  claimedStoriesFromPlans,
  shouldWriteStoryGapEvent,
  livePoolChangeIds,
  loadBlueprintStories,
  loadInFlightPlans,
  runStoryGapScan,
} from "./lib/story-gap-scan.mjs";

const story = (overrides = {}) => ({
  id: "us-a",
  status: "ready",
  links: { changes: [] },
  ...overrides,
});

describe("storyGapScan", () => {
  it("ready story with no linked change in the pool is a gap (载体消失)", () => {
    const stories = [
      story({ id: "us-a", links: { changes: [] } }),
      story({ id: "us-b", links: { changes: ["c-gone"] } }),
    ];
    const { gaps, total } = storyGapScan({ stories, changes: [] });
    assert.equal(total, 2);
    assert.deepEqual(gaps.map((g) => g.storyId), ["us-a", "us-b"]);
    assert.deepEqual(gaps[1].linkedChanges, ["c-gone"]);
  });

  it("negative: every linked change in the pool with gate pass → no gaps", () => {
    const stories = [
      story({ id: "us-a", links: { changes: ["c1"] } }),
      story({ id: "us-b", links: { changes: ["c2"] } }),
    ];
    const changes = [
      { changeId: "c1", gateVerdict: "pass" },
      { changeId: "c2", gateVerdict: "pass" },
    ];
    assert.deepEqual(storyGapScan({ stories, changes }).gaps, []);
  });

  it("negative: every story blocked (linked change failed) → no gaps", () => {
    const stories = [story({ id: "us-a", links: { changes: ["c1"] } })];
    const changes = [{ changeId: "c1", gateVerdict: "fail" }];
    assert.deepEqual(storyGapScan({ stories, changes }).gaps, []);
  });

  it("negative: every story draft → no gaps", () => {
    const stories = [
      story({ id: "us-a", status: "draft" }),
      story({ id: "us-b", status: "draft", links: { changes: ["c-gone"] } }),
    ];
    assert.deepEqual(storyGapScan({ stories, changes: [] }).gaps, []);
  });

  it("carrier presence beats gate result: unknown-verdict change is still a carrier", () => {
    const stories = [story({ id: "us-a", links: { changes: ["c1"] } })];
    const changes = [{ changeId: "c1", gateVerdict: "unknown" }];
    // storyVerdict says ready (unjudged), but the carrier test keeps it out (D2).
    assert.deepEqual(storyGapScan({ stories, changes }).gaps, []);
  });

  it("one of two linked changes in the pool is enough — no gap", () => {
    const stories = [story({ id: "us-a", links: { changes: ["c-present", "c-gone"] } })];
    const changes = [{ changeId: "c-present", gateVerdict: "unknown" }];
    assert.deepEqual(storyGapScan({ stories, changes }).gaps, []);
  });

  it("malformed entries (no id) are skipped, not suggested", () => {
    const { gaps, total } = storyGapScan({ stories: [{ status: "ready" }, story({ id: "us-a" })], changes: [] });
    assert.deepEqual(gaps.map((g) => g.storyId), ["us-a"]);
    assert.equal(total, 2);
  });

  it("carries the story's file for the human-readable suggestion line", () => {
    const stories = [story({ id: "us-a", file: "product-blueprints/bench.yaml" })];
    assert.equal(storyGapScan({ stories, changes: [] }).gaps[0].file, "product-blueprints/bench.yaml");
  });
});

describe("claimedStoriesFromPlans", () => {
  it("collects and dedupes story ids from every plan", () => {
    const claimed = claimedStoriesFromPlans({
      plans: [
        { changeId: "a", files: ["product-blueprints/x.yaml"], stories: ["us-x"] },
        { changeId: "b", files: [], stories: ["us-x", "us-y"] },
      ],
    });
    assert.deepEqual([...claimed].sort(), ["us-x", "us-y"]);
  });

  it("no plans → empty set", () => {
    assert.equal(claimedStoriesFromPlans({ plans: [] }).size, 0);
  });
});

describe("shouldWriteStoryGapEvent", () => {
  it("empty gaps never write, even when the last event had gaps (B1 regression)", () => {
    assert.equal(shouldWriteStoryGapEvent({ gapIds: [], prevGaps: ["us-a"] }), false);
  });

  it("unchanged gaps never write (idempotence)", () => {
    assert.equal(shouldWriteStoryGapEvent({ gapIds: ["us-a", "us-b"], prevGaps: ["us-a", "us-b"] }), false);
  });

  it("reordered gaps are the same list — no write (readdir order is not stable)", () => {
    assert.equal(shouldWriteStoryGapEvent({ gapIds: ["us-b", "us-a"], prevGaps: ["us-a", "us-b"] }), false);
  });

  it("changed gaps write", () => {
    assert.equal(shouldWriteStoryGapEvent({ gapIds: ["us-a", "us-c"], prevGaps: ["us-a", "us-b"] }), true);
  });

  it("first non-empty gaps write when no previous event", () => {
    assert.equal(shouldWriteStoryGapEvent({ gapIds: ["us-a"], prevGaps: [] }), true);
  });
});

describe("livePoolChangeIds (archive filter, review 2.1-r2 S2)", () => {
  // Fixture is the repo's REAL collision pair (both live under
  // openspec/changes/archive as 2026-*-<id>): an endsWith(`-${id}`) rule drops
  // the short id along with the long one and reports its stories as gaps.
  const archives = ["2026-07-13-adopt-facet-work-route"];

  it("keeps a live change whose id is a suffix of an archived id", () => {
    const ids = livePoolChangeIds({
      changeIds: ["facet-work-route", "adopt-facet-work-route"],
      archiveDirNames: archives,
    });
    assert.deepEqual(ids, ["facet-work-route"]);
  });

  it("drops the archived change itself (archive keeps its ledger rows)", () => {
    const ids = livePoolChangeIds({ changeIds: ["adopt-facet-work-route"], archiveDirNames: archives });
    assert.deepEqual(ids, []);
  });

  it("blank/missing input yields an empty pool, never a crash", () => {
    assert.deepEqual(livePoolChangeIds({ changeIds: ["", null], archiveDirNames: [] }), []);
    assert.deepEqual(livePoolChangeIds({}), []);
  });
});

describe("loadInFlightPlans edge shapes (branch pins)", () => {
  let repo = "";
  before(() => {
    repo = mkdtempSync(path.join(tmpdir(), "story-gap-edge-"));
    mkdirSync(path.join(repo, "openspec", "changes", "c-legacy"), { recursive: true });
    mkdirSync(path.join(repo, "openspec", "changes", "c-glob"), { recursive: true });
    // Legacy singular `task:` key (loadInFlightPlans accepts both shapes).
    writeFileSync(
      path.join(repo, "openspec", "changes", "c-legacy", "tasks.yaml"),
      'task:\n  - id: "1.1"\n    files:\n      - product-blueprints/alpha.yaml\n',
    );
    // Glob entry must NOT claim a blueprint it does not name exactly.
    writeFileSync(
      path.join(repo, "openspec", "changes", "c-glob", "tasks.yaml"),
      'tasks:\n  - id: "1.1"\n    files:\n      - product-blueprints/*.yaml\n',
    );
  });
  after(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
    repo = "";
  });

  const stories = [{ id: "us-a", file: "product-blueprints/alpha.yaml" }];

  it("legacy singular `task:` key still claims its whitelisted blueprint", () => {
    const plans = loadInFlightPlans({ repoRoot: repo, stories });
    const legacy = plans.find((p) => p.changeId === "c-legacy");
    assert.deepEqual(legacy.stories, ["us-a"]);
  });

  it("a glob whitelist entry does not claim blueprint stories (exact path only)", () => {
    const plans = loadInFlightPlans({ repoRoot: repo, stories });
    const glob = plans.find((p) => p.changeId === "c-glob");
    assert.deepEqual(glob.stories, []);
  });

  it("missing product-blueprints/ and openspec/changes/ yield empty results, no crash", () => {
    const bare = mkdtempSync(path.join(tmpdir(), "story-gap-bare-"));
    try {
      assert.deepEqual(loadBlueprintStories({ repoRoot: bare }), []);
      assert.deepEqual(loadInFlightPlans({ repoRoot: bare }), []);
      assert.deepEqual(runStoryGapScan({ repoRoot: bare, changeIds: ["c1"] }), { gaps: [], total: 0, claimed: [] });
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});

describe("loader fault tolerance (warn-not-crash branch pins)", () => {
  let repo = "";
  before(() => {
    repo = mkdtempSync(path.join(tmpdir(), "story-gap-fault-"));
    mkdirSync(path.join(repo, "product-blueprints"), { recursive: true });
    mkdirSync(path.join(repo, "openspec", "changes", "c-bad-yaml"), { recursive: true });
    mkdirSync(path.join(repo, "openspec", "changes", "c-bad-proposal"), { recursive: true });
    // Non-object user_stories entries are skipped; the object entry survives.
    writeFileSync(
      path.join(repo, "product-blueprints", "alpha.yaml"),
      "user_stories:\n  - id: us-a\n    status: ready\n  - 5\n  - null\n",
    );
    // Unparseable tasks.yaml → warn, plan survives with no files.
    writeFileSync(path.join(repo, "openspec", "changes", "c-bad-yaml", "tasks.yaml"), "tasks: [unclosed\n");
    // proposal.md that cannot be read (EISDIR) → warn, tasks.yaml claims survive.
    mkdirSync(path.join(repo, "openspec", "changes", "c-bad-proposal", "proposal.md"));
    writeFileSync(
      path.join(repo, "openspec", "changes", "c-bad-proposal", "tasks.yaml"),
      'tasks:\n  - id: "1.1"\n    files:\n      - product-blueprints/alpha.yaml\n',
    );
    // A stray FILE under openspec/changes is not a change directory.
    writeFileSync(path.join(repo, "openspec", "changes", "STRAY.md"), "not a change\n");
  });
  after(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
    repo = "";
  });

  it("non-object user_stories entries are skipped, object entries kept", () => {
    const stories = loadBlueprintStories({ repoRoot: repo });
    assert.deepEqual(stories, [{ id: "us-a", status: "ready", file: "product-blueprints/alpha.yaml" }]);
  });

  it("unparseable tasks.yaml warns and yields an empty whitelist, plan still listed", () => {
    const plans = loadInFlightPlans({ repoRoot: repo });
    assert.deepEqual(plans.find((p) => p.changeId === "c-bad-yaml"), {
      changeId: "c-bad-yaml",
      files: [],
      stories: [],
    });
  });

  it("unreadable proposal.md does not drop the tasks.yaml claims", () => {
    const stories = loadBlueprintStories({ repoRoot: repo });
    const plans = loadInFlightPlans({ repoRoot: repo, stories });
    assert.deepEqual(plans.find((p) => p.changeId === "c-bad-proposal").stories, ["us-a"]);
  });

  it("a stray file under openspec/changes is not treated as a change", () => {
    const plans = loadInFlightPlans({ repoRoot: repo });
    assert.equal(plans.some((p) => p.changeId === "STRAY.md"), false);
  });

  it("defaults: no args yield empty, non-array input never walks undefined", () => {
    assert.deepEqual(storyGapScan(), { gaps: [], total: 0 });
    assert.deepEqual(storyGapScan({ stories: "nope", changes: null }), { gaps: [], total: 0 });
    assert.equal(shouldWriteStoryGapEvent(), false);
  });
});

describe("claimedStoriesFromPlans blank ids", () => {
  it("blank and non-string ids are ignored, not added as claims", () => {
    const claimed = claimedStoriesFromPlans({ plans: [{ stories: ["  ", null, undefined, " us-a ", "us-a"] }] });
    assert.deepEqual([...claimed], ["us-a"]);
  });
});

describe("loaders + runStoryGapScan (temp repo)", () => {
  let testRepo = "";

  before(() => {
    testRepo = mkdtempSync(path.join(tmpdir(), "story-gap-scan-"));
    mkdirSync(path.join(testRepo, "product-blueprints"), { recursive: true });
    mkdirSync(path.join(testRepo, "openspec", "changes", "claim-bp"), { recursive: true });
    mkdirSync(path.join(testRepo, "openspec", "changes", "claim-decl"), { recursive: true });
    mkdirSync(path.join(testRepo, "openspec", "changes", "archive", "old-change"), { recursive: true });

    writeFileSync(
      path.join(testRepo, "product-blueprints", "alpha.yaml"),
      "user_stories:\n  - id: us-claimed-by-bp-file\n    status: ready\n",
    );
    writeFileSync(
      path.join(testRepo, "product-blueprints", "beta.yaml"),
      "user_stories:\n  - id: us-claimed-by-decl\n    status: ready\n",
    );
    writeFileSync(
      path.join(testRepo, "product-blueprints", "gamma.yaml"),
      [
        "user_stories:",
        "  - id: us-real-gap",
        "    status: ready",
        "  - id: us-carried",
        "    status: ready",
        "    links:",
        "      changes: [c-in-pool]",
        "  - id: us-draft",
        "    status: draft",
        "",
      ].join("\n"),
    );

    // Whitelist names a whole blueprint → its stories are claimed.
    writeFileSync(
      path.join(testRepo, "openspec", "changes", "claim-bp", "tasks.yaml"),
      'tasks:\n  - id: "1.1"\n    kind: implement\n    files:\n      - product-blueprints/alpha.yaml\n',
    );
    // Proposal declaration claims a story; no data files in the whitelist.
    writeFileSync(
      path.join(testRepo, "openspec", "changes", "claim-decl", "proposal.md"),
      "---\nstories: [us-claimed-by-decl]\n---\n# Proposal\n",
    );
    // Archived change claims nothing.
    writeFileSync(
      path.join(testRepo, "openspec", "changes", "archive", "old-change", "tasks.yaml"),
      'tasks:\n  - id: "1.1"\n    kind: implement\n    files:\n      - product-blueprints/gamma.yaml\n',
    );
  });

  after(() => {
    if (testRepo) rmSync(testRepo, { recursive: true, force: true });
    testRepo = "";
  });

  it("loads stories tagged with their blueprint file", () => {
    const stories = loadBlueprintStories({ repoRoot: testRepo });
    assert.equal(stories.length, 5);
    const ghost = stories.find((s) => s.id === "us-real-gap");
    assert.equal(ghost.file, "product-blueprints/gamma.yaml");
  });

  it("deducts claimed stories and pool carriers, leaves the real gap", () => {
    const scan = runStoryGapScan({ repoRoot: testRepo, changeIds: ["c-in-pool"] });
    assert.equal(scan.total, 5);
    assert.deepEqual(scan.gaps.map((g) => g.storyId), ["us-real-gap"]);
    assert.deepEqual(scan.claimed, ["us-claimed-by-bp-file", "us-claimed-by-decl"]);
  });

  it("unreadable blueprint file is skipped with a warning, not treated as no carrier", () => {
    const broken = mkdtempSync(path.join(tmpdir(), "story-gap-broken-"));
    try {
      mkdirSync(path.join(broken, "product-blueprints"), { recursive: true });
      writeFileSync(path.join(broken, "product-blueprints", "bad.yaml"), "user_stories: [unclosed\n");
      const stories = loadBlueprintStories({ repoRoot: broken });
      assert.deepEqual(stories, []);
      assert.deepEqual(runStoryGapScan({ repoRoot: broken, changeIds: [] }).gaps, []);
    } finally {
      rmSync(broken, { recursive: true, force: true });
    }
  });
});
