## ADDED Requirements

### Requirement: runner 车道的成员回合必须能调到舰队工具

跑在 agent-runner 上的舰队岗位回合 SHALL 能调用 `report_status` / `escalate`，并能读到自己的舰队（`fleet_list` / `fleet_spec_read` / `fleet_turns_read`）。

该能力 SHALL NOT 依赖 pack 是否声明，也 SHALL NOT 依赖 `registryClient.mcpUrlFor` 解析到一个未注册的名字——2026-11-14 实测该网关只有 20 台数据面、没有 fleet 面，写进去的行会因 `failOnStartupError: false` 静默消失。

- 端点 SHALL 在集群内可达：cell 的卫星只监听 127.0.0.1（实测 8891+），而到 platform 的 Service 可达但被鉴权门拒绝（实测 401），所以 runner 侧 SHALL 由部署配置给出 platform 基址。
- 身份 SHALL 来自服务端按回合写入的 `turn_token`（随该轮提示行下发、由服务端回合表反查），SHALL NOT 由模型自报。
- runner 的凭据 SHALL 只认证 runner 本身：它 SHALL NOT 携带任何成员坐标，因为一个 pod 的 `mcp.patch.yml` 按 pack 共享（实测 49 home / 19 patch），成员坐标写进共享 env 会让同 pack 的非成员 home 也自称该成员。
- 该端点 SHALL 只暴露报数/上报/常务岗/审计官这些桥动词，加上只读的舰队读面；SHALL NOT 暴露主人的舰队管理动词（建/改/暂停/批处理）或 architect 的写动词（draft/apply）。
- 端点不可用 SHALL 留下可判事实（状态文件 + 明确的启动日志），SHALL NOT 静默降级成「这轮没有工具」。

#### Scenario: runner 上的岗位能报数也能读舰队

- **WHEN** 一个 pack 未声明 `fleet`/`fleet-architect` 的岗位在 agent-runner 上执行回合
- **THEN** 该回合 SHALL 能调用 `report_status` 与 `fleet_list`
- **AND** 归属 SHALL 落到该岗位本人（由回合令牌解析，不是 cell 级默认值）

#### Scenario: 端点缺失时不再静默

- **WHEN** 舰队端点不可达、未配置或凭据错误
- **THEN** 该轮 SHALL 留下可判的失败信号（状态文件 + 一行点名原因的日志），且 SHALL NOT 写出一条指向死端点的 MCP 行
- **AND** 该轮的工具面 SHALL NOT 被读成「这个 pack 本来就没有舰队工具」

#### Scenario: 同 pack 的非成员不会被写成成员

- **WHEN** 一个 pod 里既有舰队成员 home 也有非成员 home，两者共用同一份 `mcp.patch.yml`
- **THEN** 该 patch SHALL NOT 含任何成员坐标（fleetId/memberId/persona），因此非成员 home 的报数不会落到成员头上
- **AND** 成员的归属只能由该轮下发的 `turn_token` 决定

#### Scenario: runner 的凭据越不出它该到的地方

- **WHEN** 用 runner 的 bearer 请求主人的舰队管理动词（建/改/暂停/批处理）或 architect 的 draft/apply
- **THEN** 请求 SHALL 被拒绝（该挂载不注册这些动词）
