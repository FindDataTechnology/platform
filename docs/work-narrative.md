# 持续工作叙事（Work Narrative）

> 复用智语长期话题（`room_kind='topic'`）作为每条叙事的协作场；不新建第二套话题或消息账本。
> 一条持续工作对象 = 一条叙事（`narrativeId`）= 一个智语长期话题（`topicRoomId`）。

## 定位

Facet 通用工作叙事投影层（`work-narrative/1`）只读消费权威台账，把持续工作对象投影成可追溯时间线、当前概要、下一步、里程碑/周报摘要与未读 delta：

| 来源 | 叙事 ID | 投影内容 |
| --- | --- | --- |
| Goal Loop（`lib/goal-loop-*`） | `goal:<goalId>` | 声明、候选、轮次开始/事件、work 执行、本地/CI 验证、暂停/恢复/完成 |
| Tide change（`tide.changes` + `verify-evidence-bundle/1`） | `change:<changeId>` | 阶段迁移、tasks 完成计数、验证/CI 证据包、落地/归档；默认只投影活跃阶段 |
| Facet work（`packages/facet-kernel/src/work-store.js`） | `work:<taskId>` | 任务声明/状态/运行记录/能力集快照；默认跳过 `card.input.goalLoop` 派生任务 |
| fleet 值守（`steward-duty-report/1`） | `fleet:<duty>` | 报告汇总、最近 verdict/证据、是否需用户拍板、升级原因 |

权威台账仍归各自系统所有；叙事层只写入 `work_narratives` / `work_narrative_events` / `work_narrative_reads` / `work_narrative_digests` 以及话题同步/阅读游标。任务义务与拍板仍走 `agent_messages` 账本，话题只承载长期讨论与证据引用。

## 持久化（PostgreSQL，共享 5432）

默认使用 `TIDE_PG_*` / `~/.facet/tide-pg.env` 指向的 `facet` 库；可用 `FACET_NARRATIVE_DATABASE_URL` 覆盖。无 SQLite 回退，未配置 PG 明确返回 `WORK_NARRATIVE_PG_REQUIRED`。

- `work_narratives`：一条持续工作对象一行（kind/status/phase/summary/nextAction/evidence/topicRoomId/topicSyncState/lastSeq）。
- `work_narrative_events`：append-only 事件；`event_id` 全表幂等；`seq` **每叙事内** 从 1 连续递增，保证未读数不被其他叙事跳号污染。
- `work_narrative_reads`：每读者每叙事 `last_seq` 阅读游标；未读 = `max(0, lastSeq - lastReadSeq)`。
- `work_narrative_digests`：确定性摘要（`milestone|weekly|digest`），每条要点与 `citations` 带 `[ev:<eventId>]` 引用。

## 智语话题联动

`lib/work-narrative-topic.js` 把事件同步到智语长期话题：

- 话题查找顺序：叙事已有 `topicRoomId` → 智语房间 `refs` 含 `narrative:<narrativeId>` → 新建 `room_kind='topic'`。
- 成员：owner（默认 `owner@local`，可用 `FACET_NARRATIVE_OWNER_EMAIL` 覆盖）+ `agent:facet-narrative`（显示名「Facet 叙事」）。
- 消息幂等：`clientMsgId = eventId`；消息 meta 包含 `narrativeId/eventId/eventKind/severity/title/source/sourceRef/refs/evidence/occurredAt`。
- 每事件同步成功写 `topicSeq` 与 `topicSyncedAt`，叙事记录 `topicRoomId/topicSyncState/topicSyncError`；失败只标记 error 可重试，不影响控制面。
- 话题状态：叙事 `completed`/`archived` → `resolved`，其他 → `open`；标题、标签（`work-narrative` + kind）、refs 随叙事更新。
- 话题 PG 配置：`FACET_NARRATIVE_ZHIYU_PG_URL` / `ZHIYU_DATABASE_URL` / `ZHIYU_PG_URI` / `ZHIYU_PG_URL` 优先，否则从 `TIDE_PG_*` 派生 `zhiyu` 库（schema `zhiyu`，可用 `FACET_NARRATIVE_ZHIYU_SCHEMA` 覆盖）。测试 runtime 自动使用 `zhiyu_test` 派生临时 schema，不污染真实智语库；`FACET_NARRATIVE_TOPIC_SYNC=0` 可关闭话题同步。

## CLI

```bash
facet narrative list [--kind goal|change|work|fleet_duty] [--status <s>] [--space <s>] [--q <text>] [--unread] [--limit N]
facet narrative show --id <narrativeId>
facet narrative sync [--goal <id>] [--change <id,id>] [--repo <dir>] [--work-url <url>] [--fleet-dir <dir>]
                     [--no-goals] [--no-changes] [--no-work] [--no-fleet] [--no-topics]
facet narrative read --id <narrativeId> [--seq N]
facet narrative digest [--id <narrativeId>] [--kind milestone|weekly|digest] [--since 7d]
facet narrative export --id <narrativeId>
facet narrative export [--since 7d] [--kind weekly] [--out <file>]
```

- 全部输出单行 JSON；`--url <postgres-url>` 覆盖叙事 PG，`--reader <email>` 指定读游标身份。
- Goal CLI 写命令（`declare` / `add-candidate` / `tick` / `event` / `pause` / `resume` / `drive` 与 `scan --goal`）成功后自动尽力投影目标叙事，输出附 `narrative` 字段；同步失败不破坏 Goal 结果。

