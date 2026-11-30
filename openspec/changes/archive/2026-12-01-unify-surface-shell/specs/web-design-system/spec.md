## ADDED Requirements

### Requirement: 列表与表单型工作面 SHALL 经共享壳层渲染页头

壹座的列表与表单型工作页 SHALL 经共享壳层 `PageShell` 的默认变体渲染页头与标题；页面 MUST NOT 自行书写游离的 `<h1>` 字号/间距或 `mx-auto max-w-* p-6` 式自铺外壳。壳层 SHALL 透传 `data-testid`（含 `titleTestId`），迁移 MUST NOT 改名或删除既有 e2e 锚点。

画布型面（主对话、房间、工作室、舰队等）**不在本条强制范围**：它们各自持有连贯的自定义画布 chrome（可编辑标题、单菜单、状态条），强行套列表骨架会产生布局回归（见 design D7）。壳层另提供 `full-bleed` 变体供这类面在需要时共享 chrome。

#### Scenario: 列表型面走默认骨架

- WHEN 一个取数列表面（如模型、系统状态、追踪）渲染
- THEN 其标题来自壳层的统一标题位，主动作位在其右侧，过滤/次级控件位于页头之下而非之上

#### Scenario: 不留游离页头

- WHEN 在 `web/src/pages` 检索列表/表单型面的裸标题字号类
- THEN 这些面不存在绕过壳层手写页头的实现

### Requirement: 共享壳层 SHALL 提供 full-bleed 画布变体

共享壳层 SHALL 提供 `full-bleed` 变体：一行窄头（可选返回、标题、副标题/状态、右侧动作）叠加一个**不内建滚动**的 `flex-1 min-h-0` 内容槽。采用该变体的面 MAY 由其内容槽自己掌管滚动与多栏，壳层 MUST NOT 强加滚动容器或双滚动条。

#### Scenario: 内容槽不抢滚动

- WHEN 一个面采用 `full-bleed` 变体且其内容自带内层滚动
- THEN 壳层内容槽不产生第二个滚动区，内层滚动行为不变

### Requirement: 壳层渲染的标题刻度 SHALL 唯一

经壳层渲染的页头，其标题、分区标题、micro-label SHALL 各取壳层内钉死的一档（标题 `text-xl`、分区标题 `text-sm` 弱色、micro-label `text-[11px]` 大写扩字距）。字号 MUST NOT 是页面的自由量——页面经壳层只提供内容，不提供字号档位。

#### Scenario: 两页同刻度

- WHEN 任意两个经壳层渲染的工作面的页头标题被并排检查
- THEN 二者字号、字重、行高一致，取自同一档

### Requirement: 经壳层渲染的取数面 SHALL 三态齐备

每个经壳层渲染的取数面在加载、无数据、出错时 SHALL 经 `StatesKit` 渲染同形骨架、解释性空态（带下一步）、与可重试错误态；MUST NOT 长时间空白、裸「无数据」文案，或懒载 `fallback={null}`。

#### Scenario: 加载同形

- WHEN 该面正在取数
- THEN 渲染与真实内容同形的 Skeleton，而非空白或 null

#### Scenario: 空态给出路

- WHEN 该面数据为空
- THEN 呈现原因说明与可执行下一步，而非裸「无数据」

#### Scenario: 错误可重试

- WHEN 该面取数失败
- THEN 呈现错误说明与重试控制，且不清空整个视图
