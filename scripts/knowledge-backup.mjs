#!/usr/bin/env node
// Knowledge bundle backup + restore drill (openspec: knowledge-authoring-ops).
//
// One run exports the Markdown bundle through the deterministic archive codec,
// imports it into a scratch directory, and verifies the archive checksum and
// the concept count before writing the archive + manifest. When the S3 target
// is configured (KNOWLEDGE_S3_* → the deployment's RustFS), the drill's output
// is then uploaded offsite; unconfigured is an explicit local-only no-op.
//
// A backup that has never been restored is not evidence, so the upload runs
// only after the drill succeeds. Upload failure exits non-zero: a backup that
// did not land MUST NOT read as "backed up".
//
// shortcut: scheduling (CronJob) is deployment glue, left to the deployment.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { exportBundle, importBundle } from "../knowledge-bundle-io.js";
import { knowledgeDir } from "../knowledge-store.js";
import { s3PutFile } from "../lib/s3.js";

const RESERVED = new Set(["index.md", "log.md"]);

function countConcepts(dir, base = dir, out = 0) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out = countConcepts(abs, base, out);
    else if (ent.isFile() && ent.name.endsWith(".md") && !RESERVED.has(ent.name)) out += 1;
  }
  return out;
}

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

export function runBackup({ bundleDir = knowledgeDir(), outDir = path.resolve("backups", "knowledge") } = {}) {
  if (!fs.existsSync(bundleDir)) throw new Error(`bundle not found: ${bundleDir}`);
  const archive = exportBundle(bundleDir);
  const expectedChecksum = sha256(archive);
  const expectedConcepts = countConcepts(bundleDir);

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-restore-"));
  let restored;
  try {
    const report = importBundle(archive, { bundleDir: scratch, mode: "overwrite" });
    if (!report.ok) throw new Error(`restore refused: ${report.reason || "unknown"}`);
    restored = countConcepts(scratch);
    if (restored !== expectedConcepts) {
      throw new Error(`restore concept count ${restored} != bundle count ${expectedConcepts}`);
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }

  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const archivePath = path.join(outDir, `knowledge-${stamp}.tar.gz`);
  fs.writeFileSync(archivePath, archive);
  const onDisk = fs.readFileSync(archivePath);
  if (sha256(onDisk) !== expectedChecksum) throw new Error("written archive checksum mismatch");

  const manifest = {
    archive: path.basename(archivePath),
    archiveSha256: expectedChecksum,
    conceptCount: expectedConcepts,
    restoredConceptCount: restored,
    createdAt: new Date().toISOString(),
    source: path.resolve(bundleDir),
  };
  const manifestPath = path.join(outDir, `knowledge-${stamp}.manifest.json`);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { ok: true, archivePath, manifestPath, ...manifest };
}

/** Offsite target: KNOWLEDGE_S3_* first, then the deployment's RustFS. */
export function backupTarget(env = process.env) {
  const pick = (...names) => names.map((n) => env[n]).find(Boolean) || "";
  return {
    endpoint: pick("KNOWLEDGE_S3_ENDPOINT", "CUSTODY_S3_ENDPOINT", "MEETING_RECORDING_ENDPOINT"),
    bucket: pick("KNOWLEDGE_S3_BUCKET", "CUSTODY_S3_BUCKET", "MEETING_RECORDING_BUCKET"),
    region: pick("KNOWLEDGE_S3_REGION", "CUSTODY_S3_REGION", "MEETING_RECORDING_REGION") || "us-east-1",
    accessKey: pick("KNOWLEDGE_S3_ACCESS_KEY", "CUSTODY_S3_ACCESS_KEY", "MEETING_RECORDING_ACCESS_KEY"),
    secretKey: pick("KNOWLEDGE_S3_SECRET_KEY", "CUSTODY_S3_SECRET_KEY", "MEETING_RECORDING_SECRET_KEY"),
  };
}

export function backupConfigured(target = backupTarget()) {
  return Boolean(target.endpoint && target.bucket && target.accessKey && target.secretKey);
}

/**
 * Upload a completed drill bundle + manifest under `knowledge-backup/<yyyy-mm-dd>/`.
 * Unconfigured is a clean no-op (ships-dark). A failed PUT throws so the CLI
 * exits non-zero — never report a backup that did not land.
 */
export async function uploadBackup(result, { target = backupTarget(), putFile = s3PutFile } = {}) {
  if (!backupConfigured(target)) return { configured: false, uploaded: [] };
  const day = String(result.createdAt || new Date().toISOString()).slice(0, 10);
  const prefix = `knowledge-backup/${day}`;
  const files = [
    [result.archivePath, "application/gzip"],
    [result.manifestPath, "application/json"],
  ];
  const uploaded = [];
  for (const [filePath, contentType] of files) {
    const key = `${prefix}/${path.basename(filePath)}`;
    const wrote = await putFile({ ...target, key, filePath, contentType });
    if (!wrote?.ok) throw new Error(`upload failed: ${key} ${wrote?.status ?? "unknown"} ${wrote?.error ?? ""}`.trim());
    uploaded.push(key);
  }
  return { configured: true, uploaded };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--bundle") out.bundleDir = path.resolve(argv[++i]);
    else if (arg === "--out-dir") out.outDir = path.resolve(argv[++i]);
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  try {
    const result = runBackup(parseArgs(process.argv.slice(2)));
    const offsite = await uploadBackup(result);
    console.log(JSON.stringify({ ...result, offsite }, null, 2));
  } catch (err) {
    console.error(`[knowledge-backup] ${err.message}`);
    process.exit(1);
  }
}
