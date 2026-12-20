// lane slug 不许截断撞名（两 lane 同树互污）
// Run: node --test scripts/test-tide-lane-slug.mjs
//
// 病历（2026-12-14）：slug 截断到 14 字符后，fix-ci-ci-20261213 与
// fix-ci-ci-20261214 都是 `fix-ci-ci-2026` —— 同一 worktree、同一分支，
// 两条 lane 互写对方未提交文件（logs 串台、交付扫描混入对方的
// ci.yml 改动）。日期后缀族的差异全在尾部，尾部必须活下来。
import test from "node:test";
import assert from "node:assert/strict";
import { laneSlug, laneWorktreeFor } from "./tide-drive.mjs";

test("正例：日期后缀族得到不同 slug 与不同 worktree", () => {
  const a = laneSlug("fix-ci-ci-20261213");
  const b = laneSlug("fix-ci-ci-20261214");
  assert.notEqual(a, b);
  const home = "/h";
  const ids = ["fix-ci-ci-20261213", "fix-ci-ci-20261214"];
  const wa = laneWorktreeFor({ changeId: ids[0], changeIds: ids, exists: () => false, home });
  const wb = laneWorktreeFor({ changeId: ids[1], changeIds: ids, exists: () => false, home });
  assert.notEqual(wa.wt, wb.wt);
});

test("负例：撞名的 legacy 目录不复用（有歧义时各自新目录）", () => {
  const home = "/h";
  const ids = ["fix-ci-ci-20261213", "fix-ci-ci-20261214"];
  const legacy = "/h/finddata/paas-tide-drive-fix-ci-ci-2026-wt";
  const wa = laneWorktreeFor({ changeId: ids[0], changeIds: ids, exists: (p) => p === legacy, home });
  assert.equal(wa.wt.endsWith("paas-tide-drive-fix-ci-ci-20261213-wt"), true, "歧义时不得共用 legacy 树");
});

test("正例：无歧义的 legacy 目录仍复用（保住在途 WIP）", () => {
  const home = "/h";
  const ids = ["tide-legacy-card-supersede"];
  const legacy = "/h/finddata/paas-tide-drive-legacy-card-su-wt";
  const res = laneWorktreeFor({ changeId: ids[0], changeIds: ids, exists: (p) => p === legacy, home });
  assert.equal(res.wt, legacy);
  assert.equal(res.legacy, true);
});

test("正例：新目录已存在时优先新目录（legacy 只做迁移桥）", () => {
  const home = "/h";
  const ids = ["tide-legacy-card-supersede"];
  const legacy = "/h/finddata/paas-tide-drive-legacy-card-su-wt";
  const full = "/h/finddata/paas-tide-drive-legacy-card-supersede-wt";
  const res = laneWorktreeFor({ changeId: ids[0], changeIds: ids, exists: (p) => p === legacy || p === full, home });
  assert.equal(res.wt, full);
  assert.equal(res.legacy, false);
});

// ── dispatch aging：久未派发的 change 追上高 pending 的 change ─────────────
import { rankDispatchable } from "./tide-drive.mjs";

test("aging：45h 未派的低 pending change 排在 1h 前派过的高 pending change 之前", () => {
  const now = 1_800_000_000_000;
  const items = [
    { changeId: "busy-recent", mode: "pool", priority: 0 },
    { changeId: "starved-old", mode: "pool", priority: 0 },
  ];
  const ranked = rankDispatchable(items, {
    pendingOf: new Map([["busy-recent", 9], ["starved-old", 2]]),
    lastLaunchedOf: new Map([["busy-recent", now - 3_600_000], ["starved-old", now - 45 * 3_600_000]]),
    now,
  });
  assert.equal(ranked[0].changeId, "starved-old");
});

test("aging 负例：显式 priority 仍压过 aging（aging 只破平局与适度加急）", () => {
  const now = 1_800_000_000_000;
  const items = [
    { changeId: "urgent", mode: "pool", priority: 15 },
    { changeId: "starved", mode: "pool", priority: 0 },
  ];
  const ranked = rankDispatchable(items, {
    pendingOf: new Map(),
    lastLaunchedOf: new Map([["starved", 0]]), // never launched → max aging 10
    now,
  });
  assert.equal(ranked[0].changeId, "urgent", "priority 15 > aging 上限 10");
});
