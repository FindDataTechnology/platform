# agent-preset-selection Specification

## Purpose
User-facing selection of the dsh agent preset (composition mode) a new chat
session runs as. The server exposes the roster — the four shipped modes plus
user-authored presets, each with trust and broken marks — over the WebSocket,
applies a pick by restarting the dsh runtime with the preset in `initialize`
(next session only, never mid-session), persists it as a user preference, and
shows the running session's preset as read-only header chrome.

## Requirements

### Requirement: The chat surface offers the dsh agent preset roster

The server SHALL expose the dsh agent preset roster (the four shipped modes
`standard` / `code` / `minimal` / `cordis` plus any user presets discovered
under the dsh user preset root, and the pack-materialized local persona
presets) to the web client. Each roster entry SHALL carry a stable `id`, a
display `name`, a `description`, a `trust` mark (`system` or `user`), and a
`broken` flag with reason when the preset cannot compose a session. Rows the
roster marks `broken` SHALL be visible but not selectable.

The web app SHALL present the roster through the unified assistant selector
「与谁对话」 (openspec: agent-preset-selection, 统一的「与谁对话」选人面)
rather than a composition-mode-only picker. In that selector the shipped
composition modes other than `standard` (`code` / `minimal` / `cordis`) SHALL
be hidden by default — they are runtime-composition choices, not conversation
partners, and SHALL remain reachable to the user only through layout-level
opt-in (a resolved-layout predicate), never removed from the roster itself.
User-authored presets SHALL be listed with their distinct user mark.

#### Scenario: roster rendered on the welcome state

- **WHEN** an authenticated client opens the chat with no active turn and the
  runtime is ready
- **THEN** the unified assistant selector SHALL render listing the standard
  mode, user presets (marked), installed pack roles, and cluster group entries
- **AND** the shipped `code` / `minimal` / `cordis` modes SHALL NOT be listed
  unless a resolved-layout predicate opts them in
- **AND** the currently selected assistant SHALL be visually marked

#### Scenario: broken preset is shown but disabled

- **WHEN** the roster contains a preset whose composition is missing or
  unloadable
- **THEN** its row SHALL render with a failure indication and the reported
  reason and SHALL be disabled for selection

#### Scenario: deployment without a roster

- **WHEN** the runtime composes no agent-presets roster and no agent roster
- **THEN** the selector SHALL render nothing (no error, no blocking of chat)

### Requirement: Selecting a preset applies to the next session only

A preset choice is fixed when a session is created; dsh refuses to recompose a session that has produced turns. The server SHALL apply a selected preset by **parking it for the next blank session through the runtime's per-session preset method**, and when the runtime composes per-session skills it SHALL deliver the target persona's skills as a **scope-local layer** of that preset's standing mount — so a parked persona carries its own skills, never another persona's. The server SHALL respawn the runtime with the preset in the fresh handshake only as a fallback when the runtime cannot compose a per-session skill scope. In every case the selection applies to the **next** session only and never recomposes a session that already has turns. The server SHALL reject a preset switch while a turn is streaming, reject an unknown or broken preset id with an `error` sent only to the requesting client, and persist the choice so a server restart keeps it.

#### Scenario: pick a mode from the welcome state
- **WHEN** the user selects a different preset in the picker while no turn is streaming and the runtime composes per-session skills
- **THEN** the server SHALL persist the choice, park it for the next blank session (delivering that persona's skills as its own scope), and broadcast `current_preset` — without respawning the runtime
- **AND** the composer SHALL show the same pending-configuration block it shows for a model switch

#### Scenario: persona carries its own skills, not the previous one's
- **WHEN** a persona is parked and the next blank session is created
- **THEN** that session SHALL see only the parked persona's skills, and MUST NOT see skills scoped to a different persona

#### Scenario: runtime without per-session skills falls back to restart
- **WHEN** the runtime cannot compose a per-session skill scope
- **THEN** the pick SHALL be applied via the restart path with the preset in the fresh handshake
- **AND** no session SHALL be composed with another persona's skills

#### Scenario: pick rejected while streaming
- **WHEN** a `set_preset` message arrives while the agent is responding
- **THEN** the server SHALL leave the current preset unchanged and answer an error

#### Scenario: existing sessions keep their preset
- **WHEN** the user opens a session created under another preset
- **THEN** that session SHALL keep the composition it started with; the picker is not offered mid-session

### Requirement: An active session shows its preset as a static label

Inside a non-blank session the header SHALL display the preset that session
runs as read-only chrome (`data-testid="agent-preset-label"`), never as a
live switch control. The label SHALL resolve the display name against the
roster and fall back to the preset id when the roster no longer supplies it.

#### Scenario: label reflects the running session
- **WHEN** a session is open
- **THEN** the header SHALL show that session's preset name (or the deployment
  default name when the session named none)
