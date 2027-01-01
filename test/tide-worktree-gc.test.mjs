import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { gcMergedWorktrees, parseWorktreePorcelain } from "../lib/tide-worktree-gc.js";
import { sprintMain } from "../facet/cli/sprint-commands.mjs";

function git(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return String(r.stdout || "").trim();
}

function commitFile(wt, file, content) {
  fs.writeFileSync(path.join(wt, file), content);
  git(wt, ["add", file]);
  git(wt, ["commit", "-qm", `add ${file}`]);
}

function mergedWorktree(repo, root, name, branch) {
  const wt = path.join(root, name);
  git(repo, ["worktree", "add", "-q", "-b", branch, wt, "main"]);
  commitFile(wt, `${name}.txt`, `${name}\n`);
  git(repo, ["merge", "-q", "--no-ff", branch, "-m", `merge ${branch}`]);
  return wt;
}

test("parseWorktreePorcelain keeps the main marker on the first block only", () => {
  const blocks = parseWorktreePorcelain([
    "worktree /repo",
    "HEAD aaa",
    "branch refs/heads/main",
    "",
    "worktree /repo-wt",
    "HEAD bbb",
    "detached",
    "",
  ].join("\n"));
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].main, true);
  assert.equal(blocks[0].branch, "refs/heads/main");
  assert.equal(blocks[1].main, false);
  assert.equal(blocks[1].detached, true);
});

test("gcMergedWorktrees only collects clean, merged, idle and unprotected worktrees", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "tide-worktree-gc-"));
  const repo = path.join(base, "main-repo");
  const root = path.join(base, "finddata");
  const dispatch = path.join(base, "dispatch");
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(dispatch, { recursive: true });
  try {
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.email", "test@example.com"]);
    git(repo, ["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(repo, "README.md"), "hello\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "init"]);
    // A non-worktree directory under the root must be ignored.
    fs.mkdirSync(path.join(root, "notes"));
    fs.writeFileSync(path.join(root, "notes", "todo.txt"), "x\n");

    const merged = mergedWorktree(repo, root, "merged-wt", "feat/merged");
    const young = mergedWorktree(repo, root, "young-wt", "feat/young");
    const protectedWt = mergedWorktree(repo, root, "protected-wt", "feat/protected");
    const dirty = path.join(root, "dirty-wt");
    git(repo, ["worktree", "add", "-q", "-b", "feat/dirty", dirty, "main"]);
    commitFile(dirty, "dirty-committed.txt", "committed\n");
    git(repo, ["merge", "-q", "--no-ff", "feat/dirty", "-m", "merge feat/dirty"]);
    fs.writeFileSync(path.join(dirty, "README.md"), "uncommitted edit\n");
    const unmerged = path.join(root, "unmerged-wt");
    git(repo, ["worktree", "add", "-q", "-b", "feat/unmerged", unmerged, "main"]);
    commitFile(unmerged, "unmerged.txt", "not merged\n");

    const env = { ...process.env, TIDE_DISPATCH_DIR: dispatch, FACET_WORKTREE_GC_PROTECT: "" };
    delete env.TIDE_DRIVE_REPO;
    const mergedReal = `${fs.realpathSync(path.dirname(merged))}/merged-wt`;

    // Report-only pass: everything merged & idle is listed, nothing is removed.
    const dry = gcMergedWorktrees({ root, env, olderThanDays: 0, apply: false, protect: [protectedWt] });
    assert.equal(dry.ok, true, JSON.stringify(dry.errors));
    assert.equal(dry.apply, false);
    assert.equal(dry.repos, 1, "all checkouts share one repo");
    const candidates = dry.candidates.map((c) => fs.realpathSync(c.path)).sort();
    assert.deepEqual(candidates, [fs.realpathSync(merged), fs.realpathSync(young)].sort(), JSON.stringify(dry.candidates));
    assert.equal(dry.skipped.main, 1, "main checkout is never a candidate");
    assert.equal(dry.skipped.protected, 1);
    assert.equal(dry.skipped.dirty, 1);
    assert.equal(dry.skipped.unmerged, 1);
    assert.equal(fs.existsSync(merged), true, "report-only mode does not delete");

    // Older-than guard: a recently merged checkout stays when the window is 7 days.
    const gated = gcMergedWorktrees({ root, env, olderThanDays: 7, apply: true, protect: [protectedWt] });
    assert.equal(gated.removed.length, 0);
    assert.ok(gated.skipped.young >= 2, JSON.stringify(gated.skipped));
    assert.equal(fs.existsSync(merged), true);

    // Apply: only the merged, clean, idle checkout is collected.
    const applied = gcMergedWorktrees({ root, env, olderThanDays: 0, apply: true, protect: [protectedWt] });
    assert.equal(applied.removed.length, 2, JSON.stringify(applied));
    assert.equal(fs.existsSync(merged), false, "merged worktree removed");
    assert.equal(fs.existsSync(young), false, "second merged worktree removed");
    assert.ok(!git(repo, ["worktree", "list", "--porcelain"]).includes(`worktree ${mergedReal}\n`), "worktree registration pruned");
    assert.equal(fs.existsSync(protectedWt), true, "protected worktree kept");
    assert.equal(fs.existsSync(dirty), true, "dirty worktree kept");
    assert.equal(fs.existsSync(unmerged), true, "unmerged worktree kept");

    // Dirty-but-merged checkouts are only collected with --include-dirty, after a backup.
    const backupDir = path.join(base, "backup");
    const withDirty = gcMergedWorktrees({ root, env, olderThanDays: 0, apply: true, includeDirty: true, backupDir, protect: [protectedWt] });
    assert.equal(withDirty.removed.length, 1, JSON.stringify(withDirty));
    assert.equal(fs.existsSync(dirty), false, "dirty merged worktree removed with includeDirty");
    assert.ok(fs.readFileSync(path.join(backupDir, "dirty-wt.diff"), "utf8").includes("uncommitted edit"), "dirty diff backed up before removal");
    assert.equal(fs.existsSync(unmerged), true, "unmerged worktree still kept");

    // The CLI path reports the same thing (dry run by default).
    const out = [];
    const errs = [];
    const code = await sprintMain(["worktree", "gc", "--root", root, "--older-than-days", "0", "--protect", protectedWt, "--json"], {
      env,
      log: (line) => out.push(line),
      logError: (line) => errs.push(line),
    });
    assert.equal(code, 0, errs.join("\n"));
    const parsed = JSON.parse(out[out.length - 1]);
    assert.equal(parsed.command, "worktree gc");
    assert.equal(parsed.apply, false);
    assert.equal(parsed.ok, true);
    assert.ok(Array.isArray(parsed.candidates));
    assert.equal(fs.existsSync(unmerged), true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
