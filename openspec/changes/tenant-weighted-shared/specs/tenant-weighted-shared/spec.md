# tenant-weighted-shared Specification

## Purpose

共享租户配额账本在跨租户准入仲裁中按租户权重做平滑加权轮转（SWRR），与单机公平语义一致；权重缺省 1 退化为公平轮转，权重更新后下一轮起生效。

## ADDED Requirements

### Requirement: 共享账本跨租户准入按权重平滑加权轮转（非 FIFO 1:1）

共享账本 `tryAdmitWaiter` 在多个租户同时可准入（有等待队首且活跃槽位未过期 < `max_concurrent`）时 MUST 在全局事务锁内按 SWRR 选出胜者：每个可准入租户 `next = current_weight + weight`，最大者胜（平手按 waiter_id 小者优先）；仅胜者租户的队首 waiter 被准入，且只在准入发生时持久化新权重（胜者减总权重）；非胜者 MUST 返回未准入（`reason` 为 `queued`，`scope` 为 `weighted`）且不推进调度状态；配额已满的租户 MUST NOT 参与仲裁或阻塞其他租户。

#### Scenario: A1 weight 3:1 时 12 轮竞争获槽比例 9:3

- **GIVEN** 真实 PostgreSQL 共享账本中两租户 weight 分别为 3 与 1（`max_concurrent=1`）
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-weighted-shared --scenario A1`
- **THEN** 退出 0：12 轮竞争中重权租户获槽 9 次、轻权租户 3 次（首 4 轮 3:1），不是 FIFO 1:1；非胜者返回 `queued`

### Requirement: 缺省权重退化为公平轮转且权重更新从下一轮生效

未显式声明权重的租户 MUST 使用默认权重 1 并公平轮转（不饿死任一租户）；通过显式 `force: true` 更新租户权重后，后续轮次 MUST 按新权重派发（SWRR 序列按新权重收敛）。

#### Scenario: A2 缺省 weight=1 为 4:4；更新为 1:3 后为 2:6

- **GIVEN** 真实 PostgreSQL 共享账本中两租户以缺省权重声明 `max_concurrent=1`
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-weighted-shared --scenario A2`
- **THEN** 退出 0：前 8 轮两租户各 4 次；将第二租户权重显式更新为 3 后 8 轮计数为 2:6（按 1:3 加权）
