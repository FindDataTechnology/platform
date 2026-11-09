## ADDED Requirements

### Requirement: 孤儿判定承认池持有的等待

「queued 但不在执行链上」有多种成因，处置完全不同。判定 SHALL 区分三种**合法持有状态**与真孤儿：

| 状态 | 判据 | 处置 |
|---|---|---|
| 在串行链待执行 | 存在于 `pendingExecutions` | 正常等待 |
| 正在执行 | 等于执行中的那一条 id | 正常等待 |
| **被并发池认领、等待槽位** | 存在于池的等待队列 | 正常等待 |
| 真孤儿 | 以上皆非 | 重派（既有自愈） |

前三种 MUST NOT 计为 orphaned，MUST NOT 使就绪面降级。周期清扫 SHALL NOT 重派前三种；对真孤儿的重派 SHALL 保持既有行为不变。

#### Scenario: 池等待不被判孤儿也不被重派

- **WHEN** 一条任务已被并发池认领并在其等待队列中，此刻它不在 `pendingExecutions`、也不是执行中的那一条
- **THEN** 就绪面的 `orphaned` SHALL NOT 计入它，`degraded` SHALL NOT 因此为 true
- **AND** 周期清扫 SHALL NOT 重派它

#### Scenario: 真孤儿仍被自愈

- **WHEN** 一条任务 `state=queued`，且不在 `pendingExecutions`、不是执行中、也未被池持有
- **THEN** 周期清扫 SHALL 照旧把它重新派发，既有自愈行为逐字节不变

#### Scenario: 判定不依赖池是否启用

- **WHEN** 池未注册（上限为 0，纯串行模式）
- **THEN** 本规则 SHALL 休眠：判定退化为既有的两种持有状态，行为与变更前一致
