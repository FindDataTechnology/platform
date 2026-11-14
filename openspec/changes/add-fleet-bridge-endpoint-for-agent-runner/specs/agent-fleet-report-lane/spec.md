## ADDED Requirements

### Requirement: runner 车道的成员回合必须能调到舰队工具

跑在 agent-runner 上的舰队岗位回合 SHALL 能调用 `report_status` / `escalate`，并能读到自己的舰队（`fleet_list` / `fleet_spec_read` / `fleet_turns_read`）。

该能力 SHALL NOT 依赖 pack 是否声明、SHALL NOT 依赖 `registryClient.mcpUrlFor` 解析到一个未注册的名字——2026-11-14 实测该网关只有 20 台数据面，没有 fleet 面，写进去的行会因 `failOnStartupError: false` 静默消失。

- 端点 SHALL 在集群内可达（cell 的卫星只监听环回，platform Service 只暴露 3100）。
- 身份 SHALL 来自服务端写入（runner 的 service 凭据 + 该轮的 `X-Fleet-*`），SHALL NOT 由模型自报。
- 读面 SHALL 按 cell 归属过滤，SHALL NOT 因暴露端点读到别的 cell/主人的舰队。
- 端点不可用 SHALL 有可见信号（日志/告警），SHALL NOT 静默降级成「这轮没有工具」。

#### Scenario: runner 上的岗位能报数也能读舰队

- **WHEN** 一个 pack 未声明 `fleet`/`fleet-architect` 的岗位在 agent-runner 上执行回合
- **THEN** 该回合 SHALL 能调用 `report_status` 与 `fleet_list`
- **AND** 归属 SHALL 落到该岗位本人（不是 cell 级默认值）

#### Scenario: 端点缺失时不再静默

- **WHEN** 舰队端点不可达或未注册
- **THEN** 该轮 SHALL 留下可判的失败信号（而非「模型没调工具」）
