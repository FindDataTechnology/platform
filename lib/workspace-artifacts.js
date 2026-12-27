// ── Workspace artifacts: persist after the session ends, attribute to an agent ─
//
// (product-blueprint coding-workspace us-cw-artifacts-persist)
//
// A coding workspace is useful only if what a task wrote survives the session
// that wrote it, and if someone auditing the work can tell WHICH agent/task
// produced each change.
//
// Two guarantees, both grounded in git (and in an append-only record beside it):
//
//   1. Persist — a workspace's committed/working changes are landed on a named
//      branch with a commit carrying the task's identity as author AND as
//      trailers (`Agent-Id` / `Task-Id` / `Turn-Id`), and a record line is
//      appended under the repo's common git dir (so it survives the worktree
//      being removed, and is shared by every worktree of the repo). Recovering
//      later only needs the branch/record: resolvePersistedArtifacts() reads it
//      back, resumeWorkspaceFromArtifacts() opens a fresh worktree on the
//      branch — no dependence on the original session or its process.
//
//   2. Attribute — auditWorkspaceChanges() walks the commits since a base and
//      reports, per file change, the agentId/taskId/turnId from commit trailers
//      or the record (falling back to the commit author, and explicitly
//      marking anything with no attribution instead of lumping it into an
//      anonymous bucket). Two agents acting in sequence on the same workspace
//      therefore yield per-file attribution, not an opaque diff.
//
// The record file lives at `<git-common-dir>/workspace-artifacts.jsonl`. It is
// inside .git, never in the working tree, so it does not dirty `git status`
// and is not committed by preserve().

import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const GIT_TIMEOUT_MS = 15_000;

export const WORKSPACE_ARTIFACT_SCHEMA = "workspace-artifact-record/1";

// Session bookkeeping files are not work products; a workbench run writes them
// next to its real output. Excluded from commits by default so preserving a
// workbench never commits runtime noise.
export const DEFAULT_EXCLUDE = Object.freeze([".facet-chat-session.json", ".facet-acp-sessions.json"]);

async function git(args, cwd, { env = null, allowFail = false } = {}) {
  try {
    const { stdout } = await run("git", args, {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      env: env ? { ...process.env, ...env } : process.env,
    });
    return stdout;
  } catch (err) {
    if (allowFail) return null;
    const stderr = String(err?.stderr ?? "").trim();
    const e = new Error(`git ${args[0]} failed: ${stderr || err?.message || err}`);
    e.code = "WORKSPACE_ARTIFACT_GIT_FAILED";
    e.stderr = stderr;
    throw e;
  }
}

async function gitTrim(args, cwd, opts) {
  return String((await git(args, cwd, opts)) ?? "").trim();
}

/** Is `dir` inside a git working tree? */
export async function isGitWorkspace(dir) {
  if (typeof dir !== "string" || !dir) return false;
  try {
    return (await gitTrim(["rev-parse", "--is-inside-work-tree"], dir, { allowFail: true })) === "true";
  } catch {
    return false;
  }
}

async function commonGitDir(dir) {
  const out = await gitTrim(["rev-parse", "--git-common-dir"], dir);
  return path.isAbsolute(out) ? out : path.resolve(dir, out);
}

async function resolveRecordFile(dir, recordFile) {
  if (recordFile) return path.isAbsolute(recordFile) ? recordFile : path.resolve(dir, recordFile);
  return path.join(await commonGitDir(dir), "workspace-artifacts.jsonl");
}

/**
 * Branch name for a run workbench: `workbench/<sanitized ref>`. Kept a plain
 * git branch (not a tag/ref name with spaces) so `git worktree add <dir> <branch>`
 * can continue the work from any clone of the repo.
 */
export function branchForWorkbench(ref) {
  const s = String(ref ?? "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-.]+|[-.]+$/g, "");
  if (!s) throw new Error("a non-empty workbench reference is required for a branch name");
  return `workbench/${s}`;
}

function agentIdentity(agentId, fallback = "agent") {
  const raw = String(agentId ?? "").trim() || fallback;
  const slug =
    raw
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/\.{2,}/g, ".")
      .replace(/^[-.]+|[-.]+$/g, "") || "agent";
  return {
    name: raw.startsWith("agent:") ? raw : `agent:${raw}`,
    email: `${slug}@agents.local`,
  };
}

