# Tasks

## 1. 故事载体与带日期回执

- [x] 1.1 新增 `lib/investment-alert-subscribe.js`：按系列告警订阅服务（subscribe / evaluate / status / list / get），触发推送账本先行、带系列标识与订阅标识
- [x] 1.2 新增 `server/routes/investment-alert-subscribe.js` 并在 `server.js` 注册 4 条 `/api/investment-research/alert-subscriptions*` 路由，非法入参 400 具名错误码
- [x] 1.3 新增单测与路由测试 `lib/investment-alert-subscribe.test.mjs`、`server/routes/investment-alert-subscribe.test.js`
- [x] 1.4 新增 `scripts/capture-investment-research-alert-subscribe.mjs`，2026-12-29 经真实 `buildWorkMcpPlan` 接线连 `fd-daas-mcp alerts_list_series` + 真实 loopback HTTP 路由 + 真实 SQLite 站内信，采集 `receipts/alert-subscribe-2026-12-29.json`（订阅 id + 触发记录 + 前后状态读取，key 不落盘）
- [x] 1.5 在 `scripts/test-investment-research-stories.mjs` 新增 `us-inv-alert-subscribe` 两条场景判据（回执结构断言 + 真实现路由复跑 + 负例自证）
- [x] 1.6 新增本 change 的 `acceptance.yaml` / `spec.md` / `proposal.md` / `tasks.yaml`，并在 `product-blueprints/investment-research.yaml` 为 `us-inv-alert-subscribe` 登记 `links.changes: [investment-research-alert-subscribe]`（version 10→11，历史追加 v11，status 保持 draft，故事正文与验收不变）
- [x] 1.7 不改写 `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`：基线两份生成物已被前序并行包漂移（`--check` 报 STALE），按近期投研包口径只做 `server.js` 最小注册，避免改动生成物引发并行合并冲突

## 2. 已跑验证

- [x] 2.1 `node --test lib/investment-alert-subscribe.test.mjs server/routes/investment-alert-subscribe.test.js` — 7 tests / 7 pass / 0 fail
- [x] 2.2 `node scripts/test-investment-research-stories.mjs --story us-inv-alert-subscribe --scenario acc-inv-alert-1` — pass（exit 0）
- [x] 2.3 `node scripts/test-investment-research-stories.mjs --story us-inv-alert-subscribe --scenario acc-inv-alert-2` — pass（exit 0）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs investment-research-alert-subscribe` — 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/investment-research.yaml` — strict 通过
- [x] 2.6 `openspec validate investment-research-alert-subscribe --strict` — valid
- [x] 2.7 `node --check scripts/capture-investment-research-alert-subscribe.mjs && node --check scripts/test-investment-research-stories.mjs && git diff --check` — 无空白错误
- [x] 2.8 `node scripts/test-investment-research-stories.mjs --all` — 16 条投研场景判据全 pass

## 3. 诚实边界 / 已核对

- [x] 3.1 外部 `fd-daas-mcp` 的 `tools/list` 2026-12-29 实测只有只读告警工具（`alerts_list_series` / `alerts_get_series_latest` / `alerts_list_alert_rules` / `alerts_list_channels` / `alerts_list_events`）、无 `alerts_subscribe`（回执 `source.alerts_list_series.alerts_subscribe_tool_exposed=false`，且回执不含操作者 key）；订阅/触发/状态读取载体落在本仓平台侧，不伪造上游订阅写回执
- [x] 3.2 账本存储使用记录接缝（`ledgerStore` / `ledgerGetStore`，`lib/investment-alert-subscribe.js` 经 `recordNotifyInLedger`、capture 脚本注入记录型 `ledgerStore`）替代共享 PG 实例；投递与站内信走真实通知渠道运行时（`configureChannelRuntime` + inbox 渠道）+ 真实 SQLite 落库（`node:sqlite` `DatabaseSync` + `createNotificationStore`）
- [x] 3.3 故事 `status` 保持 `draft`，不改蓝图故事正文与验收场景（相对登记前仅新增 `links.changes: [investment-research-alert-subscribe]`），不手改 verified；升 verified / 归档由流程门按场景证据处理（本次收口按流程执行 `openspec archive`）