# tide-dashboard-app Specification

## Purpose
定义首个 pack 原生 dashboard 的功能契约：tide-coding-fleet pack 自带的静态 SPA，呈现全局运行态（KPI/波次/任务）并提供 pack 发现与管理面——它是「发现和管理 packs 的 dashboard」的第一个真实实例，也是 pack-native-dashboard 机制的验收对象。

## Requirements

### Requirement: KPI 行（全局运行态）

dashboard SHALL 顶部呈现 KPI 行：运行中波次数、活跃任务数（queued/offered/running/ready 合计）、24h gate pass 率、blocked 数、24h 失败数、待派任务数。数据源 SHALL 为 `/api/tide/overview` 与 `/api/tide/tasks` 的现有投影（复用，不新造端点）。

#### Scenario: KPI 实时可读

- **WHEN** 打开 dashboard 且 facet 读端点可达
- **THEN** KPI 行显示上述六项；数值与 `tide status`/`tide list` 口径一致

#### Scenario: 读端点不可达

- **WHEN** 读端点请求失败
- **THEN** KPI 区显示 ErrorState（不渲染假零）

### Requirement: 波次泳道

dashboard SHALL 呈现波次视图（读 `/api/tide/overview`）：每波显示 fleet、状态、时长、任务状态分布（done/running/ready/blocked 计数条）、gate 摘要；已关闭波次可折叠。

#### Scenario: 波次分布可见

- **WHEN** 存在两个 open 波次
- **THEN** 每波一行/一卡，任务状态分布以计数条呈现（不是纯文字）

### Requirement: 任务表（真分页 + 行操作）

dashboard SHALL 呈现任务表：列含 change/status/gate（含 missing 项展开）/updated/证据链接；分页 SHALL 真实生效（前端分页对全量数据切片或服务端分页，MUST NOT 出现「点了下一页没反应」）；行操作 SHALL 至少含「查看 gate 详情」（展开 missing 与 evidence）。

#### Scenario: 分页真实

- **WHEN** 数据 45 条、页大小 20
- **THEN** 可切到第 2/3 页且内容变化

#### Scenario: gate 判红可解释

- **WHEN** 某任务 gate=unknown/block
- **THEN** 展开显示 missing 检查项与 reason（不是只给一个词）

### Requirement: pack 发现与管理面

dashboard SHALL 提供 pack 目录视图（读 facet 的 catalog / 供给域读面）：列出已装 pack（名称/版本/来源/marketCategory）、可用更新（版本比较）、以及在册可安装 pack 的浏览（含 dashboard/console 存在标记——带自定义 dashboard 的 pack 显式标注）。本面 SHALL 只读（安装/更新动作 link 到宿主既有写面，不在 dashboard 内直接执行）。

#### Scenario: 已装与更新可辨

- **WHEN** 已装 pack 有新版本
- **THEN** 列表行显示「可更新」徽标与两版本号

#### Scenario: dashboard 资产可辨

- **WHEN** 浏览在册 pack
- **THEN** 带自定义 dashboard 的 pack 行显示对应标记（人对可执行前端有知情权）

### Requirement: 纯静态 SPA 零服务端代码

dashboard SHALL 为纯静态前端产物（HTML/JS/CSS），构建自本仓（用 facet-components 的范式件），MUST NOT 要求 facet 执行任何 dashboard 提供的服务端逻辑；MUST NOT 打包凭据或内部地址；端点基址 SHALL 来自运行时配置（同源相对路径或可配 base），MUST NOT 硬编码部署域名。

#### Scenario: 产物无服务端依赖

- **WHEN** 检查 dashboard 资产
- **THEN** 全部为静态文件；无 server-side entry

#### Scenario: 基址可配

- **WHEN** dashboard 部署在另一台 facet 上
- **THEN** 无需重新构建（基址运行时取）

### Requirement: 退役壹座 first-party /tide 页

本 change 完成后，壹座 SHALL 以 external-service 嵌入方式提供 tide dashboard 入口；`web/src/pages/TideBoardPage.tsx`（first-party 页）SHALL 退役（删除或重定向到嵌入面）。退役前 SHALL 验证嵌入面具备原页全部信息（任务列表/筛选/证据链接）。

#### Scenario: 嵌入面信息不减

- **WHEN** 对照旧 /tide 页与新嵌入 dashboard
- **THEN** 旧页有的（任务/筛选/证据）新面都有，且多出 KPI/波次/pack 面

#### Scenario: 旧页退役

- **WHEN** 新面验收通过
- **THEN** `/tide` 重定向或返回引导（不再渲染 first-party 表格）
