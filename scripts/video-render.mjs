#!/usr/bin/env node
// Render a declarative video project into a real cut + manifest.
//
//   node scripts/video-render.mjs <project.json> --out <dir>
//
// Exit codes: 0 rendered | 2 invalid declaration | 3 missing resource(s) | 1 other error.
// Missing fonts/assets are printed with the exact declaration line and no
// output directory is produced (acceptance us-vg-declarative-cut.A2).

import { renderProject } from "../lib/video-generation/index.js";

function usage() {
  console.error("usage: node scripts/video-render.mjs <project.json> --out <dir>");
}

function parseArgs(argv) {
  let projectPath = null;
  let outDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" || arg === "-o") {
      outDir = argv[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith("--out=")) {
      outDir = arg.slice("--out=".length);
    } else if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    } else if (arg.startsWith("-")) {
      console.error(`unknown option: ${arg}`);
      usage();
      process.exit(2);
    } else if (projectPath === null) {
      projectPath = arg;
    } else {
      console.error(`unexpected argument: ${arg}`);
      usage();
      process.exit(2);
    }
  }
  return { projectPath, outDir };
}

const { projectPath, outDir } = parseArgs(process.argv.slice(2));
if (!projectPath || !outDir) {
  usage();
  process.exit(2);
}

try {
  const result = renderProject({ projectPath, outDir });
  process.stdout.write(
    `${JSON.stringify({
      outDir: result.outDir,
      video: result.videoPath,
      manifest: result.manifestPath,
      frames: result.manifest.timeline.totalFrames,
      duration: result.manifest.timeline.duration,
    })}\n`,
  );
} catch (error) {
  console.error(error?.message ?? String(error));
  if (error?.code === "MISSING_RESOURCES") process.exit(3);
  if (error?.code === "DECLARATION_INVALID" || error?.code === "DECLARATION_SYNTAX" || error?.code === "INVALID_RESOURCE" || error?.code === "INVALID_RESOURCE_PATH") {
    process.exit(2);
  }
  process.exit(1);
}