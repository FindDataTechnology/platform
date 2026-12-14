## ADDED Requirements

### Requirement: 工作池读面按池序投影，blocked 不占池槽

`tide pool` 读面 MUST 以状态序投影池中任务，MUST NOT 直接暴露台账的建卡序（`priority DESC, created_at, task_id`）。次序 MUST 为 `running → leased → offered → ready → queued`，同态内 MUST 按 `priority DESC`、`created_at ASC`、`task_id ASC` 排列，使同一本台账的两次读取给出同一排面。

`blocked` MUST 单列呈现且 MUST NOT 计入池占用量：`freeToPool = ceiling − 池序行数`，`blocked` 不在池序行内。槽位数 MUST 地板为 0，MUST NOT 出负数。`reserved` MUST 只计 `running` 与 `leased`。读面 MUST 为纯读：MUST NOT 建波次、MUST NOT 领取或改变任何任务状态。

#### Scenario: 池序压过台账序

- **WHEN** 一个波次里同时存在一张优先级 9 的 `queued` 卡与一张优先级 0 的 `running` 卡
- **THEN** 读面先报 `running` 卡、后报 `queued` 卡，且该次序与台账原序（`priority DESC`）不同

#### Scenario: blocked 不扣住池槽

- **WHEN** 波次 ceiling 为 2，池中 1 张 `running`、2 张 `blocked`
- **THEN** 读面 `active = 1`、`freeToPool = 1`，且两张 `blocked` 在 blocked 面点名

#### Scenario: 超满波次不出负数槽位

- **WHEN** 波次 capacity 为 1，池中有 3 张 `running`/`leased` 卡
- **THEN** `freeToOffer = 0`、`freeToPool = 0`，读面不出现负值

#### Scenario: 同毫秒建卡不漂

- **WHEN** 两张同状态、同优先级、同 `created_at` 的卡被读两次
- **THEN** 两次排面相同，次序由 `task_id` 决定
