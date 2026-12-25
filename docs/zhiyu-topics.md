# 智语话题/事项消息中心（zhiyu-topics）

> 目标：给「人 ↔ 智能体、智能体 ↔ 智能体」的长期交流一个类似 Slack/Mattermost 的话题/事项空间，但不复刻 Mattermost、不把 Mattermost 接回主干；第三方插件直接接入公司已有的连接器项目 **open-connector-mt**（`~/finddata/open-connector-mt`），不另造插件目录与凭据库。

## 1. 定位与边界

- **一个话题/事项 = 一个长期存在的智语房间**。复用 `zy_rooms` / `zy_room_messages` / `zy_room_members` / 身份归并 / IM 入站 / widget / durable outbox，不建第二套消息账本。
- 话题不会因空闲自动结束（`idle_minutes = 0`）；状态在 `open | resolved | archived` 之间由 owner 切换。
- **公共内容**放房间时间线；**必须处理、逾期要追的义务**仍走平台级 `agent_messages`，话题消息可引用它，不新增义务系统。
- **人**沿用站内用户席位；**智能体**沿用房间 agent 席位或 comm adapter 机器通道；连接器入站消息归属于 `connector:<provider>` 的 agent 席位（`kind=agent`, `fromAgent=1`），不会伪装成人。
- **第三方插件是边缘适配器**：provider 目录、OAuth/API key、Action 执行都在 open-connector-mt；智语只保存 provider/action 路由、输入模板、运行记录和入站 token 哈希。凭据不经过智语。
- Mattermost 不在链路上；智语是产品层，消费平台统一交流内核与 open-connector 的连接器能力。

## 2. 数据模型（`gateway/zhiyu/store.js`，启动时幂等迁移）

- `zy_rooms` 新增：`room_kind`（`chat` 默认 / `topic`）、`topic_status`、`topic_tags` JSON、`topic_refs` JSON。
- `zy_room_messages` 新增：`pinned`、`pin_kind`（`conclusion | important`）、`pinned_at`、`pinned_by`；消息行仍是唯一事实来源。
- `zy_topic_plugins`：话题绑定的 open-connector Action / 入站 webhook（`direction = outbound | inbound | both`，`input_template`、`connection_name`、`inbound_token_hash`、`last_status`/`last_direction`/`last_error`）。
- `zy_topic_plugin_runs`：每次出站执行/入站写入的审计（请求、响应截断、错误、方向）。
- `zy_topic_inbound`：`(plugin_id, external_id)` 唯一，连接器/邮箱重试幂等去重。
- `zy_topic_plugin_state`：自动入站触发器的持久化游标（`plugin_id` 主键、`checkpoint`、`last_polled_at`、`last_error`）；删除插件时级联删除。
- `zy_topic_subscriptions`：话题智能体订阅（`room_id`、`name`、`target_ref`、`mode = triage | digest`、`sources` JSON、`batch_size`、`window_seconds`、`instructions`、`enabled`、`last_run_at`/`last_status`/`last_error`/`last_handled_seq`），带 `room_id` 与 `enabled` 索引。
- **持久化后端（PostgreSQL-only）**：`gateway/zhiyu/store.js` 经 `lib/zhiyu-pg-store.js` 的 `openZhiyuDatabase()` 只连 PostgreSQL，运行期已移除 SQLite 回退（`ZHIYU_STORE_BACKEND=sqlite` 直接报错）。运行期必须配置 `ZHIYU_DATABASE_URL`（或 `ZHIYU_PG_URI` / `ZHIYU_PG_URL` / 离散 `ZHIYU_PG_HOST|DATABASE|PORT|USER|PASSWORD`），否则启动即抛错；共享 5432 单实例的独立 schema（默认 `zhiyu`，`ZHIYU_PG_SCHEMA` 可改），不另起 PG 实例，也不把智语数据混进 `public`。测试运行（`scripts/test-*.mjs` / `node --test` / `ZHIYU_TEST_PG=1`）自动连 `ZHIYU_TEST_PG_URL`（默认 `postgresql://zhiyu@127.0.0.1:5432/zhiyu_test`），按测试文件路径哈希派生独立 schema `zy_t_<hash>`（首次打开清空，进程退出 DROP），不触碰 live `zhiyu`。PG 方言改写（`pragma_table_info`、`IS ?` → `IS NOT DISTINCT FROM ?`、`INSERT OR IGNORE`、`ON CONFLICT` 列限定、NUL 哨兵转 `null`、`SUM` 转 `BIGINT` 等）集中在 `lib/zhiyu-pg-store.js` 与 `gateway/zhiyu/store.js`。SQLite 仅保留在离线迁移工具 `scripts/zhiyu-sqlite-to-pg.mjs` 中作为一次性迁移源。
- **消息站内通知**：`messageAppend` 在写入非重复的共享 `human`/`agent` 话题消息时，向话题内活跃 user 成员与 owner 邮箱（排除发送者本人）写入 `zy_notifications`：`type = topic_message`，`payload = {roomTitle, topicId, seq, from, kind, preview, source}`；通知写入失败只 warn，不影响消息投递。`GET /api/zhiyu/notifications?unread=1` 可查到，`POST /api/zhiyu/notifications/read-all` 会把 `topic_message` 一并清掉（`BROWSE_CLEARABLE_TYPES`）。
- **新成员未读基线**：`topicReadInfo` 读取 `joined_at` 与 `history_grant`；非 `history_grant=full` 的成员加入时，以 `created_at <= joined_at` 的最大消息 seq 作为 `baselineSeq`，未读游标从 `max(lastReadSeq, baselineSeq)` 之后计算，因此新成员不会继承加入前的历史未读，也看不到加入前未读通知；`full` 授权成员仍可读全部历史并参与未读统计。话题详情返回 `read:{lastReadSeq, baselineSeq, unreadCount}`。

## 3. 接入 open-connector-mt

`gateway/zhiyu/open-connector.js` 是 HTTP 客户端：

| 环境变量 | 说明 |
|---|---|
| `OPEN_CONNECTOR_URL` | open-connector-mt 运行时地址，例如 `http://127.0.0.1:3311`（未设置时接口明确返回 503 `open_connector_unconfigured`，不会假装空目录） |
| `OPEN_CONNECTOR_TOKEN` | 可选；设置后以 `Authorization: Bearer` 访问 `/v1/*` |

已对接的 open-connector HTTP 契约：

- `GET /v1/health`
- `GET /v1/providers`
- `GET /v1/actions/search?q=...&limit=...` / `GET /v1/actions?service=...`
- `GET /v1/actions/:actionId`
- `POST /v1/actions/:actionId`（`{ input }`，可选 `x-oo-connector-alias` 指定连接名）
- `POST /v1/providers/:service/triggers/:triggerId/execute`（`{ operation: "read", config, checkpoint }`，只读轮询触发器；可选 `x-oo-connector-alias`）

本地实测的 open-connector-mt（隔离数据目录，端口 3311）提供 **1574 providers / 18359 actions**；`gmail.send_email`、`slack.post_message`、`feishu_custom_bot.send_text_message`、`netease_mail.send_email` 等 preset 均已校验存在。

### 出站插件

1. 在话题插件面板选 preset 或搜索 open-connector Action；
2. 编辑 JSON 输入模板，支持变量：
   `{{title}}`、`{{status}}`、`{{tags}}`、`{{refs}}`、`{{ownerEmail}}`、`{{message}}`、`{{messageSeq}}`、`{{conclusions}}`、`{{digest}}`、`{{topic.id}}`、`{{topic.url}}`、`{{now}}`；
3. 点击「运行 / 发送摘要」→ 调 `POST /v1/actions/:actionId` → 写 `zy_topic_plugin_runs` + 时间线系统事件 + 更新插件最近状态/方向；
4. 模板含未知变量时直接 400 返回缺失变量列表，避免把空串发到外部；
5. 外部失败（例如 Gmail 尚未绑定 OAuth）返回 502、记录 failed run 与 `lastError`，不会谎报成功。
6. **先预览、再编辑、后发送**：`POST .../plugins/:pluginId/preview`（owner）按所选来源渲染 `inputTemplate` 并返回 `{ok, pluginId, input, seq, source:{kind,seq,preview}}`，不调用外部连接器；来源支持「话题摘要」（置顶结论 + 最近消息的 `digest`）或指定某条置顶结论/重要标记的 `seq`（未知 `seq` 404）。`POST .../run` 接受显式 `input` 对象（替代模板渲染；JSON ≤ 32000 字符，非对象/数组 400），`request.source` 记录 `composer | template`，时间线 `topic_plugin_run` 事件同样写入 `meta.source`；请求体上限 64kb。UI 出站/both 插件卡片上的「预览并发送」可展开 composer：选择摘要或某条结论 → 查看依据预览 → 编辑通用字段（字符串/长文本/数字/布尔/原始数组以逗号分隔，嵌套对象只读 JSON）→ 发送并刷新运行历史/时间线；发送失败时保留编辑内容与错误提示，可直接重试。

### 入站插件（邮箱/第三方触发）

- 创建 `inbound` 或 `both` 插件时签发一次性明文 token（`zyt_<48 hex>`），库里只存 SHA-256；`POST .../inbound-token/rotate` 可轮换，旧 token 立即失效。
- 邮箱桥/连接器触发器/第三方 webhook 调用：

```http
POST /api/zhiyu/topics/inbound/<token>
Content-Type: application/json

{"text":"邮件正文","subject":"可选标题","from":"a@example.com","externalId":"mail-123"}
```

- 返回 `{ok, seq, duplicate}`；同一 `externalId` 重试只返回原 `seq`，不会重复写消息。
- 消息以 `connector:<provider>` 的 agent 席位落入话题时间线，`meta.source` 记录 provider/plugin/from/subject/externalId。
- **自动入站（触发器轮询桥接）**：`inbound` / `both` 插件的 `config.autoInbound` 声明 open-connector 触发器与取正文 Action，智语按 `ZHIYU_TOPIC_INBOUND_POLL_MS`（默认 60000ms）轮询：

```json
{
  "autoInbound": {
    "triggerId": "gmail.on_message_received",
    "triggerConfig": { "maxMessagesPerPoll": 5, "readStatus": "All" },
    "fetchActionId": "gmail.get_message",
    "fetchInputTemplate": { "messageId": "{{event.messageId}}" }
  }
}
```

  - Gmail 预设（`gmail.get_message`、方向 `inbound`）在挂载时自动带上这段配置；`outbound` 插件配置 `autoInbound` 会被 400 拒绝。
  - 轮询顺序：`triggerRead` 读取 `checkpoint` → 按 `externalId` 预判重复 → 对未重复事件用 `fetchActionId`（默认按事件渲染模板）取正文/主题/发件人 → 复用统一入站写入与幂等 → 成功后保存新 `checkpoint`；失败不推进游标并记录 failed run 与 `lastError`。
  - 手动拉取：`POST /api/zhiyu/topics/:id/plugins/:pluginId/poll`（owner），返回 `{ok, fetched, ingested, duplicates, hasMore, triggerId}`。
  - 真实边界：Gmail 需要先在 open-connector 控制台绑定 OAuth 连接；未绑定时本机实测该调用返回 `404 connection_not_found`（"Trigger connection not found."），智语会把它记录为 failed inbound run 与插件 `lastError`，不会伪装成功。

