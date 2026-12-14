// first-dispatch inventory must include legacy md-only changes.
//
// Run: node --test scripts/tide-drive-first-dispatch.test.mjs
//
// 病历（2026-12-14）：14 个在途 change 只有 tasks.md、没有 tasks.yaml，台账零行。
// runner 本来就支持 legacy 派发（整条 change 一张卡、tasks.md 勾选为验收），但
// drive 的 ignition 清单只扫 tasks.yaml —— 这 14 个对每一轮都不可见。判据是
// drive 自己的 --dry-run --json 输出：legacy change 出现在 planned 里。
// 负例：已归档 change（旧目录残留）不得被点火；已有台账行的不得重派（那是
// ignition 的语义：零行才点）。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-ignition-legacy-"));
  const work = path.join(root, "repo");
  const changes = path.join(work, "openspec", "changes");
  fs.mkdirSync(changes, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: work });
  execFileSync("git", ["-C", work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]);

  const legacy = (name, { archived = false } = {}) => {
    const dir = archived
      ? path.join(changes, "archive", `2026-01-01-${name}`)
      : path.join(changes, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "proposal.md"), `# ${name}\n`);
    fs.writeFileSync(path.join(dir, "tasks.md"), "# 任务\n\n- [ ] 1.1 do the thing\n");
    return dir;
  };
  legacy("legacy-a");
  legacy("legacy-b");
  legacy("old-archived", { archived: true });
  // All open tasks env-gated: the runner `continue`s before registering rows,
  // so ignition launching it would spawn-and-exit every round.
  const envDir = legacy("legacy-env-only");
  fs.writeFileSync(path.join(envDir, "tasks.md"), "# 任务\n\n- [ ] 1.1 真机验收截图\n");
  // Stale open dir whose archive copy exists (resurrection artifact): must be filtered.
  legacy("stale-dir");
  fs.mkdirSync(path.join(changes, "archive", "2026-02-01-stale-dir"), { recursive: true });
  fs.writeFileSync(path.join(changes, "archive", "2026-02-01-stale-dir", "tasks.md"), "- [x] done\n");

  // Schema the drive round reads. wave-ledger's own bootstrap does this, but
  // drive talks to sqlite via the CLI, so create the tables directly.
  const db = path.join(root, "tide.db");
  const q = (s) => execFileSync("sqlite3", [db, s], { encoding: "utf8" });
  q(`CREATE TABLE task_ledger (
      task_id TEXT PRIMARY KEY, wave_id TEXT NOT NULL, cluster_id TEXT, change_id TEXT,
      repo TEXT NOT NULL, base_sha TEXT NOT NULL, branch TEXT NOT NULL,
      file_whitelist TEXT NOT NULL DEFAULT '[]', acceptance TEXT NOT NULL DEFAULT '[]',
      deliverable TEXT NOT NULL DEFAULT 'required', kind TEXT NOT NULL DEFAULT 'implement',
      needs TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'queued',
      attempt INTEGER NOT NULL DEFAULT 0, priority INTEGER NOT NULL DEFAULT 0,
      evidence_ref TEXT, lease_owner TEXT, lease_expires_at INTEGER, heartbeat_at INTEGER,
      assign_to TEXT, created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)`);
  q(`CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL,
      attempt INTEGER, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL)`);
  q(`CREATE TABLE session_budget (session_id TEXT PRIMARY KEY, task_id TEXT, parent_id TEXT,
      agent TEXT, opened_at INTEGER NOT NULL, closed_at INTEGER)`);
  q(`CREATE TABLE session_budget_refusals (id INTEGER PRIMARY KEY AUTOINCREMENT)`);
  q(`CREATE TABLE wave_ledger (wave_id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER, closed_at INTEGER, updated_at INTEGER)`);
  q(`CREATE TABLE wave_events (id INTEGER PRIMARY KEY AUTOINCREMENT, wave_id TEXT, kind TEXT, detail TEXT, at INTEGER)`);
  q(`CREATE TABLE wave_reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, wave_id TEXT, task_id TEXT, reviewer TEXT, verdict TEXT, detail TEXT, at INTEGER)`);
  // legacy-b already has a ledger row: ignition is zero-row only.
  q(`INSERT INTO task_ledger (task_id, wave_id, change_id, repo, base_sha, branch, status, updated_at)
     VALUES ('bl-legacy-b', 'w-1', 'legacy-b', '/tmp/r', 'deadbeef', 'b', 'queued', 0)`);
  return db;
}

test("ignition 清单含 legacy md-only change；已归档/已有行/stale 目录不点火", () => {
  const db = fixture();
  const out = execFileSync("node", [path.join(REPO, "scripts", "tide-drive.mjs"), "--first-dispatch", "--dry-run", "--json", "--limit", "10"], {
    encoding: "utf8",
    env: {
      ...process.env,
      TIDE_DRIVE_REPO: path.join(path.dirname(db), "repo"),
      TIDE_DB: db,
    },
    cwd: REPO,
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const json = JSON.parse(out.slice(out.indexOf("{")));
  const planned = json.planned.map((p) => p.changeId);

  assert.ok(planned.includes("legacy-a"), "legacy md-only change 必须进 ignition 清单");
  assert.ok(!planned.includes("legacy-b"), "已有台账行的 change 不归 ignition（零行才点）");
  assert.ok(!planned.includes("legacy-env-only"), "全 env-gated 的 legacy change 不点火（runner 会跳过、形成每轮起停循环）");
  const skipIds = json.skipped.map((s) => s.changeId);
  assert.ok(skipIds.includes("legacy-env-only"), "被排除的 env-gated-only change 必须落具名 skip 行（静默失效律）");
  assert.ok(!planned.includes("stale-dir"), "开放目录残留（archive 已有副本）不得点火");
  assert.ok(!planned.includes("old-archived"), "archive 内目录不得点火");
  for (const p of json.planned) assert.equal(p.mode, "first_dispatch", "清单里的 launch 全部是 first_dispatch");
});