## HTTP API（`work-narrative-api/1`）

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/work-narratives` | 列表；过滤 `kind/status/space/q/unread=1/limit`；返回 `reader/count/facets/topicBaseUrl/narratives`（含 `kindLabel/statusLabel/topicUrl/unreadCount`） |
| `GET /api/work-narratives/:id` | 详情：`narrative/events/digests/readInfo` |
| `POST /api/work-narratives/sync` | 触发投影（body 透传 `goals/changes/work/fleet/topics`、`goalId`、`changeIds`、`changeLimit`、`workSpace`、`fleetDir` 等） |
| `POST /api/work-narratives/:id/read` | body `{seq?}` 标记已读；缺省全部已读 |
| `POST /api/work-narratives/:id/digest` | body `{kind?, since?, to?, maxEvents?}` 生成单叙事摘要 |
| `GET /api/work-narratives/:id/export?format=md|json` | 导出单叙事 Markdown 或 JSON |
| `POST /api/work-narratives/digest` | 按窗口给所有叙事生成摘要（默认 weekly） |
| `GET /api/work-narratives/digest.md?since=7d&kind=weekly` | 窗口内跨叙事汇总 Markdown |

鉴权同 `/api/goal/loops`：未认证 401（不打开 store）；未知叙事 404 `WORK_NARRATIVE_NOT_FOUND`；缺 PG 503 `WORK_NARRATIVE_PG_REQUIRED`；非法参数 400。loopback 主机默认话题基址 `http://127.0.0.1:3273`，可用 `FACET_ZHIYU_BASE_URL` 覆盖。

## 看板

- `/work-narratives`：单文件中文叙事看板（`facet/web/public/work-narratives.html`，broker 优先读 `facet/web/dist/work-narratives.html`，缺失回退 public）。支持类型/状态/搜索/仅未读筛选、同步来源、近 7 天周报、叙事详情、时间线证据 chips、智语话题打开、标记已读、生成里程碑/本叙事周报摘要、导出 Markdown/JSON、复制链接。
- `/observability`：新增「持续工作叙事（Work Narrative）」只读面板，读取 `/api/work-narratives` 展示计数与最近叙事，并链接到 `/work-narratives`；读取失败在 `#narerr` 显式报错。

## 测试与验证

```bash
node --test test/work-narrative-core.test.mjs test/work-narrative-pg.test.mjs facet/work-narrative-routes.test.mjs
node scripts/check-product-blueprint.mjs product-blueprints/work-narrative.yaml --strict
openspec validate facet-work-narrative --strict
```

- 核心测试：ID 前缀、归一化、证据摘要、确定性摘要与 `[ev:]` 引用、Markdown、阅读游标、Goal 上下文。
- PG 测试：共享 5432 临时库；四表 store CRUD/幂等/每叙事 seq/未读/摘要/删除；真实 Goal Loop 投影 + 临时 schema 智语话题幂等同步；change/work/fleet 投影与联合同步；CLI 与 Goal CLI 自动投影。
- 路由测试：401/筛选透传/404/读取/摘要/导出/汇总/sync 透传/503/CORS。

## 长期协作 P1：自动投影与智能体上下文包（2026-12-26，change `facet-collab-auto-context`）

### 常驻自动投影

- `lib/work-narrative-projection-runner.js`：`runProjectionTick({store, trigger, syncFn, env, now, retryBaseMs, retryMaxMs, syncOptions})` 把一次投影写成持久 run：记录 `run_id/trigger/status(starting|ok|partial|error)/started_at/finished_at/duration_ms/lag_ms/narrative_count/event_count/topic_linked/error_count/errors/retry_of/retry_count/next_retry_at/summary`；`lag_ms` = 本次 run 时间窗内新事件 `MAX(GREATEST(0, created_at - occurred_at))`，无新事件为 0。
- 重试状态机：无错误 `ok`；部分源错误且仍有叙事投影 `partial`；同步抛错或无叙事且错误 `error`。失败持久化 `lastError/retryCount/consecutiveFailures/nextRetryAt`（退避基数默认 10s、上限 60s、指数翻倍）；下一次成功 tick 清零失败状态并写 `lastSuccessAt`。错误按源（goals/changes/work/fleet/topics/sync）隔离，不阻塞其他投影器与控制面。
- `facet/narrative-projection-schedule.js`：broker 启动后常驻调度；默认启动后 3s 首次 tick、之后每 30s（可配置 `FACET_NARRATIVE_PROJECTION_INTERVAL_MS`，clamp 1s..600s）；`FACET_NARRATIVE_AUTO_PROJECTION=0` 可关闭；`FACET_NARRATIVE_RETRY_BASE_MS` / `FACET_NARRATIVE_RETRY_MAX_MS` 可调退避。single-flight + pending 合并；处于 `retry_wait` 且未到 `nextRetryAt` 的周期 tick 跳过，手动 `trigger()` 强制立即执行。
- `sourceVersion/fingerprint`：投影器为叙事与事件计算确定性指纹（`fp:<sha1前16>`）和 `sourceVersion=<ISO>#<fp前8>`，事件 `meta`、话题消息 `meta` 与内容（`来源版本：… · 指纹：…`）同步携带，下游可判断版本是否推进。
- 新表（共享 5432 facet 库）：`work_narrative_projection_runs`（每次 run 一行）与 `work_narrative_projection_state`（`state_key='global'` 单行状态）。首次自动 tick / 手动 sync / projection API 时自动建表。
- API：`GET /api/work-narratives/projection?limit=10` 返回 `status`（`never/running/ok/partial/error` 与 `lastSuccessAt/lastError/retryCount/nextRetryAt/lagMs/...`）、`freshnessMs`、`stale`（>2×interval）、`config` 与最近 runs；PG 不可用返回 503，不伪造 0 计数。`POST /api/work-narratives/sync` 经 runner 执行并返回 `projection`；同步真正失败返回 500 `WORK_NARRATIVE_PROJECTION_FAILED`。
- 看板 `/work-narratives`：页头状态条展示正常/运行中/部分失败/失败/never、上次成功与 freshness、投影延迟、上次运行、新叙事/事件数、自动刷新秒数、stale、上次错误、重试次数与下次重试时间；前端默认每 10s 自动轮询列表、投影状态与当前详情（`?refreshMs=` 或 `window.FACET_NARRATIVE_REFRESH_MS` 可配置，最小 2s；页面隐藏时暂停，切回立即刷新），无需手动点击同步。

### 智能体上下文包（`work-narrative-context/1`）

