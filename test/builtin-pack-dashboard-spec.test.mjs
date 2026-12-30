// add-dashboard-spec-migration: 生成器产出 workbench-spec/1，清单与磁盘一致，目录带 digest + 来源。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateWorkbenchSpec, workbenchSpecDigest } from "../packages/facet-components/src/workbench/spec.mjs";
import { buildCapabilityRegistry } from "../facet/capability-registry.js";
import { specFields } from "../lib/dashboard-spec.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKS = path.join(ROOT, "packs");
const generated = fs
  .readdirSync(PACKS)
  .filter((id) => fs.existsSync(path.join(PACKS, id, "dashboard", "web", "spec.json")))
  .sort();

test("至少 20 个内置包的 pack-overview 看板由 spec 生成", () => {
  assert.ok(generated.length >= 20, `only ${generated.length} generated specs`);
});

test("每个生成的 spec 过 workbench-spec/1 校验，且清单内嵌副本与磁盘逐字节一致", () => {
  for (const id of generated) {
    const dir = path.join(PACKS, id);
    const specPath = path.join(dir, "dashboard", "web", "spec.json");
    const text = fs.readFileSync(specPath, "utf8");
    const spec = JSON.parse(text);
    const result = validateWorkbenchSpec(spec);
    assert.equal(result.ok, true, `${id}: ${JSON.stringify(result.errors)}`);
    assert.equal(spec.schema, "workbench-spec/1");
    assert.equal(spec.id, "pack-overview");
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    const entry = manifest.dashboards?.[0];
    assert.equal(entry.id, "pack-overview");
    assert.equal(entry.files["web/spec.json"], text, `${id}: manifest embedded spec drifted from disk`);
    const html = entry.files["web/index.html"];
    assert.equal(entry.files["web/index.html"], fs.readFileSync(path.join(dir, "dashboard", "web", "index.html"), "utf8"));
    assert.doesNotMatch(html, /<script|fetch\(|XMLHttpRequest/i, `${id}: preview must be static`);
  }
});

test("注册表：生成的 pack 看板 renderMode=workbench、带 digest、来源 pack，且 digest 与 spec 一致", () => {
  const packs = generated.slice(0, 5).map((packId) => ({
    packId,
    name: packId,
    manifest: JSON.parse(fs.readFileSync(path.join(PACKS, packId, "manifest.json"), "utf8")),
  }));
  const registry = buildCapabilityRegistry({ builtins: [], packs });
  const boards = registry.capabilities.dashboards.filter((d) => d.source === "pack" && d.renderMode === "workbench");
  assert.equal(boards.length, packs.length);
  for (const board of boards) {
    assert.equal(board.source, "pack");
    assert.equal(board.legacy, false);
    assert.match(board.specDigest, /^wspec_[0-9a-f]{8}$/);
    assert.equal(board.specDigest, workbenchSpecDigest(board.spec));
  }
});

test("非法 workbench spec 不降级为半成品：renderMode=href + specErrors，legacy=false", () => {
  const bad = specFields({ spec: { schema: "workbench-spec/1", id: "x", title: "X", surface: "dashboard", groups: [{ id: "g", widgets: [{ id: "w", type: "table" }] }] } });
  assert.equal(bad.renderMode, "href");
  assert.equal(bad.spec, null);
  assert.equal(bad.legacy, false);
  assert.ok(bad.specErrors.some((e) => e.code === "WIDGET_ABILITY_REQUIRED"));
});

test("无 spec 的旧看板如实标 legacy", () => {
  const legacy = specFields({ href: "/x.html", legacy: true });
  assert.equal(legacy.renderMode, "href");
  assert.equal(legacy.legacy, true);
  assert.equal(legacy.specDigest, null);
});
