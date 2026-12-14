---
story: none
story_exempt_reason: "岗位回合产物探针的通用机制（三特例收编为一条）——机制面"
---
# Proposal: tide-role-product-probe

## Why（2026-12-12 07:25，7e 元级判读 + 今晚三例实证）

同一病根在三个岗位上各发作一次，「回合结束 ≠ 结论落地」：

| 岗位 | 回合做了什么 | 缺的产物 | 后果 | 已修? |
|---|---|---|---|---|
| reviewer | 写 notes/ 审核文件、settle ready | `wave_reviews` 行 | admit `:review` 恒拒 | F21 修复中（只补 prompt 动词） |
| verifier | 写 notes/ verify 文件、settle ready | review 行（tide-regate 不写）| admit `:verify` 恒拒 | F21 修复中（补 recordReview） |
| steward | 空转 19min → ETIMEDOUT | merge commit / 分支变化 | admit 绿但没人合 | tide-steward-agent-execution 探针中 |

每岗各修一处，下一个新 role（如 blueprint 提案岗）会以第四种形态复发。

## What Changes

一个通用的「role → 预期产物」探针表：
- `reviewer` → wave_reviews 行存在（taskId 匹配）
- `verifier` → regate gate 事件（byRole=verifier）存在
- `steward` → wave 的 worktree 出现新 commit 或 ref 变化
- `implementer` → 白名单内文件变化或交付 commit（F15 已有雏形）

dispatchTask 收敛时对 settle 目标为 ready 的卡检查其 role 的产物；产物缺失 → 卡不得进 ready
（改判 `failed(role_product_missing)` 并带探针输出），而不是让 admit 事后发现。

## 判据

- 三个已知形态在有/无产物两种真数据上都得到正确判定（有为 pass、无为 failed 并点名 role）。
- 一张真 review 回合（F21 修复后的 f14 2.1）产物探针 pass；人为清空 wave_reviews 行后重判 → failed。
