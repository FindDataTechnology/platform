# collab-attention Specification

## Purpose

统一待拍板队列（collab-attention/1）：把 Goal 决策包、Tide 落地审批、fleet 值守升级、标准修订与人工请求投影为同一 attention queue，带稳定 itemId、SLA/profile、权限区分、紧迫度排序、PG 动作/升级账本与批准/拒绝/指派闭环，决策写回 Work Narrative、智语话题与 agent_messages 账本，并向 HTTP/CLI/看板提供统一入口与实时指标。

## Requirements

### Requirement: 统一 attention queue 纯核心与五类来源采集

系统 SHALL 定义统一待拍板队列（`collab-attention/1`），覆盖 `goal_decision`、`tide_landing_approval`、`fleet_escalation`、`standard_revision`、`manual_request` 五类来源。每项 MUST 具有稳定 `itemId`、`kind`、`sourceRef`、`narrativeId`、`owner`、`status`、`priority`、`createdAt`、`deadlineAt`、`slaMs` 与 `narrativeUrl`；去重 MUST 按 `itemId` 后写覆盖；排序 MUST pending 优先、紧迫度降序、deadline/createdAt/itemId 升序；采集 MUST 将单源失败隔离到 `errors`。

#### Scenario: 五类来源夹具去重排序并隔离单源错误
- **WHEN** 用 Goal 决策包、Tide landing、fleet alert、proposed 标准修订与人工请求夹具采集并重复同一 itemId，再让一个来源抛错
- **THEN** 队列含五类来源且有稳定 itemId/来源引用/叙事映射；重复 itemId 合并为一项；pending 项按紧迫度排序；单源错误被记录且其余来源仍返回

### Requirement: SLA profile 解析与超时升级

系统 SHALL 按生效交互 profile 计算每类 SLA 与 deadline：默认 `system-default@v1`（Goal 24h、Tide 8h、fleet 30m、标准 48h、人工 24h）；显式 profile 或 `FACET_ATTENTION_SLA_JSON` 可覆盖，缺失类别回退默认并标 `profileFallback:true`。pending 项超过 deadline 后扫描 MUST 按 `(item_id, level)` 幂等生成升级记录，写 `attention_escalated` 叙事事件并同步话题。

#### Scenario: 生效 profile 记录、超时升级与幂等
- **WHEN** 用自定义 profile（manual_request SLA 1 分钟）创建 pending 项并推进到超时后扫描两次
- **THEN** 首次扫描返回 1 条升级并写带 profile@version/SLA/超时分钟数的叙事事件；第二次 `escalated=0` 且升级表不新增；指标反映超时项与升级数

### Requirement: PostgreSQL 投影与决策/升级账本

系统 SHALL 在共享 PostgreSQL 5432（facet 库）维护 `collab_attention_items`、`collab_attention_actions`、`collab_attention_escalations`。派生项同步 MUST 按 itemId upsert 且 metadata 稳定比较；来源不再 pending 的派生项 MUST 自动 cancelled，手工项 MUST NOT 自动取消；动作 MUST 按 actionId 幂等，升级 MUST 按 `(item_id, level)` 唯一。缺 PG MUST 抛 `COLLAB_ATTENTION_PG_REQUIRED`，不得回退 SQLite。

#### Scenario: 派生项两次同步幂等与来源消失自动取消
- **WHEN** 对五类夹具连续同步两次，随后移除其中一条来源再同步
- **THEN** 第二次同步 `created=0, updated=0, cancelled=0`；移除来源后该项变 cancelled 且记录 `source_resolved`，手工请求保持 pending

### Requirement: 批准/拒绝/指派决策闭环与幂等

系统 SHALL 支持对 pending item 执行 approve/reject/assign；首次动作 MUST 写动作账本（actionId=`<itemId>:<action>`）并让 item 离开 pending（assign 仅更新指派对象）；重复同一动作 MUST 幂等返回 `idempotent:true` 且不新增第二条决策；已决后换动作 MUST 返回 `COLLAB_ATTENTION_ALREADY_DECIDED`（409）；无权限 MUST 返回 `COLLAB_ATTENTION_FORBIDDEN`（403）。

#### Scenario: 手工项指派/批准/重复/冲突与无权限拒绝
- **WHEN** 对手工项依次指派、批准并重复批准、换拒绝，再用无权限 actor 行动
- **THEN** 首次动作写动作行并更新 item；重复批准不新增动作或事件；换拒绝返回冲突错误；无权限返回 403 且状态不变

### Requirement: 决策事件写回叙事、话题与 agent_messages

