// Multiple dashboards per pack: validation, planning, materialization and
// route/catalog selection. Run: node --test lib/pack-dashboard-multi.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DASHBOARD_LIMITS,
  dashboardRootFor,
  findDashboardDeclaration,
  materializePackDashboards,
  normalizeDashboardDeclarations,
  planPackDashboards,
} from "./pack-dashboard-spec.js";
import { validatePackManifest } from "./pack-manifest.js";
import { packDashboardEntries } from "../facet/dashboard-catalog.js";
import { resolvePackDashboardRequest } from "../facet/pack-dashboard-routes.js";

const section = (name) => ({
  entry: "web/index.html",
  assetsDir: "web/",
  title: name,
  height: 480,
  files: { "web/index.html": `<!doctype html><title>${name}</title>` },
});
const entry = (id, name) => ({ id, ...section(name) });
const baseManifest = (extra = {}) => ({
  name: "multi-pack",
  description: "d",
  skills: [{ name: "s1", description: "x", content: "body" }],
  mcpServers: [],
  ...extra,
});

test("dashboards[] validates, plans every board, and preserves legacy dashboard", () => {
  const manifest = baseManifest({
    dashboard: section("Legacy"),
    dashboards: [entry("ops", "Ops"), entry("quality", "Quality")],
  });
  assert.deepEqual(validatePackManifest(manifest), []);
  const decls = normalizeDashboardDeclarations(manifest);
  assert.deepEqual(decls.map((d) => [d.id, d.legacy]), [["default", true], ["ops", false], ["quality", false]]);
  const plan = planPackDashboards(manifest);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.dashboards.map((d) => d.id), ["default", "ops", "quality"]);
  assert.equal(plan.dashboards.every((d) => d.ok), true);
  // Every board keeps its own title and bytes.
  assert.deepEqual(plan.dashboards.map((d) => d.title), ["Legacy", "Ops", "Quality"]);
});

test("dashboards[] alone validates and finds by id; bare lookup defaults to first", () => {
  const manifest = baseManifest({ dashboards: [entry("ops", "Ops"), entry("quality", "Quality")] });
  assert.deepEqual(validatePackManifest(manifest), []);
  assert.equal(findDashboardDeclaration(manifest, "quality").section.title, "Quality");
  assert.equal(findDashboardDeclaration(manifest).id, "ops");
});

test("duplicate ids across legacy+dashboards and inside dashboards are refused", () => {
  const legacyDup = baseManifest({ dashboard: section("L"), dashboards: [entry("default", "Dup")] });
  const errs = validatePackManifest(legacyDup);
  assert.ok(errs.some((e) => e.code === "dashboard_id_duplicate"), JSON.stringify(errs));

  const innerDup = baseManifest({ dashboards: [entry("a", "A"), entry("a", "A2")] });
  assert.ok(validatePackManifest(innerDup).some((e) => e.code === "dashboard_id_duplicate"));
});

test("bad ids and bad server-like payloads are refused", () => {
  const badId = baseManifest({ dashboards: [{ ...entry("Ops!", "Ops") }] });
  assert.ok(validatePackManifest(badId).some((e) => e.entry?.endsWith(".id")));
  const tooMany = baseManifest({
    dashboards: Array.from({ length: DASHBOARD_LIMITS.maxDashboards + 1 }, (_, i) => entry(`d${i}`, `D${i}`)),
  });
  assert.ok(validatePackManifest(tooMany).some((e) => /at most/.test(e.error)));
  const nonArray = baseManifest({ dashboards: section("Single?") });
  assert.ok(validatePackManifest(nonArray).some((e) => e.entry === "dashboards"));
  const empty = baseManifest({ dashboards: [] });
  assert.ok(validatePackManifest(empty).some((e) => /at least one/.test(e.error)));
});

