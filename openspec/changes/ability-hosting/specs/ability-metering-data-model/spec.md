# ability-metering-data-model (delta)

## ADDED Requirements

### Requirement: 计量只做采样、归因与复算，不含价目

系统 SHALL 在每次（或每会话聚合的）能力调用上记录：`tenant` / `device` / `agentId` / `abilityId@version` / `tool` / 起止时间 / 结果码 / 传输字节 / 驻留档（`resident`|`on-demand`|`scheduled`）/ `warmHit`。系统 MUST NOT 在这一层引入价目、套餐、扣费或发票；价目 SHALL 只作为事件聚合之上的视图存在。

#### Scenario: 无价目也能出账本
- **WHEN** 关闭所有价目配置
- **THEN** 报表仍能给出调用次数、时长、字节、命中率与逐能力版本明细

#### Scenario: 接价目不改采集
- **WHEN** 后续引入价目表
- **THEN** 只需在既有事件上做乘法聚合，事件字段与采集不变

### Requirement: 归因缺失落 unknown 且可见

任一归因字段缺失时 SHALL 落 `unknown` 并计入报表的可见分桶，MUST NOT 静默丢弃该条记录，MUST NOT 用推测值填充。

#### Scenario: 缺 harness 归因
- **WHEN** 某次调用无法确定 harness 或版本
- **THEN** 该条进入 `unknown` 分桶并在报表列出计数

### Requirement: 可复算与幂等

同一时间窗口内，任意第三方 SHALL 能用原始事件复算出与平台一致的计数、时长与字节总量；每类聚合 SHALL 有稳定幂等键（驻留按 `rent:<agent>:<date>` 形状、调用按 `call:<event_id>` 形状），重复结算 MUST NOT 产生重复计量。

#### Scenario: 双跑同值
- **WHEN** 用同一事件集跑两次聚合
- **THEN** 两次结果逐字段相同

#### Scenario: 幂等键防重复
- **WHEN** 同一事件被重复投递
- **THEN** 只计一次，且重复投递可见计数

### Requirement: 效率指标是资源账的证据面

系统 SHALL 输出五项效率指标，至少先落地前三项：
- `U`（有效利用率）：平均负载 / 配置容量，按租户与档位分；
- `h`（warm 命中率）：warm 命中 / 唤醒次数；
- `R`（存储复用率）：唯一副本数 / 使用方数（按 `data` 型能力）；
- `D`（设备利用率）：租用时长 / 在线时长；
- `T`（传输比）：结果体积 / 原始体积。

任意对外成本或价格表述 MUST 以 `U`、`h`、`R` 的实测值为前提；缺实测 MUST 拒绝输出。

#### Scenario: 缺实测不报价
- **WHEN** `h` 尚无实测
- **THEN** 成本表述流程拒绝并列出缺失项

#### Scenario: 指标可下钻
- **WHEN** 查询某 `data` 能力的 `R`
- **THEN** 可下钻到具体副本数量与使用方列表（不含数据内容）