- 纯核心 `lib/work-narrative-context.js`：`buildContextPack({narrative, events, role, harness, tokenBudget, profileId, profileVersion, tenantId})` 输出字节稳定 JSON，`renderContextPackMarkdown(pack)` 输出字节稳定 Markdown。同一状态同一 profile 重复请求完全一致；`version=ctxv:<sha256前16>` 在裁剪后计算。
- 字段：`narrativeId/narrativeKind/title/objective/stage/status/statusSummary/sourceWatermark/version/profile/nextActions/blockers/decisions/openQuestions/standards/evidence/evidenceEventIds/citations{memory,knowledge}/budget`。每个条目携带 `eventIds/refs/sourceRefs`，没有引用的事件/元数据断言不会进入包。
- 标准只纳入非 `draft|pending|proposed|rejected|superseded|archived|deprecated` 且带 `id + version` 的项，同一 `id` 取版本字符串较大者；记忆/知识引用来自叙事 `metadata.memoryCitations/knowledgeCitations`、事件 `refs` 前缀（`memory:/mem:/fd-memory:`、`knowledge:/doc:/document:/library:`）与证据 kind/value。`profile` 未显式给出时返回 `system-default@1 / tenantId=default` 且 `profileFallback=true`。
- 预算：默认 `tokenBudget=2400`，范围 300..12000；估算口径 `weighted_chars_v1`（ASCII 0.25 / BMP 非 ASCII 0.5 / 其他 1，向上取整），同时约束 JSON 与 Markdown，`estimatedTokens` 保守取整且 <= 预算。裁剪按以下优先级从低到高（即从右端开始弹出），文档化优先级常量 `CONTEXT_TRIM_PRIORITY` 同时写入 Markdown「预算与裁剪」：
  `narrative > nextActions > blockers > decisions > openQuestions > standards > evidence > memoryKnowledge > evidenceRefs`
  （`evidenceRefs` 为 `evidenceEventIds` 指针，最先裁剪；极端预算下再确定性截断 objective/statusSummary/title）。
- 入口：`facet narrative context --id <id> [--role --harness --token-budget --profile-id --profile-version --tenant-id] [--format json|md]`、`GET /api/work-narratives/:id/context?...&format=md|json`、stdio MCP `server/work-narrative-mcp.js` 工具 `work_narrative_context` / `work_narrative_list`。不存在叙事显式返回 `WORK_NARRATIVE_NOT_FOUND`（API 404 / CLI 退出 1 / MCP `isError:true`），不返回空成功。
- Goal Loop 注入：`buildGoalRoundWorkCard` 在 `card.input.narrativeContext` 写入紧凑引用 + 完整 pack，并在 prompt 增加「叙事上下文包引用」小节（含 `facet narrative context ...` 命令与写回要求）；`openWorkHarnessSession` 读取 `card.input.narrativeContext` 或 `card.input.narrativeId`，把上下文包段落注入 `systemPrompt`（honoring harness 走 ACP `_meta.systemPrompt.append`，其他 harness 由 `promptPrefix` 经 kernel executor 注入 turn prompt），返回 `narrativeContext` 引用；`createSessionHarnessExecutor` 把引用写入 run `facts.narrativeContext` 与 `evidence.narrativeContext`。缺失叙事在开会话前抛 `NARRATIVE_NOT_FOUND`。
- 测试：`test/work-narrative-context.test.mjs`（纯核心/预算/确定性/工作卡）、`test/work-narrative-context-pg.test.mjs`（真实 PG 自动投影、失败退避恢复、跨 doubao-acp/doubao-cdp 接力、CLI/MCP）、`facet/work-narrative-routes.test.mjs`（projection/context/sync 失败路由）、`test/work-narrative-board-polling.test.mjs`（看板轮询静态契约）。

## 长期协作 P2：长期标准目录、生效版本与修订叙事（2026-12-26，change `facet-collab-standards`）

### 标准目录（`collab-standards/1`）

- 纯核心 `lib/collab-standards.js`：`scanStandardFiles({root, constraintsDir, env})` 确定性扫描 `product-blueprints/*.yaml`、`openspec/specs/*/spec.md`、约束目录（`constraints/*.md`，默认 sibling `../constraints`，可用 `FACET_COLLAB_CONSTRAINTS_DIR`）、`skills/*/SKILL.md`、`packs/*/skills/*/SKILL.md` 与可选 `rubrics/**/*.md`。每项标准有稳定 id（`blueprint:*` / `spec:*` / `constraint:*` / `skill:*` / `skill:pack:<pack>:<skill>` / `rubric:*`）、kind、title、owner、appliesTo、status、sourceRef、sha256 contentHash、内容寻址版本 `sha256:<16 hex>` 与 declaredVersion；重复 id 抛 `COLLAB_STANDARD_DUPLICATE`。
- 审批权限：标准 owner 可直接批准；其他审批人必须由 `lib/rbac-decision.js` 对 `action=update`、`resource=standard:<id>` 返回 allow；缺少审批人 `COLLAB_STANDARD_APPROVER_REQUIRED`，权限不足 `COLLAB_STANDARD_APPROVAL_FORBIDDEN`。
- PG 表（共享 5432 facet 库）：`collab_standards`（active_version 指针）、`collab_standard_versions`（不可覆盖版本历史 + 内容 + 审批）、`collab_standard_revisions`（proposed/approved/rejected）、`collab_standard_events`（append-only 事件）。
- 刷新 `refreshStandardsCatalog`：未变化幂等不改变 `updatedAt`；内容变化新增版本、旧版本标记 `superseded` 但内容保留，并写 `standard_version_changed` 事件；首次入目录写 `standard_version_discovered`。
- 修订流：`createRevision`（proposed）→ `rejectRevision` → `createRevision`（resubmit）→ `approveRevision`（切换 active_version 并新增 effective 版本）；无变化、版本冲突、重复审批分别以 `COLLAB_STANDARD_NO_CHANGE` / `COLLAB_STANDARD_VERSION_CONFLICT` / `COLLAB_STANDARD_REVISION_STATE` 拒收。提交/拒绝/批准事件均携带 `previousVersion/version/revisionId/approval` 引用。
- 标准叙事：Work Narrative 新增 `standard` kind（`narrativeId=standard:<standardId>`，space=`collab-standards`），`work_narratives.kind` CHECK 约束自动兼容迁移；标准目录变化与修订审批写入同一叙事时间线，看板类型映射含「标准」。
- 上下文包解析：`buildContextPack({..., standardsCatalog})` 与 `loadNarrativeContext({..., standardsStore})` 将叙事引用的标准解析为目录 `active_version` 且 `effective` 的版本（`versionSource=registry`）；proposed/rejected/draft/superseded 不进入生效标准。CLI/HTTP/MCP context 均接入目录解析。
- 入口：`facet standards <list|show|refresh|revisions|propose|approve|reject>`；HTTP `GET/POST /api/collab/standards*`：
  `GET /api/collab/standards?kind=&status=&q=&limit=`、`GET /api/collab/standards/:id`、`GET /api/collab/standards/:id/revisions`、`GET /api/collab/standards/revisions`、`POST /api/collab/standards/refresh`、`POST /api/collab/standards/revisions`、`POST /api/collab/standards/revisions/:id/approve`、`POST /api/collab/standards/revisions/:id/reject`。鉴权同叙事接口；错误码映射 400/401/403/404/503（同 digestId 内容冲突按 target 返回 `conflict` 且不覆盖）。
