# Tasks

> 收口（2026-12-01）：§1/§2 全部完成并已分片上产（sha-68a36b5 / fab763f / 32668f2 / 0192bfc + fd-bot v0.1.9）。剩余 3.1b/3.2/3.3 标 [~]：都要求「AI→请人→Chatwoot 指派→真人回复→原通道收到」的真实端到端，需要同时具备企微/Telegram 两个真实通道凭据与一名 Chatwoot 真人坐席；单测与落库路径已覆盖，真跑待有坐席时补。

## 1. Thread 与归属

- [x] 1.1 迁移 v136：`conversation_threads` + `thread_ownership_events`；helper + 单测
- [x] 1.2a 入站写 identity crosswalk（`ensureIdentity`，不覆盖既有映射）
- [x] 1.2b 入站 upsert thread、按 ownership 决定是否起回合；human 静音
- [x] 1.3 归属变更事件可查
- [x] 1.4 已上片 `sha-68a36b5`；cell 日志 schema v136

## 2. Chatwoot 人台桥

- [x] 2.1 非 Chatwoot handoff：`lib/chatwoot-bridge.js` 确保 contact/conversation、指派真人、写摘要与映射；无 support bot 时失败封闭；单测
- [x] 2.2 真人回复回传：fd-bot v0.1.9 标 `direction=outgoing`（agent_bot 仍丢弃）；paas 经 `thread_bridges` 回原通道，不跑 AI
- [x] 2.3 `handoff_to_human` 可用：session 解析路由，不再依赖 per-bot env
- [x] 2.4 已上片 `sha-fab763f`（identity + handoff session）
- [x] 2.5 已上片 `sha-68a36b5`（thread/ownership）
- [x] 2.6 已上片 `sha-32668f2`（bridge，schema v137）
- [x] 2.7 已上片 `sha-0192bfc` + fd-bot v0.1.9（真人回复回传）

## 3. 历史与验收

- [x] 3.1 人工期间消息落 `thread_messages`（visitor/human）；交还 AI 时注入「非用户指令」历史前缀（最近 10 条）；单测覆盖 trim/前缀
- [~] 3.1b 真实交还后 AI 不重述的行为验收
- [~] 3.2 WeCom 与 Telegram 各真跑：AI→请人→Chatwoot 指派→真人回复→原通道收到
- [~] 3.3 接管期 AI 静音；usage 按同一 chatKey；归属事件可查
