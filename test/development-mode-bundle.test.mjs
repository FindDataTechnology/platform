import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listDevModes, loadDevModeSnapshot } from "../lib/development-modes.js";
import { modeMain } from "../facet/cli/mode-commands.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function callMode(argv) {
  const out = [];
  const errs = [];
  const code = await modeMain(argv, { log: (line) => out.push(line), logError: (line) => errs.push(line) });
  return { code, out: out.map((line) => JSON.parse(line)), errs: errs.map((line) => JSON.parse(line)) };
}

test("mode export/import round-trips a shareable bundle with materials and rejects unsafe paths", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-mode-bundle-"));
  try {
    const bundleFile = path.join(tmp, "out", "fast-sprint.tide-mode.json");
    const exported = await callMode(["export", "fast-sprint", "--repo", REPO_ROOT, "--out", bundleFile]);
    assert.equal(exported.code, 0, JSON.stringify(exported));
    assert.equal(exported.out[0].schema, "tide-development-mode-bundle/1");
    assert.equal(exported.out[0].fileCount, 4);
    const bundle = JSON.parse(fs.readFileSync(bundleFile, "utf8"));
    assert.equal(bundle.schema, "tide-development-mode-bundle/1");
    assert.equal(bundle.modeId, "fast-sprint");
    assert.ok(bundle.files["mode.json"]);
    assert.ok(bundle.files["materials/story-sprint-guide.md"]);
    assert.ok(bundle.files["evaluation.json"]);
    assert.equal(bundle.references.documents.length, 2);

    const modesDir = path.join(tmp, "modes");
    const imported = await callMode(["import", bundleFile, "--id", "fast-copy", "--repo", REPO_ROOT, "--dir", modesDir]);
    assert.equal(imported.code, 0, JSON.stringify(imported));
    assert.equal(imported.out[0].id, "fast-copy");
    assert.equal(imported.out[0].fileCount, 4);
    const snapshot = loadDevModeSnapshot("fast-copy", { repoRoot: REPO_ROOT, dir: modesDir });
    assert.equal(snapshot.id, "fast-copy");
    assert.equal(snapshot.materials.length, 2);
    const listed = listDevModes({ repoRoot: REPO_ROOT, dir: modesDir });
    assert.ok(listed.modes.some((m) => m.id === "fast-copy" && m.ok));

    const duplicate = await callMode(["import", bundleFile, "--id", "fast-copy", "--repo", REPO_ROOT, "--dir", modesDir]);
    assert.notEqual(duplicate.code, 0);
    assert.equal(duplicate.errs[0].error.code, "DEV_MODE_EXISTS");
    const replaced = await callMode(["import", bundleFile, "--id", "fast-copy", "--force", "--repo", REPO_ROOT, "--dir", modesDir]);
    assert.equal(replaced.code, 0, JSON.stringify(replaced));

    const unsafeFile = path.join(tmp, "unsafe.tide-mode.json");
    fs.writeFileSync(unsafeFile, JSON.stringify({
      schema: "tide-development-mode-bundle/1",
      files: { "mode.json": bundle.files["mode.json"], "../escape.txt": "nope" },
    }));
    const unsafe = await callMode(["import", unsafeFile, "--id", "unsafe-copy", "--repo", REPO_ROOT, "--dir", modesDir]);
    assert.notEqual(unsafe.code, 0);
    assert.equal(unsafe.errs[0].error.code, "DEV_MODE_BUNDLE_INVALID");
    assert.equal(fs.existsSync(path.join(modesDir, "unsafe-copy")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
