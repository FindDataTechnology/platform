import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  captureResidueSnapshot,
  inspectWorktreeStats,
  isCommitAncestor,
  listWorktrees,
  preserveResidueRef,
  removeWorktree,
  resolveResidueMainTip,
} from "../lib/direction-residue-ops.js";
import {
  DIRECTION_RESIDUE_TABLE_DDL,
  activeResidueChangeIds,
  ensureDirectionResidueTable,
  listResidueEvents,
  recordResidueEvent,
} from "../lib/direction-residue-store.js";

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function sha256(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

test("residue ops: snapshot (tracked patch + untracked + sha256) → archive ref → remove worktree keeps branch", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tide-residue-ops-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  git(["init", "-q"], repo);
  git(["config", "user.email", "test@example.com"], repo);
  git(["config", "user.name", "Test"], repo);
  fs.writeFileSync(path.join(repo, "a.txt"), "base\n");
  git(["add", "a.txt"], repo);
  git(["commit", "-q", "-m", "base"], repo);
  const baseSha = git(["rev-parse", "HEAD"], repo).trim();
  const wtDir = path.join(root, "paas-tide-pump-wt-drive-demo-feature-wt");
  git(["worktree", "add", "-q", "-b", "drive/demo-feature", wtDir, "HEAD"], repo);
  fs.writeFileSync(path.join(wtDir, "a.txt"), "base\nchanged\n");
  fs.mkdirSync(path.join(wtDir, "nested"));
  fs.writeFileSync(path.join(wtDir, "nested", "b.txt"), "untracked content\n");
  fs.symlinkSync("a.txt", path.join(wtDir, "link.txt"));
  const wtSha = git(["rev-parse", "HEAD"], wtDir).trim();
  assert.equal(wtSha, baseSha);

  const wtList = listWorktrees(repo);
  assert.ok(wtList.some((w) => w.path === wtDir && w.branch === "drive/demo-feature" && !w.isMain));
  const stats = inspectWorktreeStats(wtList.find((w) => w.path === wtDir));
  assert.equal(stats.dirty, true);
  assert.ok(stats.dirtyFiles.includes("a.txt"));
  assert.ok(stats.dirtyFiles.includes("nested/b.txt"));
  assert.ok(stats.dirtyFiles.includes("link.txt"));

  const snapRoot = path.join(root, "snapshots");
  const snap = captureResidueSnapshot({
    worktreePath: wtDir,
    changeId: "demo-feature",
    outputRoot: snapRoot,
    manifestExtra: { disposition: "superseded", phase: "planned" },
    now: Date.UTC(2026, 11, 25, 6, 0, 0),
  });
  assert.ok(fs.existsSync(snap.snapshotPath));
  assert.ok(snap.snapshotPath.includes("demo-feature"));
  assert.equal(snap.snapshotSha256, sha256(path.join(snap.snapshotPath, "manifest.json")));
  const manifest = JSON.parse(fs.readFileSync(path.join(snap.snapshotPath, "manifest.json"), "utf8"));
  assert.equal(manifest.schema, "tide-residue-snapshot/v1");
  assert.equal(manifest.changeId, "demo-feature");
  assert.equal(manifest.headSha, baseSha);
  assert.equal(manifest.disposition, "superseded");
  const patch = fs.readFileSync(path.join(snap.snapshotPath, "tracked.patch"), "utf8");
  assert.match(patch, /changed/);
  assert.equal(manifest.trackedPatch.sha256, sha256(path.join(snap.snapshotPath, "tracked.patch")));
  assert.equal(fs.readFileSync(path.join(snap.snapshotPath, "untracked", "nested", "b.txt"), "utf8"), "untracked content\n");
  assert.ok(manifest.untracked.some((u) => u.path === "nested/b.txt" && u.kind === "file" && /^[0-9a-f]{64}$/.test(u.sha256)));
  assert.ok(manifest.untracked.some((u) => u.path === "link.txt" && u.kind === "symlink" && u.target === "a.txt"));
  assert.ok(fs.readFileSync(path.join(snap.snapshotPath, "status.txt"), "utf8").includes("a.txt"));

  const ref = preserveResidueRef({
    repo,
    changeId: "demo-feature",
    headSha: baseSha,
    now: Date.UTC(2026, 11, 25, 6, 0, 1),
  });
  assert.ok(ref.startsWith("refs/tide-residue/demo-feature/"));
  assert.equal(git(["rev-parse", `--verify`, ref], repo).trim(), baseSha);
  const ref2 = preserveResidueRef({
    repo,
    changeId: "demo-feature",
    headSha: baseSha,
    now: Date.UTC(2026, 11, 25, 6, 0, 1),
  });
  assert.equal(ref2, `${ref}-1`);
  assert.ok(git(["show-ref", "--verify", "refs/heads/drive/demo-feature"], repo).includes("drive/demo-feature"));

  removeWorktree({ repo, worktreePath: wtDir });
  assert.equal(fs.existsSync(wtDir), false);
  assert.ok(!listWorktrees(repo).some((w) => w.path === wtDir));
  // branch and archive ref survive worktree removal
  assert.ok(git(["branch", "--list", "drive/demo-feature"], repo).includes("drive/demo-feature"));
  assert.equal(git(["rev-parse", `--verify`, ref], repo).trim(), baseSha);
});

