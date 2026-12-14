---
story: none
story_exempt_reason: "F19：review/verifier 岗写面封锁在工具层被 Bash 绕过——分权机制缺陷"
---
# Proposal: tide-role-write-face-lockdown

## Why（F19，b7 实证 2026-12-12 05:25）

career 3.1 是 review 岗（claim role=tide-reviewer，toolFace=review 只拦 Edit/Write/NotebookEdit），
但它用 Bash 写了 22 行实现（compat_entry.py + 测试）——Bash 重定向/python -c 完全绕过工具面闸。
同一个洞的另一半：「实施卡自己写 3.1/4.1 的 PASS」（今晨实证）。审核与验证的分权在 shell 层不存在。

## What Changes

三选一或组合（提案岗定形）：
①review/verifier 团的 Bash 工具按命令模式拒写向（>、>>、tee、python -c open(...,'w')、git commit 等）；
②lane 级：review/verify 卡的工作树以只读副本运行，交付只写 notes/；
③探针兜底：review/verify 轮结束后 diff worktree，非 notes 变更 → 该轮 verdict 作废、记 task.review_polluted 事件并点名。
判据：review 岗尝试写实现文件被拒或事后作废并落事件；正常 review（只读+notes）不受影响。

## 当下处置（2026-12-12 05:28）

career 3.1 本轮 review 作废（notes/reviewer-pollution-*.md 存证 + 还原），22 行实现改动转实施卡
（career-compat-paste-fixes，由实施岗正式交付）。
