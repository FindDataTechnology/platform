# ability-promotion-gates Specification

## Purpose
Ability 通道晋级门禁、高风险差异确认、通道回滚与确定性健康守卫：在通道指针移动前按窗口契约样本/阻断率与 spawn outcome 样本/失败率 fail-closed 判定，高风险差异需显式确认，并支持 CLI、HTTP、客户端与 `#/abilities` 可见面。

## Requirements

### Requirement: 纯函数晋级评估输出三态决策

`lib/ability-promotion.js` 的 `evaluateAbilityPromotion` SHALL 为纯函数并输出 `ability-promotion-eval/1`。`normalizePromotionPolicy` SHALL 校验 `windowDays`（1..365 整数，缺省 30）、`minContractSamples`、`maxBlockedRate`/`maxFailureRate`（0..1）、`minOutcomeSamples` 与 `requireHighRiskConfirmation`（缺省 true），非法抛 `ABILITY_PROMOTION_POLICY_INVALID`（400）。评估结果包含 blocker codes、高风险 codes 与 `allow|confirmation_required|blocked` 决策；`confirm: true` 仅将 `confirmation_required` 降为 `allow`，不得消除 blocker。

#### Scenario: 高风险晋级需确认且阈值阻断不可绕过

- **WHEN** stable 当前为 `1.1.0`，候选 `2.0.0` 为 major 且声明 breaking，或候选版本在窗口内有阻断契约样本且策略要求 `minContractSamples`/`maxBlockedRate`
- **THEN** 默认策略下 `2.0.0` 返回 `decision: "confirmation_required"` 且 `highRisk` 含 `major_version_bump`；传入 `confirm: true` 后 `decision: "allow"`；契约阈值不满足时无论是否 `confirm` 均返回 `decision: "blocked"` 并列出 blocker

### Requirement: Store 晋级与回滚 fail-closed 且不振荡

`store.promoteChannel` SHALL 对 blocked 抛 409 `ABILITY_PROMOTION_BLOCKED`，对需确认抛 409 `ABILITY_PROMOTION_CONFIRM_REQUIRED`（details 含 evaluation），确认后复用 `setChannel` 并返回 promotion。`store.rollbackChannel` SHALL 选择最近可用前驱并跳过历史 rollback 来源版本避免振荡，无目标抛 404 `ABILITY_ROLLBACK_TARGET_NOT_FOUND`。`evaluateChannelGuard` 输出 `ability-channel-guard/1`，`autoRollbackChannel` 输出 `ability-rollback/1` 且仅在 degraded 时回滚。

#### Scenario: 守卫发现降级并回滚到已知可用前驱

- **WHEN** stable 指向 `2.0.0`（存在窗口内阻断契约样本），此前 stable 曾为 `1.1.0`、`1.0.0`，守卫策略要求至少 1 条契约样本且阻断率不超过 0.1
- **THEN** `evaluateChannelGuard` 返回 `degraded: true`、`version: "2.0.0"`；`autoRollbackChannel` 返回 `rolledBack: true` 且 stable 回到 `1.1.0`。若 `2.0.0` 已被人工回滚且历史标记为 rollback，后续守卫回滚不得再次选中 `2.0.0`

### Requirement: HTTP、CLI、守卫脚本与可见面接入门禁

`GET /api/abilities/:id/channels/:channel/promotion` SHALL 公开只读评估；`PUT` 通道在 `gate: true` 或带 policy 时走 `promoteChannel`（支持 confirm/windowDays/now），否则保持 `setChannel`；`POST .../rollback` 走 `rollbackChannel`。`facet ability promote|rollback|guard` 与 `scripts/ability-channel-guard.mjs` SHALL 复用同一逻辑；`#/abilities` 通道管理走 gate，在 409 confirmation 时展示显式确认按钮并提供 stable 回滚，文案覆盖五语言 locale。

#### Scenario: UI 与 HTTP 对高风险切换要求显式确认

- **WHEN** 用户将 stable 从 `1.0.0` 切到高危 `2.0.0` 且未确认
- **THEN** HTTP 返回 409 `ability_promotion_confirm_required`，UI 展示确认提示与「确认高风险晋级」按钮；点击确认后携带 `confirm: true` 重发并成功移动通道
