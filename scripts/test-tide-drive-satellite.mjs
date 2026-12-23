// ── satellite-repo-dispatch 1.2: drive discovery loop merges satellite inventory ──
//
// 判据（tasks.yaml 1.2 accept-discover-satellite）：
//   - 卫星仓 tasks.yaml change 出现在候选里且带 repo 字段（正例）；
//   - 同名并存时只派 paas-tide 那个，卫星仓条目有具名 skip（负例）；
//   - 不存在/无 openspec/changes 的卫星根具名 skip，不崩（负例）；
//   - legacy tasks.md 全 env-gated 的卫星 change 不进候选（负例）。
//
// 纯函数注测：fs 注入内存 fixture，不碰真盘、不碰真库。
// 末尾 CLI --dry-run 用例走真 tmp 仓 + 真 sqlite 台账，证明发现循环确实接线。
//
// Run: node --test scripts/test-tide-drive-satellite.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  SATELLITE_DUPLICATE_PREFIX,
  laneWorktreeFor,
  satelliteChangeInventory,
} from "./tide-drive.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** In-memory fs: dirs = [abs dir paths], files = { absPath: content }. */
function makeFs({ dirs = [], files = {} } = {}) {
  const dirSet = new Set(dirs.map((d) => path.resolve(d)));
  const fileMap = new Map(Object.entries(files).map(([p, c]) => [path.resolve(p), c]));

  const exists = (p) => {
    const abs = path.resolve(p);
    return dirSet.has(abs) || fileMap.has(abs);
  };
  const readdir = (p, opts = {}) => {
    const abs = path.resolve(p);
    if (!dirSet.has(abs)) throw new Error(`ENOENT: ${p}`);
    const seen = new Map();
    for (const d of dirSet) {
      if (d === abs) continue;
      if (path.dirname(d) === abs) seen.set(path.basename(d), true);
    }
    for (const f of fileMap.keys()) {
      if (path.dirname(f) === abs) seen.set(path.basename(f), false);
    }
    const entries = [...seen.entries()].map(([name, isDir]) => ({
      name,
      isDirectory: () => isDir,
      isFile: () => !isDir,
    }));
    return opts?.withFileTypes ? entries : entries.map((e) => e.name);
  };
  const readFile = (p) => {
    const abs = path.resolve(p);
    if (!fileMap.has(abs)) throw new Error(`ENOENT: ${p}`);
    return fileMap.get(abs);
  };
  return { existsSync: exists, readdirSync: readdir, readFileSync: readFile };
}

/** Build an in-memory satellite openspec tree. */
function satelliteTree(repo, changes = {}, { withChangesDir = true } = {}) {
  const dirs = [repo, path.join(repo, "openspec")];
  if (withChangesDir) dirs.push(path.join(repo, "openspec", "changes"));
  const files = {};
  for (const [name, spec] of Object.entries(changes)) {
    const cdir = path.join(repo, "openspec", "changes", name);
    dirs.push(cdir);
    if (spec.tasksYaml !== undefined) files[path.join(cdir, "tasks.yaml")] = spec.tasksYaml;
    if (spec.tasksMd !== undefined) files[path.join(cdir, "tasks.md")] = spec.tasksMd;
  }
  return { dirs, files };
}

// ── pure inventory ──────────────────────────────────────────────────────────

test("卫星仓 tasks.yaml change 出现在候选里且带 repo 字段（正例）", () => {
  const SAT = "/ws/fd-memory";
  const fx = satelliteTree(SAT, {
    "memory-bitemporal-links": { tasksYaml: 'tasks:\n  - id: "1.1"\n' },
  });
  const out = satelliteChangeInventory({
    roots: [{ name: "fd-memory", path: SAT }],
    primaryChangeIds: ["some-paas-tide-change"],
    fs: makeFs(fx),
  });

  assert.deepEqual(out.changes.map((c) => c.changeId), ["memory-bitemporal-links"]);
  const hit = out.changes[0];
  assert.equal(hit.repo, SAT, "候选必须带 repo 字段（卫星仓根路径）");
  assert.equal(hit.repoName, "fd-memory");
  assert.equal(hit.source, "satellite");
  assert.equal(hit.hasPlan, true);
  assert.equal(out.skipped.length, 0);
});

