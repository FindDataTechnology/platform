#!/usr/bin/env node
// ── tide-map-evidence ────────────────────────────────────────────────────────
// Tide-side mapper: raw CI materials (imported by tide-import-raw-evidence) →
// verify-evidence-bundle/1.
//
// Managed mappings (recommended):
//   stored canonically at openspec/changes/<change>/notes/verify-evidence-map.json
//   with schema verify-evidence-map/1. Use --init-map to create a draft from
//   the raw inventory, --check to dry-run it, then map without --map to use
//   the canonical mapping. Legacy explicit specs (verify-evidence-bundle-spec/1)
//   remain supported through --map.
//
// Output: one JSON object on stdout; exit 0 on success, 1 on error.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { EvidenceImportError } from "../lib/github-evidence-import.js";
import { draftManagedMapping, listManagedMappings } from "../lib/verify-evidence-mapping.js";
import { inspectEvidenceMapping, mapRawEvidenceToBundle, resolveRawEvidence } from "../lib/verify-evidence-map.js";

const HELP = `Usage:
  node scripts/tide-map-evidence.mjs --raw <raw-dir-or-receipt.json> [--map <mapping.json>] [options]
  node scripts/tide-map-evidence.mjs --raw <raw> --init-map <out.json> [--change <id>] [--title <text>] [--replace]
  node scripts/tide-map-evidence.mjs --raw <raw> [--map <mapping.json>] --check [--workspace <dir>]
  node scripts/tide-map-evidence.mjs --list-mappings [--workspace <dir>]

Modes:
  (default)                   Map raw evidence → bundle. --map may be omitted when the
                              canonical managed mapping exists at
                              openspec/changes/<change>/notes/verify-evidence-map.json
  --init-map <file>           Generate a DRAFT managed mapping (verify-evidence-map/1)
                              covering every raw file. Drafts are verdict=blocked until
                              edited and activated (verdict=pass)
  --check                     Dry-run the mapping against the raw inventory; no writes
  --list-mappings             List canonical managed mappings in the workspace

Options:
  --raw <path>                Raw import directory or its import-receipt.json
  --map <file>                Mapping file (managed verify-evidence-map/1 or legacy
                              verify-evidence-bundle-spec/1); optional for canonical lookup
  --workspace <dir>           Tide worktree root (default: current directory)
  --evidence-root <dir>       Extra copy destination for FACET customer evidence (default: $FACET_EVIDENCE_DIR if set)
  --change <change-id>        Optional check: must match raw receipt changeId
  --bundle-id <id>            Bundle id override (default: map.bundleId or <change>-ci-<run-id>)
  --task-id <id>              Optional Tide task id override
  --title <text>              Title for --init-map draft
  --expected-commit <sha>     Expected tested commit (default: git HEAD of --workspace)
  --replace                   Replace existing mapping (--init-map) or existing bundle (map mode)
  --no-evidence-root          Do not copy into $FACET_EVIDENCE_DIR
  -h, --help                  Show this help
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
    title: null,
    initMap: null,
    replace: false,
    noEvidenceRoot: false,
    check: false,
    listMappings: false,
    help: false,
  };
  const takesValue = new Set([
    "raw",
    "map",
    "workspace",
    "evidence-root",
    "change",
    "bundle-id",
    "task-id",
    "expected-commit",
    "title",
    "init-map",
  ]);
  const flags = new Set(["replace", "no-evidence-root", "check", "list-mappings", "help", "h"]);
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
      else if (rawName === "check") out.check = true;
      else if (rawName === "list-mappings") out.listMappings = true;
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
    else if (rawName === "title") out.title = value;
    else if (rawName === "init-map") out.initMap = value;
  }
  return out;
}

function invalid(message) {
  throw new EvidenceImportError("INVALID_ARGS", message);
}

function runInitMap(args) {
  if (!args.raw) invalid("--init-map requires --raw <raw-dir-or-receipt.json>");
  const rawInfo = resolveRawEvidence(args.raw);
  const draft = draftManagedMapping({ rawInfo, changeId: args.change, title: args.title });
  const outPath = path.resolve(args.initMap);
  if (existsSync(outPath) && args.replace !== true) {
    throw new EvidenceImportError("MAP_EXISTS", `mapping file already exists: ${outPath} (pass --replace to overwrite)`);
  }
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(draft, null, 2)}\n`);
  const checked = inspectEvidenceMapping({ raw: args.raw, mapPath: outPath, changeId: args.change });
  return {
    ok: true,
    mode: "init-map",
    mappingPath: outPath,
    mappingSchema: draft.schema,
    mappingId: draft.mappingId,
    changeId: draft.changeId,
    draft: true,
    verdict: draft.verdict,
    rawFiles: checked.rawFiles,
    rules: checked.rules,
    ignored: checked.ignored,
    scenarios: checked.scenarios,
  };
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.log(
      JSON.stringify(
        { ok: false, error: { code: err.code ?? "INVALID_ARGS", message: err.message, details: err.details ?? [] } },
        null,
        2,
      ),
    );
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  try {
    if (args.listMappings) {
      const workspaceAbs = path.resolve(args.workspace);
      const listed = listManagedMappings(workspaceAbs);
      console.log(JSON.stringify({ ok: true, mode: "list-mappings", workspace: workspaceAbs, ...listed }, null, 2));
      return;
    }
    if (args.initMap) {
      console.log(JSON.stringify(runInitMap(args), null, 2));
      return;
    }
    if (args.check) {
      if (!args.raw) invalid("--check requires --raw <raw-dir-or-receipt.json>");
      const result = inspectEvidenceMapping({
        raw: args.raw,
        mapPath: args.map,
        workspace: args.workspace,
        changeId: args.change,
      });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (!args.raw) invalid("--raw is required (or use --list-mappings)");
    const evidenceRoot = args.noEvidenceRoot
      ? null
      : args.evidenceRoot !== undefined
        ? args.evidenceRoot
        : String(process.env.FACET_EVIDENCE_DIR ?? "").trim() || null;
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