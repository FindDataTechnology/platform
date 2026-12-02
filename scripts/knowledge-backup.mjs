#!/usr/bin/env node
// Knowledge bundle backup + restore drill (openspec: knowledge-authoring-ops).
//
// One run exports the Markdown bundle through the deterministic archive codec,
// imports it into a scratch directory, and verifies the archive checksum and
// the concept count before writing the archive + manifest. A scheduled caller
// (object storage upload) is deployment glue, not this script.
//
// shortcut: writes a local archive only; when the CronJob/object-storage leg
// lands, add its upload after the drill succeeds — never before.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { exportBundle, importBundle } from "../knowledge-bundle-io.js";
import { knowledgeDir } from "../knowledge-store.js";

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
    console.log(JSON.stringify(runBackup(parseArgs(process.argv.slice(2))), null, 2));
  } catch (err) {
    console.error(`[knowledge-backup] ${err.message}`);
    process.exit(1);
  }
}