test("同名冲突：paas-tide 优先，卫星仓条目具名 skip（负例）", () => {
  const SAT = "/ws/fd-knowledge";
  const fx = satelliteTree(SAT, {
    "shared-change": { tasksYaml: "tasks: []\n" },
    "satellite-only": { tasksYaml: "tasks: []\n" },
  });
  const out = satelliteChangeInventory({
    roots: [{ name: "fd-knowledge", path: SAT }],
    primaryChangeIds: ["shared-change"],
    fs: makeFs(fx),
  });

  assert.deepEqual(
    out.changes.map((c) => c.changeId),
    ["satellite-only"],
    "冲突的卫星仓 change 不得进入候选（只派 paas-tide 那个）",
  );
  assert.equal(out.changes[0].repo, SAT);

  const dup = out.skipped.find((s) => s.changeId === "shared-change");
  assert.ok(dup, "冲突条目必须具名 skip，不得静默消失");
  assert.equal(dup.repo, SAT);
  assert.match(dup.reason, new RegExp(`${SATELLITE_DUPLICATE_PREFIX}paas-tide`));
  assert.equal(out.skipped.length, 1);
});

test("legacy tasks.md：有可跑任务进候选并带 repo；全 env-gated 具名 skip（负例）", () => {
  const SAT = "/ws/fd-memory";
  const fx = satelliteTree(SAT, {
    "legacy-runnable": { tasksMd: "# 任务\n\n- [ ] 1.1 实现卫星仓入口\n" },
    "legacy-env-only": { tasksMd: "# 任务\n\n- [ ] 1.1 真机验收截图\n" },
  });
  const out = satelliteChangeInventory({
    roots: [{ name: "fd-memory", path: SAT }],
    primaryChangeIds: [],
    fs: makeFs(fx),
  });

  assert.deepEqual(out.changes.map((c) => c.changeId), ["legacy-runnable"]);
  assert.equal(out.changes[0].repo, SAT);
  assert.equal(out.changes[0].hasPlan, false);

  const envOnly = out.skipped.find((s) => s.changeId === "legacy-env-only");
  assert.ok(envOnly, "全 env-gated 的 legacy change 必须具名 skip");
  assert.equal(envOnly.repo, SAT);
  assert.match(envOnly.reason, /env-gated/);
});

test("负例：无 openspec/changes 的卫星根具名 skip 不崩；无 tasks 文件的目录/archive 被忽略", () => {
  const missing = "/ws/fd-empty";
  const fxEmpty = satelliteTree(missing, {}, { withChangesDir: false });

  const outEmpty = satelliteChangeInventory({
    roots: [{ name: "fd-empty", path: missing }],
    primaryChangeIds: [],
    fs: makeFs(fxEmpty),
  });
  assert.deepEqual(outEmpty.changes, []);
  assert.equal(outEmpty.skipped.length, 1);
  assert.equal(outEmpty.skipped[0].repo, missing);
  assert.match(outEmpty.skipped[0].reason, /no openspec\/changes/);

  const SAT = "/ws/fd-memory";
  const fx = satelliteTree(SAT, {
    "no-plan-dir": {},
    archive: {},
  });
  // archive 下即使有 tasks.yaml 也不能当作 change。
  const fsMixed = {
    dirs: [...fx.dirs, path.join(SAT, "openspec", "changes", "archive", "2026-01-01-old")],
    files: {
      ...fx.files,
      [path.join(SAT, "openspec", "changes", "archive", "2026-01-01-old", "tasks.yaml")]: "tasks: []\n",
    },
  };
  const out = satelliteChangeInventory({
    roots: [{ name: "fd-memory", path: SAT }],
    primaryChangeIds: [],
    fs: makeFs(fsMixed),
  });
  assert.deepEqual(out.changes, [], "没有 tasks.yaml/tasks.md 的目录与 archive 不得进候选");
  assert.equal(out.skipped.length, 0);
});

