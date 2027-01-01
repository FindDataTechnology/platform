# tide-harness-accounting Specification

## Purpose
TBD - created by archiving change tide-harness-accounting-per-card. Update Purpose after archive.

## Requirements

### Requirement: 会话预算按卡的最终 harness 记账

`admitSession` 的 `agent` 列与 per-harness 限额 SHALL 取自该卡解析后的最终 harness
（声明 > 大卡保护 > 岗位偏好 > 档位兜底），轮级 harness 仅作无卡级信息时的兜底。
`harnessForRound` MUST NOT 因并发数在阈值附近的震荡而逐拍翻转；doubao 小时窗满时
SHALL 稳定选择可用 harness 直至窗口滚动。steward 回合 MUST 走 rolePrefs，不得硬编码
harness。

#### Scenario: 声明 claude 的卡不被 doubao 窗误杀（正例）
- **WHEN** doubao 小时窗已满且一张卡声明 harness: claude
- **THEN** admit 以 claude 记账并通过，卡可立即派发

#### Scenario: 无声明卡沿用兜底（负例）
- **WHEN** 卡未声明 harness
- **THEN** 按 大卡保护/岗位偏好/档位兜底解析，行为与现状一致

#### Scenario: doubao 窗未满时照常
- **WHEN** doubao 窗有余且卡解析到 doubao
- **THEN** doubao 的 per-harness 闸照常执行

#### Scenario: 轮级路由稳定
- **WHEN** doubao 窗满而 claude 可用
- **THEN** 连续多拍均选 claude，不因 live 计数震荡而回翻 doubao

#### Scenario: steward 走 rolePrefs
- **WHEN** steward 回合启动
- **THEN** 其 harness 取自 rolePrefs 解析（当前 claude），不再硬编码 doubao
