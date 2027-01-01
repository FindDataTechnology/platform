// add-dashboard-spec-migration: 装/卸 pack 时 spec 随 pack 出现 / 消失（沿用 pack-dashboard 物化与 404 语义）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planPackDashboards, materializePackDashboards, removeDashboardAssets, dashboardRootFor, DASHBOARD_STORE_SUBDIR } from "../lib/pack-dashboard-spec.js";
import { buildCapabilityRegistry } from "../facet/capability-registry.js";

const SPEC = { schema: "workbench-spec/1", id: "pack-overview", surface: "dashboard", title: "Demo", groups: [{ id: "g", widgets: [{ id: "t", type: "text", static: true, text: "hi" }] }] };

function manifest() {
  return {
    id: "demo-pack",
    name: "Demo",
    dashboards: [
      {
        id: "pack-overview",
        entry: "web/index.html",
        assetsDir: "web/",
        title: "Demo · 管理看板",
        height: 900,
        files: {
          "web/index.html": "<!doctype html><html><body><p>preview</p></body></html>",
          "web/spec.json": JSON.stringify(SPEC, null, 2) + "\n",
        },
      },
    ],
  };
}

test("装 pack：物化 web/spec.json 与 preview；注册表出现带 digest 的 workbench 看板", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pack-dash-"));
  const plan = planPackDashboards(manifest());
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  const landed = materializePackDashboards({ baseDir: base, packId: "demo-pack", plans: plan.dashboards });
  assert.ok(landed.length === 1);
  const root = dashboardRootFor(base, "demo-pack");
  const materialized = fs.readdirSync(root, { recursive: true }).map(String);
  const specFile = materialized.find((p) => p.endsWith("spec.json"));
  assert.ok(specFile, `spec.json not materialized under ${root}: ${materialized.join(", ")}`);
  assert.ok(materialized.some((p) => p.endsWith("index.html")), `preview html not materialized: ${materialized.join(", ")}`);
  const registry = buildCapabilityRegistry({ builtins: [], packs: [{ packId: "demo-pack", name: "Demo", manifest: manifest() }] });
  const board = registry.capabilities.dashboards.find((d) => d.key === "pack:demo-pack:pack-overview");
  assert.ok(board);
  assert.equal(board.renderMode, "workbench");
  assert.equal(board.legacy, false);
  assert.match(board.specDigest, /^wspec_[0-9a-f]{8}$/);
  assert.equal(board.href, "/api/pack-dashboard/demo-pack/pack-overview/");
});

test("卸 pack：物化目录删除，注册表里该看板消失（入口 404 语义）", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pack-dash-"));
  const plan = planPackDashboards(manifest());
  materializePackDashboards({ baseDir: base, packId: "demo-pack", plans: plan.dashboards });
  const root = dashboardRootFor(base, "demo-pack");
  assert.ok(fs.existsSync(root));
  removeDashboardAssets(root);
  assert.equal(fs.existsSync(root), false);
  const registry = buildCapabilityRegistry({ builtins: [], packs: [] });
  assert.equal(registry.capabilities.dashboards.some((d) => d.key === "pack:demo-pack:pack-overview"), false);
});

test("存储子目录常量保持 pack-dashboards", () => {
  assert.equal(DASHBOARD_STORE_SUBDIR, "pack-dashboards");
});
