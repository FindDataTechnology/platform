// ── Isolated workspace: one private workspace/branch per task ────────────────
//
// us-cw-isolated-workspace acceptance:
//   A1  two parallel tasks editing different files of the SAME repo run in
//       their own worktrees/branches; neither task's change shows up in the
//       other's workspace or branch
//   A2  a task ends while its workspace still holds uncollected artifacts:
//       collection/recycling lands them on a branch first, or names the
//       retention path — it never wipes the workspace indiscriminately
//
// Real git repos, real worktrees, real host (no mock git).
//   node --test test/isolated-workspace.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { createRunWorkbenchHost } from "../server/run-workbench-host.js";
import { branchForWorkbench, readArtifactRecords } from "../lib/workspace-artifacts.js";

const run = promisify(execFile);
const SEED_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Seed",
  GIT_AUTHOR_EMAIL: "seed@example.invalid",
  GIT_COMMITTER_NAME: "Seed",
  GIT_COMMITTER_EMAIL: "seed@example.invalid",
};

async function git(args, cwd, env = SEED_ENV) {
  const { stdout } = await run("git", args, { cwd, env });
  return stdout.trim();
}

async function tmp(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
}

async function gitRepo() {
  const dir = await tmp("iw-repo");
  await git(["init", "-q", "-b", "main"], dir);
  await git(["config", "user.email", "seed@example.invalid"], dir);
  await git(["config", "user.name", "Seed"], dir);
  await fs.writeFile(path.join(dir, "a.txt"), "seed a\n");
  await fs.writeFile(path.join(dir, "b.txt"), "seed b\n");
  await git(["add", "a.txt", "b.txt"], dir);
  await git(["commit", "-q", "-m", "seed"], dir);
  return dir;
}

const savedKeep = process.env.WORKBENCH_KEEP_DAYS;
test.before(() => {
  delete process.env.WORKBENCH_KEEP_DAYS; // immediate removal path (release/sweep contract)
});
test.after(() => {
  if (savedKeep === undefined) delete process.env.WORKBENCH_KEEP_DAYS;
  else process.env.WORKBENCH_KEEP_DAYS = savedKeep;
});

// ── A1: parallel tasks in one repo never see each other's changes ────────────

test("A1: two parallel tasks get distinct worktrees + branches; neither change appears in the other workspace", async () => {
  const repo = await gitRepo();
  const seed = await git(["rev-parse", "HEAD"], repo);
  const dataRoot = await tmp("iw-data");
  const host = createRunWorkbenchHost({ base: repo, dataRoot });

  const [taskA, taskB] = await Promise.all([
    host.acquire({ id: "task-a", sourceTag: { memberId: "agent-a" } }, { claimRef: "claim-a" }),
    host.acquire({ id: "task-b", sourceTag: { memberId: "agent-b" } }, { claimRef: "claim-b" }),
  ]);
  assert.equal(taskA.backend, "worktree");
  assert.equal(taskB.backend, "worktree");
  assert.notEqual(taskA.cwd, taskB.cwd, "each task owns its own working directory");
  assert.notEqual(taskA.workbenchRef, taskB.workbenchRef);

  // Both tasks run at the same time, each editing a different file of the repo.
  await Promise.all([
    fs.writeFile(path.join(taskA.cwd, "a.txt"), "a edit\n"),
    fs.writeFile(path.join(taskB.cwd, "b.txt"), "b edit\n"),
  ]);

  // Neither task's change appears in the other's workspace.
  assert.equal(await fs.readFile(path.join(taskA.cwd, "a.txt"), "utf8"), "a edit\n");
  assert.equal(await fs.readFile(path.join(taskA.cwd, "b.txt"), "utf8"), "seed b\n", "B's edit is absent from A");
  assert.equal(await fs.readFile(path.join(taskB.cwd, "b.txt"), "utf8"), "b edit\n");
  assert.equal(await fs.readFile(path.join(taskB.cwd, "a.txt"), "utf8"), "seed a\n", "A's edit is absent from B");
  // The shared base working tree is untouched too.
  assert.equal(await fs.readFile(path.join(repo, "a.txt"), "utf8"), "seed a\n");
  assert.equal(await fs.readFile(path.join(repo, "b.txt"), "utf8"), "seed b\n");

  const [relA, relB] = await Promise.all([host.release(taskA), host.release(taskB)]);
  assert.ok(relA.removed.includes(taskA.cwd));
  assert.ok(relB.removed.includes(taskB.cwd));

  // Each task's work landed on its OWN branch, containing only its own change.
  const branchA = branchForWorkbench(taskA.workbenchRef);
  const branchB = branchForWorkbench(taskB.workbenchRef);
  assert.notEqual(branchA, branchB);
  assert.deepEqual(
    (await git(["diff", "--name-only", seed, branchA], repo)).split("\n").filter(Boolean),
    ["a.txt"],
    "branch A carries only A's file",
  );
  assert.deepEqual(
    (await git(["diff", "--name-only", seed, branchB], repo)).split("\n").filter(Boolean),
    ["b.txt"],
    "branch B carries only B's file",
  );
  assert.equal(await git(["show", `${branchA}:a.txt`], repo), "a edit");
  assert.equal(await git(["show", `${branchA}:b.txt`], repo), "seed b", "B's change is not on A's branch");
  assert.equal(await git(["show", `${branchB}:b.txt`], repo), "b edit");
  assert.equal(await git(["show", `${branchB}:a.txt`], repo), "seed a", "A's change is not on B's branch");
});

