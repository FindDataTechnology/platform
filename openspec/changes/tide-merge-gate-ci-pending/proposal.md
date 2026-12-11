---
story: none
story_exempt_reason: "合并门 ci 判据的 pending 态（F11）——机制面"
---
# Proposal: tide-merge-gate-ci-pending

## Why（2026-12-12 03:38 dls 三岗链实证）

admit 要求 implement 卡 gate pass（含 ci=pass），但 lane 分支不在 gitee/main 快照链上，
永远没有 CI 覆盖 → gate 的 ci 恒 unknown → admit 恒拒。今晚的实际绕法是协调岗先手 merge
再切快照 regate——正是「协调岗不许手 merge」明令禁止的动作。两条规则互相堵死。

## What Changes

三选一（提案岗定）：①admit 把「missing 只剩 ci ∧ ci=unknown」降级为
env_gated_pending 放行，责任后移给 post-merge 快照门（红即回滚）；
②steward 回合改两段式（merge → 等快照 → regate → 不行就回滚）；
③CI 判据支持「pending: 下一次快照」态。

## 判据

- 一条 lane 分支的 change 在无 CI 覆盖下经 steward 回合能合法合并（按选定的解法）。
