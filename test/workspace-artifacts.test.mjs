// ── Workspace artifacts: persist across session end + attribute every change ──
//
// us-cw-artifacts-persist acceptance:
//   A1  a task's committed files survive the session ending: recoverable from
//       its branch/record and continuable in a fresh worktree
//   A2  two agents acting successively in one workspace: every change is
//       attributable to a specific agent/task (commit trailers/author or record),
//       and unattributed leftovers are named rather than lumped anonymously
//
//   node --test test/workspace-artifacts.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import {
  WORKSPACE_ARTIFACT_SCHEMA,
  auditWorkspaceChanges,
  branchForWorkbench,
  preserveWorkspaceArtifacts,
  readArtifactRecords,
  resolvePersistedArtifacts,
  resumeWorkspaceFromArtifacts,
} from "../lib/workspace-artifacts.js";
import { createRunWorkbenchHost } from "../server/run-workbench-host.js";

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
  const dir = await tmp("wa-repo");
  await git(["init", "-q", "-b", "main"], dir);
  await git(["config", "user.email", "seed@example.invalid"], dir);
  await git(["config", "user.name", "Seed"], dir);
  await fs.writeFile(path.join(dir, "README.md"), "seed\n");
  await git(["add", "README.md"], dir);
  await git(["commit", "-q", "-m", "seed"], dir);
  return dir;
}

// ── A1: artifacts persist and resume without the original session ────────────

test("A1: workbench artifacts survive release: branch + record + resume in fresh worktree", async () => {
  const repo = await gitRepo();
  const seed = await git(["rev-parse", "HEAD"], repo);
  const dataRoot = await tmp("wa-data");
  const host = createRunWorkbenchHost({ base: repo, dataRoot });

  const wb = await host.acquire({ id: "task-1", sourceTag: { fleetId: "fleet-1", memberId: "agent-a" } }, null);
  assert.equal(wb.backend, "worktree");
  assert.equal(wb.startSha, seed, "acquire pins the start commit for later attribution");

  await fs.mkdir(path.join(wb.cwd, "src"), { recursive: true });
  await fs.writeFile(path.join(wb.cwd, "src", "answer.js"), "export const answer = 42;\n");

  // Session ends → release removes the worktree directory.
  const rel = await host.release(wb);
  assert.ok(rel.removed.includes(wb.cwd));
  await assert.rejects(() => fs.stat(wb.cwd), "the worktree directory is gone");

  // The branch named by the workbench holds the commit, authored + trailed.
  const branch = branchForWorkbench(wb.workbenchRef);
  const tip = await git(["rev-parse", `refs/heads/${branch}`], repo);
  assert.notEqual(tip, seed);
  const log = await git(["log", "-1", "--format=%an%n%B", branch], repo);
  assert.match(log, /agent:agent-a/);
  assert.match(log, /Agent-Id: agent-a/);
  assert.match(log, /Task-Id: task-1/);

  // The record under the common git dir records who/what/files.
  const records = await readArtifactRecords({ repoDir: repo });
  const rec = records.find((r) => r.branch === branch);
  assert.ok(rec, "a record line exists for the preserved branch");
  assert.equal(rec.schema, WORKSPACE_ARTIFACT_SCHEMA);
  assert.equal(rec.agentId, "agent-a");
  assert.equal(rec.taskId, "task-1");
  assert.equal(rec.committed, true);
  assert.deepEqual(rec.files.map((f) => f.path), ["src/answer.js"]);

  // Recovery needs only the branch/record — no live session.
  const resolved = await resolvePersistedArtifacts({ repoDir: repo, branch });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.commitSha, tip);
  assert.deepEqual(resolved.files.map((f) => f.path), ["src/answer.js"]);
  assert.equal(resolved.latestRecord.agentId, "agent-a");

  // Continue in a brand-new worktree checked out on the branch.
  const nextDir = path.join(await tmp("wa-next"), "wt");
  const resumed = await resumeWorkspaceFromArtifacts({ repoDir: repo, branch, dir: nextDir });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.worktree, nextDir);
  assert.equal(
    await fs.readFile(path.join(nextDir, "src", "answer.js"), "utf8"),
    "export const answer = 42;\n",
    "content recovered intact",
  );
  await fs.writeFile(path.join(nextDir, "src", "answer.js"), "export const answer = 43;\n");
  await git(["commit", "-q", "-am", "continue after session end"], nextDir);
  assert.notEqual(await git(["rev-parse", "HEAD"], nextDir), tip, "work can continue on the recovered branch");
});

