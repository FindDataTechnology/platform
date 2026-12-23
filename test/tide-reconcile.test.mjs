// ── tide-reconcile.test.mjs ──────────────────────────────────────────────────
//
// 测试 classifyReadyTasks 分类逻辑：
// 1. 五类各一条夹具
// 2. 跨根优先：本仓 active ∧ 外根 archived → active
// 3. --apply 只对 archived 写 done（通过 applyClassification 夹具 ledger）
// 4. report-only 默认零写（classifyReadyTasks 不改任务）
// 5. 降级：维护根清单缺失时 degraded=true

import { describe, it, before, after } from "node:test";
import { strictEqual, deepStrictEqual, ok } from "node:assert";
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  classifyReadyTasks, resolveOpenspecRoots, parseArchiveDirName,
  findArchivePath, findActivePath, checkWorktreeExists, formatReport,
  applyClassification,
} from "../scripts/tide-reconcile.mjs";

const TEST_ROOT = join(tmpdir(), `tide-reconcile-test-${Date.now()}`);

function setupFixtures() {
  // openspec 真实结构：活跃 change 直接在 openspec/changes/<changeId>/，归档在 archive/YYYY-MM-DD-<changeId>/
  const dirs = [
    "local/openspec/changes/local-active-change",
    "local/openspec/changes/archive/2026-12-10-local-archived-change",
    "external/openspec/changes/external-active-change",
    "external/openspec/changes/archive/2026-12-10-external-archived-change",
    "worktrees/superseded-wt",
    // 卫星仓：<root>/<repo>/openspec/changes，仓根 .git 是目录（真实克隆）
    "local/satellite-repo/openspec/changes/archive/2026-12-19-satellite-archived-change",
    "local/satellite-repo/.git",
    // worktree：_同形目录_ 但 .git 是文件、HEAD 停在 lane 分支——它的归档不能算交付
    "local/lane-wt/openspec/changes/archive/2026-12-19-lane-only-archived-change",
    "gitdirs/lane-wt",
    // trunk 检出的 worktree：.git 也是文件，但 HEAD=refs/heads/main——它的归档必须认
    "local/trunk-wt/openspec/changes/archive/2026-12-19-trunk-archived-change",
    "gitdirs/trunk-wt",
  ];
  for (const d of dirs) mkdirSync(join(TEST_ROOT, d), { recursive: true });
  writeFileSync(join(TEST_ROOT, "local/lane-wt/.git"), `gitdir: ${join(TEST_ROOT, "gitdirs/lane-wt")}\n`);
  writeFileSync(join(TEST_ROOT, "gitdirs/lane-wt/HEAD"), "ref: refs/heads/drive/lane-only\n");
  writeFileSync(join(TEST_ROOT, "local/trunk-wt/.git"), `gitdir: ${join(TEST_ROOT, "gitdirs/trunk-wt")}\n`);
  writeFileSync(join(TEST_ROOT, "gitdirs/trunk-wt/HEAD"), "ref: refs/heads/main\n");

  const rootsContent = [
    `root ${join(TEST_ROOT, "local")}`,
    `satellite ${join(TEST_ROOT, "external")}`,
    ``,
  ].join("\n");
  writeFileSync(join(TEST_ROOT, "maintenance-roots.txt"), rootsContent);

  return {
    localChanges: join(TEST_ROOT, "local/openspec/changes"),
    localArchive: join(TEST_ROOT, "local/openspec/changes/archive"),
    satelliteArchive: join(TEST_ROOT, "local/satellite-repo/openspec/changes/archive"),
    laneArchive: join(TEST_ROOT, "local/lane-wt/openspec/changes/archive"),
    trunkArchive: join(TEST_ROOT, "local/trunk-wt/openspec/changes/archive"),
    externalChanges: join(TEST_ROOT, "external/openspec/changes"),
    externalArchive: join(TEST_ROOT, "external/openspec/changes/archive"),
    worktreeSuperseded: join(TEST_ROOT, "worktrees/superseded-wt"),
    worktreeOrphaned: join(TEST_ROOT, "worktrees/orphaned-wt"),
    rootsFile: join(TEST_ROOT, "maintenance-roots.txt"),
    localRepoRoot: join(TEST_ROOT, "local"),
  };
}

