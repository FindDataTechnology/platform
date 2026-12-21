# tide-doubao-acp-switch Specification

## Purpose
TBD - created by archiving change tide-doubao-acp-bigcards-switch. Update Purpose after archive.

## Requirements

### Requirement: 配置面临时退役 harness 并重映射

`facet/cli/harness-config.mjs` SHALL 读写并校验 `disabledHarnesses`。`resolveCardHarness`
SHALL 在最终链（含声明、agent、体量分层、岗位偏好、阶梯）命中 `disabledHarnesses` 时，将其
重映射到 `priority` 中首个未禁用 harness，并将该重映射结果用于后续换人、限额、记账与执行。

#### Scenario: 退役 doubao-cdp 后大卡与声明 doubao 都走 doubao-acp

- **WHEN** `disabledHarnesses=["doubao-cdp"]`，`priority=["doubao-acp","codex-acp","claude-acp"]`
- **THEN** 未声明大卡与声明 `doubao` 的卡都解析为 `harness="doubao-acp"`；CDP bridge 不注入

#### Scenario: 换人不落回已退役通道

- **WHEN** 上述配置下 `doubao-acp` 卡连续空转触发换人
- **THEN** 换人目标为 `codex-acp`，不会选 `doubao-cdp`

### Requirement: 大卡允许走 doubao-acp 且小时窗上限 100

`doubao-acp` SHALL 可作为大卡主通道；`limits.perHarnessPerHour["doubao-acp"]=100` 时
`applyBigCardCapacityFallback` SHALL 在 openedInWindow >= cap-2（98）或 live 达 perHarness
上限时把大卡溢出到 `codex-acp`/`claude-acp` 兜底池（合计 live ≤ pool.maxLive=8）；小卡不触发
容量溢出。`choose429FallbackHarness` 对 `doubao-acp` 大卡同样优先选择 codex/claude。

#### Scenario: doubao-acp 98/100 时大卡溢出，小卡不溢出

- **WHEN** 大卡解析为 `doubao-acp`，`perHourFor["doubao-acp"]=100`，`openedInWindow["doubao-acp"]=98`，
  池 live=0、maxLive=8，`codex-acp` 可用
- **THEN** 返回 `harness="codex-acp"`、`capacityFallbackFrom="doubao-acp"`；
  同配置 `big=false` 保持 `doubao-acp`