### 智能体插件

- 智能体作为话题房间的 `agent` 席位参与（在房间菜单邀请），其发言走现有 agent 通道；
- 外部智能体/连接器通过入站 webhook 或 comm adapter 的机器通道向话题投递公共信息；
- 真实邮箱/Slack 发送还需在 open-connector 控制台（面板里的「打开连接器控制台」/ `OPEN_CONNECTOR_URL`）绑定对应账号连接。

## 4. HTTP API

话题/事项：

- `POST /api/zhiyu/topics` `{title, tags?, refs?, description?}` — 创建长期话题（owner 自动入席，description 作为首条消息）
- `GET /api/zhiyu/topics?status=open|resolved|archived|all&q=&tag=&pinned=1&unread=1` — 列表（带消息数/置顶数/插件数/最近消息与当前用户的 `read:{lastReadSeq, unreadCount}`）与 `facets: {statuses:{all,open,resolved,archived}, tags:[{tag,count}], pinned, unread}`（facets 基于 `q` 过滤后的结果集、在 status/tag/pinned/unread 过滤之前计算，供页签计数与标签 chips 使用）；`tag` 不区分大小写匹配话题标签，`pinned=1` 只返回有置顶项的话题，`unread=1` 只返回 `read.unreadCount > 0` 的话题。未读按当前用户的 `zy_seat_reads` 游标统计 `seq > lastReadSeq` 的共享 `human`/`agent` 消息，排除系统事件与本人消息（智能体与入站插件消息计入未读）。`q` 同时匹配标题/标签/引用/负责人与消息正文（含置顶结论）；正文命中时每条话题带 `match: {seq, snippet, pinned, pinKind, kind, count}`，置顶结论优先于更新的普通消息，`%`/`_`/`\` 按字面匹配
- `GET /api/zhiyu/topics/:id` — 详情（话题、当前用户 `read`、成员、插件、订阅、结论、`isOwner`）
- `POST /api/zhiyu/topics/:id/read` `{seq?}` — 推进当前用户在话题上的已读游标（最多推进不后退；不传 `seq` 表示读到最新，超出的 `seq` 会被夹到话题最大 seq）；仅话题成员/负责人可调用，非正整数 `seq` 返回 400，非成员 404；响应 `{ok, read:{lastReadSeq, unreadCount}, markedSeq}`。`GET /api/zhiyu/rooms/:id/messages` 拉取消息时同样会推进该席位游标。
- `GET /api/zhiyu/notifications?unread=1` / `POST /api/zhiyu/notifications/read-all` — 站内通知收件箱（话题消息以 `type=topic_message` 写入，payload 带 `topicId`/`seq`/`preview`）；read-all 同时清理 `topic_message` 类通知
- `PATCH /api/zhiyu/topics/:id` `{title?, status?, tags?, refs?}` — owner 修改话题标题/状态/标签/引用，写 `topic_updated` 系统事件
- `POST /api/zhiyu/topics/:id/messages/:seq/pin` `{pinned, kind?}` — owner 置顶/取消；`kind=conclusion`（默认，结论）或 `important`（重要标记）
- `GET /api/zhiyu/topics/:id/conclusions` — 置顶项列表（含 `pinKind`）
- `GET /api/zhiyu/topics/:id/export` — 导出话题公开记录 Markdown：元数据（状态/负责人/标签/引用）、置顶结论与重要标记、仅人/智能体消息的时间线（系统事件不导出，私有消息不导出）；默认返回 JSON `{ok, format:"markdown", filename, markdown, stats:{messages,pinned,conclusions,important}}`，`?download=1` 以 `text/markdown` 附件下载（仅话题成员可访问，非成员 404）

连接器目录：

- `GET /api/zhiyu/connectors/status`
- `GET /api/zhiyu/connectors/providers?q=&limit=`
- `GET /api/zhiyu/connectors/actions?q=&service=&limit=`
- `GET /api/zhiyu/connectors/actions/:actionId`

插件：

- `GET/POST /api/zhiyu/topics/:id/plugins`
- `PATCH/DELETE /api/zhiyu/topics/:id/plugins/:pluginId`
- `POST /api/zhiyu/topics/:id/plugins/:pluginId/preview` `{seq?}` — owner 预览出站插件将要发送的 `input`（按摘要或指定置顶项渲染，不调用外部）；未知 `seq` 404，inbound-only 400，禁用 409
- `POST /api/zhiyu/topics/:id/plugins/:pluginId/run` `{seq?, input?}` — 不传 `input` 时默认取最近一条人/智能体消息或指定 `seq` 渲染模板；传 `input` 时使用显式编辑后的对象（≤32000 字符，非对象 400）
- `GET /api/zhiyu/topics/:id/plugins/:pluginId/runs?limit=` — 单插件运行历史（方向、状态、seq、时间、错误/响应摘要）
- `POST /api/zhiyu/topics/:id/plugins/:pluginId/poll` — 手动拉取一次自动入站触发器（无 `config.autoInbound` 返回 400，插件禁用 409）；响应 `{ok, fetched, ingested, duplicates, filtered, hasMore, triggerId}`，其中 `filtered` 为触发器按过滤条件排除的候选邮件数（如 Gmail 触发器返回的 `filtered`）。
- Gmail 自动收件过滤（`config.autoInbound.triggerConfig`，POST 挂载与 PATCH 修改均校验）：支持 `sender`（≤200 字符，映射 `from:`）、`search`（≤500 字符，Gmail 搜索语法）、`labelNamesOrIds`（最多 20 个非空字符串，每个 ≤100 字符、去重）、`readStatus`（`All|Read|Unread`）、`maxMessagesPerPoll`（1–100 整数）、`includeDrafts`/`includeSpamAndTrash`（布尔）；空 `sender`/`search`/`labelNamesOrIds` 会被丢弃，未知字段或非法类型返回 400。未加过滤条件时不传这些字段即接受全部新邮件；`triggerConfig` 原样转发给 open-connector-mt 的 trigger `read` 调用。
- `POST /api/zhiyu/topics/:id/plugins/:pluginId/inbound-token/rotate`
- `POST /api/zhiyu/topics/inbound/:token` — token 鉴权，无人类会话

话题智能体订阅（owner）：

- `GET /api/zhiyu/topics/:id/subscriptions` — 列出订阅
- `POST /api/zhiyu/topics/:id/subscriptions` — 新建（目标必须是话题内在席 `agent`/`facade` 席位；`mode=triage|digest`；`sources` 为 `human|agent|inbound` 子集；`keywords` 可选，字符串按逗号/顿号/分号/换行分隔或字符串数组，最多 12 个、每个 ≤ 40 字，服务端去重转小写；`batchSize` 1–50；`windowSeconds` 30–86400；`instructions ≤ 2000`）；游标从创建时话题最新消息开始
- `PATCH /api/zhiyu/topics/:id/subscriptions/:subId` — 修改名称、模式、来源、关键词 `keywords`、批量参数、补充要求、启停
- `DELETE /api/zhiyu/topics/:id/subscriptions/:subId`
- `POST /api/zhiyu/topics/:id/subscriptions/:subId/run` — 立即运行；无新消息返回 `200 {ok:true, triggered:false, reason:"no_new_messages"}`；禁用/已在运行 409；派发失败 502
- 后台 `sweepSubscriptions` 按 `ZHIYU_TOPIC_SUB_SWEEP_MS`（默认 8000ms）扫描启用订阅：`triage` 逐条（每批至多 20 条），`digest` 按 `batchSize` 条或 `windowSeconds` 秒批量；通过 `room-router.directiveTurn` 把指令交给目标席位，输出为带 `meta.mode="directive"`、`meta.subscriptionId` 的普通 agent 消息，并写一条 `topic_subscription_ran` 系统事件；输出消息不会被同一订阅再次消费（避免自触发）；失败不推进游标并记录 `lastStatus=failed/lastError`。配置了 `keywords` 的订阅只处理正文或 `meta.source.subject` 命中任一关键词的消息，未命中的消息不会推进游标，也不会触发智能体；派发指令会附加「关注关键词：…」。话题状态为 `archived` 时订阅自动暂停：sweep 跳过且手动 `POST .../run` 返回 `200 {ok:true, triggered:false, reason:"topic_archived"}`，不消耗智能体轮次、不推进游标也不把订阅标 failed；重开话题（`status=open`）后自动从原游标继续处理积压消息。

## 5. 可见面

- `/zhiyu?view=topics`（`TopicsBoard.tsx`）：话题事项列表、状态筛选（页签带计数）、搜索、创建话题；顶部同时显示智语站内通知卡片（`zhiyu-notices`，与房间视图共用）；`topic_message` 通知渲染为可点击项（`zhiyu-notice-topic-link`），点击跳转 `/zhiyu/<roomId>?seq=<seq>` 定位到对应话题消息；展示标签 chips（`#标签 计数`，点击过滤、可清除）与「只看置顶」/「只看未读」开关（均带数量），无结果时提供「清除筛选」；有未读的话题标题旁显示「未读 n」徽标（`zhiyu-topic-unread-<topicId>`）；筛选/搜索写入 URL（`view=topics&status=&tag=&pinned=1&unread=1&q=`），刷新或浏览器返回后自动恢复。搜索命中消息正文/结论时卡片展示命中标记（置顶结论/重要标记优先，分别显示「命中已置顶结论」/「命中重要标记」）、`seq` 与命中次数以及高亮片段；点击带 `match` 的话题卡片会带 `?seq=<命中消息 seq>` 进入房间并定位高亮。
- `/zhiyu/:roomId`（`ZhiyuRoomPage.tsx` + `TopicPanel.tsx`）：话题房间顶部显示状态/标签/引用/置顶数；打开话题房间并在流中看到最新消息时自动调用 `POST /api/zhiyu/topics/:id/read` 推进当前用户已读游标（新消息在房间内到达时也会继续推进），返回列表后未读清零；owner 可「编辑」话题标题/标签/引用（PATCH 保存后房间标题与标签即时刷新、写 `topic_updated` 事件，可取消）、标记已解决/归档/重开（已解决与已归档话题均显示「重新打开」）；归档时订阅面板显示「话题已归档，自动订阅已暂停；重开话题后恢复。」并禁用「立即运行」；展开置顶面板（结论与重要标记分徽标展示，点击条目跳到原消息并高亮；空态提示）；所有成员可点「导出 Markdown」下载完整公开记录；支持 `?seq=N` 深链：目标消息不在当前 tail 窗口时自动向上翻页加载更早消息，找到后滚入视口并高亮（`data-highlighted="true"`）；插件面板可看连接器状态、挂载/启停/运行/轮换/删除插件并复制一次性入站 URL，支持展开每个插件的运行历史、Gmail 自动收件预设与 owner「拉取新邮件」；出站/both 插件卡片提供「预览并发送」composer（选摘要或某条置顶结论/重要标记 → 查看依据预览 → 编辑收件人/主题/正文等字段 → 发送，失败保留编辑内容可重试）；添加 Gmail 自动收件预设时可配置收件过滤条件（发件人、Gmail 搜索、标签、仅未读），已挂载的 Gmail 自动收件插件卡片显示当前过滤摘要与 owner「编辑过滤」内联表单（复用 PATCH，保存后刷新摘要），手动拉取结果提示包含 `过滤 n 条`；顶栏「智能体订阅 (n)」打开 `TopicSubscriptionsPanel.tsx`：订阅列表/状态/游标/关键词/错误、立即运行、启停、编辑、删除与新建表单（含关键词输入；编辑复用 PATCH，可改名称/目标/模式/来源/关键词/补充要求/摘要参数，清空关键词即取消关键词过滤，取消编辑重置表单）；消息气泡支持 owner「设为结论」「设为重要」与对应徽标，取消置顶按类型显示「取消结论」/「取消重要标记」；含「建议结论：」的智能体消息额外提供 owner 一键「采纳为结论」，直接以 conclusion 置顶（幂等，不依赖原置顶状态）。
- 文案已同步五种 locale（`zh-CN` / `en` / `es` / `fr` / `ja`）。

