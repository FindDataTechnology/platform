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

本地实测的 open-connector-mt（隔离数据目录，端口 3311）提供 **1574 providers / 18359 actions**；`gmail.send_email`、`slack.post_message`、`feishu_custom_bot.send_text_message`、`netease_mail.send_email` 等 preset 均已校验存在。

### 出站插件

1. 在话题插件面板选 preset 或搜索 open-connector Action；
2. 编辑 JSON 输入模板，支持变量：
   `{{title}}`、`{{status}}`、`{{tags}}`、`{{refs}}`、`{{ownerEmail}}`、`{{message}}`、`{{messageSeq}}`、`{{conclusions}}`、`{{digest}}`、`{{topic.id}}`、`{{topic.url}}`、`{{now}}`；
3. 点击「运行 / 发送摘要」→ 调 `POST /v1/actions/:actionId` → 写 `zy_topic_plugin_runs` + 时间线系统事件 + 更新插件最近状态/方向；
4. 模板含未知变量时直接 400 返回缺失变量列表，避免把空串发到外部；
5. 外部失败（例如 Gmail 尚未绑定 OAuth）返回 502、记录 failed run 与 `lastError`，不会谎报成功。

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

### 智能体插件

- 智能体作为话题房间的 `agent` 席位参与（在房间菜单邀请），其发言走现有 agent 通道；
- 外部智能体/连接器通过入站 webhook 或 comm adapter 的机器通道向话题投递公共信息；
- 真实邮箱/Slack 发送还需在 open-connector 控制台（面板里的「打开连接器控制台」/ `OPEN_CONNECTOR_URL`）绑定对应账号连接。

## 4. HTTP API

话题/事项：

- `POST /api/zhiyu/topics` `{title, tags?, refs?, description?}` — 创建长期话题（owner 自动入席，description 作为首条消息）
- `GET /api/zhiyu/topics?status=open|resolved|archived|all&q=` — 列表（带消息数/结论数/插件数/最近消息）
- `GET /api/zhiyu/topics/:id` — 详情（话题、成员、插件、结论、`isOwner`）
- `PATCH /api/zhiyu/topics/:id` `{title?, status?, tags?, refs?}` — owner 修改，写 `topic_updated` 系统事件
- `POST /api/zhiyu/topics/:id/messages/:seq/pin` `{pinned, kind?}` — owner 置顶/取消结论
- `GET /api/zhiyu/topics/:id/conclusions`

连接器目录：

- `GET /api/zhiyu/connectors/status`
- `GET /api/zhiyu/connectors/providers?q=&limit=`
- `GET /api/zhiyu/connectors/actions?q=&service=&limit=`
- `GET /api/zhiyu/connectors/actions/:actionId`

插件：

- `GET/POST /api/zhiyu/topics/:id/plugins`
- `PATCH/DELETE /api/zhiyu/topics/:id/plugins/:pluginId`
- `POST /api/zhiyu/topics/:id/plugins/:pluginId/run` `{seq?}` — 默认取最近一条人/智能体消息渲染模板
- `GET /api/zhiyu/topics/:id/plugins/:pluginId/runs`
- `POST /api/zhiyu/topics/:id/plugins/:pluginId/inbound-token/rotate`
- `POST /api/zhiyu/topics/inbound/:token` — token 鉴权，无人类会话

## 5. 可见面

- `/zhiyu?view=topics`（`TopicsBoard.tsx`）：话题事项列表、状态筛选、搜索、创建话题。
- `/zhiyu/:roomId`（`ZhiyuRoomPage.tsx` + `TopicPanel.tsx`）：话题房间顶部显示状态/标签/引用/结论数、owner 可标记已解决/归档/重开；插件面板可看连接器状态、挂载/启停/运行/轮换/删除插件并复制一次性入站 URL；消息气泡支持 owner「设为结论」与结论徽标。
- 文案已同步五种 locale（`zh-CN` / `en` / `es` / `fr` / `ja`）。

## 6. 本地验证

```bash
# 单测（真实 Express + SQLite + 本地假 OpenConnector HTTP 服务）
node scripts/test-zhiyu-topics.mjs

# 回归
node --test scripts/test-zhiyu-store.mjs scripts/test-zhiyu-rooms.mjs scripts/test-zhiyu-route-assembly.mjs \
  scripts/test-zhiyu-comm-adapter.mjs scripts/test-zhiyu-im-bridge.mjs \
  scripts/test-zhiyu-outbox-db.mjs scripts/test-zhiyu-outbox-metrics.mjs
npx biome check <changed files>
cd web && npx tsc --noEmit

# 真实 open-connector-mt（隔离数据目录，示例端口 3311）
cd ~/finddata/open-connector-mt
HOST=127.0.0.1 PORT=3311 OOMOL_CONNECT_ORIGIN=http://127.0.0.1:3311 \
  OOMOL_CONNECT_DATA_DIR=/tmp/oc-smoke OOMOL_CONNECT_ALLOW_OPEN_ADMIN=1 \
  OOMOL_CONNECT_CATALOG_READ=public npm run start
```

本地实测结论（2026-12-25）：真实 open-connector-mt 上创建话题 → 发消息 → 置顶结论 → 挂 `hackernews.get_top_stories` 并执行成功 → 挂 `gmail.send_email`（both）执行失败明确返回 OAuth 未连接且记录 failed run → 入站 webhook 写入 agent 消息并幂等去重 → 标记 resolved 后列表可查；Playwright 用真实 Chrome 打开 `http://127.0.0.1:3273/zhiyu?view=topics` 与话题房间，插件面板/结论/状态渲染正常。