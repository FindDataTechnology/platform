#!/usr/bin/env node
// ── tide-image-gate: the request/record half of the change pipeline's image gate
//
// The gate's fifth check (`server/tide-gate-probes.js::buildImageGateProbe`)
// reads a verdict keyed by the worktree's IMAGE-SURFACE digest. Nothing could
// produce that verdict: the image workflow only runs on `main` of the mirror
// repo, and a change's commit never exists there (gh api → 422), so `ci` could
// only ever see the base snapshot. This CLI is the producer:
//
//   plan     read-only: is this diff image-relevant, what matches, what digest
//   request  stage the worktree (temp index, no real staging), clean it through
//            make-public-snapshot, push `tide-gate/<digest12>`, dispatch
//            image-build-check, record `drive.image_gate_requested`
//   record   recompute the run head tree's digest; refusal (rc=2) when it is
//            not the tree that was requested; write `drive.image_gate_verdict`
//   status   print the latest verdict for a digest (`no verdict` when none)
//
// Why a standalone entry and not a `tide image-gate` verb: TIDE_COMMANDS /
// TIDE_SCRIPTS in `scripts/tide.mjs` are a fixed list and adding a verb means
// editing the `scripts/build-facet-tide.mjs` inlining list; the worker prompt
// and gate reason both name this node entry instead.
//
// Hard rules baked in (see the change's notes/2026-12-13-preflight-anchors.md):
//   F1  --out only ever lives under dist-opensource/ (the cleaning script
//       refuses to rm -rf anything else, rc=2)
//   F2  a build-only slice must declare SNAPSHOT_SKIP_LINEAGE_CHECK=1
//   F3  freshness stays ON: a tree behind origin/main fails and the merge hint
//       is passed through; only TIDE_IMAGE_GATE_ALLOW_BEHIND_MAIN=1 opts out
//   F4  SNAPSHOT_SKIP_LINE_CHECK is a no-op for an explicit sha and was once
//       mis-typed into a dead CI — never export it
//   F7  no gitleaks ⇒ refuse to push an unscanned snapshot
//   F8  commit-tree needs an identity; a clean worktree often has none
//
// Exit codes: 0 ok · 1 runtime failure · 2 usage / refused judgement.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  imageGateRequestFor,
  latestImageGateVerdict,
  recordWaveEvent,
} from "../lib/wave-ledger.js";
import {
  imageSurfaceOf,
  imageTreeDigest,
  normalizeRepoPath,
  shortDigest,
} from "./lib/image-gate.mjs";

export const IMAGE_GATE_WAVE_ID = "drive";
export const IMAGE_GATE_REQUESTED = "drive.image_gate_requested";
export const IMAGE_GATE_VERDICT = "drive.image_gate_verdict";
export const DEFAULT_MIRROR = "FindDataTechnology/platform";
export const BUILD_WORKFLOW_FILE = "image-build-check.yml";
export const BUILD_WORKFLOW_NAME = "image-build-check";
export const SNAPSHOT_BASE = "dist-opensource/tide-image-gate";
export const SNAPSHOT_SCRIPT = "scripts/make-public-snapshot.mjs";
export const SNAPSHOT_LINEAGE_SWITCH = "SNAPSHOT_SKIP_LINEAGE_CHECK";

const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_REFUSED = 2;

export class UsageError extends Error {}

// ── pure plumbing ───────────────────────────────────────────────────────────

/** `--flag value`, `--flag=value`, and bare boolean `--dry-run`. */
export function parseArgs(argv = []) {
  const [command, ...rest] = argv;
  const flags = Object.create(null);
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (typeof token !== "string" || !token.startsWith("--")) {
      throw new UsageError(`unexpected argument: ${String(token)}`);
    }
    const eq = token.indexOf("=");
    if (eq !== -1) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const name = token.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith("--")) {
      flags[name] = true;
    } else {
      flags[name] = next;
      i += 1;
    }
  }
  return { command, flags };
}

/** `tide-gate/<sourceDigest12>` — one branch per tree, force-pushed. */
export function branchFor(sourceDigest) {
  return `tide-gate/${shortDigest(sourceDigest)}`;
}

