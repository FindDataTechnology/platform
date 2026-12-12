# conversation-fork-replay Specification

## Purpose
定义对话轮的 fork 与编辑式重放契约：任意一轮可派生新会话（原会话不动、历史前缀继承、lineage 落账），派生轮的输入可编辑后重跑，新结果与原结果可对照切换；两宿主共用同一组件实现。

## Requirements

### Requirement: 任意轮可 fork

系统 SHALL 支持对会话内任意一轮发起 fork：新会话以该轮**之前**的历史为前缀，原会话 MUST NOT 被修改。fork 结果 SHALL 在会话记录上落 lineage（`forkedFrom: {sessionId, turnId}`），且 fork MUST NOT 改变原会话或来源 agent 的官方状态。

#### Scenario: fork 生成前缀会话

- **WHEN** 用户对会话 S 的第 3 轮发起 fork
- **THEN** 新会话 S' 包含 S 的前 2 轮作为历史前缀；S 保持不变；S' 的 lineage 记录 `{sessionId: S, turnId: 第3轮}`

#### Scenario: fork 不 confer official

- **WHEN** 用户 fork 一个官方 agent 的会话
- **THEN** 新会话与来源 agent 的 official 状态无关（沿用 agent-fork-lineage 纪律）

### Requirement: fork 轮可编辑并重跑

fork 后 SHALL 把被 fork 轮的 user 输入送入编辑器（预填），用户修改后重跑；重跑 MUST 从被 fork 轮的位置继续（之前的上下文已在前缀中），MUST NOT 重放前缀轮的模型调用。

#### Scenario: 编辑后重跑

- **WHEN** fork 第 3 轮，用户把该轮输入改成新措辞并提交
- **THEN** 新会话从第 3 轮开始生成回复；前缀 2 轮不重新请求模型

#### Scenario: 空编辑等值重跑

- **WHEN** 用户 fork 后不修改直接提交
- **THEN** 行为等同「用同一输入再问一次」，允许（不需要特殊处理）

### Requirement: 原/新版对照

被 fork 轮的原始 assistant 回复与新生成结果 SHALL 可以对照查看：UI 提供「原版本 / 新版本」切换（或并排），MUST NOT 覆盖原始版本的存储。

#### Scenario: 切换对照

- **WHEN** 用户在 fork 会话中查看被重跑的轮
- **THEN** 可在原回复与新回复间切换；原回复内容逐字可还原

### Requirement: kernel 层 fork 契约

facet kernel session 层 SHALL 提供 `forkSession(sessionId, fromTurnId)`：返回新 session 句柄，输入历史前缀与 lineage；宿主适配器（dsh 等）SHALL 实现该契约，无法实现历史注入的适配器 MUST 明确报不支持（fail closed），MUST NOT 静默降级为「新空会话」。

#### Scenario: 适配器不支持时明确报错

- **WHEN** 某 harness 适配器无法注入历史前缀
- **THEN** `forkSession` 返回结构化「不支持」错误；MUST NOT 返回一个丢了前缀的空会话

#### Scenario: 支持时前缀完整

- **WHEN** 适配器支持历史注入
- **THEN** 新 session 的 context 含前缀各轮（可被首个生成验证）

### Requirement: 两宿主共用组件

fork 入口（轮级 hover/菜单）与对照切换 SHALL 以 chat-kit 共享组件实现（不绑定路由/状态容器），壹座与 facet 两宿主引用同一实现；宿主差异仅经 props 注入。

#### Scenario: 两宿主同实现

- **WHEN** 检查两宿主的 fork 入口组件
- **THEN** 引用同一 chat-kit 组件；宿主不复制实现

#### Scenario: 无路由宿主可渲染

- **WHEN** chat-kit 的 fork 组件在无 Router 上下文宿主渲染
- **THEN** 正常渲染，宿主能力经 props 注入（缺省降级无动作）

### Requirement: lineage 在读面可见

fork 出的会话 SHALL 在会话列表与对话头显示其来源（「来自 <会话名> 第 N 轮」）；MUST NOT 把 fork 会话呈现为独立原创会话。

#### Scenario: 列表显示来源

- **WHEN** 会话列表含一个 fork 会话
- **THEN** 该行显示来源链；点来源可跳回原会话对应轮
