# Design

## Context

见 proposal「Why」。核心约束来自**平台机制**，不是偏好：

- 五个平台（telegram / slack / mattermost / feishu / chatwoot）提供消息更新 API。
- 两个（wecom / wechat-oa）能主动发但无更新接口。
- 一个（wecom-bot）的出站机会是**消耗性**的：`response_code` 一次性消费，先发回执答案就发不出去（2026-11-19 实测 60140）。
- 一个（wecom-webhook）出站专用，没有入站。
- `handleMessage` → `runTurn` 的回合硬超时默认 180 秒，全程零消息。

## Goals / Non-Goals

**Goals**

- 用户不再对着黑洞等：能发中间态的车道，回合一开始就给出「已收到」。
- 每条车道的策略由**平台能力**决定，而不是一刀切。
- 中间态的任何失败都不能影响答案。
- 占位消息不会永久停在「处理中」。

**Non-Goals**

- 不做流式输出（逐 token 编辑消息）。那需要 collector 暴露中间 token，是另一个量级；当前文本只在回合结束时成形。
- 不改入站管线、披露闸、台账、rate limit、串行队列。
- 不给 `wecom-bot` 想办法「先回执再答案」——平台机制不允许，硬做就是丢答案。

## Decisions

### D1 能力位声明在 adapter，策略在调度层

**决定**：`adapter.ack = { mode, placeholder?, edit?, typing? }`，取值 `edit | placeholder | typing | passive-window | none`；`bots.js` 的 `beginAck` / `settleAck` 按 mode 执行。

**为什么**：与既有 `outbound` 同一纪律——「加一个平台就必须明确写出它的出站/中间态形状」，而不是让调度层按平台名分支推断。后者会在加平台时静默退化（`test-bot-outbound-capabilities` 记录的 Slack 教训：写得对，能力读成 none）。

**被否**：在 `bots.js` 里写 `if (bot.type === "wecom-bot") ...`。平台知识必须住在平台代码旁。

### D2 `edit` 是默认最佳形态，`placeholder` 是退让

**决定**：能改写的平台先发占位再编辑成答案（一条消息）；不能改写的先回执后答案（两条）。

**为什么**：一条消息从头到尾是体验上限——用户看到的是它「变成」答案，而不是聊天被两条消息刷。只有在平台不提供更新接口时才退让到两条。

### D3 一次性发送机会的车道 = `none`

**决定**：`wecom-bot` 声明 `none`，不发任何中间态。

**为什么**：`response_code` 一次性。发回执 = 答案发不出去。这条车道上「告知用户」和「给出答案」是**互斥**的，必须选答案。这不是策略权衡，是平台机制的硬约束。

**代价**：这条车道的用户仍会等。缓解靠「尽快出答案」，不靠假回执。将来的出路是平台方支持可编辑的主动回复，或改用别的车道。

### D4 心跳只对 `edit`

**决定**：`edit` 车道的占位每 `BOTS_ACK_BEAT_MS`（默认 45s）改写一次，带已过秒数；`placeholder` 车道不改（没有消息 id）。

**为什么**：静止的「正在处理…」等三分钟和黑洞没区别。文字在动，用户就知道还活着。

### D5 兜底收尾放在所有 reply 之后

**决定**：`runTurn` 正常结尾（`reply(result.text)` 之后）检查「占位还没被用掉」就改写为诚实的一句话。

**为什么**：披露闸拦截、tools-posture 拦截这些分支**不调用 reply**，占位会永远停着——比黑洞更糟，因为它承诺了有下文。

**踩过的坑**（实测）：最初把兜底放在 `finally` 里，结果它抢在 `reply(result.text)` 之前执行，把占位改成了「没能给出回答」，然后答案才发出来——用户看到的是「失败了」+ 正确答案两条。测试 `test-bot-ack-turn` 的 `expected placeholder→edit, got placeholder,edit,send` 抓到了这个。

## Risks / Trade-offs

- **多一次平台调用**：中间态是网络请求，失败模式要隔离。→ 每次调用都 `catch` 只记日志；`edit` 失败回落另发；两者都有测试。
- **心跳泄漏**：回合结束若忘了停，会持续改写已落定的消息。→ `settleAck` 与 `runTurn` 收尾都 clearInterval；心跳用 `unref()` 不阻止进程退出。
- **`wecom-bot` 的用户体验无解**：明确写进 spec 与代码注释，不留「以后补个回执」的错觉。

## Migration Plan

纯增补：能力位默认 `none`，未声明的平台行为与改造前一致（只发答案）。逐平台声明并实装，每个平台的 `ack` 紧挨着它自己的 `sendText`。回滚 = 回镜像。

## Open Questions

（无）
