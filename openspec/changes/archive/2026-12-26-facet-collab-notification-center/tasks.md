# Tasks — facet-collab-notification-center

> 机器可读计划见 `tasks.yaml`。本轮无 token 不开波次，由 MainAgent 走 Tide 特殊流程自实现自验。

## 1. 通知核心与存储

- [x] 1.1 新增 `lib/collab-notifications.js`：schema/DDL、确定性 id、投递计划、逐渠道回执、ack/feedback 幂等、rollup 与 attention/digest 输入
- [x] 1.2 新增 `lib/collab-notifications-store.js`：PG 两表 store、emit/deliverDue/list/get/ack/feedback、叙事批量确认、best-effort 发射与 pending attention 扫描

## 2. 接线与消费面

- [x] 2.1 新增 `facet/collab-notifications-routes.js` 并挂载 `facet/index.js`；attention manual/sync 发射、narrative read 联动确认、profile digest notify
- [x] 2.2 新增 `facet/cli/collab-notifications-commands.mjs` 与 CLI 分发；`/work-narratives` 通知中心视图（KPI/筛选/列表/详情回执/确认已读/反馈）

## 3. 指标、测试与收口

- [x] 3.1 `lib/collab-metrics-store.js`/`lib/collab-metrics.js` 读取通知回执并计算 ack rate、ack latency p50、noise ratio
- [x] 3.2 核心/PG/路由/接线/指标测试；蓝图 v9、指标目录 v6、docs 与 OpenSpec
- [x] 3.3 同步运行树、重启 broker、真实 HTTP/CLI/看板验证与截图，归档并写 `tide.changes`、推送 `gitee main`

## 4. 真实运行面证据（2026-12-26，Tide 特殊流程无 token 自实现自验）

- **测试**：`TIDE_ALLOW_PG_IN_TESTS=1 TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_USER=chengsishi TIDE_PG_DATABASE=facet node --test test/collab-notifications-core.test.mjs test/collab-notifications-pg.test.mjs facet/collab-notifications-routes.test.mjs test/collab-metrics-core.test.mjs test/collab-metrics-pg.test.mjs test/collab-context-access-pg.test.mjs facet/work-narrative-routes.test.mjs facet/collab-attention-routes.test.mjs facet/collab-profiles-routes.test.mjs facet/observability-html.test.mjs test/work-narrative-board-polling.test.mjs` 共 49 项全绿（core 6 / notifications PG 1 / routes 4 / metrics core 10 / metrics PG 1 / context access PG 1 / narrative routes 8 / attention routes 9 / profiles routes 1 / observability-html 5 / board-polling 2）；`npx biome check` 18 文件 0 error（仅既有未用参数 warning）；看板内联脚本 `node --check` 通过。
- **静态校验**：`node scripts/check-product-blueprint.mjs product-blueprints/long-term-collaboration.yaml --strict` 通过（9 stories，version 9）；`openspec validate facet-collab-notification-center --strict`、`collab-notifications` spec 与 `work-narrative` spec 校验通过。
- **真实运行树**：`/Users/chengsishi/finddata/paas-tide-local-wt` 同步 O9 新文件与最小接线（index 注册通知路由/store 注入、CLI 分发、attention/narrative/profiles 路由、public+dist 看板 HTML）并重启 broker（`GET /api/health` → `{"ok":true,"service":"facet"}`）；`GET /api/collab-metrics/catalog` → catalog version 6 / metricSchemaVersion 1 / 35 指标，三项通知指标状态 partial。
- **真实 HTTP 通知链路**：`POST /api/collab/notifications/emit` 两次（sourceId `o9-verify-20261226-a`/`-b`，tenant default / recipient owner@local）→ 201，分别生成 `ntf:1e56db075ea9935db267f108` 与 `ntf:59e7c157328ded4a982e7ca6`，各 3 条回执 `in_app:delivered / zhiyu_topic:pending_adapter / agent_message:pending_adapter`；对 A 执行 `POST /:id/ack`（`ok:true, changed:true, ackedCount:1`，ackActor=owner@local）与 `POST /:id/feedback` noisy（`ok:true, changed:true`）；`GET /api/collab/notifications` 返回 counts `{total:2, delivered:1, unread:1, acked:1, scheduled:0, pendingAdapter:2, channels:{agent_message:2, in_app:2, zhiyu_topic:2}}`。
- **真实指标快照**：`GET /api/collab-metrics?window=24h&tenantId=default&generation=o9v1&profileId=system-default&profileVersion=v1&harness=all&role=all` → 200，summary 35 指标 / present 29 / missing 6（O8 同窗口 present 26 / missing 9），catalogVersion 6：
  - `notification_ack_rate` = 0.5（1/2，sourceCounts receipts=6/delivered=2/acked=1/pendingAdapter=4）；
  - `notification_ack_latency_p50_minutes` = 0.152067（1 个确认样本，delivered→acked 约 9.1 秒）；
  - `noise_ratio` = 0.5（1/2，feedbackNoisy=1/noiseFlagged=0）。
- **真实 CLI**：运行树 `TIDE_PG_* TIDE_PG_DATABASE=facet node facet/cli/facet.js collab-notifications list --tenant default --recipient owner@local --limit 2` 退出 0，返回同样 2 条通知与 counts。
- **看板截图**：Chrome headless 渲染 `/work-narratives?view=notifications`（1440×1180）保存至 `/Users/chengsishi/Doubao/chats/2026-12-25/new-chat-130/work-narratives-o9-notifications.png`：通知中心 tab（未读 1）、KPI 待确认 1/未读回执 1/已确认 1/待推送 0/待接通道 2、通知列表与详情渠道回执表（agent_message/zhiyu_topic 待接通道、in_app 待确认）及确认已读/有用/噪音/静音按钮。
