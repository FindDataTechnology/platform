// Scheduled knowledge backup drill (openspec: knowledge-authoring-ops).
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runBackup, uploadBackup, backupTarget } from "../scripts/knowledge-backup.mjs";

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

const TARGET = {
  endpoint: "http://rustfs.test:9000",
  bucket: "fd-backups",
  region: "us-east-1",
  accessKey: "ak",
  secretKey: "sk",
};

test("configured target uploads archive + manifest under knowledge-backup/<date>/", async () => {
  const result = runBackup({ bundleDir: bundle, outDir: path.join(tmp, "out3") });
  const calls = [];
  const putFile = async (args) => { calls.push(args); return { ok: true, status: 200 }; };

  const upload = await uploadBackup(result, { target: TARGET, putFile });

  assert.equal(upload.configured, true);
  const day = result.createdAt.slice(0, 10);
  assert.deepEqual(upload.uploaded, [
    `knowledge-backup/${day}/${path.basename(result.archivePath)}`,
    `knowledge-backup/${day}/${path.basename(result.manifestPath)}`,
  ]);
  // Both files were PUT, and the manifest content-type is JSON.
  assert.equal(calls.length, 2);
  assert.equal(calls[0].filePath, result.archivePath);
  assert.equal(calls[0].contentType, "application/gzip");
  assert.equal(calls[1].filePath, result.manifestPath);
  assert.equal(calls[1].contentType, "application/json");
  assert.equal(calls.every((c) => c.bucket === TARGET.bucket), true);
});

test("unconfigured target is a clean no-op (ships-dark)", async () => {
  const result = runBackup({ bundleDir: bundle, outDir: path.join(tmp, "out4") });
  let called = false;
  const putFile = async () => { called = true; return { ok: true }; };

  const upload = await uploadBackup(result, { target: backupTarget({}), putFile });

  assert.deepEqual(upload, { configured: false, uploaded: [] });
  assert.equal(called, false);
});

test("a failed upload throws (nonzero exit), never a silent success", async () => {
  const result = runBackup({ bundleDir: bundle, outDir: path.join(tmp, "out5") });
  const putFile = async ({ key }) => ({ ok: false, status: 500, error: "boom", key });

  await assert.rejects(
    uploadBackup(result, { target: TARGET, putFile }),
    /upload failed: knowledge-backup\/\d{4}-\d{2}-\d{2}\/.+ 500 boom/,
  );
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});