test("多卫星根：各自 repo 正确；跨根同名第二个具名 skip（负例）", () => {
  const MEM = "/ws/fd-memory";
  const KNOW = "/ws/fd-knowledge";
  const mem = satelliteTree(MEM, { "same-id": { tasksYaml: "tasks: []\n" } });
  const know = satelliteTree(KNOW, {
    "same-id": { tasksYaml: "tasks: []\n" },
    "knowledge-only": { tasksYaml: "tasks: []\n" },
  });
  const fsMerged = {
    dirs: [...mem.dirs, ...know.dirs],
    files: { ...mem.files, ...know.files },
  };

  const out = satelliteChangeInventory({
    roots: [
      { name: "fd-memory", path: MEM },
      { name: "fd-knowledge", path: KNOW },
    ],
    primaryChangeIds: [],
    fs: makeFs(fsMerged),
  });

  assert.deepEqual(
    out.changes.map((c) => [c.changeId, c.repo]),
    [["same-id", MEM], ["knowledge-only", KNOW]],
  );
  const dup = out.skipped.find((s) => s.changeId === "same-id");
  assert.ok(dup, "跨根同名第二个必须具名 skip");
  assert.equal(dup.repo, KNOW);
  assert.match(dup.reason, /duplicate-of-fd-memory/);
});

// ── wiring (source-level pins) ──────────────────────────────────────────────

