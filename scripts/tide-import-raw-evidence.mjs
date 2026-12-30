#!/usr/bin/env node
// ── tide-import-raw-evidence ─────────────────────────────────────────────────
// Import RAW GitHub Actions E2E materials into Tide (decoupled from verify):
//   · validates run + artifact provenance and tested commit;
//   · extracts raw files under <workspace>/.tide/evidence-raw/<change>/...;
//   · writes an inventory receipt (sha256/bytes per file).
// Mapping raw materials to verify-evidence-bundle/1 is done separately by
// scripts/tide-map-evidence.mjs (Tide-side mapping rules).
//
// Usage:
//   node scripts/tide-import-raw-evidence.mjs \
//     --repo FindDataTechnology/platform --run-id 123456 \
//     --change <change-id> --workspace <tide-worktree> \
//     [--artifact ci-evidence-raw] [--expected-commit <sha>] \
//     [--workflow <name-or-path>]... [--replace]
//
// Auth: GITHUB_TOKEN / GH_TOKEN (or `gh auth token` fallback), actions:read.
// Output: one JSON object on stdout; exit 0 on success, 1 on refusal/error.

import { execFileSync } from "node:child_process";
import {
  DEFAULT_GITHUB_API_BASE,
  DEFAULT_RAW_ARTIFACT_NAME,
  EvidenceImportError,
  importGithubRawEvidence,
} from "../lib/github-evidence-import.js";

const HELP = `Usage: node scripts/tide-import-raw-evidence.mjs --repo <owner/repo> --run-id <id> --change <change-id> [options]

Options:
  --repo <owner/repo>        GitHub repository that ran the E2E workflow (required)
  --run-id <id>              GitHub Actions run id (required)
  --change <change-id>       Tide change id (required; raw materials are stored per change)
  --artifact <name>          Raw artifact name (default: ${DEFAULT_RAW_ARTIFACT_NAME})
  --workspace <dir>          Tide worktree root (default: current directory)
  --expected-commit <sha>    Expected tested commit (default: git HEAD of --workspace)
  --workflow <name-or-path>  Restrict accepted workflow (repeatable or comma-separated)
  --replace                  Replace existing raw materials at the destination
  --api-base <url>           GitHub API base (default: $GITHUB_API_URL or ${DEFAULT_GITHUB_API_BASE})
  -h, --help                 Show this help

Auth: GITHUB_TOKEN or GH_TOKEN (falls back to \`gh auth token\`); needs actions:read.
`;

function parseArgs(argv) {
  const out = {
    repo: null,
    runId: null,
    change: null,
    artifact: null,
    workspace: process.cwd(),
    expectedCommit: null,
    replace: false,
    apiBase: null,
    workflows: [],
    help: false,
  };
  const takesValue = new Set(["repo", "run-id", "change", "artifact", "workspace", "expected-commit", "workflow", "api-base"]);
  const flags = new Set(["replace", "help", "h"]);
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("-")) throw new EvidenceImportError("INVALID_ARGS", `unexpected positional argument ${token}`);
    const eq = token.indexOf("=");
    const rawName = eq >= 0 ? token.slice(2, eq) : token.replace(/^--?/, "");
    const inlineValue = eq >= 0 ? token.slice(eq + 1) : null;
    if (flags.has(rawName)) {
      if (inlineValue !== null) throw new EvidenceImportError("INVALID_ARGS", `option --${rawName} takes no value`);
      if (rawName === "replace") out.replace = true;
      else out.help = true;
      continue;
    }
    if (!takesValue.has(rawName)) throw new EvidenceImportError("INVALID_ARGS", `unknown option ${token}`);
    let value = inlineValue;
    if (value === null) {
      if (i + 1 >= argv.length) throw new EvidenceImportError("INVALID_ARGS", `option --${rawName} requires a value`);
      value = argv[i + 1];
      i += 1;
    }
    if (rawName === "workflow") out.workflows.push(...value.split(",").map((s) => s.trim()).filter(Boolean));
    else if (rawName === "run-id") out.runId = value;
    else if (rawName === "expected-commit") out.expectedCommit = value;
    else if (rawName === "api-base") out.apiBase = value;
    else out[rawName.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
  }
  return out;
}

function resolveToken() {
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN", "GITHUB_EVIDENCE_TOKEN"]) {
    const value = String(process.env[key] ?? "").trim();
    if (value) return value;
  }
  try {
    const token = execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    if (token) return token;
  } catch {
    /* no gh available; caller gets the actionable missing-token error */
  }
  return "";
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: { code: err.code ?? "INVALID_ARGS", message: err.message, details: err.details ?? [] } }, null, 2));
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  if (!args.repo || !args.runId || !args.change) {
    console.log(
      JSON.stringify(
        { ok: false, error: { code: "INVALID_ARGS", message: "--repo, --run-id and --change are required", details: [] } },
        null,
        2,
      ),
    );
    process.exitCode = 1;
    return;
  }
  const envWorkflows = String(process.env.TIDE_EVIDENCE_WORKFLOWS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const workflowAllowlist = args.workflows.length > 0 ? args.workflows : envWorkflows.length > 0 ? envWorkflows : null;
  try {
    const result = await importGithubRawEvidence({
      repo: args.repo,
      runId: args.runId,
      artifactName: args.artifact,
      changeId: args.change,
      workspace: args.workspace,
      expectedCommit: args.expectedCommit,
      replace: args.replace,
      token: resolveToken(),
      apiBase: args.apiBase || process.env.GITHUB_API_URL || DEFAULT_GITHUB_API_BASE,
      workflowAllowlist,
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.log(
      JSON.stringify(
        {
          ok: false,
          error: {
            code: err?.code ?? "IMPORT_FAILED",
            message: err?.message ?? String(err),
            details: Array.isArray(err?.details) ? err.details : [],
          },
        },
        null,
        2,
      ),
    );
    process.exitCode = 1;
  }
}

await main();