## 6. 本地验证

```bash
# 单测（真实 Express + PostgreSQL 独立临时 schema + 本地假 OpenConnector HTTP 服务）
# 默认连 zhiyu_test（ZHIYU_TEST_PG_URL 可覆盖），每个测试文件派生 zy_t_<hash> schema，进程退出 DROP
node scripts/test-zhiyu-topics.mjs

# 回归
node --test scripts/test-zhiyu-store.mjs scripts/test-zhiyu-rooms.mjs scripts/test-zhiyu-route-assembly.mjs \
  scripts/test-zhiyu-comm-adapter.mjs scripts/test-zhiyu-im-bridge.mjs \
  scripts/test-zhiyu-outbox-db.mjs scripts/test-zhiyu-outbox-metrics.mjs
npx biome check <changed files>
cd web && npx tsc --noEmit

# 环境变量（网关）
#   OPEN_CONNECTOR_URL / OPEN_CONNECTOR_TOKEN（或 ZHIYU_OPEN_CONNECTOR_URL / OOMOL_CONNECT_TOKEN）
#   ZHIYU_TOPIC_SUB_SWEEP_MS（订阅扫描间隔，默认 8000，最小 1000）
#   ZHIYU_TOPIC_INBOUND_POLL_MS（自动入站轮询间隔，默认 60000，最小 5000）
#   ZHIYU_DATABASE_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu（必填；共享 5432 单实例逻辑隔离，无 SQLite 回退）
#   ZHIYU_PG_SCHEMA=zhiyu（默认 schema；组件间仅按 role+database+schema 隔离）
#   ZHIYU_TEST_PG_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu_test（测试覆盖用，默认即此库）

# SQLite → PostgreSQL 一次性导入（先备份原 SQLite；默认拒绝非空目标，需显式 --truncate 或 --append）
node scripts/zhiyu-sqlite-to-pg.mjs \
  --sqlite /tmp/zhiyu-topics-smoke/data/zhiyu.db \
  --pg postgresql://zhiyu@127.0.0.1:5432/zhiyu \
  --schema zhiyu --truncate
# 先 --dry-run 查看逐表 source/expected；导入结束逐表校验 source/inserted/target 行数

# 真实 open-connector-mt（隔离数据目录，示例端口 3311）
cd ~/finddata/open-connector-mt
HOST=127.0.0.1 PORT=3311 OOMOL_CONNECT_ORIGIN=http://127.0.0.1:3311 \
  OOMOL_CONNECT_DATA_DIR=/tmp/oc-smoke OOMOL_CONNECT_ALLOW_OPEN_ADMIN=1 \
  OOMOL_CONNECT_CATALOG_READ=public npm run start
```

本地实测结论（2026-12-25）：真实 open-connector-mt 上创建话题 → 发消息 → 置顶结论 → 挂 `hackernews.get_top_stories` 并执行成功 → 挂 `gmail.send_email`（both）执行失败明确返回 OAuth 未连接且记录 failed run → 入站 webhook 写入 agent 消息并幂等去重 → 标记 resolved 后列表可查；Playwright 用真实 Chrome 打开 `http://127.0.0.1:3273/zhiyu?view=topics` 与话题房间，插件面板/结论/状态渲染正常。
### 2026-12-25 第二轮本地实测（运行历史 / 智能体订阅 / Gmail 自动入站）

- 单测：`node scripts/test-zhiyu-topics.mjs` → 7 passed, 0 failed（新增 Gmail 自动入站轮询与订阅/定时 sweep 两条）。
- 真实 open-connector-mt（3311）：
  - `GET /v1/actions/gmail.get_message` 存在，声明为按 message ID 获取并返回规范化输出；
  - `POST /v1/providers/gmail/triggers/gmail.on_message_received/execute`（`{operation:"read", config, checkpoint:null}`）未绑定 Gmail OAuth 时返回 `{"success":false,"errorCode":"connection_not_found","message":"Trigger connection not found."}`，智语手动拉取映射为 HTTP 404 并落 failed inbound run；
  - `gmail.send_email` / `hackernews.get_top_stories` 等既有真实链路保持可用。
- 本地隔离网关（3273，真实 open-connector + 本地模拟智能体 `callAgent`）端到端：
  1. 创建话题 → 邀请并接受 `pack:triage` 智能体席位 → 创建「邮件分诊」订阅（triage，来源 inbound/agent）；
  2. 挂载 Gmail 自动收件插件 → 真实 `poll` 因未绑 OAuth 返回 404 `connection_not_found`，插件状态与运行历史记录 failed inbound；
  3. 通过该插件的入站 webhook 投递「客户 A 邮件：合同风险 / 合同第 3 条需要法务复核，周五前确认」→ 2s 内订阅自动分诊，时间线出现带 `meta.subscriptionId` 的 agent 回复「建议结论：法务复核合同第 3 条，周五前确认。」与 `topic_subscription_ran` 系统事件，订阅游标推进到 seq 8、`lastStatus=ok`；
  4. 再次手动运行订阅返回 `{ok:true,triggered:false,reason:"no_new_messages"}`。
- Playwright（真实 Chrome，`/zhiyu?view=topics`）：话题卡片进入房间 → 订阅面板显示「邮件分诊」、最近成功与游标、来源标签（五语言文案正常）→ 「立即运行」提示无新消息 → 通过 UI 新建「UI 测试摘要」订阅并删除成功 → 插件面板显示自动收件徽标与「拉取新邮件」按钮，点击后提示 `Poll failed: Trigger connection not found.` → 展开运行历史可见 failed inbound 记录。
- 边界：真实 Gmail 收件成功链路尚未验证，因为本机未绑定 Gmail OAuth；该分支由 fake connector 单测覆盖（baseline → trigger → get_message → ingest → agent 消息与 meta → checkpoint 持久化 → replay 去重）。生产未部署。


### 2026-12-25 第三轮本地实测（全文搜索 / 建议结论一键采纳 / 订阅关键词）

- 单测：`node scripts/test-zhiyu-topics.mjs` → 8 passed, 0 failed（新增第 8 条覆盖：消息正文/置顶结论搜索、置顶结论优先、`%` 按字面匹配、订阅关键词归一化/越界 400、不相关入站跳过且游标不动、关键词命中触发并带指令提示、PATCH 更新关键词后按新词过滤）。
- SQLite 迁移：用第二轮遗留数据目录直接启动新版网关，`pragma_table_info` 幂等补 `zy_topic_subscriptions.keywords`，旧订阅返回 `keywords: []`、`lastStatus=ok`、游标 8 保持不变；新建全新数据目录也正常建表。
- 本地隔离网关（3273，真实 open-connector-mt 3311 + 本地模拟智能体 `callAgent`）：
  1. 新建话题「合同保函与付款节点（第三轮实测）」→ 邀请并接受 `pack:triage` → 建订阅「付款节点分诊」，`keywords: "付款, 保函"` 归一化为 `["付款","保函"]` → 挂入站插件；
  2. 入站「团队周报 / 本周无异常」未命中关键词：等待 sweep 后订阅游标保持 5、无 `meta.subscriptionId` 的 agent 消息，手动 run 返回 `{triggered:false,reason:"no_new_messages"}`；
  3. 入站「供应商合同付款提醒 / 请确认保函条款与付款节点…」（seq 9）命中关键词：1.5s sweep 自动触发，时间线出现带 `meta.subscriptionId` 的 agent 回复（seq 10，含「建议结论：」），订阅 `lastStatus=ok`、游标推进到 9；
  4. `GET /api/zhiyu/topics?q=保函条款` 命中该话题，`match={seq:9,snippet:"供应商合同付款提醒 请确认保函条款…",pinned:false,kind:"agent",count:2}`；采纳后 `q=建议结论` 返回 `match={seq:10,pinned:true,pinKind:"conclusion",count:1}`。
- Playwright（真实 Chrome，zh-CN，1440×1100）：
  - 话题列表搜索「保函条款」显示「命中智能体消息 · seq 9 · 共 2 条命中」与片段（`/tmp/zhiyu-topics-search-match.png`）；
  - 进入话题房间，智能体建议消息出现「采纳为结论」按钮，点击后徽标变「结论」、按钮消失；API 核对结论 `{seq:10,pinKind:"conclusion",pinnedBy:"owner@local"}`（`/tmp/zhiyu-topic-room-adopt.png` 点击前、`/tmp/zhiyu-topic-room-adopted.png` 点击后）；
  - 订阅面板显示「关注关键词：付款 / 保函」；通过 UI 新建「UI 关键词订阅」（关键词 `风险, 逾期`）卡片显示「关注关键词：风险 / 逾期」，ConfirmDialog 确认删除后从 UI 消失（`/tmp/zhiyu-topic-subs-keywords.png`、`/tmp/zhiyu-topic-subs-keywords-created.png`）；
  - 返回列表搜索「建议结论」显示「命中已置顶结论 · seq 10 · 共 1 条命中」（`/tmp/zhiyu-topics-search-pinned.png`）。
