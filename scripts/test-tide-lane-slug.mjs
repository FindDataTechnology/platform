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
