## ADDED Requirements

### Requirement: 会话轮换的触发只认真执行过的回合

定时任务在开跑前决定是否换会话时，判据 SHALL 按 `history[]` 条目的**类型**分流，SHALL NOT 按 `success` 的原始形状猜测：

- 「上一轮失败」SHALL 仅在上一行 `kind` 为 `execution`（旧数据按 `state` 落在 done/failed/interrupted/skipped 回退识别）且 `success !== true` 时成立；
- `missed`（排期到了但从未开始）、`superseded`（被同岗位新一轮顶替）、`queued-upgrade` 与 `meta`（元数据留痕）SHALL NOT 触发轮换——它们没有失败的子进程，也没有值得丢弃的上下文；
- 另外两个触发条件（worker 车道的溢出标记 `rotateNextSession`、最新计量回合的 token 达到窗口阈值）SHALL 保持原语义不变。

三支判定 SHALL 由同一个可导出的纯函数给出，执行路径与测试共用同一实现，SHALL NOT 在两处各写一份条件。

每次因上述任一条件换会话时，该回合的执行行 SHALL 记下成因（`sessionRotatedCause`，取值 `overflow` / `failed_round` / `context_pressure`），使 `sessionRotated: true` 可被读方直接归因，而不必从上一行的 `success` 与 `tokens` 反推。该字段为增量遥测：缺字段表示该行出自本改动之前，读方不得据此判定轮换「没有原因」。

#### Scenario: 上一轮是 missed，不换会话

- **WHEN** 定时任务的 `history[]` 最后一行是 `{kind:"missed", success:null}`（排期到了但从未开始），且没有溢出标记、token 未达阈值
- **THEN** 下一次排期轮 SHALL NOT 换会话：`sessionId` 保持不变，该执行行 SHALL NOT 带 `sessionRotated`
- **AND** 累积的上下文 SHALL 继续被沿用

#### Scenario: 上一轮真失败，照常换会话

- **WHEN** `history[]` 最后一行是 `{kind:"execution", state:"failed", success:false}`
- **THEN** 下一次排期轮 SHALL 换一个新会话
- **AND** 该执行行 SHALL 记 `sessionRotated: true` 且 `sessionRotatedCause: "failed_round"`

#### Scenario: token 达阈值，照常换会话并标明成因

- **WHEN** 最新一个带 `tokens` 的回合 `cacheReadTokens + inputTokens` 达到窗口阈值
- **THEN** 下一次排期轮 SHALL 换会话
- **AND** 执行行 SHALL 记 `sessionRotatedCause: "context_pressure"`

#### Scenario: 旧数据没有 kind 时按形状回退分类

- **WHEN** 历史行缺少 `kind`，形如 `{success:null, missed:3}` 或 `{success:null, note:"…"}`
- **THEN** 它们 SHALL 分别被识别为 `missed` 与 `meta`
- **AND** SHALL NOT 触发轮换（与有 `kind` 的新行同一结果）

#### Scenario: 手工回合不轮换

- **WHEN** 任务的 `trigger` 不是 `schedule`
- **THEN** SHALL NOT 因上述任何条件换会话（原语义不变）