test("A1: a task that committed by itself in a detached workbench is landed on a branch and recorded", async () => {
  const repo = await gitRepo();
  const seed = await git(["rev-parse", "HEAD"], repo);
  const dataRoot = await tmp("wa-data");
  const dir = path.join(dataRoot, "workbenches", "task-self");
  await fs.mkdir(path.dirname(dir), { recursive: true });
  await git(["worktree", "add", "--detach", dir, seed], repo);

  await fs.writeFile(path.join(dir, "notes.md"), "# done\n");
  await git(["add", "notes.md"], dir);
  await git(["-c", "user.name=own", "-c", "user.email=own@x", "commit", "-q", "-m", "own commit"], dir);
  const head = await git(["rev-parse", "HEAD"], dir);

  const out = await preserveWorkspaceArtifacts({
    workspaceDir: dir,
    branch: "workbench/task-self",
    agentId: "agent-z",
    taskId: "task-self",
    baseRef: seed,
  });
  assert.equal(out.ok, true);
  assert.equal(out.committed, false, "already committed by the session: no second commit");
  assert.equal(out.commitSha, head);
  assert.equal(await git(["rev-parse", "refs/heads/workbench/task-self"], repo), head);
  assert.deepEqual(out.files.map((f) => f.path), ["notes.md"]);

  const audit = await auditWorkspaceChanges({ workspaceDir: repo, branch: "workbench/task-self", baseRef: seed });
  assert.equal(audit.ok, true);
  const entry = audit.changes.find((c) => c.path === "notes.md");
  assert.ok(entry);
  assert.equal(entry.agentId, "agent-z", "record supplies attribution the commit author lacked");
  assert.equal(entry.taskId, "task-self");
  assert.equal(entry.source, "record");
});

test("a clean workbench with no commits ahead is a no-op (no branch, no record)", async () => {
  const repo = await gitRepo();
  const dataRoot = await tmp("wa-data");
  const host = createRunWorkbenchHost({ base: repo, dataRoot });
  const wb = await host.acquire({ id: "task-clean" }, null);
  // Runtime noise only: excluded from preservation, so still a no-op.
  await fs.writeFile(path.join(wb.cwd, ".facet-acp-sessions.json"), "{}\n");
  const rel = await host.release(wb);
  assert.equal(rel.preserved, undefined, "clean bench release carries no preserved payload");
  assert.equal(await git(["branch", "--list", "workbench/*"], repo), "");
  assert.deepEqual(await readArtifactRecords({ repoDir: repo }), []);
});

// ── A2: every change attributable to a specific agent/task ───────────────────

