// ── tide-worktree-gc change 匹配（`tide-` 前缀归一）验收面 ─────────────────────
// 本文件是 change `tide-worktree-gc-change-match` 的验收面：
//   `node --test scripts/test-tide-worktree-gc-change-match.mjs`
//
// 判据锚点：openspec/changes/tide-worktree-gc-change-match/specs/tide-worktree-gc-change-match/spec.md
//   A1 active 命中 / A2 live 命中 / A3 非 tide- change 回归不变。
// 夹具全走纯函数，不碰真实台账与真实 worktree。
//
// 现场（proposal Why，2026-12-19 16:03 巡检 #10 实测）：lane 分支 slug 会剥掉 `tide-` 前缀
//   （scripts/tide-rescue-lane-files.mjs:39），旧比对只做 `c === b || c.startsWith(b)`；
//   `"tide-pull-plan-priority-fidelity".startsWith("pull-plan-priority-fidelity")` 为 false，
//   于是活车道的树被判「change gone」→ 归档 wip 后 `worktree remove --force` 腰斩车道。
import test from "node:test";
import assert from "node:assert/strict";

import {
  reclaimDecision,
  normChangeSlug,
  slugMatches,
  parseWorktrees,
  diskUsedPercent,
  parseLiveChangesFromPs,
} from "./tide-worktree-gc.mjs";

const SLUG = "pull-plan-priority-fidelity";
const CHANGE = "tide-pull-plan-priority-fidelity";
const BRANCH = "drive/pull-plan-priority-fidelity";
// 修复前的那次 GC 看到的真实脏文件（proposal 现场记录）。
const DIRTY = ["scripts/test-pull-plan-priority-fidelity.mjs"];

