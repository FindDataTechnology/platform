#!/usr/bin/env node
// ── tide-import-mobile-evidence ──────────────────────────────────────────────
// Import app-e2e mobile evidence (Android emulator + iOS simulator) into Tide
// verify evidence through the canonical managed mapping path:
//   1. fetch (or accept local --dir) android-e2e-evidence / ios-e2e-evidence;
//   2. validate index.json + sha256/bytes + run provenance + commit;
//   3. stage raw files at .tide/evidence-raw/<change>/... with an inventory;
//   4. write canonical mapping openspec/changes/<change>/notes/verify-evidence-map.json
//      (one scenario per platform/flow, every checkpoint screenshot + walkthrough
//      video mapped, evidenceMode=mixed with honest notes);
//   5. run mapRawEvidenceToBundle to build verify-evidence-bundle/1 + mapped
//      import-receipt.json and install into the verify gate path.
//
// Output: one JSON object on stdout; exit 0 on success, 1 on refusal/error.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EvidenceImportError } from "../lib/github-evidence-import.js";
import {
  importGithubMobileEvidence,
  importMobileEvidenceFromDirectories,
} from "../lib/mobile-evidence-import.js";
import { validateCatalog } from "../e2e/mobile-checkpoints.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HELP = `Usage:
  node scripts/tide-import-mobile-evidence.mjs --repo <owner/repo> --run-id <id> --change <change-id> [options]
  node scripts/tide-import-mobile-evidence.mjs --dir <evidence-dir> --platform <android|ios> --change <change-id> [options]
  node scripts/tide-import-mobile-evidence.mjs --dir-android <dir> --dir-ios <dir> --change <change-id> [options]