- 测试：`test/collab-standards-core.test.mjs`、`test/collab-standards-pg.test.mjs`、`facet/collab-standards-routes.test.mjs`。

## 长期协作 P3：统一待拍板队列与决策闭环（2026-12-26，change `facet-collab-attention`）

### 统一队列（`collab-attention/1`）

- 纯核心 `lib/collab-attention.js`：五类来源 `goal_decision`（目标决策包）、`tide_landing_approval`（Tide 落地审批）、`fleet_escalation`（fleet 值守升级）、`standard_revision`（标准修订）、`manual_request`（人工请求）。稳定 `itemId`：`goal:<goalId>:decision:<reason>:<decisionAtMs>`、`tide:<changeId>:landing`、`fleet:<agentMessageId>`、`standard:<standardId>:revision:<revisionId>`、`manual:<time36>:<rand>`；`dedupeAttentionItems` 按 itemId 后写覆盖，`sortAttentionItems` 为 pending 优先、紧迫度（优先级 + 超时 + 等待时长）降序、deadline/createdAt/itemId 升序。
- SLA 与 profile：默认 `system-default@v1`，按类别 SLA（goal 24h / tide 8h / fleet 30m / standard 48h / manual 24h）；`FACET_ATTENTION_SLA_JSON` 可覆盖；显式 profile 缺省类别回退默认并标 `profileFallback:true`。每项保存 `profileId/profileVersion/profileFallback/slaMs/deadlineAt`。
- 权限区分：owner、协作 owner（`FACET_COLLAB_ATTENTION_OWNERS`/`FACET_COLLAB_OWNERS`，默认 `owner@local`）或 `lib/rbac-decision.js` 对 `update attention:<itemId>`（标准修订为 `update standard:<standardId>`）allow 才可拍板；其余项仍出现在队列但 `actionable=false`、`permission.reason` 标明只读原因；终态项 `item_not_pending`。
- 只读来源采集 `lib/collab-attention-sources.js`：Goal 仅收集 paused 且带 `decision` 的目标；Tide 收集 `phase=landing` 的 change；fleet 收集 `agent_messages` 中未解决的 `form=alert`（steward-duty 值守升级）；标准收集 `proposed` 修订；单一来源失败进入 `errors`，不阻断其余来源。
- 指标：`computeAttentionMetrics` 输出 `attention_queue_pending_count`、`overdue_pending_count`、`escalated_total`、`actions_total`、`decisions_total`、`pending_decision_age_p95_hours`、`decision_latency_p95_hours`、`overdue_decision_rate`、`byKind`、`profileId/profileVersion`；分母为 0 时 p95/rate 返回 `null`。

### PostgreSQL 投影与闭环

- 共享 5432 facet 库三表（`lib/collab-attention-store.js`）：`collab_attention_items`（PK item_id，来源/叙事/话题/owner/status/priority/SLA/deadline/决策字段/metadata）、`collab_attention_actions`（PK action_id，approve/reject/assign，actor/target/reason/agent_message_id）、`collab_attention_escalations`（PK escalation_id，UNIQUE(item_id, level)，记录 profile/SLA/deadline/overdue/escalatedTo）。无 PG 抛 `COLLAB_ATTENTION_PG_REQUIRED`。
- `syncDerivedItems`：按稳定 itemId upsert；新项插入、pending 源字段更新（保留 assignee/升级字段，jsonb metadata 稳定比较避免误更新）、终态跳过、来源不再 pending 的派生项自动 `cancelled`（`decision_action=source_resolved`）；手工项不自动取消。
- 动作编排 `lib/collab-attention-actions.js`：`decideAttentionItem` 支持 approve/reject/assign；首次动作写 `collab_attention_actions`（actionId=`<itemId>:<action>`，assign 带目标）、写带 actor/time/reason 的叙事事件（`attention_approved/rejected/assigned`）并同步智语话题、写/关联 `agent_messages` 账本（notice，dedupeKey=`attention:<actionId>`；fleet 拍板直接复用并 resolve 源 alert，不重复写 notice）；重复同一动作幂等返回 `idempotent:true`，已决后换动作冲突 `409 COLLAB_ATTENTION_ALREADY_DECIDED`；无权限抛 `403 COLLAB_ATTENTION_FORBIDDEN`。
- 来源回写：标准修订 approve/reject 调用 `standardsStore.approveRevision/rejectRevision`（协作 owner 自动生成 allow 策略，写标准叙事事件）；Goal approve 调用 `resumeGoal`（非 paused 记为 skipped）；fleet approve/reject resolve 源 alert；Tide 落地审批记录决策事件与账本，实际合并仍由 Tide 合并门执行。
- 超时升级 `scanAttentionEscalations`：pending 超过 deadline 生成一条 level=1 升级记录（escalatedTo=assignee/owner），写 `attention_escalated` 叙事事件并同步话题；重复扫描按 `(item_id, level)` 幂等。
- 手工请求：`createManualAttentionItem` 创建 `manual_request`，立即写 `attention_requested` 叙事事件并同步智语话题，进入同一队列与决策闭环。

