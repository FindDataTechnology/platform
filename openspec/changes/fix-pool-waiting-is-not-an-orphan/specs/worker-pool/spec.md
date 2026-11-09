## ADDED Requirements

### Requirement: 池认领后的等待对引擎可见

并发池认领一条任务后，该任务进入池自己的等待队列等待槽位。这一状态 SHALL 被当作**合法的持有状态**，而不是"掉了链"：

- 引擎的孤儿判定 SHALL NOT 将「已被池认领、正在等待槽位」的任务计为 orphaned；
- 就绪面 SHALL NOT 因这类等待而判定 degraded；
- 周期清扫 SHALL NOT 反复重派这类任务，SHALL NOT 因此刷出重复日志。

池的认领 SHALL 幂等：同一任务在池等待队列中的副本 MUST NOT 超过一份；重复认领 MUST NOT 导致同一任务被执行多次。

#### Scenario: 池里等槽不是孤儿

- **WHEN** 池已认领一条任务并放入等待队列，但此刻没有空闲槽位可以立刻执行它
- **THEN** 就绪面 SHALL NOT 将其计为 orphaned，SHALL NOT 因此判定为 degraded
- **AND** 周期清扫 SHALL NOT 对它打印「queued but off the chain」并重派

#### Scenario: 重复重派不产生副本

- **WHEN** 同一条任务被多次认领（例如清扫重派与真实派发重叠）
- **THEN** 池等待队列中该任务 SHALL 只保留一份
- **AND** 该任务 SHALL NOT 被执行多次

#### Scenario: 既有排序与容量语义不变

- **WHEN** 本规则生效
- **THEN** 额外槽的归属、排序开关的缺省行为、以及 cap 0 时的池休眠 SHALL 与变更前逐字节一致
