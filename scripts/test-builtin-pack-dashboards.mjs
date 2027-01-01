import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKS_DIR = path.join(ROOT, "packs");
const manifests = fs
  .readdirSync(PACKS_DIR)
  .filter((dir) => fs.existsSync(path.join(PACKS_DIR, dir, "manifest.json")))
  .sort();

test("every bundled builtin pack declares a usable management dashboard", () => {
  assert.ok(manifests.length >= 20, `expected bundled builtin packs, got ${manifests.length}`);
  for (const dir of manifests) {
    const packDir = path.join(PACKS_DIR, dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(packDir, "manifest.json"), "utf8"));
    assert.ok(
      Array.isArray(manifest.dashboards) && manifest.dashboards.length > 0,
      `${dir} must declare dashboards[] so Pack Workbench does not hide it after install`
    );
    const board = manifest.dashboards[0];
    assert.equal(typeof board.id, "string");
    assert.ok(board.id.trim());
    assert.equal(typeof board.title, "string");
    assert.ok(board.title.trim());
    assert.ok(board.files && typeof board.files === "object");
    assert.ok(
      typeof board.entry === "string" && Object.hasOwn(board.files, board.entry),
      `${dir} dashboard entry ${board.entry} must be present in embedded files`
    );
    const html = board.files[board.entry];
    assert.ok(typeof html === "string" && html.includes("<html"), `${dir} dashboard must embed HTML`);
    assert.ok(html.includes(manifest.name ?? board.title), `${dir} dashboard must render pack name`);
    const disk = path.join(packDir, "dashboard", board.entry);
    // Only the generator-produced overviews (those embedding web/spec.json) are
    // static previews; a hand-written pack-overview (e.g. ciyuan) stays custom.
    if (board.id === "pack-overview" && Object.hasOwn(board.files, "web/spec.json")) {
      assert.ok(fs.existsSync(disk), `${dir} generated dashboard source file missing at ${disk}`);
      // add-dashboard-spec-migration: the generated overview is now a static
      // preview (facet:static-preview) carrying no script/fetch; its executable
      // face is the embedded workbench-spec/1 (web/spec.json), validated by
      // test/builtin-pack-dashboard-spec.test.mjs.
      assert.ok(html.includes("facet:static-preview"), `${dir} generated dashboard must declare the static preview contract`);
      assert.ok(!/<script|fetch\(|XMLHttpRequest/i.test(html), `${dir} static preview must not ship scripts or data requests`);
      assert.ok(typeof board.files["web/spec.json"] === "string", `${dir} generated dashboard must embed web/spec.json`);
    }
    if (fs.existsSync(disk)) {
      assert.equal(fs.readFileSync(disk, "utf8"), html, `${dir} embedded dashboard differs from disk file`);
    }
  }
});