- 校验：`cd web && npx tsc --noEmit` 通过；`npx biome check` 所查 6 文件无错；`node scripts/design-lint.mjs --changed` → `no new violations`；五语言 key 对等（6867/6867）；临时 vite 构建通过；所有 `scripts/test-zhiyu-*.mjs` 通过。边界不变：真实 Gmail OAuth 成功收件未验证（本机未绑定），生产未部署。
### 2026-12-25 第四轮本地实测（置顶结论面板 / 消息定位 / 订阅编辑）

- 校验：`cd web && npx tsc --noEmit` 退出 0；`npx biome check` 所查 9 文件（4 个 tsx + 5 个 locale JSON）无错；`node scripts/locale-parity.mjs` 退出 0；`node scripts/design-lint.mjs --changed` → `no new violations`；临时 vite 构建通过；`node scripts/test-zhiyu-topics.mjs` → `8 passed, 0 failed`；全部 `scripts/test-zhiyu-*.mjs` 通过。
- Playwright（真实 Chrome，zh-CN，1440×1100）：
  - 话题列表搜索「保函条款」显示「命中智能体消息 · seq 9 · 共 2 条命中」；点击卡片进入房间，URL 带 `?seq=9`，`zy-msg-9` 高亮 `data-highlighted="true"` 且在视口内（top=431/bottom=570/视口 1100，`/tmp/zhiyu-topic-jump-highlight.png`）；
  - 点击「结论 1 条」展开置顶结论面板，显示结论徽标/摘录/seq 10（`/tmp/zhiyu-topic-conclusions-panel.png`）；点击结论行后 `zy-msg-10` 高亮且在视口内（top=677/bottom=792），旧高亮清除（`/tmp/zhiyu-topic-conclusion-jump.png`）；
  - 订阅面板「付款节点分诊」显示「关注关键词：付款 / 保函」→ 点「编辑」表单标题变「编辑订阅」且预填关键词 `付款, 保函`（`/tmp/zhiyu-topic-sub-edit.png`）→ 改 `付款, 保函, 违约` 保存，提示「订阅已更新」，卡片徽标出现「违约」且 API `keywords: ["付款","保函","违约"]`（`/tmp/zhiyu-topic-sub-edit-updated.png`）→ 清空关键词保存，卡片徽标消失且 API `keywords: []` → 恢复 `付款, 保函` 保存，API 恢复 `["付款","保函"]`；点「取消编辑」后表单回到「新建订阅」且关键词输入清空；
  - 长话题「长话题定位测试（第四轮）」（217 条消息，tail 200 初始不含 seq 1）：搜索 `HT-0001` 命中 `seq 1 · 共 1 条命中`，点卡片带 `?seq=1` 进入房间，自动加载更早一页（渲染 216 条 `zy-msg-*` 行），`zy-msg-1` 高亮且在视口内（top=175/bottom=282），消息正文含 `HT-0001`（`/tmp/zhiyu-topic-long-jump.png`）；展开结论面板显示空态「还没有置顶结论。在消息上点击「设为结论」或「采纳为结论」。」。
- 边界不变：真实 Gmail OAuth 成功收件未验证（本机未绑定），生产未部署。
### 2026-12-25 第五轮本地实测（话题信息编辑 / 重要标记 / Markdown 导出）

- 单测：`node scripts/test-zhiyu-topics.mjs` → `9 passed, 0 failed`（新增第 9 条覆盖：`kind:"important"` 置顶与 `conclusions` 返回 `pinKind`、PATCH 标题/标签/引用与 `topic_updated` 事件、搜索命中 `match.pinKind=important`、导出 JSON 与 `?download=1` 附件头/正文、非成员导出 404）。
- Playwright（真实 Chrome，zh-CN，1440×1100，本地 3273 + 真实 open-connector-mt 3311）：
  - 房间顶部点「编辑」预填 `title=合同保函与付款节点（第三轮实测）`、`tags=合同, 付款, 法务`、`refs=""`；改为「合同保函与付款节点（第五轮编辑实测）」+ #回款 + `doc:第五轮合同评审, change:zhiyu-topics-5` 保存后提示「话题已更新」，页面 `h1` 立即变为新标题、顶部出现 #回款 与两个引用，API 与 `topic_updated` 事件 `{changed:["title","tags","refs"]}` 一致（`/tmp/zhiyu-topic-edit-form.png`、`/tmp/zhiyu-topic-edited.png`）；点取消不落库；再通过 UI 恢复原标题/标签/空引用。
  - 对 seq 1 点「设为重要」后徽标为「重要」、操作变为「取消重要标记」且「设为重要」按钮消失；置顶面板显示「置顶 2 条」（seq 10 结论 + seq 1 重要）（`/tmp/zhiyu-topic-important-pin.png`）；话题列表搜索「保函条款」命中 `命中重要标记 seq 1 · 共 2 条命中`（`/tmp/zhiyu-topics-important-match.png`）；验证后取消重要标记，恢复单结论状态。
  - 点击「导出 Markdown」触发浏览器下载 `合同保函与付款节点（第三轮实测）-zy_33c3fd70efccda06f9.md`（1227 bytes），提示「已导出 Markdown」（`/tmp/zhiyu-topic-exported.png`）；导出内容含 `# 合同保函与付款节点（第三轮实测）`、`## 置顶结论（2）`（`#1 · 重要` + `#10 · 结论`）、`## 时间线`（`### #1 · owner@local（人类） · 重要` 等），不含系统事件；API `stats={messages:4,pinned:2,conclusions:1,important:1}`；留档 `/tmp/zhiyu-topic-export.md`。
- 校验：`cd web && npx tsc --noEmit` rc=0；`npx biome check` 所查文件无错；`node scripts/locale-parity.mjs` rc=0；`node scripts/design-lint.mjs --changed` → `no new violations`；临时 vite 构建通过；全部 `scripts/test-zhiyu-*.mjs` 通过。
- 边界不变：真实 Gmail OAuth 成功收件未验证（本机未绑定），生产未部署。
### 2026-12-25 第六轮本地实测（话题列表筛选/计数/URL 同步 / 归档暂停订阅）

- 单测：`node scripts/test-zhiyu-topics.mjs` → `10 passed, 0 failed`（订阅测试新增归档暂停断言：归档期间入站 2 封不触发 sweep、手动 run 返回 `reason:"topic_archived"`、游标不动且 `lastStatus` 仍为 `ok`，重开后从原游标续跑积压并进入 digest 批量回复；新增第 10 条覆盖 facets 状态计数/标签计数/置顶数、`tag` 大小写无关与 `status`/`pinned`/`q` 组合、facets 不受 status/tag 过滤影响且随 `q` 变化）。
- Playwright（真实 Chrome，zh-CN，1440×1100，本地 3273 + 真实 open-connector-mt 3311）：
  - 列表初始 `facets_counts={"all":"2","open":"2","resolved":"0","archived":"0"}`，`只看置顶 1`，标签 chips `["#付款 1","#合同 1","#法务 1"]`（`/tmp/zhiyu-topics-facets.png`）；
  - 点击 `#合同` → 仅剩主话题、URL `?view=topics&tag=%E5%90%88%E5%90%8C`、chip `aria-pressed=true`、状态计数仍为全量 2/2（`/tmp/zhiyu-topics-tag-filter.png`）；点击话题进入后浏览器返回，URL 与过滤状态恢复 `{"tag":"合同","pressed":"true"}`；
  - 清除标签 → 恢复 2 条；点击「只看置顶」→ 仅剩主话题且 URL `pinned=1`；再选「已解决」→ 0 条空态出现「清除筛选」（`/tmp/zhiyu-topics-empty-filter.png`），点击后回到 2 条并清空 URL 过滤参数；搜索「长话题」→ 1 条且计数随结果变 `all=1/open=1`、URL 带 `q=长话题`，清空后恢复；
  - 主话题打开订阅面板（`zys_65401cbc066a89925b`）点「归档」→ 状态变已归档、面板出现「话题已归档，自动订阅已暂停；重开话题后恢复。」、「立即运行」按钮 disabled（`/tmp/zhiyu-topic-archived-sub.png`）；API 核对 `topicStatus=archived`，手动 run 返回 `{"triggered":false,"reason":"topic_archived"}` 且游标未变；点「重新打开」→ `open`、提示消失、运行按钮恢复可用（顺带修复了归档话题原先没有重开入口的 UI 缺口，现 `status !== "open"` 均显示重开）。
  - `page_errors=[]`，脚本输出 `ITER6_UI_OK`。
- 校验：`cd web && npx tsc --noEmit` rc=0；`npx biome check` 所查文件无错；`node scripts/locale-parity.mjs` rc=0；`node scripts/design-lint.mjs --changed` → `no new violations`；临时 vite 构建 `✓ built in 6.56s`；全部 `scripts/test-zhiyu-*.mjs` 通过。
- 边界（当轮）：真实 Gmail OAuth 成功收件未验证（本机未绑定），生产未部署；该边界已在第七轮（下方）补齐。


### 2026-12-25 第七轮本地实测（真实 Gmail OAuth + 真实邮件自动入站）

- 网络：本机出口经 SSH 隧道 `127.0.0.1:17890 -> win(<tailnet-ip>):7890`（Windows 笔记本 Clash Party mihomo 监听 7890）；`curl -x http://127.0.0.1:17890 https://www.google.com/generate_204` 返回 204。`open-connector-mt/src/server/index.ts` 启动时调用 `setGlobalProxyFromEnv()`，3311 进程带 `HTTPS_PROXY/HTTP_PROXY=http://127.0.0.1:17890`、`NO_PROXY=127.0.0.1,localhost` 即可访问 Google；本地 3311/3273 之间走 `NO_PROXY` 直连。
- 真实 OAuth（本地测试 app，非生产）：
  - 在 GCP 项目 `rich-involution-387708` 新建专用 OAuth Web 客户端 `zhiyu-local-connector`，redirect URI 为 `http://127.0.0.1:3311/oauth/callback`；把 `aloadtree@gmail.com` 加入 OAuth 同意屏幕（Testing / External）测试用户；原 `GMAIL-SMPT` 客户端未改动；clientId/clientSecret 仅存于本机 `/tmp/oc-smoke/gmail-client.env`（0600，未入库）。
  - `PUT /api/oauth/configs/gmail` 保存凭据 → `POST /api/oauth/authorizations` → 真实 Chrome 同意页勾选 4 个 scope（gmail.readonly / gmail.modify / gmail.labels / gmail.settings.basic）→ 回调显示 Connection complete。
  - `GET /api/connections`：gmail oauth2 connection `f843fd57-cbfb-4696-aaae-35432011ebef`，`accountId=aloadtree@gmail.com`，4 个 grantedScopes 齐全。
  - 真实读取：`POST /v1/actions/gmail.fetch_emails`（`newer_than:60d`, maxResults 3）`success:true`，真实读到收件箱邮件（含 npm 发布回执，messageId `1a2acdfb9cde7e8c`）。
  - 真实发信：`POST /v1/actions/gmail.send_email` 向自己发送主题「智语 Gmail 实收验证 2026-12-25」、正文带唯一令牌 `GMAIL_INBOUND_OK_20261225_2232` 的邮件，返回 messageId `1a2ad9bea969757a`。
