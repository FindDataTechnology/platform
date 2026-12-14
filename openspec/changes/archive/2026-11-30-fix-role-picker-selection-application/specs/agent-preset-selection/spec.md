# Spec Delta

## MODIFIED Requirements

### Requirement: 统一的「与谁对话」选人面

壹座 SHALL 以**单一**选人控件承载会话的人格选择（「与谁对话」），取代此前
的双入口（欢迎态「模式」下拉 + 输入框 ⋯ 菜单「智能体」区）。该控件：

- **数据源**：以 agent roster 为主源（自带 `packId` / `customPreset` /
  `clusterId` 元数据与聚焦徽章），preset roster 仅贡献组合模式条目（经
  默认过滤后通常只剩「标准」）。同一功能集角色在两个 roster 中都有物化
  条目时 SHALL 只渲染一次（以 agent roster 条目为准，按 agent id 或
  packId 关联去重）。
- **呈现**：欢迎态与会话内渲染同一控件；条目按「标准助手 / 功能集角色
  （按功能集分组）/ 我的专家」分组；带集群元数据的功能集 SHALL 呈现
  「整组载入」条目——选中即按既有动态集群路径绑定会话
  （`POST /api/clusters/dynamic` `bindToSession`）并切到该集群的 lead
  角色，MUST NOT 在界面承诺多角色同时在线（运行时一次只承载一个人格）。
- **切换语义**：助手（人格）切换走既有 `set_agent` 契约（本地包角色 =
  preset 切换并重启 runtime，pending 语义与 `pendingConfig` 沿用；流式
  中拒绝）；组合模式（标准）切换沿用 `set_preset` 契约，且仅在会话未产
  生回合时可用（dsh 约束）。既有 `agent-preset-picker` 相关
  `data-testid` 契约 SHALL 由合并控件承接保留。
- **选择的落点**：欢迎态选中的角色 SHALL 决定**下一个新建会话**的人格；
  新建会话、页面导航、发送首条消息三条路径 MUST NOT 把该选择重置为
  「标准」。控件的显示名与会话头部的人格标签 SHALL 同源同值。
- **首条消息的落点**：当前没有活动会话时，发送首条消息 SHALL 新建会话；
  MUST NOT 复用「最近一个会话」。已有回合的会话只接受显式切换。

会话头部 SHALL 将运行中人格显示为只读标签（沿用现行 read-only chrome
契约），其文案与选人控件同名（「与谁对话」口径），MUST NOT 成为第二套
词汇。

#### Scenario: 同一功能集角色只出现一次

- **WHEN** 功能集「柏讯，投研三镜头」已安装，其角色在 preset roster 与
  agent roster 中均有物化条目
- **THEN** 选人控件中该角色只渲染一行，来自 agent roster，带聚焦徽章

#### Scenario: 会话中途换助手

- **WHEN** 用户在一个已有回合的会话中打开「与谁对话」并选择另一功能集角色
- **THEN** 客户端发送 `set_agent`，控件显示 pending，直到 `agent_changed`
  广播到达
- **AND** 运行时拒绝（流式中）时控件保持原值并显性报错

#### Scenario: 整组载入

- **WHEN** 用户在选人控件中选择带集群元数据的功能集的「整组载入」条目
- **THEN** 客户端按既有动态集群路径绑定会话并切换到 lead 角色
- **AND** 控件与头部显示 lead 角色名，不显示多角色同时在线的暗示

#### Scenario: 无可选人时不渲染

- **WHEN** 部署只有一个内置助手且无功能集、无自建专家
- **THEN** 选人控件 SHALL 不渲染（而非渲染一个不可改的单值控件）

#### Scenario: 欢迎态的选择在新建会话后仍然生效

- **WHEN** 用户在欢迎态选中「柏讯 · 自适应轮动助手」，随后点「+ 新建」并发送首条消息
- **THEN** 新会话的人格是该角色（头部显示同名标签）
- **AND** 控件 MUST NOT 回到「标准模式」
- **AND** 首条消息 MUST NOT 落进任何既有会话

#### Scenario: 控件与头部同源

- **WHEN** 一次会话进行中查看选人控件与会话头部
- **THEN** 两者显示同一个角色名
- **AND** 出现「控件=功能集角色、头部=FD 助手」的差异视为缺陷

#### Scenario: 重连后的选择不静默丢失

- **WHEN** WebSocket 断线重连
- **THEN** 已选的模型与人格 SHALL 恢复
- **AND** 无法恢复时，发送 MUST 被阻断并提示重选，不得以「未选择」发送