test("drive 发现循环接线：satelliteRoots 解析、冲突 skip 汇入输出、planBuildable 用 change 所属 repo", () => {
  const src = fs.readFileSync(new URL("./tide-drive.mjs", import.meta.url), "utf8");
  assert.match(src, /import \{ satelliteRoots \} from "\.\.\/lib\/satellite-roots\.js"/, "解析卫星根走 1.1 的 lib/satellite-roots.js");
  assert.match(src, /satelliteChangeInventory\(\{ roots: resolved\.roots/, "发现循环调用卫星 inventory 纯函数");
  assert.match(src, /changeRepoOf\.get\(changeId\) \?\? REPO/, "卫星 change 带所属 repo，其余回落 paas-tide REPO");
  assert.match(src, /\.\.\.ignitionSkips, \.\.\.satelliteSkips/, "卫星仓具名 skip 汇入 JSON skipped");
  // 2026-12-23：调用点多了 allowArchived（steward 轮要看见已归档但 merge 未收口的 change，
  // fda72527c5）；钉死「repo 仍取 change 所属仓」这一条，不钉死整行字面量。
  assert.match(src, /planBuildableOf\(p\.changeId, \{ repo: p\.repo \?\? REPO[,}]/, "planBuildable 按 change 所属仓解析");
});

// ── CLI dry-run discovery proof (real tmp repos + sqlite ledger) ───────────

const SQLITE3 = (() => {
  try {
    return execFileSync("sqlite3", ["-version"], { encoding: "utf8" });
  } catch {
    return null;
  }
})();

const PLAN_YAML = (changeId) => `tasks:
  - id: "1.1"
    kind: implement
    role: tide-implementer
    change: ${changeId}
    files:
      - a.txt
    acceptance:
      - id: a
        kind: command-succeeds
        command: bash -c 'true'
    cls: codeable
`;

test("lane-repo-bound：卫星卡的工作树建在卫星仓名下，paas 卡不变（2.1 判据）", () => {
  const paas = laneWorktreeFor({ changeId: "some-change", exists: () => false });
  const sat = laneWorktreeFor({ changeId: "some-change", exists: () => false, repoBase: path.join(os.tmpdir(), "fd-memory") });
  assert.equal(path.basename(paas.wt), "paas-tide-drive-some-change-wt", "paas 卡保持历史命名");
  assert.equal(path.basename(sat.wt), "fd-memory-drive-some-change-wt", "卫星卡按仓名建树");
  assert.notEqual(paas.wt, sat.wt, "同名 change 在两个仓的树不得相撞");
  // 负例：显式传 paas-tide 自身与缺省逐字节一致（默认行为未被改动）。
  const explicit = laneWorktreeFor({ changeId: "some-change", exists: () => false, repoBase: REPO });
  assert.equal(explicit.wt, paas.wt);
});

test("drive --first-dispatch --dry-run：卫星仓 change 进 planned 带 repo；同名冲突只派 paas-tide + 具名 skip", {
  skip: SQLITE3 ? false : "sqlite3 CLI unavailable — tide drive itself cannot run without it",
}, () => {
  // Fixture ids carry a nonce: the drive's in-flight guard probes REAL local
  // processes by change name (runnerAliveForChange), so a developer machine
  // running a lane whose change happens to share a fixture name turns this
  // test red while CI stays green (measured 2026-12-16: `shared-change` and
  // `memory-recall-bench` both matched live lanes locally).
  const nonce = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const FX_PAAS = `paas-only-${nonce}`;
  const FX_SHARED = `shared-change-${nonce}`;
  const FX_SAT = `satellite-only-${nonce}`;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-satellite-inv-"));
  const work = path.join(root, "paas-tide");
  const mem = path.join(root, "fd-memory");
  const know = path.join(root, "fd-knowledge");
  const db = path.join(root, "tide.db");

  const mkRepo = (dir, { git = true } = {}) => {
    fs.mkdirSync(path.join(dir, "openspec", "changes"), { recursive: true });
    if (git) {
      fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
      execFileSync("git", ["init", "-q"], { cwd: dir });
    }
  };
  const mkChange = (repo, id) => {
    const dir = path.join(repo, "openspec", "changes", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "tasks.yaml"), PLAN_YAML(id));
  };

  mkRepo(work);
  execFileSync("git", ["-C", work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base"]);
  mkChange(work, FX_PAAS);
  mkChange(work, FX_SHARED); // 同名冲突的 paas-tide 侧
  mkRepo(mem);
  mkChange(mem, FX_SAT); // 卫星仓独有 change
  mkRepo(know);
  mkChange(know, FX_SHARED); // 同名冲突的卫星仓侧 → 必须具名 skip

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
  q(`CREATE TABLE wave_reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, wave_id TEXT, task_id TEXT, change_id TEXT, reviewer TEXT, verdict TEXT, detail TEXT, reasons TEXT, at INTEGER)`);

  const out = execFileSync("node", [path.join(REPO, "scripts", "tide-drive.mjs"), "--first-dispatch", "--dry-run", "--json", "--limit", "10"], {
    encoding: "utf8",
    env: {
      ...process.env,
      TIDE_DRIVE_REPO: work,
      TIDE_DB: db,
    },
    cwd: REPO,
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const json = JSON.parse(out.slice(out.indexOf("{")));
  const byId = new Map(json.planned.map((p) => [p.changeId, p]));

  assert.deepEqual([...byId.keys()].sort(), [FX_SAT, FX_PAAS, FX_SHARED].sort());
  assert.equal(
    byId.get(FX_SAT).repo,
    mem,
    "卫星仓 tasks.yaml change 出现在候选且 repo = 卫星仓路径",
  );
  assert.equal(byId.get(FX_PAAS).repo, work, "paas-tide change 的 repo 仍是 paas-tide");
  assert.equal(byId.get(FX_SHARED).repo, work, "同名并存时只派 paas-tide 那个");

  const conflict = (json.skipped ?? []).find((s) => s.changeId === FX_SHARED && s.repo === know);
  assert.ok(conflict, "卫星仓同名条目必须落具名 skip（带卫星仓 repo）");
  assert.match(conflict.reason, /duplicate-of-paas-tide/);
});
test("batch-repo-bound：卫星 change 的批车道树也建在卫星仓名下（12-17 漏洞回归）", async () => {
  // Bug: the single-change lane passed repoBase but the BATCH lane did not —
  // a satellite batch's tree landed under the paas-tide prefix, the change
  // dir was missing, and the runner degraded to legacy placeholder rows
  // (measured on memory-bench-poison-baseline --review/--verify).
  // The batch path now derives batchRepoBase = repoOf(b.changes[0]).
  const mem = path.join(os.tmpdir(), "fd-memory-batch-fixture");
  const paasWt = laneWorktreeFor({ changeId: "some-change", exists: () => false });
  const satWt = laneWorktreeFor({ changeId: "some-change", exists: () => false, repoBase: mem });
  assert.ok(
    !satWt.wt.startsWith(path.join(path.dirname(REPO), "paas-tide-drive-")),
    `卫星批的车道树不得落在 paas-tide 前缀下: ${satWt.wt}`,
  );
  assert.ok(satWt.wt.includes("fd-memory"), `卫星批树应含卫星仓名: ${satWt.wt}`);
  assert.ok(paasWt.wt.includes("paas-tide"), "paas 批树保持原前缀");
});
