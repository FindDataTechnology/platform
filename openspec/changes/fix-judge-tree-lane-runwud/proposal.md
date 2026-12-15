story: none
story_exempt_reason: "一次性事故修复：恢复既有故事所覆盖的判据——tide-reader-judge-right-tree 的「判官树可达」不变量。judgeTreeOf 对 lane-runCwd 记错的卡永久 unknown，ci 面永不结算。"
---

# Proposal: fix-judge-tree-lane-runwud — 判官树兜底：runCwd 指向 base checkout 时按 branch 反查 lane

## Why（2026-12-15 21:40 实测死锁）

`bl-tide-role-memory-scope--1.2`：交付在 lane 分支（delivery a8227a844，
lane HEAD 2142a0cc7 含它），但卡片 `card.source.tide.runCwd` 记的是
`/Users/chengsishi/finddata/paas-tide`（基础 checkout，2026-12-15 22:54 实测）。

`judgeTreeOf` 三步全 miss：
1. gitee/main / HEAD 不含交付（分支未合并）✓ 正确 miss
2. `laneFor(task)` → runCwd = 基础 checkout → `sameDir(p, task.repo)` 判「不是 lane」→ null
3. → `judge_tree_unreachable` → reader 不判不阻塞

结果：runner 说「等 CI 判词、交 reader 接」（skip_ci_pending），reader 说「树不可达」——
77 张 ci-wait 卡里有同类形态的全部永久 ready。卡片 runCwd 记错（我实测
`json_extract(card,'$.source.tide.runCwd')` = 基础 checkout 而真实 lane 在
`paas-tide-drive-role-memory--wt` 且含交付）是上游问题，本 change 只做判官侧兜底。

## What Changes

`lanePathOf` 后补第三源：runCwd 为空/指向 repo 时，按卡片的 branch
（`drive/role-memory`）反查 `git worktree list --porcelain` 里同分支的 worktree，
真实存在则用它做 lane。找不到保持 unknown（不伪造树）。

## 判据（负例自证）

1. 单测：task 的 runCwd=repo 基础 checkout + branch 有对应 worktree → 判出 lane
   且 delivery 可达 → verdict 正常结算。负例：无对应 worktree → 仍 unknown（不猜）。
2. 真数据：`bl-tide-role-memory-scope--1.2` 在修复后 regate 不再报
   `judge_tree_unreachable`（判 pass 或真实红，二选一都可，只要不是 unknown）。
3. 既有 77 张 ci-wait 卡的 unknown 计数下降；不引入假 pass（unknown→pass 必须
   经真 regate 判词）。