Options:
  --repo <owner/repo>        GitHub repository (required for CI mode; default local/mobile-evidence in --dir mode)
  --run-id <id>              GitHub Actions run id (required for CI mode; numeric)
  --change <change-id>       Tide change id (required)
  --platform <p>             android | ios | both (default: both in CI mode; required with --dir)
  --dir <dir>                Local extracted evidence directory (offline/fixture mode)
  --dir-android <dir>        Local Android evidence dir (pair with --dir-ios for combined import)
  --dir-ios <dir>            Local iOS evidence dir
  --workspace <dir>          Tide worktree root (default: current directory)
  --expected-commit <sha>    Expected tested commit (default: git HEAD of --workspace)
  --bundle-id <id>           Bundle id override
  --title <text>             Bundle title override
  --task-id <id>             Optional Tide task id
  --evidence-root <dir>      Extra FACET evidence copy destination (default: $FACET_EVIDENCE_DIR)
  --replace                  Replace existing raw/mapping/bundle destinations
  --api-base <url>           GitHub API base (default: $GITHUB_API_URL or https://api.github.com)
  -h, --help                 Show this help

Auth (CI mode): GITHUB_TOKEN / GH_TOKEN (or \`gh auth token\` fallback); actions:read.
`;

function parseArgs(argv) {
  const out = {
    repo: null,
    runId: null,
    change: null,
    platform: null,
    dir: null,
    dirAndroid: null,
    dirIos: null,
    workspace: process.cwd(),
    expectedCommit: null,
    bundleId: null,
    title: null,
    taskId: null,
    evidenceRoot: undefined,
    replace: false,
    apiBase: null,
    help: false,
  };
  const takesValue = new Set([
    "repo",
    "run-id",
    "change",
    "platform",
    "dir",
    "dir-android",
    "dir-ios",
    "workspace",
    "expected-commit",
    "bundle-id",
    "title",
    "task-id",
    "evidence-root",
    "api-base",
  ]);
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
    if (rawName === "run-id") out.runId = value;
    else if (rawName === "expected-commit") out.expectedCommit = value;
    else if (rawName === "bundle-id") out.bundleId = value;
    else if (rawName === "task-id") out.taskId = value;
    else if (rawName === "evidence-root") out.evidenceRoot = value;
    else if (rawName === "api-base") out.apiBase = value;
    else if (rawName === "dir-android") out.dirAndroid = value;
    else if (rawName === "dir-ios") out.dirIos = value;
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
    /* no gh available */
  }
  return "";
}

function gitHead(workspace) {
  try {
    const out = execFileSync("git", ["-C", workspace, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{40}$/i.test(out) ? out.toLowerCase() : null;
  } catch {
    return null;
  }
}

function loadCatalog() {
  const catalogPath = path.join(REPO_ROOT, "e2e/mobile-checkpoints.json");
  const result = validateCatalog({ root: REPO_ROOT });
  if (!result.ok) {
    throw new EvidenceImportError("CHECKPOINT_CATALOG_INVALID", "e2e/mobile-checkpoints.json is invalid", result.errors);
  }
  if (!existsSync(catalogPath)) throw new EvidenceImportError("CHECKPOINT_CATALOG_MISSING", catalogPath);
  return JSON.parse(readFileSync(catalogPath, "utf8"));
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
  if (!args.change) {
    console.log(JSON.stringify({ ok: false, error: { code: "INVALID_ARGS", message: "--change is required", details: [] } }, null, 2));
    process.exitCode = 1;
    return;
  }
  const workspace = path.resolve(args.workspace);
  const expectedCommit = args.expectedCommit || gitHead(workspace);
  const evidenceRoot = args.evidenceRoot !== undefined ? args.evidenceRoot : process.env.FACET_EVIDENCE_DIR || null;
  if (!args.evidenceRoot && process.env.FACET_EVIDENCE_DIR) {
    // Evidence root default from environment, matching tide-map-evidence.
  }
  try {
    const catalog = loadCatalog();
    const localDirs = [];
    if (args.dirAndroid || args.dirIos) {
      if (args.dir) throw new EvidenceImportError("INVALID_ARGS", "use either --dir or --dir-android/--dir-ios, not both");
      if (args.dirAndroid) localDirs.push({ platform: "android", dir: args.dirAndroid });
      if (args.dirIos) localDirs.push({ platform: "ios", dir: args.dirIos });
      if (args.platform && args.platform !== "both") {
        const only = localDirs.filter((d) => d.platform === args.platform);
        if (only.length === 0) throw new EvidenceImportError("INVALID_ARGS", `--platform ${args.platform} does not match --dir-android/--dir-ios`);
      }
    } else if (args.dir) {
      if (!args.platform || !["android", "ios"].includes(args.platform)) {
        throw new EvidenceImportError("INVALID_ARGS", "--dir requires --platform android|ios");
      }
      localDirs.push({ platform: args.platform, dir: args.dir });
    }
    let result;
    if (localDirs.length > 0) {
      const effectivePlatforms = args.platform && args.platform !== "both" ? [args.platform] : localDirs.map((d) => d.platform);
      const dirs = localDirs.filter((d) => effectivePlatforms.includes(d.platform));
      const runId = args.runId || "0";
      result = importMobileEvidenceFromDirectories({
        directories: dirs,
        changeId: args.change,
        workspace,
        expectedCommit,
        catalog,
        bundleId: args.bundleId,
        title: args.title,
        taskId: args.taskId,
        repository: args.repo || "local/mobile-evidence",
        runId,
        replace: args.replace,
        evidenceRoot,
      });
    } else {
      if (!args.repo || !args.runId) {
        throw new EvidenceImportError("INVALID_ARGS", "--repo and --run-id are required in CI mode (or pass --dir/--dir-android/--dir-ios)");
      }
      const platformArg = args.platform || "both";
      const platforms = platformArg === "both" ? ["android", "ios"] : [platformArg];
      if (platforms.some((p) => !["android", "ios"].includes(p))) {
        throw new EvidenceImportError("INVALID_ARGS", `invalid --platform ${platformArg} (expected android|ios|both)`);
      }
      result = await importGithubMobileEvidence({
        repo: args.repo,
        runId: args.runId,
        changeId: args.change,
        workspace,
        platforms,
        expectedCommit,
        catalog,
        bundleId: args.bundleId,
        title: args.title,
        taskId: args.taskId,
        token: resolveToken(),
        replace: args.replace,
        evidenceRoot,
        apiBase: args.apiBase || process.env.GITHUB_API_URL,
      });
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.log(
      JSON.stringify(
        {
          ok: false,
          error: {
            code: err.code ?? "IMPORT_FAILED",
            message: err.message ?? String(err),
            details: Array.isArray(err.details) ? err.details : [],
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
