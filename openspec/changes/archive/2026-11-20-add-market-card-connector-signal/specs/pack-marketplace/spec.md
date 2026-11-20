## MODIFIED Requirements

### Requirement: 市场卡片按五槽位呈现

市场列表的每个条目 SHALL 按五个固定槽位呈现:身份(印章标识、名称、结构徽章、来源徽章、版本)、一句话承诺、可得信号(技能数、角色数、工具面数、**需要接通的外部系统数**)、适用人群、边界行。未知的可得信号计数 SHALL 省略该段而不是显示 0。

「需要接通的外部系统数」SHALL 只计该版本 `connector_bindings` 里**非 `optional`** 的条目——`optional` 为真的绑定在部署期不铸造、分身也永远用不了它(见 `served-agent-connector-access`),把可选绑定算进"需要接通"会向客户承诺一件不会发生的事。因此声明了绑定但全部为 `optional` 的包 SHALL NOT 出现该段,与"未知计数省略"同款处理:不显示 0、不显示占位符。

列表摘要 SHALL 同时携带两个计数(`connectorBindingCount` 全部声明数、`connectorRequiredCount` 非 optional 数),两个键都遵循既有的"调用方未投影则整个键不出现"约定:缺席表示未知,SHALL NOT 被读成 0。

卡片 SHALL 是单一可点区域,SHALL NOT 在可点区域内嵌套第二个独立可点目标。

#### Scenario: 长描述不再撑爆卡片

- **WHEN** 一个条目的 description 长度超过 400 字
- **THEN** 卡片只呈现降级链推出的承诺文本,SHALL NOT 出现被裁半行的长段落

#### Scenario: 可得信号来自结构

- **WHEN** 一个条目声明 4 条技能、1 个角色、3 个 MCP 引用
- **THEN** 卡片显示技能 4、角色 1、工具面 3 三项信号

#### Scenario: 未知计数省略而非归零

- **WHEN** 服务端未投影某条目的角色数(老版本响应)
- **THEN** 卡片省略角色数那一段,不显示 0,也不显示占位符

#### Scenario: 卡片无嵌套点击目标

- **WHEN** 用户用键盘在卡片内按 Tab
- **THEN** 焦点不进入卡片内部,整张卡片只有一个可点区域与一个焦点停靠点

#### Scenario: 必需绑定数成为可得信号的一段

- **WHEN** 一个条目声明 5 条 `connector_bindings`,其中 2 条 `optional` 非真
- **THEN** 卡片在可得信号槽位显示「外部系统 2」,并与技能数、角色数、工具面数并列呈现

#### Scenario: 全 optional 的包不显示外部系统段

- **WHEN** 一个条目声明 2 条 `connector_bindings` 且两条都是 `optional: true`
- **THEN** 卡片不出现「外部系统」那一段,不显示 0,也不显示占位符(该包在部署期不铸任何绑定)

#### Scenario: 计数缺席是未知不是零

- **WHEN** 列表响应里某条目的 `connectorRequiredCount` 键不存在(调用方未投影该列)
- **THEN** 卡片省略「外部系统」那一段,SHALL NOT 把它读成 0 条必需绑定