### 入口与看板

- HTTP（`facet/collab-attention-routes.js`）：`GET /api/collab/attention?status=&kind=&q=&actionable=&limit=`、`GET /api/collab/attention/metrics`、`GET /api/collab/attention/:id`（含 actions/escalations/narrative/events）、`POST /api/collab/attention/sync`（`scan` 为别名，采集→同步→SLA 扫描→指标）、`POST /api/collab/attention/manual`、`POST /api/collab/attention/:id/approve|reject|assign`。鉴权同叙事接口：匿名 401（不打开 store）、缺 PG 503、非法参数 400、无权限 403、不存在 404、冲突 409。列表每项含 `kind/sourceRef/narrativeId/waitedSince/waitedSinceIso/waitedMs/owner/sourceOwner/assignee/deadline/deadlineIso/status/overdue/overdueMs/urgencyScore/permission/actionable/narrativeUrl/sourceLink/topicRoomId/topicUrl`，`profile` 暴露生效交互 profile；客户端 profile 覆盖默认关闭，仅 `allowProfileOverride` 或 `FACET_ATTENTION_ALLOW_PROFILE_OVERRIDE=1` 时接受。
- CLI：`facet attention <list|scan|sync|metrics|create|approve|reject|assign>`，输出单行 JSON；支持 `--url --actor --collaboration-owners --status --kind --q --limit --title --summary --owner --priority --item-id --assignee --reason --no-topic --no-narrative`。
- 看板 `/work-narratives`：页头新增视图切换「持续叙事 / 待拍板队列」，`?view=attention` 直达 attention 视图。顶部 KPI 展示待拍板、超时、SLA 升级、已拍板动作、等待/拍板耗时 p95、超时拍板率与生效 profile/SLA；左列表按紧迫度展示来源徽标、可拍板/只读、责任人与等待时长、deadline/超时、来源引用；支持来源/状态/「仅我可拍板 / 仅只读」/搜索筛选与「新建人工请求」。详情展示来源链接、叙事链接、智语话题链接、权限说明、SLA 升级记录、拍板记录与最近叙事事件；可拍板项提供原因输入、指派对象输入与「批准 / 拒绝 / 指派」按钮，只读或终态项禁用并说明原因；动作成功/幂等/失败均有 toast 并刷新队列与详情。`?narrative=<id>` 可直接打开对应叙事。
- 测试：`test/collab-attention-core.test.mjs`（6 项）、`test/collab-attention-pg.test.mjs`（4 项真实 PG 闭环，含五源采集、标准/Goal/fleet 回写、SLA 升级与幂等）、`facet/collab-attention-routes.test.mjs`（7 项鉴权/列表/详情/动作/同步/错误映射/看板静态契约）。

```bash
TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-attention-core.test.mjs test/collab-attention-pg.test.mjs facet/collab-attention-routes.test.mjs
node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict
openspec validate facet-collab-attention --strict
```


## 长期协作 P4：企业/角色交互 profile 与可审计差异（2026-12-26，change `facet-collab-profiles`）

### 数据模型（`collab-profile/1`）

- 纯核心 `lib/collab-profiles.js`：版本化配置由四段组成——`board`（density `compact|comfortable|executive`、layout `timeline|cards|digest`、defaultView `narratives|attention`、defaultFilters `{kind,status,onlyMine}`、visibleFields 子集必含 `title`）、`notifications`（channels `in_app|zhiyu_topic|agent_message`、cadence `instant|15m|hourly|daily`、quietHours `{start,end,timezone}`、digestPeriod `daily|weekly|monthly`）、`escalationSlaByKind`（五类 attention kind 的正整数毫秒 SLA）、`context`（tokenBudget 300–12000、language `zh-CN|en`）。
- 字段级校验 `validateProfileConfig` 返回 `{path, code, message}[]`：未知渠道 `UNKNOWN_CHANNEL`、非法节奏 `INVALID_CADENCE`、缺失/非正 SLA `MISSING_SLA`/`INVALID_SLA`、非法预算/语言/密度/布局/字段、未知字段与 duplicate/缺失 title；`normalizeProfileDraft` 禁止 `system-default` 保留 id 并检查跨租户 `scope.tenantId` (`CROSS_TENANT`)；`profileWriteAuthorization`：platform-admin 可跨租户，协作 owner（默认 `owner@local`）或 enterprise-admin 仅本租户。
- 解析 `resolveProfileFromCandidates`：显式 `profileId` 可 pin `vN`/`N`；否则按 active 且 tenant+role+generation 匹配（role 2 分、generation 2 分）；缺失/版本不存在/格式非法/无匹配均回退 `system-default@v1` 并标 `profileFallback:true`、`profileSource:"system-default"`、`fallbackReason`。
- 可审计与计划：`compareProfiles` 输出 `collab-profile-diff/1` 路径 diff；`evaluateQuietHours` 时区与跨午夜感知（时区通过 Intl 计算偏移）；`planProfileNotifications` 输出 channels/cadence 间隔/digest 窗口/`deliverNow`/`suppressedReason:"quiet_hours"`；`buildProfileDigest` 同输入同 now 字节稳定，支持 zh-CN/en 文本与 `[nar:...]`/`[att:...]` 引用。

### PG 存储与审计

- `lib/collab-profiles-store.js` 在共享 5432 facet 库维护 `collab_profiles`（tenant_id+profile_id、active_version 指针、scope）、`collab_profile_versions`（tenant+profile+version、active/superseded、content_hash、config JSONB 永不覆盖）、`collab_profile_events`（event_id、action `profile_created|profile_updated`、actor、previous_version、diff、metadata）。
- `saveProfile`：同内容 hash 幂等 `unchanged:true`；合法更新递增版本并 superseded 旧版；非法抛 `COLLAB_PROFILE_INVALID` + `fieldErrors` 且 active 不变；合法保存写审计事件并 upsert `kind=profile` 叙事（ID `profile:<tenant>:<profileId>`）追加 `profile_created`/`profile_updated` 事件（带 diff 证据）；叙事写失败不失败保存，返回 `narrativeError`。
- Work Narrative `NARRATIVE_KINDS` 增加 `profile`（label「交互配置」），表 CHECK 与增量 DO 迁移同步升级。

