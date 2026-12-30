# Notification Center Integration Guide

Agent / 任务 / Pack 如何主动通知并上报工作成果。

## 1. 一句话接入

Agent 完成任务后调用 `memory_notify`：

```js
await handleNotify({
  event: "task.completed",
  payload: {
    taskId: "task-123",
    summary: "完成 A 股日线抓取 12-01~12-15",
    memoryPagesCreated: ["default/notes/abc.md"],
    handoffsCreated: ["<handoff-id>"],
  },
  priority: "normal",
}, {bus, sink, presetId: "agent-work", source: {kind: "agent", id: "impl-1"}});
```

返回：

```json
{
  "deliveryId": "dlv-…",
  "eventId": "evt-…",
  "accepted": true,
  "queued": true,
  "routed": {"channels": ["inbox", "websocket"], "source": "preset", "profile": "standard"},
  "reportId": "wr-…",
  "delivery": [{"channelId": "inbox", "success": true}, {"channelId": "websocket", "success": true}]
}
```

## 2. 事件类型与必填 payload

| event | 必填字段 |
|---|---|
| `task.completed` | `taskId`, `summary`（+ 可选 `artifacts[]`, `metrics`, `memoryPagesCreated[]`, `knowledgeConceptsPublished[]`, `handoffsCreated[]`） |
| `task.failed` | `taskId`, `error`, `stage` |
| `agent.error` | `agentId`, `error`, `context` |
| `agent.stalled` | `agentId`, `lastHeartbeat` |
| `memory.page_written` | `pageRel`, `type`, `title` |
| `memory.handoff_created` | `handoffId`, `toAgent`, `summary` |
| `knowledge.published` | `conceptId`, `type`, `title` |
| `knowledge.stale_detected` | `conceptId`, `staleAfter`, `daysOverdue` |
| `custom` | `customType` |

## 3. 通道路由（优先级从高到低）

1. 显式接收者绑定通道（`recipientChannels`）
2. Pack manifest `notification.channels`
3. 岗位 `notificationProfile`（`standard` / `curator` / `operator` / `silent` / `realtime`）
4. 预设默认（见 `lib/notification-router.js` 的 `PRESET_NOTIFICATION`）
5. 全局兜底：`inbox` + `websocket`

路由结果原样回传在 `routed` 字段里 — 收不到通知时先看它。

## 4. 七个内置通道（原生/通用 + IM + 智语）

`websocket` · `sse` · `inbox` · `email` · `webhook` · `im` · `zhiyu`

- `im`：复用平台既有 IM 机器人通道（`server/bots/*` 的平台适配器统一经 `fd-bot` 出站）。需要 `FD_BOT_URL`、`FD_BOT_SECRET`，目标从消息 `payload.botBindingId/chatKey` 或部署默认 `NOTIFY_IM_BINDING_ID/NOTIFY_IM_CHAT_KEY` 解析；一条 binding 对应一个 IM 平台/机器人，通知 Ability 不直接硬编码平台渠道。
- `zhiyu`：复用 `lib/zhiyu-comm-adapter.js` 把通知投影到智语房间。需要 `CELL_GATEWAY_SECRET`、`CELL_USER_EMAIL`，房间从 `payload.zhiyuRoomId` / `payload.refs`（`zhiyu_room:<id>`）或部署默认 `NOTIFY_ZHIYU_ROOM_ID` 解析。
- 通知在 fanout 之前先写交流账本（`agent_messages`，`form=alert`，默认 `topic:ops.alerts`，见 `lib/notify-ledger-bridge.js`），因此可在交流中心 `/comm` 读到；这条内部通讯机制是每条通知的必经记录，不依赖外部出口是否配置。
- Mattermost 专用通知通道已于 2026-12-25 退役（`retire-mattermost-native-delivery`）；外部 IM 出口通过通用 `im`（fd-bot binding）和 `zhiyu` 接入，另有通用 email / webhook。

逐通道独立投递，任一失败不阻塞其余；聚合结果在 `delivery` 数组，`success:false` 的条目带 `error.retryable`。

## 5. 成果上报字段

payload 里出现以下任一字段时自动构造 WorkReport 并入库：

`memoryPagesCreated` · `knowledgeConceptsPublished` · `handoffsCreated` · `notificationsSent`

查询与聚合：

```js
const rows = await sink.query({reporter: "agent", scope: "task"});
const agg  = await sink.aggregate({byReporter: true, byScope: true});
// => [{key:"agent/task", count, success, failed, successRate, memoryPages, concepts}]
```

## 6. 监控告警

`createMonitoringAdapter({deliver}).record(event)` 消费事件总线事件，自动计算 10 项指标并评估 4 条基线告警：

| 告警 | 条件 | 通道 |
|---|---|---|
| `agent_stalled` | 心跳 > 300s | inbox, email |
| `agent_error_spike` | 5 分钟错误率 > 10% | inbox, email, webhook |
| `memory_quota_exceeded` | 用量 > 配额 90% | inbox |
| `distillation_backlog` | 积压 > 1000 | inbox |

告警与通知走同一条投递路径：触发后先写交流账本（`agent_messages`，`form=alert`，默认 `topic:ops.alerts`，见 `lib/notify-ledger-bridge.js`），再 fanout 到上表通道，因此可在交流中心 `/comm` 读到；账本写失败 degrade-open 不阻塞告警 fanout。

告警发过就进入 1 小时静默窗；条件消失发 `resolved`。

## 7. 故障排查

| 现象 | 看什么 |
|---|---|
| 没收到通知 | 返回值的 `routed` 与 `delivery`；通道是否在 `builtinChannels` 里 |
| 成果查不到 | `notify` 返回值里有没有 `reportId`；payload 是否带成果字段 |
| 告警不触发 | `adapter.snapshot()` 指标值；`evaluate()` 返回的 `results` |
