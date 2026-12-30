#!/usr/bin/env node
// ── tide-build-ci-evidence ───────────────────────────────────────────────────
// Build a verify-evidence-bundle inside GitHub Actions (or any CI):
//   · takes a checked-in spec template (schema verify-evidence-bundle-spec/1);
//   · pins commit = actual checkout HEAD (`git rev-parse HEAD`), ciRunId = GITHUB_RUN_ID, branch, environment.ci
//     (environment.kind is forced to "ci" — imported CI bundles must be honest);
//   · resolves artifact `src` paths relative to the template's directory;
//   · runs buildBundleFromSpec into --out and prints a JSON summary.
//
// CI checkout MUST be the tested commit (for pull_request events use
// `ref: ${{ github.event.pull_request.head.sha }}`), because `git rev-parse HEAD`
// is what gets pinned as bundle.commit.
//
// Usage:
//   node scripts/tide-build-ci-evidence.mjs --spec <spec.json> --out <dir> \
//     [--change <change-id>] [--task-id <task-id>] [--bundle-id <id>] \
//     [--commit <sha>] [--branch <branch>] [--run-id <id>]
// Env fallbacks: TIDE_CHANGE_ID / TIDE_TASK_ID / TIDE_BUNDLE_ID / GITHUB_RUN_ID /
// GITHUB_REPOSITORY / GITHUB_WORKFLOW / GITHUB_SERVER_URL / GITHUB_EVENT_NAME /
// GITHUB_REF_NAME / GITHUB_HEAD_REF / EVIDENCE_ARTIFACT_NAME / RUNNER_OS.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildBundleFromSpec } from "../lib/verify-evidence-bundle.js";

const HELP = `Usage: node scripts/tide-build-ci-evidence.mjs --spec <spec.json> [--out <dir>]

Options:
  --spec <file>       Authoring spec template (required; schema verify-evidence-bundle-spec/1)
  --out <dir>         Bundle output directory (default: verify-evidence-bundle)
  --change <id>       Tide change id (default: $TIDE_CHANGE_ID or spec.changeId)
  --task-id <id>      Optional Tide task id (default: $TIDE_TASK_ID or spec.taskId)
  --bundle-id <id>    Bundle id (default: $TIDE_BUNDLE_ID or spec.bundleId or <change>-<run-id>)
  --commit <sha>      Tested commit (default: git rev-parse HEAD)
  --branch <name>     Tested branch (default: $GITHUB_HEAD_REF / $GITHUB_REF_NAME / spec.branch)
  --run-id <id>       GitHub Actions run id (default: $GITHUB_RUN_ID; required)
  --verifier <name>   Verifier label (default: spec.verifier or github-actions)
  -h, --help          Show this help

Output: one JSON object on stdout; exit 0 on success, 1 on error.
`;

function parseArgs(argv) {
  const out = {
    spec: null,
    out: "verify-evidence-bundle",
    change: null,
    taskId: null,
    bundleId: null,
    commit: null,
    branch: null,
    runId: null,
    verifier: null,
    help: false,
  };
  const valueFlags = new Map([
    ["spec", "spec"],
    ["out", "out"],
    ["change", "change"],
    ["task-id", "taskId"],
    ["bundle-id", "bundleId"],
    ["commit", "commit"],
    ["branch", "branch"],
    ["run-id", "runId"],
    ["verifier", "verifier"],
  ]);
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      out.help = true;
      continue;
    }
    if (!token.startsWith("--")) throw new Error(`unexpected argument ${token}`);
    const eq = token.indexOf("=");
    const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    if (!valueFlags.has(name)) throw new Error(`unknown option --${name}`);
    const value = eq >= 0 ? token.slice(eq + 1) : argv[++i];
    if (value === undefined || value === "") throw new Error(`option --${name} requires a value`);
    out[valueFlags.get(name)] = value;
  }
  return out;
}

function gitHead() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