### 消费面

- **看板 `/work-narratives`**：按 URL `?profileId=&profileVersion=&tenantId=&role=&generation=` 调用 `GET /api/collab/profiles/resolve` 与列表接口；应用 `board.density/layout/defaultFilters/visibleFields`（`body[data-density|data-layout]`、`hide-f-<field>` 类与 `data-field` 标注）、`context.language`（中英切换 chrome/徽标/列表详情/attention KPI 文案），显示 `profileId@profileVersion` banner 与 `profileFallback=true` 显式提示；提供 `/api/collab/profiles` 驱动的 profile 切换器并更新 URL；保留 `?view=attention`、`?item=`、`?narrative=` 与既有截图行为。
- **叙事列表/context 路由**（`facet/narrative-routes.js`）：列表显式 profileId 时应用 profile `defaultFilters`（非 standard → excludeKind standard；status 等）并返回 `profile` meta + `profileFilterApplied`；`/:id/context` 解析 profile，把 `profileConfig/profileFallback/language` 传入 `buildContextPack`，未显式 tokenBudget 时使用 profile 预算，Markdown 与 harness prompt 按 language 输出，响应带 `context.profile` 与顶层 `profile` meta；PG 不可用且显式 profileId 保留旧式透传以兼容旧测试。
- **Attention 路由**（`facet/collab-attention-routes.js`）：list/metrics/sync/manual 显式 `profileId` 时从 profile store 解析 `escalationSlaByKind` 映射为 `slaMsByKind`，响应 `profile` 增加 `slaSource/slaMsByKind` 并记录于 sync/metrics；未显式 profileId 保持 O4 `allowProfileOverride` 默认关闭行为。
- **摘要/审计/diff**：`GET/POST /api/collab/profiles/digest`（`format=md|json`，合并叙事与 attention 数据）；`GET /api/collab/profiles/diff?left=id@vN&right=id@vM`；`GET /api/collab/profiles/audit`；`GET/POST /api/collab/profiles[/validate|/resolve]`；`GET /api/collab/profiles/:id?version=`。
- **CLI**：`facet profiles <list|show|resolve|validate|save|diff|audit|digest>`（`--file --profile-id --version --role --generation --tenant --now --format --actor --url`），单行 JSON 输出；save 同时写 profile 叙事。
- **测试**：`test/collab-profiles-core.test.mjs`（6 项）、`test/collab-profiles-pg.test.mjs`（真实 PG：版本不可覆盖/审计/叙事/fallback/非法字段）、`facet/collab-profiles-routes.test.mjs`、`test/collab-profiles-consumers.test.mjs`（context pack 预算/语言），并回归 `facet/work-narrative-routes.test.mjs`、`facet/collab-attention-routes.test.mjs`、`test/work-narrative-context.test.mjs`。

```bash
TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-profiles-core.test.mjs test/collab-profiles-pg.test.mjs test/collab-profiles-consumers.test.mjs facet/collab-profiles-routes.test.mjs facet/work-narrative-routes.test.mjs facet/collab-attention-routes.test.mjs
node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict
openspec validate facet-collab-profiles --strict
```


## 长期协作 P5：长期记忆与知识库回写/检索（2026-12-26，change `facet-collab-memory`）

### 核心模型（`collab-memory/1`）

- 纯核心 `lib/collab-memory.js`：`normalizeDigest` 把叙事摘要（`buildNarrativeDigest`）或交互 profile 摘要归一为 `collab-memory-digest/1`：`digestId/narrativeId/tenantId/title/body/kind/asOf/eventIds/standardVersions/contentHash/metadata`；`metadata` 固定包含 `digestId/narrativeId/tenant/as_of/kind/eventIds/standardVersions/source:"work_narrative_digest"`（profile 摘要另带 `profileId/profileVersion`）。`contentHash` 为规范化 JSON 的 SHA-256，与数组顺序无关；同一 digestId 不可改内容（内容修订必须生成新 digestId）。
- 稳定引用：`memory:collab:<tenant>:<digestId>` 与 `knowledge:collab:<tenant>:<digestId>`；`buildWritePayload` 为 fd-memory 产出 `memory_write_page` 参数（`type:"note"`, `title`, `body`, `tags`, `metadata` 含 `localRef` 与 `supersedes`），为文档库产出 `writeDocument` 参数（同 metadata）。
- 检索：`buildNarrativeQuery` + `scoreEntry`/`rankEntries`（同 narrativeId 1000 分、文本/标准版本命中加分、superseded 扣 500 分，仅相关项返回；recency 仅作 tie-breaker），`entryToCitation` 输出 `kind/ref/title/sourceRefs/digestId/narrativeId/tenantId/asOf/standardVersions/source/externalRef`；`buildRetrievalDescriptor` 输出 `status ok|degraded|unavailable`、`degraded/available`、`reason`、`sources`、`counts`、`refs`，无法取得时不编造引用。
- 适配器 `lib/collab-memory-adapters.js`：默认 memory 适配器复用 `steward-memory-bridge` 的岗位令牌（`STEWARD_ROLE_TOKEN_<ROLE>` → `role-tokens.json`，默认角色 `steward`，可用 `FACET_COLLAB_MEMORY_ROLE` 覆盖）与本机 fd-memory MCP（`memory_write_page` 写、`memory_query` 健康探针），缺令牌/不可达抛 `COLLAB_MEMORY_ADAPTER_UNAVAILABLE/FAILED` 或返回显式 unavailable；knowledge 默认为本地 PG 文档库适配器（返回 `knowledge:collab:...` 引用，`backend:"facet-pg"`）；全部可注入替换。

### PG 存储与写回语义

