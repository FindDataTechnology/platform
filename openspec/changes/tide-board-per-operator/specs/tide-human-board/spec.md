# tide-human-board delta

## ADDED Requirements

### Requirement: 看板读面按 operator 归属隔离

托管模式下，`/api/tide/attention|stories|activity` SHALL 只返回调用者拥有（`fleet.ownerEmail === user.email`）或其为管理员时的行；local 模式（loopback、无登录）SHALL 保持读本机唯一台账。

#### Scenario: 两个 operator 互不可见

- **WHEN** 台账中存在 operator A 与 operator B 各自的 fleet 行，A 请求 attention 面
- **THEN** 响应只含 A 的行，行数与 A 的台账同状态行数一致，B 的行零出现

#### Scenario: 负例——别人的卡一个都不出现

- **WHEN** 用两组真实身份（A、B）各自请求 attention 面，且两者台账都有多行数据
- **THEN** A 的响应不含 B 的任何 taskId（逐 id 断言）、B 的响应不含 A 的任何 taskId；任一方的响应不因对方数据量大而变空或显著变慢

#### Scenario: 越权请求诚实拒绝

- **WHEN** A 请求不属于自己的 fleet/change
- **THEN** 返回 403 并带 reason，不返回 200 空集，不渲染他人行

#### Scenario: 单机零配置不变

- **WHEN** local 模式（loopback、无登录）打开看板
- **THEN** 行为与变更前一致，读本机唯一 `~/.facet/tide.db`