- **AND** interacting with the label SHALL NOT switch the running session's
  preset

### Requirement: WebSocket preset contract

The WebSocket protocol SHALL carry: server-to-client `presets`
(`{ presets, current }`) pushed on connect, ONCE THE RUNTIME BECOMES READY for
a client that connected while it was still initializing, AFTER every successful
preset switch, and after roster-invalidating restarts; `current_preset`
(`{ id }`) after a successful switch; and client-to-server `list_presets`
(roster fetch) and `set_preset` (`{ id }`). The request path and the push path
SHALL build the payload from one shared shape, so a hidden-role filter or a new
field cannot diverge between them.

#### Scenario: late-connecting client receives the roster
- **WHEN** a client connects after the runtime is ready
- **THEN** the connect-time sync SHALL include the current preset id and the
  client can obtain the full roster with `list_presets`

#### Scenario: preset-switch failure is visible
- **WHEN** the restart carrying the new preset fails
- **THEN** the server SHALL send an `error` to the requesting client and the
  previous preset SHALL remain reported as current

#### Scenario: a client connected during boot converges
- **WHEN** a client connects before the runtime is ready, so its `list_presets`
  is refused, and it stays connected
- **THEN** it SHALL receive a `presets` push with a non-empty roster once the
  runtime is ready, without issuing another request

#### Scenario: the roster is re-pushed after a switch
- **WHEN** any client switches preset successfully
- **THEN** every connected client SHALL receive a fresh `presets` payload

### Requirement: 统一的「与谁对话」选人面

壹座 SHALL 以**单一**选人控件承载会话的人格选择（「与谁对话」），取代此前
的双入口（欢迎态「模式」下拉 + 输入框 ⋯ 菜单「智能体」区）。该控件：

- **数据源**：以 agent roster 为主源（自带 `packId` / `customPreset` /
  `clusterId` 元数据与聚焦徽章），preset roster 仅贡献部署显式启用的组合
  模式条目。同一功能集角色在两个 roster 中都有物化条目时 SHALL 只渲染一
  次（以 agent roster 条目为准）。
- **不提供组合根**：`standard` 是组合根与启动兜底，不是对话对象，MUST NOT
  作为条目出现；用户实际对话的"全能力助手"是 roster 里的内置条目
  （`local`），以产品名呈现并带一句能力说明。组合模式（`code` /
  `minimal` / `cordis`）仅在部署显式启用时出现。
- **可检索**：名册 SHALL 提供搜索框，按显示名、id、功能集名匹配；无匹配时
  呈现显式空态，MUST NOT 呈现空白列表。
- **呈现**：欢迎态与会话内渲染同一控件；条目按「功能集角色（按功能集分组）
  / 我的专家 / 其他助手」分组；带集群元数据的功能集 SHALL 呈现「整组载入」
  条目——选中即按既有动态集群路径绑定会话
  （`POST /api/clusters/dynamic` `bindToSession`）并切到该集群的 lead
  角色，MUST NOT 在界面承诺多角色同时在线（运行时一次只承载一个人格）。
- **切换语义**：助手（人格）切换走既有 `set_agent` 契约；流式中拒绝。当目
  标人格需要重组合成（功能集角色 / 自建专家）且当前会话**已有回合**时，系
  统 SHALL 新建一个会话并在其中应用该选择——既有的旧会话 SHALL 保留且可打
  开——而 MUST NOT 以一个用户无法补救的报错收场。切换成功后报告的当前助手
  SHALL 跟随新人格，无需刷新。
- **选择的落点**：欢迎态选中的角色 SHALL 决定**下一个新建会话**的人格；
  新建会话、页面导航、发送首条消息三条路径 MUST NOT 把该选择重置。控件的
  显示名与会话头部的人格标签 SHALL 同源同值。
- **首条消息的落点**：当前没有活动会话时，发送首条消息 SHALL 新建会话；
  MUST NOT 复用「最近一个会话」。已有回合的会话只接受显式切换。

会话头部 SHALL 将运行中人格显示为只读标签（沿用现行 read-only chrome
契约），其文案与选人控件同名（「与谁对话」口径），MUST NOT 成为第二套
词汇。运行中的预设若已无对应条目（组合根 `standard`），标签 SHALL 解析为
内置全能力助手的本地化名称，MUST NOT 露出原始 id。

#### Scenario: 同一功能集角色只出现一次

- **WHEN** 功能集「柏讯，投研三镜头」已安装，其角色在 preset roster 与
  agent roster 中均有物化条目
- **THEN** 选人控件中该角色只渲染一行，来自 agent roster，带聚焦徽章