function teardownFixtures() {
  if (existsSync(TEST_ROOT)) rmSync(TEST_ROOT, { recursive: true, force: true });
}

const fsMock = {
  readFileSync: (p) => readFileSync(p, "utf8"),
  existsSync,
  realpathSync,
  readdirSync,
};

/** 夹具 ledger：getTask 查表，getWaveDb 记录 UPDATE/INSERT 调用 */
function makeLedgerMock(tasks) {
  const byId = new Map(tasks.map(t => [t.taskId, { ...t }]));
  const updates = [];
  const events = [];
  return {
    byId, updates, events,
    getTask(id) { return byId.get(id) ?? null; },
    getWaveDb() {
      return {
        transaction(fn) {
          return {
            immediate() {
              fn();
              return {};
            },
          };
        },
        prepare(sql) {
          return {
            run(...args) {
              if (sql.includes("UPDATE task_ledger")) {
                updates.push(args);
                // SQL 里 status 写死为 'done'，参数只有 [now, taskId]
                const taskId = args[1];
                const t = byId.get(taskId);
                if (t) t.status = "done";
              } else if (sql.includes("INSERT INTO task_events")) {
                events.push(args);
              }
              return { changes: 1 };
            },
          };
        },
      };
    },
  };
}

describe("tide-reconcile 分类逻辑", () => {
  let fixtures;

  before(() => { fixtures = setupFixtures(); });
  after(() => { teardownFixtures(); });

  it("parseArchiveDirName 解析标准归档目录名", () => {
    deepStrictEqual(parseArchiveDirName("2026-12-10-test-change"), { date: "2026-12-10", changeId: "test-change" });
    strictEqual(parseArchiveDirName("bad-format"), null);
  });

  it("resolveOpenspecRoots 从 maintenance-roots.txt 解析根路径", () => {
    const roots = resolveOpenspecRoots({ fs: fsMock, rootsPath: fixtures.rootsFile, localRepoRoot: fixtures.localRepoRoot });
    ok(roots.active.length >= 2, `应至少找到 2 个 active 根，实际 ${roots.active.length}`);
    ok(roots.archive.length >= 2, `应至少找到 2 个 archive 根，实际 ${roots.archive.length}`);
    strictEqual(roots.degraded, false);
  });

  it("resolveOpenspecRoots 缺失 maintenance-roots.txt 时降级", () => {
    const fsMockDegraded = {
      readFileSync: () => { throw new Error("ENOENT"); },
      existsSync: (p) => p.includes("maintenance-roots.txt") ? false : existsSync(p),
      realpathSync,
    };
    const roots = resolveOpenspecRoots({ fs: fsMockDegraded, localRepoRoot: fixtures.localRepoRoot });
    strictEqual(roots.degraded, true);
    ok(roots.note && roots.note.includes("降级"));
  });

  it("降级态也枚举 home/finddata 下一层卫星仓根（lane 克隆仍排除）", () => {
    const home = join(TEST_ROOT, "home-degraded");
    mkdirSync(join(home, "finddata/openspec/changes/archive/2026-12-19-home-local-archived-change"), { recursive: true });
    const satArchive = join(home, "finddata/degraded-sat/openspec/changes/archive");
    mkdirSync(join(satArchive, "2026-12-19-degraded-sat-archived-change"), { recursive: true });
    mkdirSync(join(home, "finddata/degraded-sat/.git"), { recursive: true });
    writeFileSync(join(home, "finddata/degraded-sat/.git/HEAD"), "ref: refs/heads/main\n");
    const laneArchive = join(home, "finddata/degraded-lane/openspec/changes/archive/2026-12-19-degraded-lane-archived-change");
    mkdirSync(laneArchive, { recursive: true });
    // 未合入 lane 是 `.git` 文件的 worktree（HEAD 指向 drive/* 分支）——用真形状建夹具
    // （`.git` 目录是 clone，按 isUnmergedLane 的新判据它算可信树，不属于 lane）。
    mkdirSync(join(home, "gitdirs/degraded-lane"), { recursive: true });
    writeFileSync(join(home, "gitdirs/degraded-lane/HEAD"), "ref: refs/heads/drive/lane\n");
    writeFileSync(join(home, "finddata/degraded-lane/.git"), `gitdir: ${join(home, "gitdirs/degraded-lane")}\n`);

    const roots = resolveOpenspecRoots({
      fs: fsMock, rootsPath: join(TEST_ROOT, "missing-maintenance-roots.txt"),
      localRepoRoot: fixtures.localRepoRoot, homeDir: home,
    });
    strictEqual(roots.degraded, true);
    ok(roots.archive.some(p => realpathSync(p) === realpathSync(satArchive)),
      `降级态也应扫到 home/finddata 下卫星仓归档；实际 ${JSON.stringify(roots.archive)}`);
    ok(findArchivePath("degraded-sat-archived-change", roots.archive, { fs: fsMock }));
    strictEqual(findArchivePath("degraded-lane-archived-change", roots.archive, { fs: fsMock }), null,
      "降级态的未合入 lane 克隆归档仍不得进扫描面");
  });

  it("maintenance-roots.txt 的 ~ 路径按 homeDir 展开（不依赖进程 HOME）", () => {
    const home = join(TEST_ROOT, "home-tilde");
    const wsArchive = join(home, "ws/openspec/changes/archive");
    mkdirSync(join(wsArchive, "2026-12-19-tilde-archived-change"), { recursive: true });
    mkdirSync(join(home, "ws/.git"), { recursive: true });
    writeFileSync(join(home, "ws/.git/HEAD"), "ref: refs/heads/main\n");
    const rootsFile = join(TEST_ROOT, "tilde-roots.txt");
    writeFileSync(rootsFile, "root ~/ws\n");

    const roots = resolveOpenspecRoots({
      fs: fsMock, rootsPath: rootsFile, localRepoRoot: fixtures.localRepoRoot, homeDir: home,
    });
    strictEqual(roots.degraded, false);
    ok(roots.archive.includes(realpathSync(wsArchive)),
      `~ 应按 homeDir 展开；实际 ${JSON.stringify(roots.archive)}`);
    ok(findArchivePath("tilde-archived-change", roots.archive, { fs: fsMock }));
  });

  it("snapshot/vendor/未知类型的清单行不进扫描面（快照归档不得判 done）", () => {
    // 清单只认 `root` / `satellite` 两类行。`snapshot` 是冻结副本、`vendor` 是第三方
    // 代码，它们目录里的 archive 不代表「已合入本仓」，与其下一层卫星仓一律不收。
    const snapRoot = join(TEST_ROOT, "snapshot-root");
    mkdirSync(join(snapRoot, "openspec/changes/archive/2026-12-19-snapshot-archived-change"), { recursive: true });
    mkdirSync(join(snapRoot, ".git"), { recursive: true });
    writeFileSync(join(snapRoot, ".git/HEAD"), "ref: refs/heads/main\n");
    const snapSat = join(snapRoot, "snap-sat");
    mkdirSync(join(snapSat, "openspec/changes/archive/2026-12-19-snapshot-sat-archived-change"), { recursive: true });
    mkdirSync(join(snapSat, ".git"), { recursive: true });
    writeFileSync(join(snapSat, ".git/HEAD"), "ref: refs/heads/main\n");
    const rootsFile = join(TEST_ROOT, "skip-type-roots.txt");
    writeFileSync(rootsFile, [
      `snapshot ${snapRoot}`,
      `vendor ${snapRoot}`,
      `mirror ${snapRoot}`, // 未登记的类型同样不收，避免新类型静默扩大判定面
      ``,
    ].join("\n"));

    const roots = resolveOpenspecRoots({
      fs: fsMock, rootsPath: rootsFile, localRepoRoot: fixtures.localRepoRoot,
    });
    strictEqual(roots.degraded, false);
    strictEqual(findArchivePath("snapshot-archived-change", roots.archive, { fs: fsMock }), null,
      `snapshot 行的归档根不得进扫描面；实际 ${JSON.stringify(roots.archive)}`);
    strictEqual(findArchivePath("snapshot-sat-archived-change", roots.archive, { fs: fsMock }), null,
      "snapshot 根下一层卫星仓的归档同样不得进扫描面");
    ok(!roots.archive.some(p => p.startsWith(snapRoot)),
      `snapshot/vendor/mirror 根的任何 archive 目录都不应收；实际 ${JSON.stringify(roots.archive)}`);
    ok(!roots.active.some(p => p.startsWith(snapRoot)),
      `snapshot/vendor/mirror 根的 active 目录也不应收；实际 ${JSON.stringify(roots.active)}`);
  });

  it("findArchivePath 在归档根中查找 change", () => {
    const p = findArchivePath("local-archived-change", [fixtures.localArchive], { fs: fsMock });
    ok(p && p.includes("local-archived-change"));
    strictEqual(findArchivePath("nonexistent", [fixtures.localArchive], { fs: fsMock }), null);
  });

  it("卫星仓自己的 openspec 根进入扫描面（归档才认得出）", () => {
    const roots = resolveOpenspecRoots({ fs: fsMock, rootsPath: fixtures.rootsFile, localRepoRoot: fixtures.localRepoRoot });
    const want = realpathSync(fixtures.satelliteArchive);
    ok(
      roots.archive.includes(want),
      `卫星仓 ${want} 应在 archive 根里；实际 ${JSON.stringify(roots.archive)}`,
    );
    ok(findArchivePath("satellite-archived-change", roots.archive, { fs: fsMock }));
  });

  it("lane worktree 的归档不进扫描面（HEAD 停在 lane 分支 ⇒ 未合入，不算交付）", () => {
    const roots = resolveOpenspecRoots({ fs: fsMock, rootsPath: fixtures.rootsFile, localRepoRoot: fixtures.localRepoRoot });
    strictEqual(
      roots.archive.includes(realpathSync(fixtures.laneArchive)), false,
      "lane 的归档目录绝不能进 archive 根——那会把未合入分支的本地归档判成 done",
    );
    strictEqual(findArchivePath("lane-only-archived-change", roots.archive, { fs: fsMock }), null);
  });

  it("trunk 检出的 worktree 归档进扫描面（.git 是文件但 HEAD=main）", () => {
    const roots = resolveOpenspecRoots({ fs: fsMock, rootsPath: fixtures.rootsFile, localRepoRoot: fixtures.localRepoRoot });
    ok(
      roots.archive.includes(realpathSync(fixtures.trunkArchive)),
      `trunk 检出 ${realpathSync(fixtures.trunkArchive)} 应在 archive 根里；实际 ${JSON.stringify(roots.archive)}`,
    );
    ok(findArchivePath("trunk-archived-change", roots.archive, { fs: fsMock }));
  });

  it("本仓若是未合入 lane：只砍它的 archive，active 照看", () => {
    // lane 的 active change 目录（lane 要看得见自己的 change）
    mkdirSync(join(TEST_ROOT, "local/lane-wt/openspec/changes/lane-active-change"), { recursive: true });
    const roots = resolveOpenspecRoots({
      fs: fsMock, rootsPath: fixtures.rootsFile,
      localRepoRoot: join(TEST_ROOT, "local/lane-wt"),
    });
    ok(roots.active.includes(join(TEST_ROOT, "local/lane-wt/openspec/changes")), "lane active 应照看");
    strictEqual(findArchivePath("lane-only-archived-change", roots.archive, { fs: fsMock }), null, "lane archive 应被砍掉");
  });

  it("findActivePath 在 active 根中查找 change（排除 archive）", () => {
    const p = findActivePath("local-active-change", [fixtures.localChanges], { fs: fsMock });
    ok(p && p.includes("local-active-change"));
    strictEqual(findActivePath("archive", [fixtures.localChanges], { fs: fsMock }), null, "archive 目录不应算作 change");
    strictEqual(findActivePath("nonexistent", [fixtures.localChanges], { fs: fsMock }), null);
  });

  it("checkWorktreeExists 检查 worktree 路径存在性", () => {
    strictEqual(checkWorktreeExists(fixtures.worktreeSuperseded, { fs: fsMock }), true);
    strictEqual(checkWorktreeExists(fixtures.worktreeOrphaned, { fs: fsMock }), false);
  });

  it("classifyReadyTasks: 五类各一条夹具", () => {
    const roots = {
      active: [fixtures.localChanges, fixtures.externalChanges],
      archive: [fixtures.localArchive, fixtures.externalArchive],
    };
    const tasks = [
      // archived 的 repo 指向存在的 worktree，证明归档优先于 worktree 存在性
      { taskId: "t1", changeId: "local-archived-change", repo: fixtures.worktreeSuperseded, status: "ready" },
      { taskId: "t2", changeId: "local-active-change", repo: fixtures.worktreeOrphaned, status: "ready" },
      { taskId: "t3", changeId: "external-active-change", repo: fixtures.worktreeOrphaned, status: "ready" },
      { taskId: "t4", changeId: "nonexistent-change", repo: fixtures.worktreeSuperseded, status: "ready" },
      { taskId: "t5", changeId: "also-nonexistent", repo: fixtures.worktreeOrphaned, status: "ready" },
    ];
    const result = classifyReadyTasks(tasks, { roots, localRepoRoot: fixtures.localRepoRoot, now: 1000 });

    strictEqual(result.archived.length, 1, "archived 应为 1");
    strictEqual(result.archived[0].taskId, "t1");
    ok(result.archived[0].archivePath);
    strictEqual(result.active.length, 1, "active 应为 1");
    strictEqual(result.active[0].taskId, "t2");
    strictEqual(result.elsewhere.length, 1, "elsewhere 应为 1");
    strictEqual(result.elsewhere[0].taskId, "t3");
    ok(result.elsewhere[0].foundIn);
    strictEqual(result.superseded.length, 1, "superseded 应为 1");
    strictEqual(result.superseded[0].taskId, "t4");
    strictEqual(result.orphaned.length, 1, "orphaned 应为 1");
    strictEqual(result.orphaned[0].taskId, "t5");
  });

  it("classifyReadyTasks: 跨根优先 - 本仓 active 优于外根 archived", () => {
    mkdirSync(join(fixtures.localChanges, "cross-root-change"), { recursive: true });
    mkdirSync(join(fixtures.externalArchive, "2026-12-05-cross-root-change"), { recursive: true });

    const roots = {
      active: [fixtures.localChanges, fixtures.externalChanges],
      archive: [fixtures.localArchive, fixtures.externalArchive],
    };
    const tasks = [{ taskId: "t-cross", changeId: "cross-root-change", repo: fixtures.worktreeOrphaned, status: "ready" }];
    const result = classifyReadyTasks(tasks, { roots, localRepoRoot: fixtures.localRepoRoot, now: 1000 });

    strictEqual(result.active.length, 1, "本仓 active 命中应判 active");
    strictEqual(result.active[0].taskId, "t-cross");
    strictEqual(result.archived.length, 0, "不应被外根历史归档误判为 archived");
    strictEqual(result.elsewhere.length, 0);

    rmSync(join(fixtures.localChanges, "cross-root-change"), { recursive: true, force: true });
    rmSync(join(fixtures.externalArchive, "2026-12-05-cross-root-change"), { recursive: true, force: true });
  });

  it("classifyReadyTasks: 归档 change 的 notes 残骸目录不算 active（仍判 archived）", () => {
    // 2026-12-24 实测：归档只搬走被跟踪文件，worker 留下的 untracked notes/verify-*.md
    // 使 openspec/changes/<id>/ 目录仍存在 → 之前永远判 active，卡永不收口。
    mkdirSync(join(fixtures.localChanges, "residue-archived-change", "notes"), { recursive: true });
    writeFileSync(join(fixtures.localChanges, "residue-archived-change", "notes", "verify-1.md"), "# verify\n");
    mkdirSync(join(fixtures.localArchive, "2026-12-24-residue-archived-change"), { recursive: true });

    const roots = { active: [fixtures.localChanges], archive: [fixtures.localArchive] };
    const tasks = [{ taskId: "t-residue", changeId: "residue-archived-change", repo: fixtures.worktreeOrphaned, status: "ready" }];
    const result = classifyReadyTasks(tasks, { roots, localRepoRoot: fixtures.localRepoRoot, now: 1000 });

    strictEqual(result.active.length, 0, "只有 notes/ 的残骸目录不应判 active");
    strictEqual(result.archived.length, 1, "残骸目录 + 归档应判 archived");
    strictEqual(result.archived[0].taskId, "t-residue");
    ok(result.archived[0].archivePath);

    rmSync(join(fixtures.localChanges, "residue-archived-change"), { recursive: true, force: true });
    rmSync(join(fixtures.localArchive, "2026-12-24-residue-archived-change"), { recursive: true, force: true });
  });

  it("classifyReadyTasks: 带 proposal.md 的同名 active 目录仍优先于归档", () => {
    mkdirSync(join(fixtures.localChanges, "same-id-new-change"), { recursive: true });
    writeFileSync(join(fixtures.localChanges, "same-id-new-change", "proposal.md"), "# new change\n");
    mkdirSync(join(fixtures.localArchive, "2026-12-24-same-id-new-change"), { recursive: true });

    const roots = { active: [fixtures.localChanges], archive: [fixtures.localArchive] };
    const tasks = [{ taskId: "t-same-id", changeId: "same-id-new-change", repo: fixtures.worktreeOrphaned, status: "ready" }];
    const result = classifyReadyTasks(tasks, { roots, localRepoRoot: fixtures.localRepoRoot, now: 1000 });

    strictEqual(result.active.length, 1, "带本体文件的 active 目录应优先");
    strictEqual(result.active[0].taskId, "t-same-id");
    strictEqual(result.archived.length, 0);

    rmSync(join(fixtures.localChanges, "same-id-new-change"), { recursive: true, force: true });
    rmSync(join(fixtures.localArchive, "2026-12-24-same-id-new-change"), { recursive: true, force: true });
  });

  it("archive 目录名不可解析时进 superseded 并注明原因", () => {
    mkdirSync(join(fixtures.localArchive, "bad-dir-name"), { recursive: true });
    const roots = { active: [fixtures.localChanges], archive: [fixtures.localArchive] };
    const tasks = [{ taskId: "t-bad", changeId: "bad-dir-name", repo: fixtures.worktreeOrphaned, status: "ready" }];
    const result = classifyReadyTasks(tasks, { roots, localRepoRoot: fixtures.localRepoRoot, now: 1000 });
    strictEqual(result.archived.length, 0);
    strictEqual(result.superseded.length, 1, "不可解析归档目录名进 superseded");
    ok(result.superseded[0].reason.includes("unparseable"));
    rmSync(join(fixtures.localArchive, "bad-dir-name"), { recursive: true, force: true });
  });

  it("formatReport 生成正确的文本与 JSON 报告", () => {
    const classification = {
      archived: [{ taskId: "t1", changeId: "c1", archivePath: "/path/to/archive" }],
      active: [{ taskId: "t2", changeId: "c2" }],
      elsewhere: [{ taskId: "t3", changeId: "c3", foundIn: "/external/path" }],
      superseded: [{ taskId: "t4", changeId: "c4", repo: "/wt" }],
      orphaned: [{ taskId: "t5", changeId: "c5", repo: "/wt" }],
    };
    const text = formatReport(classification, { json: false });
    for (const line of ["archived:    1", "active:      1", "elsewhere:   1", "superseded:  1", "orphaned:    1", "t1", "/path/to/archive"]) {
      ok(text.includes(line), `报告应含 ${line}`);
    }
    const parsed = JSON.parse(formatReport(classification, { json: true }));
    strictEqual(parsed.counts.archived, 1);
    strictEqual(parsed.counts.active, 1);
    strictEqual(parsed.counts.elsewhere, 1);
    strictEqual(parsed.counts.superseded, 1);
    strictEqual(parsed.counts.orphaned, 1);
  });

  it("applyClassification 只对 archived 写 done + task.reconciled，幂等", async () => {
    const tasks = [
      { taskId: "a1", changeId: "c1", status: "ready", attempt: 2 },
      { taskId: "a2", changeId: "c2", status: "ready", attempt: 1 },
      { taskId: "a3", changeId: "c3", status: "ready", attempt: 1 },
      { taskId: "a4", changeId: "c4", status: "ready", attempt: 1 },
    ];
    const ledger = makeLedgerMock(tasks);
    const classification = {
      archived: [{ taskId: "a1", changeId: "c1", archivePath: "/arch/c1", checkedAt: 1000 }],
      active: [], elsewhere: [],
      superseded: [{ taskId: "a2", changeId: "c2", status: "ready" }],
      orphaned: [{ taskId: "a3", changeId: "c3", status: "ready" }],
    };

    const r1 = await applyClassification(classification, ledger, { now: 2000 });
    strictEqual(r1.changed, 1, "只写 archived 一条");
    strictEqual(ledger.byId.get("a1").status, "done", "archived 转 done");
    strictEqual(ledger.byId.get("a2").status, "ready", "superseded 不转态");
    strictEqual(ledger.byId.get("a3").status, "ready", "orphaned 不转态");
    strictEqual(ledger.byId.get("a4").status, "ready", "未分类不转态");
    strictEqual(ledger.events.length, 1, "写一条 task.reconciled 事件");
    // SQL 里 kind 写死为 'task.reconciled'，参数只有 [taskId, attempt, detailJson, now]
    const detail = JSON.parse(ledger.events[0][2]);
    strictEqual(detail.reason, "change_archived");
    strictEqual(detail.archivePath, "/arch/c1");
    ok(detail.checkedAt);

    // 幂等：二次 apply 零变更
    const r2 = await applyClassification(classification, ledger, { now: 3000 });
    strictEqual(r2.changed, 0, "二次 apply 零变更");
    strictEqual(ledger.events.length, 1, "事件数不变");
  });

  it("report-only: classifyReadyTasks 不修改任务状态", () => {
    const roots = { active: [fixtures.localChanges], archive: [fixtures.localArchive] };
    const tasks = [
      { taskId: "r1", changeId: "local-archived-change", repo: fixtures.worktreeOrphaned, status: "ready" },
      { taskId: "r2", changeId: "nonexistent", repo: fixtures.worktreeSuperseded, status: "ready" },
    ];
    const before = tasks.map(t => t.status);
    classifyReadyTasks(tasks, { roots, localRepoRoot: fixtures.localRepoRoot, now: 1000 });
    deepStrictEqual(tasks.map(t => t.status), before, "分类纯函数不改入参状态");
  });
});
