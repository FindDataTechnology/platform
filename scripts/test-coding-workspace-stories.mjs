#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; invoked by change acceptance.yaml
// coding-workspace 故事场景判据（openspec: coding-workspace-story-evidence）。
//
// 覆盖两条 ready 故事的场景；全部在真实 git 仓库、真实 worktree 工作台与真实磁盘上
// 执行（不 mock git / fs / 会话）：
//
// us-cw-artifacts-persist:
//   A1  任务提交的文件在会话结束（工作台释放/删除）后，仍可从命名分支与
//       <git-common-dir>/workspace-artifacts.jsonl 记录找回，并在新 worktree 继续
//   A2  两个 agent 先后在同一工作区动手后，审计能把每一处文件改动归到具体
//       agent/任务（trailers 或记录；仅作者时回退提交作者），无归属残留显式点名
//
// us-cw-isolated-workspace:
//   A1  两个并行任务同时改同一仓的不同文件，各在自己的 worktree + 分支动手，
//       任一方的改动不出现在对方工作区/分支，也不泄漏进共享基线工作树
//   A2  任务结束/回收时工作区仍有未收集产物：worktree 先落分支；落分支失败或
//       非 git 目录则保留目录并指明保留路径，不做无差别清空
//
// 用法：node scripts/test-coding-workspace-stories.mjs --story <story> --scenario A1|A2 | --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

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
const STORY = "us-cw-artifacts-persist";
const ISOLATED_STORY = "us-cw-isolated-workspace";
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error(
    `usage: node scripts/test-coding-workspace-stories.mjs --story ${STORY}|${ISOLATED_STORY} --scenario A1|A2 | --all`,
  );
  // 单元分片会按 test-*.mjs 收集并无参运行：那不是失败。
  process.exit(0);
}

const fail = (msg) => {
  throw new Error(msg);
};
const assert = (cond, msg) => {
  if (!cond) fail(msg);
};

const SEED_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Seed",
  GIT_AUTHOR_EMAIL: "seed@example.invalid",
  GIT_COMMITTER_NAME: "Seed",
  GIT_COMMITTER_EMAIL: "seed@example.invalid",
};

