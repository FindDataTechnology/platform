#!/usr/bin/env node
// Publish a verified iteration directory into the running Facet evidence root
// and verify the live customer board APIs. See docs/tide/verification-live-board.md.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  LiveBoardError,
  publishIterationToEvidenceRoot,
  verifyLiveBoard,
} from "../lib/tide-verification-live-board.js";

const USAGE = `Usage:
  node scripts/tide-verification-live-board.mjs publish --iteration <id-or-dir> [--evidence-root <dir>] [--base-url <url>] [--workspace <dir>] [--no-verify] [--timeout-ms <ms>] [--json]
  node scripts/tide-verification-live-board.mjs verify --iteration <id-or-dir> [--evidence-root <dir>] [--base-url <url>] [--workspace <dir>] [--timeout-ms <ms>] [--json]

Options:
  --iteration <id-or-dir>     Iteration id under verification/iterations/ or a directory path
  --iteration-dir <dir>       Explicit iteration directory (alias for --iteration)
  --evidence-root <dir>       Facet evidence root (default: FACET_EVIDENCE_DIR or ~/.facet/evidence)
  --base-url <url>            Running Facet base URL (default: FACET_BASE_URL or http://127.0.0.1:3155)
  --workspace <dir>           Workspace root (default: cwd)
  --no-verify                 publish only; skip live board verification
  --timeout-ms <ms>           Per-request HTTP timeout (default: 15000)
  --json                      Accepted for script compatibility; output is JSON
  -h, --help                  Show help
`;

function fail(error) {
  const payload = {
    ok: false,
    error: {
      code: error instanceof LiveBoardError ? error.code : "LIVE_BOARD_FAILED",
      message: error?.message ?? String(error),
      ...(error instanceof LiveBoardError && error.details ? { details: error.details } : {}),
    },
  };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  process.stderr.write(`[tide-verification-live-board] ${payload.error.code}: ${payload.error.message}\n`);
  process.exitCode = 1;
}

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      iteration: { type: "string" },
      "iteration-dir": { type: "string" },
      "evidence-root": { type: "string" },
      "base-url": { type: "string" },
      workspace: { type: "string" },
      "no-verify": { type: "boolean", default: false },
      "timeout-ms": { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const command = positionals[0] || "";
  if (values.help || !command) {
    process.stdout.write(USAGE);
    if (!command && !values.help) process.exitCode = 2;
    return;
  }
  if (!["publish", "verify"].includes(command)) {
    throw new LiveBoardError("UNKNOWN_COMMAND", `未知命令：${command}`);
  }
  const iteration = values.iteration || values["iteration-dir"] || null;
  if (!iteration) throw new LiveBoardError("ITERATION_REQUIRED", "需要 --iteration 或 --iteration-dir");
  const workspace = path.resolve(values.workspace || process.cwd());
  const timeoutMs = values["timeout-ms"] ? Number(values["timeout-ms"]) : 15000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new LiveBoardError("TIMEOUT_INVALID", `无效的 --timeout-ms：${values["timeout-ms"]}`);
  }
  const shared = {
    iteration,
    workspace,
    evidenceRoot: values["evidence-root"] || null,
    baseUrl: values["base-url"] || null,
    timeoutMs,
  };
  const result = command === "publish"
    ? await publishIterationToEvidenceRoot({ ...shared, verify: !values["no-verify"] })
    : await verifyLiveBoard(shared);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
const modulePath = fileURLToPath(import.meta.url);
if (invokedPath === modulePath) {
  main().catch(fail);
}