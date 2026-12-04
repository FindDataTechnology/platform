# Proposal

## Why

Bot 通道送达的合同是「2xx 才算 delivered，非 2xx 让 fd-bot 重试」（`server/routes/bot-events.js` 头注释）。实现有两处 ack 与事实不符：

1. **去重先占导致重试永久丢。** `claimBotEvent` 在桥接**之前**写入去重行（`bot-events.js` 约 `:103`）；但桥接可重试失败时返回 503（`:117-119` retryable → 503）。fd-bot 按约定重试，同一 `platformMessageId` 命中已写入的去重行 → 回 200 `duplicate`，消息**永不再处理**。冷启动/网关瞬断（正是 2026-12-01 20:11 那类事故）会命中。
2. **人工回复失败仍回 200。** Chatwoot 人工回复转发到源通道时，`await sendTo(...)` 抛错被 catch 吞掉（`:165-177`），仍 `return res.status(200)` → fd-bot 标记已送达 → 访客收不到人工回复且无处可见。
3. **媒体-only 入站只 log 后回 200「delivered」**（`:127-135`），用户发图得到静默。
4. **去重表无清理任务**（`db.js:1768` 建表后无 prune），长期增长。

## What Changes

- **去重 claim 时机右移**：只有在「确定不再重试」之后才写去重行（桥接成功 / handoff / 进入 fire-and-forget turn），或对 retryable 503 路径显式回滚 claim。重试 delay 应仍能重新处理。
- **人工回复失败非 2xx**：`sendTo` 失败返回 503/502，让 fd-bot 重试；确属永久失败则记录并让发送者可见，而不是 200。
- **媒体-only 诚实**：要么消费媒体，要么回非 2xx（让 fd-bot 重试/发送者看到失败），不假装 delivered。
- **去重表保留期清理**：给 `bot_event_dedupe` 加 TTL prune（如 7/14 天）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复既有 bot 送达诚实性，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/routes/bot-events.js`、`db.js`（claim 时机/回滚、dedupe prune）。
- 影响人群：所有 IM 通道（Telegram/企微/飞书/Chatwoot）的访客与主人。

**Non-goals**：不改去重键语义（binding+platformMessageId）；不改 bridge 路由逻辑。
