---
lane: deep
stories: [us-ac-native-delivery]
---

# Proposal: retire-mattermost-native-delivery — 内部原生投递成为默认，Mattermost 退出通知路径

## Stories

- `us-ac-native-delivery`：内部原生投递成为默认，Mattermost 退出通知路径。

## Why（2026-12-24）

- **架构定位**：agent 交流是平台级机制能力，Mattermost 不是 AI-native 交流基础设施：它是面向人聊天的频道 + bot webhook，缺少统一信封、地址、义务/期限、状态机、去重聚合、回合制 pull inbox 与 `message_id` 记忆锚。用户已裁决 Mattermost 必须由内部组件取代，不能作为长期主干/长期 adapter。
- **今天仍然存在专用依赖**（`origin/main` 实测）：`lib/notification-channels/index.js` 仍 import 并注册 `mattermost`；`lib/notification-router.js` 的 `curator`、`operator` 与 `knowledge-curation` preset 仍含 `mattermost`；`lib/monitoring-adapter.js` 的告警规则仍路由到 `mattermost`；`lib/mattermost-notify.js` 仍是独立模块。生产 `mattermost` namespace 的 `mattermost-postgres-0` 仍处于 `ImagePullBackOff`（web/redis 虽 Running，数据面不可用）。
- **内部归宿已经立项**：同日 `add-facet-comm-center`（交流中心：读 API、`/comm`、通知先落 `agent_messages` 账本、resolved 晋升永忆）与 `facet-agent-comm`（统一账本/信封）承担内部可达路径；本 change 补上「把 Mattermost 专用通道从 active 代码与默认路由中退出」这一块能力切片。
- **世界级判据（benchmark）**：frontier = 成熟 IM（Slack/Mattermost/Matrix）的 bot 推送与 A2A agent 框架的 mailbox 各有所长，但前者没有义务账本，后者通常局限于单框架；gap = 我们的内部账本已存在却仍保留 Mattermost 专用路由/模块，通知默认依赖非 AI-native IM；lead_criterion = 默认通知与监控告警只经内部原生通道/通用出口投递，全量 active 通知代码没有 Mattermost 专用模块、导入与路由，切换/关闭任一外部 IM 不影响内部可达。
- **非目标**：不新建第二张消息表或第二套通知账本（由 `add-facet-comm-center` 负责）；不移除通用 `email` / `webhook` / `inbox` / `websocket` / `sse` 通道；不在本 change 删除生产 Mattermost workload/PVC（待本 change 上线且内部路径实证后走部署 fix 与线上实证）；不做智语 adapter（另立 `add-zhiyu-agent-comm-adapter`）。

## What Changes

1. **移除内置 Mattermost 通道**：`lib/notification-channels/index.js` 删除 `createMattermostChannel`/`mattermostConfigFromEnv` import、`sendMattermost` 与 `builtinChannels` 中的 `mattermost` 注册；保留 `websocket`、`sse`、`inbox`、`email`、`webhook` 五个原生/通用通道。
2. **删除 Mattermost 专用模块**：删除 `lib/mattermost-notify.js` 与 `lib/mattermost-notify.test.js`；active 代码中不再有任何对它的 import。
3. **通知路由去掉 Mattermost**：`lib/notification-router.js` 的 `curator` → `["inbox","email"]`，`operator` → `["inbox","webhook"]`，`knowledge-curation` preset → `["inbox","email"]`；其余 profile/preset 不变，`standard` 仍是 `["inbox","websocket"]`。
4. **监控告警路由到原生通道**：`lib/monitoring-adapter.js` 四条告警规则的 channels 去掉 `mattermost`，保留/增加 `inbox`、`email`、`webhook` 等原生/通用通道；投递仍复用 `deliver`，不新增第二条投递路径。
5. **测试与验收**：更新 `lib/notification-channels/index.test.js`、`lib/notification-router.test.js`、`lib/notify-mcp-tool.test.js`、`lib/monitoring-adapter.test.js`；新增 `lib/native-delivery-retirement.test.js` 覆盖内置通道表、路由结果、模块删除与静态残留；让 `us-ac-native-delivery` 的三条 Given/When/Then 在真实代码上由红转绿。

## Capabilities

### New Capabilities

- **agent-comm-delivery**：平台通知/告警的内置通道、路由 profile/preset 与监控告警通道的默认投递契约；本 change 定义「无 Mattermost 专用路径、内部原生通道为默认」的增量要求。

### Modified Capabilities

（无：本 change 只新增上述投递契约的 delta spec；不改 `agent_messages` 信封/表结构。）

## Impact

- **文件**：`lib/notification-channels/index.js`、`lib/mattermost-notify.js`（删）、`lib/mattermost-notify.test.js`（删）、`lib/notification-router.js`、`lib/monitoring-adapter.js` 及对应测试。
- **配置/部署**：`MATTERMOST_WEBHOOK_URL` 变为无效/被忽略；现有把 `mattermost` 作为 explicit channel 的配置会被 `getChannel` 过滤掉，需要改用 `inbox`/`email`/`webhook`；生产 Mattermost workload/PVC 清理另走部署 fix。
- **API/兼容性**：**BREAKING** `mattermost` 内置 channel id 被移除；`builtinChannels` 从 6 个变为 5 个。`handleNotify` 在未配置外部 IM 时仍以内部通道/通用通道运行，不会因缺少 Mattermost 抛错。
- **回滚**：本 change 为纯删除/改路由，回滚可 revert 提交；不影响 `agent_messages` 历史数据与已归档的 Mattermost change 文档。