- 真实自动入站与修复：
  - 新建话题 `zy_c103bfaedef87ca5c5`「Gmail 实收验证（本地 OAuth）」（tags `gmail/oauth/实收`，refs `open-connector-mt`），挂 Gmail inbound 插件 `zyp_5e05592c71534513cf`（`autoInbound.triggerId=gmail.on_message_received`，`fetchActionId=gmail.get_message`，默认模板 `{"messageId":"{{event.messageId}}"}`）；baseline poll 返回 `fetched:0` 并持久化 checkpoint `{"historyId":"646652"}`。
  - 收到真实邮件后，`gmail.on_message_received/execute` 返回事件为 `{"dedupeKey":"1a2ad9bea969757a","payload":{"messageId":"1a2ad9bea969757a","subject":"智语 Gmail 实收验证 2026-12-25","sender":"FindData <aloadtree@gmail.com>",...}}`（`PollEvent` 信封）；智语原先假定扁平事件，poll 报 `autoInbound.fetchInputTemplate 包含未知变量：event.messageId`（failed inbound run 已落库）。
  - 修复：`gateway/zhiyu/topics.js` 新增 `normalizeTriggerEvent(rawEvent)`，遇 `payload` 对象时展开为扁平事件（仍保留 `event.payload`），并把 `dedupeKey` 纳入 `externalId` 兜底；`scripts/test-zhiyu-topics.mjs` 的 fake trigger 夹具改为真实 `{dedupeKey,payload}` 信封。修复后 10/10 单测通过。
  - 重启 3273 再 poll：`{"ok":true,"fetched":1,"ingested":1,"duplicates":0,"hasMore":false,"triggerId":"gmail.on_message_received"}`；房间 `zy_c103bfaedef87ca5c5` seq 4 出现 agent 消息（发送者席位「Gmail 实收 OAuth 验证（连接器插件）」），标题与正文完整（含令牌），`meta.source={channel:"connector_inbound",provider:"gmail",pluginId,from:"FindData <aloadtree@gmail.com>",subject,externalId:"1a2ad9bea969757a",via:"trigger",triggerId:"gmail.on_message_received"}`；插件运行历史出现 `ok Inbound seq 4`，`lastStatus=ok`、`lastDirection=inbound`；插件 state checkpoint 推进为 `{"historyId":"646696"}`；再次 poll 返回 `fetched:0, ingested:0`，重复执行不会重复入站。
  - 备注：3311 重启后首次 poll 曾返回一次 `The Trigger provider is temporarily unavailable.`（`proxy_upstream_error`），直连 trigger 与随后重试均成功；该次失败已作为 failed run 记录，未推进游标，后续 poll 正常追平。
- UI：Playwright 真实 Chrome 打开 `http://127.0.0.1:3273/zhiyu/zy_c103bfaedef87ca5c5`，消息区渲染真实 Gmail agent 消息（标题/正文令牌可见，`/tmp/zhiyu-gmail-real-inbound.png`）；展开 Plugins 与运行历史可见最新 `ok Inbound seq 4` 及此前两条 failed 记录（`/tmp/zhiyu-gmail-real-plugin-runs.png`）。
- 边界：OAuth 客户端为 GCP Testing 模式（仅测试用户 `aloadtree@gmail.com`，上限 100），凭据与连接保存在本地 `/tmp/oc-smoke`（SQLite + 加密 key + `runtime.env`），生产未部署；正式环境需另建生产 OAuth 客户端/同意屏幕并走部署配置注入。真实 Gmail 链路的单测用 fake connector 覆盖信封/flat 两种事件形状，真实链路由本轮 3311 + 3273 实测覆盖。


### 2026-12-25 第八轮本地实测（Gmail 入站过滤 / 后台自动轮询 / filtered 计数）

- 单测：`node scripts/test-zhiyu-topics.mjs` → 10 passed, 0 failed（Gmail 自动入站用例扩展：triggerConfig 规范化 sender/search/labelNamesOrIds/readStatus/maxMessagesPerPoll；非法 readStatus、未知字段、字符串 labelNamesOrIds 均 400；PATCH 清空过滤字段后从 triggerConfig 移除；fake trigger 返回 filtered 并在 poll 响应透传）。
- 实现：
  - `gateway/zhiyu/topics.js`：`normalizeGmailTriggerConfig` 对 Gmail 自动入站配置做字段白名单/类型/长度/去重校验；`normalizeAutoInbound` 转发规范化的 `triggerConfig`；`pollInboundPlugin` 返回 `filtered`（open-connector trigger 响应中的过滤数，缺失按 0）。
  - `TopicPanel.tsx` + 五语言：Gmail 自动收件预设增加过滤表单（发件人 / Gmail 搜索 / 标签 / 只收未读），已挂载 Gmail 自动收件插件显示过滤摘要与「编辑过滤」内联表单，拉取结果提示追加过滤条数。
- 真实 open-connector-mt（3311，真实 Gmail OAuth）实测：
  - 先经 Playwright 真实 Chrome 在 `http://127.0.0.1:3273/zhiyu/zy_c103bfaedef87ca5c5` 打开插件面板 → Gmail 自动收件预设出现 4 个过滤字段（`zhiyu-plugin-gmail-sender` 等）→ 编辑现有插件 `zyp_5e05592c71534513cf` 过滤：发件人 `aloadtree@gmail.com`、Gmail 搜索 `subject:智语-筛选验证` → 保存提示「过滤条件已保存」且卡片摘要 `Inbound filters: from aloadtree@gmail.com · search subject:智语-筛选验证`（en-US 浏览器；zh-CN 为「收件过滤条件: 发件人 …」）；API 回读 `triggerConfig={"maxMessagesPerPoll":20,"readStatus":"All","search":"subject:智语-筛选验证","sender":"aloadtree@gmail.com"}`。
  - 将搜索进一步改为 ASCII `subject:ZYFILTERHIT`（经 PATCH），把 3273 的 `ZHIYU_TOPIC_INBOUND_POLL_MS` 设为 5000ms，通过 3311 `gmail.send_email` 向自己先后发送两封邮件：
    - 未命中：subject `Ordinary update ZYFILTERMISS 2026-12-25`（messageId `1a2adaaaef19bbd4`）
    - 命中：subject `ZYFILTERHIT 智语筛选验证 2026-12-25`，正文令牌 `GMAIL_FILTER_HIT_20261225_2305`（messageId `1a2adaab2728f8d1`）
  - 不手动点拉取，等待后台自动轮询（约 14s）后核对：房间消息数 5、seq 5 为命中邮件（`GMAIL_FILTER_HIT_20261225_2305` 可见）、未命中邮件令牌不存在于任何消息；插件 `lastStatus=ok`、`lastDirection=inbound`，state checkpoint 推进至 `{"historyId":"646790"}`。说明过滤与后台定时轮询（无需手动 poll）均真实生效。
  - 将 3273 以 `ZHIYU_TOPIC_INBOUND_POLL_MS=60000` 重启后，再发送一封未命中邮件（subject `Ordinary update ZYFILTERMISS-C 2026-12-25`, messageId `1a2adab5ac43d3b9`），在 Playwright zh-CN 页面点击「拉取新邮件」捕获响应：`{"ok":true,"fetched":0,"ingested":0,"duplicates":0,"filtered":1,"hasMore":false,"triggerId":"gmail.on_message_received"}`，提示「拉取完成：事件 0 条，新增 0 条，重复 0 条，过滤 1 条」；房间消息仍为 5 条、未命中邮件未入站，checkpoint 推进至 `{"historyId":"646832"}`。
  - UI 截图：`/tmp/zhiyu-gmail-filter-edit.png`（过滤编辑表单）、`/tmp/zhiyu-gmail-filter-saved.png`（保存后摘要）、`/tmp/zhiyu-gmail-filter-poll.png`（过滤生效提示 + 命中消息）、`/tmp/zhiyu-gmail-filter-final.png`（过滤摘要 + 运行历史 ok seq 5 / seq 4）。
- 校验：`cd web && npx tsc --noEmit` rc=0；biome 8 文件无错；`node scripts/locale-parity.mjs` rc=0；`node scripts/design-lint.mjs --changed` → no new violations；`npx vite build` ✓ built in 12.14s。
- 边界：过滤配置目前仅对 Gmail trigger 做字段级校验；其他 provider 的 `triggerConfig` 仍按原样透传（限 8000 字符）。生产未部署。


### 2026-12-25 第九轮本地实测（话题未读：游标 / 徽标 / 只看未读 / 进房清零）

- 实现：
  - `gateway/zhiyu/store.js`：新增 `topicReadInfo(roomId, email)` / `topicMarkRead(roomId, email, seq)`，复用 `zy_seat_reads` 席位游标；未读只统计 `seq > lastReadSeq` 的共享 `human`/`agent` 行，排除系统事件与本人消息（智能体/入站插件消息计入）。
  - `gateway/zhiyu/topics.js`：列表与详情返回 `read:{lastReadSeq, unreadCount}`；列表新增 `unread=1` 过滤与 `facets.unread`；新增 `POST /api/zhiyu/topics/:id/read`（不传 seq 读到最新，传 seq 单调推进并夹到最大 seq，非法 seq 400，非成员 404）。
  - `web/src/components/zhiyu/TopicsBoard.tsx`：标题旁未读徽标（`zhiyu-topic-unread-<id>`）、「只看未读」开关（带计数 `zhiyu-topics-unread-toggle` / `zhiyu-topics-unread-count`）与 URL `unread=1` 同步。
  - `web/src/pages/ZhiyuRoomPage.tsx`：话题房间在流中看到最新行（含房间内新到消息）时自动 `POST /api/zhiyu/topics/:id/read` 推进游标；普通 chat 房间不调用。
  - 五种 locale 新增 `zhiyu.topics.unreadBadge` 与 `zhiyu.topics.filters.unreadOnly`。