每次首次决策 MUST 产生带 actor/time/reason 的叙事事件（`attention_approved/rejected/assigned`）并同步智语话题；MUST 写入或关联既有 `agent_messages` 账本（notice，dedupeKey `attention:<actionId>`；fleet 拍板 MUST 复用并 resolve 源 alert 不重复写 notice）。叙事事件 MUST 按 eventId 幂等并携带来源与 message 引用。

#### Scenario: 拍板后叙事、智语话题与 agent_messages 同时可查
- **WHEN** 对手工项执行指派与批准并重复批准
- **THEN** 叙事时间线各有一条对应事件且 body 含 actor/action/reason/来源引用；智语话题同步被调用；agent_messages 有对应 notice 且消息状态已 resolve；重复批准不新增第二条

### Requirement: 来源回写标准修订、Goal 与 fleet

系统 SHALL 将来源项拍板写回权威源：标准修订 approve/reject MUST 调用标准目录审批流并切换/保留 activeVersion 且写标准叙事审批事件；Goal approve MUST 调用 resumeGoal 将 paused 目标恢复 active；fleet approve/reject MUST 将源 alert resolve；Tide 落地审批 MUST 记录决策事件并保留给 Tide 合并门执行。

#### Scenario: 标准、Goal、fleet 与 Tide 来源回写
- **WHEN** 对 proposed 标准修订批准、对 paused Goal 批准、对 fleet alert 拒绝、对 Tide landing 项批准
- **THEN** 标准 activeVersion 切换并写 `standard_revision_approved`；Goal 状态变 active；fleet 源 alert 变 resolved 且无重复 notice；Tide 项写决策事件且来源回写标记 recorded

### Requirement: attention queue HTTP 与 CLI 接口

系统 MUST 提供 `/api/collab/attention` 列表、`/metrics`、`/:id` 详情、`/sync`（`scan` 别名）、`/manual` 与 `/:id/approve|reject|assign` 接口；鉴权同 Work Narrative（匿名 401 不打开 store、缺 PG 503、非法参数 400、无权限 403、不存在 404、冲突 409）。列表项 MUST 返回 `kind/sourceRef/narrativeId/waitedSince/owner/deadline/status/sourceLink/permission/actionable/topicUrl` 与生效 profile。系统 MUST 提供 `facet attention` 对应子命令 CLI。

#### Scenario: API 与 CLI 暴露统一队列、权限区分与错误码
- **WHEN** 已认证用户调用列表/详情/同步/手工创建/动作接口，未授权用户调用动作，匿名调用列表，缺 PG 调用列表
- **THEN** 列表返回排序后的字段与可拍板/只读计数及 profile；动作按 actor/time/reason 执行或返回对应 403/404/409/400/401/503 JSON 错误码；CLI 输出单行 JSON

### Requirement: attention queue 看板入口

`/work-narratives` 看板 MUST 提供 attention 视图（`?view=attention` 或视图切换），展示待拍板/超时/SLA 升级/拍板 p95 等 KPI、五类来源列表、等待时长、deadline、责任人与状态，并区分可拍板项与只读项；每项 MUST 可跳转到来源、叙事与智语话题；可拍板项 MUST 提供批准、拒绝、指派动作与原因输入；只读或终态项 MUST 禁用动作并说明原因；看板 MUST 支持新建人工请求。

#### Scenario: 看板展示五类来源并完成可拍板/只读区分
- **WHEN** 打开 `/work-narratives?view=attention` 查看五类来源夹具并切换「仅我可拍板 / 仅只读」
- **THEN** 页面出现 KPI、来源/状态/权限筛选、来源/叙事/话题链接与批准/拒绝/指派按钮；只读项按钮禁用并显示原因；动作成功后刷新列表与详情并展示拍板记录

### Requirement: Attention 按显式交互 profile 解析升级 SLA

Attention 列表/指标/同步/手工请求请求体或 query 显式携带 `profileId`（可带 `profileVersion`/`tenantId`/`role`/`generation`）时 MUST 从交互 profile 存储解析并把 `escalationSlaByKind` 映射为 attention SLA，在响应 `profile` 中记录 `profileId/profileVersion/profileFallback/slaSource/slaMsByKind`；缺失或不可用 MUST 回退 `system-default@v1` 并标 `profileFallback:true`；未显式传 profileId 时 MUST 保持既有 `allowProfileOverride` 默认关闭行为与系统默认 SLA，不回归 O4 断言。

#### Scenario: 显式 profile SLA 生效与缺失 profile fallback
- **WHEN** 携带 `{profileId:"ops-concise"}` 调用 attention sync，再携带不存在的 `profileId=ghost` 调用 metrics
- **THEN** 首次同步使用 ops-concise 的 SLA（如 fleet_escalation=12345）且 `profileFallback=false`，响应与 store 调用参数均记录该 profile；缺失 profile 的 metrics 返回 `system-default` 且 `profileFallback=true`