test("A1: same task id without a claim handle still gets two independent worktrees (no bare-id reuse)", async () => {
  const repo = await gitRepo();
  const dataRoot = await tmp("iw-data");
  const host = createRunWorkbenchHost({ base: repo, dataRoot });

  const [one, two] = await Promise.all([
    host.acquire({ id: "same-task" }, null),
    host.acquire({ id: "same-task" }, null),
  ]);
  assert.notEqual(one.workbenchRef, two.workbenchRef);
  assert.notEqual(one.cwd, two.cwd);
  await fs.writeFile(path.join(one.cwd, "a.txt"), "one\n");
  assert.equal(await fs.readFile(path.join(two.cwd, "a.txt"), "utf8"), "seed a\n");
  await host.release(one);
  await host.release(two);
});

// ── A2: uncollected artifacts land on a branch or keep a named path ──────────

test("A2: ending a task with uncollected artifacts lands them on its branch before the workspace is removed", async () => {
  const repo = await gitRepo();
  const seed = await git(["rev-parse", "HEAD"], repo);
  const dataRoot = await tmp("iw-data");
  const host = createRunWorkbenchHost({ base: repo, dataRoot });

  const wb = await host.acquire({ id: "task-end", sourceTag: { memberId: "agent-e" } }, { claimRef: "claim-end" });
  await fs.writeFile(path.join(wb.cwd, "output.txt"), "collected by branch\n");

  // Caller never called preserve(): release itself must collect first.
  const rel = await host.release(wb);
  assert.equal(rel.preserved?.ok, true);
  assert.equal(rel.preserved?.skipped, false);
  assert.equal(rel.preserved?.committed, true);
  assert.equal(rel.preserved?.branch, branchForWorkbench("claim-end"));
  assert.ok(rel.removed.includes(wb.cwd), "the directory is removed only after landing on the branch");

  const branch = branchForWorkbench("claim-end");
  assert.equal(await git(["rev-parse", `refs/heads/${branch}`], repo), rel.preserved.commitSha);
  assert.deepEqual(
    (await git(["diff", "--name-only", seed, branch], repo)).split("\n").filter(Boolean),
    ["output.txt"],
  );
  assert.equal(await git(["show", `${branch}:output.txt`], repo), "collected by branch");
  const rec = (await readArtifactRecords({ repoDir: repo })).find((r) => r.branch === branch);
  assert.ok(rec, "the retention is recorded beside the branch");
  assert.equal(rec.agentId, "agent-e");
  assert.equal(rec.taskId, "task-end");
});

