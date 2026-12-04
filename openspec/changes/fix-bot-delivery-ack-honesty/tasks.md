# Tasks

## 1. 去重 claim 时机右移 / 回滚

- [x] 1.1 `server/routes/bot-events.js`：把 `claimBotEvent(bot.id, messageId)` 从桥接前移到「确定不再重试」之后（桥接成功返回 / handoff 完成 / 进入 fire-and-forget turn 前），或对 retryable 503 分支显式删除该 claim 行（`releaseBotEvent`）。验证：桥接返回 503 后 fd-bot 重试，消息仍被处理（不被 duplicate 吞）。
- [x] 1.2 成功路径的幂等保持：真正重复投递（同一 messageId 已处理完）仍回 200 duplicate。验证：处理成功后再投同一 id → duplicate。

## 2. 人工回复失败非 2xx

- [x] 2.1 `bot-events.js` 的 Chatwoot 人工回复转发：`sendTo` 抛错时返回 503/502（带 `retry:true`），不再 200；成功才 200 `relayed`。验证：注入 sendTo 失败 → 响应非 2xx，fd-bot 重试。
- [x] 2.2 若确认永久不可送达（如通道已解绑），记结构化失败并让发送者/控制台可见，而非静默 200。

## 3. 媒体-only 诚实

- [x] 3.1 媒体-only 入站：要么真正消费媒体（转成可用输入），要么返回非 2xx 让 fd-bot 重试/发送者看到失败；MUST NOT 只 log 后 200 delivered。验证：发图后行为与状态一致。

## 4. 去重表清理

- [x] 4.1 `db.js`：为 `bot_event_dedupe` 增加保留期 prune（如 >7 天删除），挂在既有清理周期。验证：注入旧行，prune 后消失。

## 5. 验收

- [x] 5.1 单测红绿对照：先写「桥接 503 后重试被判 duplicate」「sendTo 失败仍 200」的失败用例，再修到绿。
- [ ] 5.2 真机：冷启动/瞬断场景下消息经重试最终送达；人工回复通道失败时 fd-bot 收到非 2xx 并重试。附证据。

  > 待部署后真机验证（本 change 只落代码与单测红绿；真机证据随下一条 release 补）。
