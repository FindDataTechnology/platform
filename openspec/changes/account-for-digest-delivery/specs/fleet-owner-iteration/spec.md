# Spec Delta

## ADDED Requirements

### Requirement: 报数 digest 投递失败不得推进周期

报数 digest 投递失败（抛错或宿主不可写静默 no-op）时，系统 MUST NOT 推进该订阅的 `last_run_at`；下一轮 tick SHALL 重新判为到期并重试。失败 SHALL 计入 `failed` 计数，MUST NOT 静默吞掉。成功投递 SHALL 同时更新 `last_run_at` 与 `last_sent_at`。

#### Scenario: 抛错不推进时点

- **WHEN** 一条已到期的订阅投递时 `recordMessage` 抛错
- **THEN** 该行 `last_run_at` 保持原值，下一轮 tick 仍判为到期
- **AND** 结果计 `failed=1`、`sent=0`

#### Scenario: 静默 no-op 不算成功

- **WHEN** 宿主 DB 未就绪（`canMirror()` 为 false），`createSession`/`recordMessage` 静默返回
- **THEN** 投递在写入前短路，`last_sent_at` 保持原值（从未成功则仍为空）
- **AND** 结果计 `failed=1`、`sent=0`

#### Scenario: 成功才写两个时点

- **WHEN** 投递正常写入
- **THEN** `last_run_at` 与 `last_sent_at` 都更新为本次时刻，结果计 `sent=1`

### Requirement: 故意跳过与投递失败必须可区分

因集群已归档或订阅归属与集群归属不符而跳过，SHALL 推进 `last_run_at`（确实检查过、确实不该投）且计 `skipped`，MUST NOT 与投递失败同形。

#### Scenario: 归档集群算跳过

- **WHEN** 订阅指向的集群已归档
- **THEN** `last_run_at` 前移、`last_sent_at` 不变、结果计 `skipped=1`

### Requirement: 投递状态对订阅者可见

订阅读面 SHALL 暴露 `lastSentAt`；界面 SHALL 在订阅处显示「尚未投递」或「上次投递 <时刻>」，MUST NOT 要求订阅者读服务日志。

#### Scenario: 从未投递可见

- **WHEN** 某订阅从未成功投递
- **THEN** 该项 `lastSentAt` 为空，坞面订阅按钮旁显示「尚未投递」

#### Scenario: 投递过可见

- **WHEN** 某订阅成功投递过
- **THEN** 该项 `lastSentAt` 为最近送达时刻，坞面显示「上次投递 <时刻>」

### Requirement: 可写性判定不得依赖异常

判定「本次投递能否落库」SHALL 使用有返回值的探针（`chatHistory.canMirror()`），MUST NOT 依赖「调用方是否抛错」——宿主在 DB 未就绪时按设计静默返回。

#### Scenario: 探针与写入同源

- **WHEN** 探针报告可写而随后的写入仍失败
- **THEN** 按投递失败记账（`failed=1`，不推进时点）