- `lib/collab-memory-store.js` 在共享 5432 facet 库维护三表：`collab_memory_jobs`（唯一 `(tenant_id,digest_id,target)`，`status pending|succeeded|failed`、`attempts`、`last_error`、`content_hash`、`metadata`、`ref/external_ref`、`supersedes` JSONB）、`collab_memory_entries`（唯一 `(tenant_id,target,digest_id)`，仅在适配器成功后写 active；`status active|superseded`、`superseded_by_digest_id`、`superseded_at`，永不删除旧页）、`collab_memory_retrievals`（`retrieval_id`、`tenant_id`、`narrative_id`、`actor`、`profile_id/profile_version`、`query`、`status`、`reason`、`sources`、`memory_refs/knowledge_refs`、`result_count`）。所有 SQL 读写强制携带 `tenant_id`。
- `lib/collab-memory-service.js`：`writebackDigest` 逐 target 执行 `beginWriteback`（已成功且同 hash → `duplicate:true` 不调适配器；同 digestId 不同 hash → `conflict` 不调适配器；否则记录 pending 并计算同叙事同 target 的 active 旧 digest 为 `supersedes`）→ 调适配器 → `markWritebackSucceeded` 在同一事务里更新 job、将旧 active 条目标 superseded 并 upsert 新 active 条目；适配器失败 `markWritebackFailed` 记录错误并返回 `status:"failed", retriable:true`，HTTP 仍 200 不破坏叙事同步。`retryWritebackFromStore` 从已存 job 的 title/body/metadata 重建 digest 重试失败/待处理 target。`retrieveMemoryKnowledge` 并发探测 memory/knowledge 健康与本地租户索引检索、按需写检索审计并返回 `{descriptor,citations,entries}`。
- 失败/降级语义：适配器失败不伪造成功、不写 active entry；检索时适配器不可用但本租户有索引引用 → `degraded` 并标来源状态/原因；适配器不可用且无引用 → `unavailable` 且 `citations=[]`；检索审计记录 actor/profile/query/status/sources/refs，可通过接口/CLI 核对。

### HTTP / CLI / 上下文包 / 看板

- HTTP（`facet/collab-memory-routes.js`）：`POST /api/collab/memory/writeback`（支持 `{digest,tenantId,targets}` 或 `{narrativeId,kind,from,to,tenantId,targets}` 由叙事摘要生成并补 `standardVersions`）、`POST /api/collab/memory/retry`、`GET /api/collab/memory/writebacks`、`GET /api/collab/memory/retrievals`、`GET /api/collab/memory/search?narrativeId=&q=&target=&limit=&includeSuperseded=`、`GET /api/collab/memory/stats`。鉴权同叙事/attention：匿名 401、缺 PG 503、非法 400、跨租户 403（platform-admin 可跨租户）、不存在 404、digest 冲突 409；适配器失败在 200 响应体返回 `status:"partial|failed", retriable:true`。
- CLI（`facet collab-memory <writeback|retry|search|list|retrievals|stats>`，`facet/cli/collab-memory-commands.mjs`）：支持 `--digest-file --narrative-id --kind --from --to --tenant --targets --target --limit --status --digest-id --include-superseded --actor --url`，单行 JSON 输出。
- Context pack：`buildContextPack({extraCitations, memoryRetrieval})` 把检索引用合并进 `citations.memory/knowledge`（按 `kind:ref` 去重并合并 eventIds/sourceRefs），包内增加可选 `memoryRetrieval` 描述符，Markdown 增加「长期记忆与知识检索 / Long-term memory & knowledge retrieval」段（显示 status、degraded、原因、来源状态与引用计数）；`loadNarrativeContext({withMemoryRetrieval:true,memoryStore,memoryAdapters,memoryActor,profileId,profileVersion})` 自动按租户检索并写审计，审计 id 不进入内容寻址 pack（通过返回值 `memoryAudit` 单独暴露），保持同一状态 pack 字节稳定；`GET /api/work-narratives/:id/context` 默认启用检索（`?memory=0` 可关闭），无 memory store 时返回显式 `unavailable/memory_store_unavailable` 不清空既有引用。
- 看板 `/work-narratives`：详情新增「长期记忆与知识引用」面板（`ok/degraded/unavailable` 状态徽标、来源健康与原因、引用条目的 ref/title/digestId/as_of/source/standards/事件引用、审计状态与刷新按钮），每份摘要（含 `digestId`）新增「回写记忆/文档库」按钮调用 writeback 并 toast 幂等/成功/部分失败结果；面板检索带当前 profile 参数与 narrativeId，跨租户/降级/不可用均显式显示。
- 测试：`test/collab-memory-core.test.mjs`、`test/collab-memory-pg.test.mjs`（真实 PG：幂等/修订 supersede/冲突/失败重试/跨租户/降级与审计）、`facet/collab-memory-routes.test.mjs`、`test/collab-memory-consumers.test.mjs`（context pack 与 CLI）。

```bash
TIDE_ALLOW_PG_IN_TESTS=1 node --test test/collab-memory-core.test.mjs test/collab-memory-pg.test.mjs test/collab-memory-consumers.test.mjs facet/collab-memory-routes.test.mjs facet/work-narrative-routes.test.mjs test/work-narrative-context.test.mjs facet/collab-profiles-routes.test.mjs facet/collab-attention-routes.test.mjs
node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict
openspec validate facet-collab-memory --strict
```

## 长期协作 P6：分世代/分企业 profile 的长期协作指标快照与看板（2026-12-26，change `facet-collab-metrics`）

