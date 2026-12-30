#!/usr/bin/env node
// Render a declarative video project into a real cut + manifest on local compute.
//
//   node scripts/video-render.mjs <project.json> --out <dir>
//        [--budget-seconds <sec>] [--max-frames <n>]
//
// Exit codes:
//   0 rendered (status=completed)
//   2 invalid declaration / invalid arguments
//   3 missing resource(s)
//   4 render incomplete (budget exhausted: timeout or insufficient compute;
//     resumable state kept in <dir>.render-state — re-run with the same --out)
//   1 other error
//
// Missing fonts/assets are printed with the exact declaration line and no
// output directory is produced (acceptance us-vg-declarative-cut.A2).
// An incomplete render never publishes a truncated cut as output.avi
// (acceptance us-vg-self-hosted-render.A2).

import { RenderIncompleteError, renderProject } from "../lib/video-generation/index.js";

function usage() {
  console.error(
    "usage: node scripts/video-render.mjs <project.json> --out <dir> [--budget-seconds <sec>] [--max-frames <n>]",
  );
}

function parseBudgetValue(flag, raw, parser) {
  if (raw === null || raw === undefined || raw === "") {
    console.error(`missing value for ${flag}`);
    usage();
    process.exit(2);
  }
  const value = parser(raw);
  if (value === null) {
    console.error(`invalid value for ${flag}: ${raw}`);
    usage();
    process.exit(2);
  }
  return value;
}

function parseArgs(argv) {
  let projectPath = null;
  let outDir = null;
  let budgetSeconds = null;
  let maxFrames = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" || arg === "-o") {
      outDir = argv[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith("--out=")) {
      outDir = arg.slice("--out=".length);
    } else if (arg === "--budget-seconds" || arg === "--budget") {
      const raw = argv[i + 1] ?? null;
      i += 1;
      budgetSeconds = parseBudgetValue(arg, raw, (text) => {
        const value = Number(text);
        return Number.isFinite(value) && value > 0 ? value : null;
      });
    } else if (arg.startsWith("--budget-seconds=") || arg.startsWith("--budget=")) {
      const raw = arg.slice(arg.indexOf("=") + 1);
      budgetSeconds = parseBudgetValue(arg.split("=")[0], raw, (text) => {
        const value = Number(text);
        return Number.isFinite(value) && value > 0 ? value : null;
      });
    } else if (arg === "--max-frames") {
      const raw = argv[i + 1] ?? null;
      i += 1;
      maxFrames = parseBudgetValue(arg, raw, (text) => {
        const value = Number(text);
        return Number.isInteger(value) && value >= 0 ? value : null;
      });
    } else if (arg.startsWith("--max-frames=")) {
      const raw = arg.slice("--max-frames=".length);
      maxFrames = parseBudgetValue("--max-frames", raw, (text) => {
        const value = Number(text);
        return Number.isInteger(value) && value >= 0 ? value : null;
      });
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
  return { projectPath, outDir, budgetSeconds, maxFrames };
}

const { projectPath, outDir, budgetSeconds, maxFrames } = parseArgs(process.argv.slice(2));
if (!projectPath || !outDir) {
  usage();
  process.exit(2);
}

try {
  const result = renderProject({ projectPath, outDir, budgetSeconds, maxFrames });
  process.stdout.write(
    `${JSON.stringify({
      status: "completed",
      outDir: result.outDir,
      video: result.videoPath,
      manifest: result.manifestPath,
      frames: result.manifest.timeline.totalFrames,
      duration: result.manifest.timeline.duration,
      bytes: result.manifest.output.bytes,
      resumedFrames: result.resumedFrames,
    })}\n`,
  );
} catch (error) {
  if (error instanceof RenderIncompleteError || error?.code === "RENDER_INCOMPLETE") {
    process.stdout.write(
      `${JSON.stringify({
        status: "incomplete",
        code: "RENDER_INCOMPLETE",
        reason: error.reason,
        completedFrames: error.completedFrames,
        totalFrames: error.totalFrames,
        stateDir: error.stateDir,
        resumable: true,
      })}\n`,
    );
    console.error(error.message);
    process.exit(4);
  }
  console.error(error?.message ?? String(error));
  if (error?.code === "MISSING_RESOURCES") process.exit(3);
  if (
    error?.code === "DECLARATION_INVALID" ||
    error?.code === "DECLARATION_SYNTAX" ||
    error?.code === "INVALID_RESOURCE" ||
    error?.code === "INVALID_RESOURCE_PATH" ||
    error?.code === "BUDGET_INVALID"
  ) {
    process.exit(2);
  }
  process.exit(1);
}