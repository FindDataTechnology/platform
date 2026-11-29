# Spec Delta

## MODIFIED Requirements

### Requirement: 板面读得出完成时间、质量、成本三项

流转面 SHALL 为一每张卡片提供三项读数：完成时间（从 `flow.stakedAt` 到 `flow.verdict.at` 的耗时）、完成质量（`flow.verdict.outcome`，无裁定为 `unknown`）、完成成本。完成成本 MUST 同时给出：

- **四项 token 分项**：输入、输出、缓存读、缓存写，以及总数；从该卡自己的执行历史求和。
- **估值 `value_usd`**：四项 tokens × 价目表（本地 `MODEL_PRICE_TABLE` 优先，其次萬星词元 model-pricing）；没有价目行时为 `null`。估值 MUST 标为 estimate，MUST NOT 冒充结算值。
- **USD（结算值）**：MUST 只在能把一次 usage 行**确定归属**给该卡时写出；归属键不足时 MUST 为 `null` 并给出原因。MUST NOT 用「执行时间窗内所有 usage 行之和」充当该卡的结算值——时间窗是相关关系，不是同一关系，同 cell 并发时必然包含他人调用。

三项 MUST 从客观记录算出，MUST NOT 由展示层估算，MUST NOT 用 `0` 代填算不出的项。后台打标 MUST NOT 依赖计费面可达性：计费读面失败 SHALL 只让 USD 降级，MUST NOT 让板面读取失败。

#### Scenario: 时间窗聚合不是结算值

- **WHEN** 一张卡的执行窗口内有其他调用产生的 usage 行
- **THEN** 该卡的 USD 为 `null` 并说明「结算按调用而非按卡」
- **AND** 不把窗口内的行之和写进该卡

#### Scenario: 估值与结算值分开

- **WHEN** 已有可复算的价目表估值
- **THEN** `value_usd` 是 estimate、`usd` 未被估值替代
- **AND** `basis` 说明来源

#### Scenario: 有 usage 行时 USD 可读

- **WHEN** 一条 usage 行能被确定归属给该卡（存在可绑定的调用键）
- **THEN** 读面给出该行的结算值作为 USD
- **AND** 四项 token 分项同时给出

#### Scenario: 窗口重叠不重复计

- **WHEN** 一次调用可能属于不止一张卡片
- **THEN** 该金额不被归属给任何一张卡片
- **AND** 原因写明无法确定归属

#### Scenario: 计费读面不可用

- **WHEN** 计费接口不可达或未配置
- **THEN** USD 为 `null` 并带原因
- **AND** 板面其余内容照常返回

#### Scenario: 估值可复算

- **WHEN** 卡片有执行历史 tokens 且模型有价目行
- **THEN** `value_usd` 等于四项 tokens × 单价之和
- **AND** `basis` 为 `price_table`，不是 settled

#### Scenario: 无价目行

- **WHEN** 模型没有价目行
- **THEN** `value_usd` 为 `null`，`basis` 为 `unknown`
- **AND** tokens 分项照常给出

#### Scenario: 打标不联网

- **WHEN** 计费面不可达
- **THEN** 后台打标照常完成 tokens 与估值
- **AND** 板面读取不受影响

#### Scenario: 有裁定时质量可读

- **WHEN** 卡片已有一次 `pass` 裁定且 `stakedAt` 与 `verdict.at` 都存在
- **THEN** 读模型给出耗时秒数与质量 `pass`

#### Scenario: 无裁定不冒充

- **WHEN** 卡片执行结束但尚未签收
- **THEN** 质量为 `unknown`
- **AND** 不显示为 `pass`

#### Scenario: token 分项可读

- **WHEN** 执行历史含输入、输出、缓存读、缓存写 tokens
- **THEN** 读面分别给出四项与总数
- **AND** 缓存 tokens 不被并入输入或输出