# tide-human-board Specification

## Purpose
TBD - created by archiving change tide-board-multi-pack-hub. Update Purpose after archive.

## Requirements

### Requirement: 多 pack 看板总览

FACET 宿主 SHALL 提供一个看板总览视图，列出本机已安装且 manifest 声明了 dashboard 段的 pack，每个 pack 一组（含 packId、版本、名称与「打开看板」入口）；tide 自身的人工看板（attention/stories/activity）与 pack 来源的看板 MUST 分块呈现并各自标明来源。

#### Scenario: 三个 pack 三块看板

- **WHEN** 本机装了 3 个各自声明 dashboard 段的 pack 并打开看板总览
- **THEN** 出现 3 组，按 pack 分组，总数精确等于「已安装且声明了 dashboard」的 pack 数

#### Scenario: 来源可区分

- **WHEN** 查看总览中的任一看板入口
- **THEN** 能标明其来源（packId 或 tide 人工看板），两类不混列

#### Scenario: 负例——两块 pack 看板必须两块都在、且不串组

- **WHEN** 两个 pack 各自声明看板并都已安装，打开看板总览
- **THEN** 总览同时列出两块（各自可点入、各自标 packId），不是只显示一块；任何一块的内容不包含另一 pack 的数据；把 tide 人工看板换个标题冒充 pack 看板判为不满足

#### Scenario: 装卸跟随

- **WHEN** 安装或卸载一个带看板的 pack 后刷新总览
- **THEN** 入口随之增减，宿主无需改代码或发版

### Requirement: 看板三面可操作

attention 面 SHALL 允许展开任一卡片查看其事件时间线（按 at 倒序，至少含最近一条 gate 判词）；活动流 SHALL 支持按 change 与时间窗过滤（可组合，计数与响应 total 一致）；故事全景 SHALL 允许点开故事查看关联 change、gate/review 判词与场景证据覆盖（无证据如实标注）。

#### Scenario: attention 行展开时间线

- **WHEN** 在 attention 面展开一条 failed 卡片
- **THEN** 显示该卡事件时间线（at 倒序，含最近一次 gate 判词事件）

#### Scenario: 活动流组合过滤

- **WHEN** 选择 change=X 且时间窗=T 过滤活动流
- **THEN** 只剩同时满足两者的行，条数等于响应 total；清空过滤恢复全量

#### Scenario: 故事点开可追溯

- **WHEN** 点开故事全景中某故事
- **THEN** 显示其关联 change、gate/review 判词与场景证据覆盖，无证据的场景标「无证据」，并可跳转到该 change 的活动流

### Requirement: 卡片是一等对象，卡面自述身份与链关系

看板上的每张任务卡 SHALL 以卡片呈现（而非只能靠横向对列的表格行），卡面含 change 名、任务 id、角色、状态与当前缺失项（取最近一次 task.gate 事件的非 pass check id 原文）；同一 change 的 needs 链 SHALL 在卡片间显示前置/后继关系，关系取自 task_ledger.needs。

#### Scenario: 卡面自述身份

- **WHEN** 打开看板默认视图
- **THEN** 每张卡可见 change 名、任务 id、角色、状态、当前缺失项；缺失项与 task.gate 事件原文一致

#### Scenario: 链关系可见

- **WHEN** 同一 change 的两张卡处于 needs 链的前后位
- **THEN** 卡片间显示前置/后继关系（来源 task_ledger.needs），不是两个孤立行

#### Scenario: 负例——无 gate 记录的卡

- **WHEN** 某卡没有任何 task.gate 事件
- **THEN** 卡面缺失项显示「无判词记录」，MUST NOT 显示为空或伪装成 pass

### Requirement: 规模可扫读——分组、折叠、默认只展开可操作项

台账在数百张卡规模时，卡片视图 SHALL 按 change 分组（泳道），done 类 SHALL 默认折叠，首屏 SHALL 默认展开且只展开需要动作的卡（failed/blocked/awaiting-verdict）；不得以「全部卡片平铺」作为默认视图。

#### Scenario: 数百卡可扫读

- **WHEN** 台账含 ≥300 张卡打开看板
- **THEN** 首屏按 change 分组呈现，done 默认折叠；无需滚动即可看到全部需要动作的卡的分组概览

#### Scenario: 负例——平铺即失败

- **WHEN** 默认视图把全部卡平铺（无分组、无折叠）
- **THEN** 判为不满足本要求（这是规模下的可用性硬条件，不是视觉偏好）

### Requirement: 卡片就地管理，动作可用性由服务端决定

卡片 SHALL 提供管理动作入口（返工重派/追加指令/取消）；动作是否可用 SHALL 由服务端 posture（intervention.available 及 reason）决定，前端 MUST NOT 自行推断；每个动作 SHALL 在台账留痕（对应 task.* 事件）并在卡面回显新状态；动作失败 SHALL 显示服务端错误原文。

#### Scenario: 返工重派留痕

- **WHEN** intervention.available=true 且在某 failed 卡上执行返工重派
- **THEN** 台账出现 task.requeue（或 task.forced_redo）事件，卡面状态随之更新

#### Scenario: 负例——只读面如实禁用

- **WHEN** intervention.available=false
- **THEN** 管理动作入口禁用并显示服务端 reason，MUST NOT 隐藏成「入口不存在」

### Requirement: 首屏按动作紧迫度分三档（act/watch/wait），wait 默认折叠

看板首屏 SHALL 按「该你动 / 在跑 / 在等」三档组织：act=blocked+failed 且存在非 ci 缺失项（全展开、按 change 分组）；watch=running（小卡平铺、无动作按钮）；wait=只缺 ci 的卡与 awaiting-verdict（默认折叠成一行，行内必须含计数与最新判词时间）。story 全景与活动流降为第二屏 tab。

#### Scenario: 133 张等判词不占首屏

- **WHEN** 台账有 133 张只缺 ci 的卡
- **THEN** 首屏 wait 档显示一行「等 CI 判词 · N 张 · 最新判词 X 分钟前」并可展开；MUST NOT 133 行平铺

#### Scenario: act 按 change 分组

- **WHEN** 首屏渲染 blocked/failed 卡
- **THEN** 按 change 分组呈泳道，组头显示计数；每卡卡面含 change、卡 id、角色、age、缺失项原文

#### Scenario: 负例——wait 行缺心跳

- **WHEN** reader 最近判词时间读不到
- **THEN** wait 行显示「判据源状态未知」，MUST NOT 显示成「0 分钟前」（假新鲜）
