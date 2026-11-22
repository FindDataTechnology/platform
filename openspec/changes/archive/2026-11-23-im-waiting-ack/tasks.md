# Tasks

> **归档豁免：2026-11-23 6.2 是生产行为验证（需真实 wecom-bot / edit 车道回合且客户端可见回执），代码与出片已完成（6.1 字面量实证），剩这条要人用真实 IM 车道跑一轮**

## 1. 能力位（adapter 契约）

- [x] 1.1 `adapter.js` 定义 `ACK_MODES` 与 `ackCapabilityFor` / `ackCapabilityOfBot`；未知类型答 `none`。验证：`test-bot-ack-capabilities` 的「unknown types answer none」与「coverage derived from BOT_TYPES」两条绿。
- [x] 1.2 通用 `channel` 行按绑定的平台取能力。验证：该测试的「a generic channel bot reads its bound platform's capability」。

## 2. 九个平台声明并实装

- [x] 2.1 telegram / slack / mattermost / feishu / chatwoot 声明 `edit` 并实装 `placeholder` + `edit`。验证：能力表测试。
- [x] 2.2 wecom / wechat-oa 声明 `placeholder`（能发不可改）。验证：能力表测试。
- [x] 2.3 **wecom-bot 声明 `none`**，代码注释写明 response_code 一次性消费。验证：能力表测试的否定断言「wecom-bot MUST be none」。
- [x] 2.4 wecom-webhook 声明 `none`（出站专用）。

## 3. 调度层

- [x] 3.1 `beginAck`：只对 `edit`/`placeholder` 发；fd-bot 传输跳过（避免两条投递路径）；失败只记日志。
- [x] 3.2 `settleAck`：`edit` 把答案编辑进占位；失败返 false 让调用方另发；编辑只发生一次（`used` 标记）。
- [x] 3.3 心跳：`edit` 车道每 `BOTS_ACK_BEAT_MS` 更新占位带已过秒数；回合结束停。验证：`test-bot-ack-turn` 的三种形态 + 回落。
- [x] 3.4 兜底收尾放在**所有 reply 之后**（不是 finally）：异常路径不会让占位停在「处理中」，也不会抢在答案前改写。验证：`test-bot-ack-turn` 的「a failed turn rewrites the placeholder」与「正常答案优先」。

## 4. 文案

- [x] 4.1 `im-lanes.json` 的 `copy.events.bot_ack`（纯字符串形态——对象形态要走 phase 分支，取不到）。验证：`copyForEvent(cfg, "bot_ack", null)` 返回非空。

## 5. 测试

- [x] 5.1 `scripts/test-bot-ack-capabilities.mjs`（11 条）。
- [x] 5.2 `scripts/test-bot-ack-turn.mjs`（5 条，真回合）。
- [x] 5.3 `test-bot-relay.mjs` 的 stub 显式 `ack: { mode: "none" }`（它测 relay 链路，不测中间态）。验证：14 条绿。
- [x] 5.4 全部 bot 测试回归：ack 11 + turn 5 + outbound 6 + events 8 + relay 14 + allowlist 15 + wake 3 + acceptance 7 + lane-config 11 全绿。

## 6. 出片与上线

- [x] 6.1 出片（公开仓线），preflight 用字符串字面量验产物。（2026-11-23 实证：生产镜像 /app/server/bots.js 含字面量「中间态心跳」×1、bots/adapter.js 含「ackCapabilityOfBot」×1；代码在 main f8c1e4353）
- [ ] 6.2 滚 tag → 生产验：`wecom-bot` 车道不发回执、`edit` 车道一条消息变答案。

## Workflow follow-up

- 归档前 `openspec validate` + `openspec sync`（两份 delta 合入主 spec）。
- 真机验收需要可用的 IM 车道凭据；若暂缺，以单测 + 源码级断言为准并如实记录。