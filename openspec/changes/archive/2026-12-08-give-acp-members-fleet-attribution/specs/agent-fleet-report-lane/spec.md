# Spec Delta — agent-fleet-report-lane

## ADDED Requirements

### Requirement: ACP harness 岗位凭随行的服务端坐标归属报数

跑在 ACP harness 上的舰队成员岗位，其报数归属 SHALL 与 dsh 岗位共用同一条服务端坐标通道：编队/换防/解编收口点把 `{fleetId, memberId, persona}` 写进该 agent 的 registry entry metadata（`fleet_post`），runner 在 spawn 时把它写进舰队桥 MCP 行的 `x-fleet-fleet-id` / `x-fleet-member-id` / `x-fleet-persona` 三个 header，键名与 dsh 侧成员私有 patch 完全一致。该坐标 SHALL NOT 由模型写入、SHALL NOT 出现在模型可改的 prompt 或工具入参里；ACP 路径 SHALL NOT 依赖「唯一在飞回合」或运行时全局 preset 猜归属。缺 `fleetId` 或 `memberId` 时 SHALL 不写这三个 header，让报数按既有优先级继续解析并诚实拒收，SHALL NOT 伪造一个坐标。

#### Scenario: 两个 ACP 岗位并发各自归属

- **WHEN** 同一 cell 上两个 ACP harness 岗位同时跑回合并各自调用 report_status
- **THEN** 两条报数分别落到各自岗位，SHALL NOT 因「唯一在飞回合」不成立而歧义拒收

#### Scenario: 节奏自回合不经在飞回合即归属

- **WHEN** 一个 ACP 岗位只由 runner 的节奏自回合驱动（平台 cron 未给它注入带 `turn_token` 的身份行），其回合并调用 report_status
- **THEN** 报数按该行自带的 `fleet_post` 坐标归属该岗位，SHALL NOT 依赖回合令牌

#### Scenario: 换防清旧坐标

- **WHEN** 一个岗位从 persona A 换成 persona B，或成员被移出舰队
- **THEN** 旧 agent 的 `fleet_post` 被清除（或置 null），其后续报数 SHALL NOT 落到已不属于它的岗位上

#### Scenario: 公开 AgentCard 不泄漏坐标

- **WHEN** 一个带 `fleet_post` 的 agent 被投影为公开 AgentCard
- **THEN** 卡片不含 `fleet_post`（与 `config_overrides` 等内部 metadata 同待遇）

#### Scenario: 写坐标失败不阻断编队

- **WHEN** 编队收口点向 registry 写 `fleet_post` 时 registry 不可达
- **THEN** 编队仍然成功，失败记日志；该岗位的报数按既有优先级继续解析（回落，不伪造）
