#!/usr/bin/env node
// ── frontend-ci-evidence ─────────────────────────────────────────────────────
// Build the frontend CI evidence package inside GitHub Actions (or manually):
//
//   node scripts/frontend-ci-evidence.mjs sync \
//     --repo FindDataTechnology/platform \
//     --workspace . \
//     --out dist/frontend-ci-evidence \
//     --bundle-out dist/verify-evidence-bundle \
//     --run-id "$GITHUB_RUN_ID" \
//     --json
//
// It discovers the newest completed+successful mobile-gates / app-e2e runs on
// main (or accepts --mobile-gates-run / --app-e2e-run), validates artifact
// bytes/hashes and lane freshness (git trigger-path diff) fail-closed, writes
// manifest.json + README.md + tutorial.md + customer-view.json, and optionally
// builds the verify-evidence-bundle used by the Tide dashboard.
//
// Output: one JSON object on stdout; exit 0 on success, 1 on refusal/error.

import { isEntrypoint } from "./lib/entrypoint.mjs";
import {
  FRONTEND_EVIDENCE_REPO,
  syncFrontendCiEvidence,
} from "../lib/frontend-ci-evidence.js";

const HELP = `Usage:
  node scripts/frontend-ci-evidence.mjs sync [options]

Options:
  --workspace <dir>          Repository checkout (default: cwd)
  --out <dir>                Evidence package output dir (required)
  --bundle-out <dir>         Also build verify-evidence-bundle/1 here
  --repo <owner/repo>        GitHub repository (default: ${FRONTEND_EVIDENCE_REPO})
  --branch <name>            Branch to pick runs from (default: main)
  --source-commit <sha>      Commit the package is for (default: git HEAD)
  --mobile-gates-run <id>    Explicit mobile-gates run id (default: latest success)
  --app-e2e-run <id>         Explicit app-e2e run id (default: latest success)
  --run-id <id>              This aggregator workflow run id (required with --bundle-out)
  --generated-at <iso>       Fixed generation timestamp (tests)
  --json                     Print the full manifest in the JSON summary
  -h, --help                 Show this help
`;

function parseArgs(argv) {
  const out = {
    command: "sync",
    workspace: process.cwd(),
    out: null,
    bundleOut: null,
    repo: FRONTEND_EVIDENCE_REPO,
    branch: "main",
    sourceCommit: null,
    mobileGatesRun: null,
    appE2eRun: null,
    runId: null,
    generatedAt: null,
    json: false,
    help: false,
  };
  const valueFlags = new Map([
    ["workspace", "workspace"],
    ["out", "out"],
    ["bundle-out", "bundleOut"],
    ["repo", "repo"],
    ["branch", "branch"],
    ["source-commit", "sourceCommit"],
    ["mobile-gates-run", "mobileGatesRun"],
    ["app-e2e-run", "appE2eRun"],
    ["run-id", "runId"],
    ["generated-at", "generatedAt"],
  ]);
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith("-")) {
    out.command = rest.shift();
  }
  if (out.command !== "sync") {
    throw Object.assign(new Error(`unknown command: ${out.command}`), { code: "INVALID_ARGS" });
  }
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === "-h" || token === "--help") {
      out.help = true;
      continue;
    }
    if (token === "--json") {
      out.json = true;
      continue;
    }
    if (!token.startsWith("--")) {
      throw Object.assign(new Error(`unexpected argument: ${token}`), { code: "INVALID_ARGS" });
    }
    const eq = token.indexOf("=");
    const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    if (!valueFlags.has(name)) {
      throw Object.assign(new Error(`unknown option --${name}`), { code: "INVALID_ARGS" });
    }
    const value = eq >= 0 ? token.slice(eq + 1) : rest[++i];
    if (value === undefined || value === "") {
      throw Object.assign(new Error(`option --${name} requires a value`), { code: "INVALID_ARGS" });
    }
    out[valueFlags.get(name)] = value;
  }
  return out;
}

async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: { code: err?.code ?? "INVALID_ARGS", message: err?.message ?? String(err) } }, null, 2));
    return 2;
  }
  if (args.help) {
    process.stdout.write(HELP);
    return 0;
  }
  try {
    const result = await syncFrontendCiEvidence({
      workspace: args.workspace,
      outDir: args.out,
      bundleOut: args.bundleOut,
      repo: args.repo,
      branch: args.branch,
      sourceCommit: args.sourceCommit,
      mobileGatesRunId: args.mobileGatesRun,
      appE2eRunId: args.appE2eRun,
      runId: args.runId,
      generatedAt: args.generatedAt || new Date().toISOString(),
    });
    if (!args.json && result?.manifest) {
      const { manifest, ...rest } = result;
      console.log(JSON.stringify(rest, null, 2));
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
    return 0;
  } catch (err) {
    console.log(
      JSON.stringify(
        {
          ok: false,
          error: {
            code: err?.code ?? "FRONTEND_EVIDENCE_FAILED",
            message: err?.message ?? String(err),
            details: Array.isArray(err?.details) ? err.details.slice(0, 40) : [],
          },
        },
        null,
        2,
      ),
    );
    return 1;
  }
}

if (isEntrypoint(import.meta.url)) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error(err?.stack || err?.message || String(err));
    process.exit(1);
  });
}
