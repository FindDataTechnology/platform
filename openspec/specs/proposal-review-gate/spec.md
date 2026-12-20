# proposal-review-gate Specification

## Purpose
TBD - created by archiving change change-proposal-review-gate. Update Purpose after archive.

## Requirements

### Requirement: A solution is human-reviewed between blueprint and code

提案岗产出的新 change SHALL 以 `proposed` 状态进入台账可见的审阅门；未获
`approved` 的 change MUST 不被派发（具名理由，不静默），人工通过
`tide change approve|request-changes` 或看板方案页签放行/打回。缺 `approval`
键的存量 change 视为 approved（字节等价，不冻结存量）。方案读面
`GET /api/tide/changes/:id/plan` SHALL 以结构化形式呈现卡链/判据/文件面，
与 tasks.yaml 逐字段一致。

#### Scenario: unapproved changes never dispatch

- **GIVEN** 一个 `approval.status: proposed`（或 changes_requested）的 change
- **WHEN** drive 规划
- **THEN** 该 change 无 launch 且 skip 理由具名为 change_awaiting_review /
  change_changes_requested
- **AND** approve 之后同一规划放行；无 approval 键的老 change 计划字节等价

#### Scenario: the plan face mirrors tasks.yaml

- **GIVEN** 任一 change 的 tasks.yaml
- **WHEN** GET /api/tide/changes/:id/plan
- **THEN** 返回的 cards/flow/approvalStatus 与文件真读逐字段一致；未知 id 404 具名

#### Scenario: proposals surface to the inspector

- **GIVEN** 提案岗回合收尾
- **WHEN** 写台账
- **THEN** 出现 change.proposed 事件（含卡数/判据数摘要）
- **AND** inspect 输出含「等审 N」行（0 也显示）
