# Tasks — fix-archive-consent-callback-ingress

> 代码与测试已落地（分支 `feat/wecom-archive-ingest`）。反向验证已做：把 `parseEvent`
> 临时改名后，主断言变红（`agree_state` 停在 `agree`），其余用例不跟着假红；
> 还原后 sha256 与注入前一致。

## 1. 适配器认出事件

- [x] 1.1 `server/bots/wecom.js` 加 `parseEvent(req, cred)`：`MsgType !== "event"` 回 `null`，认到则回 `{ event, xml, from }`（明文，已由 `verifyWebhook` 验过签）
- [x] 1.2 `parseEvent` 不解释语义、不落任何副作用（换一个事件类型也照样原样交出去）
- [x] 1.3 `parseMessage` 的行为不变——文本消息路径零改动

## 2. 路由把事件交出去

- [x] 2.1 `server/routes/bots.js` 的 `!message` 分支先问 `parseEvent`（`typeof === "function"` 才问，别的适配器不受影响）
- [x] 2.2 认到事件：动态 import 存档入口 → 消费 → 记一行日志（含事件名与采纳结果）→ 回 200 `success`
- [x] 2.3 事件**不进** acceptance 存储、**不建**回合（事件不是消息）
- [x] 2.4 `parseEvent` 抛错按验签失败回 403；存档侧抛错只记日志、照常回 200（企微的重试不会让库变成可写）

## 3. 存档侧接住

- [x] 3.1 新增 `server/archive/consent-ingress.js`：`handleInboundEvent({ event, env, now })`，把明文交给 `applyApprovalEvent`
- [x] 3.2 门只认 `ARCHIVE_DB`：未配置即 `{ handled:false, reason:"archive_db_unset" }`，不打开库、不建文件
- [x] 3.3 只写库、不传进程内缓存（跨进程靠 `archive_consent_event` 水位）
- [x] 3.4 非本通道事件（共用回调 URL 的常态）零副作用，返回 `not_approval_event`

## 4. 测试（修复前必红）

- [x] 4.1 真签名 + 真 AES 加密的 `MsgType=event / Event=msg_audit_approved / Status=0` 打到 `/api/bots/webhook/:botId/:secret` → 200，且库内 `agree_state='disagree'`；**反向验证**：换成修复前的适配器该条必须红（实测：`parseEvent` 改名后 3 红 5 绿，红的正是主断言与两条 `parseEvent` 存在性用例）
- [x] 4.2 文本消息不被误判成事件（`parseEvent` 回 `null`，消息仍走原管线）
- [x] 4.3 台账：`archive_consent_event` 水位被写下，且一个**新建**的 resolver 会因此放弃缓存、重查（`calls` 1→2）
- [x] 4.4 未配置 `ARCHIVE_DB`：回 200、无副作用、不产生库文件
- [x] 4.5 存档侧注入异常：路由仍回 200，bot 文本消息路径不受影响（`ARCHIVE_DB` 指向目录 → `archive_error:...unable to open database file`，仍 200 `success`）

## 5. 收口

- [x] 5.1 `docs/wecom-two-channels-golive-2026-11-12.md` 开闸清单补一条：企微应用「接收消息 URL」必须指向 bot webhook（新增 §4.2「第 ⑥ 件」，含最小验收动作与反向对照）
- [x] 5.2 `node --test` 新用例 8/8；bot 车道回归 `test-wecom-bot-pipeline` 5/5、`test-bots` 24/24、`test-bot-webhook-durability` 5/5、`test-bot-acceptance` 7/7、`test-gateway-bot-webhooks` 5/5、`test-archive-consent-event` 12/12、`test-archive-bot-scope` 3/3；`biome check` 4 文件无告警
- [x] 5.3 `openspec validate fix-archive-consent-callback-ingress --strict` 通过
- [x] 5.4 推分支（不自行出片、不自行滚版）：分支 `feat/wecom-archive-ingest` = `733b22ccd`；
      生产线 `release/cell-session-persona` = `0564e4f74`（独立 worktree 落文件面，落盘后逐字 `cmp` 一致；
      落前已核线上三处改动文件与修复前 `86e7d8dd6` 逐字相同、两个新文件不存在 ⇒ 纯增量，不回退别人的改动）
