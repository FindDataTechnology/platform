# 任务：add-facet-comm-center

> 2026-12-25 用户授权后按特殊流程（fix 车道直接接管，见 `docs/development-lanes.md` §十）一次落地并补齐流程：
> 卡片队列因 pull-pool 波次反复被 operator 在 10–30 秒内强关而无法推进；实现、评审返修、本地可见面实测与归档由主会话直接完成。

- [x] 1.1 读面 API + store（`lib/agent-message-center.js`、`server/routes/agent-messages.js`、`lib/agent-message-store.js` 的 `reply()` 事务）  
  验证：`node --test lib/agent-message-center.test.mjs server/routes/agent-messages.test.mjs` → 全绿（含 A1–A12）。
- [x] 1.2 `/comm` 页面 + 路由/导航（`web/src/pages/CommCenterPage.tsx`、`web/src/App.tsx`、`web/src/components/Sidebar.tsx`）  
  验证：`node --test test/agent-comm-center-page.test.mjs` → 21 pass；`node scripts/design-lint.mjs` → 0 new violations；`npm --prefix web run typecheck`、`npm --prefix web run build` → OK。  
  评审返修：canReply 仅 `open`（与 `TRANSITIONS` 一致）；列表新增 refs 列；`formatAddr` 修 `[object Object]`；Sidebar 入口按 slug 去重。
- [x] 2.1 通知桥先落账本（`lib/notify-ledger-bridge.js`、`lib/notify-mcp-tool.js`）  
  验证：`node --test lib/notify-ledger-bridge.test.mjs lib/notify-mcp-tool.test.js` → 全绿。  
  适配：`retire-mattermost-native-delivery` 合入后通道口径为 inbox/email 等，A3 改用未配置的 `email` 通道验证 `not_configured` 降级；`store.insert()` 已 await。
- [x] 2.2 resolved 结论晋升永忆（`lib/agent-message-promote.js`、`scripts/agent-msg.mjs`、`facet/cli/facet.js`）  
  验证：`node --test lib/agent-message-promote.test.mjs scripts/test-agent-msg.mjs scripts/test-facet-cli-help.mjs` → 全绿。  
  返修：CLI `reply` 与 HTTP 共用 `buildReplyEnvelope()` + 事务化 `store.reply()`。
- [x] 3.1 用户可见面本地实测（特殊流程补充）  
  本地起 `node server.js`（PORT=3197，临时 FACET_ROOT/PLATFORM_DATA_DIR）：CLI 发送 request → `GET /api/agent-messages` 命中 → detail → reply → resolve → `q` 搜索 → 非法 `to` 400 → acked 再 reply 409；headless Chrome 渲染 `/comm` 出消息列表与 `role:tide-worker → role:tide-steward`，`[object Object]` 计数 0。
- [x] 3.2 归档与记账（特殊流程补充）  
  `docs/fix-log.md` 记一行；本 change 归档至 `openspec/changes/archive/2026-12-25-add-facet-comm-center/`；platform 侧部署/上线另按发布流程。
