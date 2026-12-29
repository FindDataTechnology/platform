# ops-alert-reaches-human-evidence Specification

## Purpose

锁定 ops 蓝图 `us-alert-reaches-human`（任何告警最终能触达人）两条验收场景的证据口径：
平台告警先落交流账本（`agent_messages`，form=alert，to=topic:ops.alerts）再 fanout 到
inbox/email/webhook，交流中心 /comm 可读且不含 mattermost（A1）；内置通知通道只有
websocket/sse/inbox/email/webhook 五个、mattermost 已退役（A2）。证据以
`scripts/test-ops-stories.mjs` 的 A1/A2 场景探针（真跑 `lib/alert-reaches-human.test.mjs`
与 `lib/native-delivery-retirement.test.js`）为准，并完成 `acceptance.yaml` 声明与蓝图
`links.changes` 双侧登记。

## ADDED Requirements

### Requirement: 平台告警先落交流账本再 fanout，且 /comm 可读、通道不含 mattermost

`us-alert-reaches-human.A1` 的判据 SHALL 由 `node scripts/test-ops-stories.mjs --story us-alert-reaches-human --scenario A1` 执行：静态检查通知→账本桥与 `/comm` 读面锚点，并真跑 `node --test lib/alert-reaches-human.test.mjs`（真实临时 SQLite 账本、真实通知收件箱表与真实 express HTTP 路由）。任一条件不成立 MUST 非零退出并具名报红。

#### Scenario: 注入 synthetic 告警走通知路径，先落账本再 fanout

- **WHEN** 运行 `node scripts/test-ops-stories.mjs --story us-alert-reaches-human --scenario A1`
- **THEN** 退出 0 并输出 `pass us-alert-reaches-human.A1`：`lib/notify-ledger-bridge.js` 写 `agent_messages` 且默认 `to=topic:ops.alerts`，`lib/notify-mcp-tool.js` 在 fanout 前调用 `recordNotifyInLedger`，`web/src/pages/CommCenterPage.tsx` 与 `/comm` 路由存在；注入 agent_stalled / agent_error_spike / memory_quota_exceeded / distillation_backlog 四条规则的 synthetic 信号后每条规则均 firing 且 ledger.ok=true，事件序列为 `ledger:<rule>` 严格先于 `deliver:<rule>`，账本 4 行 form=alert / to=topic:ops.alerts / state=open，`/api/agent-messages?to=topic:ops.alerts&state=open` 返回 4 条 alert 且可单条读回，投递通道集合恰为 `["email","inbox","webhook"]` 且不含 mattermost，原生 inbox 4 行真实落库，webhook 真发一次（alert.agent_error_spike），未配置 SMTP 的 email 如实 `skipped` / `not_configured`

### Requirement: 内置通知通道只有五个原生/通用通道，mattermost 已退役

`us-alert-reaches-human.A2` 的判据 SHALL 由 `node scripts/test-ops-stories.mjs --story us-alert-reaches-human --scenario A2` 执行：运行 `node --test lib/native-delivery-retirement.test.js` 必须 5/5 通过，并核对 `lib/notification-channels/index.js` 的内置通道 id 序列。任一条件不成立 MUST 非零退出并具名报红。

#### Scenario: 运行 native-delivery-retirement 测试 5/5 通过

- **WHEN** 运行 `node scripts/test-ops-stories.mjs --story us-alert-reaches-human --scenario A2`
- **THEN** 退出 0 并输出 `pass us-alert-reaches-human.A2`：`lib/native-delivery-retirement.test.js` 5 tests / 5 pass / 0 fail；builtinChannels 仅 websocket/sse/inbox/email/webhook 且 `getChannel("mattermost")` 为空，各 profile/preset 与监控告警通道不含 mattermost 且每条告警规则保留 inbox，mattermost 通知模块已删除且 active 源无 mattermost 文本/导入，handleNotify 的 curator preset 只路由 inbox/email，未配置的通用 email/webhook 仍如实 skipped；`lib/notification-channels/index.js` 内置通道 id 序列严格等于 `["websocket","sse","inbox","email","webhook"]`

### Requirement: 蓝图双侧登记且不把故事标 verified

`product-blueprints/ops.yaml` 的 `us-alert-reaches-human.links.changes` SHALL 含 `ops-alert-reaches-human-evidence`，change 侧 frontmatter `stories:` 与 `## Stories` 段同集，`acceptance.yaml` 的 dotted 场景声明均指向真实故事与场景；蓝图 version 递增并登记对应 history，故事正文、验收与 `status` 保持不变。

#### Scenario: 验收声明与蓝图校验通过

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ops-alert-reaches-human-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ops.yaml`
- **THEN** 退出 0：验收声明 2 条 scenario valid；蓝图 strict 通过，`us-alert-reaches-human.links.changes` 含本 change，version 由 18 升到 19 且 history v19 登记，故事 `status` 仍为 `ready`