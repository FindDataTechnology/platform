# Spec Delta

## ADDED Requirements

### Requirement: 每个角标面在服务端就按 owner 口径计算

每一个向客户端提供「等你 N 件」或等价未决数的服务端面（`/api/fleets`、`/api/fleets/:id`、`/api/fleets/owner/board`、`/api/fleets/overview`、`/api/fleets/:id/cockpit`、`/api/fleet-architect/fleets` 即 `fleet_list` roster、以及写入主人会话的集群日报「拍板待决」）SHALL 以 route=owner 的 open 条目计算该计数，MUST NOT 取全量 open 或含 deputy 的合计。同一服务的多个面 MUST NOT 各自采用不同口径——一个面用 owner-only 而另一个用全量即判为违约。

#### Scenario: owner/board 取 owner 口径
- **WHEN** 某舰队有 26 条 route=owner 与 40 条 route=deputy 的 open 条目
- **THEN** `/api/fleets/owner/board` 返回的 `openDecisions` SHALL 为 26，不是 66

#### Scenario: overview 与 cockpit 与 owner/board 同口径
- **WHEN** 同一舰队经 `/overview` 与 `/:id/cockpit` 读取
- **THEN** 它们返回的 `openDecisions` SHALL 与 `owner/board` 相等（均为 26），恒等于 `/api/fleets` 的口径

#### Scenario: fleet_list 架构师视图同口径
- **WHEN** 架构师 agent 经 `fleet_list`（`/api/fleet-architect/fleets` 的 roster）读取某舰队 `openDecisions`
- **THEN** 它 SHALL 为 26（route=owner），不是 66；agent 不会向主人多报待办

#### Scenario: 主人日报的拍板待决同口径
- **WHEN** 集群日报「拍板待决: N 项」写入主人会话
- **THEN** N SHALL 为 26（route=owner），不是 66；主人不会在自己的日报里被多报已委托的事项

#### Scenario: 计数与深链同源
- **WHEN** 某面返回 `openDecisions` 与 `openDecisionTop` 深链
- **THEN** 计数按 owner 口径、深链也指向 route=owner 的代表条目，二者不出现「计数含 deputy 而深链指 owner」的错位

#### Scenario: 全量口径被测试判红
- **WHEN** 任一上述面改回全量（不过滤 route）
- **THEN** 校准测试（26 vs 40）SHALL 失败，点名该面