test("A2: release keeps the workspace and names its path when the branch landing fails (no wipe)", async () => {
  const repo = await gitRepo();
  const dataRoot = await tmp("iw-data");
  const host = createRunWorkbenchHost({ base: repo, dataRoot });

  const wb = await host.acquire({ id: "task-hook", sourceTag: { memberId: "agent-h" } }, { claimRef: "claim-hook" });
  await fs.writeFile(path.join(wb.cwd, "precious.txt"), "must survive\n");

  // A failing pre-commit hook makes landing on the branch fail for real.
  const hooks = await tmp("iw-hooks");
  await fs.writeFile(path.join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await git(["config", "core.hooksPath", hooks], repo);

  const rel = await host.release(wb);
  assert.equal(rel.preserved?.ok, false, "branch landing failed and is reported as such");
  assert.equal(rel.retained?.path, wb.cwd, "the retention path is named instead of clearing");
  assert.deepEqual(rel.removed, [], "nothing was removed");
  assert.equal(
    await fs.readFile(path.join(wb.cwd, "precious.txt"), "utf8"),
    "must survive\n",
    "the uncollected artifact stays intact on disk",
  );

  // Once the failure is gone, a later release can still collect it properly.
  await git(["config", "--unset", "core.hooksPath"], repo);
  const retry = await host.release(wb);
  assert.equal(retry.preserved?.ok, true);
  assert.ok(retry.removed.includes(wb.cwd));
  assert.equal(await git(["show", `${branchForWorkbench("claim-hook")}:precious.txt`], repo), "must survive");
});

test("A2: sweeping an orphaned worktree bench lands its artifacts on a branch before removal", async () => {
  const repo = await gitRepo();
  const seed = await git(["rev-parse", "HEAD"], repo);
  const dataRoot = await tmp("iw-data");
  const ownerHost = createRunWorkbenchHost({ base: repo, dataRoot });

  const orphan = await ownerHost.acquire(
    { id: "task-orphan", sourceTag: { memberId: "agent-o" } },
    { claimRef: "claim-orphan" },
  );
  await fs.writeFile(path.join(orphan.cwd, "orphan.txt"), "left by a killed run\n");
  // The owning process is "dead": a fresh host has no live marks for that bench.
  const sweepingHost = createRunWorkbenchHost({ base: repo, dataRoot });
  const swept = await sweepingHost.sweep();

  assert.ok(swept.removed.includes(orphan.cwd), "the orphan workspace is reaped");
  const landed = (swept.preserved ?? []).find((p) => p.ref === "claim-orphan");
  assert.ok(landed, "the sweeper reports the branch it landed artifacts on");
  const branch = branchForWorkbench("claim-orphan");
  assert.equal(landed.branch, branch);
  assert.equal(await git(["rev-parse", `refs/heads/${branch}`], repo), landed.commitSha);
  assert.deepEqual(
    (await git(["diff", "--name-only", seed, branch], repo)).split("\n").filter(Boolean),
    ["orphan.txt"],
  );
  assert.equal(await git(["show", `${branch}:orphan.txt`], repo), "left by a killed run");
  const rec = (await readArtifactRecords({ repoDir: repo })).find((r) => r.branch === branch);
  assert.ok(rec, "sweep kept attribution from the bench metadata");
  assert.equal(rec.agentId, "agent-o");
  assert.equal(rec.taskId, "task-orphan");
  assert.equal(await fs.stat(orphan.cwd).then(() => true, () => false), false, "worktree directory is gone after landing");
});

test("A2: sweeping a clean orphaned worktree bench creates no branch (only artifacts are preserved)", async () => {
  const repo = await gitRepo();
  const dataRoot = await tmp("iw-data");
  const ownerHost = createRunWorkbenchHost({ base: repo, dataRoot });
  const clean = await ownerHost.acquire({ id: "task-clean" }, { claimRef: "claim-clean" });

  const sweepingHost = createRunWorkbenchHost({ base: repo, dataRoot });
  const swept = await sweepingHost.sweep();
  assert.ok(swept.removed.includes(clean.cwd));
  assert.equal(swept.preserved, undefined, "nothing was preserved");
  assert.equal(await git(["branch", "--list", "workbench/*"], repo), "", "no stray branch for a clean bench");
});

test("A2: a non-git directory bench with uncollected output is retained with its path, not wiped", async () => {
  const base = await tmp("iw-plain");
  const dataRoot = await tmp("iw-data");
  const host = createRunWorkbenchHost({ base, dataRoot });

  const wb = await host.acquire({ id: "dir-task" }, { claimRef: "claim-dir" });
  assert.equal(wb.backend, "directory");
  await fs.writeFile(path.join(wb.cwd, "report.md"), "uncollected output\n");

  const rel = await host.release(wb);
  assert.equal(rel.retained?.path, wb.cwd);
  assert.match(rel.retained?.reason ?? "", /uncollected artifacts/);
  assert.equal(
    await fs.readFile(path.join(wb.cwd, "report.md"), "utf8"),
    "uncollected output\n",
    "the directory and its artifact are kept",
  );

  // Once collected/promoted, release is allowed to clean it up.
  const cleaned = await host.release(wb, { collected: true });
  assert.deepEqual(cleaned.removed, [wb.cwd]);
  await assert.rejects(() => fs.stat(wb.cwd));
});

test("A2: sweeping a non-git directory bench with uncollected output retains it and names the path", async () => {
  const base = await tmp("iw-plain");
  const dataRoot = await tmp("iw-data");
  const ownerHost = createRunWorkbenchHost({ base, dataRoot });
  const dirty = await ownerHost.acquire({ id: "dir-orphan" }, { claimRef: "claim-dir-orphan" });
  const clean = await ownerHost.acquire({ id: "dir-clean" }, { claimRef: "claim-dir-clean" });
  await fs.writeFile(path.join(dirty.cwd, "left.txt"), "keep me\n");

  const sweepingHost = createRunWorkbenchHost({ base, dataRoot });
  const swept = await sweepingHost.sweep();

  assert.ok(swept.removed.includes(clean.cwd), "an empty bench is still reaped");
  assert.ok(!swept.removed.includes(dirty.cwd), "a bench with uncollected output is not wiped");
  const kept = (swept.retained ?? []).find((r) => r.ref === "claim-dir-orphan");
  assert.ok(kept, "the retained bench is reported by name");
  assert.equal(kept.retentionPath, dirty.cwd);
  assert.match(kept.reason, /uncollected artifacts/);
  assert.equal(await fs.readFile(path.join(dirty.cwd, "left.txt"), "utf8"), "keep me\n");
});