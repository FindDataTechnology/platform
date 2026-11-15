## ADDED Requirements

### Requirement: 定时回合的历史行必须带出本轮的上下文占用与运行时窗口

每个 cron 回合结束时，其历史行 SHALL 记录该回合出现过的**最大 prompt 占用**（`inputTokens +
cacheReadTokens` 的高水位，字段名 `promptTokens`）与**运行时为该请求解析出的模型窗口**
（`request/context` 的 `contextWindow`）。两者任一不可得时 SHALL 省略该字段，
SHALL NOT 以部署常量、`0` 或其它推算值顶替。

取值 SHALL 同时覆盖成功与失败两种收尾形态：成功回合这两个数在回合结果的顶层，失败回合只在
`detail` 里（`timeoutError` / `markPartialUsage` 写入），历史行 SHALL 从两者中取可用的那个；
顶层可用时 SHALL 以顶层为准，SHALL NOT 混取两个来源拼出一对数。

读面 SHALL 能仅凭这两个数算出「该回合结束时会话占窗口的比例」，使「这个岗位的会话已经
接近满」在回合失败之前可见——而不是只在溢出/超时的失败 detail 里才第一次出现。

字段语义按此固定：`promptTokens` 是 provider 被计费的**整个** prompt；历史行 `tokens` 内的
`inputTokens` 是其中**未命中缓存**的那一部分，两者相差 `cacheReadTokens`，不得互相替代。

#### Scenario: 成功回合也带出占用

- **WHEN** 一个 cron 回合正常结束（成功），且该回合的 collector 既量到了 prompt 高水位、运行时也发出了 `request/context` 的窗口
- **THEN** 其历史行同时含 `promptTokens` 与 `contextWindow`，读面可由两者算出比例

#### Scenario: 运行时没解析出窗口时省略，不拿常量顶替

- **WHEN** 某回合的运行时始终没有发出带 `contextWindow` 的 `request/context`
- **THEN** 该历史行不含 `contextWindow`（也不含由常量推算出的比例），读面显示「未知」而不是一个假的百分比

#### Scenario: 没有计量时不留 0

- **WHEN** 某回合的 provider 没有报告任何 usage（`promptTokens` 为 0 或缺失）
- **THEN** 该历史行不含 `promptTokens`，读面 SHALL NOT 显示 `0%`——`0` 会被读成「空会话」，而真相是「不知道」

#### Scenario: 失败回合也带出占用

- **WHEN** 某回合因上下文溢出被提前中止，两个数只出现在回合结果的 `detail` 里
- **THEN** 其历史行仍带出 `promptTokens` 与 `contextWindow`——「死在 97%」正是最该留下证据的那一轮

#### Scenario: 读面按任务显示占比

- **WHEN** 运维读取任务列表，其中某任务最新回合的历史行两个数齐全
- **THEN** 该行带出占比读数（形如 `session 83% of 128000`）
- **AND** 两数不全的任务不带出占比读数，SHALL NOT 显示 `0%` 或 `unknown%`
