// Scheduled knowledge backup drill (openspec: knowledge-authoring-ops).
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runBackup } from "../scripts/knowledge-backup.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-backup-"));
const bundle = path.join(tmp, "bundle");
fs.mkdirSync(path.join(bundle, "decisions"), { recursive: true });
fs.writeFileSync(path.join(bundle, "index.md"), "# Index\n");
fs.writeFileSync(path.join(bundle, "decisions", "one.md"), "---\ntype: Note\ntitle: One\n---\nbody\n");
fs.writeFileSync(path.join(bundle, "decisions", "two.md"), "---\ntype: Howto\ntitle: Two\n---\nbody\n");

test("backup exports, restores to scratch, and verifies checksum + concept count", () => {
  const outDir = path.join(tmp, "out");
  const result = runBackup({ bundleDir: bundle, outDir });
  assert.equal(result.ok, true);
  assert.equal(result.conceptCount, 2);
  assert.equal(result.restoredConceptCount, 2);

  const archive = fs.readFileSync(result.archivePath);
  assert.equal(crypto.createHash("sha256").update(archive).digest("hex"), result.archiveSha256);
  const manifest = JSON.parse(fs.readFileSync(result.manifestPath, "utf8"));
  assert.equal(manifest.archiveSha256, result.archiveSha256);
  assert.equal(manifest.conceptCount, 2);
  assert.equal(fs.existsSync(path.join(outDir, manifest.archive)), true);
});

test("a missing bundle fails instead of writing an empty backup", () => {
  assert.throws(() => runBackup({ bundleDir: path.join(tmp, "absent"), outDir: path.join(tmp, "out2") }), /bundle not found/);
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
