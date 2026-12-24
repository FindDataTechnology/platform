# Delta: conversation-kit

## ADDED Requirements

### Requirement: @ 角色选择器与原子 chip

对话 Composer SHALL 提供 `@` 角色选择器：在词首键入 `@` 弹出候选，支持 ↑↓ 选择、Enter 选中、Esc 关闭且不清空草稿、输入字符过滤。`@` 选择器与既有 `/` 斜杠命令选择器 MUST 互斥（输入 `/` 只弹命令，词首 `@` 才弹角色；`a@b` 中间态不弹选择器）。已选角色 SHALL 渲染为原子 chip（退格一次删一个），发送载荷带结构化 mentions（见 conversation-role-mentions），不是裸文本。

#### Scenario: 键盘可选可关

- **WHEN** 用户在输入框词首键入 `@` 打开角色选择器
- **THEN** ↑↓ 移动高亮、Enter 选中、Esc 关闭且草稿保留、继续输入字符可过滤候选

#### Scenario: 与 / 命令互斥且不误触发

- **WHEN** 用户输入 `/` 或输入 `name@example`
- **THEN** 输入 `/` 只弹斜杠命令选择器；`name@example` 的中间态不弹角色选择器

#### Scenario: 已选角色是原子 chip

- **WHEN** 用户已选中 1..N 个角色并编辑草稿
- **THEN** 每个角色显示为一个原子 chip，退格一次删一个 chip；发送载荷的 mentions 与 chips 一致

### Requirement: 回合细节统一呈现

对话面 SHALL 在回合头部统一呈现署名（角色 · 模型 · harness）、时间、状态（streaming/done/error/interrupted）与 token 脚注；历史回载与实时回合同构渲染（同一组件、同一结构），不得两套。

#### Scenario: 历史回载与实时同构

- **WHEN** 同一回合分别在实时流式期间与刷新回载后渲染
- **THEN** 回合头部的署名、状态与 usage 脚注来自同一组件且结构一致，仅流式态差异

#### Scenario: 状态可辨

- **WHEN** 回合处于 streaming、done、error 或 interrupted
- **THEN** 回合头部显示对应状态标记，不混淆（error 不显示成 done）

### Requirement: facet 与壹座单一真源与同快照同构

facet 与壹座的对话面（转录、Composer、@ 选择器、多角色回答卡、token 详情）SHALL 来自同一 `web/src/components/chat-kit` 源（facet 经 `@` alias 消费），MUST NOT 存在第二份 fork 的对话组件副本或直引 `@finddatatechnology/chat-kit` 的副本组件；`scripts/check-chat-kit-single-source.mjs` SHALL 对违反者非零退出。同一份对话快照在两宿主渲染 SHALL 结构、可访问名、署名 badge、usage 脚注逐字段一致（主题 token 除外）。facet SHALL 具备完整对话入口（新会话 / 历史会话 / 与壹座同口径失败态）。

#### Scenario: 单一真源静态闸能红

- **WHEN** 在 facet/web/src 新增一份 AssistantTurn/Composer 的本地副本，或直接 import `@finddatatechnology/chat-kit` 的副本组件
- **THEN** `node scripts/check-chat-kit-single-source.mjs` 退出非 0 并点名违规文件

#### Scenario: 同快照同构渲染

- **WHEN** 将同一份对话快照（含多角色回合与 usage）分别在 facet 与壹座渲染
- **THEN** 轮次卡结构、可访问名、署名 badge、usage 脚注逐字段一致（主题 token 除外）

#### Scenario: facet 有完整对话入口

- **WHEN** 打开 facet web 进入对话（新会话或历史会话）
- **THEN** 具备发消息、流式回答、角色 @、多角色 fan-out 卡与 token 详情；未登录或无 provider 时给出与壹座同口径的失败态，不白屏