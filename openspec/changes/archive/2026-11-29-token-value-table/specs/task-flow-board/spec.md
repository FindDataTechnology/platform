# Spec Delta

## MODIFIED Requirements

### Requirement: 板面读得出完成时间、质量、成本三项

流转面 SHALL 为一每张卡片提供三项读数：完成时间（从 `flow.stakedAt` 到 `flow.verdict.at` 的耗时）、完成质量（`flow.verdict.outcome`，无裁定为 `unknown`）、完成成本。完成成本 MUST 同时给出：

- **USD（结算值）**：萬星词元 usage 的 `actual_cost`，按卡片执行窗口归属；同一行落在两张以上卡片窗口内时 MUST NOT 归属给任何一张，MUST NOT 重复计；不可用时为 `null` 并给出原因。
- **四项 token 分项**：输入、输出、缓存读、缓存写，以及总数；从执行历史求和。
- **估值 `value_usd`**：四项 tokens × 价目表（本地 `MODEL_PRICE_TABLE` 优先，其次萬星词元 model-pricing）；没有价目行时为 `null`。估值 MUST 标为 estimate，MUST NOT 冒充结算值。

三项 MUST 从客观记录算出，MUST NOT 由展示层估算，MUST NOT 用 `0` 代填算不出的项。三项读数 MUST NOT 改变五档分栏、四个动词或任务真相；计费读面失败 SHALL 只让金额降级，MUST NOT 让板面读取失败。

#### Scenario: 有 usage 行时 USD 可读

- **WHEN** 卡片执行窗口内的 usage 行只落在这一张卡片的窗口内
- **THEN** 读面给出该行 `actual_cost` 之和作为 USD
- **AND** 四项 token 分项同时给出

#### Scenario: 窗口重叠不重复计

- **WHEN** 一条 usage 行同时落在两张卡片的执行窗口内
- **THEN** 两张卡片的 USD 都不含该行
- **AND** 原因写明「usage window overlaps multiple cards」

#### Scenario: 计费读面不可用

- **WHEN** usage 接口不可达或未配置
- **THEN** USD 为 `null` 并带原因
- **AND** 板面其余内容照常返回

#### Scenario: 有裁定时质量可读

- **WHEN** 卡片已有一次 `pass` 裁定且 `stakedAt` 与 `verdict.at` 都存在
- **THEN** 读模型给出耗时秒数与质量 `pass`
- **AND** 成本给出 USD（若窗口归属成功）或 `unknown` 并带原因

#### Scenario: 无裁定不冒充

- **WHEN** 卡片执行结束但尚未签收
- **THEN** 质量为 `unknown`
- **AND** 不显示为 `pass`

#### Scenario: token 分项可读

- **WHEN** 执行历史含输入、输出、缓存读、缓存写 tokens
- **THEN** 读面分别给出四项与总数
- **AND** 缓存 tokens 不被并入输入或输出

#### Scenario: 估值与结算值分开

- **WHEN** 网关提供了 `actual_cost`，且模型有价目行
- **THEN** `usd` 是结算值、`value_usd` 是价目表估值
- **AND** `value_usd` 不被写成 settled，`usd` 不被估算替代
