---
stories: [us-tide-worktree-gc-change-match]
---

## Stories

- us-tide-worktree-gc-change-match

# Proposal: tide-worktree-gc-change-match — worktree GC 的 change 匹配对 tide- 前缀归一，不再误收活车道

## Why（2026-12-19 16:37 巡检 #10 实测）

- **现场**：15:54:04 `bl-tide-pull-plan-priority-fidelity--1.1` 第二次被槽位领走（claimId 9060，
  `workbenchRef=/Users/chengsishi/finddata/paas-tide-drive-pull-plan-priority-fidelity-wt`，
  `branch=drive/pull-plan-priority-fidelity`，`base=4fe821e73`）；16:03:36 settle 时
  `task.convergence` = `deliverable_unobservable / reason: cwd_missing`，
  `/tmp/pull-slots.log:25894` 两行 `fatal: cannot change to
  '/Users/chengsishi/finddata/paas-tide-drive-pull-plan-priority-fidelity-wt': No such file or directory`
  —— worktree 在车道运行中被删；同轮该 lane 写的 `scripts/test-pull-plan-priority-fidelity.mjs`
  出现在**主树 index**（`git status` = `A  scripts/test-pull-plan-priority-fidelity.mjs`，mtime 16:02）。
- **同时刻 GC 在跑**：`df -P ~`（/System/Volumes/Data）= **90%** ≥ 阈值 85%；
  `/tmp/tide-worktree-gc.log` mtime 15:58，末行「本机磁盘 89%（阈值 85%）… 安全回收候选 7 个 / 已回收 7 个」。
  （charter 里的 `df -h /` 只看到 35%，真实数据卷以 `df -P ~` 为准。）
- **根因（可复现）**：lane 分支 slug 会剥掉 `tide-` 前缀（`scripts/tide-rescue-lane-files.mjs:39`
  `String(changeId).replace(/^tide-/, "")`；lane 分支 = `drive/pull-plan-priority-fidelity` ↔ change
  `tide-pull-plan-priority-fidelity`）。而 `scripts/tide-worktree-gc.mjs` 的 `reclaimDecision()` 只用
  `c === b || c.startsWith(b)`（active）与 `c === b || c.startsWith(b) || b.startsWith(c)`（live）比对
  ——`"tide-pull-plan-priority-fidelity".startsWith("pull-plan-priority-fidelity")` 为 false。
  active 判无、live 判无、archived 判无 → `gone=true` → dirty 未收编 → 返回
  `{ok:true, why:"uncollected file(s) — archive to wip branch first", archive:[...]}` → 归档到 wip 分支后
  `git worktree remove --force` 把**活车道**的树删掉。
- **纯函数实测（只读）**：
  `node -e 'import("./scripts/tide-worktree-gc.mjs").then(m=>console.log(JSON.stringify(m.reclaimDecision({branch:"drive/pull-plan-priority-fidelity",activeChanges:new Set(["tide-pull-plan-priority-fidelity"]),liveChanges:new Set(["tide-pull-plan-priority-fidelity"]),archivedChanges:new Set(),dirtyPaths:["scripts/test-pull-plan-priority-fidelity.mjs"],inMain:()=>false}))))'`
  → `{"ok":true,"why":"1 uncollected file(s) — archive to wip branch first",...}`；
  对照组 `drive/crawl-capability-portable`（无 `tide-` 前缀）→ `{"ok":false,"why":"change still active (crawl-capability-portable)"}`。
- **影响面**：所有 `tide-*` 开头的 change —— 巡检立项的 `tide-budget-backfill-task-id` /
  `tide-story-gate-reads-main` / `tide-lane-seed-change-dir` / `tide-ghost-change-dispatch-guard` /
  `tide-interrupted-task-resume` / `tide-pull-plan-priority-fidelity` 全是 `tide-` 前缀；只要磁盘
  ≥85%（当前 90%）且 GC 触发，它们的活车道 worktree 都可能被腰斩（cwd_missing、产物丢失）。
- **已查**：`openspec/changes`（含 archive）无 worktree-gc / reclaimDecision 相关条目；无现存 change 覆盖。

## What Changes

1. **`scripts/tide-worktree-gc.mjs` `reclaimDecision()`**：change 匹配归一化——新增 slug 归一
   （`norm(s) = String(s).replace(/^tide-/, "")`），active / live / archived 三处比对都改成
   「相等或前缀相容（按 norm 后）」。`tide-` 前缀的 change 只要还在 activeChanges 或 liveChanges，
   一律 `ok:false`（`change still active (...)` / `lane alive`），不再进入回收候选。
2. **新增 `scripts/test-tide-worktree-gc-change-match.mjs`**：纯函数夹具（不碰真实台账/真实仓）：
   - A1 active：`reclaimDecision({branch:"drive/pull-plan-priority-fidelity", activeChanges:new Set(["tide-pull-plan-priority-fidelity"]), liveChanges:new Set(), archivedChanges:new Set(), dirtyPaths:["scripts/x.mjs"], inMain:()=>false})` → `ok === false`；
   - A2 live：active 为空、`liveChanges:new Set(["tide-pull-plan-priority-fidelity"])` → `ok === false`；
   - A3 回归：非 `tide-` 前缀 change 的三种既有行为不变（active → false；archived+clean → true；dirty 未收编 → 带 archive 的 ok:true）；
   - 突变自证：把 norm 恢复成旧比对 → A1/A2 红。

## Out of scope

- 不改 GC 阈值（85%）、不改 `main()` 的「≥ 阈值才动手」门槛、不改归档 wip 分支的做法。
- 不改 lane 分支命名（`drive/<去 tide- 前缀的 slug>` 保持现状）。
- 不处理主树 index 里已落的 `scripts/test-pull-plan-priority-fidelity.mjs`（那是 ppf 车道产物，随其 change 处置）。

## 验收口径（可红可绿）

- `node --test scripts/test-tide-worktree-gc-change-match.mjs` A1/A2/A3 全绿；在未修复的
  `reclaimDecision` 上 A1/A2 必红（突变自证见上）。