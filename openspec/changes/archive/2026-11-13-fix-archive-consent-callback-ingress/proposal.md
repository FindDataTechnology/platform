## Why

`msg_audit_approved`（客户在微信里改「是否同意存档」）的回调在平台 cell 里**没有可达路径**——不是「没实现」，而是实现了却没有任何调用者：

1. 解码模块早就在位：`server/archive/consent-event.js` 的 `applyApprovalEvent` 负责失效缓存、写跨进程水位（`archive_consent_event`）、必要时落 `archive_conversation.agree_state`。
2. 它唯一的调用者是 `server/archive/cli.mjs` 的 `consent-event` 命令，**从 stdin 读明文 XML**。cell 里没人会往那个进程的标准输入灌企微回调：拉取是 CronJob（`cli.mjs pull`），读面是 MCP（`mcp.js`），平台入口 `server.js` 全文没有一个 `consent`。
3. 平台**确实有一条经过真验签的回调入口**：`server/routes/bots.js` 的 `/api/bots/webhook/:botId/:secret`，AES-256-CBC 解密与 `msg_signature` 校验都在 `server/bots/wecom.js`。但该适配器的 `parseMessage` 第二行就是 `if (xmlField(message, "MsgType") !== "text") return null;` —— `Event=msg_audit_approved` 的 `MsgType` 是 `event`，于是被判成「非文本」，路由只打一行 `non-text payload ignored` 然后回 200 success。

后果可量化，且方向最坏：同意缓存 TTL 是 5 分钟（`createConsentCache` 默认 `ttlMs = 5 * 60 * 1000`）。客户撤回同意后，拉取侧最多还会**继续把新消息写进库 5 分钟**。这不是延迟问题，是「客户说不许存，我们还在存」——合规缺口，而现有测试看不见：`scripts/test-archive-consent-event.mjs` 的「接线」一节自己写着「不是模块写好了但没人调」，却只验了 CLI，cell 里恰恰没人调。

2026-11-13 复核（可复跑）：

```
grep -rln "msg_audit_approved\|applyApprovalEvent" server/
  → server/archive/{consent-event.js,consent.js,store.js,cli.mjs}   （零 routes）
grep -n "consent" server.js
  → （无输出）
grep -n 'MsgType' server/bots/wecom.js
  → 113:    if (xmlField(message, "MsgType") !== "text") return null;
```

## What Changes

- **适配器学会认出事件**：`server/bots/wecom.js` 增加 `parseEvent(req, cred)`，只把 `MsgType=event` 的**明文**交出去；不解释语义、不碰业务。
- **路由把事件交出去而不是丢掉**：`server/routes/bots.js` 在 `!message` 分支先问 `parseEvent`；认到事件就交给存档入口并回 200 `success`，**不建回合、不进 acceptance**（事件不是消息，不该占一条 turn 的键）。
- **存档侧接住**：新增 `server/archive/consent-ingress.js`，把回调明文交给已有的 `applyApprovalEvent`。只写库、不依赖进程内缓存——拉取在另一个进程里，跨进程水位才是那条通道（`consent-api.js` 用 `entry.at >= eventAt` 判缓存是否还新鲜）。
- **失败隔离**：存档侧任何异常（库没开、表坏了、XML 读不懂）MUST NOT 让 bot webhook 回 5xx。企微收到非 200 会重试并放大故障，而人根本看不出是存档拖垮了 bot 车道。
- **门只认 `ARCHIVE_DB`**：未配置时整条路径 no-op。该 env 本就是开闸清单五项之一，所以「配了才算启用」这件事已经有唯一的开关。
- 补回归测试，覆盖「修复前必红」的两条：事件经真签名加密的回调走通并落库；文本消息不被误判成事件。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `wecom-archive`：新增 requirement——撤回同意必须在平台内立刻生效，不得等缓存过期；并给出两条判据：回调入口可达、存档侧故障不得外溢到 bot 车道。

## Impact

- 代码：`server/bots/wecom.js`（+`parseEvent`）、`server/routes/bots.js`（+事件分支）、`server/archive/consent-ingress.js`（新）、`scripts/test-archive-consent-callback.mjs`（新）。
- 部署：企微自建应用的「接收消息 URL」必须指向本平台的 bot webhook（`/api/bots/webhook/<botId>/<secret>`）。这是本次新增的开闸前置，写进 `docs/wecom-two-channels-golive-2026-11-12.md` 的开闸清单。
- 线上行为：`ARCHIVE_DB` 未配置时零变化；代码改动要下一次出片才进镜像。
