#!/usr/bin/env node
// tide-merge-queue-preview-ci 1.1 — preview-green lands atomically, preview-red /
// timeout only blocks that change. The land path is a real git worktree: the
// engine's contract is "the main tree becomes exactly the previewed tree", so a
// mocked object would not prove the thing the contract is about.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { DEFAULT_POLICY } from "../lib/tide-policy.js";
import { isSnapshotExcluded, snapshotCutsOf } from "./make-public-snapshot.mjs";
import {
  MERGE_QUEUE_EVENT,
  createJudgeFromEnv,
  createPreviewForChange,
  defaultRunSnapshot,
  landChangeAtomic,
  landMessageFor,
  mergeQueuePolicyOf,
  normalizePreviewResult,
  persistSnapshot,
  runMergeQueue,
} from "./tide-merge-queue.mjs";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

const ENV = (() => {
  const clean = { ...process.env };
  for (const key of Object.keys(clean)) if (key.startsWith("GIT_")) delete clean[key];
  return clean;
})();

function git(args, { cwd } = {}) {
  return execFileSync("git", cwd ? ["-C", cwd, ...args] : args, {
    encoding: "utf8",
    env: ENV,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * A real git repo with a main worktree and one delivery branch:
 *   main      base commit
 *   drive/a   adds a.txt (preview green in the happy-path tests)
 *   drive/b   adds b.txt (red in the isolated-red test)
 */
function makeFixture({ snapshotTooling = false } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "tide-merge-queue-"));
  const repo = path.join(root, "repo");
  git(["init", "-q", "-b", "main", repo]);
  git(["config", "user.name", "tide-test"], { cwd: repo });
  git(["config", "user.email", "tide-test@example.invalid"], { cwd: repo });
  writeFileSync(path.join(repo, "base.txt"), "base\n");
  git(["add", "base.txt"], { cwd: repo });
  git(["commit", "-q", "-m", "base"], { cwd: repo });

  if (snapshotTooling) {
    mkdirSync(path.join(repo, "scripts", "lib"), { recursive: true });
    cpSync(path.join(REPO, "scripts", "make-public-snapshot.mjs"), path.join(repo, "scripts", "make-public-snapshot.mjs"));
    cpSync(path.join(REPO, "scripts", "lib", "entrypoint.mjs"), path.join(repo, "scripts", "lib", "entrypoint.mjs"));
    writeFileSync(path.join(repo, "scripts", "unit-shard.mjs"), "// fixture unit runner\n");
    writeFileSync(path.join(repo, "README.md"), "readme /products/base [中文](README.zh-CN.md)\n");
    writeFileSync(path.join(repo, "README.zh-CN.md"), "zh /products/base [English](README.md)\n");
    writeFileSync(path.join(repo, "LICENSE"), "license\n");
    writeFileSync(path.join(repo, ".gitleaks.toml"), "[allowlist]\n");
    git(["add", "-A"], { cwd: repo });
    git(["commit", "-q", "-m", "snapshot tooling"], { cwd: repo });
  }

  const makeLane = (branch, file) => {
    git(["checkout", "-q", "-b", branch, "main"], { cwd: repo });
    writeFileSync(path.join(repo, file), `${file} content\n`);
    git(["add", file], { cwd: repo });
    git(["commit", "-q", "-m", `delivery ${branch}`], { cwd: repo });
    const sha = git(["rev-parse", "HEAD"], { cwd: repo }).trim();
    git(["checkout", "-q", "main"], { cwd: repo });
    return sha;
  };

  const a = makeLane("drive/a", "a.txt");
  const b = makeLane("drive/b", "b.txt");
  const main = git(["rev-parse", "HEAD"], { cwd: repo }).trim();
  return { root, repo, main, a, b, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function events() {
  const out = [];
  return { out, record: (changeId, kind, detail) => out.push({ changeId, kind, detail }) };
}

test("policy defaults come from lib/tide-policy.js (trainBatchSize=3, previewTimeoutMin=30, maxAttemptsBeforeBlocked=2)", () => {
  const policy = mergeQueuePolicyOf(DEFAULT_POLICY);
  assert.equal(policy.trainBatchSize, 3);
  assert.equal(policy.previewTimeoutMin, 30);
  assert.equal(policy.maxAttemptsBeforeBlocked, 2);
  assert.equal(policy.pinGreenBaseline, true);
});

test("preview green → every green preview lands exactly once, with changeId in the main commit", async () => {
  const fx = makeFixture();
  try {
    const seen = events();
    const result = await runMergeQueue({
      repoDir: fx.repo,
      mainWorktree: fx.repo,
      mainSha: fx.main,
      changes: [
        { changeId: "a", deliveryRef: "drive/a", mainWorktree: fx.repo },
        { changeId: "b", deliveryRef: "drive/b", mainWorktree: fx.repo },
      ],
      previewFor: async ({ changeId, deliverySha }) => ({ status: "green", previewSha: deliverySha, treeSha: null }),
      land: async (input) => landChangeAtomic(input),
      recordEvent: seen.record,
    });

    assert.deepEqual(result.landed.map((item) => item.changeId), ["a", "b"]);
    assert.deepEqual(result.blocked, []);
    for (const item of result.landed) {
      assert.ok(item.commitSha, `${item.changeId} must have a real main commit`);
      const message = git(["show", "-s", "--format=%B", item.commitSha], { cwd: fx.repo });
      assert.match(message, new RegExp(`changeId: ${item.changeId}`), "the landing commit must carry changeId");
    }
    assert.equal(git(["rev-parse", "HEAD"], { cwd: fx.repo }).trim(), result.landed.at(-1).commitSha);
    assert.ok(existsSync(path.join(fx.repo, "a.txt")), "a.txt landed");
    assert.ok(existsSync(path.join(fx.repo, "b.txt")), "b.txt landed");
    assert.equal(seen.out.filter((event) => event.kind === MERGE_QUEUE_EVENT.landed).length, 2);
  } finally {
    fx.cleanup();
  }
});

test("preview red only blocks that change; the next change still lands", async () => {
  const fx = makeFixture();
  try {
    const seen = events();
    const verdict = { a: "green", b: "red" };
    const attempts = { a: 0, b: 0 };
    const result = await runMergeQueue({
      repoDir: fx.repo,
      mainWorktree: fx.repo,
      mainSha: fx.main,
      changes: [
        { changeId: "a", deliveryRef: "drive/a", mainWorktree: fx.repo },
        { changeId: "b", deliveryRef: "drive/b", mainWorktree: fx.repo },
      ],
      previewFor: async ({ changeId }) => {
        attempts[changeId] += 1;
        return { status: verdict[changeId], reason: "preview_ci_red" };
      },
      land: async (input) => landChangeAtomic(input),
      recordEvent: seen.record,
    });

    assert.deepEqual(result.landed.map((item) => item.changeId), ["a"]);
    assert.deepEqual(result.blocked.map((item) => item.changeId), ["b"]);
    assert.equal(result.blocked[0].reason, "preview_ci_red");
    assert.equal(attempts.b, 2, "preview red retries to maxAttemptsBeforeBlocked");
    assert.equal(attempts.a, 1, "green change previewed once");
    assert.equal(result.blocked[0].attempts, 2);
    assert.ok(existsSync(path.join(fx.repo, "a.txt")), "green batch landed");
    assert.ok(!existsSync(path.join(fx.repo, "b.txt")), "red batch must not land");
    const blocked = seen.out.filter((event) => event.kind === MERGE_QUEUE_EVENT.blocked);
    assert.equal(blocked.length, 1);
    assert.equal(blocked[0].changeId, "b");
    assert.equal(blocked[0].detail.reason, "preview_ci_red");
  } finally {
    fx.cleanup();
  }
});

test("preview timeout retries to maxAttemptsBeforeBlocked, then blocks only that change", async () => {
  const fx = makeFixture();
  try {
    const seen = events();
    const attempts = { a: 0, b: 0 };
    const result = await runMergeQueue({
      repoDir: fx.repo,
      mainWorktree: fx.repo,
      mainSha: fx.main,
      policy: { previewTimeoutMin: 1, maxAttemptsBeforeBlocked: 2, pinGreenBaseline: true, trainBatchSize: 3 },
      changes: [
        { changeId: "a", deliveryRef: "drive/a", mainWorktree: fx.repo },
        { changeId: "b", deliveryRef: "drive/b", mainWorktree: fx.repo },
      ],
      previewFor: async ({ changeId }) => {
        attempts[changeId] += 1;
        if (changeId === "a") return { status: "timeout", reason: "preview_timeout_elapsed" };
        return { status: "green" };
      },
      land: async (input) => landChangeAtomic(input),
      recordEvent: seen.record,
    });

    assert.equal(attempts.a, 2, "timed-out change retried to maxAttemptsBeforeBlocked");
    assert.equal(attempts.b, 1, "other change is previewed once (no retry storm)");
    assert.deepEqual(result.blocked.map((item) => item.changeId), ["a"]);
    assert.equal(result.blocked[0].reason, "preview_timeout");
    assert.equal(result.blocked[0].attempts, 2);
    assert.deepEqual(result.landed.map((item) => item.changeId), ["b"]);
    assert.equal(seen.out.filter((event) => event.kind === MERGE_QUEUE_EVENT.retry).length, 1);
  } finally {
    fx.cleanup();
  }
});

test("a green preview with no land worktree is blocked, never reported landed", async () => {
  const fx = makeFixture();
  try {
    const result = await runMergeQueue({
      repoDir: fx.repo,
      mainWorktree: null,
      changes: [{ changeId: "a", deliveryRef: "drive/a" }],
      previewFor: async () => ({ status: "green" }),
      land: async () => ({ ok: false, reason: "no_main_worktree" }),
    });
    assert.deepEqual(result.landed, []);
    assert.equal(result.blocked[0].reason, "no_main_worktree");
  } finally {
    fx.cleanup();
  }
});

test("unknown judge is red, never green (no judge → nothing lands)", async () => {
  assert.equal(normalizePreviewResult({ status: "unknown", reason: "no_preview_judge" }).status, "red");
  assert.equal(normalizePreviewResult({ status: "green" }).status, "green");
});

test("createPreviewForChange previews the rebase candidate (main + delivery), not the raw delivery tree", async () => {
  const fx = makeFixture();
  const snapshotRoot = path.join(fx.root, "snapshots");
  try {
    let snapshotHead = null;
    let snapshotTree = null;
    const preview = createPreviewForChange({
      repoDir: fx.repo,
      snapshotRoot,
      judge: async () => ({ status: "green" }),
      runSnapshot: ({ worktree, outDir }) => {
        snapshotHead = git(["rev-parse", "HEAD"], { cwd: worktree }).trim();
        snapshotTree = git(["rev-parse", "HEAD^{tree}"], { cwd: worktree }).trim();
        mkdirSync(outDir, { recursive: true });
        writeFileSync(path.join(outDir, "BUILD-INFO.json"), "snapshot\n");
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    const out = await preview({ changeId: "a", deliverySha: fx.a, timeoutMs: 5_000 });
    assert.equal(out.status, "green");
    assert.ok(out.previewSha, "preview head is the rebased candidate");
    assert.ok(out.treeSha, "preview reports the tree the land must reproduce");
    assert.equal(snapshotHead, out.previewSha, "snapshot was cut from the preview candidate");
    assert.equal(snapshotTree, out.treeSha);
    assert.equal(git(["merge-base", "--is-ancestor", fx.main, out.previewSha], { cwd: fx.repo }), "", "preview candidate descends from main");
    assert.ok(existsSync(path.join(out.snapshotDir, "BUILD-INFO.json")), "snapshot persisted for evidence");
    assert.match(git(["show", "-s", "--format=%B", out.previewSha], { cwd: fx.repo }), /delivery drive\/a/);
    // The candidate contains main's base.txt AND the delivery's a.txt.
    assert.ok(existsSync(path.join(snapshotRoot, "a-snapshot", "BUILD-INFO.json")));
    assert.equal(git(["cat-file", "-t", `${out.previewSha}^{tree}`], { cwd: fx.repo }).trim(), "tree");
  } finally {
    fx.cleanup();
  }
});

test("defaultRunSnapshot really cuts a scrubbed snapshot in a throwaway repo", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "tide-snapshot-real-"));
  const repo = path.join(root, "repo");
  try {
    git(["init", "-q", "-b", "main", repo]);
    git(["config", "user.name", "tide-test"], { cwd: repo });
    git(["config", "user.email", "tide-test@example.invalid"], { cwd: repo });
    writeFileSync(path.join(repo, "README.md"), "readme /products/base [中文](README.zh-CN.md)\n");
    writeFileSync(path.join(repo, "README.zh-CN.md"), "zh /products/base [English](README.md)\n");
    writeFileSync(path.join(repo, "LICENSE"), "license\n");
    writeFileSync(path.join(repo, ".gitleaks.toml"), "[allowlist]\n");
    mkdirSync(path.join(repo, "scripts", "lib"), { recursive: true });
    cpSync(path.join(REPO, "scripts", "make-public-snapshot.mjs"), path.join(repo, "scripts", "make-public-snapshot.mjs"));
    cpSync(path.join(REPO, "scripts", "lib", "entrypoint.mjs"), path.join(repo, "scripts", "lib", "entrypoint.mjs"));
    writeFileSync(path.join(repo, "scripts", "unit-shard.mjs"), "// fixture unit runner\n");
    writeFileSync(path.join(repo, "DEPLOY.md"), "internal\n");
    git(["add", "-A"], { cwd: repo });
    git(["commit", "-q", "-m", "fixture"], { cwd: repo });

    const outDir = path.join(repo, "dist-opensource", "previews", "snapshot");
    const result = defaultRunSnapshot({
      worktree: repo,
      outDir,
      timeoutMs: 30_000,
      extraArgs: ["--skip-gitleaks"],
      env: { ...process.env, SNAPSHOT_SKIP_LINE_CHECK: "1", SNAPSHOT_SKIP_LINEAGE_CHECK: "1" },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const info = JSON.parse(readFileSync(path.join(outDir, "BUILD-INFO.json"), "utf8"));
    assert.equal(info.baseRef, "HEAD");
    assert.equal(info.baseCommit, git(["rev-parse", "HEAD"], { cwd: repo }).trim());
    assert.ok(existsSync(path.join(outDir, "README.md")), "overlay shipped");
    assert.ok(!existsSync(path.join(outDir, "DEPLOY.md")), "internal runbook excluded");
    assert.ok(!existsSync(path.join(outDir, "openspec", "changes")), "change archives excluded");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("defaultRunSnapshot maps its own timeout to a timeout verdict (not a red CI claim)", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "tide-snapshot-timeout-"));
  try {
    const script = path.join(root, "scripts");
    mkdirSync(script, { recursive: true });
    writeFileSync(path.join(script, "make-public-snapshot.mjs"), "setTimeout(() => {}, 60_000);\n");
    const result = defaultRunSnapshot({ worktree: root, outDir: path.join(root, "dist-opensource", "x"), timeoutMs: 50 });
    assert.equal(result.status, 124);
    assert.equal(result.timedOut, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("landChangeAtomic refuses when main's squash tree differs from the previewed tree", async () => {
  const fx = makeFixture();
  try {
    // A preview that claims the wrong tree must not be trusted: the landing is
    // re-derived from the real index and compared before any commit is written.
    const out = landChangeAtomic({
      mainWorktree: fx.repo,
      changeId: "a",
      deliverySha: fx.a,
      mainRef: "main",
      preview: { treeSha: "0".repeat(40) },
      message: landMessageFor("a"),
    });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "preview_tree_mismatch");
    assert.equal(git(["rev-parse", "HEAD"], { cwd: fx.repo }).trim(), fx.main, "a refused landing must not move main");
    assert.equal(git(["status", "--porcelain"], { cwd: fx.repo }).trim(), "", "a refused landing must clean the index");
  } finally {
    fx.cleanup();
  }
});

test("createJudgeFromEnv: no command is unknown (null), 0 is green, non-zero is red", async () => {
  assert.equal(createJudgeFromEnv({ env: {} }), null);
  const green = createJudgeFromEnv({ env: { TIDE_PREVIEW_JUDGE_CMD: `"${process.execPath}" -e "process.exit(0)"` } });
  const red = createJudgeFromEnv({ env: { TIDE_PREVIEW_JUDGE_CMD: `"${process.execPath}" -e "process.exit(3)"` } });
  assert.equal((await green({ changeId: "a", timeoutMs: 5_000 })).status, "green");
  const verdict = await red({ changeId: "a", timeoutMs: 5_000 });
  assert.equal(verdict.status, "red");
  assert.equal(verdict.reason, "judge_exit_3");
});

test("real preview snapshot + real judge + real land: main ends on exactly the previewed tree", async () => {
  const fx = makeFixture({ snapshotTooling: true });
  const snapshotRoot = path.join(fx.root, "snapshots");
  try {
    const preview = createPreviewForChange({
      repoDir: fx.repo,
      snapshotRoot,
      judge: async () => ({ status: "green" }),
      snapshotArgs: ["--skip-gitleaks"],
    });
    const out = await preview({ changeId: "a", deliverySha: fx.a, timeoutMs: 30_000 });
    assert.equal(out.status, "green", JSON.stringify(out));
    assert.ok(out.snapshotDir && existsSync(path.join(out.snapshotDir, "BUILD-INFO.json")), "the real cutter produced BUILD-INFO");
    const landed = landChangeAtomic({
      mainWorktree: fx.repo,
      changeId: "a",
      deliverySha: fx.a,
      mainRef: "main",
      preview: out,
      message: landMessageFor("a", { previewSha: out.previewSha, snapshotDir: out.snapshotDir }),
    });
    assert.equal(landed.ok, true, JSON.stringify(landed));
    assert.equal(git(["rev-parse", "HEAD^{tree}"], { cwd: fx.repo }).trim(), out.treeSha, "main tree is exactly the previewed tree");
    assert.ok(existsSync(path.join(fx.repo, "a.txt")));
  } finally {
    fx.cleanup();
  }
});

test("the preview cutter reuses make-public-snapshot's own exclude/scrub tables (no second rulebook)", () => {
  const cuts = snapshotCutsOf();
  assert.ok(cuts.excludePaths.includes("DEPLOY.md"), "internal runbook stays excluded");
  assert.ok(cuts.excludePrefixes.includes("openspec/changes/"), "change archives stay excluded");
  assert.ok(cuts.overlayFiles.includes("README.md"), "public overlay is declared");
  assert.ok(cuts.scrubs.length > 0, "scrub table is exported (queue must not fork it)");
  assert.equal(isSnapshotExcluded("DEPLOY.md"), true);
  assert.equal(isSnapshotExcluded("openspec/changes/x/proposal.md"), true);
  assert.equal(isSnapshotExcluded("scripts/tide-merge-queue.mjs"), false);
});

test("landMessageFor carries changeId and the preview coordinates", () => {
  const message = landMessageFor("tide-x", { previewSha: "p1", snapshotSha: "s1", snapshotDir: "/tmp/s1" });
  assert.match(message, /changeId: tide-x/);
  assert.match(message, /preview: p1/);
  assert.match(message, /snapshot: s1/);
});

test("persistSnapshot copies a snapshot to a stable path", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "tide-persist-"));
  try {
    const from = path.join(root, "from");
    mkdirSync(from, { recursive: true });
    writeFileSync(path.join(from, "f.txt"), "x\n");
    const target = persistSnapshot({ fromDir: from, repoDir: root, changeId: "a", snapshotRoot: path.join(root, "out") });
    assert.ok(existsSync(path.join(target, "f.txt")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
