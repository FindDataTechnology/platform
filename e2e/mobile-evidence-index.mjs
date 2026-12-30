#!/usr/bin/env node
// Build a machine-readable index over the mobile E2E evidence directory.
//
// The Maestro artifact bundles (`--test-output-dir`) already carry the raw
// manifest/commands/logs/screenshots/video for each flow. This index adds the
// CI run identity, catalog metadata (capability / title / description /
// platform-specific blueprint story id) and byte-level hashes so a later
// verification pass can map named checkpoints onto blueprint stories and detect
// when evidence changed between runs.
//
// The catalog `e2e/mobile-checkpoints.json` is a contract: every declared
// checkpoint must exist in the artifact, and no undeclared takeScreenshot may
// appear. A mismatch writes the index (for debugging) and exits non-zero so a
// green CI job can never silently drop a checkpoint.
//
//   node e2e/mobile-evidence-index.mjs <evidence-dir> <ios|android>

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadCatalog, reconcileEvidence, reconcileRecordings, validateCatalog } from "./mobile-checkpoints.mjs";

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

const catalogStatus = validateCatalog();
const catalog = catalogStatus.catalog || loadCatalog();
const checkpointMeta = new Map();
const checkpointOrder = new Map();
for (const [flow, entry] of Object.entries(catalog.flows || {})) {
  for (const [index, cp] of entry.checkpoints.entries()) {
    checkpointMeta.set(cp.id, { flow, capability: entry.capability, ...cp });
    checkpointOrder.set(`${flow}/${cp.id}`, index);
  }
}

const flowOrder = new Map(Object.keys(catalog.flows || {}).map((flow, index) => [flow, index]));

const checkpoints = files
  .filter((f) => f.kind === "screenshot" && f.path.includes("/takeScreenshot/"))
  .map((f) => {
    const id = basenameNoExt(f.path);
    const flow = flowOf(f.path);
    const meta = checkpointMeta.get(id);
    return {
      id,
      flow,
      path: f.path,
      bytes: f.bytes,
      sha256: f.sha256,
      ...(meta
        ? {
            capability: meta.capability,
            title: meta.title,
            description: meta.description,
            story: meta.story ?? null,
          }
        : {}),
    };
  })
  .sort((a, b) => {
    const flowDiff = (flowOrder.get(a.flow) ?? Number.MAX_SAFE_INTEGER) - (flowOrder.get(b.flow) ?? Number.MAX_SAFE_INTEGER);
    if (flowDiff !== 0) return flowDiff;
    const orderDiff =
      (checkpointOrder.get(`${a.flow}/${a.id}`) ?? Number.MAX_SAFE_INTEGER) -
      (checkpointOrder.get(`${b.flow}/${b.id}`) ?? Number.MAX_SAFE_INTEGER);
    return orderDiff !== 0 ? orderDiff : a.path.localeCompare(b.path);
  });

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

const reconcile = reconcileEvidence(catalog, { flows, checkpoints });
const recordingReconcile = reconcileRecordings(catalog, recordings);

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
  checkpointCatalog: {
    schema: catalog.schema || null,
    version: catalog.version || null,
    platforms: catalog.platforms || [],
    validationErrors: catalogStatus.errors,
    ...reconcile,
    recordings: recordingReconcile,
    recordingsOk: recordingReconcile.ok,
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

if (!catalogStatus.ok) {
  console.error("[evidence] checkpoint catalog invalid:");
  for (const error of catalogStatus.errors) console.error(`  - ${error}`);
}
if (!reconcile.ok) {
  console.error("[evidence] checkpoint catalog mismatch:");
  if (reconcile.missingFlows.length) {
    console.error(`  missing flows: ${reconcile.missingFlows.join(", ")}`);
  }
  for (const item of reconcile.missingCheckpoints) {
    console.error(`  missing checkpoint: ${item.flow}/${item.id}`);
  }
  for (const item of reconcile.unexpectedCheckpoints) {
    console.error(`  unexpected checkpoint: ${item.flow}/${item.id}`);
  }
  for (const item of reconcile.duplicateCheckpoints) {
    console.error(`  duplicate checkpoint: ${item.flow}/${item.id}`);
  }
}
if (!recordingReconcile.ok) {
  console.warn("[evidence] walkthrough recordings incomplete:");
  for (const item of recordingReconcile.missing) {
    console.warn(`  missing recording: ${item.flow}/${item.path}`);
  }
  for (const item of recordingReconcile.unexpected) {
    console.warn(`  unexpected recording: ${item.flow}/${item.path}`);
  }
  for (const item of recordingReconcile.duplicate) {
    console.warn(`  duplicate recordings: ${item.flow} (${item.count})`);
  }
}
if (!catalogStatus.ok || !reconcile.ok) process.exitCode = 1;