function buildCommitMessage({ message, agentId, taskId, turnId, workbenchRef }) {
  const subject =
    String(message ?? "").trim() ||
    `workspace: preserve artifacts${agentId ? ` by ${agentId}` : ""}${taskId ? ` (${taskId})` : ""}`;
  const trailers = [
    agentId ? `Agent-Id: ${agentId}` : null,
    taskId ? `Task-Id: ${taskId}` : null,
    turnId ? `Turn-Id: ${turnId}` : null,
    workbenchRef ? `Workbench-Ref: ${workbenchRef}` : null,
  ].filter(Boolean);
  return trailers.length ? `${subject}\n\n${trailers.join("\n")}` : subject;
}

function isExcluded(relPath, excludes) {
  for (const ex of excludes) {
    if (!ex) continue;
    const e = String(ex).replace(/\/+$/, "");
    if (relPath === e || relPath.startsWith(`${e}/`)) return true;
  }
  return false;
}

async function statusEntries(dir) {
  const out = await git(["status", "--porcelain", "--untracked-files=all"], dir, { allowFail: true });
  if (!out) return [];
  const entries = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line || line.length < 4) continue;
    const code = line.slice(0, 2);
    let rel = line.slice(3).trim();
    if (rel.includes(" -> ")) rel = rel.split(" -> ").pop();
    if (rel.startsWith('"') && rel.endsWith('"')) rel = rel.slice(1, -1);
    if (!rel) continue;
    entries.push({ code, path: rel });
  }
  return entries;
}

function parseNameStatus(out) {
  const files = [];
  for (const line of String(out ?? "").split(/\r?\n/)) {
    const m = /^([A-Z])[0-9]*\t(.+)$/.exec(line.trim());
    if (m) files.push({ path: m[2], status: m[1] });
  }
  return files;
}

function porcelainStatus(code) {
  const c = String(code ?? "").trim();
  if (!c || c.includes("?")) return "A";
  return c[0] || "M";
}

function trailerValue(body, key) {
  const re = new RegExp(`^\\s*${key}:\\s*(.+?)\\s*$`, "m");
  const m = re.exec(String(body ?? ""));
  return m ? m[1].trim() : null;
}

async function isAncestor(dir, ancestor, descendant) {
  if (!ancestor || !descendant || ancestor === descendant) return true;
  return (await git(["merge-base", "--is-ancestor", ancestor, descendant], dir, { allowFail: true })) !== null;
}

/**
 * Read the append-only artifact records for a repo (or an explicit file).
 * Malformed lines are skipped rather than poisoning the whole history.
 */
export async function readArtifactRecords({ repoDir, workspaceDir = null, recordFile = null } = {}) {
  const dir = repoDir || workspaceDir;
  if (!dir) return [];
  let target = recordFile;
  try {
    target = await resolveRecordFile(dir, recordFile);
  } catch {
    return [];
  }
  let raw;
  try {
    raw = await fs.readFile(target, "utf8");
  } catch {
    return [];
  }
  const records = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && typeof rec === "object") records.push(rec);
    } catch {
      // a torn/partial line must not hide valid records around it
    }
  }
  return records;
}

/**
 * Persist a workspace's work onto a durable branch with an attributed commit
 * and an append-only record.
 *
 * - Commits any non-excluded pending changes with the agent's identity as
 *   author/committer plus Agent-Id/Task-Id/Turn-Id trailers (pass `commit:false`
 *   to only record pending files).
 * - Points `branch` at HEAD (created or fast-forwarded) so removing the
 *   worktree later cannot lose the commits.
 * - Appends a record line (branch, commit, base, files, agentId, taskId, …).
 *
 * Returns `{ ok: true, skipped: true, … }` when there is nothing new to persist
 * (clean tree, no commits ahead of base, branch already at HEAD) — callers must
 * not mistake that for an error, and it writes no branch/record.
 */
