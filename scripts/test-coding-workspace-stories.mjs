#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario or --all; invoked by change acceptance.yaml
// coding-workspace 故事场景判据（openspec: coding-workspace-story-evidence）。
//
// 仅覆盖故事 us-cw-artifacts-persist 的 2 条场景 A1 / A2；全部在真实 git 仓库、
// 真实 worktree 工作台与真实磁盘上执行（不 mock git / fs / 会话）：
//   A1  任务提交的文件在会话结束（工作台释放/删除）后，仍可从命名分支与
//       <git-common-dir>/workspace-artifacts.jsonl 记录找回，并在新 worktree 继续
//   A2  两个 agent 先后在同一工作区动手后，审计能把每一处文件改动归到具体
//       agent/任务（trailers 或记录；仅作者时回退提交作者），无归属残留显式点名
//
// 用法：node scripts/test-coding-workspace-stories.mjs --story us-cw-artifacts-persist --scenario A1|A2 | --all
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
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
const all = process.argv.includes("--all");
if (!all && (!story || !scenario)) {
  console.error("usage: node scripts/test-coding-workspace-stories.mjs --story us-cw-artifacts-persist --scenario A1|A2 | --all");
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

const CHECKS = {
  [`${STORY}.A1`]: checkA1,
  [`${STORY}.A2`]: checkA2,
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