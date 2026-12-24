# outcomes-trust-loop Specification

## Purpose
TBD - created by archiving change facet-outcomes-trust-loop. Update Purpose after archive.

## Requirements

### Requirement: 产出物新鲜度可核对

带 path 的产出自定义投影 MUST 附带 `freshness`（`state: ok | missing | modified` + `checkedAt`），
`GET /api/acp-chat/outcomes` MUST 在返回前基于工作区真实文件标注；无 path 的产出 MUST NOT 伪造 freshness。
文件缺失 MUST 标 `missing`；文件内容与最近记录 `diff.newText` 不一致或 mtime 晚于最近记录 MUST 标 `modified`。
卡片 MUST 显示「文件缺失」/「已外部修改」并提供「重新核对」触发重新请求。

#### Scenario: 文件缺失与重新核对

- **WHEN** 某文档产出对应文件被删除后用户打开或重新核对产出视图
- **THEN** 该卡片显示「文件缺失」，重新核对后状态随文件恢复而回到正常

#### Scenario: 文件被外部修改

- **WHEN** 某文档产出文件被外部改成与最近记录不同的内容
- **THEN** 卡片显示「已外部修改」而不是「已产出」的正常状态

### Requirement: 产出级耗时与所在回合 Token / 持续工作成本合计

occurrence MUST 带 `turnDurationMs` 与 `turnTokens`（若所在回合有记录）；outcome `cost` MUST 含
`durationMs`、`toolCalls`、`turnCount`、`turnDurationMs`、`tokens`，回合数据按 `sessionId+turnId` 去重汇总且语义为“所在回合”。
workspace `resource.costs` MUST 按币种累加；同币种时 `resource.cost` MUST 为合计；混币种时 `resource.cost` MUST 为 null 且界面逐项显示。

#### Scenario: 卡片显示耗时与所在回合 Token

- **WHEN** 用户查看看板图产出卡片
- **THEN** 卡片显示耗时、调用次数与“所在回合 … Token”，不声称是独占分摊

#### Scenario: 多会话同币种成本合计

- **WHEN** 持续工作两个会话各记录 USD 成本
- **THEN** 资源条与简报显示两会话合计 USD 金额

### Requirement: 继续工作上下文包与双去向

`buildOutcomeContinuePrompt` MUST 对规则类附最新 diff 摘录（600 字符内、标截断）、验证类附命令/结果/输出片段（500 字符内）、
记忆类附正文摘录（1200 字符内、标截断），并附历史出现次数与来源。
卡片 MUST 提供「继续工作」（新对话草稿）与（存在活跃会话时）「发给当前会话」两种去向；后者 MUST NOT 切换会话；
两者 MUST NOT 自动发送或创建会话，草稿 MUST 持久化。

#### Scenario: 规则产出上下文包含 diff

- **WHEN** 用户从规则变更卡片点「继续工作」
- **THEN** 新对话草稿包含规则 diff 摘录与“需人工确认后才能生效”声明

#### Scenario: 发到当前会话

- **WHEN** 存在活跃会话时用户点击「发给当前会话」
- **THEN** 提示词追加到当前会话草稿且 activeId 不变、不发送消息

### Requirement: 待处理收件箱、自上次查看以来变化与来源回合回链

产出视图 MUST 在存在待确认规则/失败验证/文件缺失/已外部修改时显示「待处理」区与各类型计数，可点击筛选与清除，并与搜索/类型筛选叠加。
存在该范围上次查看基线时，MUST 标记 `latestAt` 晚于基线的产出（「新变化」）并在顶部显示数量；首次查看 MUST NOT 标新。
轨迹 occurrence MUST 提供「打开原回合」，切换到来源会话并滚动/高亮对应 turn。

#### Scenario: 收件箱筛选待确认规则

- **WHEN** 用户点击待处理区的「待确认规则」
- **THEN** 只显示待确认规则卡片，点击清除恢复全部

#### Scenario: 打开原回合

- **WHEN** 用户展开产出轨迹点击某 occurrence 的「打开原回合」
- **THEN** 页面激活该来源会话，对应 turn 被滚动到视口并高亮，未发送任何消息

### Requirement: 规则审阅备注、跨会话待审与审阅记录导出

规则弹层 MUST 提供审阅备注输入并随确认/驳回提交与持久化；审阅记录 MUST 显示备注。
确认状态 MUST 显示为「已确认（待发布）」并明确未发布未生效；任何导出 MUST NOT 声称已生效。
工具栏 MUST 提供审阅记录复制，生成当前范围的 Markdown 审阅记录（待确认 / 已确认（待发布，未生效）/ 已驳回分组）。

#### Scenario: 备注持久化与审阅记录导出

- **WHEN** 用户填写备注并确认规则，刷新后复制审阅记录
- **THEN** 审阅备注仍在且剪贴板审阅记录包含该备注、审阅人/时间与“不代表已生效”声明
