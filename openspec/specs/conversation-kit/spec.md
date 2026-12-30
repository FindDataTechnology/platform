# conversation-kit Specification

## Purpose
定义家族共享的对话呈现层：同一套消息气泡、流式状态、工具/问询/提案卡、欢迎态与 Markdown 渲染，经三种挂载壳（整页、面内副驾、访客嵌入）服务所有宿主；宿主只注入主题、文案、身份与导航，不再手写对话 UI。

## Requirements

### Requirement: 对话面共用同一呈现套件

所有 AI 对话面（壹座主对话、面内副驾、智语对话与访客嵌入、萬星站内对话与嵌入件、站外副驾）SHALL 使用同一份对话呈现套件渲染回合、气泡、composer、欢迎态与活动块。宿主 MUST NOT 另行手写消息气泡、流式指示、问询卡或 Markdown 渲染。

#### Scenario: 同一 agent 在三个宿主渲染同形回合
- **WHEN** 同一 agent 的同一条回复分别在壹座、萬星站内对话与萬星嵌入件显示
- **THEN** 气泡结构、间距、字号、活动块与问询卡的 DOM 契约一致，仅强调色与宿主特有的额度/身份栏不同

#### Scenario: 新宿主不新画控件
- **WHEN** 新增一个对话宿主
- **THEN** 它通过注入壳参数与主题接入既有套件，MUST NOT 新增第二套气泡或 composer 实现

### Requirement: 三种挂载壳只差外壳

对话 SHALL 只以三种壳呈现：`page`（整页，带侧栏与会话头）、`dock`（面内浮层，带上下文条、可缩放、预设注入）、`embed`（访客/站外，带身份与额度条）。三种壳 MUST 复用同一会话头以下的呈现层；壳之间 MUST NOT 出现同一语义的两种视觉（例如同一条问询在两种壳里呈现为不同结构）。

#### Scenario: 同一条问询在站内与嵌入件同形
- **WHEN** 同一条 ask 回合先后在站内对话与嵌入件出现
- **THEN** 两处呈现相同的问询卡结构与已解出的摘要形态

#### Scenario: 副驾不遮挡导航
- **WHEN** 以 `dock` 壳打开面内副驾
- **THEN** 面板让开宿主主导航；收起态 MUST NOT 拦截宿主页面点击

### Requirement: 统一的流式与活动呈现

对话 SHALL 以活动组（activity group）聚合连续的思考与工具块，并在流式期间显示明确的进行中指示；发送控件 SHALL 在流式期间原地变为停止控件。所有宿主 MUST 使用同一指示语义，MUST NOT 仅以按钮文案差异表示「回复中」。

#### Scenario: 工具调用在流式期间可见
- **WHEN** agent 在一个回合中调用工具
- **THEN** 工具块在对话内可见，运行中/完成/失败三态以状态色与文字同时表达

#### Scenario: 停止是即时且局部的
- **WHEN** 用户在流式中点击停止
- **THEN** 当前回合在该位置终结并标注中断，MUST NOT 伪装成已完成的回答

### Requirement: 单一 Markdown 与富内容渲染

对话中的助手内容 SHALL 经唯一 Markdown 渲染器输出，支持代码高亮、图表 fence 与安全链接白名单；宿主 MUST NOT 各自实现第二套 Markdown 或直接注入未消毒 HTML。

#### Scenario: 图表 fence 升级为图表
- **WHEN** 完整到达一个合法的图表 fence
- **THEN** 它渲染为图表；半截或非法内容回退为普通代码块，且不抛错

#### Scenario: 危险链接不成为可点击目标
- **WHEN** 内容包含非 http(s)/mailto 的链接协议
- **THEN** 它不被渲染为可执行链接

### Requirement: 主题由宿主注入且只有一种机制

对话套件 SHALL 以语义 token 取色（至少含表面、正文、边框与对话强调色），宿主通过注入 token 值决定品牌色。暗色 SHALL 只由 `color-scheme` / `prefers-color-scheme` 或宿主显式主题决定，MUST NOT 由对话 URL 参数或组件内局部开关另行决定。

#### Scenario: 萬星保留印章红而结构一致
- **WHEN** 萬星宿主注入印章红作为对话强调色
- **THEN** 用户气泡、焦点与运行中工具使用该色，结构与壹座完全一致

#### Scenario: 嵌入件不另起暗色机制
- **WHEN** 宿主处于暗色
- **THEN** 嵌入对话随宿主/系统呈现暗色，MUST NOT 需要额外 URL 参数

### Requirement: 共享套件单一发布来源与版本锁

对话套件 SHALL 只有一个发布源（公开 npm 包）；宿主以普通依赖引入并以 lockfile 锁定版本，MUST NOT 在树内保存实现副本或就地修改。升级 SHALL 以版本号变更体现，并随 lockfile 一起提交。

#### Scenario: 宿主消费发布版本
- **WHEN** 一个宿主接入对话套件
- **THEN** 它声明依赖并锁定版本；树内没有套件实现副本

#### Scenario: 升级可回滚
- **WHEN** 套件发布新版本
- **THEN** 宿主通过改版本号 + lockfile 升级，回滚即改回版本号，无需人工同步文件
