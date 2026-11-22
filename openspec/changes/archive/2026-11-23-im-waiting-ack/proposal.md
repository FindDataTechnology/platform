# Proposal

## Why

**用户的报障**（2026-11-22，原话大意）：一个问题要思考很久才有回复，会让客户觉得这个功能有问题；复杂的问话可能要几分钟，这种情况应该提前告诉客户消息正在被处理。不同 IM 的处理机制应该不一样——发帖类型的、或者支持流式回复的，可以用不同的回复策略。

代码里的**实测现状**（不是猜测）：

- `server/bots.js` 的 `handleMessage` → `runTurn` 全程**一条消息都不发**，直到 `collectTurn` 拿到最终文本才回。回合硬超时 `BOTS_TURN_TIMEOUT_MS` 默认 **180 秒**——也就是说，用户最长可以对着一个黑洞等三分钟。
- 九个平台适配器（`server/bots/*.js`）**没有一个**实现打字状态或消息编辑。`sendText` 是唯一的出站原语。
- 现成的、per-platform 可配置的群内文案机制是有的（`gateway/zhiyu/lane-config.js` 的 `copy.events` + `gateway/zhiyu/im-lanes.json`），但里面没有「正在处理」这一类。

平台能力差异是真实的、且决定了策略不能统一：

| 平台 | 能改写已发消息吗 | 能主动发吗 | 结论 |
|---|---|---|---|
| telegram / slack / mattermost / feishu / chatwoot | 能（edit API） | 能 | 先占位、跑完**编辑成答案** |
| wecom / wechat-oa | **不能** | 能（IP 白名单内） | 先短回执，答案另发 |
| wecom-bot | 不能 | **只有一次性 response_code** | **必须什么都不发** |

最后那个是硬约束：`wecom-bot` 的 `response_code` 入站只能用一次（记忆与代码注释都记了 2026-11-19 的 60140 实测）。先发一句「正在处理」，答案就再也发不出去。这条车道**唯一的一次发送机会必须留给答案**。

## What Changes

- **adapter 契约新增能力位 `ack`**：`edit | placeholder | typing | passive-window | none`。与既有 `outbound` 同一纪律——加平台必须声明，调度层不猜。
- **九个平台逐个声明并实现**（能编辑的实装 `placeholder` + `edit`；`wecom-bot` 声明 `none` 并写明为什么）。
- **调度层统一执行策略**（`beginAck` / `settleAck`）：
  - `edit`：先发占位 → 回合结束把答案**编辑进同一条消息**；编辑失败回落另发（答案不能丢）。
  - `placeholder`：占位发出去，答案走正常发送路径（要过披露闸）。
  - `none`：不发。
- **长回合心跳**：占位消息每 `BOTS_ACK_BEAT_MS`（默认 45s）改写一次并带上已过秒数——静止的「正在处理…」三分钟，和黑洞没区别。
- **兜底收尾**：披露闸拦截 / 异常路径下，占位会永远停在「正在处理」，那比黑洞更糟（它承诺了有下文）。在**所有 reply 之后**把它改成一句诚实的话。
- **文案可配置**：`gateway/zhiyu/im-lanes.json` 的 `copy.events.bot_ack`，改一句不用改代码（符合 `im-lane-configuration` 既有要求）。

## Capabilities

### New Capabilities

（无——这是 `social-bot-channels` / `im-lane-configuration` 的能力增补，不是新系统行为。）

### Modified Capabilities

- `social-bot-channels`: 新增「回合进行中告知用户」这一类要求：平台按自身能力声明中间态形状，调度层据此执行；`none` 车道 MUST NOT 发回执；回合异常时占位消息 MUST 被收尾，不得停留在「处理中」。
- `im-lane-configuration`: `copy.events` 的覆盖面从「回执、无人作答、额度耗尽、会话结束」扩到含「回合处理中」（`bot_ack`）。

## Impact

- **代码**：`server/bots/adapter.js`（能力位）、九个 `server/bots/*.js`（声明 + 实现）、`server/bots.js`（`beginAck`/`settleAck`/心跳/兜底）、`gateway/zhiyu/im-lanes.json`（文案）。
- **测试**：新增 `scripts/test-bot-ack-capabilities.mjs`（11 条，能力表 + 调度骨架）与 `scripts/test-bot-ack-turn.mjs`（5 条，真回合三种形态 + 回落 + 兜底）。`test-bot-relay.mjs` 的 stub 显式关掉 ack（它测 relay 链路，不测中间态）。
- **不改**：入站管线、披露闸、台账、rate limit、串行队列、web 面。
- **风险**：中间态是**多一次平台调用**。所有调用都尽力而为（失败只记日志），不能影响答案；`edit` 失败必须回落，否则答案丢。这两条都有测试钉住。