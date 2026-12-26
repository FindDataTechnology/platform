#!/usr/bin/env node
// ── tide-map-evidence ────────────────────────────────────────────────────────
// Tide-side mapper: raw CI materials (imported by tide-import-raw-evidence) →
// verify-evidence-bundle/1. The mapping spec is Tide-owned (schema
// verify-evidence-bundle-spec/1 in <change>/notes or passed explicitly); its
// artifact `src` paths are relative to the raw evidence root. Provenance
// (commit / ciRunId / environment.ci) is pinned from the raw import receipt.
//
// Usage:
//   node scripts/tide-map-evidence.mjs \
//     --raw <raw-dir-or-import-receipt.json> \
//     --map <verify-evidence-map.json> \
//     --workspace <tide-worktree> \
//     [--evidence-root <FACET_EVIDENCE_DIR>] [--change <id>] \
//     [--bundle-id <id>] [--task-id <id>] [--expected-commit <sha>] \
//     [--replace] [--no-evidence-root]
//
// Output: one JSON object on stdout; exit 0 on success, 1 on error.

import { EvidenceImportError } from "../lib/github-evidence-import.js";
import { mapRawEvidenceToBundle } from "../lib/verify-evidence-map.js";

const HELP = `Usage: node scripts/tide-map-evidence.mjs --raw <raw-dir-or-receipt.json> --map <mapping.json> [options]

Options:
  --raw <path>              Raw import directory or its import-receipt.json (required)
  --map <file>              Tide-side mapping spec (required; schema verify-evidence-bundle-spec/1)
  --workspace <dir>         Tide worktree root (default: current directory)
  --evidence-root <dir>     Extra copy destination for FACET customer evidence (default: $FACET_EVIDENCE_DIR if set)
  --change <change-id>      Optional check: must match raw receipt changeId
  --bundle-id <id>          Bundle id override (default: map.bundleId or <change>-ci-<run-id>)
  --task-id <id>            Optional Tide task id override
  --expected-commit <sha>   Expected tested commit (default: git HEAD of --workspace)
  --replace                 Replace an existing different bundle at a destination
  --no-evidence-root        Do not copy into $FACET_EVIDENCE_DIR
  -h, --help                Show this help
`;

function parseArgs(argv) {
  const out = {
    raw: null,
    map: null,
    workspace: process.cwd(),
    evidenceRoot: undefined,
    change: null,
    bundleId: null,
    taskId: null,
    expectedCommit: null,
    replace: false,
    noEvidenceRoot: false,
    help: false,
  };
  const takesValue = new Set(["raw", "map", "workspace", "evidence-root", "change", "bundle-id", "task-id", "expected-commit"]);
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
    if (rawName === "raw") out.raw = value;
    else if (rawName === "map") out.map = value;
    else if (rawName === "workspace") out.workspace = value;
    else if (rawName === "evidence-root") out.evidenceRoot = value;
    else if (rawName === "change") out.change = value;
    else if (rawName === "bundle-id") out.bundleId = value;
    else if (rawName === "task-id") out.taskId = value;
    else if (rawName === "expected-commit") out.expectedCommit = value;
  }
  return out;
}

function main() {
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
  if (!args.raw || !args.map) {
    console.log(
      JSON.stringify(
        { ok: false, error: { code: "INVALID_ARGS", message: "--raw and --map are required", details: [] } },
        null,
        2,
      ),
    );
    process.exitCode = 1;
    return;
  }
  const evidenceRoot = args.noEvidenceRoot
    ? null
    : args.evidenceRoot !== undefined
      ? args.evidenceRoot
      : String(process.env.FACET_EVIDENCE_DIR ?? "").trim() || null;
  try {
    const result = mapRawEvidenceToBundle({
      raw: args.raw,
      mapPath: args.map,
      workspace: args.workspace,
      evidenceRoot,
      changeId: args.change,
      bundleId: args.bundleId,
      taskId: args.taskId,
      expectedCommit: args.expectedCommit,
      replace: args.replace,
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.log(
      JSON.stringify(
        {
          ok: false,
          error: {
            code: err?.code ?? "MAP_FAILED",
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

main();
