// E14 负对照（add-dashboard-spec-migration 4.2）：
//   1) 生成看板缺 spec.json            → 红
//   2) spec 非法（schema 不存在）       → 红
//   3) manifest 内嵌 spec 与磁盘不一致 → 红
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "check_pack_dashboards.py");

function findGeneratedPack() {
  const packsDir = path.join(ROOT, "packs");
  for (const packId of fs.readdirSync(packsDir).sort()) {
    const manifestPath = path.join(packsDir, packId, "manifest.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const entry = Array.isArray(manifest.dashboards) ? manifest.dashboards[0] : null;
    if (entry && entry.id === "pack-overview") return packId;
  }
  throw new Error("no generated pack-overview pack found");
}

function run(packsDir) {
  return spawnSync("python3", [SCRIPT, "--packs-dir", packsDir, "--strict", "--quiet"], { cwd: ROOT, encoding: "utf8" });
}

test("negative controls: E14 rejects missing spec, invalid spec and manifest/disk mismatch", () => {
  const packId = findGeneratedPack();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pack-neg-"));
  try {
    const packsDir = path.join(tmp, "packs");
    fs.mkdirSync(packsDir);
    fs.cpSync(path.join(ROOT, "packs", packId), path.join(packsDir, packId), { recursive: true });
    const packDir = path.join(packsDir, packId);
    const specPath = path.join(packDir, "dashboard", "web", "spec.json");
    const manifestPath = path.join(packDir, "manifest.json");

    const baseline = run(packsDir);
    assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr);

    // 1) missing spec.json
    const specBackup = fs.readFileSync(specPath, "utf8");
    fs.rmSync(specPath);
    const missing = run(packsDir);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stdout, /missing dashboard\/web\/spec\.json/);
    fs.writeFileSync(specPath, specBackup);

    // 2) invalid spec (unknown schema + widget without ability)
    const bad = JSON.parse(specBackup);
    bad.schema = "workbench-spec/0";
    fs.writeFileSync(specPath, JSON.stringify(bad));
    const invalid = run(packsDir);
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stdout, /ds workbench check failed/);
    fs.writeFileSync(specPath, specBackup);

    // 3) manifest embedded spec differs from disk
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.dashboards[0].files["web/spec.json"] = specBackup + "\n";
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const mismatch = run(packsDir);
    assert.notEqual(mismatch.status, 0);
    assert.match(mismatch.stdout, /differs from disk spec\.json/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
