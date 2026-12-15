story: none
story_exempt_reason: "一次性事故修复：恢复既有故事所覆盖的判据——tide-reader-judge-right-tree 的「判官树可达」不变量。judgeTreeOf 对 lane-runCwd 记错的卡永久 unknown，ci 面永不结算。"
---

# Proposal: fix-judge-tree-lane-runwud — 判官树兜底：runCwd 错记 + 对象库不全两形态

> 12-16 凌晨第三形态：`resolveDeliverySha` 优先取 events 的 delivery_pushed，
> 而它记的可能是**从未合并的 lane 分支提交**（1.2 实测：a8227a844 在
> drive/role-memory 上，main 里另有已合并的 d216edd2）——anchor 选错那笔，
> baseContains 永远 false。修：delivery_pushed 的 sha 不可达 main/快照时，
> 回落到 `git log gitee/main --grep 'tide(<taskId>)'`（代码已有此 fallback，
> 被事件优先级挡住）。
>
> 12-16 凌晨扩面：除 runCwd 错记外，实证第二形态——reader 的 baseContains
> 用 merge-base 判「快照 base 含交付」，但 reader 从不 fetch；新快照的
> gitee base 对象本地缺失时 merge-base 报错→false→卡永久 `waiting —
> delivery is newer than every green snapshot base`（9d014048f 的加速逻辑
> 把它放大成全线等待）。同族：本地对象库不完整 → 判不出 → 不阻塞 → 死等。

## Why（2026-12-15 21:40 实测死锁）

`bl-tide-role-memory-scope--1.2`：交付在 lane 分支（delivery a8227a844，
lane HEAD 2142a0cc7 含它），但卡片 `card.source.tide.runCwd` 记的是
基础 checkout 目录（2026-12-15 22:54 实测）。

`judgeTreeOf` 三步全 miss：
1. gitee/main / HEAD 不含交付（分支未合并）✓ 正确 miss
2. `laneFor(task)` → runCwd = 基础 checkout → `sameDir(p, task.repo)` 判「不是 lane」→ null
3. → `judge_tree_unreachable` → reader 不判不阻塞

结果：runner 说「等 CI 判词、交 reader 接」（skip_ci_pending），reader 说「树不可达」——
77 张 ci-wait 卡里有同类形态的全部永久 ready。卡片 runCwd 记错（我实测
`json_extract(card,'$.source.tide.runCwd')` = 基础 checkout 而真实 lane 在
`<workspace>/paas-tide-drive-role-memory--wt` 且含交付）是上游问题，本 change 只做判官侧兜底。

## What Changes

1. `lanePathOf` 后补第三源：runCwd 为空/指向 repo 时，按卡片的 branch
   反查 `git worktree list --porcelain` 里同分支的 worktree，真实存在则用它做
   lane。找不到保持 unknown（不伪造树）。
2. reader 每轮开始前对 gitee/main 做 `git fetch --quiet gitee main`（单次、
   超时 30s、失败降级为「用现有对象」并记告警行）——baseContains 的前提是
   本地有那些对象。
3. `resolveDeliverySha`：delivery_pushed 的 sha 不在 gitee/main 且不在任何
   worktree lane 时，继续沿现有 fallback 链找 main 上 `tide(<taskId>)` 的
   交付提交（未合并的 lane 提交不是 CI 覆盖的锚点）。

## 判据（负例自证）

1. 单测：task 的 runCwd=repo 基础 checkout + branch 有对应 worktree → 判出 lane
   且 delivery 可达 → verdict 正常结算。负例：无对应 worktree → 仍 unknown（不猜）。
2. 真数据：`bl-tide-role-memory-scope--1.2` 在修复后 regate 不再报
   `judge_tree_unreachable`（判 pass 或真实红，二选一都可，只要不是 unknown）。
3. 既有 ci-wait 卡的 unknown/waiting 计数下降；不引入假 pass（unknown→pass 必须
   经真 regate 判词）。判据补一条：删掉某个快照 base 对象（模拟未 fetch）→
   fetch 兜底后该卡从 waiting 转正常结算。
