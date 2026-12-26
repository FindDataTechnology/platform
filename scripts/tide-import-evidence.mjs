#!/usr/bin/env node
// ── tide-import-evidence ─────────────────────────────────────────────────────
// Import a GitHub Actions E2E artifact (verify-evidence-bundle) into Tide:
//   · validates the GitHub run + artifact provenance and bundle integrity;
//   · installs the bundle at openspec/changes/<change>/notes/verify-evidence/
//     (the path tide-regate reads) and optionally into FACET_EVIDENCE_DIR or
//     --evidence-root for the customer-evidence dashboard.
//
// Usage:
//   node scripts/tide-import-evidence.mjs \
//     --repo FindDataTechnology/platform --run-id 123456 \
//     --artifact verify-evidence-bundle-<change> \
//     --change <change-id> --workspace <tide-worktree> \
//     [--evidence-root <FACET_EVIDENCE_DIR>] [--expected-commit <sha>] \
//     [--workflow <name-or-path>]... [--bundle-path <rel>] [--replace]
//
// Auth: GITHUB_TOKEN / GH_TOKEN (or `gh auth token` fallback), actions:read.
// Output: one JSON object on stdout; exit 0 on success, 1 on refusal/error.

import { execFileSync } from "node:child_process";
import {
  DEFAULT_GITHUB_API_BASE,
  EvidenceImportError,
  importGithubEvidence,
} from "../lib/github-evidence-import.js";

const HELP = `Usage: node scripts/tide-import-evidence.mjs --repo <owner/repo> --run-id <id> [options]

Options:
  --repo <owner/repo>        GitHub repository that ran the E2E workflow (required)
  --run-id <id>              GitHub Actions run id (required)
  --artifact <name>          Artifact name (default: verify-evidence-bundle-<change>, or verify-evidence-bundle)
  --change <change-id>       Tide change id to verify (bundle.changeId must match)
  --workspace <dir>          Tide worktree root (default: current directory)
  --evidence-root <dir>      Extra copy destination for FACET customer evidence (default: $FACET_EVIDENCE_DIR if set)
  --expected-commit <sha>    Expected tested commit (default: git HEAD of --workspace)
  --bundle-path <rel>        Explicit bundle.json path inside the artifact
  --workflow <name-or-path>  Restrict accepted workflow (repeatable or comma-separated)
  --replace                  Replace an existing different bundle at a destination
  --api-base <url>           GitHub API base (default: $GITHUB_API_URL or ${DEFAULT_GITHUB_API_BASE})
  --no-evidence-root         Do not copy into $FACET_EVIDENCE_DIR
  -h, --help                 Show this help

Auth: GITHUB_TOKEN or GH_TOKEN (falls back to \`gh auth token\`); needs actions:read.
`;

function parseArgs(argv) {
  const out = {
    repo: null,
    runId: null,
    artifact: null,
    change: null,
    workspace: process.cwd(),
    evidenceRoot: undefined,
    expectedCommit: null,
    bundlePath: null,
    replace: false,
    apiBase: null,
    workflows: [],
    noEvidenceRoot: false,
    help: false,
  };
  const takesValue = new Set([
    "repo",
    "run-id",
    "artifact",
    "change",
    "workspace",
    "evidence-root",
    "expected-commit",
    "bundle-path",
    "workflow",
    "api-base",
  ]);
  const flags = new Set(["replace", "no-evidence-root", "help", "h"]);
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("-")) throw new EvidenceImportError("INVALID_ARGS", `unexpected positional argument ${token}`);
    const eq = token.indexOf("=");
    const rawName = eq >= 0 ? token.slice(2, eq) : token.replace(/^--?/, "");
    const inlineValue = eq >= 0 ? token.slice(eq + 1) : null;
    if (flags.has(rawName)) {
      if (inlineValue !== null) throw new EvidenceImportError("INVALID_ARGS", `option --${rawName} takes no value`);
      if (rawName === "replace") out.replace = true;
      else if (rawName === "no-evidence-root") out.noEvidenceRoot = true;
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
    if (rawName === "workflow") {
      out.workflows.push(...value.split(",").map((s) => s.trim()).filter(Boolean));
    } else if (rawName === "run-id") out.runId = value;
    else if (rawName === "evidence-root") out.evidenceRoot = value;
    else if (rawName === "expected-commit") out.expectedCommit = value;
    else if (rawName === "bundle-path") out.bundlePath = value;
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
    const payload = { ok: false, error: { code: err.code ?? "INVALID_ARGS", message: err.message, details: err.details ?? [] } };
    console.log(JSON.stringify(payload, null, 2));
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  if (!args.repo || !args.runId) {
    console.log(
      JSON.stringify(
        { ok: false, error: { code: "INVALID_ARGS", message: "--repo and --run-id are required", details: [] } },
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
  const evidenceRoot = args.noEvidenceRoot
    ? null
    : args.evidenceRoot !== undefined
      ? args.evidenceRoot
      : String(process.env.FACET_EVIDENCE_DIR ?? "").trim() || null;
  try {
    const result = await importGithubEvidence({
      repo: args.repo,
      runId: args.runId,
      artifactName: args.artifact,
      changeId: args.change,
      workspace: args.workspace,
      evidenceRoot,
      expectedCommit: args.expectedCommit,
      bundlePath: args.bundlePath,
      replace: args.replace,
      token: resolveToken(),
      apiBase: args.apiBase || process.env.GITHUB_API_URL || DEFAULT_GITHUB_API_BASE,
      workflowAllowlist,
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    const payload = {
      ok: false,
      error: {
        code: err?.code ?? "IMPORT_FAILED",
        message: err?.message ?? String(err),
        details: Array.isArray(err?.details) ? err.details : [],
      },
    };
    console.log(JSON.stringify(payload, null, 2));
    process.exitCode = 1;
  }
}

await main();