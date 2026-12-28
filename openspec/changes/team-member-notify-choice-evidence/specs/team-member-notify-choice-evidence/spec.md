# team-member-notify-choice-evidence Specification

## Purpose

锁定 team-builder 蓝图故事 `us-tb-member-notify-choice` 两条验收场景的可执行判据：两个岗位分别声明不同通知渠道（甲=inbox、乙=webhook）各触发一条岗位通知后，甲的通知只出现在 inbox、乙只走 webhook，两条通知符合同一种通知形状（`recipient_kind=user|agent`）（A1）；某岗声明部署未启用的通知渠道时，保存团队模板 / 建队校验如实报告该渠道不可用，不静默丢通知也不改成默认渠道（A2）。

## ADDED Requirements

### Requirement: 逐岗通知声明按渠道单渠隔离投递且通知形状统一

模板中逐岗 `member.notification`（`channel` / `tier` / `routes`）SHALL 经模板解析与建队实化校验后随岗位行落库；运行期触发岗位通知 MUST 只调用该岗位声明的单一渠道并只投递给该事件 `routes` 声明的收件人；不同渠道的两条岗位通知 MUST 共享同一组通知字段，且 `recipient_kind` MUST 只能是 `user` 或 `agent`。

#### Scenario: 两岗不同通知渠道各触发一条通知

- **WHEN** 运行 `node scripts/test-team-member-notify-stories.mjs --story us-tb-member-notify-choice --scenario A1`
- **THEN** 退出 0：真实 `provisionFleetFromTemplate` + 真实 SQLite `fleets-db` 实化甲（`channel=inbox`，收件人 `{kind: user, id: owner@example.com}`）与乙（`channel=webhook`，收件人 `{kind: agent, id: reviewer-agent}`）两岗且声明原样落库；甲触发一条产出通知只落真实 inbox store（1 条、`source=member-notify`、`recipient_kind=user`，webhook 0 次）；乙触发一条产出通知只走真实 fetch webhook 一次（收件人 `recipient_kind=agent` / `recipient_id=reviewer-agent`，inbox 不追加、agent inbox 为空）；两条通知键集一致且 `recipient_kind` 分别为 `user` / `agent`，webhook 内嵌通知与投递回执通知同形

### Requirement: 声明部署未启用通知渠道时校验与写面如实报告不可用

模板解析（传入部署可用性）、蓝图（保存团队模板）校验、建队校验、岗位 HTTP 写面与运行期投递 SHALL 对声明了部署未启用渠道的岗位返回 `fleet_member_notification_channel_unavailable` 并点名岗位与渠道，错误口径 MUST 明确「不可用」「不静默丢通知，也不改走默认渠道」；被拒模板 MUST NOT 建队，被拒写面 MUST NOT 改写既有声明或新建岗位行，运行期触发 MUST 返回 `reason=channel_unavailable` 且不得落其它默认渠道。

#### Scenario: 部署只启用 inbox 时声明 webhook / email 被如实报告不可用

- **WHEN** 运行 `node scripts/test-team-member-notify-stories.mjs --story us-tb-member-notify-choice --scenario A2`
- **THEN** 退出 0：部署仅启用 inbox 时，乙岗 `channel=webhook` 在模板解析与建队校验返回 `fleet_member_notification_channel_unavailable`（`channel=webhook`，错误含 `member 'yi'`、`notification.channel 'webhook'`、`不可用`、`不静默丢通知，也不改走默认渠道`）且被拒模板不建队；只声明 inbox 的模板通过；蓝图校验对 `channel=email` 给出同 code 的 fleet 段错误并点名岗位与渠道；真实 HTTP `PATCH /api/fleets/:id/members/:mid` 与 `POST /api/fleets/:id/members` 对未启用渠道返回 400，既有 inbox 声明保持不变且不建新岗位行；运行期对声明 webhook 的岗位触发通知返回 `ok=false` / `sent=false` / `reason=channel_unavailable`，inbox 不产生任何通知

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs team-member-notify-choice-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/team-builder.yaml` 的 `us-tb-member-notify-choice` 的 `links.changes` 含 `team-member-notify-choice-evidence`，且 status 仍为 ready（不手改 verified）