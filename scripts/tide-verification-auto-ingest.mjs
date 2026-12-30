#!/usr/bin/env node
// Tide verification auto-ingest loop entry (macOS LaunchAgent / manual runs).
//
// One cycle:
//   1. ingest-latest discovers the newest completed+successful CI run whose
//      runId is not yet in verification/iterations/index.json
//   2. sync writes verification/iterations/ci-<runId>/ + index.json + sidecars
//   3. commit ONLY the produced evidence paths (never unrelated changes)
//   4. push to gitee main with bounded retries (--no-push / --dry-run opt out)
//
// Idempotent: when there is no new successful run the process exits 0 without
// touching git. No output means nothing to ingest.

import { spawnSync } from "node:child_process";
import path from "node:path";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import {
  AUTO_INGEST_INTERVAL_SECONDS,
  ingestLatestVerification,
  TIDE_VERIFICATION_DEFAULT_REPO,
  TIDE_VERIFICATION_DEFAULT_WORKFLOW,
} from "../lib/tide-verification-auto-ingest.js";
import { TIDE_VERIFICATION_DEFAULT_MANIFEST } from "../lib/tide-verification.js";

export function parseAutoIngestArgs(argv) {
  const out = { _: [] };
  const booleans = new Set(["dry-run", "no-push", "json", "help"]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      out._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (booleans.has(key)) {
      out[key] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      out[key] = true;
      continue;
    }
    i += 1;
    out[key] = value;
  }
  return out;
}

function usage() {
  return [
    `usage: node scripts/tide-verification-auto-ingest.mjs [--workspace <dir>] [--evidence-root <dir>]`,
    `         [--repo owner/name] [--workflow ci.yml] [--run-id <id>] [--dry-run] [--no-push] [--json]`,
    "",
    `Runs every ${AUTO_INGEST_INTERVAL_SECONDS}s via LaunchAgent (scripts/install-tide-verification-auto-ingest-launchd.sh).`,
  ].join("\n");
}

function defaultGit(args, { cwd, env = process.env } = {}) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env });
  return {
    ok: r.status === 0 && !r.error,
    status: r.status ?? null,
    stdout: String(r.stdout ?? ""),
    stderr: String(r.stderr ?? r.error ?? ""),
  };
}

const tailOf = (res, max = 500) => [res?.stderr, res?.stdout].filter(Boolean).join("\n").trim().slice(-max);

/**
 * Run one auto-ingest cycle. All side effects are injectable for unit tests:
 * `ingest` (defaults to ingestLatestVerification) and `git`.
 */