/** 修复前的判据（逐字复刻旧代码），只用来证明夹具能分清修复前后的行为差异。 */
function legacyReclaim({ branch, archivedChanges = new Set(), activeChanges = new Set(), liveChanges = new Set(), dirtyPaths = [], inMain = () => false }) {
  const b = String(branch ?? "").replace(/^drive\//, "");
  if (!b) return { ok: false, why: "no drive branch" };
  const active = [...activeChanges].find((c) => c === b || c.startsWith(b));
  if (active) return { ok: false, why: `change still active (${active})` };
  if ([...liveChanges].some((c) => c === b || c.startsWith(b) || b.startsWith(c))) return { ok: false, why: "lane alive" };
  const gone = ![...archivedChanges].some((c) => c === b || c.startsWith(b));
  const notInMain = dirtyPaths.filter(Boolean).filter((p) => !inMain(p));
  if (notInMain.length) return { ok: true, why: `${notInMain.length} uncollected file(s) — archive to wip branch first`, archive: notInMain };
  return { ok: true, why: gone ? "change gone + clean-or-collected" : "archived + clean-or-collected" };
}

function a1Input() {
  return {
    branch: BRANCH,
    activeChanges: new Set([CHANGE]),
    liveChanges: new Set(),
    archivedChanges: new Set(),
    dirtyPaths: DIRTY.slice(),
    inMain: () => false,
  };
}

function a2Input() {
  return { ...a1Input(), activeChanges: new Set(), liveChanges: new Set([CHANGE]) };
}

// ── A1：active 命中（change id 的 tide- 前缀不丢）─────────────────────────────
test("A1 active 命中：分支已剥 tide- 前缀的活 change MUST 不回收", () => {
  const d = reclaimDecision(a1Input());
  assert.equal(d.ok, false, `活车道被判可回收：${JSON.stringify(d)}`);
  assert.equal(d.archive, undefined, "不得返回 archive/回收候选");
  assert.match(d.why, /change still active \(tide-pull-plan-priority-fidelity\)/);
});

// ── A2：live 命中 ────────────────────────────────────────────────────────────
test("A2 live 命中：pgrep 到的活 lane MUST 不回收", () => {
  const d = reclaimDecision(a2Input());
  assert.equal(d.ok, false, `活 lane 被判可回收：${JSON.stringify(d)}`);
  assert.equal(d.why, "lane alive");
});

// ── A3：非 tide- 前缀 change 的三种既有行为不变 ──────────────────────────────
const V = "crawl-capability-portable";

test("A3-a 非 tide- change 仍在 active → 不回收（与修复前一致）", () => {
  const d = reclaimDecision({ branch: `drive/${V}`, activeChanges: new Set([V]) });
  assert.equal(d.ok, false);
  assert.match(d.why, /change still active \(crawl-capability-portable\)/);
});

test("A3-b 非 tide- change 已归档且脏文件全在 main → 可回收，无 archive 项", () => {
  const d = reclaimDecision({
    branch: `drive/${V}`,
    archivedChanges: new Set([V]),
    dirtyPaths: ["scripts/collected.mjs"],
    inMain: () => true,
  });
  assert.equal(d.ok, true);
  assert.equal(d.archive, undefined);
  assert.match(d.why, /archived \+ clean-or-collected/);
});

test("A3-c 非 tide- change 已归档但脏文件未在 main → 可回收且带 archive 列表", () => {
  const d = reclaimDecision({
    branch: `drive/${V}`,
    archivedChanges: new Set([V]),
    dirtyPaths: ["docs/new.md", "scripts/collected.mjs"],
    inMain: (p) => p === "scripts/collected.mjs",
  });
  assert.equal(d.ok, true);
  assert.deepEqual(d.archive, ["docs/new.md"]);
  assert.match(d.why, /uncollected file\(s\)/);
});

// ── 归档后的 tide- change 同样要认得出（归一在两个方向都生效）─────────────────
test("tide- change 已归档（archive 目录带日期前缀，id 仍带 tide-）→ 认作 archived 而非 gone", () => {
  const d = reclaimDecision({
    branch: BRANCH,
    archivedChanges: new Set([CHANGE]),
    dirtyPaths: ["scripts/collected.mjs"],
    inMain: () => true,
  });
  assert.equal(d.ok, true);
  assert.match(d.why, /archived \+ clean-or-collected/);
});

test("tide- change 一个目录都不在（真 gone）→ 仍按 gone 语义回收", () => {
  const d = reclaimDecision({ branch: "drive/tide-ghost-change", activeChanges: new Set(), archivedChanges: new Set() });
  assert.equal(d.ok, true);
  assert.match(d.why, /change gone/);
});

// ── 归一函数本身 ────────────────────────────────────────────────────────────
test("normChangeSlug：只剥一个 tide- 前缀，空值安全", () => {
  assert.equal(normChangeSlug(CHANGE), SLUG);
  assert.equal(normChangeSlug(SLUG), SLUG);
  assert.equal(normChangeSlug("  tide-x  "), "x");
  assert.equal(normChangeSlug(null), "");
  assert.equal(normChangeSlug(undefined), "");
});

test("slugMatches：相等 / 分支截短前缀 / reverse 才收 change 短于分支", () => {
  assert.equal(slugMatches(SLUG, SLUG), true);
  assert.equal(slugMatches(SLUG, "pull-plan-priority-fid"), true, "分支名截短仍命中");
  assert.equal(slugMatches("add-tide-harness", "add-tide-harne"), true);
  assert.equal(slugMatches("crawl-capability-portable", "crawl"), true, "change 以分支开头即命中（旧语义）");
  assert.equal(slugMatches("crawl", "crawl-capability-portable"), false, "非 reverse 不收反向");
  assert.equal(slugMatches("crawl", "crawl-capability-portable", { reverse: true }), true);
  assert.equal(slugMatches("other-change", SLUG), false);
});

// ── 突变自证：同一输入在修复前的判据上必红 ──────────────────────────────────
test("突变自证：同一 A1 输入在旧比对下被判可回收（archive 后删树）——夹具能分辨", () => {
  const legacy = legacyReclaim(a1Input());
  assert.equal(legacy.ok, true, "旧判据在 A1 上确实漏判（这正是 16:03 腰斩的路径）");
  assert.deepEqual(legacy.archive, DIRTY, "旧判据把活车道的脏文件当未收编产物归档");
  assert.match(legacy.why, /uncollected file\(s\)/);
  // 修复后同一输入必须翻转 —— 修复是承重的，不是空转。
  assert.equal(reclaimDecision(a1Input()).ok, false);
});

test("突变自证：A2 的同一输入在旧 live 比对下也漏判", () => {
  const legacy = legacyReclaim(a2Input());
  assert.equal(legacy.ok, true, "旧 live 判据同样漏掉 tide- 前缀");
  assert.equal(legacy.why.includes("lane alive"), false);
  assert.equal(reclaimDecision(a2Input()).ok, false);
});

test("突变自证：非 tide- 输入上新旧判据结论一致（A3 不因修复而漂移）", () => {
  const inputs = [
    { branch: `drive/${V}`, activeChanges: new Set([V]) },
    { branch: `drive/${V}`, archivedChanges: new Set([V]), dirtyPaths: ["scripts/collected.mjs"], inMain: () => true },
    { branch: `drive/${V}`, archivedChanges: new Set([V]), dirtyPaths: ["docs/new.md"], inMain: () => false },
  ];
  for (const i of inputs) {
    assert.deepEqual(reclaimDecision(i), legacyReclaim(i), `A3 漂移：${JSON.stringify(i.branch)}`);
  }
});

// ── 兼容件：既有纯函数语义不变 ───────────────────────────────────────────────
test("parseWorktrees 保持原语义", () => {
  const out = parseWorktrees([
    "worktree /a",
    "HEAD abc",
    "branch refs/heads/drive/x",
    "",
    "worktree /b",
    "HEAD def",
    "detached",
    "",
  ].join("\n"));
  assert.deepEqual(out, [{ wt: "/a", branch: "drive/x" }]);
});

test("diskUsedPercent 解析 df -P 输出；读不出返回 null", () => {
  assert.equal(diskUsedPercent({ dfOut: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1 478724992 382837360 37621832 92% /System/Volumes/Data" }), 92);
  assert.equal(diskUsedPercent({ dfOut: "garbage" }), null);
});

test("parseLiveChangesFromPs：只认真命令行含 tide-run-backlog.mjs 的 --changes（macOS pgrep -af 只回 PID 的回归）", () => {
  const live = parseLiveChangesFromPs([
    "node /x/scripts/tide-run-backlog.mjs --changes facet-work-runtime --plan-mode pool --fleet f1",
    "node /x/scripts/tide-run-backlog.mjs --changes a,b --plan-mode rework",
    "node /x/scripts/other.mjs --changes should-not-count",
    "18055",
  ].join("\n"));
  assert.deepEqual([...live].sort(), ["a", "b", "facet-work-runtime"]);
  // 旧输入（只有 PID、没有命令行）必须解析为空 —— 证明这次修复是承重的
  assert.equal(parseLiveChangesFromPs("77075\n57995").size, 0);
});