function buildEnrichedSpec({
  spec,
  specDir,
  changeId,
  taskId,
  bundleId,
  commit,
  branch,
  runId,
  verifier,
  now = new Date(),
  env = process.env,
}) {
  const artifacts = [];
  const scenarios = (Array.isArray(spec.scenarios) ? spec.scenarios : []).map((scenario) => ({
    ...scenario,
    artifacts: (Array.isArray(scenario?.artifacts) ? scenario.artifacts : []).map((artifact) => {
      if (typeof artifact?.src !== "string" || !artifact.src.trim()) return artifact;
      const abs = path.isAbsolute(artifact.src) ? artifact.src : path.resolve(specDir, artifact.src);
      artifacts.push(abs);
      return { ...artifact, src: abs };
    }),
  }));
  for (const abs of artifacts) {
    if (!fs.existsSync(abs)) {
      throw Object.assign(new Error(`evidence artifact source missing: ${abs}`), { code: "EVIDENCE_ARTIFACT_MISSING" });
    }
  }
  const repository = env.GITHUB_REPOSITORY || null;
  const serverUrl = env.GITHUB_SERVER_URL || "https://github.com";
  const runUrl = repository ? `${serverUrl}/${repository}/actions/runs/${runId}` : null;
  const artifactName = env.EVIDENCE_ARTIFACT_NAME || `verify-evidence-bundle-${changeId}`;
  const environment = {
    ...(spec.environment && typeof spec.environment === "object" ? spec.environment : {}),
    name: spec.environment?.name && !/^github-actions$/i.test(spec.environment.name)
      ? spec.environment.name
      : "github-actions",
    kind: "ci",
    platform: spec.environment?.platform || env.RUNNER_OS || process.platform,
    ci: {
      provider: "github",
      repository,
      workflow: env.GITHUB_WORKFLOW || null,
      workflowRef: env.GITHUB_WORKFLOW_REF || null,
      event: env.GITHUB_EVENT_NAME || null,
      runId,
      runUrl,
      artifactName,
      headSha: env.GITHUB_SHA || commit,
      testedSha: commit,
    },
  };
  const enriched = {
    ...spec,
    schema: spec.schema,
    bundleId,
    changeId,
    ...(taskId ? { taskId } : {}),
    commit,
    branch: branch || null,
    ciRunId: runId,
    executedAt: now.toISOString(),
    verifier: verifier || spec.verifier || "github-actions",
    environment,
    scenarios,
  };
  return { spec: enriched, artifactPaths: artifacts, artifactName, runUrl };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: { code: "INVALID_ARGS", message: err.message } }, null, 2));
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  const tempDirs = [];
  try {
    if (!args.spec) throw Object.assign(new Error("--spec is required"), { code: "INVALID_ARGS" });
    const specAbs = path.resolve(args.spec);
    if (!fs.existsSync(specAbs)) throw Object.assign(new Error(`spec not found: ${specAbs}`), { code: "SPEC_NOT_FOUND" });
    const specDir = path.dirname(specAbs);
    const template = JSON.parse(fs.readFileSync(specAbs, "utf8"));
    if (template.schema !== "verify-evidence-bundle-spec/1") {
      throw Object.assign(new Error(`spec.schema must be verify-evidence-bundle-spec/1`), { code: "INVALID_SPEC" });
    }
    const changeId = args.change || process.env.TIDE_CHANGE_ID || template.changeId;
    if (!changeId) throw Object.assign(new Error("changeId is required (--change, TIDE_CHANGE_ID or spec.changeId)"), { code: "INVALID_ARGS" });
    const runId = args.runId || process.env.GITHUB_RUN_ID || template.ciRunId;
    if (!runId || !/^\d+$/.test(String(runId))) {
      throw Object.assign(new Error("run-id is required for CI evidence (--run-id or GITHUB_RUN_ID)"), { code: "INVALID_ARGS" });
    }
    // The tested commit is the actual checkout HEAD, not GITHUB_SHA (for
    // pull_request events GITHUB_SHA is the synthetic merge commit).
    const commit = args.commit || gitHead() || process.env.GITHUB_SHA;
    if (!commit || !/^[0-9a-f]{7,40}$/i.test(String(commit))) {
      throw Object.assign(new Error("commit is not a valid git sha (--commit or git HEAD)"), { code: "INVALID_ARGS" });
    }
    const taskId = args.taskId || process.env.TIDE_TASK_ID || template.taskId || null;
    const bundleId = args.bundleId || process.env.TIDE_BUNDLE_ID || template.bundleId || `${changeId}-${runId}`;
    const branch =
      args.branch || process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || template.branch || null;
    const built = buildEnrichedSpec({
      spec: template,
      specDir,
      changeId,
      taskId,
      bundleId,
      commit,
      branch,
      runId: String(runId),
      verifier: args.verifier || template.verifier,
      now: process.env.TIDE_EVIDENCE_EXECUTED_AT ? new Date(process.env.TIDE_EVIDENCE_EXECUTED_AT) : new Date(),
    });
    const outAbs = path.resolve(args.out || "verify-evidence-bundle");
    if (outAbs === path.parse(outAbs).root) {
      throw Object.assign(new Error(`refusing to build into filesystem root: ${outAbs}`), { code: "INVALID_ARGS" });
    }
    fs.rmSync(outAbs, { recursive: true, force: true });
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-ci-evidence-"));
    tempDirs.push(tempDir);
    const enrichedSpecPath = path.join(tempDir, "spec.json");
    fs.writeFileSync(enrichedSpecPath, `${JSON.stringify(built.spec, null, 2)}\n`);
    const builtBundle = buildBundleFromSpec({ specPath: enrichedSpecPath, outDir: outAbs });
    console.log(
      JSON.stringify(
        {
          ok: true,
          outDir: outAbs,
          bundlePath: path.join(outAbs, "bundle.json"),
          bundleId: builtBundle.bundle.bundleId,
          changeId: builtBundle.bundle.changeId,
          commit: builtBundle.bundle.commit,
          ciRunId: builtBundle.bundle.ciRunId,
          verdict: builtBundle.bundle.verdict,
          artifactName: built.artifactName,
          runUrl: built.runUrl,
          files: builtBundle.files,
          artifactCount: built.artifactPaths.length,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.log(
      JSON.stringify(
        { ok: false, error: { code: err?.code ?? "BUILD_FAILED", message: err?.message ?? String(err) } },
        null,
        2,
      ),
    );
    process.exitCode = 1;
  } finally {
    for (const dir of tempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }
}

await main();