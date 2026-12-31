# collab-profiles Specification

## Purpose

企业与角色交互 profile（`collab-profile/1`）：用版本化数据配置看板密度/布局/默认筛选/可见字段、通知渠道/节奏/静默时段/摘要周期、升级 SLA、语言与上下文预算；按租户+角色+世代解析并支持显式版本 pin，缺失时回退 `system-default@v1` 并显式 `profileFallback=true`；提供不可覆盖版本历史、审计 diff、profile 叙事、字段级校验、通知/摘要计划与确定性双语摘要，被 `/work-narratives`、context pack、attention SLA 与 HTTP/CLI 消费。

## Requirements

### Requirement: 版本化交互 profile 数据模型与按字段校验

系统 SHALL 定义 `collab-profile/1` 版本化交互配置，包含 board（density/layout/defaultView/defaultFilters/visibleFields）、notifications（channels/cadence/quietHours/digestPeriod）、escalationSlaByKind 与 context（tokenBudget/language）。保存前 MUST 按字段路径校验；未知渠道、非法节奏、缺失或非正 SLA、非法预算/语言/密度/布局/字段、未知字段与跨租户 scope MUST 返回带 `path` 与稳定 `code` 的 `fieldErrors`，不得落库或切换 active。`system-default` 为保留 id，不可覆盖。缺 PG MUST 返回 `COLLAB_PROFILE_PG_REQUIRED`，不得回退 SQLite。

#### Scenario: 非法配置按字段拒收且旧生效版本不变
- **WHEN** 已存在合法 profile v1/v2，提交包含未知通知渠道、非法 cadence、缺失/非正 SLA、越界 tokenBudget 与非法 language 的更新
- **THEN** 保存返回 `COLLAB_PROFILE_INVALID` 且 `details.fieldErrors` 精确到 `config.notifications.channels[1]`、`config.notifications.cadence`、`config.escalationSlaByKind.*`、`config.context.*`；active 版本、名称与历史版本数均保持不变

### Requirement: 不可覆盖版本历史、审计事件与 profile 叙事

系统 SHALL 在共享 PostgreSQL 5432（facet 库）维护 `collab_profiles`、`collab_profile_versions`、`collab_profile_events` 三表。每次合法变更 MUST 生成递增版本号，旧版本 MUST 标 `superseded` 且配置内容不可覆盖；内容 hash 未变 MUST 幂等返回 `unchanged:true` 不新增版本。合法创建/更新 MUST 写入 `profile_created`/`profile_updated` 审计事件（含 actor、previousVersion、路径 diff）并 upsert `kind=profile` 的叙事、追加带 diff 证据的事件；叙事失败 MUST 以 `narrativeError` 返回而不否定已落库的 profile 版本。

#### Scenario: 合法更新产生新版本、diff 与两类审计事件
- **WHEN** 连续保存同一 profile 的合法 v1、相同内容 v1、修改 board/notifications/context 的 v2
- **THEN** 返回版本依次为 1、1(unchanged)、2；历史查询有 2 行且 v1 为 superseded、v1 旧配置仍为原值、v2 为 active；审计事件含 `profile_created`/`profile_updated` 与 board.density 等 diff 路径；`profile:<tenant>:<id>` 叙事为 `kind=profile` 且时间线有创建/更新事件

### Requirement: profile 解析、作用域优先级与显式 fallback

系统 SHALL 按 `tenantId + role + generation` 选择匹配度最高的 active profile（role 2 分、generation 2 分，同分按更新时间/ID）；显式 `profileId` MUST 可 pin `vN`/N 历史版本。显式 profile 不存在、版本不存在/格式非法，或无 profile 指定且无匹配 MUST 回退文档化的 `system-default@v1` 并返回 `profileFallback:true`、`profileSource:"system-default"` 与 `fallbackReason`，不得静默伪装为自定义 profile。非平台管理员跨租户读取或写入 MUST 返回 403 `COLLAB_PROFILE_CROSS_TENANT`。

#### Scenario: 匹配显式版本并回退缺失 profile
- **WHEN** 解析 `ops-concise@v1`、按 role/generation 解析、解析不存在的 profileId 与不存在的版本
- **THEN** 显式/角色解析返回对应版本且 `profileFallback=false`；缺失 profile 返回 `system-default@v1`、`profileFallback=true`、原因 `profile_not_found`；缺失版本同样 fallback 且原因为 `version_not_found`

### Requirement: 审计 diff、通知计划、静默时段与双语摘要

系统 SHALL 提供 `compareProfiles` 输出 `collab-profile-diff/1`（稳定路径 + left/right + diffCount）；`evaluateQuietHours` MUST 按 profile 时区并支持跨午夜；`planProfileNotifications` MUST 输出 channels、cadence 间隔、digestPeriod 窗口、`deliverNow` 与 `suppressedReason:"quiet_hours"`；`buildProfileDigest` MUST 为同输入同 now 生成字节稳定的 `collab-profile-digest/1` 摘要（zh-CN/en 文本、窗口、叙事/拍板引用与计数）。

#### Scenario: 静默时段抑制、确定性双语摘要与版本 diff
- **WHEN** 用 Asia/Shanghai 22:00–07:00 静默时段在 23:00 计算通知计划，并以同一 now 两次生成英文周报摘要，再对比 profile v1 与 v2
- **THEN** 计划 `deliverNow=false` 且 `suppressedReason=quiet_hours`；两次摘要 JSON 完全一致、文本以英文标题开头并引用 `[nar:...]`/`[att:...]`；diff 列出 `config.board.density`、`config.notifications.cadence` 等变更路径

### Requirement: 看板、context pack、attention SLA 与 digest 消费 profile

`/work-narratives` MUST 通过 `GET /api/collab/profiles/resolve` 应用 profile 的密度/布局/默认筛选/可见字段/语言，展示 `profileId@profileVersion` 与显式 `profileFallback=true` 提示及切换器，底层叙事数据不变；叙事列表/context 路由 MUST 按 profile 应用默认筛选、tokenBudget 与语言（Markdown/提示段双语）；attention 路由显式 `profileId` MUST 使用 profile 的 `escalationSlaByKind` 并记录生效 profile；`GET /api/collab/profiles/digest` MUST 输出上述通知计划与摘要。HTTP/CLI MUST 支持 list/resolve/validate/save/audit/diff/digest/detail，鉴权匿名 401、缺 PG 503、非法 400、跨租户/无权限 403。

#### Scenario: 同数据两 profile 呈现差异且真实 API 可审计
- **WHEN** 用 `ops-concise` 与 `exec-weekly` 分别打开 `/work-narratives`、请求 context pack 与 digest/diff，并显式传 `profileId` 请求 attention 指标
- **THEN** 两个 profile 的看板密度、布局、默认筛选、可见字段与语言不同而叙事列表数据相同；context pack 的 tokenBudget/language 随 profile 生效；attention 返回 profile 的 SLA；响应和审计均带 profileId/profileVersion；非法保存返回 400 fieldErrors 且 active 版本不变
