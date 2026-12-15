---
story: none
story_exempt_reason: "steward agent 回合不执行合并指令（claude ACP 可靠性，2026-12-12 三轮实证）——机制面"
---
# Proposal: tide-steward-agent-execution

## Why（2026-12-12 05:40，F16 合并实证）

F14 机制链全部正确（runner 前置 admit exit 0、只派 merge 占位卡、过滤分卡），但 claude 的
steward agent 回合**连续三轮**（极简 5 步 prompt 也一样）不执行任何指令：无提交、无
notes/steward-merge.md、无 git 操作，卡留 queued 直到 runner 退出。

## What Changes

steward 回合的执行体可靠性：
① runner 侧——steward 卡 dispatch 后对 worktree 做产出探针（N 分钟零文件/零提交 → 判回合
   失败并重派或升级报告），现在只靠 20min 超时；
② prompt 侧——把 5 步指令压成「一次 Bash 调用」（单条 sh -c 脚本），减少 agent 的规划面
   （今晚证据：步骤越多执行率越低）；
③ 或换执行体——steward 用 doubao（成功率高）而非 claude。

## 判据

- 一条 steward 回合在 N 分钟内产出合并提交或明确 BLOCKED 报告；零产出回合被探针判死并重派。