export async function preserveWorkspaceArtifacts({
  workspaceDir,
  branch,
  agentId = null,
  taskId = null,
  turnId = null,
  workbenchRef = null,
  message = null,
  recordFile = null,
  baseRef = null,
  commit = true,
  exclude = DEFAULT_EXCLUDE,
  at = null,
} = {}) {
  if (typeof workspaceDir !== "string" || !workspaceDir) return { ok: false, reason: "workspaceDir is required" };
  if (!(await isGitWorkspace(workspaceDir))) return { ok: false, reason: "not a git workspace" };
  const branchName = String(branch ?? "").trim();
  if (!branchName) return { ok: false, reason: "branch is required" };
  const check = await git(["check-ref-format", "--branch", branchName], workspaceDir, { allowFail: true });
  if (check == null) return { ok: false, reason: `invalid branch name: ${branchName}` };

  const startHead = await gitTrim(["rev-parse", "HEAD"], workspaceDir);
  const prevBranchSha =
    (await gitTrim(["rev-parse", "--verify", "--quiet", `refs/heads/${branchName}^{commit}`], workspaceDir, { allowFail: true })) ||
    null;
  const recordTarget = await resolveRecordFile(workspaceDir, recordFile);
  const existingRecords = await readArtifactRecords({ repoDir: workspaceDir, recordFile });
  const lastRecord = [...existingRecords].reverse().find((r) => r.branch === branchName) ?? null;

  const excludes = Array.isArray(exclude) ? exclude : DEFAULT_EXCLUDE;
  const pending = (await statusEntries(workspaceDir)).filter((e) => !isExcluded(e.path, excludes));

  let committed = false;
  let commitSha = startHead;
  if (commit && pending.length > 0) {
    const addArgs = ["add", "-A", "--", "."];
    for (const ex of excludes) if (ex) addArgs.push(`:(exclude)${ex}`);
    await git(addArgs, workspaceDir);
    const staged = await gitTrim(["diff", "--cached", "--name-only"], workspaceDir);
    if (staged) {
      const ident = agentIdentity(agentId);
      const env = {
        GIT_AUTHOR_NAME: ident.name,
        GIT_AUTHOR_EMAIL: ident.email,
        GIT_COMMITTER_NAME: ident.name,
        GIT_COMMITTER_EMAIL: ident.email,
      };
      const msg = buildCommitMessage({ message, agentId, taskId, turnId, workbenchRef });
      await git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", msg], workspaceDir, { env });
      committed = true;
      commitSha = await gitTrim(["rev-parse", "HEAD"], workspaceDir);
    }
  }

  // Resolve the comparison base: explicit base > previous branch tip > last
  // recorded commit > parent of HEAD. This is what makes two agents writing to
  // the same branch attribute only their own slice of changes.
  const resolveCommit = async (ref) =>
    (await gitTrim(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], workspaceDir, { allowFail: true })) || null;
  let baseSha = null;
  if (baseRef) baseSha = await resolveCommit(baseRef);
  if (!baseSha && prevBranchSha) baseSha = prevBranchSha;
  if (!baseSha && lastRecord?.commitSha) {
    const cand = await resolveCommit(lastRecord.commitSha);
    if (cand && (await isAncestor(workspaceDir, cand, commitSha))) baseSha = cand;
  }
  if (!baseSha) baseSha = await resolveCommit(`${commitSha}^`);

  let files = [];
  if (baseSha && baseSha !== commitSha) {
    const diffOut = await git(["diff", "--no-renames", "--name-status", `${baseSha}..${commitSha}`], workspaceDir, {
      allowFail: true,
    });
    files = parseNameStatus(diffOut);
  }
  if (!committed && pending.length > 0) {
    // record-only mode (commit:false): the uncommitted files are the artifacts
    files = pending
      .filter((e) => !files.some((f) => f.path === e.path))
      .map((e) => ({ path: e.path, status: porcelainStatus(e.code) }));
  }

  const nothingNew =
    !committed &&
    pending.length === 0 &&
    files.length === 0 &&
    (prevBranchSha === commitSha || baseSha === commitSha || !prevBranchSha);
  if (nothingNew) {
    return {
      ok: true,
      skipped: true,
      reason: "no changes to preserve",
      branch: prevBranchSha ? branchName : null,
      commitSha,
      baseSha,
      previousHead: startHead,
      committed: false,
      files: [],
    };
  }

  // Point the branch at HEAD. A branch already checked out here is already at
  // HEAD; any other branch (or detached HEAD) is created/fast-forwarded here.
  const currentBranch =
    (await gitTrim(["symbolic-ref", "--quiet", "--short", "HEAD"], workspaceDir, { allowFail: true })) || null;
  if (currentBranch !== branchName) {
    try {
      await git(["branch", "-f", branchName, commitSha], workspaceDir);
    } catch (err) {
      return { ok: false, reason: `cannot point branch ${branchName}: ${err?.message || err}` };
    }
  }

  const record = {
    schema: WORKSPACE_ARTIFACT_SCHEMA,
    at: at || new Date().toISOString(),
    branch: branchName,
    commitSha,
    baseSha,
    previousHead: startHead,
    committed,
    agentId: agentId ?? null,
    taskId: taskId ?? null,
    turnId: turnId ?? null,
    ...(workbenchRef ? { workbenchRef } : {}),
    files,
  };
  try {
    await fs.mkdir(path.dirname(recordTarget), { recursive: true });
    await fs.appendFile(recordTarget, `${JSON.stringify(record)}\n`, "utf8");
  } catch (err) {
    return { ok: false, reason: `cannot record artifacts: ${err?.message || err}`, branch: branchName, commitSha, files };
  }

  return {
    ok: true,
    skipped: false,
    branch: branchName,
    commitSha,
    baseSha,
    previousHead: startHead,
    committed,
    files,
    record,
    recordFile: recordTarget,
  };
}

