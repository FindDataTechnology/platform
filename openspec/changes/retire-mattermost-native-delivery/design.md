# Design: retire-mattermost-native-delivery — 把 Mattermost 从默认投递面退掉

## 1. 问题与目标

`add-facet-comm-center` / `facet-agent-comm` 已经给出内部交流账本与可见面，但 active 通知代码仍把 Mattermost 当成一个内置通道：`lib/notification-channels/index.js` 注册 `mattermost`，`lib/notification-router.js` 的 curator/operator/knowledge-curation 默认路由含它，`lib/monitoring-adapter.js` 的告警默认投给它，且 `lib/mattermost-notify.js` 仍是独立模块。生产 `mattermost-postgres-0` 已处于 `ImagePullBackOff`，数据面不可用。

目标：完成「Mattermost 退出默认路径」这一能力切片——内部原生通道（`inbox`/`websocket`/`sse`）与通用通道（`email`/`webhook`）保留，Mattermost 专用代码、导入与默认路由全部移除；不新增第二套投递/账本逻辑。

## 2. 与世界级基准对比

| | Slack / Mattermost / Matrix + bot | 本设计 |
|---|---|---|
| 默认出口 | 依赖外部 IM 服务存活与配置；频道/账号运维是前置条件 | 默认 `inbox`/`websocket` 等内部契约；外部用通用 `email`/`webhook` 可选接入 |
| 语义 | 消息=聊天文本；无义务/期限/状态 | 义务/状态/去重/审计在 `agent_messages`（已有），通知出口只做 fanout |
| 故障隔离 | IM 挂了通知随之中断 | 通道不可配置/不可达返回结构化 skipped/error，不阻塞内部记录与其他通道 |
| 长期维护 | 每个 IM 一套专用代码与配置 | 无 IM 专用模块；新增渠道走通用 adapter，不做 Mattermost 特例 |

选型结论：不保留 `mattermost` 内置通道，不把它重命名为通用 adapter；`email`/`webhook` 已覆盖外部出口需求，Mattermost 专用逻辑没有理由继续留在 active 代码里。

## 3. 变更范围与数据流

```
handleNotify / monitoring.evaluate
          │
          ▼
  resolveChannels / rule.channels
          │   仅 inbox/websocket/sse/email/webhook
          ▼
       deliver(message, channels)
       ├─ inbox      → notification store
       ├─ websocket  → cell WS
       ├─ sse        → SSE clients
       ├─ email      → SMTP（未配置则 skipped）
       └─ webhook    → 通用 HTTP POST（未配置则 skipped）
```

- `lib/notification-channels/index.js`：移除 Mattermost import/函数/注册；`builtinChannels` 只留 5 个通道。未知 channel（包含旧配置里的 `mattermost`）在 `handleNotify` 的 `getChannel` 过滤阶段被丢弃，不抛错。
- `lib/mattermost-notify.js` / `lib/mattermost-notify.test.js`：删除；全仓 active 代码不再 import。
- `lib/notification-router.js`：profile 改为 `curator: ["inbox","email"]`、`operator: ["inbox","webhook"]`；`PRESET_NOTIFICATION["knowledge-curation"]` 改为 `["inbox","email"]`。`standard` 保持 `["inbox","websocket"]`。
- `lib/monitoring-adapter.js`：`agent_stalled` → `["inbox","email"]`；`agent_error_spike` → `["inbox","email","webhook"]`；`memory_quota_exceeded` → `["inbox"]`；`distillation_backlog` 保持 `["inbox"]`。
- 测试：旧的 6 通道断言改为 5 通道；`notify-mcp-tool.test.js` 的 curator 期望改为 `["inbox","email"]`；新增 `lib/native-delivery-retirement.test.js` 同时验证通道表、三种路由解析和 Mattermost 模块/静态残留；`monitoring-adapter.test.js` 验证告警 channels 含 `inbox` 且不含 `mattermost`。

## 4. 文件改动清单

| 文件 | 动作 |
|---|---|
| `lib/notification-channels/index.js` | 删除 Mattermost import/`sendMattermost`/注册 |
| `lib/notification-channels/index.test.js` | 改为 5 通道断言、移除 Mattermost 投递用例 |
| `lib/mattermost-notify.js` | 删除 |
| `lib/mattermost-notify.test.js` | 删除 |
| `lib/notification-router.js` | curator/operator/knowledge-curation 去掉 Mattermost |
| `lib/notification-router.test.js` | 更新期望；recipient 用例改用通用通道 |
| `lib/notify-mcp-tool.test.js` | 更新 curator 预设期望通道 |
| `lib/monitoring-adapter.js` | 四条告警规则改原生/通用通道 |
| `lib/monitoring-adapter.test.js` | 断言告警 channels 含 inbox、不含 mattermost |
| `lib/native-delivery-retirement.test.js` | 新增：真实源码/导出的无 Mattermost 验收测试 |

## 5. 边界、反目标与回滚

- **anti_goals**：不新增第二张消息表/第二套账本（归 `add-facet-comm-center`）；不删 `email`/`webhook`；不保留 `mattermost` 作为隐藏 adapter；不改 `agent_messages` 信封/状态机；不在本 change 动生产 K8s。
- **部署衔接**：本 change 上线后，通知默认走内部通道；`MATTERMOST_WEBHOOK_URL` 不再被读取；生产 `mattermost` namespace 的 web/redis/postgres/PVC 清理另走部署 fix，并用集群实证确认无残余引用。
- **回滚**：revert 本 change 提交即可恢复 Mattermost 模块与路由；已归档的 Mattermost 文档不删除，仅作为历史证据。
- **权限/多租户**：通道层本身不保存凭据或跨租户数据；移除 Mattermost 不改变现有 `inbox`/email/webhook 的凭据注入与隔离边界。