/** Where the cleaned snapshot lands; the cleaning script only accepts --out here. */
export function snapshotOutDir({ worktree, sourceDigest }) {
  return path.join(path.resolve(worktree), SNAPSHOT_BASE, shortDigest(sourceDigest));
}

/**
 * The make-public-snapshot invocation. The env rules are the point:
 *   - SNAPSHOT_SKIP_LINEAGE_CHECK=1 (F2, build-only slice)
 *   - SNAPSHOT_SKIP_LINE_CHECK is deleted even if the caller exported it (F4)
 *   - --allow-behind-main only when the caller opted in (F3)
 */
export function snapshotInvocation({ worktree, commit, outDir, env = {}, allowBehindMain = false }) {
  const childEnv = { ...env };
  delete childEnv.SNAPSHOT_SKIP_LINE_CHECK;
  childEnv[SNAPSHOT_LINEAGE_SWITCH] = "1";
  const args = [SNAPSHOT_SCRIPT, "--ref", commit, "--out", outDir, "--init"];
  if (allowBehindMain) args.push("--allow-behind-main");
  return { command: process.execPath, args, env: childEnv, cwd: path.resolve(worktree) };
}

/**
 * Digest over the IMAGE SURFACE of a whole tree.
 *
 * Same arithmetic as `worktreeImageDigestOf` in the probe (1.3): take every
 * blob, ask imageSurfaceOf which ones the image contains, digest those. The
 * two MUST agree or the gate can never match a verdict — a real-git
 * equivalence test pins that (scripts/test-tide-image-gate.mjs).
 */
export function surfaceEntriesOf({ entries = [], dockerfileText = "" } = {}) {
  const surface = imageSurfaceOf({
    changedFiles: entries.map((entry) => entry.path),
    dockerfileText,
  });
  if (!surface.relevant) {
    return { relevant: false, matches: [], entries: [], digest: null };
  }
  const keep = new Set(surface.matches.map((match) => match.file));
  const kept = entries.filter((entry) => keep.has(entry.path));
  return {
    relevant: true,
    matches: surface.matches,
    entries: kept,
    digest: imageTreeDigest(kept),
  };
}

/** `git ls-tree -r -z` → `{path, blobSha}` for blobs only. */
export function parseLsTree(raw) {
  const entries = [];
  for (const row of String(raw ?? "").split("\0")) {
    if (!row) continue;
    const tab = row.indexOf("\t");
    if (tab === -1) continue;
    const meta = row.slice(0, tab).trim().split(/\s+/);
    const file = normalizeRepoPath(row.slice(tab + 1));
    if (meta.length < 3 || meta[1] !== "blob" || !file) continue;
    entries.push({ path: file, blobSha: meta[2] });
  }
  return entries;
}

/** `git status --porcelain=v1` lines → repo-relative paths (renames take the new side). */
export function parsePorcelain(raw) {
  const files = [];
  for (const line of String(raw ?? "").split(/\r?\n/)) {
    if (line.trim().length < 4) continue;
    let rest = line.slice(3).trim();
    if (rest.startsWith('"') && rest.endsWith('"')) rest = rest.slice(1, -1);
    const arrow = rest.lastIndexOf(" -> ");
    if (arrow !== -1) rest = rest.slice(arrow + 4);
    const file = normalizeRepoPath(rest);
    if (file) files.push(file);
  }
  return files;
}

export function usageText() {
  return [
    "usage: node scripts/tide-image-gate.mjs <plan|request|record|status> [flags]",
    "",
    "  plan    --change <id> --worktree <dir>      read-only: relevance, matches, sourceDigest",
    "  request --change <id> --worktree <dir>      snapshot → push tide-gate/<digest12> → dispatch (--dry-run: print, no push)",
    "  record  --digest <sourceDigest> --run <id>  recompute the run head tree, write a verdict",
    "  status  --digest <sourceDigest>             print the latest verdict",
    "",
    "exit: 0 ok · 1 runtime failure · 2 usage / refused judgement",
  ].join("\n");
}

// ── default adapters (real git / gh / fs) ───────────────────────────────────

