#!/usr/bin/env node
// tide-merge-queue-preview-ci 1.1 — preview-green lands atomically, preview-red /
// timeout only blocks that change. The land path is a real git worktree: the
// engine's contract is "the main tree becomes exactly the previewed tree", so a
// mocked object would not prove the thing the contract is about.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { DEFAULT_POLICY } from "../lib/tide-policy.js";
import { configureWaveLedgerDb, createTask, createWave, getWaveDb, listTaskEvents } from "../lib/wave-ledger.js";
import { acceptanceOfChange, createAcceptanceJudge, landingReadyChangesOf, mergeCardDoneGateOf, mergeCardLandedOf } from "./tide-merge-queue.mjs";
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
  preparePreviewWorktree,
  runMergeQueue,
} from "./tide-merge-queue.mjs";
import {
  MAIN_CI_INCIDENT_EVENT,
  changeOfCard,
  judgeBaselineOf,
  mainRedSplit,
  previewHoldsOf,
  previewVerdictOf,
  previewVerdictsOf,
  recordMainIncident,
  recordPreviewVerdicts,
  reportDetachedMainRed,
  recentSnapshots,
  snapshotScopeOf,
} from "./tide-ci-reader.mjs";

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
    let snapshotRef = null;
    const preview = createPreviewForChange({
      repoDir: fx.repo,
      snapshotRoot,
      judge: async () => ({ status: "green" }),
      runSnapshot: ({ worktree, outDir, ref }) => {
        snapshotRef = ref;
        snapshotHead = git(["rev-parse", "HEAD"], { cwd: worktree }).trim();
        snapshotTree = git(["rev-parse", "HEAD^{tree}"], { cwd: worktree }).trim();
        mkdirSync(outDir, { recursive: true });
        writeFileSync(path.join(outDir, "BUILD-INFO.json"), "snapshot\n");
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    const out = await preview({ changeId: "a", deliverySha: fx.a, timeoutMs: 5_000 });
    assert.equal(out.status, "green");
    assert.equal(snapshotRef, "preview/a", "the cutter must name the preview ref so the snapshot subject is scoped");
    let previewRefLeft = true;
    try { git(["rev-parse", "--verify", "refs/preview/a"], { cwd: fx.repo }); } catch { previewRefLeft = false; }
    assert.equal(previewRefLeft, false, "the evidence is the snapshot subject, not a lingering ref");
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

// ── 1.2: ci-reader preview verdicts + main-red fix-forward-only ─────────────

const SNAP_MAIN = "1".repeat(40);
const SNAP_PREVIEW_A = "2".repeat(40);
const SNAP_PREVIEW_B = "3".repeat(40);

function runsOf(conclusions) {
  return conclusions.map(([workflow, conclusion], i) => ({
    name: `${workflow} job ${i}`,
    status: conclusion === null ? "in_progress" : "completed",
    conclusion,
    path: `.github/workflows/${workflow}.yml`,
    runId: `r-${workflow}-${i}`,
  }));
}

function checksOf(conclusions) {
  const runs = runsOf(conclusions);
  const failed = runs.filter((r) => r.status === "completed" && !["success", "skipped", "neutral", "cancelled"].includes(r.conclusion));
  const pending = runs.filter((r) => r.status !== "completed");
  return { runs, failed, pending, total: runs.length, green: !failed.length && !pending.length };
}

test("snapshotScopeOf: main and preview subjects are told apart; an unmappable subject is null", () => {
  assert.deepEqual(snapshotScopeOf(`snapshot: paas gitee/main ${SNAP_MAIN}`), { kind: "main", changeId: null, baseSha: SNAP_MAIN });
  assert.deepEqual(snapshotScopeOf(`snapshot: paas ${SNAP_MAIN}`), { kind: "main", changeId: null, baseSha: SNAP_MAIN });
  assert.deepEqual(snapshotScopeOf(`snapshot: paas preview/tide-x ${SNAP_PREVIEW_A}`), { kind: "preview", changeId: "tide-x", baseSha: SNAP_PREVIEW_A });
  assert.equal(snapshotScopeOf(`snapshot: paas HEAD ${SNAP_MAIN}`), null, "a literal HEAD in the ref slot is not a mappable baseline");
  assert.equal(snapshotScopeOf("chore: something else"), null);
});

test("recentSnapshots: previews never enter the main baseline list; newest preview per change wins", () => {
  const main1 = "a".repeat(40);
  const newestPreview = "b".repeat(40);
  const olderPreview = "c".repeat(40);
  // gh returns newest first: the first preview line is the newest run of that
  // change, the second is superseded and must not outlive it.
  const lines = [
    `newest-main\tm0`,
    `${newestPreview}\tsnapshot: paas preview/change-a ${newestPreview}`,
    `${olderPreview}\tsnapshot: paas preview/change-a ${olderPreview}`,
    `${main1}\tsnapshot: paas gitee/main ${main1}`,
  ].join("\n");
  const scoped = recentSnapshots(6, { commits: lines });
  assert.deepEqual(scoped.main.map((s) => s.sha), [main1], "a preview must never become a main baseline");
  assert.deepEqual(scoped.previews.map((s) => s.sha), [newestPreview], "only the newest preview per change is kept");
  assert.equal(scoped.previews[0].scope.changeId, "change-a");
});

test("main red split: merge placeholders never join the CI wait (fix-forward only)", () => {
  const tasks = [
    { task_id: "bl-a--1.1", change_id: "a" },
    { task_id: "bl-a--merge", change_id: "a" },
    { task_id: "bl-b--2.1", change_id: "b" },
    { task_id: "bl-b--merge", change_id: "b" },
  ];
  const split = mainRedSplit(tasks);
  assert.deepEqual(split.ciRedIds, ["bl-a--1.1", "bl-b--2.1"]);
  assert.deepEqual(split.mergeCards, ["bl-a--merge", "bl-b--merge"]);
  assert.deepEqual(split.mergeWait, [], "main red MUST NOT create a merge-card CI wait");
  assert.equal(split.fixForward, true);
});

test("recordMainIncident: ordinary cards get ci_red + incident; merge cards get neither", () => {
  const tasks = [
    { task_id: "bl-a--1.1", change_id: "a" },
    { task_id: "bl-a--merge", change_id: "a" },
  ];
  const events = [];
  const ciRed = [];
  const out = recordMainIncident(tasks, { snapshot: SNAP_MAIN, scope: "main" }, {
    record: (id, kind, opts) => events.push({ id, kind, detail: opts.detail }),
    writeCiRed: (ids, detail) => ciRed.push({ ids, detail }),
  });
  assert.deepEqual(events.map((e) => [e.id, e.kind]), [["bl-a--1.1", MAIN_CI_INCIDENT_EVENT]], "merge card must not receive a CI event");
  assert.deepEqual(ciRed.map((x) => x.ids.map((t) => t.task_id)), [["bl-a--1.1"]], "merge card must not receive ci_red");
  assert.deepEqual(out.mergeWait, []);
  assert.equal(events[0].detail.scope, "main");
  assert.equal(events[0].detail.mergeWait.length, 0);
});

test("previewVerdictOf: a red preview blocks only its own change, never main", () => {
  const red = checksOf([["ci", "failure"], ["image", "success"]]);
  const verdict = previewVerdictOf({ sha: SNAP_PREVIEW_A, message: `snapshot: paas preview/change-a ${SNAP_PREVIEW_A}` }, red);
  assert.equal(verdict.status, "red");
  assert.equal(verdict.changeId, "change-a");
  assert.deepEqual(verdict.blocksBatches, ["change-a"]);
  assert.equal(verdict.blocksMain, false);
  assert.equal(previewVerdictOf({ sha: SNAP_MAIN, message: `snapshot: paas gitee/main ${SNAP_MAIN}` }, red), null, "main snapshots are not preview verdicts");
});

test("previewVerdictsOf + previewHoldsOf: red peer batch stays off the queue's other batch", () => {
  const green = checksOf([["ci", "success"]]);
  const red = checksOf([["ci", "failure"]]);
  const pending = checksOf([["ci", null]]);
  const verdicts = previewVerdictsOf([
    { sha: SNAP_MAIN, message: `snapshot: paas gitee/main ${SNAP_MAIN}`, checks: red },
    { sha: SNAP_PREVIEW_A, message: `snapshot: paas preview/change-a ${SNAP_PREVIEW_A}`, checks: green },
    { sha: SNAP_PREVIEW_B, message: `snapshot: paas preview/change-b ${SNAP_PREVIEW_B}`, checks: red },
  ]);
  assert.deepEqual(verdicts.map((v) => [v.changeId, v.status]), [["change-a", "green"], ["change-b", "red"]], "only previews are judged");
  const tasks = [
    { task_id: "bl-change-a--1.1", change_id: "change-a" },
    { task_id: "bl-change-b--1.1", change_id: "change-b" },
    { task_id: "bl-change-b--merge", change_id: "change-b" },
  ];
  const holds = previewHoldsOf(tasks, verdicts);
  assert.deepEqual(holds.map((g) => [g.changeId, g.taskIds]), [["change-b", ["bl-change-b--1.1"]]], "merge placeholder is the queue's, not a CI hold");
  // Pending preview is not a verdict yet; the judge must not accuse it.
  assert.equal(previewVerdictOf({ sha: SNAP_PREVIEW_A, message: `snapshot: paas preview/change-a ${SNAP_PREVIEW_A}` }, pending)?.status, "pending");
});

test("recordPreviewVerdicts: red preview writes once, only on that batch; pending stays silent", () => {
  const tasks = [
    { task_id: "bl-change-a--1.1", change_id: "change-a" },
    { task_id: "bl-change-b--1.1", change_id: "change-b" },
  ];
  const state = { processed: [] };
  const written = [];
  const events = [];
  const red = { snapshot: SNAP_PREVIEW_A, changeId: "change-a", status: "red", blocksBatches: ["change-a"] };
  const pending = { snapshot: SNAP_PREVIEW_B, changeId: "change-b", status: "pending", blocksBatches: ["change-b"] };
  const first = recordPreviewVerdicts(tasks, [red, pending], {
    state,
    writeCiRed: (ids, detail) => written.push({ ids, detail }),
    record: (id, kind, opts) => events.push({ id, kind, detail: opts.detail }),
  });
  assert.deepEqual(first.map((g) => g.changeId), ["change-a"], "pending is not a verdict");
  assert.deepEqual(written.map((w) => w.ids.map((t) => t.task_id)), [["bl-change-a--1.1"]], "preview writes name the held change's cards only");
  assert.ok(events.every((e) => e.id === "bl-change-a--1.1"), "peer batch gets no event");
  assert.ok(!state.processed.includes(`preview:${SNAP_PREVIEW_B}`), "pending is not consumed");
  recordPreviewVerdicts(tasks, [red], { state, writeCiRed: () => { throw new Error("must not rewrite"); } });
  assert.ok(state.processed.includes(`preview:${SNAP_PREVIEW_A}`), "red preview recorded once");
});

test("judgeBaselineOf: pinGreenBaseline picks the newest GREEN snapshot, not the newest red", () => {
  const snaps = [
    { sha: "newest-red", giteeBase: "base1" },
    { sha: "newer-red", giteeBase: "base2" },
    { sha: "older-green", giteeBase: "base3" },
  ];
  const checks = { "newest-red": checksOf([["ci", "failure"]]), "newer-red": checksOf([["ci", "failure"]]), "older-green": checksOf([["ci", "success"]]) };
  const picked = judgeBaselineOf(snaps, { probe: (sha) => checks[sha], pinGreenBaseline: true });
  assert.equal(picked.snap.sha, "older-green");
  assert.equal(picked.pinned, true);
  assert.equal(picked.reason, "newest_green_snapshot");
  // Without a green snapshot, judgeBaselineOf must not claim a pinned baseline:
  // that is the honest "no baseline" answer, not "newest red is green".
  const noneGreen = judgeBaselineOf(snaps.slice(0, 2), { probe: (sha) => checks[sha], pinGreenBaseline: true });
  assert.equal(noneGreen.pinned, false);
  assert.equal(noneGreen.reason, "no_green_snapshot");
  // pinGreenBaseline=false keeps the old newest-snapshot behaviour.
  const unpinned = judgeBaselineOf(snaps, { probe: (sha) => checks[sha], pinGreenBaseline: false });
  assert.equal(unpinned.snap.sha, "newest-red");
});

test("previewVerdictsOf: a probe failure is an explicit unknown, never silent not-ready", () => {
  // gh can fail transiently. Folding that into "no check-runs yet" (null
  // checks → notReady → no verdict) made an unreadable preview look
  // green-ish; the verdict must say unknown and name the change, while the
  // writer (which acts on reds only) must not hold anything on it.
  const verdicts = previewVerdictsOf(
    [{ sha: SNAP_PREVIEW_A, message: `snapshot: paas preview/change-a ${SNAP_PREVIEW_A}` }],
    { probe: () => { throw new Error("gh down"); } },
  );
  assert.equal(verdicts.length, 1);
  assert.equal(verdicts[0].status, "unknown");
  assert.equal(verdicts[0].probeFailed, true);
  assert.deepEqual(verdicts[0].blocksBatches, ["change-a"]);
  assert.equal(verdicts[0].blocksMain, false);
  const written = recordPreviewVerdicts(
    [{ task_id: "bl-change-a--1.1", change_id: "change-a" }],
    verdicts,
    { state: { processed: [] }, record: () => { throw new Error("must not write unknown"); } },
  );
  assert.deepEqual(written, [], "unknown is not a verdict: the writer holds nothing");
});

test("recentSnapshots: a preview flood cannot evict the main baselines the judge needs", () => {
  // The 50-commit window is finite. If preview pushes fill it, every main
  // baseline scrolls out and the reader answers "no main snapshot" for the
  // whole flood — the exact freeze this change removes, one layer up.
  const lines = [];
  for (let i = 0; i < 40; i += 1) {
    const sha = String(i).padStart(2, "0").repeat(20).slice(0, 40);
    lines.push(`${sha}\tsnapshot: paas preview/change-${i} ${sha}`);
  }
  const main1 = "f".repeat(40);
  const main2 = "e".repeat(40);
  lines.push(`${main1}\tsnapshot: paas gitee/main ${main1}`);
  lines.push(`${main2}\tsnapshot: paas gitee/main ${main2}`);
  const scoped = recentSnapshots(6, { commits: lines.join("\n") });
  assert.deepEqual(scoped.main.map((s) => s.sha), [main1, main2], "main baselines past a preview flood are still found");
  assert.equal(scoped.previews.length, 3, "previews stay capped at max(3)");
  assert.equal(scoped.previews[0].scope.changeId, "change-0", "newest preview first");
});

test("changeOfCard: explicit column wins, the bl-<change>--<seg> id is the fallback, guesses are refused", () => {
  assert.equal(changeOfCard({ task_id: "bl-a--1.1", change_id: "a" }), "a");
  assert.equal(changeOfCard({ task_id: "bl-a--1.1" }), "a", "legacy row without change_id");
  assert.equal(changeOfCard({ task_id: "bl-tide-x-preview-ci--merge", change_id: null }), "tide-x-preview-ci", "merge suffix is not part of the change id");
  assert.equal(changeOfCard({ task_id: "bl-x--review-verify" }), "x", "a hyphenated segment is still a segment");
  assert.equal(changeOfCard({ task_id: "demo" }), null, "an arbitrary id must not become a change");
  assert.equal(changeOfCard({}), null);
});

test("previewHoldsOf: a card with no change_id still joins its batch AND a merge card is excluded", () => {
  const verdict = { changeId: "a", status: "red", snapshot: SNAP_PREVIEW_A };
  const tasks = [
    { task_id: "bl-a--1.1" }, // pre-fix row without change_id: the id prefix is the fallback
    { task_id: "bl-a--1.2", change_id: "a" },
    { task_id: "bl-a--merge", change_id: "a" },
    { task_id: "bl-b--1.1", change_id: "b" },
  ];
  const holds = previewHoldsOf(tasks, [verdict]);
  assert.deepEqual(holds.map((g) => [g.changeId, g.taskIds]), [["a", ["bl-a--1.1", "bl-a--1.2"]]], "merge card and peer change stay out");
});

test("recordPreviewVerdicts --dry-run: a pending preview is not printed as held (write path parity)", () => {
  // The dry-run path must mirror the write path (red only). Before this, a
  // pending preview printed "held batch X only" in --dry-run while the real
  // run wrote nothing — the preview report contradicted its own writer.
  const tasks = [{ task_id: "bl-change-a--1.1", change_id: "change-a" }];
  const pending = { snapshot: SNAP_PREVIEW_A, changeId: "change-a", status: "pending", blocksBatches: ["change-a"] };
  const groups = recordPreviewVerdicts(tasks, [pending], { state: { processed: [] }, dryRun: true });
  assert.deepEqual(groups, [], "pending is not a verdict: dry-run must not claim a hold");
  const red = { snapshot: SNAP_PREVIEW_B, changeId: "change-a", status: "red", blocksBatches: ["change-a"] };
  const redGroups = recordPreviewVerdicts(tasks, [red], { state: { processed: [] }, dryRun: true });
  assert.deepEqual(redGroups.map((g) => g.changeId), ["change-a"], "dry-run still shows a real red hold");
});

test("judgeBaselineOf: newest-red + no green changes jaw behaviour (it must not claim a green pin)", () => {
  // Negative-direction probe of the REAL decision rule: the production shape is
  // "newest is pending, an older one is green" (measured on the mirror today:
  // c722bdee3 pending=8 → picked 770596460). This case pins the other side —
  // with only reds there is NO green baseline, so pinGreenBaseline must answer
  // pinned:false rather than silently promoting the newest red.
  const newest = { sha: "newest-red", giteeBase: "base1" };
  const older = { sha: "older-red", giteeBase: "base2" };
  const checks = { "newest-red": checksOf([["ci", "failure"]]), "older-red": checksOf([["ci", "failure"]]) };
  const picked = judgeBaselineOf([newest, older], { probe: (sha) => checks[sha], pinGreenBaseline: true });
  assert.equal(picked.pinned, false);
  assert.equal(picked.greenIdx, -1);
  assert.equal(picked.reason, "no_green_snapshot");
});

test("reportDetachedMainRed: a main red already reported is not written twice (idempotent by sha)", () => {
  const red = checksOf([["ci", "failure"]]);
  const snap = { sha: SNAP_MAIN, scope: { kind: "main" } };
  const tasks = [{ task_id: "bl-change-a--1.1", change_id: "change-a" }];
  const state = { processed: [] };
  const writes = [];
  const deps = {
    state,
    tasks,
    rerun: { rerun: [], reason: "no rerunnable run" },
    fileFixes: () => [],
    record: (id, kind, opts) => writes.push([id, kind, opts.detail.mergeWait.length]),
    writeCiRed: () => {},
    say: { error: () => {} },
  };
  const first = reportDetachedMainRed(snap, red, deps);
  const second = reportDetachedMainRed(snap, red, deps);
  assert.equal(first.incident, true);
  assert.equal(second.already, true, "the same sha must answer already");
  assert.equal(writes.length, 1, "one incident event per sha, never two");
});

test("reportDetachedMainRed: red main creates an incident, not a merge wait; no rerun is faked", () => {
  const red = checksOf([["ci", "failure"]]);
  const snap = { sha: SNAP_MAIN, scope: { kind: "main" } };
  const tasks = [
    { task_id: "bl-change-a--1.1", change_id: "change-a" },
    { task_id: "bl-change-a--merge", change_id: "change-a" },
  ];
  const state = { processed: [] };
  const events = [];
  const out = reportDetachedMainRed(snap, red, {
    state,
    tasks,
    rerun: { rerun: [], reason: "no rerunnable run" },
    fileFixes: () => [],
    record: (id, kind, opts) => events.push({ id, kind, detail: opts.detail }),
    writeCiRed: () => {},
    say: { error: () => {} },
  });
  assert.equal(out.incident, true);
  assert.deepEqual(events.map((e) => e.id), ["bl-change-a--1.1"], "merge card gets no incident event");
  assert.deepEqual(state.lastProcessed.mergeWait, []);
  assert.equal(state.lastProcessed.fixForward, true);
  assert.ok(state.processed.includes(`red:${SNAP_MAIN}`));
  // A rerun request without a real runner must NOT mark the rerun as done —
  // otherwise the next round judges the red as final.
  const state2 = { processed: [] };
  const deferred = reportDetachedMainRed(snap, red, {
    state: state2,
    tasks,
    rerun: { rerun: ["r-1"], reason: "first failure rerunnable" },
    fileFixes: () => [],
    writeCiRed: () => {},
    say: { error: () => {} },
  });
  assert.equal(deferred.deferred, true);
  assert.deepEqual(state2.processed, [], "no rerun marker may be written without the rerun");
});

test("real upstream: the cutter's own preview snapshot subject parses as a per-change preview", () => {
  const fx = makeFixture({ snapshotTooling: true });
  let prepared = null;
  try {
    // The preview engine's real worktree step, then the real cutter. The only
    // thing asserted here is the shape the reader consumes: the commit subject
    // the snapshot tool actually writes for `--ref preview/<change>`.
    prepared = preparePreviewWorktree({ repoDir: fx.repo, changeId: "a", deliverySha: fx.a, mainRef: "main" });
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    git(["update-ref", "refs/preview/a", prepared.head], { cwd: prepared.worktree });
    const outDir = path.join(prepared.worktree, "dist-opensource", "previews", "snapshot");
    const cut = spawnSync(process.execPath, [
      path.join(prepared.worktree, "scripts", "make-public-snapshot.mjs"),
      "--ref", "preview/a",
      "--out", path.relative(prepared.worktree, outDir),
      "--stack", fx.repo,
      "--skip-gitleaks",
    ], {
      cwd: prepared.worktree,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...ENV,
        SNAPSHOT_SKIP_LINE_CHECK: "1",
        SNAPSHOT_SKIP_LINEAGE_CHECK: "1",
      },
    });
    assert.equal(cut.status, 0, `${cut.stdout}\n${cut.stderr}`);
    const subject = git(["log", "-1", "--format=%s"], { cwd: outDir }).trim();
    assert.match(subject, /^snapshot: paas preview\/a [0-9a-f]{7,40}$/);
    const scope = snapshotScopeOf(subject);
    assert.equal(scope.kind, "preview");
    assert.equal(scope.changeId, "a");
    assert.ok(prepared.head.startsWith(scope.baseSha), "the subject names the rebased preview head (the cutter writes it short)");
    // The real subject feeds the real verdict path end to end.
    const verdict = previewVerdictOf({ sha: prepared.head, message: subject }, checksOf([["ci", "failure"]]));
    assert.equal(verdict.changeId, "a");
    assert.deepEqual(verdict.blocksBatches, ["a"]);
  } finally {
    try { prepared?.cleanup?.(); } catch { /* already removed */ }
    fx.cleanup();
  }
});

// ── the dispatch entry (tide-merge-queue-wiring 1.1) ────────────────────────
//
// The engine above shipped with NO caller: measured 2026-12-24, `grep` found
// comments only, PG `task_events` had 0 `merge_queue.%` rows, and
// merge_backlog_hours only grew. These tests drive the REAL entry —
// `tide merge-queue`, byte-for-byte the command tide-launch.sh now runs —
// against a real git repo and a real ledger. Only the CI verdict is injected
// (the labelled `--preview-verdict` seam), so a pass here means the scheduler
// can land, not that a mock said ok.

const LEDGER_ENV = (root) => ({
  ...ENV,
  PLATFORM_DATA_DIR: path.join(root, "plat"),
  TIDE_DB: path.join(root, "ledger.db"),
});

function runTideMergeQueue(args, { cwd = REPO, env = {} } = {}) {
  return spawnSync(process.execPath, [path.join(REPO, "scripts", "tide.mjs"), "merge-queue", ...args], {
    cwd,
    encoding: "utf8",
    timeout: 180_000,
    env: { ...ENV, ...env },
  });
}

function jsonOf(result) {
  const start = String(result.stdout ?? "").indexOf("{");
  assert.ok(start >= 0, `no JSON on stdout: ${result.stdout}\n${result.stderr}`);
  return JSON.parse(result.stdout.slice(start));
}

/**
 * Seed the REAL ledger (same schema, same API) with one landing-ready change:
 * every non-merge card done, the merge placeholder still open.
 */
function seedLedger(dbPath, fx, changes) {
  configureWaveLedgerDb(dbPath, { explicit: true });
  const wave = createWave({ capacity: 3 });
  const db = getWaveDb();
  for (const change of changes) {
    const workId = `bl-${change}--1.1`;
    createTask({
      taskId: workId,
      waveId: wave.waveId,
      changeId: change,
      repo: fx.repo,
      baseSha: fx.main,
      branch: `drive/${change}`,
      kind: "implement",
      acceptance: [{ id: "a", kind: "command-succeeds", target: "true" }],
    });
    db.prepare("UPDATE task_ledger SET status='done' WHERE task_id=?").run(workId);
    const mergeId = `bl-${change}--merge`;
    createTask({
      taskId: mergeId,
      waveId: wave.waveId,
      changeId: change,
      repo: fx.repo,
      baseSha: fx.main,
      branch: `drive/${change}`,
      kind: "merge",
      acceptance: [{ id: "m", kind: "artifact-exists", target: "merge" }],
    });
    db.prepare("UPDATE task_ledger SET status='ready' WHERE task_id=?").run(mergeId);
  }
  return { waveId: wave.waveId };
}

function ledgerEvents(dbPath, taskId) {
  configureWaveLedgerDb(dbPath, { explicit: true });
  return listTaskEvents(taskId);
}

function kindsOf(events) {
  return (events ?? []).map((event) => String(event.kind ?? ""));
}

test("discovery: landing-ready = all non-merge cards done + merge card still open (skips are named)", () => {
  const { candidates, skips } = landingReadyChangesOf([
    { task_id: "bl-a--1.1", change_id: "a", kind: "implement", status: "done" },
    { task_id: "bl-a--merge", change_id: "a", kind: "merge", status: "ready" },
    { task_id: "bl-b--1.1", change_id: "b", kind: "implement", status: "blocked" },
    { task_id: "bl-b--merge", change_id: "b", kind: "merge", status: "ready" },
    { task_id: "bl-c--1.1", change_id: "c", kind: "implement", status: "done" },
    { task_id: "bl-d--1.1", change_id: "d", kind: "implement", status: "done" },
    { task_id: "bl-d--merge", change_id: "d", kind: "merge", status: "done" },
  ]);
  assert.deepEqual(candidates.map((item) => item.changeId), ["a"]);
  assert.equal(candidates[0].deliveryRef, "drive/a");
  assert.equal(candidates[0].mergeCardId, "bl-a--merge");
  assert.deepEqual(
    skips.map((item) => [item.changeId, item.reason]),
    [["b", "pending_cards"], ["c", "no_merge_card"], ["d", "merge_card_done"]],
    "every skip is named — a silently dropped change is how a 47-card backlog hides",
  );
  assert.deepEqual(skips[0].pending.map((card) => card.taskId), ["bl-b--1.1"]);
});

test("discovery: cancelled non-merge cards are terminal and queued merge cards are open", () => {
  const { candidates, skips } = landingReadyChangesOf([
    { task_id: "bl-a", change_id: "a", kind: "implement", status: "cancelled" },
    { task_id: "bl-a--1.1", change_id: "a", kind: "implement", status: "done" },
    { task_id: "bl-a--review", change_id: "a", kind: "review", status: "cancelled" },
    { task_id: "bl-a--verify", change_id: "a", kind: "verify", status: "cancelled" },
    { task_id: "bl-a--merge", change_id: "a", kind: "merge", status: "ready" },
    { task_id: "bl-b--1.1", change_id: "b", kind: "implement", status: "done" },
    { task_id: "bl-b--merge", change_id: "b", kind: "merge", status: "queued" },
  ]);
  assert.deepEqual(candidates.map((item) => item.changeId), ["a", "b"]);
  assert.equal(candidates[0].mergeCardStatus, "ready");
  assert.equal(candidates[1].mergeCardStatus, "queued");
  assert.deepEqual(skips, []);
});

test("entry: `tide merge-queue --run` discovers from the ledger and lands both green previews with changeId + readable merge_queue.*", async () => {
  const fx = makeFixture();
  const db = path.join(fx.root, "ledger.db");
  try {
    seedLedger(db, fx, ["a", "b"]);
    const result = runTideMergeQueue([
      "--run", "--json",
      "--repo", fx.repo, "--main-worktree", fx.repo, "--main-ref", "main",
      "--db", db, "--preview-verdict", "a:green,b:green", "--no-push",
    ], { env: LEDGER_ENV(fx.root) });
    assert.equal(result.status, 0, `exit ${result.status}\n${result.stderr}`);
    const out = jsonOf(result);
    assert.deepEqual(out.discovery.candidates.map((item) => item.changeId), ["a", "b"], "discovery read the real ledger rows");
    assert.deepEqual(out.landed.map((item) => item.changeId), ["a", "b"]);
    assert.deepEqual(out.blocked, []);

    for (const item of out.landed) {
      assert.ok(item.commitSha, `${item.changeId} must have a real main commit`);
      const message = git(["show", "-s", "--format=%B", item.commitSha], { cwd: fx.repo });
      assert.match(message, new RegExp(`changeId: ${item.changeId}`), "the landing commit carries changeId");
      // Events are written onto the merge card — the operator's read face.
      const events = ledgerEvents(db, `bl-${item.changeId}--merge`);
      const kinds = kindsOf(events);
      assert.ok(kinds.includes(MERGE_QUEUE_EVENT.attempt), `attempt missing: ${JSON.stringify(kinds)}`);
      assert.ok(kinds.includes(MERGE_QUEUE_EVENT.green), `green missing: ${JSON.stringify(kinds)}`);
      assert.ok(kinds.includes(MERGE_QUEUE_EVENT.landed), `landed missing: ${JSON.stringify(kinds)}`);
      const gate = mergeCardDoneGateOf({ events, deliveryOnMain: true });
      assert.equal(gate.allowed, true, "landed event + delivery in main ⇒ the merge card may close");
    }
    assert.ok(existsSync(path.join(fx.repo, "a.txt")) && existsSync(path.join(fx.repo, "b.txt")));
    assert.equal(git(["rev-parse", "HEAD"], { cwd: fx.repo }).trim(), out.landed.at(-1).commitSha);
  } finally {
    fx.cleanup();
  }
});

test("entry: one red preview blocks ONLY that batch — the peer batch still lands and neither card leaks into the other", async () => {
  const fx = makeFixture();
  const db = path.join(fx.root, "ledger.db");
  try {
    seedLedger(db, fx, ["a", "b"]);
    const result = runTideMergeQueue([
      "--run", "--json",
      "--repo", fx.repo, "--main-worktree", fx.repo, "--main-ref", "main",
      "--db", db, "--preview-verdict", "a:green,b:red", "--no-push",
    ], { env: LEDGER_ENV(fx.root) });
    assert.equal(result.status, 1, `a blocked batch is exit 1\n${result.stderr}`);
    const out = jsonOf(result);
    assert.deepEqual(out.landed.map((item) => item.changeId), ["a"]);
    assert.deepEqual(out.blocked.map((item) => item.changeId), ["b"]);
    assert.equal(out.blocked[0].reason, "preview_injected_red");
    assert.equal(out.blocked[0].attempts, 2, "red retries to maxAttemptsBeforeBlocked, then blocks");
    assert.ok(existsSync(path.join(fx.repo, "a.txt")), "green batch landed");
    assert.ok(!existsSync(path.join(fx.repo, "b.txt")), "red batch must NOT land");

    // A2 at the ledger level: the red batch's verdicts never reach the peer card,
    // and no merge card is turned into a CI wait (`skip_ci_pending`).
    const redEvents = ledgerEvents(db, "bl-b--merge");
    const redKinds = kindsOf(redEvents);
    assert.ok(redKinds.includes(MERGE_QUEUE_EVENT.red), `red missing: ${JSON.stringify(redKinds)}`);
    assert.ok(redKinds.includes(MERGE_QUEUE_EVENT.blocked), `blocked missing: ${JSON.stringify(redKinds)}`);
    assert.ok(!redKinds.includes(MERGE_QUEUE_EVENT.landed), "a blocked batch must not claim a land");
    assert.deepEqual(ledgerEvents(db, "bl-a--merge").filter((event) => String(event.kind).includes("blocked")), [], "peer card is untouched");

    // merge card done gate: not landed ⇒ not done, even though P1's delivery is
    // in main for `a` only.
    assert.deepEqual(mergeCardDoneGateOf({ events: redEvents, deliveryOnMain: false }).reason, "delivery_not_on_main");
    assert.equal(mergeCardDoneGateOf({ events: redEvents, deliveryOnMain: true }).allowed, false, "P1 alone is not enough without a landed event");
  } finally {
    fx.cleanup();
  }
});

test("entry: a delivery already in main gets its landed evidence (already_ancestor) instead of stalling forever", async () => {
  const fx = makeFixture();
  const db = path.join(fx.root, "ledger.db");
  try {
    git(["merge", "--ff-only", "drive/a"], { cwd: fx.repo });
    const mainBefore = git(["rev-parse", "HEAD"], { cwd: fx.repo }).trim();
    seedLedger(db, fx, ["a"]);
    const result = runTideMergeQueue([
      "--run", "--json",
      "--repo", fx.repo, "--main-worktree", fx.repo, "--main-ref", "main",
      "--db", db, "--preview-verdict", "a:green", "--no-push",
    ], { env: LEDGER_ENV(fx.root) });
    assert.equal(result.status, 0, result.stderr);
    const out = jsonOf(result);
    assert.deepEqual(out.landed, [{ changeId: "a", deliverySha: out.landed[0].deliverySha, reason: "already_ancestor" }]);
    assert.equal(git(["rev-parse", "HEAD"], { cwd: fx.repo }).trim(), mainBefore, "already-landed work is not re-committed");
    const events = ledgerEvents(db, "bl-a--merge");
    const landed = mergeCardLandedOf({ events });
    assert.equal(landed?.reason, "already_ancestor", "the branch may be gone; the ledger still supplies the evidence");
    assert.deepEqual(mergeCardDoneGateOf({ events, deliveryOnMain: true }).reason, "already_ancestor");
  } finally {
    fx.cleanup();
  }
});

test("entry: --run refuses without a judge (judge_unconfigured, exit 2) and writes nothing", async () => {
  const fx = makeFixture();
  const db = path.join(fx.root, "ledger.db");
  try {
    seedLedger(db, fx, ["a"]);
    const result = runTideMergeQueue([
      "--run", "--json", "--repo", fx.repo, "--main-worktree", fx.repo,
      "--db", db, "--no-push",
    ], { env: { ...LEDGER_ENV(fx.root), TIDE_PREVIEW_JUDGE: "none" } });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /judge_unconfigured/, "the refusal is named, never a silent red");
    const kinds = kindsOf(ledgerEvents(db, "bl-a--merge"));
    assert.deepEqual(kinds.filter((kind) => kind.startsWith("merge_queue.")), [], "an unjudged round writes no verdict events");
  } finally {
    fx.cleanup();
  }
});

test("judge: the acceptance judge runs the change's own declared commands in the previewed tree (green AND red)", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "tide-merge-judge-"));
  const worktree = path.join(root, "wt");
  mkdirSync(path.join(worktree, "openspec", "changes", "probe"), { recursive: true });
  const planFile = path.join(worktree, "openspec", "changes", "probe", "tasks.yaml");
  const writePlan = (command) => writeFileSync(planFile, [
    "review_verify: combined",
    "tasks:",
    '  - id: "1.1"',
    "    kind: implement",
    "    role: tide-implementer",
    "    change: probe",
    "    files:",
    "      - a.txt",
    "    acceptance:",
    "      - id: green",
    "        kind: command-succeeds",
    `        command: "${command}"`,
    "        cls: codeable",
    "",
  ].join("\n"));
  try {
    writePlan("true");
    const decl = acceptanceOfChange({ treeRoot: worktree, changeId: "probe" });
    assert.equal(decl.found, true);
    assert.equal(decl.acceptance.length, 1, "the change's declared acceptance is what gets run");
    const judge = createAcceptanceJudge();
    const green = await judge({ changeId: "probe", worktree });
    assert.equal(green.status, "green", JSON.stringify(green));
    // The same declaration, now failing: the judge must be able to go red —
    // otherwise "green" would mean "the criterion never ran".
    writePlan("false");
    const red = await judge({ changeId: "probe", worktree });
    assert.equal(red.status, "red");
    assert.equal(red.reason, "acceptance_red");
    const noTree = await judge({ changeId: "probe", worktree: path.join(root, "absent") });
    assert.equal(noTree.reason, "acceptance_no_preview_tree", "a missing tree is unknown-as-red, never green");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("wiring: the dispatch plane invokes the queue — launcher round + tide verb (removing either turns this red)", () => {
  const launcher = readFileSync(path.join(REPO, "scripts", "tide-launch.sh"), "utf8");
  const tideCli = readFileSync(path.join(REPO, "scripts", "tide.mjs"), "utf8");
  // This is the negative control for the whole card: with the old code (engine,
  // no call site) every match below is absent — a 617h backlog and 0 events.
  const round = /maint_run mergequeue [^\n]*merge-queue --run[^\n]*--max/.exec(launcher);
  assert.ok(round, "tide-launch.sh must run a `tide merge-queue --run` round (the 队列轮)");
  assert.match(tideCli, /"merge-queue"/, "tide must expose the merge-queue verb");
  assert.match(tideCli, /tide-merge-queue\.mjs/, "the verb must dispatch to the engine module");
});