export async function runAutoIngest({
  workspace = process.env.TIDE_VERIFICATION_AUTO_INGEST_WORKSPACE || process.cwd(),
  evidenceRoot = process.env.FACET_EVIDENCE_DIR || null,
  repo = TIDE_VERIFICATION_DEFAULT_REPO,
  workflow = TIDE_VERIFICATION_DEFAULT_WORKFLOW,
  runId = null,
  manifestPath = TIDE_VERIFICATION_DEFAULT_MANIFEST,
  dryRun = false,
  noPush = false,
  env = process.env,
  ingest = ingestLatestVerification,
  git = defaultGit,
  log = () => {},
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pushRetries = 3,
  pushRetryDelayMs = 2000,
} = {}) {
  const ws = path.resolve(workspace);
  let res;
  try {
    res = await ingest({ workspace: ws, manifestPath, repo, workflow, runId, evidenceRoot, dryRun, env, log });
  } catch (err) {
    log(`ingest failed: ${err?.message ?? err}`);
    return { ok: false, stage: "ingest", error: String(err?.message ?? err).slice(0, 1200), workspace: ws };
  }
  if (!res?.ok) {
    return { ok: false, stage: "ingest", workspace: ws, ...res };
  }
  if (res.skipped) {
    return { ok: true, ingested: false, skipped: true, reason: res.reason, iterationId: null, workspace: ws };
  }
  if (res.dryRun) {
    return { ok: true, dryRun: true, ingested: false, ...res, workspace: ws };
  }
  if (!res.ingested) {
    return { ok: true, ingested: false, workspace: ws, ...res };
  }

  const iterationId = String(res.iterationId ?? "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(iterationId)) {
    return { ok: false, stage: "stage", error: `invalid iterationId: ${iterationId}`, workspace: ws };
  }
  const producedPaths = [
    ...new Set([
      `verification/iterations/${iterationId}`,
      "verification/iterations/index.json",
      ...(Array.isArray(res.sidecarFiles) ? res.sidecarFiles.filter((p) => typeof p === "string" && p) : []),
    ]),
  ];
  const base = { workspace: ws, iterationId, runId: res.runId ?? null, verdict: res.verdict ?? null, producedPaths };

  const add = await git(["add", "--", ...producedPaths], { cwd: ws, env });
  if (!add?.ok) {
    return { ...base, ok: false, stage: "git-add", committed: false, pushed: false, error: tailOf(add) };
  }
  const diff = await git(["diff", "--cached", "--quiet", "--", ...producedPaths], { cwd: ws, env });
  if (diff?.status === 0) {
    return { ...base, ok: true, committed: false, pushed: false, reason: "no-staged-changes" };
  }
  if (diff?.status !== 1) {
    return { ...base, ok: false, stage: "git-diff", committed: false, pushed: false, error: tailOf(diff) };
  }
  const commitMessage = `chore(tide): ingest verification evidence ${iterationId}`;
  const commit = await git(["commit", "-m", commitMessage, "--", ...producedPaths], { cwd: ws, env });
  if (!commit?.ok) {
    return { ...base, ok: false, stage: "git-commit", committed: false, pushed: false, error: tailOf(commit) };
  }

  if (noPush) {
    return { ...base, ok: true, committed: true, pushed: false, noPush: true, commitMessage };
  }

  let pushed = false;
  let lastPushError = null;
  const attempts = Math.max(1, Number(pushRetries) || 1);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const push = await git(["push", "gitee", "main"], { cwd: ws, env });
    if (push?.ok) {
      pushed = true;
      break;
    }
    lastPushError = tailOf(push) || "git push gitee main failed";
    log(`push attempt ${attempt}/${attempts} failed: ${lastPushError}`);
    if (attempt < attempts) await sleep(pushRetryDelayMs);
  }
  if (!pushed) {
    return { ...base, ok: false, stage: "push", committed: true, pushed: false, attempts, error: lastPushError };
  }
  return { ...base, ok: true, committed: true, pushed: true, attempts, commitMessage };
}

async function main(argv = process.argv.slice(2)) {
  const args = parseAutoIngestArgs(argv);
  if (args.help) {
    console.log(usage());
    return 0;
  }
  const summary = await runAutoIngest({
    workspace: args.workspace || process.env.TIDE_VERIFICATION_AUTO_INGEST_WORKSPACE || process.cwd(),
    evidenceRoot: args["evidence-root"] || process.env.FACET_EVIDENCE_DIR || null,
    repo: args.repo || TIDE_VERIFICATION_DEFAULT_REPO,
    workflow: args.workflow || TIDE_VERIFICATION_DEFAULT_WORKFLOW,
    runId: args["run-id"] || null,
    manifestPath: args.manifest || TIDE_VERIFICATION_DEFAULT_MANIFEST,
    dryRun: Boolean(args["dry-run"]),
    noPush: Boolean(args["no-push"]),
    log: (line) => console.error(`[auto-ingest] ${line}`),
  });
  console.log(JSON.stringify(summary, null, 2));
  return summary.ok ? 0 : 1;
}

if (isEntrypoint(import.meta.url)) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error(err?.stack || err?.message || String(err));
    process.exit(1);
  });
}