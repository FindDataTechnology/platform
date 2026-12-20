---
stories: [us-tide-ci-verdict-per-delivery, us-tide-verify-evidence-not-verdict]
---

## Stories

- us-tide-ci-verdict-per-delivery
- us-tide-verify-evidence-not-verdict

# Proposal: tide-delivery-pushes-lane-branch

## Why（finddata-39 结构性发现 21:00，2026-12-14 本机复核）

**lane 的交付 commit 不上任何远端**：separation 1.1 交付 1680e099d、story-depth
1.1 交付 b0ab4e262 在 gitee/origin 都查无（`git ls-remote` 空）；只有 11 条
`drive/*` 分支被推过，推送只发生在 steward merge 脚本之后。由此咬出三个环：

1. gate 的 ci 探针永远 `unknown`——没有 commit 给 CI 判；
2. reader 的 merged 模式拿「最后触碰 change 目录的提交」（=计划提交）在主树判
   acceptance → 每轮快照绿就打一次**假 block**；
3. admit 要 gate pass 才放行 merge，merge 才推分支——环闭死。

今晚实测链：separation 1.1 在 19:46 block / 19:47 unknown 之间摇摆；
blueprint-story-depth 全卡 done + admit 可合，但交付 commit 从未进 main
（`tide blueprint depth` 在 main 上不存在，本地 cherry-pick 才恢复）。

`tide-reader-judge-right-tree`（已提权 40）只解决「判哪棵树」，不解决
「CI 从未覆盖 lane commit」——worktree 模式的 ci 探针仍 unknown。**交付即推**
是另一半。

## What Changes

- runner 的交付路径（tide-run-backlog.mjs 的 collector/commitDelivery 之后）：
  把 lane 分支推到 origin（`git push origin <lane-branch>`，绝不 force），
  推成功写 `task.delivery_pushed` 事件（branch + sha + remote）。
- gate 的 ci 探针已能按 commit 查 CI（现成）；本 change 不加新探针，只保证
  commit 可达。reader 的 merged 模式对「交付已在远端」的卡改取交付 commit
  （judge-right-tree 的三向选择已覆盖，落地后自动生效）。
- 推失败（无远端/网络）不阻断交付：记 `task.delivery_push_failed` 事件，
  ci 面保持 unknown（诚实态），不伪造 pass。

## 判据

1. 单测：交付后 `git ls-remote origin <branch>` 能查到该 sha（fixture 远端）；
   推失败路径写 delivery_push_failed 且卡状态不变。
2. 真跑：任一新交付的 lane 分支在 origin 可见，且其 gate ci 从 unknown
   转 pass/fail（CI 覆盖到该 commit）。

## 不做

- 不推 main、不推 gitee（写入口纪律不变：只有 steward 合并后进 main）。
- 不改 reader 判树逻辑（judge-right-tree 的 scope）。
