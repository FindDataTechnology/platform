---
story: none
story_exempt_reason: "协调者代实施分类闸——机制面（用户第四次点题的机制化）"
---

# 提案：tide-coordinator-implementation-gate —— 协调者代实施的可判闸（用户第四次点题）

## Why

用户 2026-12-12 第四次指出「你做的工作其实是 tide 某个岗位应该做的」。逐项核对今晚的协调者行为：

**该是协调岗的（做对了）**：派 lane、收编、切快照、回执 peers、立 change 骨架、组织验收。

**该是实施/提案岗的（协调者代劳了）**：今晚至少六次——paused 前置门（kernel work.js）、restaff 回归（cron.js resumeJob）、not_applicable 三联动（tide-gate.js + wave-ledger.js）、codeOrigin（tide-dispatch.js）、ESM require 修复（tide-run-backlog.mjs）、date-only 判据（story-verdict.js）。

**现有探针的盲区**：`probe-role-dispatch-compliance` 只判「协调者代验证」（done 卡的 gate byRole≠verifier）。**代实施完全不可判**——手改源码根本不经过任何 task 卡，台账里零痕迹。

**根因不是懒**：派 lane 一圈 5-15 分钟 + 今晚实测空转率不低（tpo 10 卡链挂两次、doubao 首轮 opening_only 三次），而「一行修」30 秒。每次摩擦都选快路，机制就永远长不出肌肉。这正是 `gates-fail-in-two-modes` 的第三形态：**有闸但闸的判据面不覆盖真实行为**。

## What Changes

- **提交层闸（主）**：gitee push 前的 pre-push（或独立 probe + launchd 读者）扫「本轮提交的源码改动是否来自某个 lane worktree 的 commit」——判据：`git log` 每个非 openspec/docs 的源码提交，其 author/commit message 是否带 `tide(<taskId>)` 标记（worker-commit-discipline A 方案落成后天然满足）；不带的提交列名并要求一条 `Co-Authored-By: coordinator` 或 commit body 的 `coordinator-override: <reason>`。
- **台账层闸（辅）**：`probe-role-dispatch-compliance` 增第二维度——扫 done 卡之外的「孤儿提交」（同上判据），红则点名。
- **诚实例外**：紧急止血（如磁盘事故恢复脚本、CI 红修复）允许 coordinator 直接提交，但必须带 `coordinator-override: <理由>` 且被本闸列出（可见，不阻塞）。

## Impact

- `scripts/probe-role-dispatch-compliance.mjs`（第二维度）、`.githooks/pre-push`（或新 probe + launchd 读者）。
- 与 tide-worker-commit-discipline 互为表里：那个管「worker 必须 commit」，这个管「非 worker 的 commit 必须自报身份」。

## Stories

- 无（机制 change；用户四连点题的机制答案）。