test("materializePackDashboards writes each board in its own root and reconciles drops", () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-multi-"));
  try {
    const manifest = baseManifest({ dashboards: [entry("ops", "Ops"), entry("quality", "Quality")] });
    const plan = planPackDashboards(manifest);
    materializePackDashboards({ baseDir: dir, packId: "multi-pack", plans: plan.dashboards });
    assert.equal(existsSync(join(dir, "multi-pack", ".dashboards", "ops", "web", "index.html")), true);
    assert.equal(existsSync(join(dir, "multi-pack", ".dashboards", "quality", "web", "index.html")), true);
    assert.equal(readFileSync(join(dir, "multi-pack", ".dashboards", "ops", "web", "index.html"), "utf8").includes("Ops"), true);
    // Drop quality on upgrade: its tree must disappear; ops remains.
    const next = planPackDashboards(baseManifest({ dashboards: [entry("ops", "Ops v2")] }));
    materializePackDashboards({ baseDir: dir, packId: "multi-pack", plans: next.dashboards });
    assert.equal(existsSync(join(dir, "multi-pack", ".dashboards", "quality")), false);
    assert.match(readFileSync(join(dir, "multi-pack", ".dashboards", "ops", "web", "index.html"), "utf8"), /Ops v2/);
    // Remove all: root goes.
    materializePackDashboards({ baseDir: dir, packId: "multi-pack", plans: [] });
    assert.equal(existsSync(join(dir, "multi-pack")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mixed legacy + dashboards materialization does not sweep sibling boards", () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-mixed-"));
  try {
    const manifest = baseManifest({ dashboard: section("Legacy"), dashboards: [entry("ops", "Ops")] });
    const plan = planPackDashboards(manifest);
    materializePackDashboards({ baseDir: dir, packId: "multi-pack", plans: plan.dashboards });
    assert.equal(existsSync(join(dir, "multi-pack", "web", "index.html")), true);
    assert.equal(existsSync(join(dir, "multi-pack", ".dashboards", "ops", "web", "index.html")), true);
    // Upgrade legacy title only; multi board bytes stay intact.
    const next = planPackDashboards(baseManifest({ dashboard: section("Legacy v2"), dashboards: [entry("ops", "Ops")] }));
    materializePackDashboards({ baseDir: dir, packId: "multi-pack", plans: next.dashboards });
    assert.match(readFileSync(join(dir, "multi-pack", "web", "index.html"), "utf8"), /Legacy v2/);
    assert.match(readFileSync(join(dir, "multi-pack", ".dashboards", "ops", "web", "index.html"), "utf8"), /Ops/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("route resolution: legacy bare URL, id-prefixed URL and relative asset paths", () => {
  const rootDir = "/tmp/pack-dash-multi-root";
  const manifest = baseManifest({
    dashboard: section("Legacy"),
    dashboards: [entry("ops", "Ops"), entry("quality", "Quality")],
  });
  const legacy = resolvePackDashboardRequest({ manifest, urlPath: "web/index.html", rootDir, packId: "p" });
  assert.equal(legacy.ok, true);
  assert.equal(legacy.dashboardId, "default");
  assert.equal(legacy.root, dashboardRootFor(rootDir, "p"));
  assert.equal(legacy.resolved.path, "web/index.html");

  const opsRoot = resolvePackDashboardRequest({ manifest, urlPath: "ops/", rootDir, packId: "p" });
  assert.equal(opsRoot.ok, true);
  assert.equal(opsRoot.dashboardId, "ops");
  assert.equal(opsRoot.root, dashboardRootFor(rootDir, "p", "ops"));
  assert.equal(opsRoot.resolved.path, "web/index.html");

  // Relative asset inside a multi board resolves against its assetsDir.
  const opsAsset = resolvePackDashboardRequest({ manifest, urlPath: "ops/app.js", rootDir, packId: "p" });
  assert.equal(opsAsset.ok, true);
  assert.equal(opsAsset.resolved.path, "web/app.js");
  // Pack-relative form is also accepted.
  const opsPackRel = resolvePackDashboardRequest({ manifest, urlPath: "ops/web/app.js", rootDir, packId: "p" });
  assert.equal(opsPackRel.ok, true);
  assert.equal(opsPackRel.resolved.path, "web/app.js");
  // Unknown id with legacy present falls back to legacy bare path semantics:
  assert.equal(resolvePackDashboardRequest({ manifest, urlPath: "nope/web/index.html", rootDir, packId: "p" }).status, 403);
});

test("catalog emits one entry per board, groups by pack, and URLs stay distinct", () => {
  const packs = [
    {
      packId: "multi-pack",
      name: "Multi Pack",
      version: 3,
      manifest: { dashboard: section("Legacy"), dashboards: [entry("ops", "Ops"), entry("quality", "Quality")] },
    },
    { packId: "plain", name: "Plain", version: 1, manifest: {} },
  ];
  const boards = packDashboardEntries(packs);
  assert.deepEqual(boards.map((b) => b.key), [
    "pack:multi-pack",
    "pack:multi-pack:ops",
    "pack:multi-pack:quality",
  ]);
  assert.equal(boards[0].href, "/api/pack-dashboard/multi-pack/");
  assert.equal(boards[1].href, "/api/pack-dashboard/multi-pack/ops/");
  assert.equal(boards[2].href, "/api/pack-dashboard/multi-pack/quality/");
  assert.deepEqual(boards.map((b) => b.title), ["Legacy", "Ops", "Quality"]);
});
