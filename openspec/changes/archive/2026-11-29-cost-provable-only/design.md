# Design

## Context

见 `proposal.md`。板面读本地 `task_costs`；stamper 后台填。

## Decisions

### D1 结算值只认「能确定归属」的行

归属可确定的唯一充分条件是把 usage 行与某张卡绑定的键（per-turn request id 或等价物）。当前产线没有这个键：卡片历史只记 tokens，usage 行只记 api_key/account/时间。所以 USD 一律 `null`，原因写明。

### D2 时间窗不是归属

时间窗是**相关**关系，不是**同一**关系。同一 cell 多用户/多任务并发时，窗口必然包含他人调用。实测：$0.0045 → $0.0917。

### D3 估值可给，但必须标 estimate

`value_usd` 来自该卡自己的 tokens × 价目表，是客观归因加公开单价，可复算。它 MUST NOT 被写成 settled。

### D4 stamper 不联网

上一版让 stamper 读 admin usage，既有假数字风险，也把后台 lane 绑在计费面可用性上。现在零外部调用。

## Risks / Trade-offs

- 用户看不到「平台实收」，只看「按价目表值多少钱」。这是刻意的：宁可给可复算的估值，也不给假结算。
- 未来引入 per-turn request id 后可恢复 settled，本规格不阻止，只要求「可确定归属」。