- **指标核心** `lib/collab-metrics.js`：读取 `docs/long-term-collaboration-metrics.yaml`（catalog version 4，metric_schema_version 1，35 指标/7 族）并校验；`buildMetricDimensions`/`computeCohortKey` 固定必填维度顺序生成 `coh:<sha256前24hex>`（tenantId 入 key，跨租户不合并）；`computeMetricRows` 从叙事/事件/读取/摘要/投影运行/attention/标准/记忆/goal rounds/tide changes/work tasks/comparisons 计算指标，缺失源显式 `value:null, dataQuality.status:"missing"`、分母 0 为 null、空数据源 count 为 0；`buildMetricSnapshot` 输出 `collab-metric-snapshot/1`（含 catalog/definition version、window、逐指标 value/numerator/denominator/sourceCounts/dataQuality/metricMeta、summary、completeness）；`compareMetricSnapshots` 输出 `collab-metric-comparison/1`（generation/profile 两模式、guardrail_breach/freshness_or_decision_degradation/north_star_drop/small_sample 规则、跨租户/跨口径校验）。
- **PG 存储** `lib/collab-metrics-store.js`：共享 5432 facet 库 `collab_metric_snapshots`（PK cohort_key+window_start+window_end+metric_id+metric_schema_version，幂等 upsert、跨 schema 保留、`loadSnapshotByCohort` 归一 snake_row→snapshot）与 `collab_metric_comparisons`（幂等审计 `cmp:<hash24>`，`xmax<>0` 标记重复更新）；`loadMetricData` 对非 default 租户按 `metadata->>'tenant'`/`tenant_id`/goal contract 严格过滤，tide/work 数据库可选且缺 URL 只记 `sourceErrors:NO_URL` 不伪造指标；`resolveProfileContext` 读 `collab_profiles`+`collab_profile_versions`，未知 profile 回退 `system-default@v1` 并标记。
- **HTTP / CLI**：`facet/collab-metrics-routes.js` 注册 `GET /api/collab-metrics`（计算+落快照）、`/compare`、`/cohorts`、`/catalog`，鉴权/错误码/跨租户 403/schema 409/profile 解析同 O4–O6 约定；`facet collab-metrics snapshot|cohorts|compare|catalog|show` CLI 单行 JSON 输出，支持窗口/世代/profile/harness/role/URL 等参数。
- **看板**：`observability.html` 新增 `#collab-metrics` 面板（筛选、口径/目录/完整性/缺失 pills、北极星/护栏/有值/缺失卡片、7 族摘要、指标明细表、cohort 对比区与回退规则标签；`null` 显示 `—`、失败显式报错不渲染 0）；`/work-narratives` 头部新增「长期协作指标 →」入口与「新鲜度 SLO 5 分钟 · 待拍板 N」提示。
- **测试**：`test/collab-metrics-core.test.mjs`、`test/collab-metrics-pg.test.mjs`（真实 PG）、`facet/collab-metrics-routes.test.mjs`、`facet/observability-html.test.mjs`、`test/work-narrative-board-polling.test.mjs`。

```bash
TIDE_ALLOW_PG_IN_TESTS=1 TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_USER=chengsishi TIDE_PG_DATABASE=facet node --test test/collab-metrics-core.test.mjs test/collab-metrics-pg.test.mjs facet/collab-metrics-routes.test.mjs facet/observability-html.test.mjs test/work-narrative-board-polling.test.mjs
node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict
openspec validate facet-collab-metrics --strict
```


## 长期协作 P7：上下文加载遥测补齐（2026-12-26，change `facet-collab-metrics-telemetry`）

- **访问日志** `lib/collab-context-access.js`：`collab_context_pack_access` 记录每次 context pack 加载（HTTP JSON/Markdown、CLI、work-session 注入），带 `context_pack_version/token_budget/estimated_tokens/trimmed/within_budget/source/format/session_id/task_id/profile/harness/standards`；记录失败永不阻断上下文返回，JSON 响应成功记录时附带 `contextAccess:{recorded,accessId}`。
- **指标消费**：`lib/collab-metrics-store.js` 的 `loadMetricData` 读取窗口内访问日志；`lib/collab-metrics.js` 用其计算 `context_budget_compliance_rate`（真实值）与 `context_pack_load_rate`、`north_star_continuation_success_rate`（partial 代理），并新增 `scanStandardReferences` 扫描叙事/事件/访问日志中的标准引用解析 `standard_reference_resolution_rate` 与 `standard_drift_count`。
- **测试**：`test/collab-metrics-core.test.mjs`、`test/collab-context-access-pg.test.mjs`、`facet/work-narrative-routes.test.mjs`。


## 长期协作 P8：通知中心与降噪遥测（2026-12-26，change `facet-collab-notification-center`）

- **核心与存储** `lib/collab-notifications.js` + `lib/collab-notifications-store.js`（`collab-notification/1`）：将 attention 待拍板项与 profile 摘要转成确定性通知意图，按 profile 渠道/节奏/静默时段规划投递；PG 两表 `collab_notifications` 与 `collab_notification_receipts` 逐渠道记录回执（`in_app` 真实 delivered，`zhiyu_topic`/`agent_message` 显式 `pending_adapter`）；支持 `deliverDue`、ack（幂等）、feedback（useful/noisy/muted）、噪音标记与租户/收件人校验。
- **HTTP / CLI**：`GET /api/collab/notifications`、`GET /api/collab/notifications/:id`、`POST /api/collab/notifications/emit`、`POST /api/collab/notifications/deliver-due`、`POST /api/collab/notifications/:id/ack`、`POST /api/collab/notifications/:id/feedback`；CLI `facet collab-notifications <list|emit|deliver-due|ack|feedback>`。
- **自动发射/确认**：`POST /api/collab/attention/manual` 创建成功即发射；`/sync|/scan` 对 pending 项幂等发射且失败不阻断；`POST /api/work-narratives/:id/read` 批量确认本叙事 delivered in_app 回执；`POST /api/collab/profiles/digest` 带 `notify` 时发射摘要通知。
- **看板**：`/work-narratives` 新增「通知中心」视图（`view=notifications`）：KPI、状态/未读筛选、列表、详情渠道回执表与确认已读/有用/噪音/静音按钮，tab 带未读数 badge。
- **指标**：`notification_ack_rate`、`notification_ack_latency_p50_minutes`、`noise_ratio` 由 `collab_metrics` 按通知回执真实计算（partial，有源无送达/无确认显式 null）；指标目录 version 6、蓝图 version 9。

```bash
TIDE_ALLOW_PG_IN_TESTS=1 TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_USER=chengsishi TIDE_PG_DATABASE=facet node --test test/collab-notifications-core.test.mjs test/collab-notifications-pg.test.mjs facet/collab-notifications-routes.test.mjs test/collab-metrics-core.test.mjs test/collab-metrics-pg.test.mjs facet/work-narrative-routes.test.mjs facet/collab-attention-routes.test.mjs
node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict
openspec validate facet-collab-notification-center --strict
```
