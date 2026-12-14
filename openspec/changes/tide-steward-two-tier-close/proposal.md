---
story: none
story_exempt_reason: "steward 收口路径的规格补记（代码已实现并经通夜实证），产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-steward-two-tier-close

## Why（2026-12-14 通夜实证，代码先行、规格补记）

steward 轮实际是**两级路径**，代码在 scripts/tide-drive.mjs:780-800 已实现并反复验证，
但 spec 面没有写清：

1. **确定性收口（零 LLM 成本）**：admit 可合 + merge 卡 ready/offered → 直接
   `tide-regate --merged HEAD` 收口。通夜实证：accounting-per-card / stale-offered-reclaim
   以及批量 10 张 stale-blocked merge 全部走这条，零 LLM 回合。
2. **LLM steward 回合（兜底）**：regate 判不过（交付确不在树）才起 steward lane。

附带实证的一个前置条件：**merge 卡必须是 ready/offered 才进 steward 面**——blocked
的 merge 卡即使 admit 可合也会被跳过（stale 准入摘要残留）。修补：inspect 新增
`stale_merge_unblocked` heal（blocked merge ∧ admit 可合 → ready），已在
scripts/tide-inspect.mjs。

## What Changes

把上述两级路径与「merge 卡状态必须 ready/offered」的准入条件写进 spec
（tide-steward-close 能力），并注明 inspect heal 是它的一部分。

## 判据

- spec 存在且与 scripts/tide-drive.mjs 的 steward 段、scripts/tide-inspect.mjs 的
  staleMerge 段逐条对应（代码已实现；本 change 只补规格，tasks 以核对为主）。
