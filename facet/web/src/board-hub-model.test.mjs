// tide-board-multi-pack-hub 1.1 — board hub projection tests.
//
// The hub is a JSX view; Node can't import .tsx. The judgement lives in a
// pure .mjs model that both the view and this test import, so the spec's
// scenarios are checked by execution, not by eyeballing markup.
//
// Run: node --test facet/web/src/lib/board-hub-model.test.mjs
// Gate alias: node --test facet/web/src/board-hub-model.test.mjs (see note below)

import assert from "node:assert/strict";
import { test } from "node:test";

const {
  projectBoardHub,
  packDashboardHref,
  TIDE_HUMAN_BOARD_SOURCE,
} = await import("./lib/board-hub-model.mjs");

const packs = (...defs) =>
  defs.map(([packId, version, name, hasDashboard]) => ({
    packId,
    version,
    name,
    manifest: hasDashboard ? { dashboard: { entry: "index.html" } } : {},
  }));

test("ac-mpd-1: three installed packs with dashboards → exactly three groups", () => {
  const input = packs(
    ["alpha-pack", "1.0.0", "Alpha", true],
    ["beta-pack", "2.1.0", "Beta", true],
    ["gamma-pack", "0.3.0", "Gamma", true]
  );
  const view = projectBoardHub(input);
  assert.equal(view.packBoards.length, 3);
  assert.deepEqual(view.packBoards.map((b) => b.packId), [
    "alpha-pack",
    "beta-pack",
    "gamma-pack",
  ]);
  assert.equal(view.total, 3);
});

test("ac-mpd-1 boundary: installed-but-no-dashboard packs are excluded", () => {
  const input = packs(
    ["alpha-pack", "1.0.0", "Alpha", true],
    ["plain-pack", "1.0.0", "Plain", false],
    ["beta-pack", "2.1.0", "Beta", true]
  );
  const view = projectBoardHub(input);
  assert.deepEqual(view.packBoards.map((b) => b.packId), ["alpha-pack", "beta-pack"]);
  assert.equal(view.total, 2);
  assert.deepEqual(view.excludedPackIds, ["plain-pack"]);
});

test("ac-mpd-2: pack boards and tide human board are separate, labelled blocks", () => {
  const view = projectBoardHub(packs(["alpha-pack", "1.0.0", "Alpha", true]));
  assert.equal(view.humanBoard.source, TIDE_HUMAN_BOARD_SOURCE);
  assert.notEqual(view.humanBoard.source, view.packBoards[0].source);
  assert.equal(view.humanBoard.subViews.length, 3);
  const all = [...view.packBoards, view.humanBoard];
  assert.equal(new Set(all.map((b) => b.source)).size, all.length);
});

test("ac-mpd-3 / negative control: two packs each with a dashboard → both listed, clickable, no cross-group data", () => {
  const view = projectBoardHub(
    packs(
      ["alpha-pack", "1.0.0", "Alpha", true],
      ["beta-pack", "2.1.0", "Beta", true]
    )
  );
  assert.equal(view.packBoards.length, 2);
  const [alpha, beta] = view.packBoards;
  assert.equal(alpha.source, "alpha-pack");
  assert.equal(beta.source, "beta-pack");
  assert.equal(packDashboardHref(alpha), "/api/pack-dashboard/alpha-pack/");
  assert.equal(packDashboardHref(beta), "/api/pack-dashboard/beta-pack/");
  // Each group's payload is its own packId only — no other pack's data leaks in.
  for (const board of view.packBoards) {
    assert.deepEqual(board.contentPackIds, [board.packId]);
    const other = view.packBoards.find((b) => b !== board);
    assert.ok(!board.contentPackIds.includes(other.packId));
  }
  // A retitled tide human board is not a substitute for a pack board.
  assert.notEqual(alpha.title, view.humanBoard.title);
  assert.notEqual(beta.href, view.humanBoard.href);
  assert.ok(!view.packBoards.some((b) => b.source === TIDE_HUMAN_BOARD_SOURCE));
});

test("ac-mpd-3 lifecycle: install/uninstall reflected by re-projection, no host change", () => {
  const installed = packs(["alpha-pack", "1.0.0", "Alpha", true]);
  assert.equal(projectBoardHub(installed).total, 1);
  const afterInstall = projectBoardHub([
    ...installed,
    ...packs(["beta-pack", "2.1.0", "Beta", true]),
  ]);
  assert.deepEqual(afterInstall.packBoards.map((b) => b.packId), ["alpha-pack", "beta-pack"]);
  const afterUninstall = projectBoardHub(installed);
  assert.deepEqual(afterUninstall.packBoards.map((b) => b.packId), ["alpha-pack"]);
});

test("empty install → no pack groups, human board still present", () => {
  const view = projectBoardHub([]);
  assert.equal(view.total, 0);
  assert.deepEqual(view.packBoards, []);
  assert.equal(view.humanBoard.source, TIDE_HUMAN_BOARD_SOURCE);
});
