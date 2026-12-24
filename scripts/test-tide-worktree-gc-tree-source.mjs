// ── tide-worktree-gc 活跃/归档 change 判定源（2026-12-23 16:48 事故回归）─────────
// 事故：tide-launch.sh 的 worktreegc 维护段在部署树（落后 main）里跑 GC，部署树
// openspec/changes 的 readdir 缺活跃 change（facet-observability-metrics 等）→ 它的
// lane 树被判「change gone」删掉 → 正在跑的 steward 回合 spawn facet chat 时 cwd
// 不存在 → ENOENT，merge 卡 failed。
// 判据：活跃/归档名集 = gitee/main 的树（git ls-tree）∪ 工作目录 readdir——任一源
// 说「还活着」就保护。夹具全走注入的 sh/readdir，不碰真实台账与真实 worktree。
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { changeSetsFromRef, reclaimDecision } from "./tide-worktree-gc.mjs";

const REPO = "/repo";
const ACTIVE_CHANGE = "facet-observability-metrics";
const BRANCH = "drive/facet-observability-metrics";

/** 假 sh：只应答 `git -C <repo> ls-tree -d --name-only <ref>:<path>`。 */
function fakeSh(trees) {
  return (...call) => {
    const args = call[1];
    const spec = String(args[args.length - 1] ?? "");
    const key = spec.slice(spec.indexOf(":") + 1);
    return Object.hasOwn(trees, key) ? trees[key] : null;
  };
}

test("A1 gitee/main 树里的活跃 change 必被收录（部署树 readdir 缺它也能保护）", () => {
  const sets = changeSetsFromRef("gitee/main", {
    repo: REPO,
    sh: fakeSh({ "openspec/changes": "archive\nfacet-observability-metrics\ntide-landing-truthful", "openspec/changes/archive": "" }),
    readdir: () => ["archive", "tide-landing-truthful"], // 部署树形状：漏了 facet-observability-metrics
    exists: () => true,
  });
  assert.ok(sets.activeChanges.has(ACTIVE_CHANGE), "树里的活跃 change 没被收录");
  const d = reclaimDecision({ branch: BRANCH, activeChanges: sets.activeChanges, archivedChanges: sets.archivedChanges });
  assert.equal(d.ok, false, `活车道被判可回收：${JSON.stringify(d)}`);
  assert.match(d.why, /change still active \(facet-observability-metrics\)/);
});

test("A2 对照：只有部署树 readdir 的旧判定会把活树判成可回收（夹具能分辨修复前后）", () => {
  const legacyActive = new Set(["tide-landing-truthful"]); // 旧写法 = 只 readdir 部署树
  const d = reclaimDecision({ branch: BRANCH, activeChanges: legacyActive, archivedChanges: new Set() });
  assert.equal(d.ok, true, "旧判据本应把活树判成可回收（对照失灵）");
  assert.equal(d.why, "change gone + clean-or-collected");
});

test("A3 两源并集：工作目录独有（未推 main）的活跃 change 也保护", () => {
  const sets = changeSetsFromRef("gitee/main", {
    repo: REPO,
    sh: fakeSh({ "openspec/changes": "archive", "openspec/changes/archive": "" }),
    readdir: () => ["archive", "facet-work-runtime"],
    exists: () => true,
  });
  assert.ok(sets.activeChanges.has("facet-work-runtime"));
  assert.ok(!sets.activeChanges.has("archive"));
});

test("A4 归档目录名剥日期前缀；无日期原名保持", () => {
  const sets = changeSetsFromRef("gitee/main", {
    repo: REPO,
    sh: fakeSh({ "openspec/changes": "archive", "openspec/changes/archive": "2026-12-01-tide-foo\nbar-change" }),
    readdir: () => [],
    exists: () => false,
  });
  assert.ok(sets.archivedChanges.has("tide-foo"));
  assert.ok(sets.archivedChanges.has("bar-change"));
});

test("A5 树不可读（sh 返回 null）时回落 readdir，不抛", () => {
  const changesDir = [REPO, "openspec", "changes"].join("/");
  const sets = changeSetsFromRef("gitee/main", {
    repo: REPO,
    sh: () => null,
    readdir: () => ["archive", "tide-landing-truthful"],
    exists: (p) => p === changesDir,
  });
  assert.deepEqual([...sets.activeChanges], ["tide-landing-truthful"]);
  assert.deepEqual([...sets.archivedChanges], []);
});

test("A6 reset 残留的 notes 目录（无 .openspec.yaml）不算活跃，不阻塞已归档树回收", () => {
  const changesDir = [REPO, "openspec", "changes"].join("/");
  const sets = changeSetsFromRef("gitee/main", {
    repo: REPO,
    sh: fakeSh({
      "openspec/changes": "archive\nfacet-web",
      "openspec/changes/archive": "2026-12-24-facet-residue",
    }),
    readdir: () => ["archive", "facet-web", "facet-residue"],
    exists: (p) => p === changesDir || p === path.join(changesDir, "facet-web", ".openspec.yaml"),
  });
  assert.ok(sets.activeChanges.has("facet-web"));
  assert.ok(!sets.activeChanges.has("facet-residue"), "残留目录被误判为活跃 change");
  assert.ok(sets.archivedChanges.has("facet-residue"));
  const d = reclaimDecision({ branch: "drive/facet-residue", activeChanges: sets.activeChanges, archivedChanges: sets.archivedChanges });
  assert.equal(d.ok, true, `已归档树被残留目录保护：${JSON.stringify(d)}`);
});