- 单测：`node scripts/test-zhiyu-topics.mjs` → 11 passed, 0 failed（第 11 条覆盖：初始未读 0；入站插件消息累加未读；`facets.unread`/`unread=1`；本人消息不计未读；第二用户独立游标；指定 `seq` 部分推进；`seq=999999` 夹到最大 seq；`GET /rooms/:id/messages` 拉取清零；非法 seq 400、非成员 404）。
- 真实 open-connector-mt（3311，真实 Gmail OAuth）+ 本地 3273 实测：
  - 通过 3311 `gmail.send_email` 向自己发送真实邮件（subject `ZYFILTERHIT 智语未读验证 2026-12-25`，messageId `1a2adbdb09905bb9`，令牌 `GMAIL_UNREAD_20261225_2320`），3273 拉取返回 `{"ok":true,"fetched":1,"ingested":1,"duplicates":0,"filtered":0,"hasMore":false,"triggerId":"gmail.on_message_received"}`，话题 `zy_c103bfaedef87ca5c5` seq 6 入站，列表 `read={"lastReadSeq":5,"unreadCount":1}`、`facets.unread=1`；再发送两封同过滤真实邮件（messageId `1a2adbf96c525aaf` seq 7、`1a2adbff164fc489` seq 8，后者由 60s 后台轮询自动入站），触发未读再次出现。
  - Playwright 真实 Chrome（zh-CN，1440×1100）打开 `/zhiyu?view=topics`：话题标题旁显示「未读 1」，开关显示「只看未读 1」（`/tmp/zhiyu-topics-unread-badge.png`）；点击后仅剩该话题、URL 为 `...?view=topics&unread=1` 且开关 `aria-pressed=true`（`/tmp/zhiyu-topics-unread-filter.png`）；刷新后保持筛选；点击话题进入房间看到真实邮件令牌 `GMAIL_UNREAD3_20261225_2335`，房间页自动把游标从 7 推进到 8、`unreadCount=0`；返回列表后当前筛选下显示空态与「只看未读 0」（`/tmp/zhiyu-topics-unread-cleared.png`），点「清除筛选」回到全部 3 条且无未读徽标（`/tmp/zhiyu-topics-unread-all-cleared.png`），`page_errors=[]`，脚本输出 `ITER9_UI_OK`（本地 dev harness 未挂载的无关接口有既有 404，无 JS 异常）。
- 校验：`cd web && npx tsc --noEmit` rc=0；biome 检查 9 文件无错；`node scripts/locale-parity.mjs` rc=0；`node scripts/design-lint.mjs --changed` → no new violations；`npx vite build` ✓ built in 10.14s；全部 `scripts/test-zhiyu-*.mjs` 54 个脚本 rc=0（`test-zhiyu-topics.mjs` 11/11）。
- 边界：未读游标复用现有 `zy_seat_reads`（每个用户席位一行），owner/facade 无 user 席位时返回 0 且 `POST read` 返回 400；未读计数不含 `system` 事件与私有消息；生产未部署。


### 2026-12-25 第十轮本地实测（出站发布 composer / 新成员未读基线 / 站内通知跳转 / SQLite→PostgreSQL）

- 实现：
  - **出站发布**：`gateway/zhiyu/topics.js` 新增 owner 预览路由 `POST /api/zhiyu/topics/:id/plugins/:pluginId/preview`（`{seq?}` 校验、按摘要或指定置顶项渲染 `inputTemplate`，返回 `{ok, pluginId, input, seq, source}`，未知变量 400/未知 seq 404/inbound-only 400/禁用 409）；`run` 路由支持显式 `input` 对象（≤32000 字符）并记录 `request.source = composer|template`、时间线 `meta.source`，请求体上限 64kb。`TopicPanel.tsx` 新增出站/both 插件「预览并发送」composer：来源可选话题摘要或某条置顶结论/重要标记，展示依据预览，可编辑字符串/长文本/数字/布尔/原始数组字段（嵌套对象只读 JSON），发送后刷新运行历史/时间线；失败保留编辑内容并显示错误。
  - **新成员未读基线**：`gateway/zhiyu/store.js` 的 `topicReadInfo` 读取 `joined_at, history_grant`，非 `history_grant=full` 的新成员以加入时间前的最大 seq 作为 `baselineSeq`，未读不继承加入前历史；返回值新增 `baselineSeq`。
  - **站内通知**：`messageAppend` 对非重复、共享、`kind=human|agent` 的话题消息写入 `zy_notifications`（`type=topic_message`，payload 含 `{roomTitle, topicId, seq, from, kind, preview, source}`），收件人为话题活跃 user 成员 + owner 邮箱（排除发送者本人）；写入失败只 warn。`gateway/zhiyu/index.js` 的 `BROWSE_CLEARABLE_TYPES` 加入 `topic_message`；`ZhiyuPage.tsx` 把 `zhiyu-notices` 卡片提到 topics / rooms 两个视图共用，`topic_message` 可点击跳 `/zhiyu/<roomId>?seq=<seq>`；五语言新增 `zhiyu.notices.topic_message` 及 `zhiyu.topics.panel.publish.*`。
  - **SQLite→PostgreSQL**：新增 `lib/zhiyu-pg-store.js`（`openZhiyuDatabase` 解析 `ZHIYU_DATABASE_URL`/`ZHIYU_PG_URI`/`ZHIYU_PG_URL`/离散 `ZHIYU_PG_*`，默认 schema `zhiyu`；第十一轮已移除 `ZHIYU_STORE_BACKEND=sqlite` 回退；`PgZhiyuDatabase` 基于 `lib/pg-sync.js` 同步桥，集中处理 `pragma_table_info`、`IS ?`/`IS NOT ?` → `IS NOT DISTINCT FROM ?`/`IS DISTINCT FROM ?`、`INSERT OR IGNORE`、`ON CONFLICT` 列限定与 NUL 哨兵）；`createZhiyuStore` 暴露 `backend`/`schema`；`store.js` 的 `MAX(a,b)` 改写为 `CASE`、`UPDATE OR IGNORE` 冲突捕获兼容 PG `duplicate key` 消息。新增 `scripts/zhiyu-sqlite-to-pg.mjs`（`--sqlite --pg --schema --truncate|--append --dry-run`，先建表再 500 行/批参数化导入，完成后逐表校验 `source/inserted/target/expected`）。
- 本地 PostgreSQL：共享 `127.0.0.1:5432` 单实例上建 role `zhiyu`（LOGIN）与库 `zhiyu`、`zhiyu_test`（OWNER `zhiyu`），智语数据只落独立 schema `zhiyu`；未新增 PG 实例。
- 迁移与数据校验（2026-12-25）：
  - 迁移前备份原 SQLite 库；`node scripts/zhiyu-sqlite-to-pg.mjs --sqlite /tmp/zhiyu-topics-smoke/data/zhiyu.db --pg postgresql://zhiyu@127.0.0.1:5432/zhiyu --schema zhiyu --truncate` → 报告 `/tmp/zhiyu-pg-import.json` `ok:true`，全部表行数一致：`zy_rooms 3→3`、`zy_room_members 6→6`、`zy_room_messages 254→254`、`zy_seat_reads 3→3`、`zy_topic_plugins 2→2`、`zy_topic_plugin_runs 11→11`、`zy_topic_plugin_state 1→1`、`zy_topic_subscriptions 1→1`、`zy_topic_inbound 7→7`、`zy_notifications 1→1`、`zy_comm_counters 6→6`、`zy_room_invites 1→1`。
  - 对源 SQLite 与 PG 做逐行哈希对拍：`zy_rooms`、`zy_room_members`、`zy_room_messages`（254 条源记录）、`zy_topic_plugins`（2 条源记录）、`zy_topic_subscriptions`、`zy_topic_inbound`（7 条源记录）、`zy_topic_plugin_runs`（11 条源记录）全部 `MATCH`；迁移后新写入的 5 条消息、1 个出站插件、2 条入站记录留在 PG，不覆盖源快照。
  - 本地 3273 网关以 `ZHIYU_DATABASE_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu ZHIYU_PG_SCHEMA=zhiyu` 启动；重启前写入的出站 run `zypr_3e9b9f915763c9112d` 在重启后仍可经 API 读回（证明数据落 PG 而非内存/SQLite）。
- 真实 Gmail 出站发布 + 入站回环（2026-12-25）：
  - 在真实 Gmail 话题 `zy_c103bfaedef87ca5c5` 挂载出站插件 `zyp_942325172f0edd6279`「Gmail 发布（OAuth）」（`gmail.send_email`，模板 `{recipientEmail:"{{ownerEmail}}",subject:"[智语发布] {{title}}",body:"{{digest}}"}`），置顶结论 seq 8 含令牌 `GMAIL_UNREAD3_20261225_2335`。
  - 首次 API/UI 实测发送成功（run `zypr_3e9b9f915763c9112d`，messageId `1a2add667366debf`）后 poll 暴露 PG 方言问题 `syntax error at or near "$2"`（`messageAppend` 客户端幂等查重的 `sender_member_id IS ?`），补 `IS ? → IS NOT DISTINCT FROM ?` 改写并重启。
  - 重跑 Playwright 真实 Chrome（zh-CN，1440×1150）完整 UI 脚本：`room_loaded=OK` → composer 来源选项含「话题摘要」与「结论 #8」→ 预览填充成功 → 编辑收件人/主题/正文点击发送 → 成功提示；新 run `zypr_80778701ecac41ccd9` status `ok`、seq 8、source `composer`、messageId `1a2add7877342bf2`；随后 `POST .../poll` 返回 `{"ok":true,"fetched":2,"ingested":2,"duplicates":0,"filtered":0,"hasMore":false,"triggerId":"gmail.on_message_received"}`（先后两封真实测试邮件均入站）；`after_poll_unread={"lastReadSeq":12,"baselineSeq":1,"unreadCount":1}`；通知 `ntf_7e6d20e80330808452`（`type=topic_message`，话题 `zy_c103bfaedef87ca5c5`，seq 13，来自「Gmail 实收 OAuth 验证（连接器插件）」，正文含 `ZHIYU_OUTBOUND_UI_20261225_2355`），`/zhiyu?view=topics` 通知卡片点击跳转 URL `http://127.0.0.1:3273/zhiyu/zy_c103bfaedef87ca5c5?seq=13`，`page_errors=[]`，脚本输出 `ITER10_PUBLISH_UI_OK`。截图：`/tmp/zhiyu-publish-composer.png`、`/tmp/zhiyu-publish-sent.png`、`/tmp/zhiyu-topic-notice-card.png`。
- 单测与校验：
  - `node scripts/test-zhiyu-topics.mjs` → 11 passed, 0 failed（SQLite）。
  - `ZHIYU_TEST_PG=1 ZHIYU_TEST_PG_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu_test node scripts/test-zhiyu-topics.mjs` → 11 passed, 0 failed（PG，每个测试独立临时 schema 并在结束时 DROP；在 `IS ?` 改写与冲突捕获补丁后复跑通过）。
  - 全量 `scripts/test-zhiyu-*.mjs` 54 个脚本全部通过（`TOTAL pass=54 fail=0`）。
  - `cd web && npx tsc --noEmit` 通过；`cd web && npx vite build` ✓ built in 12.83s；`npx biome check` 8 个改动文件无错；`node scripts/design-lint.mjs` → `no new violations`；`node scripts/locale-parity.mjs` 通过；`node scripts/check-syntax.mjs` / `node --check` 通过。