test("residue main-tip helpers: resolve explicit ref and test ancestry fail-closed", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tide-residue-main-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  git(["init", "-q"], repo);
  git(["config", "user.email", "test@example.com"], repo);
  git(["config", "user.name", "Test"], repo);
  fs.writeFileSync(path.join(repo, "a.txt"), "base\n");
  git(["add", "a.txt"], repo);
  git(["commit", "-q", "-m", "base"], repo);
  const baseSha = git(["rev-parse", "HEAD"], repo).trim();
  git(["checkout", "-q", "-b", "orphan"], repo);
  fs.writeFileSync(path.join(repo, "b.txt"), "orphan\n");
  git(["add", "b.txt"], repo);
  git(["commit", "-q", "-m", "orphan"], repo);
  const orphanSha = git(["rev-parse", "HEAD"], repo).trim();
  git(["checkout", "-q", "-"], repo);
  const tip = resolveResidueMainTip({ repo, mainRef: "HEAD" });
  assert.equal(tip.ref, "HEAD");
  assert.equal(tip.sha, baseSha);
  assert.equal(isCommitAncestor({ repo, ancestorSha: baseSha, descendantSha: baseSha }), true);
  assert.equal(isCommitAncestor({ repo, ancestorSha: orphanSha, descendantSha: baseSha }), false);
  assert.equal(isCommitAncestor({ repo, ancestorSha: null, descendantSha: baseSha }), false);
});

test("residue store: DDL ensure + insert/list/skip/fail decode and active change liveness", async () => {
  const calls = [];
  const rows = [];
  const fakeDb = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("INSERT INTO direction_residue_events")) {
        const row = {
          id: rows.length + 1,
          change_id: params[0],
          action: params[1],
          status: params[2],
          worktree_path: params[3],
          branch: params[4],
          head_sha: params[5],
          dirty: params[6],
          dirty_files: params[7],
          archive_ref: params[8],
          snapshot_path: params[9],
          snapshot_sha256: params[10],
          plan_file: params[11],
          reason: params[12],
          detail: params[13],
          created_at: params[14],
        };
        rows.push(row);
        return { rows: [row] };
      }
      if (sql.includes("WHERE change_id = $1")) {
        const matched = rows.filter((r) => r.change_id === params[0]).slice().reverse();
        return { rows: matched.slice(0, Math.max(1, Number(params[1]) || 100)) };
      }
      if (sql.includes("FROM direction_residue_events")) {
        return { rows: rows.slice().reverse().slice(0, Math.max(1, Number(params[0]) || 100)) };
      }
      if (sql.includes("FROM task_claims")) return { rows: [{ change_id: "live-a" }] };
      if (sql.includes("FROM task_ledger")) return { rows: [{ change_id: "live-b" }, { change_id: "live-a" }] };
      if (sql.includes("FROM task_queue")) return { rows: [{ change_id: "live-c" }] };
      return { rows: [] };
    },
  };
  await ensureDirectionResidueTable({ db: fakeDb });
  assert.equal(calls[0].sql, DIRECTION_RESIDUE_TABLE_DDL);
  assert.ok(calls[1].sql.includes("CREATE INDEX IF NOT EXISTS idx_direction_residue_change"));

  const ev = await recordResidueEvent({
    changeId: "demo",
    action: "archive-remove",
    status: "removed",
    worktreePath: "/tmp/wt",
    branch: "drive/demo",
    headSha: "abc",
    dirty: true,
    dirtyFiles: 2,
    archiveRef: "refs/tide-residue/demo/1",
    snapshotPath: "/tmp/snap",
    snapshotSha256: "f".repeat(64),
    planFile: "/tmp/plan.json",
    reason: "phase_archived",
    detail: { snapshotFiles: 3 },
    createdAt: 1234,
  }, { db: fakeDb });
  assert.equal(ev.id, 1);
  assert.equal(ev.changeId, "demo");
  assert.equal(ev.action, "archive-remove");
  assert.equal(ev.status, "removed");
  assert.equal(ev.dirty, true);
  assert.equal(ev.dirtyFiles, 2);
  assert.deepEqual(ev.detail, { snapshotFiles: 3 });
  const skipped = await recordResidueEvent({
    changeId: "demo",
    action: "freeze",
    status: "skipped",
    worktreePath: "/tmp/wt",
    reason: "live_lane",
  }, { db: fakeDb });
  assert.equal(skipped.id, 2);
  assert.equal(skipped.status, "skipped");

  const all = await listResidueEvents({ db: fakeDb, limit: 10 });
  assert.equal(all.length, 2);
  assert.equal(all[0].id, 2);
  const one = await listResidueEvents({ db: fakeDb, changeId: "demo", limit: 1 });
  assert.equal(one.length, 1);
  assert.ok(calls.some((c) => c.sql.includes("WHERE change_id = $1") && c.params[0] === "demo"));

  const live = await activeResidueChangeIds({ db: fakeDb });
  assert.deepEqual([...live].sort(), ["live-a", "live-b", "live-c"]);

  await assert.rejects(() => recordResidueEvent({ changeId: "demo", action: "bad", worktreePath: "/w" }, { db: fakeDb }), /未知 action/);
  await assert.rejects(() => recordResidueEvent({ changeId: "", action: "freeze", worktreePath: "/w" }, { db: fakeDb }), /changeId/);
  await assert.rejects(() => recordResidueEvent({ changeId: "x", action: "freeze", worktreePath: "" }, { db: fakeDb }), /worktreePath/);
});