#!/usr/bin/env node
// Tide verification evidence CLI.
//
// Commands:
//   validate         validate verification/verification.yaml against blueprints/tests
//   browser-specs    print unique mapped Playwright spec files (space separated)
//   run-node         run mapped node tests with TAP and write node-results.json
//   rewrite-report   relativize Playwright JSON attachment paths to an artifact root
//   sync             evaluate results, write iteration record + customer bundle + sidecar
//   verify           re-verify iteration artifacts/bundle/provenance/sidecar criteria
//   ingest           download CI artifact `tide-verification-evidence` via gh and sync into workspace
//   ingest-latest    find the latest completed+successful CI run not yet in index.json and ingest it

import { spawnSync } from "node:child_process";
import path from "node:path";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import {
  browserSpecFiles,
  defaultDownloadArtifact,
  ingestVerificationRun,
  rewriteReportPaths,
  runNodeVerification,
  syncVerificationIteration,
  TIDE_NODE_TEST_DEFAULT_TIMEOUT_MS,
  TIDE_VERIFICATION_DEFAULT_MANIFEST,
  validateManifest,
  verifyIterationDir,
} from "../lib/tide-verification.js";
import { ingestLatestVerification } from "../lib/tide-verification-auto-ingest.js";

export { defaultDownloadArtifact, ingestVerificationRun };

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      out._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (["help", "force", "update-workspace", "json", "dry-run", "require-pass", "no-push"].includes(key)) {
      out[key] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      out[key] = true;
      continue;
    }
    i += 1;
    if (key === "results") {
      if (!Array.isArray(out.results)) out.results = [];
      out.results.push(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function usage() {
  return [
    "usage:",
    "  node scripts/tide-verification.mjs validate [--workspace <dir>] [--manifest <path>]",
    "  node scripts/tide-verification.mjs browser-specs [--workspace <dir>] [--manifest <path>]",
    "  node scripts/tide-verification.mjs run-node [--workspace <dir>] [--manifest <path>] [--out <dir>] [--timeout-ms N]",
    "  node scripts/tide-verification.mjs rewrite-report --report <json> --root <dir>",
    "  node scripts/tide-verification.mjs sync --results <file> [--results <file>...] --out <dir> --commit <sha> [...]",
    "  node scripts/tide-verification.mjs verify --iteration-dir <dir> [--workspace <dir>] [--require-pass]",
    "  node scripts/tide-verification.mjs ingest --repo owner/name --run-id <id> --commit <sha> [--workspace <dir>] [--evidence-root <dir>]",
    "  node scripts/tide-verification.mjs ingest-latest --repo owner/name --workflow ci.yml [--workspace <dir>] [--evidence-root <dir>] [--run-id <id>] [--dry-run] [--json]",
  ].join("\n");
}

function resolveWorkspace(args) {
  return path.resolve(args.workspace || process.cwd());
}

function gitHead(workspace) {
  const r = spawnSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git rev-parse HEAD failed: ${String(r.stderr || r.error || "").trim()}`);
  return r.stdout.trim();
}

async function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  const args = parseArgs(rest);
  if (!cmd || cmd === "--help" || args.help) {
    console.log(usage());
    return 0;
  }
  const workspace = resolveWorkspace(args);
  const manifestPath = args.manifest || TIDE_VERIFICATION_DEFAULT_MANIFEST;

  if (cmd === "validate") {
    const validated = validateManifest({ workspace, manifestPath });
    const payload = {
      ok: validated.ok,
      manifest: validated.manifestRel,
      bindings: validated.bindings?.length ?? 0,
      browserSpecs: validated.ok ? browserSpecFiles(validated) : [],
      errors: validated.errors ?? [],
    };
    console.log(JSON.stringify(payload, null, 2));
    return validated.ok ? 0 : 1;
  }

  if (cmd === "browser-specs") {
    const validated = validateManifest({ workspace, manifestPath });
    if (!validated.ok) {
      console.error(validated.errors.join("\n"));
      return 1;
    }
    console.log(browserSpecFiles(validated).join(" "));
    return 0;
  }

  if (cmd === "run-node") {
    const res = runNodeVerification({
      workspace,
      manifestPath,
      outDir: args.out || null,
      timeoutMs: Number(args["timeout-ms"]) || TIDE_NODE_TEST_DEFAULT_TIMEOUT_MS,
    });
    console.log(JSON.stringify({ ok: res.ok, resultsFile: res.resultsFile, files: res.files.map((f) => ({ file: f.file, ok: f.ok, exitCode: f.exitCode, tests: f.tests.length })) }, null, 2));
    return res.ok ? 0 : 1;
  }

  if (cmd === "rewrite-report") {
    if (!args.report || !args.root) throw new Error("rewrite-report requires --report and --root");
    const res = rewriteReportPaths(args.report, args.root);
    console.log(JSON.stringify(res));
    return 0;
  }

  if (cmd === "sync") {
    const resultFiles = Array.isArray(args.results) ? args.results : args.results ? [args.results] : [];
    if (resultFiles.length === 0) throw new Error("sync requires at least one --results file");
    if (!args.out) throw new Error("sync requires --out <dir>");
    const res = syncVerificationIteration({
      workspace,
      manifestPath,
      resultFiles,
      outDir: args.out,
      iterationId: args["iteration-id"] || null,
      commit: args.commit || gitHead(workspace),
      branch: args.branch || null,
      runId: args["run-id"] || null,
      repo: args.repo || null,
      runUrl: args["run-url"] || null,
      executedAt: args["executed-at"] || null,
      force: Boolean(args.force),
      updateWorkspace: Boolean(args["update-workspace"]),
      evidenceRoot: args["evidence-root"] || null,
    });
    console.log(JSON.stringify({
      ok: res.ok,
      verdict: res.verdict,
      iterationId: res.iteration.iterationId,
      iterationDir: res.iterationDir,
      summary: res.iteration.summary,
      bundleCustomerVisible: res.iteration.bundle.customerVisible,
      sidecarFiles: res.sidecarFiles,
      indexFile: res.indexFile,
      evidenceCopyDir: res.evidenceCopyDir,
    }, null, 2));
    return res.ok ? 0 : 1;
  }

  if (cmd === "verify") {
    if (!args["iteration-dir"]) throw new Error("verify requires --iteration-dir");
    const dir = path.isAbsolute(args["iteration-dir"]) ? args["iteration-dir"] : path.resolve(workspace, args["iteration-dir"]);
    const res = verifyIterationDir({ iterationDir: dir, workspace: args.workspace ? workspace : null });
    const verdict = res.iteration?.verdict ?? null;
    if (!args["require-pass"]) {
      console.log(JSON.stringify({ ok: res.ok, errors: res.errors, summary: res.iteration?.summary, verdict }, null, 2));
      return res.ok ? 0 : 1;
    }
    const strictOk = res.ok && verdict === "pass";
    const payload = {
      ok: strictOk,
      requirePass: true,
      strictGateFailed: !strictOk,
      structuralOk: res.ok,
      errors: res.errors,
      summary: res.iteration?.summary,
      verdict,
      ...(strictOk ? {} : { message: `严格门禁失败：verdict=${verdict ?? "unknown"}，--require-pass 要求 verdict=pass` }),
    };
    console.log(JSON.stringify(payload, null, 2));
    return strictOk ? 0 : 1;
  }

  if (cmd === "ingest") {
    if (!args.repo || !args["run-id"]) throw new Error("ingest requires --repo and --run-id");
    const res = ingestVerificationRun({
      repo: args.repo,
      runId: args["run-id"],
      commit: args.commit || gitHead(workspace),
      workspace,
      manifestPath,
      outDir: args.out || null,
      iterationId: args["iteration-id"] || null,
      evidenceRoot: args["evidence-root"] || null,
      force: true,
      runUrl: args["run-url"] || null,
      branch: args.branch || null,
      log: (line) => console.error(`[tide-verification] ${line}`),
    });
    console.log(JSON.stringify({
      ok: res.ok,
      verdict: res.verdict,
      iterationId: res.iteration.iterationId,
      iterationDir: res.iterationDir,
      summary: res.iteration.summary,
      bundleCustomerVisible: res.iteration.bundle.customerVisible,
    }, null, 2));
    return res.ok ? 0 : 1;
  }

  if (cmd === "ingest-latest") {
    const summary = await ingestLatestVerification({
      workspace,
      manifestPath,
      repo: args.repo || "FindDataTechnology/platform",
      workflow: args.workflow || "ci.yml",
      runId: args["run-id"] || null,
      commit: args.commit || null,
      evidenceRoot: args["evidence-root"] || null,
      dryRun: Boolean(args["dry-run"]),
      log: (line) => console.error(`[tide-verification] ${line}`),
    });
    console.log(JSON.stringify(summary, null, 2));
    return summary.ok ? 0 : 1;
  }

  console.error(`unknown command: ${cmd}\n${usage()}`);
  return 2;
}

if (isEntrypoint(import.meta.url)) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error(err?.stack || err?.message || String(err));
    process.exit(1);
  });
}