async function git(args, cwd, env = SEED_ENV) {
  const { stdout } = await run("git", args, {
    cwd,
    env,
    timeout: 15_000,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  return String(stdout).trim();
}

async function tmp(prefix) {
  return fs.mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
}

async function seedRepo(dir) {
  await git(["init", "-q", "-b", "main"], dir);
  await git(["config", "user.email", "seed@example.invalid"], dir);
  await git(["config", "user.name", "Seed"], dir);
  await fs.writeFile(path.join(dir, "README.md"), "seed\n");
  await git(["add", "README.md"], dir);
  await git(["commit", "-q", "-m", "seed"], dir);
  return git(["rev-parse", "HEAD"], dir);
}

// ── A1：产物在会话结束后可由分支/记录找回并继续 ─────────────────────────────

async function checkA1() {
  // Deterministic release for this probe: ignore any caller retention window.
  const savedKeepDays = process.env.WORKBENCH_KEEP_DAYS;
  delete process.env.WORKBENCH_KEEP_DAYS;
  const repo = await tmp("cw-story-a1");
  const dataRoot = await tmp("cw-story-a1-data");
  const nextRoot = await tmp("cw-story-a1-next");
  const selfRepo = await tmp("cw-story-a1-self");
  const selfWtRoot = await tmp("cw-story-a1-self-wt");
  try {
    const seed = await seedRepo(repo);
    const host = createRunWorkbenchHost({ base: repo, dataRoot });
    const wb = await host.acquire({ id: "task-1", sourceTag: { fleetId: "fleet-1", memberId: "agent-a" } }, null);
    assert(wb.backend === "worktree", `expected worktree backend, got ${wb.backend}`);
    assert(wb.startSha === seed, `acquire startSha=${wb.startSha}（应固定为 seed ${seed}）`);

    await fs.mkdir(path.join(wb.cwd, "src"), { recursive: true });
    await fs.writeFile(path.join(wb.cwd, "src", "answer.js"), "export const answer = 42;\n");
    await fs.writeFile(path.join(wb.cwd, "notes.md"), "# notes\n");

    // 会话结束 → release 落分支+记录后删除 worktree 目录。
    const rel = await host.release(wb);
    assert(Array.isArray(rel.removed) && rel.removed.includes(wb.cwd), "release 未删除 worktree 目录");
    let dirGone = false;
    try {
      await fs.stat(wb.cwd);
    } catch {
      dirGone = true;
    }
    assert(dirGone, "release 后 worktree 目录仍存在");

    const branch = branchForWorkbench(wb.workbenchRef);
    const tip = await git(["rev-parse", `refs/heads/${branch}`], repo);
    assert(tip !== seed, "产物分支未推进到新提交");
    const log = await git(["log", "-1", "--format=%an%n%ae%n%B", branch], repo);
    assert(/^agent:agent-a$/m.test(log), `提交作者不是 agent:agent-a：${log}`);
    assert(/Agent-Id: agent-a/.test(log), "提交缺 Agent-Id trailer");
    assert(/Task-Id: task-1/.test(log), "提交缺 Task-Id trailer");

    const records = await readArtifactRecords({ repoDir: repo });
    const rec = records.find((r) => r.branch === branch);
    assert(rec, "缺少该分支的 artifact 记录");
    assert(rec.schema === WORKSPACE_ARTIFACT_SCHEMA, `记录 schema=${rec.schema}`);
    assert(rec.agentId === "agent-a" && rec.taskId === "task-1", "记录丢了 agentId/taskId 归属");
    assert(rec.committed === true, "记录应标 committed=true");
    const recPaths = rec.files.map((f) => f.path).sort();
    assert(
      JSON.stringify(recPaths) === JSON.stringify(["notes.md", "src/answer.js"]),
      `记录 files=${recPaths.join(",")}`,
    );

    // 只凭分支/记录找回，不依赖原会话进程。
    const resolved = await resolvePersistedArtifacts({ repoDir: repo, branch });
    assert(resolved.ok === true, `resolvePersistedArtifacts 失败：${resolved.reason}`);
    assert(resolved.commitSha === tip, "resolved.commitSha 不是分支 tip");
    assert(resolved.latestRecord?.agentId === "agent-a", "resolved.latestRecord 丢了 agentId");
    const resolvedPaths = resolved.files.map((f) => f.path).sort();
    assert(
      JSON.stringify(resolvedPaths) === JSON.stringify(["notes.md", "src/answer.js"]),
      `找回 files=${resolvedPaths.join(",")}`,
    );
    const missing = await resolvePersistedArtifacts({ repoDir: repo, branch: "workbench/not-there" });
    assert(missing.ok === false, "不存在的分支必须判失败而不是 ok");

    // 在新 worktree 继续工作。
    const resumeDir = path.join(nextRoot, "wt");
    const resumed = await resumeWorkspaceFromArtifacts({ repoDir: repo, branch, dir: resumeDir });
    assert(resumed.ok === true, `resume 失败：${resumed.reason}`);
    assert(resumed.worktree === resumeDir, "resume 未返回新 worktree 路径");
    assert(
      (await fs.readFile(path.join(resumeDir, "src", "answer.js"), "utf8")) === "export const answer = 42;\n",
      "恢复出的文件内容不一致",
    );
    await fs.writeFile(path.join(resumeDir, "src", "answer.js"), "export const answer = 43;\n");
    await git(["commit", "-q", "-am", "continue after session end"], resumeDir);
    const nextHead = await git(["rev-parse", "HEAD"], resumeDir);
    assert(nextHead !== tip, "恢复后继续提交未推进分支");

    // 任务自己在 detached 工作台提交过的产物，同样落分支并按记录归属。
    const selfSeed = await seedRepo(selfRepo);
    const selfDir = path.join(selfWtRoot, "bench");
    await git(["worktree", "add", "--detach", selfDir, selfSeed], selfRepo);
    await fs.writeFile(path.join(selfDir, "docs.md"), "# done\n");
    await git(["add", "docs.md"], selfDir);
    await git(["-c", "user.name=own", "-c", "user.email=own@x", "commit", "-q", "-m", "own commit"], selfDir);
    const selfHead = await git(["rev-parse", "HEAD"], selfDir);
    const out = await preserveWorkspaceArtifacts({
      workspaceDir: selfDir,
      branch: "workbench/task-self",
      agentId: "agent-z",
      taskId: "task-self",
      baseRef: selfSeed,
    });
    assert(out.ok === true, `自提交工作台 preserve 失败：${out.reason}`);
    assert(out.committed === false, "已提交的工作不应再补一次提交");
    assert(out.commitSha === selfHead, "preserve 不应移动自提交的 HEAD");
    assert((await git(["rev-parse", "refs/heads/workbench/task-self"], selfRepo)) === selfHead, "自提交未落到分支");
    assert(JSON.stringify(out.files.map((f) => f.path)) === JSON.stringify(["docs.md"]), `自提交 files=${JSON.stringify(out.files)}`);
    const audit = await auditWorkspaceChanges({ workspaceDir: selfRepo, branch: "workbench/task-self", baseRef: selfSeed });
    assert(audit.ok === true, `自提交 audit 失败：${audit.reason}`);
    const entry = audit.changes.find((c) => c.path === "docs.md");
    assert(
      entry && entry.agentId === "agent-z" && entry.taskId === "task-self" && entry.source === "record",
      "自提交改动未按记录归属到 agent-z/task-self",
    );

    return `分支 ${branch}@${tip.slice(0, 8)} + 记录（agent-a/task-1）在原 worktree 删除后仍可找回；新 worktree 恢复内容并继续提交；自提交 detached 工作台按记录归属`;
  } finally {
    if (savedKeepDays !== undefined) process.env.WORKBENCH_KEEP_DAYS = savedKeepDays;
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(dataRoot, { recursive: true, force: true });
    await fs.rm(nextRoot, { recursive: true, force: true });
    await fs.rm(selfRepo, { recursive: true, force: true });
    await fs.rm(selfWtRoot, { recursive: true, force: true });
  }
}

// ── A2：两个 agent 先后动手，逐文件归属到具体 agent/任务 ─────────────────────

async function checkA2() {
  const repo = await tmp("cw-story-a2");
  const repo2 = await tmp("cw-story-a2-auth");
  try {
    const seed = await seedRepo(repo);
    await git(["checkout", "-q", "-b", "workbench/shared"], repo);

    // Agent A 先动手。
    await fs.writeFile(path.join(repo, "a.txt"), "from a\n");
    const a = await preserveWorkspaceArtifacts({
      workspaceDir: repo,
      branch: "workbench/shared",
      agentId: "agent-a",
      taskId: "task-a",
      turnId: "turn-1",
      baseRef: seed,
    });
    assert(a.ok === true && a.committed === true, `agent-a preserve 失败：${a.reason ?? "未提交"}`);
    assert(
      a.files.length === 1 && a.files[0].path === "a.txt" && a.files[0].status === "A",
      `A 的改动切片=${JSON.stringify(a.files)}`,
    );

    // Agent B 随后在同一工作区动手：新增 b.txt 并改了 A 的 a.txt。
    await fs.writeFile(path.join(repo, "b.txt"), "from b\n");
    await fs.writeFile(path.join(repo, "a.txt"), "from a + b\n");
    const b = await preserveWorkspaceArtifacts({
      workspaceDir: repo,
      branch: "workbench/shared",
      agentId: "agent-b",
      taskId: "task-b",
      turnId: "turn-2",
    });
    assert(b.ok === true && b.committed === true, `agent-b preserve 失败：${b.reason ?? "未提交"}`);
    const bPaths = b.files.map((f) => f.path).sort();
    assert(JSON.stringify(bPaths) === JSON.stringify(["a.txt", "b.txt"]), `B 的改动切片=${bPaths.join(",")}`);

    const audit = await auditWorkspaceChanges({ workspaceDir: repo, branch: "workbench/shared", baseRef: seed });
    assert(audit.ok === true, `audit 失败：${audit.reason}`);
    assert(audit.unattributed === 0, `unattributed=${audit.unattributed}（应 0）`);
    const find = (p, agent) => audit.changes.find((c) => c.path === p && c.agentId === agent && c.pending === false);

    const aEntry = find("a.txt", "agent-a");
    assert(
      aEntry && aEntry.taskId === "task-a" && aEntry.turnId === "turn-1" && aEntry.source === "commit",
      "A 新增 a.txt 未归属到 agent-a/task-a",
    );
    const bEntry = find("b.txt", "agent-b");
    assert(bEntry && bEntry.taskId === "task-b" && bEntry.source === "commit", "B 新增 b.txt 未归属到 agent-b/task-b");
    const bMod = find("a.txt", "agent-b");
    assert(bMod && bMod.taskId === "task-b", "B 后续修改 a.txt 未归属到 agent-b");

    assert(JSON.stringify(audit.byAgent["agent-a"]) === JSON.stringify(["a.txt"]), `byAgent agent-a=${JSON.stringify(audit.byAgent["agent-a"])}`);
    assert(
      JSON.stringify([...(audit.byAgent["agent-b"] ?? [])].sort()) === JSON.stringify(["a.txt", "b.txt"]),
      `byAgent agent-b=${JSON.stringify(audit.byAgent["agent-b"])}`,
    );
    const authors = await git(["log", "--reverse", "--format=%an", `${seed}..workbench/shared`], repo);
    assert(
      JSON.stringify(authors.split(/\r?\n/)) === JSON.stringify(["agent:agent-a", "agent:agent-b"]),
      `提交作者序列=${authors}`,
    );

    // 回退与负例：仅作者提交→commit-author；无记录残留→显式 unattributed；record-only→按记录归属。
    const seed2 = await seedRepo(repo2);
    await fs.writeFile(path.join(repo2, "by-author.txt"), "x\n");
    await git(["add", "by-author.txt"], repo2);
    await git(
      ["-c", "user.name=agent-carol", "-c", "user.email=carol@agents.local", "commit", "-q", "-m", "author-only commit"],
      repo2,
      { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    );
    await fs.writeFile(path.join(repo2, "stray.txt"), "x\n");
    const audit2 = await auditWorkspaceChanges({ workspaceDir: repo2, baseRef: seed2 });
    assert(audit2.ok === true, `audit2 失败：${audit2.reason}`);
    const authored = audit2.changes.find((c) => c.path === "by-author.txt");
    assert(
      authored && authored.agentId === "agent-carol" && authored.source === "commit-author" && authored.attributed === true,
      "仅作者提交未回退到提交作者 agent-carol",
    );
    const stray = audit2.changes.find((c) => c.path === "stray.txt");
    assert(
      stray && stray.pending === true && stray.attributed === false && stray.source === "unattributed",
      "无归属残留未被显式点名（不能混成有归属）",
    );
    assert(audit2.unattributed === 1, `audit2.unattributed=${audit2.unattributed}（应 1）`);
    // 清掉无归属残留再单独验证 record-only：否则它也会被一并记进本次记录。
    await fs.rm(path.join(repo2, "stray.txt"));

    await fs.writeFile(path.join(repo2, "draft.md"), "draft\n");
    const rec = await preserveWorkspaceArtifacts({
      workspaceDir: repo2,
      branch: "workbench/draft",
      agentId: "agent-d",
      taskId: "task-d",
      baseRef: seed2,
      commit: false,
    });
    assert(rec.ok === true && rec.committed === false, `record-only preserve 失败：${rec.reason ?? "意外提交"}`);
    assert(
      JSON.stringify(rec.files) === JSON.stringify([{ path: "draft.md", status: "A" }]),
      `record-only files=${JSON.stringify(rec.files)}`,
    );
    const audit3 = await auditWorkspaceChanges({ workspaceDir: repo2, branch: "workbench/draft", baseRef: seed2 });
    const draft = audit3.changes.find((c) => c.path === "draft.md" && c.pending === true);
    assert(
      draft && draft.agentId === "agent-d" && draft.taskId === "task-d" && draft.source === "record" && draft.attributed === true,
      "record-only 挂起文件未按记录归属到 agent-d/task-d",
    );

    return "agent-a/agent-b 先后在同一工作区提交后逐文件归属（a.txt 两次归属各归其主、b.txt 归 agent-b、unattributed=0）；作者回退/record-only/无归属残留三类边界均如实判定";
  } finally {
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(repo2, { recursive: true, force: true });
  }
}

// ── us-cw-isolated-workspace A1：并行任务各在自己的工作区/分支，互不可见 ─────

async function checkIsolatedA1() {
  const savedKeepDays = process.env.WORKBENCH_KEEP_DAYS;
  delete process.env.WORKBENCH_KEEP_DAYS;
  const repo = await tmp("cw-iso-a1-repo");
  const dataRoot = await tmp("cw-iso-a1-data");
  try {
    const seed = await seedRepo(repo);
    const host = createRunWorkbenchHost({ base: repo, dataRoot });
    const [taskA, taskB] = await Promise.all([
      host.acquire({ id: "task-a", sourceTag: { memberId: "agent-a" } }, { claimRef: "claim-a" }),
      host.acquire({ id: "task-b", sourceTag: { memberId: "agent-b" } }, { claimRef: "claim-b" }),
    ]);
    assert(taskA.backend === "worktree" && taskB.backend === "worktree", `后端不是 worktree：${taskA.backend}/${taskB.backend}`);
    assert(taskA.cwd !== taskB.cwd, "两个并行任务共用了同一工作区目录");
    assert(taskA.workbenchRef !== taskB.workbenchRef, "两个并行任务共用了同一 workbenchRef");

    await Promise.all([
      fs.writeFile(path.join(taskA.cwd, "a.txt"), "a edit\n"),
      fs.writeFile(path.join(taskB.cwd, "b.txt"), "b edit\n"),
    ]);
    const exists = (p) => fs.stat(p).then(() => true, () => false);
    assert((await fs.readFile(path.join(taskA.cwd, "a.txt"), "utf8")) === "a edit\n", "A 的改动没写进 A 自己的工作区");
    assert(!(await exists(path.join(taskA.cwd, "b.txt"))), "B 的改动出现在 A 的工作区");
    assert((await fs.readFile(path.join(taskB.cwd, "b.txt"), "utf8")) === "b edit\n", "B 的改动没写进 B 自己的工作区");
    assert(!(await exists(path.join(taskB.cwd, "a.txt"))), "A 的改动出现在 B 的工作区");
    assert(!(await exists(path.join(repo, "a.txt"))) && !(await exists(path.join(repo, "b.txt"))), "改动泄漏进共享基线工作树");

    const [relA, relB] = await Promise.all([host.release(taskA), host.release(taskB)]);
    assert(relA.removed.includes(taskA.cwd) && relB.removed.includes(taskB.cwd), "release 未按预期删除各自 worktree");
    const branchA = branchForWorkbench(taskA.workbenchRef);
    const branchB = branchForWorkbench(taskB.workbenchRef);
    assert(branchA !== branchB, "两个并行任务落到同一分支");
    assert(await git(["rev-parse", `refs/heads/${branchA}`], repo) !== seed, "A 的分支未推进");
    assert(await git(["rev-parse", `refs/heads/${branchB}`], repo) !== seed, "B 的分支未推进");
    const filesOf = async (branch) =>
      (await git(["diff", "--name-only", seed, branch], repo)).split(/\r?\n/).filter(Boolean).sort();
    assert(JSON.stringify(await filesOf(branchA)) === JSON.stringify(["a.txt"]), `分支 A 应只含 a.txt：${await filesOf(branchA)}`);
    assert(JSON.stringify(await filesOf(branchB)) === JSON.stringify(["b.txt"]), `分支 B 应只含 b.txt：${await filesOf(branchB)}`);
    assert((await git(["show", `${branchA}:a.txt`], repo)) === "a edit", "分支 A 的 a.txt 内容不符");
    assert((await git(["show", `${branchB}:b.txt`], repo)) === "b edit", "分支 B 的 b.txt 内容不符");
    assert(!(await git(["ls-tree", "-r", "--name-only", branchA], repo)).includes("b.txt"), "B 的改动出现在 A 的分支");
    assert(!(await git(["ls-tree", "-r", "--name-only", branchB], repo)).includes("a.txt"), "A 的改动出现在 B 的分支");

    return `并行两任务各自 worktree + 分支（${branchA} / ${branchB}），互不可见对方改动且基线工作树未被污染`;
  } finally {
    if (savedKeepDays !== undefined) process.env.WORKBENCH_KEEP_DAYS = savedKeepDays;
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(dataRoot, { recursive: true, force: true });
  }
}

// ── us-cw-isolated-workspace A2：未收集产物先落分支或指明保留路径 ───────────

async function checkIsolatedA2() {
  const savedKeepDays = process.env.WORKBENCH_KEEP_DAYS;
  delete process.env.WORKBENCH_KEEP_DAYS;
  const repo = await tmp("cw-iso-a2-repo");
  const dataRoot = await tmp("cw-iso-a2-data");
  const orphanRepo = await tmp("cw-iso-a2-orphan-repo");
  const orphanData = await tmp("cw-iso-a2-orphan-data");
  const plainBase = await tmp("cw-iso-a2-plain");
  const plainData = await tmp("cw-iso-a2-plain-data");
  try {
    // 1) worktree：任务结束时仍有未收集产物 → release 先落分支 + 记录，再删目录
    await seedRepo(repo);
    const host = createRunWorkbenchHost({ base: repo, dataRoot });
    const wb = await host.acquire({ id: "task-a2", sourceTag: { memberId: "agent-a2" } }, { claimRef: "claim-a2" });
    await fs.writeFile(path.join(wb.cwd, "out.txt"), "uncollected output\n");
    const rel = await host.release(wb);
    assert(rel.preserved?.ok === true && rel.preserved?.committed === true, `release 前未把未收集产物落到分支：${JSON.stringify(rel.preserved)}`);
    const branch = branchForWorkbench("claim-a2");
    assert(rel.preserved.branch === branch, `分支名不符：${rel.preserved.branch}`);
    assert((await git(["show", `${branch}:out.txt`], repo)) === "uncollected output", "分支上没有恢复出产物内容");
    const rec = (await readArtifactRecords({ repoDir: repo })).find((r) => r.branch === branch);
    assert(rec && rec.agentId === "agent-a2" && rec.taskId === "task-a2", "产物的 agent/task 归属记录缺失");
    assert(!(await fs.stat(wb.cwd).then(() => true, () => false)), "落分支后 worktree 目录应被删除");

    // 2) 回收（sweep）孤儿 worktree：同样先落分支再删除，不无差别清空
    await seedRepo(orphanRepo);
    const ownerHost = createRunWorkbenchHost({ base: orphanRepo, dataRoot: orphanData });
    const orphan = await ownerHost.acquire({ id: "task-orphan" }, { claimRef: "claim-orphan" });
    await fs.writeFile(path.join(orphan.cwd, "orphan.txt"), "left by killed run\n");
    const sweeper = createRunWorkbenchHost({ base: orphanRepo, dataRoot: orphanData });
    const swept = await sweeper.sweep();
    assert(swept.removed.includes(orphan.cwd), "孤儿 worktree 未被回收");
    const landed = (swept.preserved ?? []).find((p) => p.ref === "claim-orphan");
    assert(landed && landed.branch === branchForWorkbench("claim-orphan"), "sweep 未把孤儿产物落分支");
    assert((await git(["show", `${branchForWorkbench("claim-orphan")}:orphan.txt`], orphanRepo)) === "left by killed run", "sweep 分支上未保留孤儿产物");

    // 3) 非 git 目录工作区：没有分支可落 → 保留目录并指明保留路径
    const plainHost = createRunWorkbenchHost({ base: plainBase, dataRoot: plainData });
    const dir = await plainHost.acquire({ id: "dir-a2" }, { claimRef: "claim-dir-a2" });
    assert(dir.backend === "directory", `非 git 基线应退化为普通目录，实得 ${dir.backend}`);
    await fs.writeFile(path.join(dir.cwd, "report.md"), "keep me\n");
    const dirRel = await plainHost.release(dir);
    assert(dirRel.retained?.path === dir.cwd, `非 git 工作区未指明保留路径：${JSON.stringify(dirRel.retained)}`);
    assert((await fs.readFile(path.join(dir.cwd, "report.md"), "utf8")) === "keep me\n", "未收集产物被清空");

    return `未收集产物先落分支 ${branch}；sweep 孤儿同样落分支再回收；非 git 工作区保留在 ${dirRel.retained.path}`;
  } finally {
    if (savedKeepDays !== undefined) process.env.WORKBENCH_KEEP_DAYS = savedKeepDays;
    for (const dir of [repo, dataRoot, orphanRepo, orphanData, plainBase, plainData]) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
}

const CHECKS = {
  [`${STORY}.A1`]: checkA1,
  [`${STORY}.A2`]: checkA2,
  [`${ISOLATED_STORY}.A1`]: checkIsolatedA1,
  [`${ISOLATED_STORY}.A2`]: checkIsolatedA2,
};

function runOne(key) {
  const check = CHECKS[key];
  if (!check) return { key, unknown: true };
  return check().then(
    (detail) => ({ key, detail }),
    (err) => ({ key, error: err?.message ?? String(err) }),
  );
}

if (all) {
  let failed = 0;
  for (const key of Object.keys(CHECKS)) {
    const r = await runOne(key);
    if (r.error) {
      console.error(`FAIL ${r.key}: ${r.error}`);
      failed += 1;
    } else {
      console.log(`pass ${r.key}: ${r.detail}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

const key = `${story}.${scenario}`;
if (!CHECKS[key]) {
  console.error(`FAIL ${key}: unknown story/scenario pair — 判据未定义（不是 pass）`);
  process.exit(2);
}
const result = await runOne(key);
if (result.error) {
  console.error(`FAIL ${key}: ${result.error}`);
  process.exit(1);
}
console.log(`pass ${key}: ${result.detail}`);