#!/usr/bin/env node
// ── Pack Workbench model guard ───────────────────────────────────────────────
// Pure projection tests for facet/web/src/pack-workbench-model.ts:
//   · /api/dashboards + /api/mypacks → grouped pack / platform model
//   · pack-dashboard embeddability (only same-origin /api/pack-dashboard/*)
//   · hash deep links round-trip and unknown targets degrade safely
//   · sidebar search filters packs / boards without dropping a matching pack
//
//   node --test scripts/test-pack-workbench-model.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  WORKBENCH_HASH,
  boardViewId,
  boardsOf,
  buildWorkbenchModel,
  filterWorkbench,
  isEmbeddableBoard,
  packGlyph,
  packProfilesOf,
  resolveSelection,
  selectionFromHash,
  workbenchHash,
} from "../facet/web/src/pack-workbench-model.ts";

const DASHBOARDS = {
  ok: true,
  dashboards: [
    {
      key: "builtin:observability",
      id: "observability",
      dashboardId: "observability",
      title: "Observability",
      description: "Obs",
      source: "builtin",
      href: "/observability.html",
      openMode: "new-tab",
    },
    {
      key: "layer:rbac-console",
      id: "rbac-console",
      dashboardId: "rbac-console",
      title: "RBAC",
      description: "RBAC desc",
      source: "layer",
      href: "#/rbac",
      openMode: "same-tab",
      providerName: "platform",
    },
    {
      key: "pack:p2A:ops-overview",
      id: "p2A:ops-overview",
      dashboardId: "ops-overview",
      title: "运行总览",
      description: "萬星运行台 · v2",
      source: "pack",
      href: "/api/pack-dashboard/p2A/ops-overview/",
      openMode: "new-tab",
      packId: "p2A",
      packName: "萬星运行台",
      version: 2,
      height: 900,
    },
    {
      key: "pack:p2A:cost",
      id: "p2A:cost",
      dashboardId: "cost",
      title: "成本",
      description: "萬星运行台 · v2",
      source: "pack",
      href: "/api/pack-dashboard/p2A/cost/",
      openMode: "new-tab",
      packId: "p2A",
      packName: "萬星运行台",
      version: 2,
    },
    { key: "bad", source: "pack", href: "" },
  ],
  sources: ["capability_registry", "installed_packs"],
  sampledAt: 1000,
};

const MYPACKS = {
  ok: true,
  packs: [
    {
      packId: "p2A",
      name: "萬星运行台",
      version: 2,
      source: "market",
      manifest: {
        name: "萬星运行台",
        description: "只读运行台",
        skills: [{ name: "s1" }],
        agents: [{ id: "a1" }, { id: "a2" }],
        toolkits: [{ id: "t1" }],
        dashboards: [{ id: "ops-overview" }, { id: "cost" }],
      },
    },
    { packId: "other", name: "无看板 Pack", version: 1, manifest: { description: "no board" } },
  ],
  sources: ["installed_packs"],
  sampledAt: 2000,
};

test("boardsOf keeps valid builtin/layer/pack entries and drops malformed ones", () => {
  const boards = boardsOf(DASHBOARDS);
  assert.equal(boards.length, 4);
  assert.equal(boards[0].source, "builtin");
  assert.equal(boards[0].packId, null);
  assert.equal(boards[2].packId, "p2A");
  assert.equal(boards[2].height, 900);
  assert.equal(boards[2].openMode, "new-tab");
  assert.deepEqual(boardsOf(null), []);
  assert.deepEqual(boardsOf({ dashboards: "nope" }), []);
});

test("packProfilesOf reads manifest description and counts; skips duplicates", () => {
  const profiles = packProfilesOf(MYPACKS);
  assert.equal(profiles.length, 2);
  assert.equal(profiles[0].description, "只读运行台");
  assert.equal(profiles[0].skillCount, 1);
  assert.equal(profiles[0].agentCount, 2);
  assert.equal(profiles[0].toolkitCount, 1);
  assert.equal(packProfilesOf({ packs: [{ packId: "" }] }).length, 0);
});

test("buildWorkbenchModel groups pack boards with installed-pack metadata", () => {
  const model = buildWorkbenchModel(DASHBOARDS, MYPACKS);
  assert.equal(model.packs.length, 1, "only packs with dashboards appear");
  const pack = model.packs[0];
  assert.equal(pack.packId, "p2A");
  assert.equal(pack.name, "萬星运行台");
  assert.equal(pack.description, "只读运行台");
  assert.equal(pack.skillCount, 1);
  assert.equal(pack.boards.length, 2);
  assert.equal(pack.boards[0].title, "运行总览");
  assert.equal(model.platform.length, 2);
  assert.deepEqual(model.sources, ["capability_registry", "installed_packs"]);
  assert.equal(model.sampledAt, 2000);
  assert.equal(model.packWarning, null);
});

test("buildWorkbenchModel keeps boards when mypacks is unavailable and reports a warning", () => {
  const model = buildWorkbenchModel(DASHBOARDS, {
    ok: false,
    error: { reason: "installed_packs_unreadable" },
  });
  assert.equal(model.packs.length, 1);
  assert.equal(model.packs[0].name, "萬星运行台", "falls back to board.packName");
  assert.equal(model.packs[0].description, null);
  assert.equal(model.packWarning, "installed_packs_unreadable");
});

