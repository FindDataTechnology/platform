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