/**
 * Recover what a branch/record holds, without the original session.
 * `branch` is optional: when omitted, the latest record's branch is used.
 */
export async function resolvePersistedArtifacts({ repoDir, branch = null, recordFile = null } = {}) {
  if (typeof repoDir !== "string" || !repoDir) return { ok: false, reason: "repoDir is required" };
  if (!(await isGitWorkspace(repoDir))) return { ok: false, reason: "not a git workspace" };
  const records = await readArtifactRecords({ repoDir, recordFile });
  let branchName = branch ? String(branch).trim() : null;
  if (!branchName) branchName = records.length ? records[records.length - 1].branch : null;
  if (!branchName) return { ok: false, reason: "no persisted artifact branch/record found" };
  const tip = await gitTrim(["rev-parse", "--verify", "--quiet", `refs/heads/${branchName}^{commit}`], repoDir, {
    allowFail: true,
  });
  if (!tip) return { ok: false, reason: `branch ${branchName} not found`, branch: branchName };
  const history = records.filter((r) => r.branch === branchName);
  const latestRecord = history.length ? history[history.length - 1] : null;
  let files = Array.isArray(latestRecord?.files) ? latestRecord.files : [];
  if (!files.length) {
    const out = await git(
      ["diff-tree", "--no-commit-id", "--name-status", "-r", "--no-renames", tip],
      repoDir,
      { allowFail: true },
    );
    files = parseNameStatus(out);
  }
  return {
    ok: true,
    repoDir,
    branch: branchName,
    commitSha: tip,
    files,
    latestRecord,
    history,
    recordFile: await resolveRecordFile(repoDir, recordFile),
  };
}

/**
 * Continue from persisted artifacts in a fresh worktree checked out on the
 * branch. Works after the original session (and its worktree) is gone.
 */
export async function resumeWorkspaceFromArtifacts({ repoDir, branch = null, dir, recordFile = null } = {}) {
  const resolved = await resolvePersistedArtifacts({ repoDir, branch, recordFile });
  if (!resolved.ok) return resolved;
  if (!dir) return { ...resolved, resume: { command: `git -C ${repoDir} worktree add <dir> ${resolved.branch}` } };
  const target = path.resolve(dir);
  try {
    const st = await fs.stat(target).catch(() => null);
    if (st) return { ok: false, reason: `target dir already exists: ${target}`, branch: resolved.branch };
    await fs.mkdir(path.dirname(target), { recursive: true });
    await git(["worktree", "add", target, resolved.branch], repoDir);
  } catch (err) {
    const stderr = String(err?.stderr ?? "").trim();
    return { ok: false, reason: stderr || err?.message || String(err), branch: resolved.branch };
  }
  return {
    ok: true,
    repoDir,
    branch: resolved.branch,
    commitSha: resolved.commitSha,
    files: resolved.files,
    latestRecord: resolved.latestRecord,
    worktree: target,
  };
}

/**
 * Audit every change since `baseRef` (or since the first artifact record's
 * base) and attribute each file change to an agent/task.
 *
 * Attribution precedence per commit:
 *   1. commit trailers `Agent-Id:` / `Task-Id:` / `Turn-Id:` — `source: "commit"`
 *   2. the artifact record matching the commit sha — `source: "record"`
 *   3. the commit author — `source: "commit-author"`
 *   4. anything else (including uncommitted files with no record) —
 *      `source: "unattributed"`, `attributed: false`
 *
 * Never drops a change silently: unattributed changes stay in `changes` with
 * `attributed: false` and are counted in `unattributed`.
 */