#### Scenario: 会话中途换助手

- **WHEN** 用户在一个已有回合的会话中打开「与谁对话」并选择另一功能集角色
- **THEN** 系统新建一个会话并在其中应用该角色，控件显示 pending，直到
  `agent_changed` 广播到达
- **AND** 旧会话保留在会话列表中且可打开
- **AND** 运行时拒绝（流式中）时控件保持原值并显性报错

#### Scenario: 整组载入

- **WHEN** 用户在选人控件中选择带集群元数据的功能集的「整组载入」条目
- **THEN** 客户端按既有动态集群路径绑定会话并切换到 lead 角色
- **AND** 控件与头部显示 lead 角色名，不显示多角色同时在线的暗示

#### Scenario: 无可选人时不渲染

- **WHEN** 部署的 agent roster 没有任何可选择的对象（只有一个默认助手，且
  无功能集、无自建专家、无启用的组合模式）
- **THEN** 选人控件 SHALL 不渲染（而非渲染一个不可改的单值控件）

#### Scenario: 欢迎态的选择在新建会话后仍然生效

- **WHEN** 用户在欢迎态选中「柏讯 · 自适应轮动助手」，随后点「+ 新建」并发送首条消息
- **THEN** 新会话的人格是该角色（头部显示同名标签）
- **AND** 控件 MUST NOT 回到平台默认助手或重置为空
- **AND** 首条消息 MUST NOT 落进任何既有会话

#### Scenario: 控件与头部同源

- **WHEN** 一次会话进行中查看选人控件与会话头部
- **THEN** 两者显示同一个角色名
- **AND** 出现「控件=功能集角色、头部=FD 助手」的差异视为缺陷

#### Scenario: 重连后的选择不静默丢失

- **WHEN** WebSocket 断线重连
- **THEN** 已选的模型与人格 SHALL 恢复
- **AND** 无法恢复时，发送 MUST 被阻断并提示重选，不得以「未选择」发送

#### Scenario: 组合根不出现在选人面

- **WHEN** 用户打开「与谁对话」
- **THEN** 没有条目的 preset id 是 `standard`
- **AND** 内置全能力助手条目可见，并以产品名（而非运行时 id）呈现

#### Scenario: 搜索缩小名册

- **WHEN** 用户输入一个能匹配某个角色名或功能集名的词
- **THEN** 只渲染匹配条目，分组结构不变

### Requirement: 部署可指定主理人为解析默认人格

部署 SHALL 有一个**内置主理人**作为无显式选择时的解析默认人格：免安装、
稳定 id、显式声明的只读 + 起草工具面。解析顺序 SHALL 为：用户的显式选择 →
已安装的 `team-steward` 功能集 → 内置主理人 → `standard`（组合根，最后兜
底）。"显式选择"只由用户亲手切换产生（记录显式标记），或由持久化值不等于
`standard` 推定；因此此前自动写入的 `standard` SHALL 被迁移一次，而用户真
正选过的 `standard` MUST NOT 被迁移。解析结果 SHALL 以一行日志记录所由来
源。主理人 SHALL 与其它人格一样出现在「与谁对话」选人面，不得因成为默认而
从选人面消失或不可改选。部署 SHALL 能以 `FIRST_AGENT=standard|off` 关闭该
默认解析，行为与此前逐项一致。默认解析只决定"无人显式选谁时是谁"，MUST NOT
改变「切换只对下一个空会话生效、进行中会话不重组」的既有契约。

#### Scenario: 启用后新空会话默认是主理人

- **WHEN** 部署未关闭主理人默认解析、主理人可组合，用户新建一个空会话且未显式选人
- **THEN** 该会话人格为主理人（已装功能集优先于内置），头部标签与选人控件显示同一名称

#### Scenario: 未启用回落标准

- **WHEN** 部署以 `FIRST_AGENT=standard`（或 `off`）关闭主理人默认解析
- **THEN** 无显式选择的新会话解析为 `standard`，与此前行为逐项一致

#### Scenario: 主理人不可组合时诚实回落

- **WHEN** 默认解析启用但主理人预设因缺件不可组合
- **THEN** 默认回落到 `standard`，且选人面对该主理人条目如实标注不可用原因，MUST NOT 静默选中一个坏预设

#### Scenario: 默认不改既有切换契约

- **WHEN** 一个已有回合的会话存在时用户切到另一人格
- **THEN** 仍走既有 `set_agent`/`set_preset` 契约，进行中会话不被热改（重组合成的切换落到新建的会话）

#### Scenario: 用户显式选过的默认不被迁移

- **WHEN** 用户亲手选择了平台默认助手（显式标记存在），随后重启
- **THEN** 解析结果仍是平台默认助手，MUST NOT 被迁回主理人
