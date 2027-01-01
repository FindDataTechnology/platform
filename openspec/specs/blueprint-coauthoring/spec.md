# blueprint-coauthoring Specification

## Purpose
定义产品蓝图的人机共创协议：复用 conversational-build 既有语法（多轮结构化草稿 + 人确认是唯一写门 + 可追溯来源），三条进入通道（共创对话 / 人直接编辑 / agent 提议），以及管理 dashboard 的消费契约（必须用 facet-components 范式件）。

## Requirements

### Requirement: 共创复用既有构建语法

蓝图的创建与修订 SHALL 走既有 `conversational-build` 语法：多轮对话、每轮产出可逐字段评审的结构化草稿、人「采用」是唯一写门、逐字段接受/跳过（跳过保原值）、产物带可追溯来源。MUST NOT 为蓝图另造一套对话语法或采用门。

#### Scenario: 采用门生效

- **WHEN** AI 在某轮建议把 `so_that` 改为更强的一句
- **THEN** 不采用前蓝图文件不变；采用后仅该字段变化，其余字段保原值

#### Scenario: 逐字段采用

- **WHEN** 一轮草稿含 5 个字段的修订
- **THEN** 人可只采用其中 2 个（另 3 个保持原值），草稿保留可追溯来源

### Requirement: 三条进入通道

蓝图 SHALL 支持三条创建/修订通道：① **共创对话**（人对 AI 说目标，AI 按蓝图模板提问并产草稿）——主路径；② **人直接编辑 YAML**（机检 strict 兜底）——快捷路径；③ **agent 提议**（提案岗扫代码/领域找缺口，提议新故事进提案箱，人确认后写入）——辅助路径。三条通道写入同一份蓝图工件，MUST NOT 各自维护副本。

#### Scenario: 三通道同形

- **WHEN** 分别经三条通道添加一条故事
- **THEN** 结果都是蓝图中一条结构完整的 story（同形校验通过）

#### Scenario: agent 提议不直写

- **WHEN** 提案岗提议新故事
- **THEN** 内容先落提案箱（可审阅），人确认后才进蓝图；MUST NOT 自动写入

### Requirement: 共创对话按蓝图模板提问

共创对话 SHALL 按蓝图的固定模板引导：vision → problem → roles → outcomes → out_of_scope → user_stories（每条含三元组与 acceptance）。每轮 SHALL 只推进一段（防上下文溢出），并 SHALL 在草稿中标注「AI 假设，可改」以便人审阅。

#### Scenario: 分段推进

- **WHEN** 开始一次蓝图共创
- **THEN** AI 不一次抛出全部问题，而是按段推进（首轮聚焦 vision+problem）

#### Scenario: 假设可辨识

- **WHEN** AI 填补了人未明说的角色或域
- **THEN** 草稿中该字段标注「AI 假设」

### Requirement: 管理面为 dashboard 且复用范式件

蓝图管理面（故事面板） SHALL 实现为一个 dashboard 页面，**SHALL 用 facet-components 的范式件构成**（至少 `DashboardGrid` + `DataTable` + `FilterBar`；KPI 行用 `KPIRow`），MUST NOT 手搓表格/卡片/状态组件。面板 SHALL 显示：KPI（故事总数 / verified 比例 / blocked 数）、故事表（id / 三元组摘要 / 状态 / 关联 change / 证据链接）、筛选（状态/角色/领域）、四态（loading/empty/error/ready）。

#### Scenario: 组件来自范式包

- **WHEN** 检查面板源码
- **THEN** 表格/卡片/筛选来自 facet-components；无自造 table/card 实现

#### Scenario: KPI 可读

- **WHEN** 面板加载
- **THEN** KPI 行显示故事总数、verified 比例、blocked 数（数据来自聚合器实时计算）

#### Scenario: 四态齐备

- **WHEN** 故事加载失败或为空
- **THEN** 分别显示 ErrorState 与 EmptyState（不渲染假空表）

### Requirement: CLI 薄面

系统 SHALL 提供 `tide blueprint list|show <story>`：`list` 列故事 id/状态/关联 change 数；`show` 给单故事的完整信息（三元组、acceptance、关联 change 与 gate 状态、证据链接）。CLI SHALL 与 dashboard 读同一份聚合器输出（同一纯函数的两种渲染）。

#### Scenario: CLI 与面板同源

- **WHEN** 同一时刻查 `tide blueprint show S1` 与面板 S1 行
- **THEN** 状态与关联 change 一致（同聚合器）