export async function auditWorkspaceChanges({
  workspaceDir,
  baseRef = null,
  branch = null,
  recordFile = null,
} = {}) {
  if (typeof workspaceDir !== "string" || !workspaceDir) return { ok: false, reason: "workspaceDir is required" };
  if (!(await isGitWorkspace(workspaceDir))) return { ok: false, reason: "not a git workspace" };
  const records = await readArtifactRecords({ repoDir: workspaceDir, recordFile });
  const ref = branch ? String(branch).trim() : "HEAD";
  const resolveCommit = async (r) =>
    (await gitTrim(["rev-parse", "--verify", "--quiet", `${r}^{commit}`], workspaceDir, { allowFail: true })) || null;
  const headSha = await resolveCommit(ref);
  if (!headSha) return { ok: false, reason: `ref not found: ${ref}` };

  let baseSha = null;
  if (baseRef) {
    baseSha = await resolveCommit(baseRef);
    if (!baseSha) return { ok: false, reason: `baseRef not found: ${baseRef}` };
  } else {
    const scopedForBranch = branch ? records.filter((r) => r.branch === ref) : records;
    const earliest = scopedForBranch[0];
    const cand = earliest ? await resolveCommit(earliest.baseSha || earliest.previousHead) : null;
    if (cand && (await isAncestor(workspaceDir, cand, headSha))) baseSha = cand;
  }

  const range = baseSha ? `${baseSha}..${headSha}` : ref;
  const logOut = await git(
    ["log", "--reverse", "--no-renames", "--format=%H%x1f%an%x1f%ae%x1f%B%x1e", range],
    workspaceDir,
    { allowFail: true },
  );
  if (logOut == null) return { ok: false, reason: "cannot read commit history" };

  const changes = [];
  for (const chunk of logOut.split("\x1e")) {
    const text = chunk.replace(/^\s+/, "");
    if (!text) continue;
    const [sha, authorName, authorEmail, ...rest] = text.split("\x1f");
    const body = rest.join("\x1f");
    const showOut = await git(["show", "--no-renames", "--name-status", "--format=", sha], workspaceDir, {
      allowFail: true,
    });
    const files = parseNameStatus(showOut);
    if (!files.length) continue;
    const rec = records.find((r) => r.commitSha === sha) ?? null;
    const tAgent = trailerValue(body, "Agent-Id");
    const tTask = trailerValue(body, "Task-Id");
    const tTurn = trailerValue(body, "Turn-Id");
    const author = String(authorName ?? "").trim() || null;
    const recAttributed = Boolean(rec && (rec.agentId || rec.taskId || rec.turnId));
    const agentId = tAgent || rec?.agentId || author || null;
    const taskId = tTask || rec?.taskId || null;
    const turnId = tTurn || rec?.turnId || null;
    const source =
      tAgent || tTask ? "commit" : recAttributed ? "record" : author ? "commit-author" : "unattributed";
    const attributed = Boolean(agentId || taskId || turnId);
    for (const f of files) {
      changes.push({
        path: f.path,
        status: f.status,
        commitSha: sha,
        pending: false,
        author: { name: author, email: String(authorEmail ?? "").trim() || null },
        agentId,
        taskId,
        turnId,
        source,
        attributed,
      });
    }
  }

  // Uncommitted files still sitting in the workspace are listed too — matched
  // to the latest record naming that path, or explicitly left unattributed.
  // Pending files belong to this working tree — include them whenever the
  // audited ref is what this tree is on (same commit), whatever the branch label.
  const workspaceHead = (await gitTrim(["rev-parse", "HEAD"], workspaceDir, { allowFail: true })) || null;
  if (!branch || headSha === workspaceHead) {
    for (const entry of await statusEntries(workspaceDir)) {
      const rec =
        [...records].reverse().find((r) => Array.isArray(r.files) && r.files.some((f) => f.path === entry.path)) ?? null;
      const agentId = rec?.agentId ?? null;
      const taskId = rec?.taskId ?? null;
      const turnId = rec?.turnId ?? null;
      changes.push({
        path: entry.path,
        status: porcelainStatus(entry.code),
        commitSha: null,
        pending: true,
        author: null,
        agentId,
        taskId,
        turnId,
        source: rec ? "record" : "unattributed",
        attributed: Boolean(agentId || taskId || turnId),
      });
    }
  }

  const byAgent = {};
  for (const c of changes) {
    const key = c.agentId ?? "unattributed";
    if (!byAgent[key]) byAgent[key] = [];
    if (!byAgent[key].includes(c.path)) byAgent[key].push(c.path);
  }
  const unattributed = changes.filter((c) => !c.attributed).length;
  return {
    ok: true,
    workspaceDir,
    ref,
    baseSha,
    headSha,
    changes,
    byAgent,
    unattributed,
  };
}