- 边界与回滚：生产未部署；本地 SQLite 原库快照仍在 `/tmp/zhiyu-topics-smoke/data/zhiyu.db`（以及更早备份 `.sqlite-backup`），仅作为离线迁移源/归档保留，运行期已无 SQLite 回退（PG 不可用时启动直接失败）；本地 PG 为 trust 认证，生产连接串/密码需部署时注入；真实 Gmail OAuth 仍在 GCP Testing 模式（测试用户 `aloadtree@gmail.com`，密钥仅存 `/tmp/oc-smoke/gmail-client.env`，未外传）；Gmail `labelNamesOrIds`、`readStatus=Unread` 过滤仍只有单测覆盖，其他 provider 的 `triggerConfig` 仍原样透传。

### 2026-12-25 第十一轮本地实测（智语存储 PostgreSQL-only + 全量 54 测试跑 PG）

- 实现：
  - **移除运行时 SQLite 回退**：`lib/zhiyu-pg-store.js` 重写为 PostgreSQL-only，删除 `better-sqlite3` 依赖与 `ZHIYU_STORE_BACKEND`/`ZHIYU_ALLOW_PG_IN_TESTS` 分支；运行期必须配置 `ZHIYU_DATABASE_URL` / `ZHIYU_PG_URI` / `ZHIYU_PG_URL` 或离散 `ZHIYU_PG_*`，否则启动抛错 `zhiyu: PostgreSQL is required ... SQLite fallback has been removed`；传入 `backend: "sqlite"` 直接抛错 `zhiyu: SQLite backend has been removed; PostgreSQL is required`。SQLite 仅保留为 `scripts/zhiyu-sqlite-to-pg.mjs` 的离线迁移源。
  - **测试自动跑 PG 且隔离**：`isTestRuntime` 识别 `NODE_TEST_CONTEXT`、`ZHIYU_TEST_PG=1`/`ZHIYU_TEST_PG_URL`、`process.argv[1]` 命中 `/e2e/`、`/scripts/test-*.mjs`、`/test/*.test.mjs|*.spec.mjs`；测试运行优先连 `ZHIYU_TEST_PG_URL`（默认 `postgresql://zhiyu@127.0.0.1:5432/zhiyu_test`），未显式 `schema` 时按测试文件绝对路径哈希派生 `zy_t_<sha1 12位>`，进程内首次打开清空该 schema，`beforeExit` 异步批量 DROP；live `zhiyu` schema 不被测试触碰。`scripts/test-zhiyu-topics.mjs` 移除手动 PG 分支，直接复用自动隔离。
  - **PG 方言与语义修复**：`gateway/zhiyu/store.js` 统一 `isUniqueViolation`（兼容 PG `23505`/duplicate key 与 SQLite 错误码）用于成员合并与邀请创建；`memberSetState` 拆为 active/非 active 两条 UPDATE，避免 PG `bigint but expression is of type text`；3 处 `SUM()` 聚合改 `CAST(... AS BIGINT)`，避免 PG numeric 字符串（附件配额/置顶数）；新增 `toEpochMs` 在 `messageAppend` 与 fleet bridge 写入边界把 ISO 时间字符串归一为 epoch 毫秒，修复 PG bigint 拒收 `"2026-12-25T00:00:00.000Z"` 与首响延迟统计；`scripts/test-zhiyu-room-lifecycle.mjs` 的旧库缺列迁移用例改为在隔离 PG schema 里建旧表并重开 store 验证 `billing_mode` 自动补列；`scripts/cleanup-zhiyu-duplicate-bridge-rows.mjs` 重写为连 PG schema（`--pg`/`--schema`，无 SQLite 路径，默认 dry-run）。
  - 同步更新 `.env.example` 的智语 PG-only 配置段与 `docs/zhiyu-topics.md` 的持久化/单测/边界说明。
- 本地实测（2026-12-25）：
  - `node scripts/test-zhiyu-topics.mjs` → `11 passed, 0 failed`（测试自动走 PG 独立 schema）。
  - 全量 `scripts/test-zhiyu-*.mjs` 54 个脚本在 PG 自动模式下复跑 → `TOTAL pass=54 fail=0`；跑完后 `zhiyu_test` 中 `zy_t_%`/`zy_test_%` 残留 schema 数量为 `0`。
  - 失败探针：`env -u ZHIYU_DATABASE_URL ... node -e 'createZhiyuStore(...)'` → `EXPECTED_ERR: zhiyu: PostgreSQL is required (set ZHIYU_DATABASE_URL / ZHIYU_PG_URI / ZHIYU_PG_URL; SQLite fallback has been removed)`；`createZhiyuStore({ backend: "sqlite" })` → `EXPECTED_ERR: zhiyu: SQLite backend has been removed; PostgreSQL is required`。
  - `ZHIYU_DATABASE_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu node scripts/cleanup-zhiyu-duplicate-bridge-rows.mjs` → `nothing to do — no duplicated report groups in ended rooms`（PG dry-run 只读通过）。
  - 本地 3273 网关以 `ZHIYU_DATABASE_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu ZHIYU_PG_SCHEMA=zhiyu` 重启后：`GET /api/zhiyu/topics?view=all` 返回 `ok=true`、3 个话题（含 Gmail 话题 `zy_c103bfaedef87ca5c5`，`unreadCount=1`）；`GET /api/zhiyu/metrics` 的 `counts` 为 `{rooms:3,activeRooms:3,members:6,userMembers:3,guestMembers:0,agentMembers:3,identityLinks:0,topics:3,topicPlugins:3,topicSubscriptions:1}`；live PG 行数 `rooms=3 messages=259 notifications=3`；`/tmp/zhiyu-topics-smoke/data/zhiyu.db` mtime 保持 `Dec 25 23:31` 未被新进程读写。
  - 静态检查：`npx biome check` 6 个改动 JS 文件无错；`node --check` 全部改动 JS/MJS 通过。
- 边界：生产未部署；本地 SQLite 快照 `/tmp/zhiyu-topics-smoke/data/zhiyu.db` 仅作离线迁移源/归档保留，运行期无 SQLite 回退；本地 PG 为 trust 认证，生产连接串/密码需部署时注入。


### 2026-12-26 第十二轮本地实测（手机录音：AI 纪要 + 选/建话题送入 + 后台连续录音）

- 实现：
  - **后端 AI 纪要**：新增 `server/capture-minutes.js`（`normalizeMinutes` 解析/裁剪、`buildMinutesTranscript` 带 `[mm:ss]` 时间轴、`chunkTranscript` 长转写不丢段、`generateCaptureMinutes` 超 24k 字符 map-reduce、`createOpenAiChatCaller` OpenAI 兼容 `/chat/completions`、`resolveMinutesLane` 优先 `VOICE_MINUTES_BASE_URL`+`VOICE_MINUTES_MODEL`+可选 `VOICE_MINUTES_API_KEY`，否则回退 `resolveJudgeLane`、`normalizeMinutesMarkdown` 32k 上限）。`server/voice-capture.js` 的 `voice_captures` 新增 `minutes_json/minutes_generated_at/minutes_model/zhiyu_room_id/zhiyu_minutes_room_id`；`server/routes/voice.js` 新增 `POST /api/voice/captures/:id/minutes`（owner 校验、未结束/无文本 409、缓存 unless `regenerate:true`、无通道 503 `minutes_lane_unavailable`）；`/zhiyu-room` 支持可选 `minutesMarkdown` 覆盖，转写与纪要幂等锚点分开（先转写后补纪要只发纪要）。
  - **纪要约入话题**：`gateway/zhiyu/capture-ingest.js` 支持可选 `minutes` 对象，在转写消息前写入固定席位（`ref=recorder:minutes`、`display=录音纪要`）的 `kind=agent` 消息，`clientMsgId=recording_minutes:<captureId>` 幂等，`meta={source:"capture_minutes",event:"recording_minutes",captureId,title,actor}`；无 minutes 时请求/响应形状不变。
  - **手机 App**：`app/src/components/CaptureEntry.tsx` 全屏录音面板（后台连续录音、暂停/继续、30s 分片实时字幕、停止自动生成 AI 纪要、结构化纪要卡片、Markdown 编辑/重新生成、转写全文折叠、话题选择/搜索/新建/确认送入/打开话题、再录一段）；`app/src/lib/capture-upload.ts` 增加 `liveSegments`（按 seq 落实时字幕、重放不重复）；`app/src/lib/zhiyu-api.ts` 增加 topics/分钟 API；`app/app.json` 接入 expo-audio 麦克风权限与后台录音配置；`app/src/i18n/{zh-CN,en}.json` 新增 `voiceCapture.*` 键；`app/src/app/(tabs)/zhiyu/[roomId].tsx` 的 agent 消息改用 `<Markdown>` 渲染。
- 单测：`node --test scripts/test-voice-capture-minutes.mjs` 11/11；`node --test scripts/test-capture-ingest-minutes.mjs` 3/3；回归 `test-voice-capture.mjs` 21/21、`test-voice-capture-chunks.mjs` 19/19、`test-speaker-attribution-e2e.mjs` 7/7、`test-meeting-capture-e2e.mjs` 4/4、`test-meeting-capture-ingest.mjs` 6/6；`test-voice-capture-mobile.mjs` 11/11（新增 app liveSegments 顺序/去重断言）；`test-meeting-capture-client-contract.mjs` 12/12。
- 真实 HTTP 全链路（`node --test scripts/test-voice-capture-minutes-e2e.mjs`，3/3）：platform voice 路由 + 真实 zhiyu gateway + 本地 OpenAI 兼容 mock lane；验证生成/缓存/重新生成/owner 与未结束门、纪要先于转写入房且 `recorder:minutes` 席位正确、重复送入幂等、编辑覆盖生效、先转写后补纪要只追加纪要。
- 手机 App 可见面实测（Expo web 静态导出 + Playwright 真实 Chrome，390×844，注入假麦克风；API 用 Playwright mock 验证客户端真实请求/渲染）：点入口→开始录音→暂停并出现第一条实时字幕（`/tmp/capture-ui-02-paused-live.png`）→继续→停止→自动生成并展示结构化 AI 纪要（`/tmp/capture-ui-03-result-minutes.png`）→编辑纪要→打开话题选择器加载已有话题（`/tmp/capture-ui-04-picker.png`）→选中话题并发送→显示「已送入话题」成功卡（`/tmp/capture-ui-05-sent.png`）；发送请求体含 `{roomId,confirm:true,minutesMarkdown:"# 合同评审（我改过）..."}`，`zhiyu-room` 仅调用 1 次。
- 校验：`npm --prefix app run typecheck` rc=0；`npm --prefix app run test:unit` 163/163；`npx expo export --platform ios` 成功（entry hbc 3.4MB，1297 modules）；`npx expo export --platform web` 成功。注：本 worktree 根 `node_modules` 是指向主仓的软链，导出时临时给 `packages/core/node_modules` 挂 `../../app/node_modules` 以解析 `react`/`zustand`，导出后已移除，未改任何跟踪文件。
- 边界：本轮仅本地验证，未提交/未部署生产；浏览器测试的 `/api/*` 为 mock（后端独立由 HTTP E2E 真路由覆盖），未在真机 iOS/Android 上实测麦克风后台录制。

