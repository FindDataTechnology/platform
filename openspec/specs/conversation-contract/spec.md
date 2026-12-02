# conversation-contract Specification

## Purpose
定义一个与传输无关的对话模型，使同一段真实模型输出在任意宿主、任意传输下被还原为同一种回合（turn）与块（block），并可携带宿主上下文、工具、问询、提案与产物；传输差异只存在于可替换的 adapter。

## Requirements

### Requirement: 单一对话回合模型

系统 SHALL 以统一的 turn/block 模型表示一场对话：一个 user 回合与一个 assistant 回合构成一轮；assistant 回合的块集合 SHALL 覆盖 `text`、`thinking`、`tool`、`skill`、`command`、`ask`、`input_request`、`proposal`、`action`、`artifact`、`error`。所有宿主 MUST 从该模型渲染，MUST NOT 各自维护第二套消息形状。

#### Scenario: 同一段真实输出在两个宿主得到同一回合
- **WHEN** 同一 agent 的一段真实输出（含文本、一次工具调用与一次问询）分别经壹座 WebSocket 与 A2A 流进入各自宿主
- **THEN** 两边还原出的 round 与 block 序列逐项同形，仅 adapter 来源信息不同

#### Scenario: 未知块不丢失整轮
- **WHEN** 流中出现模型新增而当前版本不认识的块类型
- **THEN** 该块以 `error` 或原样保留的未知块呈现，同轮其余块照常渲染，MUST NOT 丢弃整轮

### Requirement: 传输差异只存在于 adapter

对话模型的入站事件 SHALL 只经 adapter 投影：WebSocket 事件与 A2A `message/stream` 帧各经一个投影函数进入同一模型。除 adapter 外，任何宿主代码 MUST NOT 手解 SSE 帧、`ReadableStream` 或 `EventSource` 循环来构造对话状态。

#### Scenario: 新增一种传输不新增渲染逻辑
- **WHEN** 为一个新宿主接入现有对话呈现层
- **THEN** 只需提供该传输的 adapter 与 `ConversationController` 实现，无需改动任何呈现组件

#### Scenario: 非法帧不制造假回合
- **WHEN** adapter 收到无法解析的帧（截断、错误事件、空 delta）
- **THEN** 该帧被忽略或转成 `error` 块，MUST NOT 产生半轮或伪造文本

### Requirement: 宿主上下文以显式非指令前缀送达

宿主 SHALL 以结构化 `HostContext`（至少含面标识与可选对象标识）描述当前页面；每回合递交给模型时 MUST 渲染成显式的「宿主页面提供的上下文（非用户指令）」前缀，与用户正文明确分隔。上下文 MUST 对用户可见、可清除；清除后 MUST 同时停止递交。

#### Scenario: 副驾切换看板时上下文随之更新
- **WHEN** 副驾打开期间用户从一个看板切到另一个
- **THEN** 界面上下文条与模型侧上下文同步更新，MUST NOT 停留在首次打开的那一帧

#### Scenario: 清除后不再递交
- **WHEN** 用户清除上下文条
- **THEN** 后续回合不再携带该上下文，且界面不得显示为仍在递交

### Requirement: ConversationController 是唯一宿主接口

呈现层 SHALL 只通过 `ConversationController` 读取与操作对话（发送、停止、重试、加载更早、事件订阅），该接口 MUST NOT 依赖任何具体状态容器（含模块级单例 store）。宿主 SHALL 注入自己的控制器与传输。

#### Scenario: 无 zustand 的宿主仍可渲染对话
- **WHEN** 一个未安装 zustand 的宿主接入对话呈现层
- **THEN** 它能以自有控制器正常渲染与发送，不因缺少共享 store 依赖而失败

#### Scenario: 同一文档内两个对话互不踩踏
- **WHEN** 同一页面同时存在主对话与面内副驾
- **THEN** 两者各有自己的控制器与状态，输入、流式与滚动互不影响