test("isEmbeddableBoard embeds only same-origin pack dashboards", () => {
  const model = buildWorkbenchModel(DASHBOARDS, MYPACKS);
  assert.equal(isEmbeddableBoard(model.packs[0].boards[0]), true);
  assert.equal(isEmbeddableBoard(model.platform[0]), false, "builtin is a launch surface");
  assert.equal(isEmbeddableBoard(model.platform[1]), false, "layer same-tab route is not iframed");
  assert.equal(
    isEmbeddableBoard({ ...model.packs[0].boards[0], href: "https://example.com/dashboard" }),
    false,
  );
});

test("boardViewId keeps legacy default and normalizes declared ids", () => {
  const model = buildWorkbenchModel(DASHBOARDS, MYPACKS);
  assert.equal(boardViewId(model.packs[0].boards[0]), "ops-overview");
  assert.equal(boardViewId({ ...model.packs[0].boards[0], dashboardId: null, legacy: true }), "default");
  assert.equal(boardViewId({ ...model.packs[0].boards[0], dashboardId: null, legacy: false }), "p2A:ops-overview");
});

test("selection hashes round-trip for home / pack board / overview / platform", () => {
  const selections = [
    { kind: "home" },
    { kind: "pack", packId: "p2A", view: { boardId: "ops-overview" } },
    { kind: "pack", packId: "p2A", view: "overview" },
    { kind: "pack", packId: "p2A", view: null },
    { kind: "platform", key: "layer:rbac-console" },
  ];
  for (const selection of selections) {
    const hash = workbenchHash(selection);
    assert.ok(hash.startsWith(`${WORKBENCH_HASH}?`), hash);
    assert.deepEqual(selectionFromHash(hash), selection);
  }
  assert.equal(selectionFromHash("#/dashboards"), null);
  assert.deepEqual(selectionFromHash("#/dashboards?pack=p2A&board=overview"), {
    kind: "pack",
    packId: "p2A",
    view: { boardId: "overview" },
  });
  assert.equal(selectionFromHash("#/other?pack=p2A"), null);
});

test("resolveSelection degrades unknown targets instead of blanking", () => {
  const model = buildWorkbenchModel(DASHBOARDS, MYPACKS);
  assert.deepEqual(resolveSelection(null, model), {
    kind: "pack",
    packId: "p2A",
    view: { boardId: "ops-overview" },
  });
  assert.deepEqual(resolveSelection({ kind: "pack", packId: "p2A", view: { boardId: "missing" } }, model), {
    kind: "pack",
    packId: "p2A",
    view: { boardId: "ops-overview" },
  });
  assert.deepEqual(resolveSelection({ kind: "pack", packId: "gone", view: null }, model), {
    kind: "pack",
    packId: "p2A",
    view: { boardId: "ops-overview" },
  });
  assert.deepEqual(resolveSelection({ kind: "pack", packId: "p2A", view: "overview" }, model), {
    kind: "pack",
    packId: "p2A",
    view: "overview",
  });
  assert.deepEqual(resolveSelection({ kind: "platform", key: "missing" }, model), {
    kind: "pack",
    packId: "p2A",
    view: { boardId: "ops-overview" },
  });
  assert.deepEqual(resolveSelection({ kind: "home" }, model), { kind: "home" });

  const noPacks = buildWorkbenchModel({ dashboards: DASHBOARDS.dashboards.filter((b) => b.source !== "pack") }, null);
  assert.deepEqual(resolveSelection(null, noPacks), { kind: "platform", key: "builtin:observability" });
  assert.deepEqual(resolveSelection(null, { packs: [], platform: [], sources: [], sampledAt: null, packWarning: null }), {
    kind: "home",
  });
});

test("filterWorkbench narrows packs/boards and keeps a pack-name match whole", () => {
  const model = buildWorkbenchModel(DASHBOARDS, MYPACKS);
  assert.equal(filterWorkbench(model, ""), model, "empty query returns the same model reference");
  assert.equal(filterWorkbench(model, "   "), model);

  const byPack = filterWorkbench(model, "萬星运行台");
  assert.equal(byPack.packs.length, 1);
  assert.equal(byPack.packs[0].boards.length, 2, "pack-name hit keeps all its views");
  assert.equal(byPack.platform.length, 0);

  const byBoard = filterWorkbench(model, "成本");
  assert.equal(byBoard.packs.length, 1);
  assert.equal(byBoard.packs[0].boards.length, 1);
  assert.equal(byBoard.packs[0].boards[0].dashboardId, "cost");

  const byPlatform = filterWorkbench(model, "rbac");
  assert.equal(byPlatform.packs.length, 0);
  assert.equal(byPlatform.platform.length, 1);
  assert.equal(byPlatform.platform[0].key, "layer:rbac-console");

  const none = filterWorkbench(model, "zzz-no-match");
  assert.equal(none.packs.length, 0);
  assert.equal(none.platform.length, 0);
});

test("packGlyph returns one CJK glyph or two Latin initials", () => {
  assert.equal(packGlyph("萬星运行台"), "萬");
  assert.equal(packGlyph("wanxing"), "WA");
  assert.equal(packGlyph("  "), "P");
});