test("A2: two agents successively in the same workspace → per-file attribution by agent/task", async () => {
  const repo = await gitRepo();
  const seed = await git(["rev-parse", "HEAD"], repo);
  await git(["checkout", "-q", "-b", "workbench/shared"], repo);

  // Agent A acts first.
  await fs.writeFile(path.join(repo, "a.txt"), "from a\n");
  const a = await preserveWorkspaceArtifacts({
    workspaceDir: repo,
    branch: "workbench/shared",
    agentId: "agent-a",
    taskId: "task-a",
    turnId: "turn-1",
    baseRef: seed,
  });
  assert.equal(a.ok, true);
  assert.equal(a.committed, true);
  assert.deepEqual(a.files, [{ path: "a.txt", status: "A" }]);

  // Agent B acts afterwards in the SAME workspace, touching A's file and adding one.
  await fs.writeFile(path.join(repo, "b.txt"), "from b\n");
  await fs.writeFile(path.join(repo, "a.txt"), "from a + b\n");
  const b = await preserveWorkspaceArtifacts({
    workspaceDir: repo,
    branch: "workbench/shared",
    agentId: "agent-b",
    taskId: "task-b",
    turnId: "turn-2",
  });
  assert.equal(b.ok, true);
  assert.equal(b.committed, true);
  assert.deepEqual(b.files.map((f) => f.path).sort(), ["a.txt", "b.txt"], "B's slice is only what changed after A");

  const audit = await auditWorkspaceChanges({ workspaceDir: repo, branch: "workbench/shared", baseRef: seed });
  assert.equal(audit.ok, true);
  assert.equal(audit.unattributed, 0);
  const find = (p, agent) => audit.changes.find((c) => c.path === p && c.agentId === agent && c.pending === false);

  const aEntry = find("a.txt", "agent-a");
  assert.ok(aEntry, "A's addition is attributed to A");
  assert.equal(aEntry.taskId, "task-a");
  assert.equal(aEntry.turnId, "turn-1");
  assert.equal(aEntry.source, "commit");

  const bEntry = find("b.txt", "agent-b");
  assert.ok(bEntry, "B's addition is attributed to B");
  assert.equal(bEntry.taskId, "task-b");
  assert.equal(bEntry.source, "commit");

  const bMod = find("a.txt", "agent-b");
  assert.ok(bMod, "B's later modification of A's file is attributed to B, not A");
  assert.equal(bMod.taskId, "task-b");

  assert.deepEqual(audit.byAgent["agent-a"], ["a.txt"]);
  assert.deepEqual(audit.byAgent["agent-b"].sort(), ["a.txt", "b.txt"]);
});

test("A2: audit falls back to commit author, and names unattributed pending changes instead of dropping them", async () => {
  const repo = await gitRepo();
  const seed = await git(["rev-parse", "HEAD"], repo);

  // A commit made outside preserve(): no trailers, no record — still attributable to its author.
  await fs.writeFile(path.join(repo, "by-author.txt"), "x\n");
  await git(["add", "by-author.txt"], repo);
  await git(
    ["-c", "user.name=agent-carol", "-c", "user.email=carol@agents.local", "commit", "-q", "-m", "author-only commit"],
    repo,
    { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
  );

  // An uncommitted leftover with no record.
  await fs.writeFile(path.join(repo, "stray.txt"), "x\n");

  const audit = await auditWorkspaceChanges({ workspaceDir: repo, baseRef: seed });
  assert.equal(audit.ok, true);
  const authored = audit.changes.find((c) => c.path === "by-author.txt");
  assert.ok(authored);
  assert.equal(authored.agentId, "agent-carol");
  assert.equal(authored.source, "commit-author");
  assert.equal(authored.attributed, true);

  const stray = audit.changes.find((c) => c.path === "stray.txt");
  assert.ok(stray, "unattributed change is still listed");
  assert.equal(stray.pending, true);
  assert.equal(stray.attributed, false);
  assert.equal(stray.source, "unattributed");
  assert.equal(audit.unattributed, 1);
});

test("A2: record-only preservation (commit:false) attributes pending files via the record", async () => {
  const repo = await gitRepo();
  const seed = await git(["rev-parse", "HEAD"], repo);
  await fs.writeFile(path.join(repo, "draft.md"), "draft\n");
  const out = await preserveWorkspaceArtifacts({
    workspaceDir: repo,
    branch: "workbench/draft",
    agentId: "agent-d",
    taskId: "task-d",
    baseRef: seed,
    commit: false,
  });
  assert.equal(out.ok, true);
  assert.equal(out.committed, false);
  assert.deepEqual(out.files, [{ path: "draft.md", status: "A" }]);
  const audit = await auditWorkspaceChanges({ workspaceDir: repo, branch: "workbench/draft", baseRef: seed });
  const draft = audit.changes.find((c) => c.path === "draft.md" && c.pending === true);
  assert.ok(draft);
  assert.equal(draft.agentId, "agent-d");
  assert.equal(draft.source, "record");
  assert.equal(draft.attributed, true);
});

test("branchForWorkbench sanitizes refs into a valid branch name", () => {
  assert.equal(branchForWorkbench("task-1"), "workbench/task-1");
  assert.equal(branchForWorkbench("claim:abc / def x"), "workbench/claim-abc-def-x");
  assert.throws(() => branchForWorkbench("   "), /non-empty/);
});