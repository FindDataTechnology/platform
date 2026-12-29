---
lane: fix
stories:
  - us-alert-reaches-human
---

# Change: ops-alert-reaches-human-evidence

## Why

`us-alert-reaches-human`（任何告警最终能触达人）的实现与两条可跑探针已经落地在平台仓：`lib/notify-ledger-bridge.js` 让告警先写 `agent_messages`（form=alert、to=topic:ops.alerts）再 fanout；`lib/monitoring-adapter.js` 的四条告警规则（agent_stalled / agent_error_spike / memory_quota_exceeded / distillation_backlog）走同一通知路径且只投 inbox/email/webhook；`lib/alert-reaches-human.test.mjs` 与 `lib/native-delivery-retirement.test.js` 5/5 全绿；`scripts/test-ops-stories.mjs` 的 A1/A2 探针也已接通。

但本仓蓝图 `product-blueprints/ops.yaml` 的 `us-alert-reaches-human` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`；2026-12-18 归档的 `ops-story-evidence` 明确把当时仍判红的告警场景排除在声明之外，此后一直没有补上声明。结果是 Goal Loop 仍把该故事列为无载体 change 的缺口，门禁也无法把两条探针结果收成故事场景证据。本 change 只补故事证据载体与双侧登记，不改已经落地的实现，不改故事正文与 `ready` 状态（不把故事标成 verified）。

## Stories

- `us-alert-reaches-human` — 告警先落交流账本（agent_messages，form=alert，to=topic:ops.alerts），再经交流中心 /comm 与原生 inbox 触达值班人；外部 email/webhook 仅作可选通用出口，不再依赖 Mattermost。

## What Changes

- 新增 `acceptance.yaml`：以 `command-succeeds` 把 `us-alert-reaches-human.A1` / `.A2` 绑定到 `scripts/test-ops-stories.mjs` 的两条既有探针命令（`expect: "pass"`）。
- 新增 `specs/ops-alert-reaches-human-evidence/spec.md`：锁住 A1（四条平台告警规则注入 → 账本先落 alert → /comm 可读 → 仅 inbox/email/webhook 投递且无 mattermost）、A2（内置通道仅 5 个通用/原生通道、mattermost 退役、各 profile/preset 与监控告警通道不含 mattermost）以及蓝图双侧登记判据。
- 在 `product-blueprints/ops.yaml` 的 `us-alert-reaches-human` 上登记 `links.changes: [ops-alert-reaches-human-evidence]`，蓝图 version 18→19、updated 置 2026-12-29 并追加 history v19；故事正文、验收与 `status: ready` 保持不变。

## Non-goals

- 不改 `lib/notify-ledger-bridge.js`、`lib/monitoring-adapter.js`、`lib/notification-channels/index.js`、`lib/notification-router.js` 等已落地实现；
- 不改蓝图故事正文、验收 Given/When/Then 或 `status`（不手动标 verified）；
- 不触碰历史归档（`openspec/changes/archive/`）与 Tide 台账。

## Impact

- 文档／规格：`openspec/changes/ops-alert-reaches-human-evidence/*`、`product-blueprints/ops.yaml`（仅 links.changes + version/history）。
- 运行时代码：无（实现已在基线，本包只补证据载体与可执行声明）。
- 验证入口：`node scripts/test-ops-stories.mjs --story us-alert-reaches-human --scenario A1|A2`。