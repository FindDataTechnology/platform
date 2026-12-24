# outcomes-consume-loop Specification

## Purpose
TBD - created by archiving change facet-outcomes-consume-loop. Update Purpose after archive.

## Requirements

### Requirement: 高价值产出优先，代码与资产默认折叠为实现细节

`#/chat` 产出视图 MUST 将 `document` / `dashboard` / `rule` / `rule_change` / `verification` / `memory` 作为主区类型；
`code` / `asset` MUST 默认收进可折叠的「实现细节」区（`acp-outcome-details-toggle`），不占用主区卡片列表；
类型筛选 MUST 仍可直接筛出代码/资产；仅含代码/资产的会话 MUST NOT 显示“还没有结构化产出”的空态，而 MUST 提示只有实现细节并可展开。

#### Scenario: 重构产生大量代码改动时不淹没主区

- **WHEN** 会话同时产生 1 个文档、1 个看板、1 个规则变更、2 个验证、1 个记忆和 3 个代码/资产改动
- **THEN** 默认主区只显示 6 张高价值产出卡，并显示「实现细节（3）」折叠条；展开后显示 3 张代码/资产卡

#### Scenario: 只有代码改动的会话

- **WHEN** 会话只产生代码改动
- **THEN** 不显示空态“还没有结构化产出”，而显示仅实现细节说明与可展开的代码卡

### Requirement: 规则变更可查看 diff 并确认或驳回，状态持久化

规则/规则变更卡片 MUST 提供查看变更 diff 的入口；确认 / 驳回 / 重新打开 MUST 通过 `POST /api/acp-chat/outcomes/rule-review` 写入 `<dataRoot>/acp-chat/rule-reviews.json`；
`GET /api/acp-chat/outcomes` MUST 读取该台账，把最新 occurrence 状态映射为 `confirmed` / `rejected` / `pending_confirmation` 并附 `review`。
界面 MUST NOT 把确认显示为“已自动生效”；同一路径产生更新 occurrence 且无 review 时状态 MUST 回到 `pending_confirmation`。

#### Scenario: 确认规则变更并刷新仍在

- **WHEN** 用户在规则变更卡片点「查看变更」看到 diff，然后点确认
- **THEN** 卡片状态变为「已确认」并显示“已记录人工确认，不会自动生效”类说明；刷新页面后状态仍为「已确认」

#### Scenario: 驳回与重新打开

- **WHEN** 用户对已确认规则点驳回再点重新打开
- **THEN** 状态依次变为「已驳回」与「待确认」

#### Scenario: 后续新改动回到待确认

- **WHEN** 同一规则路径在后续回合产生新的未确认 occurrence
- **THEN** 该产出物状态为 `pending_confirmation`，不沿用旧确认

### Requirement: 文档产出可在面板内预览 Markdown

文档卡片 MUST 提供「预览」入口；打开后 MUST 通过工作区文件接口读取当前 cwd 对应路径并用 Markdown 渲染；文件不存在、不可读或非文本 MUST 显示明确错误，不伪造内容。

#### Scenario: 预览最新文档

- **WHEN** 用户点击文档产出卡的「预览」
- **THEN** 面板内弹层显示当前文件的最新 Markdown 标题与正文

### Requirement: 看板产出可在面板内安全预览

看板卡片 MUST 提供「查看看板」入口；HTML MUST 在 sandbox iframe（`allow-scripts`，不得含 `allow-same-origin`）中渲染；
JSON MUST 以格式化文本展示；其它可读文本原样展示；读取失败 MUST 显示错误。

#### Scenario: 查看看板数据

- **WHEN** 用户点击看板产出卡的「查看看板」
- **THEN** 面板内弹层展示该看板文件的可读内容，控制台无报错

### Requirement: 验证产出可查看证据并一键重跑

验证卡片 MUST 展示命令与上次记录证据；存在命令时 MUST 提供「重跑验证」入口；
点击后 MUST 在当前 cwd 通过现有 `workspace/exec` SSE 执行命令并实时展示输出、退出码与耗时；关闭弹层 MUST 取消进行中的执行。

#### Scenario: 重跑验证成功

- **WHEN** 用户点击带命令的验证卡的「重跑验证」
- **THEN** 弹层显示命令、实时输出、退出码 0 与耗时，结束后状态显示成功