### 2026-12-26 第十三轮本地实测（Web/桌面语音采集补齐 AI 纪要 + 选/建话题送入）

- 实现：
  - **Web 采集侧补齐手机同款能力**：`web/src/lib/capture-api.ts` 增加 `generateCaptureMinutes`（`POST /api/voice/captures/:id/minutes`，支持 `regenerate`/`language`）、`listCaptureTopics`（`GET /api/zhiyu/topics`）、`createCaptureTopic`（`POST /api/zhiyu/topics`），`sendCaptureToVoiceRoom` 支持可选 `{ minutesMarkdown }` 覆盖并返回 `minutesSent`。
  - **CaptureSession UI**：结束后自动生成 AI 纪要（无文本/无模型通道/生成失败分别提示，可重试）；展示概要/要点/决议/待办/待跟进；支持「编辑」Markdown 与「重新生成」；支持「送入话题」弹窗——搜索/选择已有话题、输入标题新建话题、确认送入（纪要在前、转写全文在后）并显示「已送入话题」成功卡（打开话题 / 再录一段）。原有「目标会话 ID / 送入房间」与订正/导出流程保留。
  - **入口**：`web/src/pages/ZhiyuPage.tsx` 页面操作区挂载 `VoiceCaptureEntry`（文案「录音纪要」），保留 `MemoryPage` 既有入口；`web/src/components/voice/CaptureSession.tsx` 五语言 `voiceCapture.*` 新增 41 个 key 并同步标题/副标题。
- 校验：
  - `cd web && npx tsc --noEmit` rc=0；`npm --prefix web run build` 成功；`npx biome check` 改动 TS/TSX 无错；`node scripts/check-locales.js` 全部 7 个 locale bundle OK。
  - 后端回归：`node scripts/test-voice-capture-minutes.mjs` 11/11、`test-capture-ingest-minutes.mjs` 3/3、`test-voice-capture-minutes-e2e.mjs` 3/3（真实 voice 路由 + 真实 gateway + 本地 OpenAI 兼容 mock lane）。
  - 浏览器可见面实测（真实 Chrome 1440×1100，zh-CN）：本地 3273 网关进程直接服务本 worktree 最新 `web/dist` 与真实 `/api/zhiyu/topics`；`/api/voice/*` 由 Playwright 路由 mock（注入假麦克风、分片返回真实句、`/minutes` 返回结构化纪要、`/zhiyu-room` 记录请求体）。点 `/zhiyu` 的「录音纪要」→ 开始/停止/结束归并 → 自动出 AI 纪要（含决议/待办）→ 编辑加「（人工补充：下周二复核）」→ 打开话题选择器（真实网关 3 个已有话题）→ 搜索无匹配提示 → 新建话题并选中 → 确认送入 → 成功卡显示话题名；断言请求体 `roomId=zy_…`、`confirm=true`、`minutesMarkdown` 含人工补充、`minutes` 请求 `{"language":"zh-CN"}`、`pageErrors=[]`，脚本输出 `WEB_CAPTURE_MINUTES_UI_OK`。截图：`/tmp/web-capture-test/01-minutes-dialog.png`、`/tmp/web-capture-test/02-topic-picker.png`、`/tmp/web-capture-test/03-sent.png`。
- 部署形态边界（重要）：
  - **托管/完整 gateway+cells 部署**：Web `/zhiyu` 页面可直接用；前提是 cell 的 `/api/voice/status` 返回 available（`VOICE_CONFIG`/`VOICE_API_KEY` 或用户词元 key），且 AI 纪要通道存在（`VOICE_MINUTES_BASE_URL`+`VOICE_MINUTES_MODEL`+可选 `VOICE_MINUTES_API_KEY`，否则回退 judge/LLM lane），gateway 提供 `/api/zhiyu/topics`。
  - **手机 App**：录音+纪要入口在「工作」tab 输入区（`CaptureEntry`），不在智语房间页；配对到上述具备 voice+minutes 通道的实例即可用；`expo-audio` 后台录音配置属于原生插件，旧的 0.2.0 安装包未包含新插件，需用包含该提交的新二进制（或新版本）安装；真机后台录音与真实 ASR 质量仍未实测。
  - **本地单机（`npm start` / Electron 单进程）**：`server.js` 挂载了 `/api/voice/*`（可在「永忆」页或新挂载处录音+生成纪要，需配置分钟模型通道），但 `zhiyu` 房间/话题后端是 `gateway/zhiyu`，单机进程不挂载 `/api/zhiyu/*`；因此本地单机没有可用的 `/zhiyu` 话题列表/送入话题，需要本机同时运行 gateway 拓扑（或后续把 zhiyu 内核接入单机 server）。目前仓库也没有独立的「智语本地安装包」。

### 2026-12-26 第十四轮本地实测（本地单机内嵌智语内核：录音→AI纪要→送入话题完整闭环）

- 交付形态定稿（详见 `docs/zhiyu-local-install.md`）：
  - **仍是壹座本地单机，不另发独立智语安装包**：非云部署（`!CLOUD_MODE`）且配置了 `ZHIYU_DATABASE_URL`/`ZHIYU_PG_*` 时，`server.js` 自动挂载与 gateway 同一套 `registerZhiyuRoutes`（`/api/zhiyu/topics`、`/api/zhiyu/rooms/*`、`/api/zhiyu/capture-ingest/*`）；`ZHIYU_LOCAL_ROUTES=0` 可显式关闭，`ZHIYU_LOCAL_ROUTES=1` 缺 PG 时启动日志给出明确警告。
  - **单进程投递不再 HTTP 自叫**：`gateway/zhiyu/capture-ingest.js` 抽出 `createCaptureIngestHandler`（返回 `{status, body}`），`registerZhiyuCaptureIngest` 继续提供原 HTTP 机器凭据门并返回 `{ingest}`；`registerZhiyuRoutes` 暴露 `captureIngest`；`server.js` 把它挂到 `ctx.zhiyuLocalCaptureIngest`，`server/routes/voice.js` 的 `/api/voice/captures/:id/zhiyu-room` 检测到时直接进程内投递（不依赖 `GATEWAY_INTERNAL_URL`/`GATEWAY_PORT`/`CELL_GATEWAY_SECRET`），托管 gateway+cells 仍走原 HTTP 链路。`lib/settings-keys.js` 的 `SETTING_KEYS` 加入 `ZHIYU_DATABASE_URL`/`ZHIYU_PG_URI`/`ZHIYU_PG_URL`/`ZHIYU_PG_SCHEMA`/`ZHIYU_LOCAL_ROUTES` 供 Electron settings.json 转交子进程。
  - **本地身份对齐**：`server/routes/voice.js` 的 captureOwner 与 `server/routes/speaker-attribution.js` 的 owner 在未鉴权的本地模式统一回退 `owner@local`，与本地 zhiyu `resolveUser` 一致，录音方与话题 owner 是同一身份。
  - **本地内核边界**：`callAgent: null`、`settleTurn: null`、`startTimers: false`（本地话题房间/录音入话题可用；不跑智能体回合与插件轮询，需要智能体参与时仍走 gateway+cells 拓扑）。
  - **pack 文案与配置样例同步**：`packs/zhiyu/manifest.json` 说明「托管 gateway 或本地 server.js 内嵌同一套 gateway/zhiyu 内核」；`.env.example` 增加本地内嵌说明。
- 验证（2026-12-26）：
  - **真实单进程 HTTP 全链路**：`ZHIYU_TEST_PG_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu_test node scripts/test-local-zhiyu-e2e.mjs` → `LOCAL_ZHIYU_E2E_OK topic=zy_39e31b86816fb5a505 capture=cap_Suo_WlB-mAlYlqZKvRWEqg rows=6 asr=1 llm=1`。spawn 真实 `server.js`（无 gateway 进程），mock ASR/LLM 上游；验证新建话题 owner=`owner@local` → 创建采集 → 分片上传触发 ASR → finish → `/minutes` 生成结构化纪要（model=`mock-minutes-model`）→ 编辑后的 `minutesMarkdown` 送入话题 → `/api/zhiyu/rooms/:id/messages` 读回转写 + 人工补充纪要 + `recording_minutes` 标记（共 6 行）→ 重复送入 `alreadyInRoom:true` 幂等。
  - **本地单进程浏览器可见面**：启动真实 `server.js`（`PORT=3291`、`AUTH_MODE=none`、`ZHIYU_DATABASE_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu_test`、`ZHIYU_PG_SCHEMA=zy_local_probe`、mock 上游），真实 Chrome 1440×1100 zh-CN 执行 `/zhiyu` 录音纪要流程：入口可见 → 录音/停止 → AI 纪要（含决议/待办）→ 编辑加「（人工补充：下周二复核）」→ 话题选择器加载本地真实话题（`TOPIC_ROWS_BEFORE=1`）→ 新建并选中 `Web 录音纪要实测 1798230781848` → 确认送入成功卡；`PAGE_ERRORS=[]`，`WEB_CAPTURE_MINUTES_UI_OK`。新建话题落入本地 `zy_local_probe`（`zy_ce973da67501d1bd7a`，owner `owner@local`）。浏览器阶段 `/api/voice/*` 仍由 Playwright mock（真实 voice 路由由 HTTP E2E 覆盖），非真实麦克风。
  - **回归**：`node --test scripts/test-capture-ingest-minutes.mjs` 3/3；`node --test scripts/test-voice-capture-minutes.mjs` 11/11；`node scripts/test-voice-capture-minutes-e2e.mjs` 3/3；`npx biome check` 改动 JS 文件通过。清理后 `zy_local_probe` schema 已 DROP。
- 边界：没有独立智语安装包（随壹座本地单机提供）；本地内嵌内核不派发智能体回合/不跑插件轮询；mock ASR/LLM 证据不等于真实录音/模型质量验收；线上托管尚未部署本提交。