function git(worktree, args, { env, timeout = 120_000 } = {}) {
  return execFileSync("git", ["-C", worktree, ...args], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    maxBuffer: 64 << 20,
  });
}

function pathLookup(bin, pathValue) {
  const dirs = String(pathValue ?? "").split(path.delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = path.join(dir, bin);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/**
 * Diff of the CHANGE, not of the current edit: committed cards on the branch
 * (diff against the merge-base with origin/main) plus live working-tree state.
 * A worker who already committed 1.1 still sees 1.1 in `plan`.
 */
export function listChangeFiles({ worktree, env = process.env } = {}) {
  const files = new Set();
  let base = null;
  try {
    base = String(git(worktree, ["merge-base", "origin/main", "HEAD"], { env })).trim();
  } catch {
    base = null;
  }
  if (base) {
    for (const file of String(git(worktree, ["diff", "--name-only", base], { env })).split("\n")) {
      if (file.trim()) files.add(normalizeRepoPath(file.trim()));
    }
  }
  const status = git(worktree, ["status", "--porcelain=v1", "--untracked-files=all"], { env });
  for (const file of parsePorcelain(status)) files.add(file);
  return [...files];
}

/**
 * Stage the worktree through a TEMPORARY index (D2) and, when asked, mint the
 * dangling commit that make-public-snapshot builds from. The repository's own
 * index and HEAD are never touched.
 */
export function settleSourceTree({
  worktree,
  changeId = "",
  needCommit = false,
  env = process.env,
} = {}) {
  if (!worktree || typeof worktree !== "string") throw new Error("worktree path required");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-image-gate-index-"));
  try {
    const gitEnv = { ...env, GIT_INDEX_FILE: path.join(tmp, "index") };
    const run = (args) => String(git(worktree, args, { env: gitEnv }));
    run(["add", "-A"]);
    const tree = run(["write-tree"]).trim();
    const entries = parseLsTree(run(["ls-tree", "-r", "-z", tree]));
    const dockerfileText = fs.readFileSync(path.join(worktree, "Dockerfile"), "utf8");
    const surface = surfaceEntriesOf({ entries, dockerfileText });
    let commit = null;
    if (needCommit && surface.relevant) {
      // F8: a clean worktree has no identity; commit-tree refuses without one.
      const identity = ["-c", "user.name=tide-image-gate", "-c", "user.email=tide-image-gate@local"];
      const message = `tide-image-gate ${changeId || "worktree"}`.trim();
      try {
        commit = run([...identity, "commit-tree", tree, "-p", "HEAD", "-m", message]).trim();
      } catch {
        commit = run([...identity, "commit-tree", tree, "-m", message]).trim();
      }
    }
    return { tree, entries, dockerfileText, surface, sourceDigest: surface.digest, commit };
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}

function realRunSnapshot(invocation) {
  try {
    const stdout = execFileSync(invocation.command, invocation.args, {
      cwd: invocation.cwd,
      env: invocation.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 45 * 60_000,
      maxBuffer: 64 << 20,
    });
    return { code: 0, stdout, stderr: "" };
  } catch (err) {
    return {
      code: typeof err?.status === "number" ? err.status : 1,
      stdout: String(err?.stdout ?? ""),
      stderr: `${String(err?.stderr ?? "")}${err?.message ? `\n${err.message}` : ""}`,
    };
  }
}

function realSnapshotDigestOf({ dir, env = process.env } = {}) {
  if (!dir) throw new Error("snapshot dir required");
  const commit = String(git(dir, ["rev-parse", "HEAD"], { env })).trim();
  const entries = parseLsTree(String(git(dir, ["ls-tree", "-r", "-z", "HEAD"], { env })));
  const dockerfileText = fs.readFileSync(path.join(dir, "Dockerfile"), "utf8");
  const surface = surfaceEntriesOf({ entries, dockerfileText });
  return { commit, entries, surface, digest: surface.digest };
}

/** rm -rf, but only ever under dist-opensource/ — mirrors the cleaning script's guard. */
function realRmrf(target) {
  const resolved = path.resolve(String(target ?? ""));
  const marker = `${path.sep}dist-opensource${path.sep}`;
  if (!resolved.includes(marker)) {
    throw new Error(`refusing to remove outside dist-opensource/: ${resolved}`);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}

function ghJson(args, env) {
  const out = execFileSync("gh", args, {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
    maxBuffer: 32 << 20,
  });
  return JSON.parse(out);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const realGit = {
  async push({ dir, url, branch, env = process.env }) {
    execFileSync("git", ["-C", dir, "push", "--force", url, `HEAD:refs/heads/${branch}`], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 180_000,
    });
  },
};

const realGh = {
  async workflowRun({ repo, ref, workflow, env = process.env }) {
    execFileSync("gh", ["workflow", "run", workflow, "--repo", repo, "--ref", ref], {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
    });
  },
  async latestRun({ repo, branch, env = process.env }) {
    // Dispatch is async on GitHub's side; the run can take a few seconds to appear.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const runs = ghJson(
        [
          "run",
          "list",
          "--repo",
          repo,
          "--branch",
          branch,
          "--limit",
          "1",
          "--json",
          "databaseId,status,conclusion,headSha,name",
        ],
        env,
      );
      if (Array.isArray(runs) && runs.length > 0) return runs[0];
      await sleep(2_000);
    }
    return null;
  },
  async getRun({ repo, runId, env = process.env }) {
    return ghJson(["api", `repos/${repo}/actions/runs/${runId}`], env);
  },
  async getCommit({ repo, sha, env = process.env }) {
    return ghJson(["api", `repos/${repo}/git/commits/${sha}`], env);
  },
  async getTree({ repo, treeSha, env = process.env }) {
    return ghJson(["api", `repos/${repo}/git/trees/${treeSha}?recursive=1`], env);
  },
  async readBlob({ repo, sha, env = process.env }) {
    const blob = ghJson(["api", `repos/${repo}/git/blobs/${sha}`], env);
    const encoding = blob?.encoding === "base64" ? "base64" : "utf8";
    return Buffer.from(String(blob?.content ?? ""), encoding).toString("utf8");
  },
};

// ── command implementations ─────────────────────────────────────────────────

function resolveWorktree(flags, rt) {
  const raw = typeof flags.worktree === "string" ? flags.worktree : ".";
  return path.resolve(rt.cwd, raw);
}

function requireFlag(flags, name) {
  const value = flags[name];
  if (typeof value !== "string" || value.trim() === "") {
    throw new UsageError(`missing required flag --${name}`);
  }
  return value.trim();
}

async function cmdPlan(flags, rt, io) {
  const worktree = resolveWorktree(flags, rt);
  const changeId = typeof flags.change === "string" ? flags.change : "(unspecified)";
  const files = await rt.listChangeFiles({ worktree, env: rt.env });
  const dockerfileText = rt.readFile(path.join(worktree, "Dockerfile"));
  const surface = imageSurfaceOf({ changedFiles: files, dockerfileText });

  io.out(`plan: change=${changeId} worktree=${worktree}`);
  io.out(`changedFiles:${files.length}`);
  io.out(`relevant:${surface.relevant}`);
  for (const match of surface.matches) io.out(`match:${match.file} rule:${match.rule}`);
  if (!surface.relevant) {
    io.out("sourceDigest:unavailable");
    io.out("not image-relevant");
    return EXIT_OK;
  }
  const settled = await rt.settleSourceTree({ worktree, changeId, needCommit: false, env: rt.env });
  if (!settled?.sourceDigest) {
    io.err("could not stage the worktree to compute sourceDigest");
    return EXIT_FAIL;
  }
  io.out(`sourceDigest:${settled.sourceDigest}`);
  io.out(`branch:${branchFor(settled.sourceDigest)}`);
  return EXIT_OK;
}

async function cmdRequest(flags, rt, io) {
  const worktree = resolveWorktree(flags, rt);
  const changeId = requireFlag(flags, "change");
  const dryRun = flags["dry-run"] === true;
  const repo = rt.env.TIDE_IMAGE_GATE_REPO || DEFAULT_MIRROR;
  const mirrorUrl = `https://github.com/${repo}.git`;

  const files = await rt.listChangeFiles({ worktree, env: rt.env });
  const dockerfileText = rt.readFile(path.join(worktree, "Dockerfile"));
  const surface = imageSurfaceOf({ changedFiles: files, dockerfileText });
  if (!surface.relevant) {
    // Expected success path for doc-only changes (the card prompt asks every
    // change to run this). No gitleaks, no snapshot, no push.
    io.out("not image-relevant");
    io.out(`change:${changeId}`);
    io.out(`changedFiles:${files.length}`);
    return EXIT_OK;
  }

  // F7: fail before the 2-minute staging work, with the one-line fix.
  if (!rt.which("gitleaks")) {
    io.err("gitleaks not found on PATH — request refuses to push an unscanned snapshot");
    io.err("install it first: brew install gitleaks (https://github.com/gitleaks/gitleaks)");
    return EXIT_REFUSED;
  }

  const settled = await rt.settleSourceTree({ worktree, changeId, needCommit: true, env: rt.env });
  if (!settled?.sourceDigest || !settled?.commit) {
    io.err("could not stage the worktree (git add -A / write-tree / commit-tree)");
    return EXIT_FAIL;
  }
  const sourceDigest = settled.sourceDigest;

  const prior = await rt.ledger.imageGateRequestFor(sourceDigest);
  if (prior) {
    // Same tree ⇒ same branch ⇒ the first dispatch already answers for it.
    io.out(`sourceDigest:${sourceDigest}`);
    io.out("reused:true");
    io.out(`branch:${prior.branch ?? branchFor(sourceDigest)}`);
    io.out(`runId:${prior.runId ?? "unknown"}`);
    return EXIT_OK;
  }

  const outDir = snapshotOutDir({ worktree, sourceDigest });
  const allowBehindMain = String(rt.env.TIDE_IMAGE_GATE_ALLOW_BEHIND_MAIN ?? "") === "1";
  const invocation = snapshotInvocation({
    worktree,
    commit: settled.commit,
    outDir,
    env: rt.env,
    allowBehindMain,
  });
  rt.rmrf(outDir); // stale slice from an earlier crashed run

  try {
    const snapshot = await rt.runSnapshot(invocation);
    if (snapshot.code !== EXIT_OK) {
      io.err(`make-public-snapshot failed (exit ${snapshot.code})`);
      const tail = String(snapshot.stderr ?? "").trim();
      if (tail) io.err(tail.split("\n").slice(-12).join("\n"));
      const combined = `${snapshot.stdout ?? ""}\n${snapshot.stderr ?? ""}`;
      if (/BEHIND origin\/main|behind .*origin\/main/i.test(combined)) {
        io.err(
          `hint: this worktree is behind origin/main — run \`git merge origin/main\` in ${worktree} and request again`,
        );
        io.err("      (or set TIDE_IMAGE_GATE_ALLOW_BEHIND_MAIN=1 to build a behind tree deliberately)");
      }
      return EXIT_FAIL;
    }

    const snapshotInfo = await rt.snapshotDigestOf({ dir: outDir, env: rt.env });
    const snapshotDigest = snapshotInfo.digest;
    if (!snapshotDigest) {
      io.err("cleaned snapshot has no image surface — refusing to push");
      return EXIT_FAIL;
    }
    const branch = branchFor(sourceDigest);

    if (dryRun) {
      io.out("dry-run: no push, no dispatch, no wave_events");
      io.out(`sourceDigest:${sourceDigest}`);
      io.out(`snapshotDigest:${snapshotDigest}`);
      io.out(`branch:${branch}`);
      io.out(`would run: git -C ${outDir} push --force ${mirrorUrl} HEAD:refs/heads/${branch}`);
      io.out(`would run: gh workflow run ${BUILD_WORKFLOW_FILE} --repo ${repo} --ref ${branch}`);
      if (allowBehindMain) io.out("would pass: --allow-behind-main");
      return EXIT_OK;
    }

    await rt.git.push({ dir: outDir, url: mirrorUrl, branch, env: rt.env });
    await rt.gh.workflowRun({ repo, ref: branch, workflow: BUILD_WORKFLOW_FILE, env: rt.env });
    const run = await rt.gh.latestRun({ repo, branch, env: rt.env });
    const runId = run?.databaseId ?? null;

    await rt.ledger.recordWaveEvent(IMAGE_GATE_WAVE_ID, IMAGE_GATE_REQUESTED, {
      changeId,
      sourceDigest,
      snapshotDigest,
      branch,
      headSha: snapshotInfo.commit,
      runId,
      at: rt.now(),
      lineageCheck: `${SNAPSHOT_LINEAGE_SWITCH}=1`,
      allowBehindMain,
    });

    io.out(`change:${changeId}`);
    io.out(`sourceDigest:${sourceDigest}`);
    io.out(`snapshotDigest:${snapshotDigest}`);
    io.out(`branch:${branch}`);
    io.out(`headSha:${snapshotInfo.commit}`);
    io.out(`runId:${runId ?? "unknown"}`);
    return EXIT_OK;
  } finally {
    // 用完即删：the slice is a build input, not a workspace.
    rt.rmrf(outDir);
  }
}

async function cmdRecord(flags, rt, io) {
  const sourceDigest = requireFlag(flags, "digest");
  const runId = requireFlag(flags, "run");
  const repo = rt.env.TIDE_IMAGE_GATE_REPO || DEFAULT_MIRROR;

  const requestEvent = await rt.ledger.imageGateRequestFor(sourceDigest);
  if (!requestEvent) {
    io.err(
      `判定必须先有请求: no ${IMAGE_GATE_REQUESTED} event for sourceDigest ${sourceDigest}; run \`node scripts/tide-image-gate.mjs request --change <id> --worktree .\` first`,
    );
    return EXIT_REFUSED;
  }

  const existing = await rt.ledger.latestImageGateVerdict(sourceDigest);
  if (existing && String(existing.runId ?? "") === runId) {
    io.out(`runId:${runId}`);
    io.out(`conclusion:${existing.conclusion ?? "unknown"}`);
    io.out("reused:true");
    return EXIT_OK;
  }

  const run = await rt.gh.getRun({ repo, runId, env: rt.env });
  if (run?.name !== BUILD_WORKFLOW_NAME) {
    io.err(`run ${runId} is not a ${BUILD_WORKFLOW_NAME} run (name=${run?.name ?? "?"})`);
    return EXIT_REFUSED;
  }
  if (run.status !== "completed") {
    io.err(`run ${runId} is ${run.status ?? "unknown"}, not completed — record it after the build finishes`);
    return EXIT_REFUSED;
  }

  const headSha = requestEvent.headSha || run.head_sha;
  if (!headSha) {
    io.err("request event has no headSha and the run has no head_sha — cannot recompute the tree");
    return EXIT_REFUSED;
  }
  const commit = await rt.gh.getCommit({ repo, sha: headSha, env: rt.env });
  const treeSha = commit?.tree?.sha;
  if (!treeSha) {
    io.err(`could not read the tree sha for ${headSha}`);
    return EXIT_FAIL;
  }
  const tree = await rt.gh.getTree({ repo, treeSha, env: rt.env });
  if (tree?.truncated) {
    io.err(`GitHub returned a truncated tree for ${treeSha} — cannot recompute the digest`);
    return EXIT_FAIL;
  }
  const entries = (tree?.tree ?? [])
    .filter((entry) => entry?.type === "blob")
    .map((entry) => ({ path: normalizeRepoPath(entry.path), blobSha: String(entry.sha ?? "") }));
  const dockerfileBlob = entries.find((entry) => /^Dockerfile(\..*)?$/.test(entry.path));
  const dockerfileText = dockerfileBlob
    ? await rt.gh.readBlob({ repo, sha: dockerfileBlob.blobSha, env: rt.env })
    : "";
  const surface = surfaceEntriesOf({ entries, dockerfileText });
  if (!surface.relevant) {
    io.err(`run ${runId} head tree has no image surface — refusing to record a verdict`);
    return EXIT_REFUSED;
  }
  if (surface.digest !== requestEvent.snapshotDigest) {
    const sample = surface.entries
      .slice(0, 8)
      .map((entry) => entry.path)
      .join(", ");
    io.err(
      `tree digest mismatch: request snapshotDigest=${requestEvent.snapshotDigest} but run head tree computes ${surface.digest}`,
    );
    io.err(`sample surface paths in run tree: ${sample}`);
    return EXIT_REFUSED;
  }

  const conclusion = run.conclusion ?? "unknown";
  await rt.ledger.recordWaveEvent(IMAGE_GATE_WAVE_ID, IMAGE_GATE_VERDICT, {
    sourceDigest,
    snapshotDigest: requestEvent.snapshotDigest,
    conclusion,
    runId,
    url: run.html_url ?? `https://github.com/${repo}/actions/runs/${runId}`,
    treeSha,
    at: rt.now(),
  });

  io.out(`runId:${runId}`);
  io.out(`conclusion:${conclusion}`);
  io.out(`snapshotDigest:${requestEvent.snapshotDigest}`);
  io.out(`treeSha:${treeSha}`);
  io.out("verdict:recorded");
  return EXIT_OK;
}

async function cmdStatus(flags, rt, io) {
  const sourceDigest = requireFlag(flags, "digest");
  const verdict = await rt.ledger.latestImageGateVerdict(sourceDigest);
  io.out(`sourceDigest:${sourceDigest}`);
  if (!verdict) {
    io.out("no verdict");
    return EXIT_OK;
  }
  io.out(`verdict:${verdict.conclusion ?? "unknown"}`);
  io.out(`runId:${verdict.runId ?? "unknown"}`);
  if (verdict.url) io.out(`url:${verdict.url}`);
  if (verdict.at) io.out(`at:${verdict.at}`);
  return EXIT_OK;
}

// ── runtime assembly + entry point ──────────────────────────────────────────

export function buildRuntime(overrides = {}) {
  const env = overrides.env ?? process.env;
  return {
    cwd: overrides.cwd ?? process.cwd(),
    env,
    now: overrides.now ?? (() => Date.now()),
    io:
      overrides.io ??
      {
        out: (line) => process.stdout.write(`${line}\n`),
        err: (line) => process.stderr.write(`${line}\n`),
      },
    ledger:
      overrides.ledger ?? { recordWaveEvent, imageGateRequestFor, latestImageGateVerdict },
    readFile: overrides.readFile ?? ((file) => fs.readFileSync(file, "utf8")),
    which: overrides.which ?? ((bin) => pathLookup(bin, env.PATH ?? process.env.PATH)),
    listChangeFiles: overrides.listChangeFiles ?? ((args) => listChangeFiles(args)),
    settleSourceTree: overrides.settleSourceTree ?? ((args) => settleSourceTree(args)),
    runSnapshot: overrides.runSnapshot ?? realRunSnapshot,
    snapshotDigestOf: overrides.snapshotDigestOf ?? ((args) => realSnapshotDigestOf(args)),
    rmrf: overrides.rmrf ?? realRmrf,
    git: overrides.git ?? realGit,
    gh: overrides.gh ?? realGh,
  };
}

export async function runCli(argv = [], overrides = {}) {
  const rt = buildRuntime(overrides);
  const io = rt.io;
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      io.err(`tide-image-gate: ${err.message}`);
      io.err(usageText());
      return EXIT_REFUSED;
    }
    throw err;
  }
  const { command, flags } = parsed;
  try {
    if (command === "plan") return await cmdPlan(flags, rt, io);
    if (command === "request") return await cmdRequest(flags, rt, io);
    if (command === "record") return await cmdRecord(flags, rt, io);
    if (command === "status") return await cmdStatus(flags, rt, io);
    io.err(`tide-image-gate: unknown command ${String(command ?? "(none)")}`);
    io.err(usageText());
    return EXIT_REFUSED;
  } catch (err) {
    if (err instanceof UsageError) {
      io.err(`tide-image-gate: ${err.message}`);
      io.err(usageText());
      return EXIT_REFUSED;
    }
    io.err(`tide-image-gate: ${err?.message ?? String(err)}`);
    return EXIT_FAIL;
  }
}

const invokedDirectly =
  typeof process.argv[1] === "string" &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  runCli(process.argv.slice(2), { cwd: path.resolve(scriptDir, "..") }).then((code) => {
    process.exitCode = code;
  });
}
