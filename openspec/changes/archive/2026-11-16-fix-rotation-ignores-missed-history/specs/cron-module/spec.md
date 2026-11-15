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

### Requirement: 任务列表的「上次结果」按历史行类型表述

`cron_list` 一类读面在表述任务的「上次结果」时 SHALL 按 `history[]` 末行的**类型**分流，SHALL NOT 用 `success` 的真假二分：

- 末行为 `missed`（到期没跑）SHALL 表述为「到期未执行」并带出累计次数（`missed` 字段），SHALL NOT 表述为失败；
- 末行为 `meta` / `queued-upgrade`（元数据留痕）SHALL 表述为**无执行**（中性），SHALL NOT 表述为失败；
- 末行为 `superseded` SHALL 表述为「被新一轮顶替」；
- 末行为 `execution` 时按 `success` 表述：成功为 ok，失败带出 `error` 文本；
- 无 `history` SHALL 表述为「从未运行」；
- 旧数据无 `kind` 时 SHALL 走与写入方同一套形状回退分类（`classifyHistoryEntry`），SHALL NOT 在调用方另写一套判断。

该表述 SHALL 由读面模块（而非 MCP 传输层）提供纯函数实现，使它可以被单测直接驱动。

#### Scenario: 到期没跑的任务不显示成失败

- **WHEN** 某任务末行是 `{kind:"missed", success:null, missed:8}`
- **THEN** 列表 SHALL 显示「到期未执行 ×8」一类的表述
- **AND** SHALL NOT 显示 `failed:` 前缀

#### Scenario: 元数据留痕不显示成失败

- **WHEN** 某任务末行是 `{kind:"meta", success:null, note:"…"}`
- **THEN** 列表 SHALL 显示中性表述或明确说明尚无执行
- **AND** SHALL NOT 显示 `failed:` 前缀

#### Scenario: 真失败仍带出原因

- **WHEN** 某任务末行是 `{kind:"execution", state:"failed", success:false, error:"502 upstream"}`
- **THEN** 列表 SHALL 显示失败并带出该 `error` 文本

#### Scenario: 存量行没有 kind 时与写入方同口径

- **WHEN** 末行缺少 `kind`，形如 `{success:null, missed:3}`
- **THEN** 分类 SHALL 与 `classifyHistoryEntry` 逐字一致（`missed`）
- **AND** 表述 SHALL 与带 `kind` 的新行相同

### Requirement: 派生报告只在真跑过的回合上产生

由任务历史派生的报告行（a2a 舰队回合的 derived 摘要）SHALL 只对 `history[]` 末行为 `execution`（真跑过的回合）生成，且成功与否 SHALL 按 `success === true` 判定：

- 末行为 `missed`（到期没跑）SHALL NOT 生成派生报告——一轮都没开始，没有「回合完成」可言；
- 末行为 `meta` / `queued-upgrade` / `superseded` SHALL NOT 生成派生报告（它们都不是已收尾的回合）；
- 判定 SHALL 走写入方同一套分类（`classifyHistoryEntry`），SHALL NOT 用 `success !== false` 之类把「没有 success」读成成功。

理由：`success !== false` 会把 `{success:null, missed:N}` 读成**成功**，于是车队报告车道里出现一条「回合完成（无文本产出）」、blockers 为空的**假成功**——比标签错更重，因为它进入报告面并被下游当作结论。

#### Scenario: 到期没跑不产出「回合完成」

- **WHEN** 某 a2a 舰队任务末行为 `{kind:"missed", time:"…", success:null, missed:3}`
- **THEN** 派生报告 SHALL 不生成（返回空）
- **AND** SHALL NOT 出现 summary「回合完成」或空的 blockers

#### Scenario: 校准留痕与被顶替同样不产出报告

- **WHEN** 末行为 `{kind:"meta", success:null, note:"…"}` 或 `{kind:"superseded", success:false, supersededBy:"…"}`
- **THEN** 派生报告 SHALL 不生成

#### Scenario: 真失败的回合仍产出带 blockers 的报告

- **WHEN** 末行为 `{kind:"execution", state:"failed", success:false, error:"502"}`
- **THEN** 派生报告 SHALL 生成，summary 指明执行失败且 blockers 含该 error 文本
