---
stories: [us-tide-aging-no-starvation, us-tide-supersede-retires-ghosts, us-tide-judge-file-reachable, us-tide-worktree-per-change, us-tide-reader-judges-what-matters]
---

## Stories

- us-tide-aging-no-starvation — 久未派发的 change 不会被永远挤在容量之外
- us-tide-supersede-retires-ghosts — 被分卡取代的旧形态卡自动退役，且不得误伤活卡
- us-tide-judge-file-reachable — 判官卡引用的仓内文件必须有实施卡能造出来
- us-tide-worktree-per-change — 每条 lane 一棵独立树，slug 不截断、merge 中的树先收尾再交付
- us-tide-reader-judges-what-matters — CI 判官按交付面与触发面判——等待不是红，无关面不挡卡

# Proposal: tide-blueprint-evidence

## Why（用户 2026-12-14 定调「实现 tide 的蓝图」）

tide 蓝图的 18 条故事当前 0 条 verified——11 条 ready 的没有承载 change 的
acceptance 声明（`openspec/changes/<id>/acceptance.yaml`），所以聚合器
（lib/story-verdict.js）永远看不到场景证据。12-14 通夜恰好落了一批带回归测试
的机制修复，它们正是这 7 条新故事的判据对象：把「已写好的判据」与「已存在的
测试」用 acceptance.yaml 接线，真判官岗跑一遍即可结转 verified——蓝图从死资产
变成台账事实。

## What Changes

1. 新增本 change 的 `acceptance.yaml`：把 5 条新故事的场景（A1/A2）绑到
   12-14 落地的回归测试与可机检命令上。
2. 其余 2 条新故事（浏览器证据 / 舰队可读）的判据依赖 live 服务（steel+board），
   由 env-round 通道承接，不在本 change 内声明。
3. 验证岗在本 change 上跑一轮 `--role verifier`，gate acceptance 产出
   `<storyId>.<scenarioId>` 证据条目，聚合器据此把故事结转。

## Out of scope

- 不改聚合器/声明器的契约（三者已在位，缺的只是声明数据）。
- 不给旧故事补声明——它们各自有承载 change（见 `tide blueprint` 读数的
  changes(…) 列），等各自收编。
