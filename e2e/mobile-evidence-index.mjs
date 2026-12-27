#!/usr/bin/env node
// Build a machine-readable index over the mobile E2E evidence directory.
//
// The Maestro artifact bundles (`--test-output-dir`) already carry the raw
// manifest/commands/logs/screenshots/video for each flow. This index adds the
// CI run identity plus byte-level hashes so a later verification pass can map
// named checkpoints (e.g. capture/01-capture-entry) onto blueprint stories and
// detect when evidence changed between runs.
//
//   node e2e/mobile-evidence-index.mjs <evidence-dir> <ios|android>

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = process.argv[2];
const platform = process.argv[3];

if (!root || !platform) {
  console.error(
    "usage: node e2e/mobile-evidence-index.mjs <evidence-dir> <ios|android>",
  );
  process.exit(2);
}

const SCREENSHOT_EXTS = new Set([".png", ".jpg", ".jpeg"]);
const RECORDING_EXTS = new Set([".mp4", ".mov"]);

function fileKind(ext) {
  if (SCREENSHOT_EXTS.has(ext)) return "screenshot";
  if (RECORDING_EXTS.has(ext)) return "recording";
  return "artifact";
}

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      entries.push(...walk(full));
      continue;
    }
    const rel = path.relative(root, full).split(path.sep).join("/");
    if (rel === "index.json") continue;
    const ext = path.extname(entry.name).toLowerCase();
    entries.push({
      path: rel,
      kind: fileKind(ext),
      bytes: fs.statSync(full).size,
      sha256: sha256(full),
    });
  }
  return entries;
}

fs.mkdirSync(root, { recursive: true });
const files = walk(root).sort((a, b) => a.path.localeCompare(b.path));

function flowOf(relPath) {
  const [flow] = relPath.split("/");
  return flow || "root";
}

function basenameNoExt(relPath) {
  return path.basename(relPath, path.extname(relPath));
}

const checkpoints = files
  .filter((f) => f.kind === "screenshot" && f.path.includes("/takeScreenshot/"))
  .map((f) => ({
    id: basenameNoExt(f.path),
    flow: flowOf(f.path),
    path: f.path,
    bytes: f.bytes,
    sha256: f.sha256,
  }));

const recordings = files
  .filter((f) => f.kind === "recording" && f.path.includes("/startRecording/"))
  .map((f) => ({
    id: basenameNoExt(f.path),
    flow: flowOf(f.path),
    path: f.path,
    bytes: f.bytes,
    sha256: f.sha256,
  }));

const flows = [
  ...new Set(
    files
      .map((f) => f.path.split("/"))
      .filter((parts) => parts.length > 1 && parts[0] !== "root")
      .map(([flow]) => flow),
  ),
].sort();

const repo = process.env.GITHUB_REPOSITORY || "FindDataTechnology/platform";
const runId = process.env.GITHUB_RUN_ID || null;
const server = process.env.GITHUB_SERVER_URL || "https://github.com";

const index = {
  schema: "mobile-e2e-evidence-index/1",
  generatedAt: new Date().toISOString(),
  platform,
  run: {
    repository: repo,
    runId,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT || null,
    runUrl: runId ? `${server}/${repo}/actions/runs/${runId}` : null,
    workflow: process.env.GITHUB_WORKFLOW || null,
    event: process.env.GITHUB_EVENT_NAME || null,
    ref: process.env.GITHUB_REF || null,
    sha: process.env.GITHUB_SHA || null,
    job: process.env.GITHUB_JOB || null,
  },
  flows,
  checkpoints,
  recordings,
  files,
};

const outFile = path.join(root, "index.json");
fs.writeFileSync(outFile, `${JSON.stringify(index, null, 2)}\n`);
console.log(
  `[evidence] ${outFile}: ${checkpoints.length} screenshot(s), ${recordings.length} recording(s), ${files.length} file(s)`,
);