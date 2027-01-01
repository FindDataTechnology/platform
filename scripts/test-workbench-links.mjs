#!/usr/bin/env node
// Workbench route adapter tests: FACET hash targets → Base path routes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readWorkbenchSelection, workbenchLink } from "../packages/core/src/shared/components/workbench/workbench-links.ts";

test("hash mode keeps FACET links untouched", () => {
  assert.equal(workbenchLink("#/dashboards?pack=ciyuan&board=pack-overview", "hash"), "#/dashboards?pack=ciyuan&board=pack-overview");
  assert.equal(workbenchLink("/api/pack-dashboard/ciyuan/pack-overview/", "hash"), "/api/pack-dashboard/ciyuan/pack-overview/");
});

test("path mode maps FACET hash targets to Base routes", () => {
  assert.equal(workbenchLink("#/dashboards", "path"), "/dashboards");
  assert.equal(workbenchLink("#/dashboards?pack=ciyuan&board=pack-overview", "path"), "/dashboards?pack=ciyuan&board=pack-overview");
  assert.equal(workbenchLink("#/dashboards/builtin%3Aobservability", "path"), "/dashboards/builtin%3Aobservability");
  assert.equal(workbenchLink("#/packs", "path"), "/packs");
  assert.equal(workbenchLink("#/packs?view=mine", "path"), "/packs?view=mine");
  assert.equal(workbenchLink("#/packs/ciyuan", "path"), "/agents/ciyuan");
  assert.equal(workbenchLink("#/tide", "path"), "/tide");
  assert.equal(workbenchLink("#/tide?view=stories", "path"), "/tide?view=stories");
  assert.equal(workbenchLink("#/abilities/board", "path"), "/abilities/board");
  assert.equal(workbenchLink("#/workbench", "path"), "/workbench");
  // Non-FACET targets stay as-is (proxy URLs, external URLs).
  assert.equal(workbenchLink("/api/pack-dashboard/ciyuan/pack-overview/", "path"), "/api/pack-dashboard/ciyuan/pack-overview/");
  assert.equal(workbenchLink("https://example.com/x", "path"), "https://example.com/x");
});

test("path selection reads /dashboards?query; hash mode reads #/dashboards?query", () => {
  assert.deepEqual(readWorkbenchSelection("path", "", "/dashboards", "?pack=ciyuan&board=pack-overview"), {
    kind: "pack",
    packId: "ciyuan",
    view: { boardId: "pack-overview" },
  });
  assert.deepEqual(readWorkbenchSelection("path", "", "/dashboards", "?home=1"), { kind: "home" });
  assert.equal(readWorkbenchSelection("path", "", "/tide", "?view=stories"), null);
  assert.deepEqual(readWorkbenchSelection("hash", "#/dashboards?pack=ciyuan&tab=overview", "/", ""), {
    kind: "pack",
    packId: "ciyuan",
    view: "overview",
  });
});
